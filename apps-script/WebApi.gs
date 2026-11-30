/**
 * Course Portal: the web API behind the Cloudflare Worker.
 *
 * Lives in the same Apps Script project as Course.gs and DoubtDesk.gs, bound to the course's
 * Google Sheet. It reuses their CONFIG, columns and helpers.
 *
 * One-time setup (the README has screenshots)
 *   1. Run setup() (DoubtDesk.gs), then generateApiSecret() -> copy the secret from the log
 *      (goes into the Worker as API_SECRET).
 *   2. Deploy -> New deployment -> type "Web app"
 *        Execute as: Me      Who has access: Anyone
 *      Copy the Web app URL (goes into the Worker as APPS_SCRIPT_URL).
 *   3. After editing any .gs file later: Deploy -> Manage deployments -> edit -> Version: New version.
 *
 * Only requests carrying the secret are accepted. The Worker verifies the user's Google sign-in
 * before calling here and passes the verified email as `actor`.
 */

const API = {
  MAX_PER_DAY: 10,                 // doubts a student can submit per day
  MAX_FILES: 3,
  MAX_FILE_BYTES: 5 * 1024 * 1024, // per file, after decoding
  ALLOWED_TYPES: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
  QUEUE_LIMIT: 600,                // most recent rows sent to the TA dashboard
  ANSWERED_LIMIT: 300,             // answered doubts shown to students for searching
  VERSION: 41,                      // reported to the Worker's /api/health
};


/** Run once. Creates the shared secret and prints it. Run again only to rotate it. */
function generateApiSecret() {
  const secret = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('API_SECRET', secret);
  Logger.log('API_SECRET = ' + secret);
  return secret;
}

function doGet() {
  return json_({ ok: true, data: 'Course Portal API is running.' });
}

function doPost(e) {
  let out;
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const secret = PropertiesService.getScriptProperties().getProperty('API_SECRET');
    if (!secret || req.secret !== secret) throw apiErr_(401, 'Unauthorized');
    const actor = String(req.actor || '').trim().toLowerCase();
    if (!actor || actor.indexOf('@') < 0) throw apiErr_(400, 'Missing user.');
    const handler = HANDLERS_[req.action] || extraHandlers_()[req.action];
    if (!handler) throw apiErr_(400, 'Unknown action: ' + req.action);
    out = { ok: true, data: handler(actor, req.payload || {}) };
    if (TOUCHES_.indexOf(req.action) >= 0) touchData_(); // what students see has changed: drop cached copies and snapshots
  } catch (err) {
    out = { ok: false, status: err.status || 500, error: String((err && err.message) || err) };
    if (!err.status) console.error(err && err.stack ? err.stack : err);
  }
  return json_(out);
}

// Actions after which a student's marks or attendance page may read differently.
const TOUCHES_ = ['markQuery', 'resolveMarkQuery', 'saveSettings', 'deregister', 'reregister', 'saveMarksRelease', 'refreshMarks',
  'saveCourse', 'saveStudents', 'publishSeating', 'moveStudent', 'syncRoster', 'classroomGrades'];

const HANDLERS_ = {
  role: apiRole_,
  submit: apiSubmit_,
  my: apiMy_,
  followup: apiFollowup_,
  delete: apiDelete_,
  edit: apiEdit_,
  attendance: apiAttendance_,
  queue: apiQueue_,
  duplicate: apiDuplicate_,
  saveReply: apiSaveReply_,
  deleteReply: apiDeleteReply_,
  stats: apiStats_,
  settings: apiSettings_,
  saveSettings: apiSaveSettings_,
  claim: apiClaim_,
  unclaim: apiUnclaim_,
  answer: apiAnswer_,
  status: apiStatus_,
  note: apiNote_,
  ping: apiPing_,
  answered: apiAnswered_,
  file: apiFile_,
  seat: apiSeat_,
  adminAttendance: apiAdminAttendance_,
  adminSeating: apiAdminSeating_,
  publishSeating: apiPublishSeating_,
  deleteExamSeats: apiDeleteExamSeats_,
  moveStudent: apiMoveStudent_,
  noticeLog: apiNoticeLog_,
  sendNotices: apiSendNotices_,
  audit: apiAudit_,
  access: apiAccess_,
  saveAccess: apiSaveAccess_,
  examMail: apiExamMail_,
  myDuty: apiMyDuty_,
  taDuty: apiTaDuty_,
  marks: apiMarks_,
  adminMarks: apiAdminMarks_,
  saveMarksRelease: apiSaveMarksRelease_,
  examDay: apiExamDay_,
  markAbsent: apiMarkAbsent_,
  calendar: apiCalendar_,
  saveEvents: apiSaveEvents_,
  atRisk: apiAtRisk_,
  announce: apiAnnounce_,
  announcements: apiAnnouncements_,
  viewAs: apiViewAs_,
  myStatus: apiMyStatus_,
  deregList: apiDeregList_,
  deregister: apiDeregister_,
  reregister: apiReregister_,
  clearAudit: apiClearAudit_,
  markQuery: apiMarkQuery_,
  markQueries: apiMarkQueries_,
  resolveMarkQuery: apiResolveMarkQuery_,
  notifyMarkQueries: apiNotifyMarkQueries_,
  assignMarkQuery: apiAssignMarkQuery_,
  myMarkQueries: apiMyMarkQueries_,
  evaluators: apiEvaluators_,
  saveEvaluators: apiSaveEvaluators_,
  refreshMarks: apiRefreshMarks_,
};

// ───────────────────────────── STUDENT ACTIONS ─────────────────────────────

/**
 * Who can open the Admin page. The owners (set by setup()) are the admins that and cannot be removed from the page;
 * the Admin page's Access list adds more admins (full control) and viewers (read only: attendance,
 * signature sheets, seating, health). Kept in the ACCESS script property.
 */
function access_() {
  let a = {};
  try { a = JSON.parse(PropertiesService.getScriptProperties().getProperty('ACCESS') || '{}') || {}; } catch (err) { /* none */ }
  const low = v => (Array.isArray(v) ? v : []).map(e => String(e).trim().toLowerCase()).filter(Boolean);
  return { owners: low(owners_()), admins: low(a.admins), viewers: low(a.viewers) };
}

function isAdmin_(email) {
  const a = access_(), e = String(email).toLowerCase();
  return a.owners.indexOf(e) >= 0 || a.admins.indexOf(e) >= 0;
}

function isViewer_(email) {
  return isAdmin_(email) || access_().viewers.indexOf(String(email).toLowerCase()) >= 0;
}

function requireAdmin_(actor) {
  if (!isAdmin_(actor)) throw apiErr_(403, 'Only a course admin can do this.');
}

function requireViewer_(actor) {
  if (!isViewer_(actor)) throw apiErr_(403, 'This page is for course admins.');
}

function apiRole_(actor) {
  const info = roleInfo_(actor);
  info.admin = isAdmin_(actor);
  info.viewer = !info.admin && isViewer_(actor);
  return info;
}

function roleInfo_(actor) {
  const s = staffByEmail_(actor);
  if (s) return { role: s.role === 'Faculty' ? 'Faculty' : 'TA', name: s.name, roll: '' };
  const roll = rollOf_(actor);
  return { role: 'student', name: roll ? roster_().byRoll[roll].name : '', roll: roll };
}

function apiSubmit_(actor, p) {
  const name = clean_(p.name, 100);
  const roll = clean_(p.roll, 20).toUpperCase();
  const medium = clean_(p.medium, 60);
  const category = clean_(p.category, 80);
  const lectureModule = category === CONFIG.LECTURE_CATEGORY ? clean_(p.module, 80) : '';
  const reference = clean_(p.reference, 200);
  const doubt = clean_(p.doubt, 5000);
  const files = Array.isArray(p.files) ? p.files : [];

  if (!name) throw apiErr_(400, 'Please enter your name.');
  if (!roll || (CONFIG.ROLL_PATTERN && !new RegExp(CONFIG.ROLL_PATTERN).test(roll))) {
    throw apiErr_(400, 'Please enter a valid roll number, e.g. B25CS1001.');
  }
  if (CONFIG.MEDIUMS.indexOf(medium) < 0) throw apiErr_(400, 'Please choose your batch.');
  if (CONFIG.CATEGORIES.indexOf(category) < 0) throw apiErr_(400, 'Please choose the type of doubt.');
  if (category === CONFIG.LECTURE_CATEGORY && settings_().modules.indexOf(lectureModule) < 0) {
    throw apiErr_(400, 'Please choose the lecture module.');
  }
  if (!doubt && !files.length) throw apiErr_(400, 'Type your doubt or attach a photo.');
  if (files.length > API.MAX_FILES) throw apiErr_(400, 'At most ' + API.MAX_FILES + ' files.');

  const blobs = decodeFiles_(files);

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let id;
  try {
    const sh = ss_().getSheetByName(QUEUE);
    if (countToday_(sh, actor) >= API.MAX_PER_DAY) {
      throw apiErr_(429, 'Daily limit reached (' + API.MAX_PER_DAY + ' doubts). Please try again tomorrow.');
    }
    id = nextId_();
    const folder = uploadFolder_();
    const links = blobs.map(b => {
      b.blob.setName(id + '_' + (b.i + 1) + '.' + b.ext);
      return 'https://drive.google.com/open?id=' + folder.createFile(b.blob).getId();
    });

    const row = new Array(NCOLS).fill('');
    const put = (h, v) => { row[C[h] - 1] = v; };
    put('ID', id);
    put('Submitted', new Date());
    put('Status', 'Open');
    put('Category', category);
    put('Module', lectureModule);
    put('Reference', reference);
    put('Doubt', doubt);
    put('Photos', links.join('\n'));
    put('Student name', name);
    put('Roll no', roll);
    put('Medium', medium);
    put('Student email', actor);
    put('Send reply', false);
    put('Internal notes', 'via website');
    ensureExtraHeaders_(sh);
    sh.appendRow(row);
    applyRowValidation_(sh, sh.getLastRow());
  } finally {
    lock.releaseLock();
  }

  MailApp.sendEmail({
    to: actor,
    subject: `[${CONFIG.COURSE}] Doubt received — ${id}`,
    body: `Hi ${name},\n\nWe received your doubt (ID ${id}). You will get an email when a TA or the instructor ` +
      `answers it.${p.appUrl ? `\nYou can also track it here: ${p.appUrl}/#my` : ''}\n\nYour doubt:\n` +
      `${doubt || '(photo only)'}\n\n— ${CONFIG.COURSE} teaching team`,
  });
  if (CONFIG.NOTIFY_STAFF_ON_SUBMIT) {
    const to = staff_().map(s => s.email).join(',');
    if (to) MailApp.sendEmail(to, `[${CONFIG.COURSE}] New doubt ${id} — ${category}`,
      `${doubt || '(photo only)'}\n\nDashboard: ${p.appUrl ? p.appUrl + '/ta' : ss_().getUrl()}`);
  }
  return { id: id };
}

function apiMy_(actor) {
  return {
    categories: CONFIG.CATEGORIES, lectureCategory: CONFIG.LECTURE_CATEGORY, modules: settings_().modules,
    mediums: CONFIG.MEDIUMS, rollPattern: CONFIG.ROLL_PATTERN, items: myItems_(actor),
  };
}

function myItems_(actor) {
  return readRows_()
    .filter(r => String(r.v('Student email')).toLowerCase() === actor)
    .map(r => {
      const resolvedVia = r.v('Resolved via');
      const replied = !!r.v('Replied at') || !!resolvedVia;
      return {
        id: r.v('ID'),
        submitted: iso_(r.v('Submitted')),
        status: r.v('Status'),
        category: r.v('Category'),
        module: r.v('Module'),
        reference: r.v('Reference'),
        doubt: r.v('Doubt'),
        photos: String(r.v('Photos') || '').split('\n').filter(String).length,
        answer: replied ? r.v('Answer') : '',
        answerFiles: replied ? fileIds_(r.v('Answer files')).length : 0,
        answeredBy: replied ? r.v('Claimed by') : '',
        resolvedVia: resolvedVia,
        repliedAt: iso_(r.v('Replied at')),
      };
    })
    .reverse();
}

function apiFollowup_(actor, p) {
  const text = clean_(p.text, 3000);
  if (!text) throw apiErr_(400, 'Write your follow-up question.');
  return withRow_(p.id, (sh, r, g, set) => {
    if (String(g('Student email')).toLowerCase() !== actor) throw apiErr_(403, 'This is not your doubt.');
    const stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'dd-MMM HH:mm');
    set('Doubt', String(g('Doubt') || '') + `\n\n[Follow-up ${stamp}] ` + text);
    set('Status', g('Claimed by') ? 'Claimed' : 'Open');
    addNote_(g, set, 'Student follow-up ' + stamp);
    const ta = emailFor_(g('Claimed by'));
    if (ta) {
      MailApp.sendEmail(ta, `[${CONFIG.COURSE}] Follow-up on ${g('ID')}`,
        `${g('Student name')} replied on ${g('ID')}:\n\n${text}\n\n` +
        `Dashboard: ${p.appUrl ? p.appUrl + '/ta#' + g('ID') : ss_().getUrl()}`);
    }
    return { id: g('ID'), status: g('Status') };
  });
}

/**
 * A student withdraws their own doubt before it is answered. The row moves to a
 * "Deleted" sheet rather than vanishing, and a TA who had claimed it is told.
 */
function apiDelete_(actor, p) {
  return withRow_(p.id, (sh, r, g, set, vals) => {
    if (String(g('Student email')).toLowerCase() !== actor) throw apiErr_(403, 'This is not your doubt.');
    if (g('Replied at') || g('Resolved via')) {
      throw apiErr_(409, 'This doubt has already been answered, so it can no longer be deleted.');
    }
    deletedSheet_().appendRow(vals.concat([new Date()]));
    sh.deleteRow(r);
    const ta = emailFor_(g('Claimed by'));
    if (ta) {
      MailApp.sendEmail(ta, `[${CONFIG.COURSE}] ${g('ID')} withdrawn by the student`,
        `${g('Student name')} deleted ${g('ID')} before it was answered. No reply is needed.\n\n` +
        `${g('Doubt') || '(photo only)'}`);
    }
    return { id: g('ID'), deleted: true };
  });
}

function deletedSheet_() {
  const ss = ss_();
  let sh = ss.getSheetByName('Deleted');
  if (!sh) {
    sh = ss.insertSheet('Deleted');
    sh.setFrozenRows(1);
  }
  // Rewritten each time so the header follows EXTRA_COLS when columns are added.
  sh.getRange(1, 1, 1, NCOLS + 1).setValues([COLS.concat(EXTRA_COLS, ['Deleted at'])])
    .setFontWeight('bold').setBackground('#e8eaed');
  return sh;
}

/** A student changes their own doubt while nobody has picked it up yet. Attached photos stay as they are. */
function apiEdit_(actor, p) {
  const doubt = clean_(p.doubt, 5000);
  const category = clean_(p.category, 80);
  const lectureModule = category === CONFIG.LECTURE_CATEGORY ? clean_(p.module, 80) : '';
  if (CONFIG.CATEGORIES.indexOf(category) < 0) throw apiErr_(400, 'Please choose the type of doubt.');
  if (category === CONFIG.LECTURE_CATEGORY && settings_().modules.indexOf(lectureModule) < 0) {
    throw apiErr_(400, 'Please choose the lecture module.');
  }
  return withRow_(p.id, (sh, r, g, set) => {
    if (String(g('Student email')).toLowerCase() !== actor) throw apiErr_(403, 'This is not your doubt.');
    if (g('Status') !== 'Open' || g('Claimed by')) {
      throw apiErr_(409, 'A TA has already picked this up, so it can no longer be edited. Ask a follow-up instead.');
    }
    if (!doubt && !String(g('Photos') || '').trim()) throw apiErr_(400, 'Type your doubt.');
    ensureExtraHeaders_(sh);
    set('Doubt', doubt);
    set('Category', category);
    set('Module', lectureModule);
    addNote_(g, set, 'Edited by student ' + Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'dd-MMM HH:mm'));
    return { id: g('ID') };
  });
}

// ───────────────────────────── ATTENDANCE ─────────────────────────────

/**
 * The signed-in student's own attendance, read from the class register. Columns are found by
 * header text, never by position: the row holding "Roll Number" is the header, class columns
 * are headed C1, C2, …, and the row above gives their dates.
 * Marks: Y present, N absent, E excused (not counted either way), N/A not applicable, blank
 * not recorded. A class counts as held once anyone has a Y, N or E in it.
 */
function apiAttendance_(actor) {
  const roll = actorRoll_(actor);
  const cache = CacheService.getScriptCache();
  const key = 'att_' + dataVer_() + '_' + roll;
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const out = attendanceFor_(roll);
  try { cache.put(key, JSON.stringify(out), 300); } catch (err) { /* too big to cache: fine */ }
  return out;
}

let registerMemo_ = null; // the register's tabs, read once per execution
function registerTabs_() {
  if (registerMemo_) return registerMemo_;
  const book = attendanceBook_();
  const pref = book.getSheetByName(course_().attendanceTab);
  const tabs = (pref ? [pref] : []).concat(book.getSheets().filter(sh => sh !== pref));
  registerMemo_ = tabs.map(sh => { const grid = sh.getDataRange().getDisplayValues(); return { sh: sh, grid: grid, reg: parseRegister_(grid) }; });
  return registerMemo_;
}

function attendanceFor_(roll) {
  const threshold = CONFIG.ATTENDANCE_THRESHOLD;
  for (const tab of registerTabs_()) {
    const sh = tab.sh, grid = tab.grid, reg = tab.reg;
    if (!reg) continue;
    const row = grid.slice(reg.header + 1).find(r => String(r[reg.rollCol]).trim().toUpperCase() === roll);
    if (!row) continue;

    // L is leave: not attended, so it counts against the percentage exactly as the register's own % does
    // (Y / (Y + N + L)), but it is shown as leave rather than as an absence.
    let present = 0, absent = 0, leave = 0, excused = 0, notApplicable = 0;
    const sessions = reg.sessions.filter(s => s.held).map(s => {
      const m = String(row[s.col] || '').trim().toUpperCase();
      const mark = m === 'Y' ? 'Y' : m === 'N' ? 'N' : m === 'L' ? 'L' : m === 'E' ? 'E' : m === 'N/A' ? 'NA' : '';
      if (mark === 'Y') present++; else if (mark === 'N') absent++; else if (mark === 'L') leave++; else if (mark === 'E') excused++; else if (mark === 'NA') notApplicable++;
      return { label: s.label, date: s.date, mark: mark };
    });
    const counted = present + absent + leave;
    const percent = counted ? Math.round(present / counted * 1000) / 10 : null;
    const remaining = reg.sessions.filter(s => !s.held).length;
    // Classes in a row needed to reach the threshold: (present + k) / (counted + k) >= t.
    const t = threshold / 100;
    const toRecover = percent === null || percent >= threshold ? 0 : Math.ceil((t * counted - present) / (1 - t) - 1e-9);
    const best = counted + remaining ? Math.round((present + remaining) / (counted + remaining) * 1000) / 10 : null;
    return {
      found: true,
      name: reg.nameCol >= 0 ? String(row[reg.nameCol]).trim() : '',
      batch: reg.batchCol >= 0 ? String(row[reg.batchCol]).trim() : sh.getName(),
      threshold: threshold,
      held: sessions.length,
      present: present, absent: absent, leave: leave, excused: excused, notApplicable: notApplicable,
      percent: percent,
      remaining: remaining,
      toRecover: toRecover,
      canReach: toRecover <= remaining,
      level: attendanceLevel_(absent + leave),
      bestPossible: best,
      asOf: sessions.length ? sessions[sessions.length - 1].date : '',
      sessions: sessions,
    };
  }
  return { found: false, threshold: threshold };
}

/** Run from the editor to check the register is readable. Logs counts only, never a student's marks. */
function checkAttendanceRegister() {
  const book = attendanceBook_();
  const lines = book.getSheets().map(sh => {
    const grid = sh.getDataRange().getDisplayValues();
    const reg = parseRegister_(grid);
    if (!reg) return sh.getName() + ': not a register tab';
    const students = grid.slice(reg.header + 1).filter(r => rollRe_().test(String(r[reg.rollCol]).trim())).length;
    const held = reg.sessions.filter(x => x.held);
    return sh.getName() + ': ' + students + ' students, ' + reg.sessions.length + ' class columns, ' + held.length +
      ' held' + (held.length ? ', last held ' + held[held.length - 1].label + ' on ' + held[held.length - 1].date : '') +
      (reg.batchCol >= 0 ? ', has a Batch column' : '');
  });
  const text = lines.join('\n') || 'No tabs.';
  Logger.log(text);
  return text;
}

/** Locates the header row and the class columns of a register tab, or null if it is not one. */
function parseRegister_(grid) {
  // Headings come from Settings › Course (registerRoll, registerClass) when a register uses its own names.
  const rollRe = headingRe_(course_().registerRoll, /^roll\s*number$/i);
  const classRe = headingRe_(course_().registerClass, /^C\d+$/i);
  const header = grid.findIndex(r => r.some(c => rollRe.test(String(c).trim())));
  if (header < 0) return null;
  const h = grid[header].map(c => String(c).trim());
  const find = re => h.findIndex(c => re.test(c));
  const rollCol = find(rollRe);
  const dates = header > 0 ? grid[header - 1] : [];
  const body = grid.slice(header + 1);
  const sessions = [];
  h.forEach((c, col) => {
    if (!classRe.test(c)) return;
    const held = body.some(r => /^(Y|N|E|L)$/i.test(String(r[col]).trim()));
    // Classes are always labelled C1, C2, ... in order, whatever the register calls them.
    const label = /^C\d+$/i.test(c) ? c.toUpperCase() : 'C' + (sessions.length + 1);
    sessions.push({ col: col, label: label, date: String(dates[col] || '').trim(), held: held, heading: c });
  });
  if (!sessions.length) return null;
  return { header: header, rollCol: rollCol, nameCol: find(/^name$/i), batchCol: find(/^batch$/i), sessions: sessions };
}

// ───────────────────────────── ATTENDANCE NOTICES ─────────────────────────────
/** Absences that trigger each notice level, as in the course's own mail-out (mailer.ATTENDANCE_LEVELS). */
const ATTENDANCE_LEVELS_ = [[5, 'L1'], [9, 'L2'], [13, 'L3']];
function attendanceLevel_(absent) {
  let hit = '';
  ATTENDANCE_LEVELS_.forEach(l => { if (absent >= l[0]) hit = l[1]; });
  return hit;
}

// ───────────────────────────── ADMIN: WHOLE REGISTER ─────────────────────────────
// Roll numbers are checked against the pattern in Settings › Course (rollRe_ in Course.gs).

/**
 * Every student on the register, batch by batch in register order, with one mark per class:
 * Y, N, E, A (N/A) or . (blank). The batch tabs are the register; a tab with a Batch column
 * (Combined) is a copy of them and is read only when there are no batch tabs.
 */
function apiAdminAttendance_(actor, p) {
  requireViewer_(actor);
  const cache = CacheService.getScriptCache();
  if (!p.fresh) {
    const hit = cache.get('admin_att');
    if (hit) return JSON.parse(hit);
  }
  const out = registerAll_();
  try { cache.put('admin_att', JSON.stringify(out), 120); } catch (err) { /* too big to cache: fine */ }
  return out;
}

function registerAll_() {
  const book = attendanceBook_();
  const regs = book.getSheets().map(sh => {
    const grid = sh.getDataRange().getDisplayValues();
    const reg = parseRegister_(grid);
    return reg ? { sh: sh, grid: grid, reg: reg } : null;
  }).filter(Boolean);
  const batchTabs = regs.filter(x => x.reg.batchCol < 0);
  const use = batchTabs.length ? batchTabs : regs.slice(0, 1);
  if (!use.length) throw apiErr_(500, 'The class register has no tab with a "Roll Number" header.');

  const classes = [], byLabel = {};
  use.forEach(x => x.reg.sessions.forEach(s => {
    let c = byLabel[s.label];
    if (!c) { c = byLabel[s.label] = { label: s.label, date: s.date }; classes.push(c); }
    if (!c.date && s.date) c.date = s.date;
  }));
  classes.sort((a, b) => Number(a.label.slice(1)) - Number(b.label.slice(1)));
  const at = {};
  classes.forEach((c, i) => { at[c.label] = i; });

  const students = [], seen = {}, duplicates = [];
  use.forEach(x => {
    const reg = x.reg;
    x.grid.slice(reg.header + 1).forEach(r => {
      const roll = String(r[reg.rollCol]).trim().toUpperCase();
      if (!rollRe_().test(roll)) return;
      if (seen[roll]) { duplicates.push(roll + ' (' + seen[roll] + ' and ' + x.sh.getName() + ')'); return; }
      seen[roll] = x.sh.getName();
      const marks = classes.map(() => '.');
      reg.sessions.forEach(s => {
        const m = String(r[s.col] || '').trim().toUpperCase();
        marks[at[s.label]] = m === 'Y' ? 'Y' : m === 'N' ? 'N' : m === 'L' ? 'L' : m === 'E' ? 'E' : m === 'N/A' ? 'A' : '.';
      });
      students.push({
        roll: roll,
        name: reg.nameCol >= 0 ? String(r[reg.nameCol]).trim() : '',
        batch: reg.batchCol >= 0 ? String(r[reg.batchCol]).trim() : x.sh.getName(),
        marks: marks.join(''),
      });
    });
  });
  return {
    threshold: CONFIG.ATTENDANCE_THRESHOLD,
    levels: ATTENDANCE_LEVELS_,
    classes: classes,
    students: students,
    source: use.map(x => x.sh.getName()),
    duplicates: duplicates,
    deregistered: Object.keys(deregMap_()),
    readAt: new Date().toISOString(),
  };
}

// ───────────────────────────── SEATING ─────────────────────────────
/*
 * Two tabs in the Doubt Desk sheet, filled by the local seating dashboard (service account)
 * or by a CSV upload on the Admin page:
 *   Seating     Roll | Name | Cohort | Room | Block | Seat | Published
 *   Exam seats  Exam | When | Roll | Name | Room | Block | Seat | Published
 * Classroom seating is by block: students are told room and block, never a seat number.
 */
const SEAT_TAB_ = 'Seating';
const EXAM_TAB_ = 'Exam seats';
const SEAT_HEAD_ = ['Roll', 'Name', 'Cohort', 'Room', 'Block', 'Seat', 'Published'];
const EXAM_HEAD_ = ['Exam', 'When', 'Roll', 'Name', 'Room', 'Block', 'Seat', 'Published'];
// Written by the seating dashboard: every block's seat count, so a move cannot overfill one.
const ROOMS_TAB_ = 'Rooms';
// Moves made on the portal; the seating dashboard applies them to allocation.csv and fills Applied.
const MOVES_TAB_ = 'Seat moves';
const MOVES_HEAD_ = ['Time', 'Roll', 'Name', 'From cohort', 'From room', 'From block', 'To cohort', 'To room', 'To block', 'By', 'Note', 'Applied', 'Mailed'];

function readTab_(name, key) {
  key = key || 'Roll';
  const sh = ss_().getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const g = sh.getDataRange().getDisplayValues();
  const h = g[0].map(x => String(x).trim());
  return g.slice(1).map(r => {
    const o = {};
    h.forEach((k, i) => { o[k] = String(r[i] == null ? '' : r[i]).trim(); });
    if ('Roll' in o) o.Roll = String(o.Roll || '').toUpperCase();
    return o;
  }).filter(o => o[key]);
}

/** The signed-in student's classroom block and exam seats. */
function apiSeat_(actor) {
  const roll = actorRoll_(actor);
  const cache = CacheService.getScriptCache();
  const hit = cache.get('seat_' + roll);
  if (hit) return JSON.parse(hit);
  const c = readTab_(SEAT_TAB_).find(o => o.Roll === roll);
  const exams = readTab_(EXAM_TAB_).filter(o => o.Roll === roll)
    .map(o => ({ exam: o.Exam, when: o.When, room: o.Room, block: o.Block, seat: o.Seat }));
  const out = { classroom: c ? { room: c.Room, block: c.Block, cohort: c.Cohort, published: c.Published } : null, exams: exams };
  try { cache.put('seat_' + roll, JSON.stringify(out), 300); } catch (err) { /* fine */ }
  return out;
}

/** Everything published, for the Admin page and for signature sheets grouped by block. */
function apiAdminSeating_(actor) {
  requireViewer_(actor);
  const classroom = readTab_(SEAT_TAB_).map(o => ({ roll: o.Roll, name: o.Name, cohort: o.Cohort, room: o.Room, block: o.Block, seat: o.Seat, published: o.Published }));
  const exams = {}, order = [];
  readTab_(EXAM_TAB_).forEach(o => {
    let e = exams[o.Exam];
    if (!e) { e = exams[o.Exam] = { exam: o.Exam, when: o.When, published: o.Published, rows: [] }; order.push(o.Exam); }
    e.rows.push({ roll: o.Roll, name: o.Name, room: o.Room, block: o.Block, seat: o.Seat });
  });
  const rooms = readTab_(ROOMS_TAB_, 'Room').map(o => ({ room: o.Room, block: o.Block, cohort: o.Cohort, seats: Number(o.Seats) || 0 }));
  const moves = readTab_(MOVES_TAB_, 'Time').slice(-50).reverse().map(o => ({
    time: o.Time, roll: o.Roll, name: o.Name, from: o['From room'] + ' ' + o['From block'], to: o['To room'] + ' ' + o['To block'],
    fromCohort: o['From cohort'], toCohort: o['To cohort'], by: o.By, note: o.Note, applied: o.Applied, mailed: o.Mailed || '',
  }));
  return { classroom: classroom, exams: order.map(k => exams[k]), rooms: rooms, moves: moves };
}

/**
 * Moves one student to another block, in the same room or the other batch's room.
 * Updates the Seating tab (seat left blank: the seating dashboard gives the seat when it pulls
 * the move), and appends the move to "Seat moves" so the dashboard can apply it to allocation.csv.
 */
function apiMoveStudent_(actor, p) {
  requireAdmin_(actor);
  const roll = clean_(p.roll, 20).toUpperCase();
  const room = clean_(p.room, 30), block = clean_(p.block, 20), note = clean_(p.note, 200);
  if (!rollRe_().test(roll)) throw apiErr_(400, 'Choose a student.');
  if (!room || !block) throw apiErr_(400, 'Choose the new room and block.');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rows = readTab_(SEAT_TAB_);
    const cur = rows.find(o => o.Roll === roll);
    if (!cur) throw apiErr_(404, roll + ' has no classroom seat on the portal. Publish classroom seating first.');
    if (cur.Room === room && cur.Block === block) throw apiErr_(400, roll + ' is already in ' + room + ', Block ' + block + '.');
    const rooms = readTab_(ROOMS_TAB_, 'Room');
    const known = rooms.find(o => o.Room === room && o.Block === block);
    if (rooms.length && !known) throw apiErr_(400, 'There is no Block ' + block + ' in ' + room + '.');
    const seats = known ? Number(known.Seats) || 0 : 0;
    const there = rows.filter(o => o.Room === room && o.Block === block).length;
    if (seats && there >= seats && !p.force) throw apiErr_(409, room + ', Block ' + block + ' is full (' + there + ' of ' + seats + ' seats).');
    const cohort = (known && known.Cohort) || (rows.find(o => o.Room === room) || {}).Cohort || '';
    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
    const vals = rows.map(o => o.Roll === roll
      ? [o.Roll, o.Name, cohort, room, block, '', now]
      : [o.Roll, o.Name, o.Cohort, o.Room, o.Block, o.Seat, o.Published]);
    writeTab_(SEAT_TAB_, SEAT_HEAD_, vals, () => false);
    let mailed = '';
    if (p.notify) {
      const m = transitionMail_(roll, cur.Name, cur.Block, cur.Room, block, room, cohort, clean_(p.effective, 60));
      try {
        MailApp.sendEmail({ to: m.to, subject: m.subject, body: m.body });
        mailed = now;
        logNotice_(roll, 'seat_transition', '', m.subject, 'sent', actor);
      } catch (err) {
        logNotice_(roll, 'seat_transition', '', m.subject, 'failed: ' + err.message, actor);
      }
    }
    appendRow_(MOVES_TAB_, MOVES_HEAD_, [now, roll, cur.Name, cur.Cohort, cur.Room, cur.Block, cohort, room, block, actor, note, '', mailed]);
    audit_(actor, 'Student moved', roll + ': ' + cur.Room + ' ' + cur.Block + ' → ' + room + ' ' + block + (note ? ' (' + note + ')' : '') + (mailed ? ', mailed' : ''));
    CacheService.getScriptCache().remove('seat_' + roll);
  } finally {
    lock.releaseLock();
  }
  return apiAdminSeating_(actor);
}

function appendRow_(name, head, row) {
  const book = ss_();
  let sh = book.getSheetByName(name);
  if (!sh) {
    sh = book.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  sh.getRange(sh.getLastRow() + 1, 1, 1, head.length).setNumberFormat('@').setValues([row]);
}

/** Replaces the classroom seating, or one exam's seats (p.kind = 'classroom' | 'exam'). */
function apiPublishSeating_(actor, p) {
  requireAdmin_(actor);
  publishSeatingCore_(actor, p);
  return apiAdminSeating_(actor);
}

/** Shared by the Admin page and the seating dashboard's token: writes the Seating or Exam seats tab. */
function publishSeatingCore_(actor, p) {
  const rows = (Array.isArray(p.rows) ? p.rows : []).filter(r => r && rollRe_().test(String(r.roll || '').trim()));
  if (!rows.length) throw apiErr_(400, 'No rows with a valid roll number.');
  if (rows.length > 3000) throw apiErr_(400, 'Too many rows.');
  const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
  const roll = r => String(r.roll).trim().toUpperCase();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (p.kind === 'exam') {
      const exam = clean_(p.exam, 80);
      if (!exam) throw apiErr_(400, 'Give the exam a name.');
      const when = clean_(p.when, 60);
      writeTab_(EXAM_TAB_, EXAM_HEAD_, rows.map(r => [exam, when, roll(r), clean_(r.name, 80), clean_(r.room, 30), clean_(r.block, 20), clean_(r.seat, 20), now]),
        old => old[0] !== exam);
    } else {
      // Replaces the rooms in this upload; other rooms' seating stays.
      const vals = rows.map(r => [roll(r), clean_(r.name, 80), clean_(r.cohort, 30), clean_(r.room, 30), clean_(r.block, 20), clean_(r.seat, 20), now]);
      if (vals.some(v => !v[3] || !v[4])) throw apiErr_(400, 'Every row needs a room and a block.');
      const rooms = vals.map(v => v[3]);
      const rollsNew = {};
      vals.forEach(v => { rollsNew[v[0]] = true; });
      writeTab_(SEAT_TAB_, SEAT_HEAD_, vals, old => rooms.indexOf(old[3]) < 0 && !rollsNew[String(old[0]).toUpperCase()]);
    }
  } finally {
    lock.releaseLock();
  }
  audit_(actor, p.kind === 'exam' ? 'Exam seats published' : 'Classroom seating published',
    (p.kind === 'exam' ? clean_(p.exam, 80) + ': ' : '') + rows.length + ' students' + (actor === 'seating dashboard' ? ' (from the seating dashboard)' : ' (upload on the Admin page)'));
  return { published: rows.length, kind: p.kind === 'exam' ? 'exam' : 'classroom' };
}

function apiDeleteExamSeats_(actor, p) {
  requireAdmin_(actor);
  const exam = clean_(p.exam, 80);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { writeTab_(EXAM_TAB_, EXAM_HEAD_, [], old => old[0] !== exam); } finally { lock.releaseLock(); }
  audit_(actor, 'Exam seats removed', exam);
  return apiAdminSeating_(actor);
}

/** Rewrites a tab as header + kept old rows + new rows, all as plain text. */
function writeTab_(name, head, rows, keep) {
  const book = ss_();
  const sh = book.getSheetByName(name) || book.insertSheet(name);
  const last = sh.getLastRow();
  const old = last > 1 ? sh.getRange(2, 1, last - 1, head.length).getDisplayValues().filter(keep) : [];
  const all = old.concat(rows);
  sh.clearContents();
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  if (all.length) sh.getRange(2, 1, all.length, head.length).setNumberFormat('@').setValues(all);
  sh.setFrozenRows(1);
}

// ───────────────────────────── MAIL: THE COURSE'S AGREED WORDING ─────────────────────────────
/*
 * Ported line for line from the seating dashboard's mailer.py (build_transition_mail,
 * build_attendance_mail). The wording is the course's own: change it there and here together.
 */
const MAIL_ = {
  get COURSE() { return course_().code + ' ' + course_().title; },
  get CODE() { return course_().code; },
  get SESSION() { return course_().session; },
  get CC() { return instructorEmails_(); },          // the course instructors (Settings › Course)
  get ATTENDANCE_SIGNATURE() { return course_().attendanceSignature; },
  LEVEL_NOTE: {
    L2: 'This is a second notice - your absences have increased since the last one.',
    L3: 'This is a final notice. Please meet the course instructor before the next class.',
  },
};
const NOTICE_TAB_ = 'Notice log';
const NOTICE_HEAD_ = ['Time', 'Roll', 'Kind', 'Level', 'Subject', 'Status', 'By'];

const pct_ = v => { if (v === null || v === undefined) return '-'; const o = (Math.round(Number(v) * 10) / 10).toFixed(1); return o.slice(-2) === '.0' ? o.slice(0, -2) : o; };
const classes_ = n => (Number(n) === 1 ? '1 class' : Number(n) + ' classes');
const cleanName_ = n => String(n || '').split(/\s+/).filter(Boolean).join(' ');

function transitionMail_(roll, name, oldBlock, oldRoom, newBlock, room, medium, effective) {
  const whereNew = 'Block ' + newBlock + (room ? ' in ' + room : '');
  const whereOld = oldBlock ? 'Block ' + oldBlock + ((oldRoom || room) ? ' in ' + (oldRoom || room) : '') : '';
  name = cleanName_(name);
  const lines = ['Dear ' + (name || roll) + ',', ''];
  lines.push(whereOld ? 'Your seating block for ' + MAIL_.COURSE + ' has been changed from ' + whereOld + ' to ' + whereNew + '.'
    : 'Your seating block for ' + MAIL_.COURSE + ' is ' + whereNew + '.');
  if (medium) lines.push('Batch/medium: ' + medium + '.');
  if (effective) lines.push('Effective from: ' + effective + '.');
  lines.push('', 'Seating is allotted block-wise - sit anywhere inside your block, and sign the attendance sheet for that block only. ' +
    'Attendance already recorded against your previous block is unaffected.', '', 'Write back to this address if this does not look right.');
  const body = lines.join('\n') + '\n- ' + MAIL_.COURSE + ' Course Office\n' + MAIL_.SESSION + '\n';
  const subject = MAIL_.COURSE + ' - seating block updated: Block ' + newBlock;
  if (/\b[A-Z]-\d{2,3}\b/.test(body + subject)) throw apiErr_(500, 'A transition mail must not name a seat.');
  return { to: emailOf_(roll), subject: subject, body: body };
}


/** One student's figures from the whole register, the same arithmetic as the Admin page. */
function figures_(reg) {
  const held = {};
  reg.students.forEach(s => {
    const h = held[s.batch] = held[s.batch] || reg.classes.map(() => false);
    for (let i = 0; i < reg.classes.length; i++) if ('YNEL'.indexOf(s.marks[i] || '.') >= 0) h[i] = true;
  });
  return reg.students.map(s => {
    const h = held[s.batch];
    let present = 0, absent = 0, last = -1;
    for (let i = 0; i < reg.classes.length; i++) {
      if (!h[i]) continue;
      last = i;
      if (s.marks[i] === 'Y') present++; else if (s.marks[i] === 'N' || s.marks[i] === 'L') absent++; // leave counts as not attended
    }
    const heldN = h.filter(Boolean).length;
    return { roll: s.roll, name: s.name, batch: s.batch, present: present, absent: absent, held: heldN,
      remaining: reg.classes.length - heldN, asof: last >= 0 ? (reg.classes[last].date || reg.classes[last].label) : '' };
  });
}

function attendanceMail_(f, o) {
  const t = Number(o.threshold), tt = t / 100;
  const counted = f.present + f.absent;
  const percent = counted ? f.present / counted * 100 : null;
  const total = f.present + f.absent + f.remaining;
  const best = total ? (f.present + f.remaining) / total * 100 : null;
  const reachable = best !== null && best >= t - 1e-9;
  const needed = Math.max(0, Math.ceil((tt * counted - f.present) / (1 - tt) - 1e-9));
  const name = cleanName_(f.name);
  const who = name ? name + ' (' + f.roll + ')' : f.roll;
  const asofBit = f.asof ? 'As of ' + f.asof + ' (' + classes_(f.held) + ' held)' : 'After ' + classes_(f.held) + ' held';
  let subject, lines;
  if (reachable) {
    subject = MAIL_.CODE + ' attendance below ' + pct_(t) + '%: action needed';
    lines = ['Dear ' + who + ',', '',
      'This is a reminder about your attendance in ' + MAIL_.COURSE + '. ' + asofBit + ', your attendance is ' + pct_(percent) +
        '%. You were present for ' + classes_(f.present) + ' and absent for ' + f.absent + '. Excused absences are not counted.', '',
      'The minimum requirement is ' + pct_(t) + '%. You can still meet it: you ' +
        (needed === 1 ? 'need to attend the next class' : 'need to attend the next ' + classes_(needed) + ' in a row') +
        ' to get back to ' + pct_(t) + '%. After that, keep attending regularly so you stay above it. ' + classes_(f.remaining) +
        ' remain' + (f.remaining === 1 ? 's' : '') + ' in the course.', '',
      'If any of your absences were for medical or other valid reasons, please send supporting documents to the course ' +
        'instructor or me as soon as possible, so they can be recorded as excused.'];
  } else {
    subject = MAIL_.CODE + ' attendance shortfall: please meet the course instructor';
    const meet = o.meetBy ? 'by ' + o.meetBy : 'as soon as possible';
    const docs = (o.documentsBy || o.meetBy) ? 'by ' + (o.documentsBy || o.meetBy) : 'as soon as possible';
    lines = ['Dear ' + who + ',', '',
      'I am writing about your attendance in ' + MAIL_.COURSE + '. ' + asofBit + ', your attendance is ' + pct_(percent) +
        '%. You were present for ' + classes_(f.present) + ' and absent for ' + f.absent + '.', '',
      'Even if you attend all ' + f.remaining + ' remaining ' + (f.remaining === 1 ? 'class' : 'classes') + ', the highest you can reach is ' +
        pct_(best) + '%. That is below the ' + pct_(t) + '% requirement.', '',
      'Please:', '',
      '1. Attend every remaining class from now on.',
      '2. Meet the course instructors ' + meet + ' to discuss your situation.',
      '3. Submit supporting documents ' + docs + ' if any absences were for medical or other valid reasons. They can be recorded ' +
        'as excused, which changes your percentage.'];
    if (o.consequence) lines.push('', o.consequence);
  }
  const step = MAIL_.LEVEL_NOTE[f.level] || '';
  if (step) lines.push('', step);
  if (o.note) lines.push('', o.note);
  lines.push('', 'Regards,', MAIL_.ATTENDANCE_SIGNATURE);
  return { to: emailOf_(f.roll), cc: MAIL_.CC, subject: subject, body: lines.join('\n') + '\n',
    reachable: reachable, kind: 'attendance_shortfall_' + f.level, percent: percent, needed: needed, best: best };
}

function logNotice_(roll, kind, level, subject, status, by) {
  appendRow_(NOTICE_TAB_, NOTICE_HEAD_, [Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm'), roll, kind, level, subject, status, by]);
}

/** Every notice sent (from here, or copied in from the seating dashboard's mail log). */
function apiNoticeLog_(actor) {
  requireViewer_(actor);
  return readTab_(NOTICE_TAB_).map(o => ({ time: o.Time, roll: o.Roll, kind: o.Kind, level: o.Level, subject: o.Subject, status: o.Status, by: o.By }));
}

/**
 * Attendance notices. p.rolls: who; p.mode 'preview' (returns the messages, sends nothing) or 'send'.
 * Figures are recomputed here from the register, never taken from the page.
 */
function apiSendNotices_(actor, p) {
  if (p.mode === 'send') requireAdmin_(actor); else requireViewer_(actor);
  const rolls = (Array.isArray(p.rolls) ? p.rolls : []).map(r => String(r).toUpperCase()).filter(r => rollRe_().test(r));
  if (!rolls.length) throw apiErr_(400, 'Choose at least one student.');
  if (p.mode === 'send' && rolls.length > 40) throw apiErr_(400, 'At most 40 at a time.');
  const reg = registerAll_();
  const levels = reg.levels.slice().sort((a, b) => a[0] - b[0]);
  const byRoll = {};
  figures_(reg).forEach(f => { byRoll[f.roll] = f; });
  const dereg = deregMap_();
  const opts = { threshold: reg.threshold, meetBy: clean_(p.meetBy, 60), documentsBy: clean_(p.documentsBy, 60),
    consequence: clean_(p.consequence, 600), note: clean_(p.note, 1500) };
  const out = [];
  rolls.forEach(roll => {
    const f = byRoll[roll];
    if (!f) { out.push({ roll: roll, status: 'not on the register' }); return; }
    if (dereg[roll]) { out.push({ roll: roll, status: 'deregistered: no notice sent' }); return; }
    f.level = '';
    levels.forEach(l => { if (f.absent >= l[0]) f.level = l[1]; });
    if (!f.level) { out.push({ roll: roll, status: 'no notice level reached' }); return; }
    const m = attendanceMail_(f, opts);
    const item = { roll: roll, name: f.name, level: f.level, reachable: m.reachable, to: m.to, cc: m.cc, subject: m.subject, body: m.body };
    if (p.mode === 'send') {
      try {
        MailApp.sendEmail({ to: m.to, cc: m.cc, subject: m.subject, body: m.body });
        item.status = 'sent';
      } catch (err) {
        item.status = 'failed: ' + err.message;
      }
      logNotice_(roll, m.kind, f.level, m.subject, item.status, actor);
    } else {
      item.status = 'preview';
    }
    out.push(item);
  });
  if (p.mode === 'send') {
    const sent = out.filter(x => x.status === 'sent').length;
    audit_(actor, 'Attendance notices sent', sent + ' sent, ' + (out.length - sent) + ' not: ' + out.map(x => x.roll + (x.level ? ' ' + x.level : '')).join(', ').slice(0, 300));
  }
  return { items: out, quota: MailApp.getRemainingDailyQuota() };
}

// ───────────────────────────── EXAM SEATING MAIL ─────────────────────────────
/*
 * One mail per block, in every room (mailer.build_exam_block_mail). A hall read by rows and
 * columns (block published as "Row n") has no blocks to name, so it gets one mail for the room.
 * Students in To (the course's choice; Bcc on request), instructors in Cc, that block's TAs in
 * Bcc when the TA duty tab has the exam. Apps Script allows 50 recipients a message, so a big
 * block goes out as several copies of the same mail.
 */
const TA_TAB_ = 'TA duty';

function examGroups_(exam) {
  const rows = readTab_(EXAM_TAB_).filter(o => o.Exam === exam);
  if (!rows.length) throw apiErr_(404, 'No seats published for ' + exam + '.');
  const groups = {}, order = [];
  rows.forEach(o => {
    const rowCol = /^row\b/i.test(o.Block);
    const key = rowCol ? o.Room : o.Room + ' · ' + o.Block;
    if (!groups[key]) { groups[key] = { key: key, room: o.Room, block: rowCol ? '' : o.Block, rowCol: rowCol, when: o.When, rows: [] }; order.push(key); }
    groups[key].rows.push(o);
  });
  return order.sort().map(k => groups[k]);
}

function examMail_(exam, g, withSeats) {
  const blockLabel = g.block ? (/^(row|block)\b/i.test(g.block) ? g.block : 'Block ' + g.block) : '';
  const where = blockLabel ? g.room + ', ' + blockLabel : g.room;
  const lines = ['Dear students,', '', 'Your seating for ' + MAIL_.COURSE + ' - ' + exam + ':', '    ' + where];
  if (g.when) lines.push('    ' + g.when);
  lines.push('', 'Carry your Institute ID card and reach the room at least ten minutes before the start time. ' +
    'Sit in your own seat - seats are checked against the seating list.');
  if (g.rowCol) lines.push('', 'Seats in this room are numbered by row and column, not by block: find your row first, then count along it.');
  if (withSeats) {
    const pairs = g.rows.map(o => o.Roll + '  ' + (g.rowCol ? o.Block + ', Seat ' + o.Seat : o.Seat));
    const width = Math.max.apply(null, pairs.map(x => x.length)) + 4;
    lines.push('', 'Your seat number:');
    for (let i = 0; i < pairs.length; i += 2) {
      lines.push('    ' + (pairs[i] + ' '.repeat(Math.max(0, width - pairs[i].length))) + (pairs[i + 1] || ''));
    }
  }
  lines.push('', 'You can also check your position by entering roll number on this web page: ' + portalUrl_());
  lines.push('', 'Course instructors: ' + instructorNames_(), '', 'Best Regards,', course_().signature);
  return { subject: MAIL_.COURSE + ' - ' + exam + ': seating for ' + where, body: lines.join('\n') + '\n', where: where };
}

/** TA rolls posted to one group of one exam, from the TA duty tab ("-" is a room-level post). */
function examTAs_(exam, g) {
  return readTab_(TA_TAB_).filter(o => o.Kind === 'Exam' && o.Exam === exam && o.Room === g.room &&
    (!g.block || o.Block === g.block || o.Block === '-' || g.rowCol)).map(o => emailOf_(o.Roll));
}

function apiExamMail_(actor, p) {
  if (p.mode === 'send') requireAdmin_(actor); else requireViewer_(actor);
  const exam = clean_(p.exam, 80);
  const groups = examGroups_(exam);
  const pick = Array.isArray(p.groups) && p.groups.length ? p.groups.map(String) : groups.map(g => g.key);
  const inBcc = p.studentsIn === 'bcc';
  const sentBefore = {};
  readTab_(NOTICE_TAB_).forEach(n => { if (n.Kind === 'exam_seating:' + exam && n.Status === 'sent') sentBefore[n.Roll] = n.Time; });
  const out = [];
  groups.filter(g => pick.indexOf(g.key) >= 0).forEach(g => {
    const m = examMail_(exam, g, !!p.withSeats);
    const tas = examTAs_(exam, g).filter((e, i, a) => a.indexOf(e) === i);
    const studs = g.rows.map(o => emailOf_(o.Roll));
    const room = 50 - 2 - tas.length; // 50 recipients a message: instructors in Cc, TAs in Bcc
    const parts = [];
    for (let i = 0; i < studs.length; i += room) parts.push(studs.slice(i, i + room));
    const item = { key: g.key, where: m.where, students: studs.length, tas: tas.length, messages: parts.length,
      already: g.rows.filter(o => sentBefore[o.Roll]).length, subject: m.subject, body: m.body };
    if (p.mode === 'send') {
      let ok = 0;
      parts.forEach((list, i) => {
        const msg = { subject: m.subject, body: m.body, cc: MAIL_.CC };
        if (inBcc) { msg.to = MAIL_.CC.split(',')[0]; msg.cc = MAIL_.CC.split(',').slice(1).join(','); msg.bcc = list.concat(tas).join(','); }
        else { msg.to = list.join(','); if (tas.length) msg.bcc = tas.join(','); }
        let status = 'sent';
        try { MailApp.sendEmail(msg); ok++; } catch (err) { status = 'failed: ' + err.message; }
        g.rows.slice(i * room, i * room + list.length).forEach(o => logNotice_(o.Roll, 'exam_seating:' + exam, '', m.subject, status, actor));
      });
      item.status = ok === parts.length ? 'sent' : ok ? 'partly sent' : 'failed';
    } else {
      item.status = 'preview';
    }
    out.push(item);
  });
  if (p.mode === 'send') {
    audit_(actor, 'Exam seating mailed', exam + ': ' + out.map(x => x.where + ' (' + x.students + ', ' + x.status + ')').join('; ').slice(0, 450));
  }
  return { items: out, quota: MailApp.getRemainingDailyQuota() };
}

// ───────────────────────────── TA DUTY ─────────────────────────────
/*
 * TA duty tab, written by the seating dashboard:
 *   Kind (Weekly | Exam) | Exam | When | Roll | Name | Duty | Room | Block | Detail | Published
 * Weekly rows come from the TA duty workbook; Exam rows from each saved exam's postings.
 */
function apiMyDuty_(actor) {
  requireStaff_(actor);
  const roll = actorRoll_(actor);
  const rows = readTab_(TA_TAB_).filter(o => o.Roll === roll);
  return {
    weekly: rows.filter(o => o.Kind === 'Weekly').map(o => ({ duty: o.Duty, day: o.Block, detail: o.Detail })),
    exams: rows.filter(o => o.Kind === 'Exam').map(o => ({ exam: o.Exam, when: o.When, duty: o.Duty, room: o.Room, block: o.Block, detail: o.Detail })),
  };
}

function apiTaDuty_(actor) {
  requireViewer_(actor);
  return readTab_(TA_TAB_).map(o => ({ kind: o.Kind, exam: o.Exam, when: o.When, roll: o.Roll, name: o.Name, duty: o.Duty, room: o.Room, block: o.Block, detail: o.Detail }));
}

// ───────────────────────────── MARKS (GRADE SHEET) ─────────────────────────────
/*
 * The course grade sheet. Columns are found by header text, never by position: the row holding
 * "Roll" is the header, an assessment is any column whose heading names it and (usually) its
 * maximum, "Quiz 1 (__/10)" or "Minor (/25)". Serial, email and name columns are not marks;
 * nor are the evaluation-scheme weights some sheets keep at the right (a heading that is a number).
 *
 * A student only ever receives their own row, and only the assessments an admin has released
 * (Admin › Settings › Marks). Until an admin saves that list, every assessment that has marks
 * entered for anyone is released, except the total.
 */
// The grade sheet and its tab are set in Settings › Course (gradeBook_ in Course.gs).

let gradeMemo_ = null; // one read of the grade sheet per execution
function gradeSheet_() {
  if (gradeMemo_) return gradeMemo_;
  gradeMemo_ = readGradeSheet_();
  return gradeMemo_;
}
function readGradeSheet_() {
  const book = gradeBook_();
  const sheets = book.getSheets();
  const first = book.getSheetByName(course_().gradeTab);
  // In the course sheet itself only the grade tab is read: the Queue and Students tabs also have roll columns.
  if (!first && book.getId() === ss_().getId()) throw apiErr_(500, 'No "' + course_().gradeTab + '" tab: add the grade sheet in Admin › Settings › Course.');
  const order = first ? [first].concat(sheets.filter(sh => sh !== first)) : sheets;
  for (const sh of order) {
    const grid = sh.getDataRange().getDisplayValues();
    const g = parseGrades_(grid);
    if (g) { g.tab = sh.getName(); return g; }
  }
  throw apiErr_(500, 'The grade sheet has no tab with a "Roll No" header.');
}

function parseGrades_(grid) {
  const rollRe = headingRe_(course_().gradeRoll, /^roll\s*(no\.?|number)?$/i);
  const header = grid.findIndex(r => r.some(c => rollRe.test(String(c).replace(/\s+/g, ' ').trim())));
  if (header < 0) return null;
  const h = grid[header].map(c => String(c).replace(/\s+/g, ' ').trim());
  const rollCol = h.findIndex(c => rollRe.test(c));
  const nameCol = h.findIndex(c => /name/i.test(c) && !/faculty/i.test(c));
  const cols = [];
  h.forEach((c, col) => {
    if (!c || col === rollCol || col === nameCol) return;
    if (/^(s\.?\s*no\.?|serial.*|sl\.?.*|#|.*e-?mail.*|name.*|batch|medium|section|group|program.*|branch|remarks?|grade)$/i.test(c)) return;
    if (/^[\d.\s%]+$/.test(c)) return; // weights of the evaluation scheme
    const m = c.match(/\/\s*(\d+(?:\.\d+)?)\s*\)?\s*$/) || c.match(/out of\s*(\d+(?:\.\d+)?)/i);
    const label = c.replace(/\s*\(.*\)\s*$/, '').replace(/\s*\/\s*\d+.*$/, '').trim() || c;
    cols.push({ col: col, key: c, label: label, max: m ? Number(m[1]) : null, total: /^total|^grand total|^overall/i.test(label) });
  });
  if (!cols.length) return null;
  const rows = grid.slice(header + 1).filter(r => rollRe_().test(String(r[rollCol]).trim()));
  return { header: header, rollCol: rollCol, nameCol: nameCol, cols: cols, rows: rows };
}

/** Run from the editor to check the grade sheet is readable. Logs counts only, never anyone's marks. */
function checkGradeSheet() {
  const g = gradeSheet_();
  const cols = gradeColumns_(g);
  const rel = releasedKeys_(cols);
  const text = ('Tab "' + g.tab + '": ' + g.rows.length + ' students. Assessments: ' +
    cols.map(c => c.label + (c.max ? ' /' + c.max : ' (no maximum in heading)') + ': ' + c.entered + ' entered' + (c.total ? ' [total]' : '') +
      (rel.keys.indexOf(c.key) >= 0 ? ' [released]' : ' [not released]')).join('; ') +
    (rel.saved ? '. Release list saved: ' + JSON.stringify((marksRelease_() || {}).keys) : '. No release list saved (everything with marks is shown).'));
  Logger.log(text);
  return text;
}

function marksRelease_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('MARKS_RELEASE') || 'null'); } catch (err) { return null; }
}

const num_ = v => { const x = String(v == null ? '' : v).trim(); if (!x) return null; const n = Number(x.replace(/,/g, '')); return isFinite(n) ? n : null; };

/** Per assessment: how many have a mark, the class average, the default release. */
function gradeColumns_(g) {
  const dereg = deregMap_();
  const counted = g.rows.filter(r => !dereg[String(r[g.rollCol]).trim().toUpperCase()]); // deregistered students are not part of any class figure
  return g.cols.map(c => {
    const vals = counted.map(r => num_(r[c.col])).filter(v => v !== null);
    // Ten equal bands of 0..max, counts only: no mark is ever tied to a person. Fewer than ten marks
    // gives no chart, since a band of one or two could identify someone.
    let hist = null;
    if (c.max && vals.length >= 10) {
      hist = Array(10).fill(0);
      vals.forEach(v => { hist[Math.max(0, Math.min(9, Math.floor(v / c.max * 10)))]++; });
    }
    return { key: c.key, label: c.label, max: c.max, total: c.total, entered: vals.length, hist: hist,
      average: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 100) / 100 : null };
  });
}

/** "Quiz 2(__/10)", "Quiz 2 (/10)" and "quiz2" are the same assessment: a heading edited after a release was saved still matches. */
function assessKey_(heading) {
  return String(heading || '').replace(/\s+/g, ' ').replace(/\s*\(.*\)\s*$/, '').replace(/\s*\/\s*\d+.*$/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function releasedKeys_(cols) {
  const saved = marksRelease_();
  if (saved && Array.isArray(saved.keys)) {
    const want = saved.keys.map(assessKey_);
    return { keys: cols.filter(c => want.indexOf(assessKey_(c.key)) >= 0).map(c => c.key), showAverage: saved.showAverage !== false, saved: true };
  }
  return { keys: cols.filter(c => c.entered && !c.total).map(c => c.key), showAverage: true, saved: false };
}

/** The signed-in student's own marks, released assessments only. */
/** The student's own marks (cached), with their mark queries attached fresh on every request. */
/** Until an admin shows the final marks (Settings), the Major and the sheet total never leave the server. */
function finalShown_() { return portalOpts_().portal.final === true; }
function visibleItems_(items) {
  return finalShown_() ? items : items.filter(it => !it.total && !/major/i.test(it.label));
}

function apiMarks_(actor, ctx) {
  const core = marksCore_(actor);
  if (!core.found) return core;
  const out = Object.assign({}, core, { items: visibleItems_(core.items), final: finalShown_(), reportOpen: portalOpts_().portal.report !== false });
  const roll = actorRoll_(actor);
  const latest = {};
  (ctx && ctx.queries ? ctx.queries : readTab_(QUERY_TAB_).filter(o => o.Roll === roll)).forEach(o => { latest[o.Assessment] = o; }); // last one per assessment wins
  // An unmarked assessment whose exam is already past on the course calendar reads "held on …".
  const today = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
  const events = events_().filter(e => e.date && e.date <= today);
  const heldOn = label => {
    const word = String(label).toLowerCase().replace(/\s*\(.*$/, '').trim();
    const e = events.filter(x => String(x.title).toLowerCase().indexOf(word) >= 0).pop();
    return e ? e.date : '';
  };
  return Object.assign({}, out, { items: out.items.map(it => {
    const q = latest[it.label];
    let x = q ? Object.assign({}, it, { query: { status: q.Status, time: q.Time, note: q.Note } }) : it;
    if (x.mark === null && !x.text) { const d = heldOn(x.label); if (d) x = Object.assign({}, x, { heldOn: d }); }
    return x;
  }) });
}

function marksCore_(actor) {
  const roll = actorRoll_(actor);
  const cache = CacheService.getScriptCache();
  const ver = PropertiesService.getScriptProperties().getProperty('MARKS_VER') || '0';
  const key = 'marks_' + ver + '_' + roll;
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const g = gradeSheet_();
  const cols = gradeColumns_(g);
  const rel = releasedKeys_(cols);
  const row = g.rows.find(r => String(r[g.rollCol]).trim().toUpperCase() === roll);
  let out;
  if (!row) {
    out = { found: false };
  } else {
    // Every assessment is listed, so a student can see what is still to come. A mark is sent only
    // when that assessment is released and has a value; anything else reads "not evaluated yet",
    // and an unreleased mark never leaves the server. The total is listed only once released.
    const items = cols.filter(c => !c.total || rel.keys.indexOf(c.key) >= 0).map(c => {
      const released = rel.keys.indexOf(c.key) >= 0;
      const src = g.cols.find(x => x.key === c.key);
      const raw = released ? String(row[src.col] || '').trim() : '';
      const v = num_(raw);
      return { label: c.label, max: c.max, total: c.total, mark: v, text: v === null ? raw : '', evaluated: released && raw !== '',
        average: released && rel.showAverage ? c.average : null, hist: released && rel.showAverage ? c.hist : null };
    });
    out = { found: true, name: g.nameCol >= 0 ? String(row[g.nameCol]).trim() : '', items: items, dereg: deregNotice_(deregMap_()[roll]) };
  }
  try { cache.put(key, JSON.stringify(out), 60); } catch (err) { /* fine */ } // the grade sheet is edited by hand: at most a minute behind
  return out;
}

/** Admin: drop every cached copy of the marks so the next page load reads the grade sheet. */
function apiRefreshMarks_(actor) {
  requireAdmin_(actor);
  bumpMarks_();
  audit_(actor, 'Marks refreshed', 'cached marks cleared; students see the grade sheet as it is now');
  return apiAdminMarks_(actor);
}

/** For the Admin page: the assessments found, how many marks each has, and what is released. */
function apiAdminMarks_(actor) {
  requireViewer_(actor);
  const g = gradeSheet_();
  const cols = gradeColumns_(g);
  const rel = releasedKeys_(cols);
  return { tab: g.tab, students: g.rows.length, columns: cols, released: rel.keys, showAverage: rel.showAverage, saved: rel.saved,
    rolls: g.rows.map(r => String(r[g.rollCol]).trim().toUpperCase()) };
}

function apiSaveMarksRelease_(actor, p) {
  requireAdmin_(actor);
  const cols = gradeColumns_(gradeSheet_());
  const known = cols.map(c => c.key);
  const keys = (Array.isArray(p.keys) ? p.keys : []).map(String).filter(k => known.indexOf(k) >= 0);
  const props = PropertiesService.getScriptProperties();
  props.setProperty('MARKS_RELEASE', JSON.stringify({ keys: keys, showAverage: p.showAverage !== false }));
  bumpMarks_(); // students see the change at once, not after the cache expires
  audit_(actor, 'Marks release changed', (keys.map(k => cols.find(c => c.key === k).label).join(', ') || 'nothing released') +
    (p.showAverage === false ? '; class average hidden' : ''));
  return apiAdminMarks_(actor);
}

// ───────────────────────────── EXAM DAY (INVIGILATORS) ─────────────────────────────
/*
 * An invigilator opens their room and block, sees the students in seat order and marks who is
 * absent. Marks land in the "Exam absentees" tab: one row per student marked, Status absent or
 * present (a mark taken back). Any TA or faculty member can open any room; their own postings
 * (TA duty tab) are offered first.
 */
const ABSENT_TAB_ = 'Exam absentees';
const ABSENT_HEAD_ = ['Exam', 'Roll', 'Name', 'Room', 'Block', 'Seat', 'Status', 'By', 'Time'];

function requireStaffOrViewer_(actor) {
  if (staffByEmail_(actor) || isViewer_(actor)) return;
  throw apiErr_(403, 'Only TAs and faculty can open this page.');
}

function apiExamDay_(actor, p) {
  requireStaffOrViewer_(actor);
  const all = readTab_(EXAM_TAB_);
  const exams = [];
  all.forEach(o => { if (!exams.some(e => e.exam === o.Exam)) exams.push({ exam: o.Exam, when: o.When }); });
  const roll = actorRoll_(actor);
  const mine = readTab_(TA_TAB_).filter(o => o.Kind === 'Exam' && o.Roll === roll && o.Room)
    .map(o => ({ exam: o.Exam, room: o.Room, block: o.Block, duty: o.Duty }));
  const out = { exams: exams, mine: mine };
  const exam = clean_(p.exam, 80);
  if (!exam) return out;
  const rows = all.filter(o => o.Exam === exam);
  out.groups = [];
  rows.forEach(o => {
    const rowCol = /^row\b/i.test(o.Block);
    const g = rowCol ? '' : o.Block;
    if (!out.groups.some(x => x.room === o.Room && x.block === g)) out.groups.push({ room: o.Room, block: g, rowCol: rowCol });
  });
  const marks = {};
  readTab_(ABSENT_TAB_).filter(o => o.Exam === exam).forEach(o => { marks[o.Roll] = o; });
  const absentees = rows.filter(o => marks[o.Roll] && marks[o.Roll].Status === 'absent');
  out.summary = out.groups.map(g => {
    const inG = rows.filter(o => o.Room === g.room && (!g.block || o.Block === g.block));
    return { room: g.room, block: g.block, students: inG.length, absent: inG.filter(o => marks[o.Roll] && marks[o.Roll].Status === 'absent').length };
  });
  out.absentees = absentees.map(o => ({ roll: o.Roll, name: o.Name, room: o.Room, block: o.Block, seat: o.Seat, by: marks[o.Roll].By, time: marks[o.Roll].Time }));
  const room = clean_(p.room, 30);
  if (room) {
    const block = clean_(p.block, 20);
    out.students = rows.filter(o => o.Room === room && (!block || o.Block === block))
      .sort((a, b) => String(a.Block).localeCompare(String(b.Block), undefined, { numeric: true }) || String(a.Seat).localeCompare(String(b.Seat), undefined, { numeric: true }))
      .map(o => ({ roll: o.Roll, name: o.Name, block: o.Block, seat: o.Seat, absent: !!(marks[o.Roll] && marks[o.Roll].Status === 'absent') }));
  }
  return out;
}

function apiMarkAbsent_(actor, p) {
  requireStaffOrViewer_(actor);
  if (!staffByEmail_(actor) && !isAdmin_(actor)) throw apiErr_(403, 'View-only access cannot mark absentees.');
  const exam = clean_(p.exam, 80), roll = clean_(p.roll, 20).toUpperCase();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const seat = readTab_(EXAM_TAB_).find(o => o.Exam === exam && o.Roll === roll);
    if (!seat) throw apiErr_(404, roll + ' has no seat in ' + exam + '.');
    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
    const rows = readTab_(ABSENT_TAB_).filter(o => !(o.Exam === exam && o.Roll === roll))
      .map(o => ABSENT_HEAD_.map(h => o[h] || ''));
    rows.push([exam, roll, seat.Name, seat.Room, seat.Block, seat.Seat, p.absent ? 'absent' : 'present', actor, now]);
    writeTab_(ABSENT_TAB_, ABSENT_HEAD_, rows, () => false);
  } finally {
    lock.releaseLock();
  }
  return { roll: roll, absent: !!p.absent };
}

// ───────────────────────────── COURSE CALENDAR ─────────────────────────────
/*
 * Class dates come from the register (each batch's own tab, the row above the class headers),
 * exams from the Exam seats tab, the doubt deadline from the settings, and anything else from
 * the admin's event list (Admin › Settings › Calendar). Dates are given as written; the page
 * reads dd/mm in the academic year that starts in course_().calendarYear.
 */

function events_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('EVENTS') || '[]') || []; } catch (err) { return []; }
}

function apiCalendar_(actor) {
  const roll = actorRoll_(actor);
  const book = attendanceBook_();
  const batches = [];
  let myBatch = '';
  book.getSheets().forEach(sh => {
    const grid = sh.getDataRange().getDisplayValues();
    const reg = parseRegister_(grid);
    if (!reg || reg.batchCol >= 0) return; // batch tabs only: the Combined copy has no dates of its own
    if (grid.slice(reg.header + 1).some(r => String(r[reg.rollCol]).trim().toUpperCase() === roll)) myBatch = sh.getName();
    batches.push({ batch: sh.getName(), classes: reg.sessions.map(x => ({ label: x.label, date: x.date, held: x.held })) });
  });
  const staff = !!staffByEmail_(actor) || isViewer_(actor);
  const seats = readTab_(EXAM_TAB_);
  const exams = [];
  seats.forEach(o => {
    if (exams.some(e => e.exam === o.Exam)) return;
    const mine = seats.find(x => x.Exam === o.Exam && x.Roll === roll);
    if (!staff && !mine) return;
    exams.push({ exam: o.Exam, when: o.When, room: mine ? mine.Room : '', block: mine ? mine.Block : '', seat: mine ? mine.Seat : '' });
  });
  return {
    year: course_().calendarYear,
    batch: myBatch,
    batches: staff || !myBatch ? batches : batches.filter(b => b.batch === myBatch),
    exams: exams,
    events: events_(),
    deadline: settings_().submissionsClose,
  };
}

function apiSaveEvents_(actor, p) {
  requireAdmin_(actor);
  const list = (Array.isArray(p.events) ? p.events : []).slice(0, 100).map(e => ({
    date: clean_(e.date, 10), time: clean_(e.time, 20), title: clean_(e.title, 120), note: clean_(e.note, 300),
  })).filter(e => /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.title);
  PropertiesService.getScriptProperties().setProperty('EVENTS', JSON.stringify(list));
  audit_(actor, 'Calendar events saved', list.length + ' events');
  return events_();
}

// ───────────────────────────── AT-RISK STUDENTS ─────────────────────────────
/** Attendance and marks side by side for everyone on the register; the Admin page sets the bars. */
function apiAtRisk_(actor) {
  requireViewer_(actor);
  const reg = registerAll_();
  const figs = figures_(reg);
  let g = null;
  try { g = gradeSheet_(); } catch (err) { /* no grade sheet: attendance only */ }
  const cols = g ? gradeColumns_(g).filter(c => c.max && c.entered && !c.total) : [];
  const byRoll = {};
  if (g) g.rows.forEach(r => { byRoll[String(r[g.rollCol]).trim().toUpperCase()] = r; });
  const t = reg.threshold;
  const dereg = deregMap_();
  return {
    threshold: t,
    deregistered: Object.keys(dereg),
    assessments: cols.map(c => ({ label: c.label, max: c.max, average: c.average })),
    students: figs.filter(f => !dereg[f.roll]).map(f => {
      const counted = f.present + f.absent;
      const total = counted + f.remaining;
      const best = total ? (f.present + f.remaining) / total * 100 : null;
      const out = { roll: f.roll, name: f.name, batch: f.batch, present: f.present, absent: f.absent,
        percent: counted ? Math.round(f.present / counted * 1000) / 10 : null, canReach: best !== null && best >= t - 1e-9, marks: null };
      const row = byRoll[f.roll];
      if (row) {
        let got = 0, of = 0, n = 0, under = 0;
        const each = cols.map(c => {
          const v = num_(row[g.cols.find(x => x.key === c.key).col]);
          if (v !== null) { got += v; of += c.max; n++; if (c.average !== null && v < c.average) under++; }
          return v;
        });
        out.marks = { got: Math.round(got * 100) / 100, of: of, percent: of ? Math.round(got / of * 1000) / 10 : null, n: n, underAverage: under, each: each };
      }
      return out;
    }),
  };
}

// ───────────────────────────── ANNOUNCEMENTS ─────────────────────────────
/*
 * A mail to every student (or one batch, some classroom blocks, or a pasted roll list), from the
 * admin's own account. Students always go in Bcc, so no one sees another student's address; the
 * sender is in To and keeps a copy. Apps Script allows 50 recipients a message, so the list is sent
 * as several identical messages. Each announcement is kept in the "Announcements" tab and, if
 * asked, shown on the students' portal page.
 */
const ANN_TAB_ = 'Announcements';
const ANN_HEAD_ = ['Time', 'Subject', 'Body', 'Audience', 'Recipients', 'Messages', 'By', 'Status', 'Posted', 'Rolls'];

function audienceRolls_(a) {
  a = a || {};
  const kind = String(a.kind || 'all');
  if (kind === 'rolls') {
    const list = String(a.rolls || '').toUpperCase().split(/[^A-Z0-9]+/).filter(r => rollRe_().test(r));
    return { rolls: list.filter((r, i) => list.indexOf(r) === i), label: list.length + ' listed students' };
  }
  if (kind === 'blocks') {
    const want = (Array.isArray(a.blocks) ? a.blocks : []).map(String);
    const rolls = readTab_(SEAT_TAB_).filter(o => want.indexOf(o.Room + ' · ' + o.Block) >= 0).map(o => o.Roll);
    return { rolls: rolls, label: want.join(', ') || 'no blocks' };
  }
  const reg = registerAll_();
  const batches = kind === 'batch' ? (Array.isArray(a.batches) ? a.batches : []).map(String) : null;
  const dereg = deregMap_();
  const rolls = reg.students.filter(st => (!batches || batches.indexOf(st.batch) >= 0) && !dereg[st.roll]).map(st => st.roll);
  return { rolls: rolls, label: (batches ? batches.join(' and ') + ' batch' : 'All students') + (Object.keys(dereg).length ? ' (deregistered left out)' : '') };
}

function apiAnnounce_(actor, p) {
  if (p.mode === 'send') requireAdmin_(actor); else requireViewer_(actor);
  const subject = clean_(p.subject, 200);
  let body = String(p.body == null ? '' : p.body).replace(/\u0000/g, '').replace(/\r\n/g, '\n').trim().slice(0, 20000);
  if (!subject) throw apiErr_(400, 'Write a subject.');
  if (!body) throw apiErr_(400, 'Write the message.');
  if (p.signature !== false) body += '\n\nBest Regards,\n' + course_().signature;
  body += '\n';
  const aud = audienceRolls_(p.audience);
  if (!aud.rolls.length) throw apiErr_(400, 'Nobody matches that audience.');
  const cc = p.cc ? MAIL_.CC.split(',') : [];
  const per = 50 - 1 - cc.length; // the sender in To, instructors in Cc, students in Bcc
  const chunks = [];
  for (let i = 0; i < aud.rolls.length; i += per) chunks.push(aud.rolls.slice(i, i + per));
  const out = { audience: aud.label, recipients: aud.rolls.length, messages: chunks.length, cc: cc.join(','), subject: subject, body: body,
    quota: MailApp.getRemainingDailyQuota(), sample: aud.rolls.slice(0, 8) };
  if (p.mode !== 'send') return out;
  const needed = aud.rolls.length + chunks.length * (1 + cc.length);
  if (needed > out.quota) throw apiErr_(400, 'That needs ' + needed + ' recipients and only ' + out.quota + ' are left today. Try again tomorrow, or send to one batch now.');
  let ok = 0;
  const failed = [];
  chunks.forEach((list, i) => {
    try {
      MailApp.sendEmail({ to: actor, cc: cc.join(','), bcc: list.map(r => emailOf_(r)).join(','), subject: subject, body: body });
      ok++;
    } catch (err) {
      failed.push('message ' + (i + 1) + ': ' + err.message);
    }
  });
  const status = ok === chunks.length ? 'sent' : ok ? 'partly sent (' + failed.join('; ') + ')' : 'failed (' + failed.join('; ') + ')';
  const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
  appendRow_(ANN_TAB_, ANN_HEAD_, [now, subject, body.slice(0, 45000), aud.label, String(aud.rolls.length), String(chunks.length), actor, status,
    p.post ? 'yes' : '', aud.rolls.join(' ').slice(0, 45000)]);
  audit_(actor, 'Announcement sent', '"' + subject + '" to ' + aud.label + ' (' + aud.rolls.length + ' students, ' + status + ')' + (p.post ? ', posted on the portal' : ''));
  CacheService.getScriptCache().remove('ann_list');
  out.status = status;
  out.sent = ok;
  return out;
}

/** Students: the posted announcements meant for them, newest first. Admins and viewers: every one. */
function apiAnnouncements_(actor) {
  const all = readTab_(ANN_TAB_, 'Time');
  const staff = isViewer_(actor);
  const roll = actorRoll_(actor);
  return all.reverse().filter(o => staff || (o.Posted === 'yes' && (' ' + o.Rolls + ' ').indexOf(' ' + roll + ' ') >= 0)).slice(0, staff ? 100 : 10)
    .map(o => {
      const x = { time: o.Time, subject: o.Subject, body: o.Body, posted: o.Posted === 'yes' };
      if (staff) { x.audience = o.Audience; x.recipients = o.Recipients; x.messages = o.Messages; x.by = o.By; x.status = o.Status; }
      return x;
    });
}

// ───────────────────────────── VIEW AS A STUDENT (ADMIN) ─────────────────────────────
/** Called once when an admin opens the portal as a student: records it, and says who that is. */
function apiViewAs_(actor, p) {
  requireAdmin_(actor);
  const roll = clean_(p.roll, 20).toUpperCase();
  if (!rollRe_().test(roll)) throw apiErr_(400, 'That is not a roll number.');
  const st = registerAll_().students.find(x => x.roll === roll);
  audit_(actor, 'Viewed the portal as a student', roll + (st ? ' (' + st.name + ', ' + st.batch + ')' : ' (not on the register)'));
  return { roll: roll, name: st ? st.name : '', batch: st ? st.batch : '', onRegister: !!st, enrolled: !!roster_().byRoll[roll] };
}

// ───────────────────────────── DEREGISTERED STUDENTS ─────────────────────────────
/*
 * Students taken out of the course's grading. They stay on the register and the grade sheet,
 * which this portal never edits, but they are left out of every class figure: averages,
 * distributions, the attendance summary, defaulters, notices, at-risk, the report, signature
 * sheets and all-student announcements. Each one sees a notice on their portal saying their marks
 * will not be considered, and why. Kept in the "Deregistered" tab of the Doubt Desk sheet.
 *   Kind: dereg (deregistered) | attendance (removed from grading for attendance, and deregistered) | other
 */
const DEREG_TAB_ = 'Deregistered';
const DEREG_HEAD_ = ['Roll', 'Name', 'Kind', 'Reason', 'Date', 'By', 'Time'];

function deregMap_() {
  const m = {};
  readTab_(DEREG_TAB_).forEach(o => { m[o.Roll] = { roll: o.Roll, name: o.Name, kind: o.Kind, reason: o.Reason, date: o.Date, by: o.By, time: o.Time }; });
  return m;
}

/** The sentence a deregistered student reads on their portal. */
function deregNotice_(d) {
  if (!d) return null;
  const course = CONFIG.COURSE;
  let text;
  if (d.kind === 'attendance') {
    text = 'You have been removed from grading in ' + course + ' because your attendance was below ' + CONFIG.ATTENDANCE_THRESHOLD + '%' +
      (d.date ? ' (as of ' + d.date + ')' : '') + ', and you have been deregistered from the course.';
  } else if (d.kind === 'dereg') {
    text = 'You have been deregistered from ' + course + (d.date ? ' (' + d.date + ')' : '') + '.';
  } else {
    text = 'You have been removed from grading in ' + course + (d.reason ? ': ' + d.reason : '') + (d.date ? ' (' + d.date + ')' : '') + '.';
  }
  return { kind: d.kind, date: d.date, reason: d.reason,
    text: text + ' Your marks will not be considered in grading. If you think this is a mistake, contact the course instructors.' };
}

function apiMyStatus_(actor) {
  const roll = actorRoll_(actor);
  return { dereg: deregNotice_(deregMap_()[roll]) };
}

function apiDeregList_(actor) {
  requireViewer_(actor);
  const m = deregMap_();
  return Object.keys(m).map(k => m[k]);
}

function deregChanged_() {
  const props = PropertiesService.getScriptProperties();
  bumpMarks_(); // averages change
  CacheService.getScriptCache().removeAll(['admin_att']);
}

function apiDeregister_(actor, p) {
  requireAdmin_(actor);
  const kind = ['dereg', 'attendance', 'other'].indexOf(p.kind) >= 0 ? p.kind : 'dereg';
  const reason = clean_(p.reason, 300), date = clean_(p.date, 30);
  const rolls = (Array.isArray(p.rolls) ? p.rolls : [p.roll]).map(r => clean_(r, 20).toUpperCase()).filter(r => rollRe_().test(r));
  if (!rolls.length) throw apiErr_(400, 'Give at least one roll number.');
  if (kind === 'other' && !reason) throw apiErr_(400, 'Write the reason.');
  const names = {};
  registerAll_().students.forEach(st => { names[st.roll] = st.name; });
  const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rows = readTab_(DEREG_TAB_).filter(o => rolls.indexOf(o.Roll) < 0).map(o => DEREG_HEAD_.map(h => o[h] || ''));
    rolls.forEach(r => rows.push([r, names[r] || '', kind, reason, date, actor, now]));
    writeTab_(DEREG_TAB_, DEREG_HEAD_, rows, () => false);
  } finally {
    lock.releaseLock();
  }
  deregChanged_();
  audit_(actor, 'Students deregistered', rolls.join(', ') + ' (' + kind + (reason ? ': ' + reason : '') + (date ? ', ' + date : '') + ')');
  return apiDeregList_(actor);
}

function apiReregister_(actor, p) {
  requireAdmin_(actor);
  const roll = clean_(p.roll, 20).toUpperCase();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const rows = readTab_(DEREG_TAB_).filter(o => o.Roll !== roll).map(o => DEREG_HEAD_.map(h => o[h] || ''));
    writeTab_(DEREG_TAB_, DEREG_HEAD_, rows, () => false);
  } finally {
    lock.releaseLock();
  }
  deregChanged_();
  audit_(actor, 'Student restored to grading', roll);
  return apiDeregList_(actor);
}

// ───────────────────────────── MARK QUERIES ─────────────────────────────
/*
 * A student who thinks a released mark is wrong reports it from the Marks tab. The mark in the
 * report is read here from the grade sheet, never taken from the page. One mail goes to every
 * admin (the owners set by setup() and the admins added on the Admin page, instructors
 * included), with Reply-To set to the student. Each query is kept in the "Mark queries" tab with a
 * status the admins set (Open, then Resolved) and a note the student sees.
 */
const QUERY_TAB_ = 'Mark queries';
const QUERY_HEAD_ = ['ID', 'Time', 'Roll', 'Name', 'Batch', 'Assessment', 'Mark', 'Comment', 'Status', 'Note', 'Resolved by', 'Resolved at',
  'Assigned to', 'Assigned at', 'Assigned by', 'Notified at', 'Notified by'];

/** Older tabs have the first 12 headers only; add the newer ones so readTab_ sees them. */
function ensureQueryHead_() {
  const sh = ss_().getSheetByName(QUERY_TAB_);
  if (sh) sh.getRange(1, 1, 1, QUERY_HEAD_.length).setValues([QUERY_HEAD_]).setFontWeight('bold');
}

function apiMarkQuery_(actor, p) {
  const roll = actorRoll_(actor);
  const label = clean_(p.label, 120);
  const comment = clean_(p.comment, 1000);
  if (!label) throw apiErr_(400, 'Choose the assessment.');
  if (portalOpts_().portal.report === false) throw apiErr_(403, 'Mark queries are closed. Contact the course instructors directly if something is wrong.');
  if (course_().classroomAssignments && /assign/i.test(label)) throw apiErr_(400, 'For an assignment mark, add a private comment on that assignment in Google Classroom.');
  if (comment.length < 5) throw apiErr_(400, 'Write what looks wrong.');
  if (deregMap_()[roll]) throw apiErr_(403, 'Your marks are not counted in grading, so they cannot be queried here. Contact the course instructors.');
  const m = marksCore_(actor);
  if (!m.found) throw apiErr_(404, 'Your roll number is not on the grade sheet.');
  const it = visibleItems_(m.items).find(x => x.label === label);
  if (!it || (it.mark === null && !it.text)) throw apiErr_(400, label + ' has not been evaluated yet, so there is nothing to query.');
  const markText = (it.mark !== null ? String(Math.round(it.mark * 100) / 100) : it.text) + (it.max ? ' / ' + it.max : '');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let id;
  try {
    const all = readTab_(QUERY_TAB_);
    if (all.some(o => o.Roll === roll && o.Assessment === label && o.Status !== 'Resolved')) {
      throw apiErr_(409, 'You already have an open query about ' + label + '. You can send another once it is resolved.');
    }
    const st = registerAll_().students.find(x => x.roll === roll);
    const name = (st && st.name) || m.name || '';
    const batch = st ? st.batch : '';
    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
    id = 'MQ-' + String(all.length + 1).padStart(4, '0');
    ensureQueryHead_();
    appendRow_(QUERY_TAB_, QUERY_HEAD_, [id, now, roll, name, batch, label, markText, comment, 'Open', '', '', '', '', '', '', '', '']);
    const a = access_();
    const to = a.owners.concat(a.admins).filter((e, i, xs) => xs.indexOf(e) === i);
    const student = emailOf_(roll);
    const body = 'A student has queried a mark on the ' + CONFIG.COURSE + ' portal.\n\n' +
      'Student:     ' + (name || '(name not on the register)') + ' (' + roll + ')' + (batch ? ', ' + batch + ' batch' : '') + '\n' +
      'Assessment:  ' + label + '\n' +
      'Mark shown:  ' + markText + '   (as on the grade sheet when the query was sent)\n' +
      'Sent:        ' + now + ' (' + CONFIG.TIMEZONE + ')\n' +
      'Query ID:    ' + id + '\n\n' +
      'Their comment:\n' + comment + '\n\n' +
      'Reply to this mail to answer the student directly. Mark it resolved on the Admin page (Mark queries) so the student sees it.\n' +
      portalUrl_() + 'admin#queries\n';
    MailApp.sendEmail({ to: to.join(','), replyTo: student, subject: '[' + CONFIG.COURSE + '] Mark query: ' + label + ' (' + markText + ') - ' + roll + (name ? ' ' + name : ''), body: body });
  } finally {
    lock.releaseLock();
  }
  audit_(actor, 'Mark query sent', id + ': ' + label + ' (' + markText + ')');
  return { id: id, status: 'Open' };
}

function queryOut_(o) {
  return { id: o.ID, time: o.Time, roll: o.Roll, name: o.Name, batch: o.Batch, assessment: o.Assessment,
    mark: o.Mark, comment: o.Comment, status: o.Status, note: o.Note, resolvedBy: o['Resolved by'], resolvedAt: o['Resolved at'],
    assignedTo: o['Assigned to'] || '', assignedAt: o['Assigned at'] || '', assignedBy: o['Assigned by'] || '',
    notifiedAt: o['Notified at'] || '', notifiedBy: o['Notified by'] || '' };
}

function apiMarkQueries_(actor) {
  requireViewer_(actor);
  const ev = evaluatorMap_();
  const staff = staff_();
  return readTab_(QUERY_TAB_).reverse().map(o => {
    const q = queryOut_(o);
    const name = evaluatorFor_(ev, o.Roll, o.Assessment);
    if (name) {
      const st = staff.find(x => x.name.toLowerCase() === name.toLowerCase());
      q.suggested = { name: name, email: st ? st.email : '' };
    }
    return q;
  });
}

/** Queries an admin has passed to this TA, newest first. */
function apiMyMarkQueries_(actor) {
  requireStaff_(actor);
  const me = String(actor).toLowerCase();
  return readTab_(QUERY_TAB_).filter(o => String(o['Assigned to'] || '').toLowerCase() === me).reverse().map(queryOut_);
}

/** An admin passes a query to the TA who evaluated it; the TA is emailed and can resolve it from the TA dashboard. */
function apiAssignMarkQuery_(actor, p) {
  requireAdmin_(actor);
  const id = clean_(p.id, 20);
  const to = String(p.email || '').trim().toLowerCase();
  const ta = staffByEmail_(to);
  if (!ta) throw apiErr_(400, 'Choose someone from the Staff sheet.');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let q;
  try {
    ensureQueryHead_();
    const rows = readTab_(QUERY_TAB_);
    q = rows.find(o => o.ID === id);
    if (!q) throw apiErr_(404, 'Query ' + id + ' not found.');
    if (q.Status === 'Resolved') throw apiErr_(409, 'Query ' + id + ' is already resolved. Reopen it first.');
    if (!/assign/i.test(q.Assessment)) throw apiErr_(400, 'Only assignment queries can be passed to a TA. Resolve ' + q.Assessment + ' queries here.');
    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
    const vals = rows.map(o => {
      if (o.ID === id) { o['Assigned to'] = ta.email; o['Assigned at'] = now; o['Assigned by'] = actor; }
      return QUERY_HEAD_.map(h => o[h] || '');
    });
    writeTab_(QUERY_TAB_, QUERY_HEAD_, vals, () => false);
  } finally {
    lock.releaseLock();
  }
  const student = emailOf_(q.Roll);
  const body = 'Dear ' + ta.name + ',\n\n' +
    'A student has queried a mark you evaluated, and the course admin has passed it to you.\n\n' +
    'Student:     ' + (q.Name || '(name not on the register)') + ' (' + q.Roll + ')' + (q.Batch ? ', ' + q.Batch + ' batch' : '') + '\n' +
    'Assessment:  ' + q.Assessment + '\n' +
    'Mark shown:  ' + q.Mark + '\n' +
    'Query ID:    ' + id + '\n\n' +
    'Their comment:\n' + q.Comment + '\n\n' +
    'Please check the script. If the mark changes, correct it on the grade sheet. Then open the TA dashboard, find it under\n' +
    '"Mark queries for you", and mark it resolved with a short note; the student sees the note on their Marks tab.\n' +
    portalUrl_() + 'ta\n\n' +
    'Reply to this mail to write to the student directly.\n';
  MailApp.sendEmail({ to: ta.email, replyTo: student, subject: '[' + CONFIG.COURSE + '] Mark query for you: ' + q.Assessment + ' (' + q.Mark + ') - ' + q.Roll, body: body });
  audit_(actor, 'Mark query transferred', id + ' (' + q.Roll + ', ' + q.Assessment + ') to ' + ta.name);
  return apiMarkQueries_(actor);
}

// ───────────── Assignment evaluators (staff only; never sent to students) ─────────────
const EVAL_TAB_ = 'Assignment TAs';
const EVAL_HEAD_ = ['Roll', 'Name', 'Batch', 'Assignment 1 TA', 'Assignment 2 & 3 TA'];

function evaluatorMap_() {
  const m = {};
  readTab_(EVAL_TAB_).forEach(o => { m[o.Roll] = o; });
  return m;
}

/** The TA who evaluated this student's assessment, or '' (assignments only). */
function evaluatorFor_(map, roll, assessment) {
  const o = map[String(roll || '').toUpperCase()];
  const a = String(assessment || '');
  if (!o || !/assign/i.test(a)) return '';
  const n = (a.match(/(\d+)/) || [])[1];
  return n === '1' ? o['Assignment 1 TA'] : (n === '2' || n === '3') ? o['Assignment 2 & 3 TA'] : '';
}

function apiEvaluators_(actor) {
  requireViewer_(actor);
  const rows = readTab_(EVAL_TAB_);
  const staff = staff_();
  const names = {};
  rows.forEach(o => [o['Assignment 1 TA'], o['Assignment 2 & 3 TA']].forEach(n => { if (n) names[n] = (names[n] || 0) + 1; }));
  const tas = Object.keys(names).sort().map(n => {
    const st = staff.find(x => x.name.toLowerCase() === n.toLowerCase());
    return { name: n, email: st ? st.email : '', students: names[n] };
  });
  return { count: rows.length, tas: tas, staff: staff.map(x => ({ name: x.name, email: x.email, role: x.role })) };
}

function apiSaveEvaluators_(actor, p) {
  requireAdmin_(actor);
  const rows = (Array.isArray(p.rows) ? p.rows : [])
    .map(r => [String(r.roll || '').trim().toUpperCase(), clean_(r.name, 120), clean_(r.batch, 30), clean_(r.a1, 80), clean_(r.a23, 80)])
    .filter(r => rollRe_().test(r[0]) && (r[3] || r[4]));
  if (!rows.length) throw apiErr_(400, 'No rows with a roll number and an evaluator.');
  writeTab_(EVAL_TAB_, EVAL_HEAD_, rows, () => false);
  audit_(actor, 'Assignment evaluators uploaded', rows.length + ' students');
  return apiEvaluators_(actor);
}

function apiResolveMarkQuery_(actor, p) {
  const admin = isAdmin_(actor);
  if (!admin) requireStaff_(actor);
  const id = clean_(p.id, 20);
  const status = p.status === 'Resolved' ? 'Resolved' : 'Open';
  const note = clean_(p.note, 500);
  let mailErr = '';
  const silent = !!p.silent;   // resolve without telling the student (stamped, so the bulk button skips it too)
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureQueryHead_();
    const rows = readTab_(QUERY_TAB_);
    const q = rows.find(o => o.ID === id);
    if (!q) throw apiErr_(404, 'Query ' + id + ' not found.');
    if (!admin && String(q['Assigned to'] || '').toLowerCase() !== String(actor).toLowerCase()) throw apiErr_(403, 'This query has not been passed to you.');
    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
    const vals = rows.map(o => {
      if (o.ID === id) { o.Status = status; o.Note = note; o['Resolved by'] = status === 'Resolved' ? actor : ''; o['Resolved at'] = status === 'Resolved' ? now : '';
        o['Notified at'] = ''; o['Notified by'] = '';
        if (status === 'Resolved' && silent) { o['Notified at'] = NO_MAIL_; o['Notified by'] = actor; }
        else if (status === 'Resolved') {
          try { resolutionMail_(o, actor); o['Notified at'] = now; o['Notified by'] = actor; }
          catch (e) { mailErr = e.message; }   // left unstamped, so it shows as "not emailed" with a button to retry
        }
      }
      return QUERY_HEAD_.map(h => o[h] || '');
    });
    writeTab_(QUERY_TAB_, QUERY_HEAD_, vals, () => false);
    audit_(actor, 'Mark query ' + (status === 'Resolved' ? 'resolved' : 'reopened'), id + ' (' + q.Roll + ', ' + q.Assessment + ')' + (note ? ': ' + note : '') +
      (status === 'Resolved' ? (silent ? '; no email' : mailErr ? '; student email failed: ' + mailErr : '; student emailed') : ''));
  } finally {
    lock.releaseLock();
  }
  return admin ? apiMarkQueries_(actor) : apiMyMarkQueries_(actor);
}

const NO_MAIL_ = 'Not emailed';   // 'Notified at' value for a query resolved on purpose without a mail

/** The "your query is resolved" mail to the student, with the resolver's note. */
function resolutionMail_(o, actor) {
  const body = 'Dear ' + (o.Name || 'student') + ',\n\n' +
    'Your query about ' + o.Assessment + ' (mark shown: ' + o.Mark + ', query ' + o.ID + ') has been looked at and resolved.\n\n' +
    (o.Note ? 'Note from the course team:\n' + o.Note + '\n\n' : '') +
    'Your Marks tab on the portal shows the current mark and this note:\n' + portalUrl_() + '\n\n' +
    'If something is still not right, reply to this mail.\n\n' +
    'Regards,\n' + CONFIG.COURSE + ' course team\n';
  MailApp.sendEmail({ to: emailOf_(o.Roll), replyTo: o['Resolved by'] || actor,
    subject: '[' + CONFIG.COURSE + '] Your mark query is resolved: ' + o.Assessment + ' (' + o.ID + ')', body: body });
}

/**
 * Email students that their resolved query has been dealt with, with the resolver's note.
 * Admins may notify any resolved query; a TA only those passed to them. Each one sent is stamped
 * 'Notified at', so the bulk button never mails anyone twice; resolving again (after a reopen) clears it.
 */
function apiNotifyMarkQueries_(actor, p) {
  const admin = isAdmin_(actor);
  if (!admin) requireStaff_(actor);
  const me = String(actor).toLowerCase();
  const ids = (Array.isArray(p.ids) ? p.ids : []).map(x => clean_(x, 20)).filter(Boolean).slice(0, 200);
  if (!ids.length) throw apiErr_(400, 'No queries chosen.');
  const again = !!p.again;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let sent = 0, skipped = 0, failed = [];
  try {
    ensureQueryHead_();
    const rows = readTab_(QUERY_TAB_);
    const now = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm');
    let quota = MailApp.getRemainingDailyQuota();
    rows.forEach(o => {
      if (ids.indexOf(o.ID) < 0) return;
      if (o.Status !== 'Resolved' || (!again && o['Notified at']) ||
          (!admin && String(o['Assigned to'] || '').toLowerCase() !== me)) { skipped++; return; }
      if (quota < 1) { failed.push(o.ID + ' (daily mail limit reached)'); return; }
      try {
        resolutionMail_(o, actor);
        o['Notified at'] = now; o['Notified by'] = actor;
        sent++; quota--;
      } catch (e) {
        failed.push(o.ID + ' (' + e.message + ')');
      }
    });
    if (sent) writeTab_(QUERY_TAB_, QUERY_HEAD_, rows.map(o => QUERY_HEAD_.map(h => o[h] || '')), () => false);
  } finally {
    lock.releaseLock();
  }
  if (sent) audit_(actor, 'Mark query resolution emailed', sent + ' student' + (sent === 1 ? '' : 's') + (failed.length ? '; failed: ' + failed.join(', ') : ''));
  return { sent: sent, skipped: skipped, failed: failed, items: admin ? apiMarkQueries_(actor) : apiMyMarkQueries_(actor) };
}

// ───────────────────────────── AUDIT LOG ─────────────────────────────
const AUDIT_TAB_ = 'Audit';
const AUDIT_HEAD_ = ['Time', 'Who', 'Action', 'Detail'];

function audit_(actor, action, detail) {
  try {
    appendRow_(AUDIT_TAB_, AUDIT_HEAD_, [Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm'), actor, action, String(detail || '').slice(0, 500)]);
  } catch (err) {
    console.error('audit failed: ' + err.message); // an audit row must never block the action itself
  }
}

/** The newest 300 entries, read straight from the bottom of the tab rather than the whole log. */
function apiAudit_(actor) {
  requireViewer_(actor);
  const sh = ss_().getSheetByName(AUDIT_TAB_);
  if (!sh || sh.getLastRow() < 2) return [];
  const last = sh.getLastRow(), first = Math.max(2, last - 299);
  return sh.getRange(first, 1, last - first + 1, AUDIT_HEAD_.length).getDisplayValues().reverse()
    .filter(r => r[0]).map(r => ({ time: r[0], who: r[1], action: r[2], detail: r[3] }));
}

/** Moves every entry to the "Audit archive" tab, so the record is kept but the live list starts empty. */
function apiClearAudit_(actor) {
  requireAdmin_(actor);
  const book = ss_();
  const sh = book.getSheetByName(AUDIT_TAB_);
  const n = sh ? Math.max(0, sh.getLastRow() - 1) : 0;
  if (n) {
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const rows = sh.getRange(2, 1, n, AUDIT_HEAD_.length).getDisplayValues();
      let arc = book.getSheetByName('Audit archive');
      if (!arc) {
        arc = book.insertSheet('Audit archive');
        arc.getRange(1, 1, 1, AUDIT_HEAD_.length).setValues([AUDIT_HEAD_]).setFontWeight('bold');
        arc.setFrozenRows(1);
      }
      arc.getRange(arc.getLastRow() + 1, 1, rows.length, AUDIT_HEAD_.length).setNumberFormat('@').setValues(rows);
      sh.deleteRows(2, n);
    } finally {
      lock.releaseLock();
    }
  }
  audit_(actor, 'Activity cleared', n + ' entries moved to the Audit archive tab');
  return apiAudit_(actor);
}

// ───────────────────────────── ACCESS (ADMIN PAGE) ─────────────────────────────
function apiAccess_(actor) {
  requireViewer_(actor);
  return access_();
}

function apiSaveAccess_(actor, p) {
  requireAdmin_(actor);
  const list = v => {
    const out = (Array.isArray(v) ? v : []).map(e => clean_(e, 120).toLowerCase()).filter(Boolean);
    const dom = course_().domain;
    out.forEach(e => {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw apiErr_(400, e + ' is not an email address.');
      if (dom && !e.endsWith('@' + dom)) throw apiErr_(400, e + ' is not an @' + dom + ' address.');
    });
    return out.filter((e, i) => out.indexOf(e) === i);
  };
  const owners = access_().owners;
  const admins = list(p.admins).filter(e => owners.indexOf(e) < 0);
  const viewers = list(p.viewers).filter(e => owners.indexOf(e) < 0 && admins.indexOf(e) < 0);
  PropertiesService.getScriptProperties().setProperty('ACCESS', JSON.stringify({ admins: admins, viewers: viewers }));
  audit_(actor, 'Access changed', 'admins: ' + (admins.join(', ') || 'none') + '; viewers: ' + (viewers.join(', ') || 'none'));
  return access_();
}

// ───────────────────────────── DUPLICATES ─────────────────────────────

/**
 * Marks a doubt as the same as another one (p.of), or unlinks it when p.of is empty.
 * A duplicate receives the original's answer: at once if the original is already
 * answered, otherwise when it is.
 */
function apiDuplicate_(actor, p) {
  const me = requireStaff_(actor);
  const of = clean_(p.of, 20).toUpperCase();
  if (of && !DOUBT_ID_RE_.test(of)) throw apiErr_(400, 'Enter the other doubt\'s ID, e.g. ' + course_().idPrefix + '-0012.');
  return withRow_(p.id, (sh, r, g, set, vals) => {
    if (of === g('ID')) throw apiErr_(400, 'A doubt cannot be a duplicate of itself.');
    ensureExtraHeaders_(sh);
    if (!of) {
      set('Duplicate of', '');
      addNote_(g, set, me.name + ': unlinked duplicate');
      return row_(g);
    }
    const orig = findRow_(sh, of);
    if (!orig) throw apiErr_(404, 'Doubt ' + of + ' not found.');
    const og = h => orig.vals[C[h] - 1];
    if (og('Duplicate of')) throw apiErr_(400, of + ' is itself a duplicate of ' + og('Duplicate of') + '. Link to that one instead.');
    set('Duplicate of', of);
    addNote_(g, set, me.name + ': duplicate of ' + of);
    if (og('Replied at') || og('Resolved via')) copyAnswer_(sh, r, vals, og, me, p.appUrl);
    return row_(g);
  });
}

/** { r, vals } for a doubt ID, or null. Call with the script lock held. */
function findRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return null;
  const hit = sh.getRange(2, C['ID'], last - 1, 1).createTextFinder(id).matchEntireCell(true).findNext();
  if (!hit) return null;
  return { r: hit.getRow(), vals: sh.getRange(hit.getRow(), 1, 1, NCOLS).getValues()[0] };
}

/** After an original (getter g) is answered or resolved: gives every unanswered duplicate the same outcome. */
function answerDuplicates_(sh, g, me, appUrl) {
  const last = sh.getLastRow();
  if (last < 2) return;
  const id = g('ID');
  sh.getRange(2, 1, last - 1, NCOLS).getValues().forEach((vals, i) => {
    if (vals[C['Duplicate of'] - 1] !== id) return;
    if (vals[C['Replied at'] - 1] || vals[C['Resolved via'] - 1]) return;
    copyAnswer_(sh, i + 2, vals, g, me, appUrl);
  });
}

/** Writes the original's answer (getter og) onto the duplicate in row r, and emails that student unless it was resolved without email. */
function copyAnswer_(sh, r, vals, og, me, appUrl) {
  const put = (h, v) => { vals[C[h] - 1] = v; sh.getRange(r, C[h]).setValue(v); };
  const get = h => vals[C[h] - 1];
  const links = String(og('Answer files') || '');
  put('Answer', og('Answer'));
  put('Answer files', links);
  if (!get('Claimed by')) { put('Claimed by', og('Claimed by') || me.name); put('Claimed at', new Date()); }
  put('Status', 'Answered');
  const notes = String(get('Internal notes') || '');
  put('Internal notes', (notes ? notes + '\n' : '') + 'Answered with ' + og('ID') + ' (duplicate)');
  if (og('Resolved via')) { put('Resolved via', og('Resolved via')); return; }
  const to = get('Student email');
  if (to) {
    const ids = fileIds_(links);
    const mail = {
      to: to,
      subject: `[${CONFIG.COURSE}] Answer to your doubt ${get('ID')}`,
      body: `Hi ${get('Student name')},\n\nYour doubt (${get('ID')}):\n${get('Doubt') || '(photo)'}\n\n` +
        `Another student asked the same question, so here is the answer given there:\n\n${og('Answer') || '(see attached)'}\n` +
        (ids.length ? `\n${ids.length} file${ids.length > 1 ? 's' : ''} attached.\n` : '') +
        `\n— ${og('Claimed by') || me.name}, ${CONFIG.COURSE} teaching team\n` +
        (appUrl ? `See it with equations rendered, or ask a follow-up: ${appUrl}/#my\n` : ''),
      replyTo: me.email,
    };
    if (ids.length) mail.attachments = ids.map(id => DriveApp.getFileById(id).getBlob());
    MailApp.sendEmail(mail);
  }
  put('Replied at', new Date());
}

// ───────────────────────────── SAVED REPLIES ─────────────────────────────

/** "Replies" tab: Title, Text, Added by, Added at. Created on first use; staff may also edit it in the sheet. */
function repliesSheet_() {
  const ss = ss_();
  let sh = ss.getSheetByName('Replies');
  if (!sh) {
    sh = ss.insertSheet('Replies');
    sh.getRange(1, 1, 1, 4).setValues([['Title', 'Text', 'Added by', 'Added at']]).setFontWeight('bold').setBackground('#e8eaed');
    sh.setFrozenRows(1);
    sh.setColumnWidth(1, 220); sh.setColumnWidth(2, 520);
  }
  return sh;
}

function replies_() {
  const sh = ss_().getSheetByName('Replies');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues()
    .map((row, i) => ({ r: i + 2, title: String(row[0]).trim(), text: String(row[1]) }))
    .filter(x => x.title && x.text);
}

function apiSaveReply_(actor, p) {
  const me = requireStaff_(actor);
  const title = clean_(p.title, 80);
  const text = clean_(p.text, 10000);
  if (!title) throw apiErr_(400, 'Give the reply a short title.');
  if (!text) throw apiErr_(400, 'Write the answer first, then save it as a reply.');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = repliesSheet_();
    const same = replies_().find(x => x.title.toLowerCase() === title.toLowerCase());
    if (same) sh.getRange(same.r, 1, 1, 4).setValues([[title, text, me.name, new Date()]]);
    else sh.appendRow([title, text, me.name, new Date()]);
  } finally {
    lock.releaseLock();
  }
  return { replies: replies_().map(x => ({ title: x.title, text: x.text })) };
}

function apiDeleteReply_(actor, p) {
  requireStaff_(actor);
  const title = clean_(p.title, 80).toLowerCase();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const hit = replies_().find(x => x.title.toLowerCase() === title);
    if (hit) ss_().getSheetByName('Replies').deleteRow(hit.r);
  } finally {
    lock.releaseLock();
  }
  return { replies: replies_().map(x => ({ title: x.title, text: x.text })) };
}

// ───────────────────────────── STATS ─────────────────────────────

/** Totals for the Stats page. Counts only: no names of students. */
function apiStats_(actor) {
  if (!staffByEmail_(actor) && !isAdmin_(actor)) throw apiErr_(403, 'Only TAs and faculty can see the statistics.');
  const rows = readRows_();
  const tally = (key) => {
    const m = {};
    rows.forEach(r => { const k = key(r); if (k) m[k] = (m[k] || 0) + 1; });
    return Object.keys(m).map(k => ({ label: k, n: m[k] })).sort((a, b) => b.n - a.n);
  };
  const done = r => ['Answered', 'Closed'].indexOf(r.v('Status')) >= 0;
  const hours = rows
    .filter(r => r.v('Replied at') instanceof Date && r.v('Submitted') instanceof Date)
    .map(r => (r.v('Replied at').getTime() - r.v('Submitted').getTime()) / 36e5)
    .filter(h => h >= 0)
    .sort((a, b) => a - b);
  const round1 = x => Math.round(x * 10) / 10;
  const now = Date.now();
  const dayKey = d => Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  const perDay = {};
  rows.forEach(r => { const t = r.v('Submitted'); if (t instanceof Date) perDay[dayKey(t)] = (perDay[dayKey(t)] || 0) + 1; });
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now - i * 864e5);
    days.push({ label: Utilities.formatDate(d, CONFIG.TIMEZONE, 'dd MMM'), n: perDay[dayKey(d)] || 0 });
  }
  // Doubts per week over the whole term: from the week of the first doubt to the week submissions closed
  // (or this week, if they are still open), so the chart still means something after the desk closes.
  const subs = rows.map(r => r.v('Submitted')).filter(t => t instanceof Date).map(t => t.getTime());
  const weeks = [];
  if (subs.length) {
    const close = Date.parse(settings_().submissionsClose || '');
    const end = isNaN(close) ? now : Math.min(now, close);
    const monday = t => { const d = new Date(t); const k = (Number(Utilities.formatDate(d, CONFIG.TIMEZONE, 'u')) + 6) % 7; return t - k * 864e5; };
    const perWeek = {};
    subs.forEach(t => { const k = dayKey(new Date(monday(t))); perWeek[k] = (perWeek[k] || 0) + 1; });
    for (let t = monday(Math.min.apply(null, subs)); t <= end && weeks.length < 40; t += 7 * 864e5) {
      weeks.push({ label: Utilities.formatDate(new Date(t), CONFIG.TIMEZONE, 'dd MMM'), n: perWeek[dayKey(new Date(t))] || 0 });
    }
  }
  return {
    total: rows.length,
    answered: rows.filter(done).length,
    waiting: rows.filter(r => !done(r)).length,
    waitingLong: rows.filter(r => !done(r) && r.v('Submitted') instanceof Date &&
      (now - r.v('Submitted').getTime()) / 36e5 > CONFIG.STALE_HOURS).length,
    staleHours: CONFIG.STALE_HOURS,
    reply: {
      count: hours.length,
      medianHours: hours.length ? round1(hours[Math.floor((hours.length - 1) / 2)]) : null,
      averageHours: hours.length ? round1(hours.reduce((a, b) => a + b, 0) / hours.length) : null,
    },
    byStatus: tally(r => r.v('Status')),
    byCategory: tally(r => r.v('Category')),
    byModule: tally(r => r.v('Module')),
    byMedium: tally(r => r.v('Medium')),
    byStaff: tally(r => (done(r) ? r.v('Claimed by') : '')),
    byResolution: tally(r => (done(r) ? (r.v('Resolved via') || (r.v('Replied at') ? 'Answered by email' : '')) : '')),
    byDay: days,
    byWeek: weeks,
    closedAt: settings_().submissionsClose || '',
  };
}

// ───────────────────────────── SETTINGS (ADMIN) ─────────────────────────────

/** Read by the Worker for every visitor: nothing private in here. */
function apiSettings_() {
  return Object.assign(withPortalOpts_(settings_()), { dataVer: dataVer_() });
}

/**
 * Which sections of the student portal are shown (Admin › Settings › Student portal). Everything is on
 * except "Ask a doubt", which stays off until an admin turns it on.
 */
const PORTAL_SECTIONS_ = { open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: false, final: false, report: true }; // final: Major and the total out of 100 shown to students; report: students may report a mark // open: the master switch for student access
function portalOpts_() {
  let o = {};
  try { o = JSON.parse(PropertiesService.getScriptProperties().getProperty('PORTAL_OPTS') || '{}') || {}; } catch (err) { /* defaults */ }
  const saved = o.portal || {};
  if (o.showAsk === true && saved.ask === undefined) saved.ask = true; // the earlier single switch
  const portal = {};
  Object.keys(PORTAL_SECTIONS_).forEach(k => { portal[k] = typeof saved[k] === 'boolean' ? saved[k] : PORTAL_SECTIONS_[k]; });
  return { portal: portal, showAsk: portal.ask };
}
function withPortalOpts_(s) {
  return Object.assign({}, s, portalOpts_());
}

function apiSaveSettings_(actor, p) {
  requireAdmin_(actor);
  const close = clean_(p.submissionsClose, 40);
  if (close && isNaN(Date.parse(close))) throw apiErr_(400, 'The deadline is not a valid date and time.');
  const lines = (v, max, what) => {
    const out = (Array.isArray(v) ? v : []).map(x => clean_(x, 80)).filter(String);
    const unique = out.filter((x, i) => out.indexOf(x) === i);
    if (!unique.length) throw apiErr_(400, 'Add at least one ' + what + '.');
    if (unique.length > max) throw apiErr_(400, 'At most ' + max + ' ' + what + 's.');
    return unique;
  };
  const next = {
    submissionsClose: close,
    modules: lines(p.modules, 20, 'lecture module'),
    resolvedVia: lines(p.resolvedVia, 10, '"resolved without email" option'),
  };
  PropertiesService.getScriptProperties().setProperty('SETTINGS', JSON.stringify(next));
  const before = portalOpts_().portal;
  const portal = {};
  const asked = p.portal && typeof p.portal === 'object' ? p.portal : { ask: p.showAsk === true };
  Object.keys(PORTAL_SECTIONS_).forEach(k => { portal[k] = typeof asked[k] === 'boolean' ? asked[k] : before[k]; });
  PropertiesService.getScriptProperties().setProperty('PORTAL_OPTS', JSON.stringify({ portal: portal }));
  const NAMES = { open: 'Student access', marks: 'Marks', attendance: 'Attendance', seat: 'My seat', my: 'My doubts', calendar: 'Calendar', ask: 'Ask a doubt', final: 'Major marks and final total', report: 'Mark reports' };
  const changed = Object.keys(portal).filter(k => portal[k] !== before[k]).map(k => NAMES[k] + (k === 'open' ? (portal[k] ? ' turned on' : ' turned off') : (portal[k] ? ' shown' : ' hidden')));
  if (changed.length) audit_(actor, 'Student portal sections changed', changed.join(', '));
  audit_(actor, 'Settings saved', 'deadline ' + (close || 'none') + '; ' + next.modules.length + ' modules; ' + next.resolvedVia.length + ' resolved options');
  return withPortalOpts_(settings_());
}

// ───────────────────────────── STAFF ACTIONS ─────────────────────────────

function apiQueue_(actor) {
  const me = requireStaff_(actor);
  const rows = readRows_();
  const items = rows.slice(-API.QUEUE_LIMIT).map(r => ({
    id: r.v('ID'),
    submitted: iso_(r.v('Submitted')),
    status: r.v('Status'),
    claimedBy: r.v('Claimed by'),
    claimedAt: iso_(r.v('Claimed at')),
    category: r.v('Category'),
    module: r.v('Module'),
    reference: r.v('Reference'),
    doubt: r.v('Doubt'),
    photos: String(r.v('Photos') || '').split('\n').filter(String),
    name: r.v('Student name'),
    roll: r.v('Roll no'),
    medium: r.v('Medium'),
    email: r.v('Student email'),
    answer: r.v('Answer'),
    answerFiles: fileIds_(r.v('Answer files')).length,
    resolvedVia: r.v('Resolved via'),
    duplicateOf: r.v('Duplicate of'),
    repliedAt: iso_(r.v('Replied at')),
    notes: r.v('Internal notes'),
  })).reverse();
  const cfg = settings_();
  return {
    me: me,
    staff: staff_().map(s => ({ name: s.name, role: s.role })),
    categories: CONFIG.CATEGORIES,
    lectureCategory: CONFIG.LECTURE_CATEGORY,
    mediums: CONFIG.MEDIUMS,
    idPrefix: course_().idPrefix,
    modules: cfg.modules,
    resolvedVia: cfg.resolvedVia,
    replies: replies_().map(x => ({ title: x.title, text: x.text })),
    items: items,
  };
}

function apiClaim_(actor, p) {
  const me = requireStaff_(actor);
  return withRow_(p.id, (sh, r, g, set) => {
    const holder = g('Claimed by');
    if (holder && holder !== me.name && ['Claimed', 'Escalated'].indexOf(g('Status')) >= 0 && !p.force) {
      throw apiErr_(409, `Already claimed by ${holder}.`);
    }
    set('Claimed by', me.name);
    set('Claimed at', new Date());
    if (['Open', 'Claimed'].indexOf(g('Status')) >= 0) set('Status', 'Claimed');
    return row_(g);
  });
}

function apiUnclaim_(actor, p) {
  const me = requireStaff_(actor);
  return withRow_(p.id, (sh, r, g, set) => {
    if (g('Claimed by') && g('Claimed by') !== me.name && me.role !== 'Faculty') {
      throw apiErr_(403, `Only ${g('Claimed by')} or faculty can release this doubt.`);
    }
    set('Claimed by', '');
    set('Claimed at', '');
    if (g('Status') === 'Claimed') set('Status', 'Open');
    return row_(g);
  });
}

function apiAnswer_(actor, p) {
  const me = requireStaff_(actor);
  const answer = clean_(p.answer, 10000);
  const newFiles = decodeFiles_(Array.isArray(p.files) ? p.files : []);
  const resolvedVia = clean_(p.resolvedVia, 60);
  if (resolvedVia && settings_().resolvedVia.indexOf(resolvedVia) < 0) throw apiErr_(400, 'Choose how the doubt was resolved.');
  return withRow_(p.id, (sh, r, g, set) => {
    let links = String(g('Answer files') || '').split('\n').filter(String);
    if (p.clearFiles) links = [];
    if (links.length + newFiles.length > API.MAX_FILES) {
      throw apiErr_(400, 'At most ' + API.MAX_FILES + ' files per answer.');
    }
    if (newFiles.length) {
      ensureExtraHeaders_(sh);
      const folder = uploadFolder_();
      newFiles.forEach(b => {
        b.blob.setName(g('ID') + '_answer_' + (links.length + 1) + '.' + b.ext);
        links.push('https://drive.google.com/open?id=' + folder.createFile(b.blob).getId());
      });
    }
    if (newFiles.length || p.clearFiles) set('Answer files', links.join('\n'));
    set('Answer', answer);
    if (!g('Claimed by')) { set('Claimed by', me.name); set('Claimed at', new Date()); }
    if (g('Status') === 'Open') set('Status', 'Claimed');
    if (resolvedVia) {
      // Resolved elsewhere: the student sees it on the site, but no email is sent.
      ensureExtraHeaders_(sh);
      set('Resolved via', resolvedVia);
      set('Status', 'Answered');
      addNote_(g, set, me.name + ': ' + resolvedVia + ' (no email)');
      answerDuplicates_(sh, g, me, p.appUrl);
    } else if (p.send) {
      if (!answer && !links.length) throw apiErr_(400, 'Write the answer or attach a file first.');
      const to = g('Student email');
      if (!to) throw apiErr_(400, 'This doubt has no student email.');
      const resend = !!g('Replied at');
      const mail = {
        to: to,
        subject: `[${CONFIG.COURSE}] ${resend ? 'Updated answer' : 'Answer'} to your doubt ${g('ID')}`,
        body: `Hi ${g('Student name')},\n\nYour doubt (${g('ID')}):\n${g('Doubt') || '(photo)'}\n\n` +
          `Answer:\n${answer || '(see attached)'}\n` +
          (links.length ? `\n${links.length} file${links.length > 1 ? 's' : ''} attached.\n` : '') +
          `\n— ${me.name}, ${CONFIG.COURSE} teaching team\n` +
          (p.appUrl ? `See it with equations rendered, or ask a follow-up: ${p.appUrl}/#my\n` :
            `If this did not resolve it, reply to this email or submit a new doubt mentioning ${g('ID')}.\n`),
        replyTo: me.email,
      };
      if (links.length) mail.attachments = fileIds_(links.join('\n')).map(id => DriveApp.getFileById(id).getBlob());
      MailApp.sendEmail(mail);
      set('Replied at', new Date());
      set('Resolved via', '');
      set('Status', 'Answered');
      answerDuplicates_(sh, g, me, p.appUrl);
    }
    return row_(g);
  });
}

function apiStatus_(actor, p) {
  const me = requireStaff_(actor);
  const allowed = ['Open', 'Escalated', 'Closed'];
  if (allowed.indexOf(p.status) < 0) throw apiErr_(400, 'Status must be one of ' + allowed.join(', '));
  return withRow_(p.id, (sh, r, g, set) => {
    set('Status', p.status);
    if (p.status === 'Open') { set('Claimed by', ''); set('Claimed at', ''); }
    if (p.status === 'Escalated') {
      if (!g('Claimed by')) { set('Claimed by', me.name); set('Claimed at', new Date()); }
      SpreadsheetApp.flush();
      escalate_(sh, r, me.email);
    }
    return row_(g);
  });
}

function apiNote_(actor, p) {
  const me = requireStaff_(actor);
  const note = clean_(p.note, 500);
  if (!note) throw apiErr_(400, 'Empty note.');
  return withRow_(p.id, (sh, r, g, set) => {
    addNote_(g, set, me.name + ': ' + note);
    return row_(g);
  });
}

// ───────────────────────────── SHARED ACTIONS ─────────────────────────────

/** Health check from the Worker: proves the secret matches and the sheet opens. */
function apiPing_() {
  if (!ss_().getSheetByName(QUEUE)) throw apiErr_(500, 'Queue tab not found: run setup() in the Apps Script editor.');
  return { version: API.VERSION, course: course_().code, students: roster_().list.length, admins: owners_().length };
}

/** Answered doubts without names, rolls, emails or student photos. Staff only: students see just their own. */
function apiAnswered_(actor) {
  requireStaff_(actor);
  return readRows_()
    .filter(r => r.v('Replied at') && ['Answered', 'Closed'].indexOf(r.v('Status')) >= 0)
    .slice(-API.ANSWERED_LIMIT)
    .map(r => ({
      id: r.v('ID'),
      category: r.v('Category'),
      module: r.v('Module'),
      reference: r.v('Reference'),
      doubt: r.v('Doubt'),
      answer: r.v('Answer'),
      answerFiles: fileIds_(r.v('Answer files')).length,
      repliedAt: iso_(r.v('Replied at')),
    }))
    .reverse();
}

/**
 * One attached file, as base64. Only staff and the student who asked the doubt may open it.
 */
function apiFile_(actor, p) {
  const id = clean_(p.id, 20);
  if (!DOUBT_ID_RE_.test(id)) throw apiErr_(400, 'Bad doubt ID.');
  const kind = p.kind === 'photo' ? 'Photos' : 'Answer files';
  const row = readRows_().find(r => r.v('ID') === id);
  if (!row) throw apiErr_(404, 'Doubt not found.');
  const isStaff = !!staffByEmail_(actor);
  const isOwner = String(row.v('Student email')).toLowerCase() === actor;
  if (!isStaff && !isOwner) throw apiErr_(403, 'You cannot open this file.');
  const fid = fileIds_(row.v(kind))[Math.floor(Number(p.n) || 0)];
  if (!fid) throw apiErr_(404, 'File not found.');
  const blob = DriveApp.getFileById(fid).getBlob();
  const bytes = blob.getBytes();
  if (bytes.length > 8 * 1024 * 1024) throw apiErr_(413, 'File is too large to show here. Open it from the email.');
  return { name: blob.getName(), type: blob.getContentType(), data: Utilities.base64Encode(bytes) };
}

// ───────────────────────────── HELPERS ─────────────────────────────

/** Validates uploaded base64 files and turns them into blobs. */
function decodeFiles_(files) {
  if (files.length > API.MAX_FILES) throw apiErr_(400, 'At most ' + API.MAX_FILES + ' files.');
  return files.map((f, i) => {
    const type = String(f.type || '');
    if (API.ALLOWED_TYPES.indexOf(type) < 0) throw apiErr_(400, 'Only images (JPG/PNG/WebP) and PDF are allowed.');
    const bytes = Utilities.base64Decode(String(f.data || ''));
    if (bytes.length > API.MAX_FILE_BYTES) throw apiErr_(400, 'Each file must be under 5 MB.');
    const ext = type === 'application/pdf' ? 'pdf' : type.split('/')[1].replace('jpeg', 'jpg');
    return { blob: Utilities.newBlob(bytes, type), ext: ext, i: i };
  });
}

/** Drive file IDs from a cell of newline-separated links. */
function fileIds_(cell) {
  return String(cell || '').split('\n')
    .map(s => (s.match(/[?&]id=([\w-]+)/) || s.match(/\/d\/([\w-]+)/) || [])[1])
    .filter(Boolean);
}


function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function apiErr_(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function clean_(v, max) {
  return String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max);
}

function iso_(v) {
  return v instanceof Date ? v.toISOString() : (v || '');
}

function staffByEmail_(email) {
  return staff_().find(s => s.email === String(email).toLowerCase()) || null;
}

function requireStaff_(actor) {
  const s = staffByEmail_(actor);
  if (!s) throw apiErr_(403, 'Only TAs and faculty listed in the Staff sheet can do this.');
  return { name: s.name, email: s.email, role: s.role === 'Faculty' ? 'Faculty' : 'TA' };
}

/** All Queue rows as objects with v(header). */
function readRows_() {
  const sh = ss_().getSheetByName(QUEUE);
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, NCOLS).getValues()
    .filter(row => row[C['ID'] - 1])
    .map(row => ({ v: h => row[C[h] - 1] }));
}

function countToday_(sh, email) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const today = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
  return sh.getRange(2, 1, last - 1, COLS.length).getValues().filter(row => {
    const t = row[C['Submitted'] - 1];
    return String(row[C['Student email'] - 1]).toLowerCase() === email && t instanceof Date &&
      Utilities.formatDate(t, CONFIG.TIMEZONE, 'yyyy-MM-dd') === today;
  }).length;
}

/** Locks, finds the row for a doubt ID, and hands getters/setters to fn. */
function withRow_(id, fn) {
  id = clean_(id, 20);
  if (!DOUBT_ID_RE_.test(id)) throw apiErr_(400, 'Bad doubt ID.');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = ss_().getSheetByName(QUEUE);
    const last = sh.getLastRow();
    if (last < 2) throw apiErr_(404, 'Doubt not found.');
    const hit = sh.getRange(2, C['ID'], last - 1, 1).createTextFinder(id).matchEntireCell(true).findNext();
    if (!hit) throw apiErr_(404, 'Doubt ' + id + ' not found.');
    const r = hit.getRow();
    const vals = sh.getRange(r, 1, 1, NCOLS).getValues()[0];
    const g = h => vals[C[h] - 1];
    const set = (h, v) => { vals[C[h] - 1] = v; sh.getRange(r, C[h]).setValue(v); };
    return fn(sh, r, g, set, vals);
  } finally {
    lock.releaseLock();
  }
}

function row_(g) {
  return {
    id: g('ID'), status: g('Status'), claimedBy: g('Claimed by'), claimedAt: iso_(g('Claimed at')),
    answer: g('Answer'), answerFiles: fileIds_(g('Answer files')).length, resolvedVia: g('Resolved via'),
    duplicateOf: g('Duplicate of'),
    repliedAt: iso_(g('Replied at')), notes: g('Internal notes'),
  };
}

function addNote_(g, set, text) {
  const prev = String(g('Internal notes') || '');
  set('Internal notes', prev ? prev + '\n' + text : text);
}

/** Drive folder for website uploads; staff get view access when it is created. */
function uploadFolder_() {
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty('WEB_UPLOAD_FOLDER_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (err) { /* deleted: recreate */ }
  }
  const folder = DriveApp.createFolder(CONFIG.COURSE + ' Doubt Desk — website uploads');
  p.setProperty('WEB_UPLOAD_FOLDER_ID', folder.getId());
  const emails = staff_().map(s => s.email).filter(Boolean);
  if (emails.length) folder.addViewers(emails);
  return folder;
}

/** Run after adding new staff: shares the website upload folder with everyone in the Staff sheet. */
function shareWebUploadsWithStaff() {
  const emails = staff_().map(s => s.email).filter(Boolean);
  uploadFolder_().addViewers(emails);
  Logger.log('Website upload folder shared with ' + emails.length + ' staff.');
}
