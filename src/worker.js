/**
 * Course Portal — Cloudflare Worker
 *
 * Serves the student page (/) and TA dashboard (/ta) from ./public, and a small JSON API.
 * Sign-in: Google Identity Services ID token, verified here, restricted to ALLOWED_DOMAIN.
 * Data: everything is read/written through the Apps Script web app (WebApi.gs) on the Google Sheet.
 *
 * Vars (wrangler.toml): GOOGLE_CLIENT_ID, ALLOWED_DOMAIN, COURSE (fallback name until the sheet answers)
 * Secrets (wrangler secret put): APPS_SCRIPT_URL, API_SECRET, SESSION_SECRET
 */

export const PORTAL_VERSION = '1.1.0'; // compared with version.json on GitHub by Admin › Health
const REPO_VERSION_URL = 'https://raw.githubusercontent.com/kkreboot/course-portal/main/version.json';
const COOKIE = 'dd_session';
const SESSION_HOURS = 12;
const MAX_BODY = 24 * 1024 * 1024; // photos arrive as base64 JSON

const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
let certCache = { keys: [], until: 0 };

const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const ANSWERED_TTL = 60 * 1000;
let answeredCache = { data: null, until: 0 }; // per isolate; the list changes slowly

// Settings the admin can change (deadline, modules, ...) live in the sheet's script; kept here briefly.
const SETTINGS_TTL = 60 * 1000;
let settingsCache = { data: null, at: 0 };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
      try {
        return await route(request, env, url, ctx);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        if (status >= 500) console.error(err && err.stack ? err.stack : err);
        const message = err instanceof HttpError ? err.message : 'Something went wrong. Please try again.';
        return json({ error: message }, status);
      }
    }
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    securityHeaders(out.headers);
    // Pages, scripts and styles are revalidated on every load, so a deploy shows up at once.
    out.headers.set('Cache-Control', 'no-cache');
    return out;
  },
};

// ───────────────────────────── ROUTES ─────────────────────────────
const STAFF_ACTIONS = {
  '/api/claim': 'claim',
  '/api/unclaim': 'unclaim',
  '/api/answer': 'answer',
  '/api/status': 'status',
  '/api/note': 'note',
  '/api/duplicate': 'duplicate',
  '/api/reply-save': 'saveReply',
  '/api/reply-delete': 'deleteReply',
};

// Which student section each route belongs to (Admin › Settings › Student portal).
const SECTION_OF = { '/api/marks': 'marks', '/api/attendance': 'attendance', '/api/seat': 'seat', '/api/my': 'my', '/api/followup': 'my', '/api/calendar': 'calendar' };
const SECTION_DEFAULTS = { open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: false, final: false, report: true };
function portalSections(cfg) {
  const p = (cfg && cfg.portal) || {};
  const out = {};
  Object.keys(SECTION_DEFAULTS).forEach((k) => { out[k] = typeof p[k] === 'boolean' ? p[k] : SECTION_DEFAULTS[k]; });
  if (!(cfg && cfg.portal) && cfg && cfg.showAsk === true) out.ask = true;
  return out;
}

let healthCache = null; // { at, status } for the public /api/health answer
const VIEW_AS_PATHS = new Set(['/api/view-as', '/api/my-status', '/api/my', '/api/attendance', '/api/marks', '/api/seat', '/api/calendar']);

async function route(req, env, url, ctx) {
  const path = url.pathname;
  const method = req.method;
  // Machine-to-machine routes, authorised by a secret or token rather than a browser session.
  if (path === '/api/snapshot' && method === 'POST') return storeSnapshot(req, env);
  if (path === '/api/publish/seating' && method === 'POST') {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) throw new HttpError(401, 'Send the publishing token as "Authorization: Bearer <token>".');
    const body = await readJson(req, 2 * 1024 * 1024);
    return json(await gas(env, 'publishByToken', 'dashboard@token.invalid', { token, kind: body.kind, exam: body.exam, when: body.when, rows: body.rows }));
  }
  if (method === 'POST') checkOrigin(req, url);

  if (path === '/api/config' && method === 'GET') {
    const cfg = await getSettings(env, ctx, false);
    return json({
      clientId: env.GOOGLE_CLIENT_ID, domain: env.ALLOWED_DOMAIN || '',
      course: (cfg.course && cfg.course.code) || env.COURSE || 'Course',
      courseInfo: cfg.course || null,
      submissionsClose: cfg.submissionsClose || '',
      showAsk: cfg.showAsk === true,
      portal: portalSections(cfg),
    });
  }
  if (path === '/api/health' && method === 'GET') {
    // The full checklist is for admins only. Anyone else gets a bare ok / not ok, worked out at most
    // once a minute, so the link cannot be used to drain the Apps Script quota.
    let viewer = null;
    try { viewer = await readSession(req, env); } catch (e) { viewer = null; }
    if (viewer && viewer.admin) return health(env);
    if (!healthCache || Date.now() - healthCache.at > 60000) {
      const full = await health(env);
      healthCache = { at: Date.now(), status: full.status };
    }
    return json({ ok: healthCache.status === 200, detail: 'Sign in as a course admin to see the full checklist.' }, healthCache.status);
  }
  if (path === '/auth/google' && method === 'POST') return login(req, env);
  if (path === '/auth/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
  }

  const s = await readSession(req, env);
  if (!s) throw new HttpError(401, 'Please sign in.');
  if (!isStaff(s) && !s.admin && !s.viewer && !s.roll) throw new HttpError(403, notEnrolled(env));

  if (path === '/api/me' && method === 'GET') return json(publicSession(s));

  // Master switch (Admin › Settings › Student access). Off: students get nothing but their own sign-in
  // state; staff, admins and viewers are unaffected.
  if (!isStaff(s) && !s.admin && !s.viewer && !portalSections(await getSettings(env, ctx, false)).open) {
    throw new HttpError(403, 'The student portal is closed for now. Please check back later.');
  }

  // An admin can open the student portal as any enrolled student, read only: ?as=ROLL on these
  // GETs swaps the actor for that student's address. Anything else with ?as= is refused, and the
  // page records each visit through /api/view-as, which writes it to the Activity log.
  const asRoll = (url.searchParams.get('as') || '').trim().toUpperCase();
  if (asRoll) {
    if (!s.admin) throw new HttpError(403, 'Only a course admin can view the portal as a student.');
    if (method !== 'GET' || !VIEW_AS_PATHS.has(path)) throw new HttpError(403, 'Read only while viewing as a student.');
    if (!/^[A-Z0-9._-]{2,30}$/.test(asRoll)) throw new HttpError(400, 'That is not a roll number.');
    const email = asRoll.toLowerCase() + '@' + (env.ALLOWED_DOMAIN || 'example.edu');
    if (path === '/api/view-as') return json(await gas(env, 'viewAs', s.email, { roll: asRoll }));
    const actions = { '/api/my-status': 'myStatus', '/api/my': 'my', '/api/attendance': 'attendance', '/api/marks': 'marks', '/api/seat': 'seat', '/api/calendar': 'calendar' };
    return json(await gas(env, actions[path], email));
  }

  if (path === '/api/doubts' && method === 'POST') {
    // Staff may still submit after the deadline, e.g. to test or to log a doubt asked in person.
    const live = await getSettings(env, ctx, true);
    if (!isStaff(s) && !portalSections(live).ask) throw new HttpError(403, 'Asking new doubts is turned off on the portal.');
    if (!isStaff(s) && submissionsClosed(live)) {
      throw new HttpError(403, 'Doubt submission is closed for this semester.');
    }
    const body = await readJson(req, MAX_BODY);
    const payload = {
      name: body.name, roll: isStaff(s) ? body.roll : s.roll, medium: body.medium, category: body.category, module: body.module,
      reference: body.reference, doubt: body.doubt, files: body.files, appUrl: url.origin,
    };
    return json(await gas(env, 'submit', s.email, payload));
  }
  // A section an admin has hidden is refused to students too, not just left off the page.
  if (SECTION_OF[path] && !isStaff(s) && !s.admin && !s.viewer) {
    const sec = SECTION_OF[path];
    const on = portalSections(await getSettings(env, ctx, false));
    // /api/my also feeds the Ask form its lists, so it stays open while asking is on.
    if (!on[sec] && !(path === '/api/my' && on.ask)) throw new HttpError(403, 'This part of the portal is turned off for now.');
  }
  if (path === '/api/my' && method === 'GET') return json(await gas(env, 'my', s.email));
  // The register is looked up by the signed-in email's roll number, so a student only ever gets their own row.
  if (path === '/api/attendance' && method === 'GET') {
    const snap = await fromSnapshot(env, ctx, s, 'attendance');
    return json(snap || await gas(env, 'attendance', s.email));
  }
  if (path === '/api/my-duty' && method === 'GET') {
    requireStaff(s);
    return json(await gas(env, 'myDuty', s.email));
  }
  // Mark queries an admin has passed to this TA; Apps Script checks each one is theirs before it can be resolved.
  if (path === '/api/my-mark-queries' && method === 'GET') {
    requireStaff(s);
    return json({ items: await gas(env, 'myMarkQueries', s.email) });
  }
  if (path === '/api/my-mark-queries' && method === 'POST') {
    requireStaff(s);
    const body = await readJson(req, 8 * 1024);
    if (body.notify) return json(await gas(env, 'notifyMarkQueries', s.email, { ids: body.ids, again: !!body.again }));
    return json({ items: await gas(env, 'resolveMarkQuery', s.email, { id: body.id, status: body.status, note: body.note, silent: !!body.silent }) });
  }
  if (path === '/api/my-status' && method === 'GET') return json(await gas(env, 'myStatus', s.email));
  if (path === '/api/calendar' && method === 'GET') return json(await gas(env, 'calendar', s.email));
  if (path === '/api/marks/query' && method === 'POST') {
    if (!portalSections(await getSettings(env, ctx, false)).marks) throw new HttpError(403, 'This part of the portal is turned off for now.');
    const body = await readJson(req, 8 * 1024);
    return json(await gas(env, 'markQuery', s.email, { label: body.label, comment: body.comment }));
  }
  if (path === '/api/marks' && method === 'GET') {
    const snap = await fromSnapshot(env, ctx, s, 'marks');
    return json(snap || await gas(env, 'marks', s.email));
  }
  if (path === '/api/seat' && method === 'GET') return json(await gas(env, 'seat', s.email));
  if (path.startsWith('/api/admin/')) {
    // Viewers read; only admins change anything. Apps Script checks the same again by address.
    if (!s.admin && !(s.viewer && method === 'GET') && !(s.viewer && (path === '/api/admin/notices/preview' || path === '/api/admin/exam-mail/preview'))) {
      throw new HttpError(403, s.viewer ? 'Your access is view only.' : 'Only a course admin can open this page.');
    }
    if (path === '/api/admin/notices' && method === 'GET') return json({ items: await gas(env, 'noticeLog', s.email) });
    if ((path === '/api/admin/notices/preview' || path === '/api/admin/notices/send') && method === 'POST') {
      const body = await readJson(req, 16 * 1024);
      return json(await gas(env, 'sendNotices', s.email, {
        mode: path.endsWith('/send') ? 'send' : 'preview', rolls: body.rolls,
        meetBy: body.meetBy, documentsBy: body.documentsBy, consequence: body.consequence, note: body.note,
      }));
    }
    if ((path === '/api/admin/exam-mail/preview' || path === '/api/admin/exam-mail/send') && method === 'POST') {
      const body = await readJson(req, 8 * 1024);
      return json(await gas(env, 'examMail', s.email, {
        mode: path.endsWith('/send') ? 'send' : 'preview', exam: body.exam, groups: body.groups,
        studentsIn: body.studentsIn, withSeats: !!body.withSeats,
      }));
    }
    if (path === '/api/admin/ta-duty' && method === 'GET') return json({ items: await gas(env, 'taDuty', s.email) });
    if (path === '/api/admin/marks' && method === 'GET') return json(await gas(env, 'adminMarks', s.email));
    if (path === '/api/admin/marks' && method === 'POST') {
      const body = await readJson(req, 16 * 1024);
      return json(await gas(env, 'saveMarksRelease', s.email, { keys: body.keys, showAverage: body.showAverage }));
    }
    if (path === '/api/admin/marks/refresh' && method === 'POST') return json(await gas(env, 'refreshMarks', s.email));
    if (path === '/api/admin/at-risk' && method === 'GET') return json(await gas(env, 'atRisk', s.email));
    if (path === '/api/admin/events' && method === 'POST') {
      const body = await readJson(req, 64 * 1024);
      return json({ events: await gas(env, 'saveEvents', s.email, { events: body.events }) });
    }
    if (path === '/api/admin/dereg' && method === 'GET') return json({ items: await gas(env, 'deregList', s.email) });
    if (path === '/api/admin/dereg' && method === 'POST') {
      const body = await readJson(req, 16 * 1024);
      if (body.restore) return json({ items: await gas(env, 'reregister', s.email, { roll: body.roll }) });
      return json({ items: await gas(env, 'deregister', s.email, { rolls: body.rolls, kind: body.kind, reason: body.reason, date: body.date }) });
    }
    if (path === '/api/admin/mark-queries' && method === 'GET') return json({ items: await gas(env, 'markQueries', s.email) });
    if (path === '/api/admin/mark-queries' && method === 'POST') {
      const body = await readJson(req, 8 * 1024);
      if (body.notify) return json(await gas(env, 'notifyMarkQueries', s.email, { ids: body.ids, again: !!body.again }));
      if (body.assign) return json({ items: await gas(env, 'assignMarkQuery', s.email, { id: body.id, email: body.email }) });
      return json({ items: await gas(env, 'resolveMarkQuery', s.email, { id: body.id, status: body.status, note: body.note, silent: !!body.silent }) });
    }
    // Who evaluated each student's assignments (from the course's evaluation plan). Staff only; students never see it.
    if (path === '/api/admin/evaluators' && method === 'GET') return json(await gas(env, 'evaluators', s.email));
    if (path === '/api/admin/evaluators' && method === 'POST') {
      const body = await readJson(req, 512 * 1024);
      return json(await gas(env, 'saveEvaluators', s.email, { rows: body.rows }));
    }
    // Course details (Settings › Course) and the roll list (Students).
    if (path === '/api/admin/course' && method === 'GET') return json(await gas(env, 'course', s.email));
    if (path === '/api/admin/course' && method === 'POST') {
      const body = await readJson(req, 64 * 1024);
      const out = await gas(env, 'saveCourse', s.email, { course: body.course });
      settingsCache = { data: null, at: 0 };
      return json(out);
    }
    if (path === '/api/admin/students' && method === 'GET') return json(await gas(env, 'students', s.email));
    if (path === '/api/admin/students' && method === 'POST') {
      const body = await readJson(req, 2 * 1024 * 1024);
      return json(await gas(env, 'saveStudents', s.email, { rows: body.rows, dryRun: !!body.dryRun }));
    }
    // Sheets: check a link, create the register or grade sheet, add missing students, Classroom, dashboard token.
    const ADMIN_POSTS = {
      '/api/admin/sheets/inspect': 'inspectSheet', '/api/admin/sheets/create-register': 'createRegister',
      '/api/admin/sheets/create-grades': 'createGradeSheet', '/api/admin/sheets/sync': 'syncRoster',
      '/api/admin/classroom/courses': 'classroomCourses', '/api/admin/classroom/roster': 'classroomRoster',
      '/api/admin/classroom/work': 'classroomWork', '/api/admin/classroom/grades': 'classroomGrades',
      '/api/admin/publish-token': 'publishToken', '/api/admin/snapshot': 'snapshotNow',
    };
    if (ADMIN_POSTS[path] && method === 'POST') {
      const body = await readJson(req, 64 * 1024);
      const out = await gas(env, ADMIN_POSTS[path], s.email, body);
      if (/create-|sync|classroom\/grades/.test(path)) settingsCache = { data: null, at: 0 };
      return json(out);
    }
    if (path === '/api/admin/last-edit' && method === 'GET') return json({ edit: await gas(env, 'lastEdit', s.email) });
    if (path === '/api/admin/audit' && method === 'GET') return json({ items: await gas(env, 'audit', s.email) });
    if (path === '/api/admin/audit/clear' && method === 'POST') return json({ items: await gas(env, 'clearAudit', s.email) });
    if (path === '/api/admin/access' && method === 'GET') return json(await gas(env, 'access', s.email));
    if (path === '/api/admin/access' && method === 'POST') {
      const body = await readJson(req, 16 * 1024);
      return json(await gas(env, 'saveAccess', s.email, { admins: body.admins, viewers: body.viewers }));
    }
    if (path === '/api/admin/attendance' && method === 'GET') {
      return json(await gas(env, 'adminAttendance', s.email, { fresh: url.searchParams.get('fresh') === '1' }));
    }
    if (path === '/api/admin/seating' && method === 'GET') return json(await gas(env, 'adminSeating', s.email));
    if (path === '/api/admin/seating' && method === 'POST') {
      const body = await readJson(req, 2 * 1024 * 1024);
      return json(await gas(env, 'publishSeating', s.email, { kind: body.kind, exam: body.exam, when: body.when, rows: body.rows }));
    }
    if (path === '/api/admin/seating/move' && method === 'POST') {
      const body = await readJson(req, 4 * 1024);
      return json(await gas(env, 'moveStudent', s.email, { roll: body.roll, room: body.room, block: body.block, note: body.note, force: !!body.force, notify: !!body.notify, effective: body.effective }));
    }
    if (path === '/api/admin/seating/delete' && method === 'POST') {
      const body = await readJson(req, 4 * 1024);
      return json(await gas(env, 'deleteExamSeats', s.email, { exam: body.exam }));
    }
    throw new HttpError(404, 'Not found.');
  }
  if (path === '/api/answered' && method === 'GET') {
    requireStaff(s); // students only ever see answers to their own doubts
    if (Date.now() > answeredCache.until) {
      answeredCache = { data: await gas(env, 'answered', s.email), until: Date.now() + ANSWERED_TTL };
    }
    return json({ items: answeredCache.data });
  }
  if (path === '/api/file' && method === 'GET') return file(env, s, url);
  if (path === '/api/delete' && method === 'POST') {
    const body = await readJson(req, 4 * 1024);
    return json(await gas(env, 'delete', s.email, { id: body.id }));
  }
  if (path === '/api/edit' && method === 'POST') {
    const body = await readJson(req, 64 * 1024);
    return json(await gas(env, 'edit', s.email, { id: body.id, doubt: body.doubt, category: body.category, module: body.module }));
  }
  if (path === '/api/followup' && method === 'POST') {
    const body = await readJson(req, 64 * 1024);
    return json(await gas(env, 'followup', s.email, { id: body.id, text: body.text, appUrl: url.origin }));
  }

  if (path === '/api/queue' && method === 'GET') {
    requireStaff(s);
    return json(await gas(env, 'queue', s.email));
  }
  if (path === '/api/stats' && method === 'GET') {
    if (!isStaff(s) && !s.admin && !s.viewer) throw new HttpError(403, 'This page is for the course TAs and faculty.');
    return json(await gas(env, 'stats', s.email));
  }
  if (path === '/api/settings') {
    if (!s.admin) throw new HttpError(403, 'Only the course admin can open this page.');
    if (method === 'GET') return json(await gas(env, 'settings', s.email));
    if (method === 'POST') {
      const body = await readJson(req, 64 * 1024);
      const saved = await gas(env, 'saveSettings', s.email, {
        submissionsClose: body.submissionsClose, modules: body.modules, resolvedVia: body.resolvedVia, showAsk: body.showAsk === true, portal: body.portal,
      });
      settingsCache = { data: saved, at: Date.now() };
      return json(saved);
    }
  }
  if (STAFF_ACTIONS[path] && method === 'POST') {
    requireStaff(s);
    const body = await readJson(req, path === '/api/answer' ? MAX_BODY : 128 * 1024);
    const out = await gas(env, STAFF_ACTIONS[path], s.email, { ...body, appUrl: url.origin });
    if (path === '/api/answer' && body.send) answeredCache.until = 0;
    return json(out);
  }

  throw new HttpError(404, 'Not found.');
}

async function login(req, env) {
  const { credential } = await readJson(req, 16 * 1024);
  const claims = await verifyGoogleIdToken(credential, env);
  const info = await gas(env, 'role', claims.email);
  const roll = info.role === 'student' ? String(info.roll || '') : '';
  if (info.role === 'student' && !info.admin && !info.viewer && !roll) throw new HttpError(403, notEnrolled(env));
  const session = {
    email: claims.email,
    name: info.name || claims.name || claims.email,
    picture: claims.picture || '',
    role: info.role,
    admin: !!info.admin,
    viewer: !!info.viewer,
    roll,
    exp: Date.now() + SESSION_HOURS * 3600 * 1000,
  };
  const token = await signSession(session, env);
  return json(publicSession(session), 200, {
    'Set-Cookie': `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`,
  });
}

/** Streams an attached file through the Worker; Apps Script decides who may see it. */
async function file(env, s, url) {
  const id = url.searchParams.get('id') || '';
  const kind = url.searchParams.get('kind') === 'photo' ? 'photo' : 'answer';
  const n = Number(url.searchParams.get('n') || 0);
  const f = await gas(env, 'file', s.email, { id, kind, n });
  const type = FILE_TYPES.includes(f.type) ? f.type : 'application/octet-stream';
  const name = String(f.name || 'file').replace(/[^\w.-]/g, '_');
  const h = new Headers({
    'Content-Type': type,
    'Content-Disposition': `inline; filename="${name}"`,
    'Cache-Control': 'private, max-age=600',
  });
  securityHeaders(h);
  return new Response(b64urlToBytes(f.data), { headers: h });
}

/**
 * GET /api/health: every setting the site needs, checked without revealing any value.
 * 200 when all pass, 503 otherwise.
 */
async function health(env) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const len = (v) => String(v || '').length;

  add('GOOGLE_CLIENT_ID', /\.apps\.googleusercontent\.com$/.test(env.GOOGLE_CLIENT_ID || ''),
    env.GOOGLE_CLIENT_ID ? 'set' : 'missing (wrangler.toml [vars])');
  add('ALLOWED_DOMAIN', !!env.ALLOWED_DOMAIN, env.ALLOWED_DOMAIN || 'missing: any Google account could sign in');
  const scriptUrl = appsScriptUrl(env.APPS_SCRIPT_URL);
  const urlOk = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(scriptUrl);
  add('APPS_SCRIPT_URL', urlOk, !env.APPS_SCRIPT_URL ? 'missing'
    : urlOk ? 'web app /exec URL' : `not a web app /exec URL or deployment ID (length ${len(env.APPS_SCRIPT_URL)})`);
  add('API_SECRET', len(env.API_SECRET) >= 16, env.API_SECRET ? `set, length ${len(env.API_SECRET)}` : 'missing');
  add('SESSION_SECRET', len(env.SESSION_SECRET) >= 32,
    !env.SESSION_SECRET ? 'missing' : `length ${len(env.SESSION_SECRET)}${len(env.SESSION_SECRET) < 32 ? ', needs at least 32' : ''}`);
  if (urlOk && env.API_SECRET) {
    const [ok, detail, data] = await pingAppsScript(env, scriptUrl);
    add('Apps Script', ok, detail);
    if (ok) {
      add('Course', !!(data && data.course), (data && data.course) || 'not set');
      add('Roll list', !!(data && data.students), data && data.students ? `${data.students} students` : 'empty: upload it on Admin › Students');
      add('Admins', !!(data && data.admins), data && data.admins ? `${data.admins} owner${data.admins === 1 ? '' : 's'}` : 'none: run setup() in the Apps Script editor');
    }
  } else add('Apps Script', false, 'not checked: fix APPS_SCRIPT_URL and API_SECRET first');

  add('Fast pages (KV snapshot)', true, env.SNAP ? 'on: student pages load from Cloudflare' : 'off: optional, see README "Faster pages"');
  const latest = await latestVersion();
  const scriptVer = (checks.find((c) => c.name === 'Apps Script') || {}).detail || '';
  if (latest) {
    const behind = [];
    if (latest.portal && latest.portal !== PORTAL_VERSION) behind.push(`portal ${PORTAL_VERSION} → ${latest.portal} (npm run update)`);
    const m = scriptVer.match(/version (\d+)/);
    if (latest.appsScript && m && Number(m[1]) < latest.appsScript) behind.push(`Apps Script ${m[1]} → ${latest.appsScript} (paste the new .gs files, deploy a new version)`);
    add('Updates', true, behind.length ? 'update available: ' + behind.join('; ') : `up to date (portal ${PORTAL_VERSION})`);
  }
  const ok = checks.every((c) => c.ok);
  return json({ ok, checks }, ok ? 200 : 503);
}

async function pingAppsScript(env, scriptUrl) {
  let res, text;
  try {
    res = await fetch(scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.API_SECRET, action: 'ping', actor: 'health@worker.invalid', payload: {} }),
      redirect: 'follow',
    });
    text = await res.text();
  } catch {
    return [false, 'could not connect'];
  }
  let out;
  try {
    out = JSON.parse(text);
  } catch {
    return [false, `returned non-JSON (HTTP ${res.status}): deployment must be "Execute as: Me", "Who has access: Anyone"`];
  }
  if (out.ok) return [true, `reachable, sheet opens, WebApi version ${out.data && out.data.version}`, out.data];
  if (out.status === 401) return [false, 'rejected API_SECRET: Worker value differs from Script Properties'];
  if (/Unknown action/.test(out.error || '')) return [false, 'reachable, but running an old WebApi.gs: deploy a new version'];
  return [false, 'error: ' + String(out.error || 'unknown').slice(0, 200)];
}

let versionCache = { data: null, until: 0 };
/** version.json from GitHub, at most every six hours; null when unreachable (never fails the health check). */
async function latestVersion() {
  if (Date.now() < versionCache.until) return versionCache.data;
  let data = null;
  try {
    const r = await fetch(REPO_VERSION_URL, { cf: { cacheTtl: 21600 } });
    if (r.ok) data = await r.json();
  } catch { /* offline */ }
  versionCache = { data, until: Date.now() + 6 * 3600 * 1000 };
  return data;
}

// ───────────────────────────── SNAPSHOTS ─────────────────────────────
/*
 * Apps Script pushes every student's marks and attendance pages here (pushSnapshot in Sheets.gs),
 * split into shards in the SNAP KV namespace. A student's page is served from it only while its data
 * version matches the sheet's current one (from the settings), so a stale copy is never shown.
 */
const SNAP_SHARDS = 8;
const snapMemo = { meta: null, metaAt: 0, shards: {} };
function shardOf(roll) { let h = 0; for (let i = 0; i < roll.length; i++) h = (h * 31 + roll.charCodeAt(i)) >>> 0; return h % SNAP_SHARDS; }

async function storeSnapshot(req, env) {
  if (!env.SNAP) throw new HttpError(501, 'No KV namespace bound as SNAP: snapshots are off.');
  const given = req.headers.get('X-Portal-Secret') || '';
  if (!env.API_SECRET || !(await sameSecret(given, env.API_SECRET))) throw new HttpError(401, 'Bad secret.');
  const body = await readJson(req, 20 * 1024 * 1024);
  if (!body.ver || !Array.isArray(body.shards) || body.shards.length !== SNAP_SHARDS) throw new HttpError(400, 'Bad snapshot.');
  await Promise.all(body.shards.map((sh, i) => env.SNAP.put('snap:' + i, JSON.stringify({ ver: body.ver, students: sh }))));
  await env.SNAP.put('snap:meta', JSON.stringify({ ver: String(body.ver), at: body.at || new Date().toISOString() }));
  snapMemo.meta = null;
  snapMemo.shards = {};
  return json({ ok: true });
}

async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0;
}

/** The student's page from the snapshot, or null (no KV, stale, or not in it): the caller then asks Apps Script. */
async function fromSnapshot(env, ctx, s, kind) {
  if (!env.SNAP || !s.roll || isStaff(s) || s.admin || s.viewer) return null;
  try {
    const cfg = await getSettings(env, ctx, false);
    if (!cfg || !cfg.dataVer) return null;
    if (!snapMemo.meta || Date.now() - snapMemo.metaAt > 30000) {
      snapMemo.meta = await env.SNAP.get('snap:meta', 'json');
      snapMemo.metaAt = Date.now();
    }
    if (!snapMemo.meta || snapMemo.meta.ver !== String(cfg.dataVer)) return null;
    const i = shardOf(s.roll);
    let shard = snapMemo.shards[i];
    if (!shard || shard.ver !== snapMemo.meta.ver) {
      shard = await env.SNAP.get('snap:' + i, 'json');
      if (!shard || shard.ver !== snapMemo.meta.ver) return null;
      snapMemo.shards[i] = shard;
    }
    const entry = shard.students && shard.students[s.roll];
    return entry && entry[kind] ? entry[kind] : null;
  } catch (e) {
    console.error('snapshot read failed:', e && e.message);
    return null;
  }
}

function publicSession(s) {
  return { email: s.email, name: s.name, picture: s.picture, role: s.role, staff: isStaff(s), admin: !!s.admin, viewer: !!s.viewer, roll: s.roll || '' };
}

function notEnrolled(env) {
  const course = (settingsCache.data && settingsCache.data.course && settingsCache.data.course.code) || env.COURSE || 'this course';
  return `This site is only for students enrolled in ${course}. Sign in with the institute account on the class roll list. ` +
    'If you are enrolled and still see this, contact your TA.';
}

/** True once SUBMISSIONS_CLOSE (an ISO date-time) has passed. No or unreadable value: never closed. */
function submissionsClosed(cfg) {
  const t = Date.parse(cfg.submissionsClose || '');
  return Number.isFinite(t) && Date.now() > t;
}

/**
 * Settings from the sheet's script. With `fresh`, waits for a copy at most SETTINGS_TTL old.
 * Otherwise returns what is cached and refreshes in the background, so pages load without
 * waiting on Apps Script. Falls back to wrangler.toml if the script is slow or unreachable.
 * Each request makes its own call: a Worker request must not wait on another request's I/O.
 */
async function getSettings(env, ctx, fresh) {
  const fallback = { submissionsClose: env.SUBMISSIONS_CLOSE || '' };
  if (settingsCache.data && Date.now() - settingsCache.at <= SETTINGS_TTL) return settingsCache.data;
  const load = gas(env, 'settings', 'settings@worker.invalid')
    .then((data) => { settingsCache = { data, at: Date.now() }; return data; })
    .catch((err) => { console.error('Could not load settings:', err && err.message); return null; });
  if (settingsCache.data && !fresh) {
    if (ctx) ctx.waitUntil(load);
    return settingsCache.data;
  }
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 8000));
  return (await Promise.race([load, timeout])) || settingsCache.data || fallback;
}

function isStaff(s) {
  return s.role === 'TA' || s.role === 'Faculty';
}

function requireStaff(s) {
  if (!isStaff(s)) throw new HttpError(403, 'This page is for the course TAs and faculty.');
}

// ───────────────────────────── GOOGLE SIGN-IN ─────────────────────────────
async function verifyGoogleIdToken(token, env) {
  if (typeof token !== 'string' || token.split('.').length !== 3) throw new HttpError(400, 'Missing sign-in token.');
  const [h, p, sig] = token.split('.');
  let header, payload;
  try {
    header = JSON.parse(b64urlToString(h));
    payload = JSON.parse(b64urlToString(p));
  } catch {
    throw new HttpError(401, 'Invalid sign-in token.');
  }
  if (header.alg !== 'RS256') throw new HttpError(401, 'Invalid sign-in token.');

  const jwk = await googleKey(header.kid);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new HttpError(401, 'Invalid sign-in token.');

  const now = Math.floor(Date.now() / 1000);
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss)) throw new HttpError(401, 'Invalid sign-in token.');
  if (payload.aud !== env.GOOGLE_CLIENT_ID) throw new HttpError(401, 'Sign-in token is for a different app.');
  if (typeof payload.exp !== 'number' || payload.exp < now - 60) throw new HttpError(401, 'Sign-in expired. Please sign in again.');
  if (payload.email_verified !== true && payload.email_verified !== 'true') throw new HttpError(403, 'Your Google email is not verified.');

  const email = String(payload.email || '').toLowerCase();
  const domain = String(env.ALLOWED_DOMAIN || '').toLowerCase();
  if (domain && (String(payload.hd || '').toLowerCase() !== domain || !email.endsWith('@' + domain))) {
    throw new HttpError(403, `Please sign in with your @${domain} account.`);
  }
  return { email, name: payload.name || '', picture: payload.picture || '' };
}

async function googleKey(kid) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (Date.now() > certCache.until || attempt === 1) {
      const res = await fetch(GOOGLE_CERTS);
      if (!res.ok) throw new HttpError(502, 'Could not reach Google to verify sign-in.');
      const maxAge = Number((res.headers.get('Cache-Control') || '').match(/max-age=(\d+)/)?.[1] || 3600);
      certCache = { keys: (await res.json()).keys || [], until: Date.now() + maxAge * 1000 };
    }
    const key = certCache.keys.find(k => k.kid === kid);
    if (key) return key;
  }
  throw new HttpError(401, 'Invalid sign-in token.');
}

// ───────────────────────────── SESSIONS ─────────────────────────────
async function hmacKey(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET is missing or too short.');
  return crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function signSession(session, env) {
  const body = bytesToB64url(new TextEncoder().encode(JSON.stringify(session)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env), new TextEncoder().encode(body));
  return `${body}.${bytesToB64url(new Uint8Array(sig))}`;
}

async function readSession(req, env) {
  const cookie = req.headers.get('Cookie') || '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const [body, sig] = m[1].split('.');
  if (!body || !sig) return null;
  let valid = false;
  try {
    valid = await crypto.subtle.verify('HMAC', await hmacKey(env), b64urlToBytes(sig), new TextEncoder().encode(body));
  } catch {
    return null;
  }
  if (!valid) return null;
  try {
    const s = JSON.parse(b64urlToString(body));
    return s.exp > Date.now() ? s : null;
  } catch {
    return null;
  }
}

// ───────────────────────────── APPS SCRIPT ─────────────────────────────
async function gas(env, action, actor, payload = {}) {
  if (!env.APPS_SCRIPT_URL || !env.API_SECRET) throw new Error('APPS_SCRIPT_URL / API_SECRET not configured.');
  let res;
  try {
    res = await fetch(appsScriptUrl(env.APPS_SCRIPT_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.API_SECRET, action, actor, payload }),
      redirect: 'follow',
    });
  } catch (err) {
    console.error('Could not reach Apps Script:', String((err && err.message) || err).split(String(env.APPS_SCRIPT_URL)).join('<APPS_SCRIPT_URL>'), describeUrl(env.APPS_SCRIPT_URL));
    throw new HttpError(502, 'Could not reach the course sheet. Please try again.');
  }
  const text = await res.text();
  let out;
  try {
    out = JSON.parse(text);
  } catch {
    console.error('Apps Script returned non-JSON', res.status, text.slice(0, 300));
    throw new HttpError(502, 'The course sheet did not respond properly. Please try again in a minute.');
  }
  if (!out.ok) {
    if (out.status === 401) {
      // Misconfigured secret: never surface as 401, or the pages would think the user is signed out.
      console.error('Apps Script rejected API_SECRET');
      throw new HttpError(502, 'The course sheet is not configured correctly. Please tell the course TA.');
    }
    const status = out.status && out.status < 500 ? out.status : 502;
    throw new HttpError(status, status < 500 ? out.error : 'The course sheet reported an error.');
  }
  return out.data;
}

// ───────────────────────────── UTILITIES ─────────────────────────────
/** Accepts the web app URL or just its deployment ID (AKfy...), which is easy to copy by mistake. */
function appsScriptUrl(raw) {
  const v = String(raw || '').trim().replace(/^["']|["']$/g, '');
  if (/^AKfy[A-Za-z0-9_-]{20,}$/.test(v)) return `https://script.google.com/macros/s/${v}/exec`;
  return v;
}

/** Shape of APPS_SCRIPT_URL for logs, without the deployment ID. */
function describeUrl(raw) {
  const v = String(raw || '');
  let host = 'unparseable';
  try { host = new URL(v.trim()).host; } catch { /* keep */ }
  return `(host=${host}, length=${v.length}, https=${v.trim().startsWith('https://')}, ` +
    `endsWithExec=${v.trim().endsWith('/exec')}, hasWhitespaceOrQuotes=${/[\s"']/.test(v)})`;
}

function checkOrigin(req, url) {
  const origin = req.headers.get('Origin');
  if (origin !== url.origin) throw new HttpError(403, 'Bad origin.');
}

async function readJson(req, limit) {
  const len = Number(req.headers.get('Content-Length') || 0);
  if (len > limit) throw new HttpError(413, 'Upload too large. Use smaller photos.');
  const text = await req.text();
  if (text.length > limit) throw new HttpError(413, 'Upload too large. Use smaller photos.');
  try {
    const body = JSON.parse(text || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'Invalid request.');
  }
}

function json(data, status = 200, headers = {}) {
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  securityHeaders(h);
  return new Response(JSON.stringify(data), { status, headers: h });
}

function securityHeaders(h) {
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('X-Frame-Options', 'DENY');
  // Google Identity Services needs this to talk to its popup.
  h.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
}

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlToString(s) {
  return new TextDecoder().decode(b64urlToBytes(s));
}

function bytesToB64url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const _test = {
  verifyGoogleIdToken, signSession, readSession, setCerts: (keys) => { certCache = { keys, until: Date.now() + 3.6e6 }; },
  reset: () => { settingsCache = { data: null, at: 0 }; snapMemo.meta = null; snapMemo.shards = {}; },
};
