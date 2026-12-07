/*
 * Demo back end for `npm run demo`: the real pages with the invented DEMO101 sample class.
 * Nothing leaves the browser. The student page shows one sample student, /ta a sample TA and
 * /admin a sample admin; doubts, answers and mark queries are kept in localStorage so the
 * three pages see each other's changes. "Reset demo" in the banner starts over.
 */
(function () {
  const realFetch = window.fetch.bind(window);
  const page = location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
  const ROLE = page === '/ta' || page === '/stats' ? 'ta' : page === '/admin' ? 'admin' : 'student';
  const KEY = 'coursePortalDemo';
  const S = JSON.parse(localStorage.getItem(KEY) || 'null') || { doubts: [], queries: [], course: null, settings: null, counter: 0 };
  const save = () => localStorage.setItem(KEY, JSON.stringify(S));
  const now = () => new Date().toISOString();

  // Seeded generator, so every visitor sees the same class.
  let seed = 1010;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

  const COURSE = Object.assign({
    code: 'DEMO101', title: 'Demo Course', institute: 'Example Institute of Technology', department: 'Department of Physics',
    session: 'AY 2026-27 Semester 1', domain: 'example.edu', emailFromRoll: true, rollPattern: '^[A-Z]\\d{2}[A-Z]{2,4}\\d{3,5}$',
    timezone: 'Asia/Kolkata', portalUrl: location.origin + '/', instructors: [{ name: 'Dr. Instructor One', email: 'instructor.one@example.edu' }, { name: 'Dr. Instructor Two', email: 'instructor.two@example.edu' }],
    signature: 'Course Teaching Team\nDepartment of Physics\nExample Institute of Technology', attendanceSignature: 'Teaching Assistant\nDepartment of Physics',
    threshold: 75, calendarYear: 2026, batches: ['English medium', 'Hindi medium'], modules: ['Module 1: Electrostatics', 'Module 2: Magnetostatics', 'Module 3: Electrodynamics', 'Module 4: Optics', 'Not sure'],
    idPrefix: 'DD', attendanceSheet: '', attendanceTab: 'Combined', gradeSheet: '', gradeTab: 'Grades',
    scheme: { quizzes: 20, assignments: 10, minor: 25, major: 45 }, classroomAssignments: false,
  }, S.course || {});
  const SETTINGS = Object.assign({
    submissionsClose: '', modules: COURSE.modules, resolvedVia: ['Solved in class', 'Solved in person'],
    portal: { open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: true, final: true, report: true },
  }, S.settings || {});
  const pub = () => ({ code: COURSE.code, title: COURSE.title, institute: COURSE.institute, domain: COURSE.domain, threshold: COURSE.threshold,
    batches: COURSE.batches, idPrefix: COURSE.idPrefix, timezone: COURSE.timezone, rollPattern: COURSE.rollPattern, scheme: COURSE.scheme,
    classroomAssignments: COURSE.classroomAssignments, instructors: COURSE.instructors.map((i) => i.name) });

  // ── The class: the sample roll list, an invented register and grade sheet ──
  let students = [];
  const dates = [];
  for (let d = new Date(2026, 7, 3); dates.length < 39; d.setDate(d.getDate() + 1)) {
    const mid = d >= new Date(2026, 8, 14) && d <= new Date(2026, 8, 19);
    if ([1, 3, 5].includes(d.getDay()) && !mid) dates.push(String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0'));
  }
  const HELD = 36;
  const ready = realFetch('/samples/students_sample.csv').then((r) => r.text()).then((t) => {
    students = t.trim().split(/\r?\n/).slice(1).map((l) => { const [roll, name, batch] = l.split(','); return { roll, name, batch: batch.replace(' medium', '') }; });
    students.forEach((s) => {
      const x = rnd(), p = x < 0.62 ? 0.97 : x < 0.85 ? 0.88 : x < 0.95 ? 0.74 : 0.55;
      s.marks = dates.map((_, i) => { if (i >= HELD) return '.'; const r = rnd(); return r < p ? 'Y' : r < p + (1 - p) * 0.15 ? 'L' : r < p + (1 - p) * 0.22 ? 'E' : 'N'; }).join('');
      const a = Math.min(0.98, Math.max(0.3, 0.68 + (rnd() - 0.5) * 0.5));
      s.grades = [10, 10, 10, 10, 10, 25, 45].map((mx) => Math.round(Math.min(mx, Math.max(0, a * mx + (rnd() - 0.5) * mx * 0.25)) * 2) / 2);
      s.block = s.batch === 'English' ? 'ABCDEFG'[Math.floor(rnd() * 7)] : 'ABCD'[Math.floor(rnd() * 4)];
    });
  });
  // The student page shows a student around 80% attendance with every kind of mark.
  let picked = null;
  const me = () => picked || (picked = students.filter((s) => /N/.test(s.marks) && /L/.test(s.marks) && /E/.test(s.marks))
    .sort((a, b) => Math.abs(attendanceOf(a).percent - 80) - Math.abs(attendanceOf(b).percent - 80))[0] || students[0]);
  const LABELS = ['Quiz 1', 'Quiz 2', 'Assignment 1', 'Assignment 2', 'Assignment 3', 'Minor', 'Major'];
  const MAX = [10, 10, 10, 10, 10, 25, 45];

  function attendanceOf(s) {
    const sessions = dates.slice(0, HELD).map((d, i) => ({ label: 'C' + (i + 1), date: d, mark: s.marks[i] === '.' ? '' : s.marks[i] }));
    const c = (m) => sessions.filter((x) => x.mark === m).length;
    const present = c('Y'), absent = c('N'), leave = c('L'), excused = c('E'), counted = present + absent + leave;
    const percent = counted ? Math.round(present / counted * 1000) / 10 : null, t = COURSE.threshold / 100, remaining = dates.length - HELD;
    const toRecover = percent === null || percent >= COURSE.threshold ? 0 : Math.ceil((t * counted - present) / (1 - t) - 1e-9);
    const lv = absent + leave >= 13 ? 'L3' : absent + leave >= 9 ? 'L2' : absent + leave >= 5 ? 'L1' : '';
    return { found: true, name: s.name, batch: s.batch, threshold: COURSE.threshold, held: HELD, present, absent, leave, excused, notApplicable: 0, percent,
      remaining, toRecover, canReach: toRecover <= remaining, level: lv, bestPossible: Math.round((present + remaining) / (counted + remaining) * 1000) / 10,
      asOf: dates[HELD - 1], sessions };
  }
  function marksOf(s) {
    const avg = (i) => Math.round(students.reduce((t, x) => t + x.grades[i], 0) / students.length * 100) / 100;
    const items = LABELS.map((l, i) => {
      const q = S.queries.filter((x) => x.roll === s.roll && x.label === l).pop();
      return Object.assign({ label: l, max: MAX[i], total: false, mark: s.grades[i], text: '', evaluated: true, average: avg(i), hist: null },
        q ? { query: { status: q.status, time: q.time, note: q.note } } : {});
    });
    return { found: true, name: s.name, items: SETTINGS.portal.final ? items : items.filter((x) => x.label !== 'Major'), final: SETTINGS.portal.final, reportOpen: SETTINGS.portal.report, dereg: null };
  }
  const meta = () => ({ categories: ['Lecture concept', 'Practice problem', 'Assignment', 'Quiz or exam', 'Other'], lectureCategory: 'Lecture concept',
    modules: SETTINGS.modules, mediums: COURSE.batches, rollPattern: COURSE.rollPattern });
  const SEED_DOUBTS = [
    { id: 'DD-0002', submitted: '2026-10-14T15:38:00Z', status: 'Answered', claimedBy: 'TA 01', category: 'Lecture concept', module: 'Module 2: Magnetostatics',
      doubt: 'Why is the magnetic field inside a long solenoid uniform?', name: 'Aarav Sharma', roll: 'B26CS1503', medium: 'English medium',
      answer: 'Outside, the fields of opposite sides of each turn cancel; Ampère\'s law on a rectangle inside then gives the same B = μ₀nI at every point.', repliedAt: '2026-10-15T07:09:00Z' },
    { id: 'DD-0001', submitted: '2026-10-12T10:00:00Z', status: 'Closed', claimedBy: 'TA 02', category: 'Practice problem', module: '',
      doubt: 'Please explain problem 6 of practice sheet 3.', name: 'Diya Nair', roll: 'B26EE1611', medium: 'Hindi medium', answer: '', resolvedVia: 'Solved in class', repliedAt: '' },
  ];
  const allDoubts = () => S.doubts.slice().reverse().concat(SEED_DOUBTS).map((d) => Object.assign({ claimedAt: '', reference: '', photos: [], email: d.roll.toLowerCase() + '@example.edu', answerFiles: 0, resolvedVia: '', duplicateOf: '', notes: '' }, d));
  const find = (id) => S.doubts.find((d) => d.id === id) || SEED_DOUBTS.find((d) => d.id === id);
  const row = (d) => ({ id: d.id, status: d.status, claimedBy: d.claimedBy || '', claimedAt: d.claimedAt || '', answer: d.answer || '', answerFiles: 0, resolvedVia: d.resolvedVia || '', duplicateOf: '', repliedAt: d.repliedAt || '', notes: '' });

  const USER = {
    student: () => ({ email: me().roll.toLowerCase() + '@example.edu', name: me().name, role: 'student', roll: me().roll, staff: false, admin: false, viewer: false }),
    ta: () => ({ email: 'ta01@example.edu', name: 'TA 01', role: 'TA', staff: true, admin: false, viewer: false }),
    admin: () => ({ email: 'instructor.one@example.edu', name: 'Dr. Instructor One', role: 'Faculty', staff: true, admin: true, viewer: false }),
  };
  const GET = {
    '/api/config': () => ({ clientId: 'demo', domain: COURSE.domain, course: COURSE.code, courseInfo: pub(), submissionsClose: SETTINGS.submissionsClose, showAsk: true, portal: SETTINGS.portal }),
    '/api/me': () => USER[ROLE](),
    '/api/marks': () => marksOf(me()),
    '/api/attendance': () => attendanceOf(me()),
    '/api/seat': () => ({ classroom: { room: me().batch === 'English' ? 'LHC 110' : 'LHC 101', block: me().block }, exams: [{ exam: 'Major exam', when: '21 Nov 2026, 10:00', room: 'LHC 110', block: 'E', seat: 'E-023' }] }),
    '/api/my-status': () => ({}),
    '/api/my': () => Object.assign(meta(), { items: S.doubts.filter((d) => d.roll === me().roll).slice().reverse().map((d) => ({ id: d.id, submitted: d.submitted, status: d.status, category: d.category, module: d.module, reference: '', doubt: d.doubt, photos: 0, answer: d.repliedAt ? d.answer : '', answerFiles: 0, answeredBy: d.repliedAt ? d.claimedBy : '', resolvedVia: '', repliedAt: d.repliedAt || '' })) }),
    '/api/calendar': () => ({ year: 2026, batch: ROLE === 'student' ? me().batch : '', batches: (ROLE === 'student' ? [me().batch] : ['English', 'Hindi']).map((b) => ({ batch: b, classes: dates.map((d, i) => ({ label: 'C' + (i + 1), date: d, held: i < HELD })) })),
      exams: [{ exam: 'Minor exam', when: '16 Sep 2026, 10:00' }, { exam: 'Major exam', when: '21 Nov 2026, 10:00' }],
      events: [{ date: '2026-08-31', time: '18:00-19:00', title: 'Quiz 1', note: 'LHC 110' }, { date: '2026-10-26', time: '18:00-19:00', title: 'Quiz 2', note: 'LHC 110' }], deadline: SETTINGS.submissionsClose }),
    '/api/queue': () => Object.assign(meta(), { me: { name: 'TA 01', email: 'ta01@example.edu', role: 'TA' }, staff: [{ name: 'TA 01', role: 'TA' }, { name: 'TA 02', role: 'TA' }], idPrefix: COURSE.idPrefix, resolvedVia: SETTINGS.resolvedVia, replies: [], items: allDoubts() }),
    '/api/answered': () => ({ items: allDoubts().filter((d) => d.repliedAt) }),
    '/api/my-duty': () => ({ weekly: [], exams: [] }),
    '/api/my-mark-queries': () => ({ items: [] }),
    '/api/stats': () => {
      // An invented term: 214 doubts from August to the doubt deadline, then the live demo doubts on top.
      const extra = S.doubts.length, open = S.doubts.filter((d) => !d.repliedAt).length;
      const L = (pairs) => pairs.map(([label, n]) => ({ label, n }));
      const weeks = [6, 14, 19, 23, 17, 11, 25, 9, 12, 18, 21, 16, 15, 8].map((n, i) => {
        const d = new Date(2026, 7, 3 + 7 * i);
        return { label: String(d.getDate()).padStart(2, '0') + ' ' + d.toLocaleString('en-GB', { month: 'short' }), n };
      });
      const days = Array.from({ length: 14 }, (_, i) => { const d = new Date(Date.now() - (13 - i) * 864e5); return { label: String(d.getDate()).padStart(2, '0') + ' ' + d.toLocaleString('en-GB', { month: 'short' }), n: i === 13 ? extra : 0 }; });
      return {
        total: 214 + extra, answered: 210 + extra - open, waiting: 4 + open, waitingLong: 0, staleHours: 48,
        reply: { count: 171, medianHours: 6.5, averageHours: 11.2 },
        byStatus: L([['Answered', 171], ['Closed', 39], ['Open', 4 + open]]),
        byCategory: L([['Lecture concept', 92], ['Practice problem', 61], ['Assignment', 33], ['Quiz or exam', 21], ['Other', 7 + extra]]),
        byModule: L([['Module 2: Magnetostatics', 34], ['Module 3: Electrodynamics', 27], ['Module 1: Electrostatics', 19], ['Module 4: Optics', 12]]),
        byMedium: L([['English medium', 131 + extra], ['Hindi medium', 83]]),
        byStaff: L([['TA 01', 31], ['TA 04', 27], ['TA 02', 24], ['TA 07', 22], ['TA 03', 19], ['TA 05', 17], ['Dr. Instructor One', 12]]),
        byResolution: L([['Answered by email', 171], ['Solved in class', 26], ['Solved in person', 13]]),
        byDay: days, byWeek: weeks, closedAt: '2026-11-07T23:59:59+05:30',
      };
    },
    '/api/settings': () => Object.assign({}, SETTINGS, { course: pub() }),
    '/api/admin/course': () => ({ course: COURSE, students: students.length, links: { register: '#course', grades: '#course', portal: '#course' } }),
    '/api/admin/students': () => ({ items: students.map((s) => ({ roll: s.roll, name: s.name, batch: s.batch + ' medium', email: '' })), pattern: COURSE.rollPattern, domain: COURSE.domain }),
    '/api/admin/attendance': () => ({ threshold: COURSE.threshold, levels: [[5, 'L1'], [9, 'L2'], [13, 'L3']], classes: dates.map((d, i) => ({ label: 'C' + (i + 1), date: d })),
      students: students.map((s) => ({ roll: s.roll, name: s.name, batch: s.batch, marks: s.marks.replace(/\./g, '.') })), source: ['English', 'Hindi'], duplicates: [], deregistered: [], readAt: now() }),
    '/api/admin/seating': () => ({ classroom: students.map((s) => ({ roll: s.roll, name: s.name, cohort: s.batch, room: s.batch === 'English' ? 'LHC 110' : 'LHC 101', block: s.block, seat: '', published: '2026-08-01 10:00' })), exams: [], rooms: [], moves: [] }),
    '/api/admin/mark-queries': () => ({ items: S.queries.map((q) => ({ id: q.id, time: q.time, roll: q.roll, name: q.name, batch: '', assessment: q.label, mark: q.mark, comment: q.comment, status: q.status, note: q.note || '', resolvedBy: '', resolvedAt: '', notifiedAt: '' })) }),
    '/api/admin/access': () => ({ owners: ['instructor.one@example.edu'], admins: ['instructor.two@example.edu'], viewers: [] }),
    '/api/admin/marks': () => ({ columns: LABELS.map((l, i) => ({ key: l + ' (/' + MAX[i] + ')', label: l, max: MAX[i], total: false, entered: students.length, average: null, released: true })), showAverage: true, saved: false, tab: 'Grades' }),
  };
  const POST = {
    '/api/doubts': (b) => { S.counter++; const id = COURSE.idPrefix + '-' + String(S.counter + 2).padStart(4, '0'); S.doubts.push({ id, submitted: now(), status: 'Open', category: b.category, module: b.module || '', doubt: b.doubt, name: b.name, roll: me().roll, medium: b.medium, answer: '' }); save(); return { id }; },
    '/api/claim': (b) => { const d = find(b.id); Object.assign(d, { claimedBy: 'TA 01', claimedAt: now(), status: 'Claimed' }); save(); return row(d); },
    '/api/unclaim': (b) => { const d = find(b.id); Object.assign(d, { claimedBy: '', claimedAt: '', status: 'Open' }); save(); return row(d); },
    '/api/answer': (b) => { const d = find(b.id); d.answer = b.answer; if (b.send) Object.assign(d, { status: 'Answered', repliedAt: now() }); save(); return row(d); },
    '/api/status': (b) => { const d = find(b.id); d.status = b.status; d.resolvedVia = b.resolvedVia || ''; save(); return row(d); },
    '/api/marks/query': (b) => { const s = me(); S.queries.push({ id: 'MQ-' + String(S.queries.length + 1).padStart(4, '0'), time: now().slice(0, 16).replace('T', ' '), roll: s.roll, name: s.name, label: b.label, comment: b.comment, mark: String(s.grades[LABELS.indexOf(b.label)]), status: 'Open' }); save(); return { ok: true }; },
    '/api/admin/mark-queries': (b) => { const q = S.queries.find((x) => x.id === b.id); if (q) { q.status = b.status; q.note = b.note; save(); } return GET['/api/admin/mark-queries'](); },
    '/api/admin/course': (b) => { S.course = b.course; save(); Object.assign(COURSE, b.course); return GET['/api/admin/course'](); },
    '/api/admin/students': (b) => (b.dryRun ? { count: b.rows.length, added: 0, removed: 0, duplicates: [], removedRolls: [] } : { count: b.rows.length }),
    '/api/settings': (b) => { S.settings = Object.assign({}, SETTINGS, b); save(); Object.assign(SETTINGS, S.settings); return GET['/api/settings'](); },
  };
  Object.assign(POST, {
    '/api/admin/sheets/inspect': (b) => (b.kind === 'grades'
      ? { kind: 'grades', title: 'DEMO101 Grade sheet', tabs: [{ name: 'Grades', students: students.length, notOnRoll: 0, columns: LABELS.map((l, i) => ({ label: l, max: MAX[i], total: false })).concat([{ label: 'Total', max: 100, total: true }]) }], preview: [] }
      : { kind: 'register', title: 'DEMO101 Class register', tabs: ['English', 'Hindi'].map((b2) => ({ name: b2, students: students.filter((s) => s.batch === b2).length, classes: 39, held: HELD, last: 'C36 (' + dates[HELD - 1] + ')', combined: false, notOnRoll: 0 })), preview: [], missing: 0 }),
    '/api/admin/sheets/create-register': () => ({ url: '#demo', tabs: [{ name: 'English', students: students.filter((s) => s.batch === 'English').length }, { name: 'Hindi', students: students.filter((s) => s.batch === 'Hindi').length }], classes: 39, shared: 1 }),
    '/api/admin/sheets/create-grades': () => ({ url: '#demo', students: students.length, columns: LABELS.map((l, i) => l + ' (/' + MAX[i] + ')'), shared: 1 }),
    '/api/admin/sheets/sync': (b) => ({ added: 0, byTab: [], rolls: [] }),
    '/api/admin/classroom/courses': () => ({ courses: [{ id: 'demo', name: 'DEMO101 Demo Course', section: '2026-27' }] }),
    '/api/admin/classroom/roster': () => ({ rows: students.map((s) => ({ roll: s.roll, name: s.name, batch: '', email: '', ok: true })), unmatched: 0 }),
    '/api/admin/classroom/work': () => ({ work: [{ id: 'a1', title: 'Assignment 1', maxPoints: 10 }] }),
    '/api/admin/classroom/grades': (b) => ({ graded: students.length, filled: 0, kept: students.length, notInSheet: 0 }),
    '/api/admin/publish-token': (b) => (b.action === 'create' ? { token: 'cpt_demo_token_not_real', createdAt: now() } : { exists: b.action !== 'revoke', createdAt: '2026-08-01T10:00:00Z' }),
    '/api/admin/snapshot': () => ({ result: 'Demo: nothing is sent anywhere.' }),
  });
  GET['/api/admin/last-edit'] = () => ({ edit: { sheet: 'class register', tab: 'English', cell: 'AN14', by: 'ta01@example.edu', at: now() } });
  const LIST = /\/(notices|dereg|audit|ta-duty|events|evaluators|at-risk)$/;

  window.fetch = async function (input, opts) {
    const url = new URL(String(input), location.origin);
    if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/auth/')) return realFetch(input, opts);
    await ready;
    await new Promise((r) => setTimeout(r, 120));
    const post = opts && opts.method === 'POST';
    const fn = (post ? POST : GET)[url.pathname];
    let data = fn ? fn(opts && opts.body ? JSON.parse(opts.body) : {}) : LIST.test(url.pathname) ? { items: [] } : post ? { ok: true } : {};
    if (url.pathname === '/api/health') data = { ok: true, checks: [{ name: 'Demo mode', ok: true, detail: 'sample data in your browser; nothing is sent anywhere' }] };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  // The demo term is over, so the calendar opens with past dates shown.
  if (page === '/calendar') document.addEventListener('DOMContentLoaded', () => {
    const t = setInterval(() => { const c = document.getElementById('calPast'); if (c && document.querySelector('#calBox .cal-row, #calBox .card')) { clearInterval(t); if (!c.checked) { c.checked = true; c.dispatchEvent(new Event('change')); } } }, 150);
    setTimeout(() => clearInterval(t), 8000);
  });
  // A banner to switch between the three views.
  document.addEventListener('DOMContentLoaded', () => {
    const bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:9999;background:#111c33;color:#fff;font:13px/1.2 system-ui,sans-serif;padding:8px 12px;border-radius:999px;box-shadow:0 4px 18px rgba(0,0,0,.25);display:flex;gap:10px;align-items:center';
    const link = (href, label) => '<a href="' + href + '" style="color:' + (page === href.replace(/\/$/, '') || (href === '/' && page === '/') ? '#f2b33d' : '#fff') + ';text-decoration:none;font-weight:600">' + label + '</a>';
    bar.innerHTML = '<b>Demo · sample data</b>' + link('/', 'Student') + link('/ta', 'TA') + link('/admin', 'Admin') + link('/calendar', 'Calendar') +
      '<button type="button" style="background:none;border:1px solid #fff6;color:#fff;border-radius:999px;padding:2px 8px;cursor:pointer">Reset demo</button>';
    bar.querySelector('button').onclick = () => { localStorage.removeItem(KEY); location.reload(); };
    document.body.appendChild(bar);
  });
  window.confirm = () => true;
})();
