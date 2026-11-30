/**
 * Course Portal: the course's own details, and the student roll list.
 *
 * Nothing course-specific is written into the code. Everything below is a default that the
 * Admin page (Admin › Settings › Course) overrides; what an admin saves is kept in the
 * COURSE_INFO script property, so updating the code never resets it.
 *
 * The only value you may want to edit here before the first run is SETUP.FIRST_ADMIN.
 */

const SETUP = {
  // The first course admin. Leave empty to make whoever runs setup() the first admin.
  // More admins, viewers, TAs and faculty are added later from the Admin page and the Staff tab.
  FIRST_ADMIN: '',
};

const COURSE_DEFAULTS_ = {
  code: 'DEMO101',
  title: 'Demo Course',
  institute: 'Example Institute of Technology',
  department: 'Department of Physics',
  session: 'AY 2026-27 Semester 1',
  domain: 'example.edu',                         // institute Google Workspace domain; '' allows any Google account
  emailFromRoll: true,                           // student email = roll@domain unless the roll list gives one
  rollPattern: '^[A-Z]\\d{2}[A-Z]{2,4}\\d{3,5}$', // what a roll number looks like; '' accepts anything
  timezone: 'Asia/Kolkata',
  portalUrl: '',                                 // the Worker's address, for links in mail (https://...workers.dev/)
  instructors: [                                 // printed in mail and Cc'd on notices
    { name: 'Dr. Instructor One', email: 'instructor.one@example.edu' },
    { name: 'Dr. Instructor Two', email: 'instructor.two@example.edu' },
  ],
  signature: 'Course Teaching Team\nDepartment of Physics\nExample Institute of Technology',
  attendanceSignature: 'Teaching Assistant\nDepartment of Physics, Example Institute of Technology',
  threshold: 75,                                 // attendance percent required
  calendarYear: 2026,                            // dd/mm dates on the register are read in this academic year
  batches: ['English medium', 'Hindi medium'],   // the batch / section choice on the Ask form
  modules: ['Module 1', 'Module 2', 'Module 3', 'Module 4', 'Not sure'],
  idPrefix: 'DD',                                // doubt IDs: DD-0001, DD-0002, ...
  attendanceSheet: '',                           // link or ID of the class register; '' = this spreadsheet
  attendanceTab: 'Combined',                     // preferred register tab; any tab with a "Roll Number" header is read
  gradeSheet: '',                                // link or ID of the grade sheet; '' = this spreadsheet
  gradeTab: 'Grades',                            // tab holding the marks
  // How the total on the student's Marks tab is made: quizzes summed, assignments averaged, Minor, Major.
  // 0 leaves a part out. The Major counts only once an admin turns on "Final marks".
  scheme: { quizzes: 20, assignments: 10, minor: 25, major: 45 },
  classroomAssignments: false,                   // true: assignment-mark queries go to Google Classroom, not the Report button
  registerRoll: '',                              // register's roll-number heading, if not "Roll Number" (exact text, or /regex/)
  registerClass: '',                             // register's class headings, if not C1, C2, ... (e.g. /^Lecture\s*\d+$/)
  gradeRoll: '',                                 // grade sheet's roll-number heading, if not "Roll No"
};

// Fields an admin may change from the page, with their type.
const COURSE_FIELDS_ = {
  code: 'text', title: 'text', institute: 'text', department: 'text', session: 'text', domain: 'text',
  emailFromRoll: 'bool', rollPattern: 'text', timezone: 'text', portalUrl: 'text', instructors: 'people',
  signature: 'long', attendanceSignature: 'long', threshold: 'number', calendarYear: 'number',
  batches: 'list', modules: 'list', idPrefix: 'text', attendanceSheet: 'text', attendanceTab: 'text',
  gradeSheet: 'text', gradeTab: 'text', scheme: 'scheme', classroomAssignments: 'bool',
  registerRoll: 'text', registerClass: 'text', gradeRoll: 'text',
};

let courseCache_ = null;

/** The course details: saved values over the defaults. Read once per execution. */
function course_() {
  if (courseCache_) return courseCache_;
  let saved = {};
  try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('COURSE_INFO') || '{}') || {}; } catch (err) { /* defaults */ }
  const c = {};
  Object.keys(COURSE_DEFAULTS_).forEach(k => {
    const d = COURSE_DEFAULTS_[k];
    const v = saved[k];
    c[k] = v === undefined || v === null || (Array.isArray(d) && !Array.isArray(v)) || (typeof d !== 'object' && typeof v !== typeof d) ? d : v;
  });
  c.domain = String(c.domain || '').trim().toLowerCase().replace(/^@/, '');
  courseCache_ = c;
  return c;
}

/** What the pages may show to anyone: no sheet links, nothing private. */
function publicCourse_() {
  const c = course_();
  return {
    code: c.code, title: c.title, institute: c.institute, department: c.department, session: c.session,
    domain: c.domain, threshold: c.threshold, batches: c.batches, idPrefix: c.idPrefix,
    instructors: c.instructors.map(i => i.name), timezone: c.timezone, rollPattern: c.rollPattern, scheme: c.scheme, classroomAssignments: c.classroomAssignments,
  };
}

function rollRe_() {
  const p = course_().rollPattern;
  try { return p ? new RegExp(p, 'i') : /^[A-Za-z0-9._-]{2,30}$/; } catch (err) { return /^[A-Za-z0-9._-]{2,30}$/; }
}

/** A doubt ID of this install (DD-0012), or one made under an earlier prefix. */
const DOUBT_ID_RE_ = /^[A-Z][A-Z0-9]{0,7}-\d+$/;

function instructorEmails_() {
  return course_().instructors.map(i => String(i.email || '').trim()).filter(Boolean).join(',');
}
function instructorNames_() {
  return course_().instructors.map(i => String(i.name || '').trim()).filter(Boolean).join(', ');
}
function portalUrl_() {
  const u = String(course_().portalUrl || '').trim();
  return u ? (u.endsWith('/') ? u : u + '/') : '';
}

/** A spreadsheet ID from a pasted link or ID; '' stays ''. */
function sheetId_(v) {
  const s = String(v || '').trim();
  const m = s.match(/\/d\/([\w-]{20,})/);
  return m ? m[1] : s;
}
function attendanceBook_() {
  const id = sheetId_(course_().attendanceSheet);
  return id ? SpreadsheetApp.openById(id) : ss_();
}
function gradeBook_() {
  const id = sheetId_(course_().gradeSheet);
  return id ? SpreadsheetApp.openById(id) : ss_();
}

// ───────────────────────────── COURSE SETTINGS (ADMIN) ─────────────────────────────

function apiCourse_(actor) {
  requireViewer_(actor);
  const c = course_();
  const url = id => 'https://docs.google.com/spreadsheets/d/' + id + '/edit';
  const own = ss_().getId();
  return {
    course: c, defaults: COURSE_DEFAULTS_, students: roster_().list.length,
    links: { register: url(sheetId_(c.attendanceSheet) || own), grades: url(sheetId_(c.gradeSheet) || own), portal: url(own) },
  };
}

function apiSaveCourse_(actor, p) {
  requireAdmin_(actor);
  const v = p.course || {};
  const next = {};
  Object.keys(COURSE_FIELDS_).forEach(k => {
    if (v[k] === undefined) return;
    const t = COURSE_FIELDS_[k];
    if (t === 'text') next[k] = clean_(v[k], 300);
    else if (t === 'long') next[k] = clean_(v[k], 2000);
    else if (t === 'bool') next[k] = v[k] === true;
    else if (t === 'number') { const n = Number(v[k]); if (!isFinite(n)) throw apiErr_(400, k + ' must be a number.'); next[k] = n; }
    else if (t === 'list') next[k] = (Array.isArray(v[k]) ? v[k] : []).map(x => clean_(x, 80)).filter(String).slice(0, 30);
    else if (t === 'scheme') {
      const o = v[k] || {};
      next[k] = {};
      ['quizzes', 'assignments', 'minor', 'major'].forEach(p => { const n = Number(o[p]); next[k][p] = isFinite(n) && n >= 0 ? n : 0; });
    }
    else if (t === 'people') {
      next[k] = (Array.isArray(v[k]) ? v[k] : []).map(x => ({ name: clean_(x && x.name, 100), email: clean_(x && x.email, 120).toLowerCase() }))
        .filter(x => x.name || x.email).slice(0, 10);
      next[k].forEach(x => { if (x.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x.email)) throw apiErr_(400, x.email + ' is not an email address.'); });
    }
  });
  if (next.code !== undefined && !next.code) throw apiErr_(400, 'The course code cannot be empty.');
  if (next.threshold !== undefined && (next.threshold <= 0 || next.threshold > 100)) throw apiErr_(400, 'The attendance threshold is a percentage between 1 and 100.');
  if (next.rollPattern) { try { new RegExp(next.rollPattern); } catch (err) { throw apiErr_(400, 'The roll-number pattern is not a valid regular expression.'); } }
  if (next.idPrefix !== undefined && !/^[A-Z][A-Z0-9]{0,7}$/.test(next.idPrefix)) throw apiErr_(400, 'The doubt ID prefix is 1-8 capital letters or digits, starting with a letter.');
  if (next.batches !== undefined && !next.batches.length) throw apiErr_(400, 'Add at least one batch.');
  if (next.modules !== undefined && !next.modules.length) throw apiErr_(400, 'Add at least one module.');
  ['attendanceSheet', 'gradeSheet'].forEach(k => {
    if (!next[k]) return;
    try { SpreadsheetApp.openById(sheetId_(next[k])); } catch (err) {
      throw apiErr_(400, 'Cannot open the ' + (k === 'gradeSheet' ? 'grade sheet' : 'class register') + ' link. Share it with the account that deployed the script, then try again.');
    }
  });
  let saved = {};
  try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('COURSE_INFO') || '{}') || {}; } catch (err) { /* none */ }
  const merged = Object.assign(saved, next);
  PropertiesService.getScriptProperties().setProperty('COURSE_INFO', JSON.stringify(merged));
  courseCache_ = null;
  CacheService.getScriptCache().removeAll(['admin_att', 'grades']);
  if (next.attendanceSheet !== undefined || next.gradeSheet !== undefined) { try { installTriggers(); } catch (err) { console.error('triggers: ' + err.message); } }
  audit_(actor, 'Course details saved', Object.keys(next).join(', '));
  return apiCourse_(actor);
}

// ───────────────────────────── ROLL LIST ─────────────────────────────
/*
 * The Students tab is the roll list: Roll | Name | Batch | Email. Only students on it can sign in
 * to the student portal. Admin › Students replaces it from a CSV or Excel upload; it can also be
 * edited by hand in the sheet. Email is optional: left blank, it is roll@domain.
 */
const STUDENTS_TAB_ = 'Students';
const STUDENTS_HEAD_ = ['Roll', 'Name', 'Batch', 'Email'];
let rosterCache_ = null;

function studentsTab_() {
  const ss = ss_();
  let sh = ss.getSheetByName(STUDENTS_TAB_);
  if (!sh) {
    sh = ss.insertSheet(STUDENTS_TAB_);
    sh.getRange(1, 1, 1, STUDENTS_HEAD_.length).setValues([STUDENTS_HEAD_]).setFontWeight('bold').setBackground('#e8eaed');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@');
  }
  return sh;
}

/** { list: [{roll, name, batch, email}], byRoll, byEmail }, cached for ten minutes. */
function roster_() {
  if (rosterCache_) return rosterCache_;
  const cache = CacheService.getScriptCache();
  let list = null;
  const hit = cache.get('roster');
  if (hit) { try { list = JSON.parse(hit); } catch (err) { list = null; } }
  if (!list) {
    const sh = studentsTab_();
    const last = sh.getLastRow();
    const grid = last >= 2 ? sh.getRange(2, 1, last - 1, 4).getDisplayValues() : [];
    list = grid.map(r => ({ roll: String(r[0]).trim().toUpperCase(), name: String(r[1]).trim(), batch: String(r[2]).trim(), email: String(r[3]).trim().toLowerCase() }))
      .filter(s => s.roll);
    try { cache.put('roster', JSON.stringify(list), 600); } catch (err) { /* too big to cache: read each time */ }
  }
  const byRoll = {}, byEmail = {};
  list.forEach(s => {
    byRoll[s.roll] = s;
    const e = s.email || (course_().emailFromRoll && course_().domain ? s.roll.toLowerCase() + '@' + course_().domain : '');
    if (e) byEmail[e] = s;
  });
  rosterCache_ = { list: list, byRoll: byRoll, byEmail: byEmail };
  return rosterCache_;
}

/** Roll number of an enrolled student's address, or ''. */
function rollOf_(email) {
  const s = roster_().byEmail[String(email || '').trim().toLowerCase()];
  return s ? s.roll : '';
}

/** Roll number for a signed-in address: the roll list's, else the part before @ (staff testing, view-as). */
function actorRoll_(actor) {
  return rollOf_(actor) || String(actor).split('@')[0].toUpperCase();
}

/** A student's address: the roll list's, else roll@domain. */
function emailOf_(roll) {
  const r = String(roll || '').trim().toUpperCase();
  const s = roster_().byRoll[r];
  if (s && s.email) return s.email;
  return r.toLowerCase() + '@' + (course_().domain || 'example.edu');
}

function apiStudents_(actor) {
  requireViewer_(actor);
  return { items: roster_().list, pattern: course_().rollPattern, domain: course_().domain };
}

/** Replaces the roll list (p.rows: [{roll, name, batch, email}]). p.dryRun only checks. */
function apiSaveStudents_(actor, p) {
  requireAdmin_(actor);
  const re = rollRe_();
  const rows = Array.isArray(p.rows) ? p.rows : [];
  if (!rows.length) throw apiErr_(400, 'The file has no students.');
  if (rows.length > 5000) throw apiErr_(400, 'At most 5000 students.');
  const seen = {}, bad = [], dup = [], out = [];
  rows.forEach((r, i) => {
    const roll = clean_(r && r.roll, 30).toUpperCase().replace(/\s+/g, '');
    if (!roll) return;
    if (!re.test(roll)) { bad.push(roll); return; }
    if (seen[roll]) { dup.push(roll); return; }
    seen[roll] = true;
    const email = clean_(r.email, 120).toLowerCase();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { bad.push(roll + ' (' + email + ')'); return; }
    out.push([roll, clean_(r.name, 120), clean_(r.batch, 60), email]);
  });
  if (bad.length) throw apiErr_(400, bad.length + ' roll number' + (bad.length === 1 ? ' does' : 's do') + ' not match the pattern in Settings › Course: ' + bad.slice(0, 8).join(', ') + (bad.length > 8 ? ', ...' : ''));
  if (!out.length) throw apiErr_(400, 'No roll numbers found.');
  const before = roster_().list.map(s => s.roll);
  const now = out.map(r => r[0]);
  const added = now.filter(r => before.indexOf(r) < 0), removed = before.filter(r => now.indexOf(r) < 0);
  const summary = { count: out.length, added: added.length, removed: removed.length, duplicates: dup, removedRolls: removed.slice(0, 50) };
  if (p.dryRun) return summary;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = studentsTab_();
    const last = sh.getLastRow();
    if (last >= 2) sh.getRange(2, 1, last - 1, STUDENTS_HEAD_.length).clearContent();
    sh.getRange(2, 1, out.length, STUDENTS_HEAD_.length).setNumberFormat('@').setValues(out);
  } finally {
    lock.releaseLock();
  }
  CacheService.getScriptCache().remove('roster');
  rosterCache_ = null;
  audit_(actor, 'Roll list replaced', out.length + ' students (' + added.length + ' added, ' + removed.length + ' removed)');
  return summary;
}

// ───────────────────────────── FIRST ADMIN ─────────────────────────────
/** Owners: admins who cannot be removed from the Admin page. Set by setup(). */
function owners_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('OWNERS') || '[]') || []; } catch (err) { return []; }
}

function addOwner_(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return;
  const list = owners_();
  if (list.indexOf(e) < 0) list.push(e);
  PropertiesService.getScriptProperties().setProperty('OWNERS', JSON.stringify(list));
}
