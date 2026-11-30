/**
 * Course Portal: the doubt queue in the Google Sheet.
 *
 * Every doubt asked on the website becomes a row in the "Queue" tab with an ID (DD-0001...) and
 * status "Open". TAs claim and answer from the TA page (or in the sheet: write in "Answer" and tick
 * "Send reply"); the student is emailed. "Escalated" emails the faculty listed in the Staff tab.
 *
 * Setup: open this script from the Google Sheet (Extensions › Apps Script) and run setup().
 * The README walks through every step.
 */

// ───────────────────────────── CONFIG ─────────────────────────────
// Course-specific values come from Course.gs (and Admin › Settings › Course); these are getters so
// they always read the saved course details.
const CONFIG = {
  get COURSE() { return course_().code; },
  get TIMEZONE() { return course_().timezone; },
  CATEGORIES: ['Lecture concept', 'Practice problem', 'Assignment', 'Quiz or exam', 'Other'],
  // The lecture module is asked only for this category.
  LECTURE_CATEGORY: 'Lecture concept',
  get MODULES() { return course_().modules; },
  get MEDIUMS() { return course_().batches; },
  STATUSES: ['Open', 'Claimed', 'Answered', 'Escalated', 'Closed'],
  get ROLL_PATTERN() { return course_().rollPattern; },
  NOTIFY_STAFF_ON_SUBMIT: false, // true = email every TA on every new doubt
  STALE_HOURS: 48,               // a doubt claimed this long with no answer goes back to Open (releaseStaleClaims)
  get ATTENDANCE_THRESHOLD() { return course_().threshold; },
  // Default last moment for new doubts (ISO date-time). The Admin page sets it; '' = never closes.
  SUBMISSIONS_CLOSE: '',
  // Ways a TA can mark a doubt resolved without emailing the student.
  RESOLVED_VIA: ['Solved on Google Classroom', 'Solved in class', 'Solved in person'],
};

const COLS = ['ID', 'Submitted', 'Status', 'Claimed by', 'Claimed at', 'Category', 'Reference',
  'Doubt', 'Photos', 'Student name', 'Roll no', 'Medium', 'Student email', 'Answer',
  'Send reply', 'Replied at', 'Internal notes'];
const C = Object.fromEntries(COLS.map((h, i) => [h, i + 1]));
// Columns added after the original layout, kept at the end so existing sheets need no reshuffle.
const EXTRA_COLS = ['Answer files', 'Module', 'Resolved via', 'Duplicate of'];
EXTRA_COLS.forEach((h, i) => { C[h] = COLS.length + 1 + i; });
const NCOLS = COLS.length + EXTRA_COLS.length;

/** Writes the headers of EXTRA_COLS into the Queue if they are missing. */
function ensureExtraHeaders_(sh) {
  EXTRA_COLS.forEach(h => {
    const cell = sh.getRange(1, C[h]);
    if (!cell.getValue()) cell.setValue(h).setFontWeight('bold').setBackground('#1a73e8').setFontColor('#ffffff');
  });
}

const QUEUE = 'Queue', STAFF = 'Staff', DASH = 'Dashboard';

// ───────────────────────────── SETUP ─────────────────────────────
/**
 * Run once from the editor of the script bound to your Google Sheet. Creates the Queue, Staff,
 * Dashboard and Students tabs (any that already exist are left alone), makes the first admin
 * and installs the triggers. Safe to run again, e.g. after changing SETUP.FIRST_ADMIN.
 */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Open this script from the Google Sheet (Extensions › Apps Script) and run setup() again.');
  const props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', ss.getId());
  ss.setSpreadsheetTimeZone(course_().timezone);

  if (!ss.getSheetByName(QUEUE)) buildQueueSheet_(ss);
  else ensureExtraHeaders_(ss.getSheetByName(QUEUE));
  if (!ss.getSheetByName(STAFF)) buildStaffSheet_(ss);
  if (!ss.getSheetByName(DASH)) buildDashboard_(ss);
  studentsTab_();
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);

  const first = String(SETUP.FIRST_ADMIN || Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  if (!first) throw new Error('Could not tell who you are. Put your email in SETUP.FIRST_ADMIN (Course.gs) and run setup() again.');
  addOwner_(first);
  if (!props.getProperty('COUNTER')) props.setProperty('COUNTER', '0');
  installTriggers();

  Logger.log('Sheet ready: ' + ss.getUrl());
  Logger.log('Course admin: ' + owners_().join(', '));
  Logger.log(props.getProperty('API_SECRET') ? 'API secret: already set.' : 'Next: run generateApiSecret() (in WebApi.gs) once.');
}

/** (Re)creates the triggers: sheet edit and hourly stale-claim release. Safe to run again. */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onQueueEdit').forSpreadsheet(ss_().getId()).onEdit().create();
  ScriptApp.newTrigger('releaseStaleClaims').timeBased().everyHours(1).create();
  installLinkedTriggers_();
}

/**
 * Settings the Admin page can change, stored as JSON in the SETTINGS script property.
 * Anything not saved there falls back to CONFIG.
 */
function settings_() {
  let saved = {};
  try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('SETTINGS') || '{}') || {}; } catch (err) { /* use defaults */ }
  const list = (v, fallback) => (Array.isArray(v) && v.length ? v : fallback);
  return {
    submissionsClose: typeof saved.submissionsClose === 'string' ? saved.submissionsClose : CONFIG.SUBMISSIONS_CLOSE,
    modules: list(saved.modules, CONFIG.MODULES),
    resolvedVia: list(saved.resolvedVia, CONFIG.RESOLVED_VIA),
    course: publicCourse_(),
  };
}

/**
 * Hourly trigger. A doubt claimed for more than STALE_HOURS with no answer sent goes back
 * to Open so another TA can take it. A saved draft answer is kept.
 */
function releaseStaleClaims() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = ss_().getSheetByName(QUEUE);
    const last = sh.getLastRow();
    if (last < 2) return;
    const now = Date.now();
    const stamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'dd-MMM HH:mm');
    let released = 0;
    sh.getRange(2, 1, last - 1, NCOLS).getValues().forEach((row, i) => {
      const at = row[C['Claimed at'] - 1];
      if (row[C['Status'] - 1] !== 'Claimed' || !(at instanceof Date)) return;
      if ((now - at.getTime()) / 36e5 <= CONFIG.STALE_HOURS) return;
      const r = i + 2;
      const notes = String(row[C['Internal notes'] - 1] || '');
      sh.getRange(r, C['Internal notes']).setValue((notes ? notes + '\n' : '') +
        'Auto-released ' + stamp + ' after ' + CONFIG.STALE_HOURS + ' h (was ' + row[C['Claimed by'] - 1] + ')');
      sh.getRange(r, C['Claimed by']).clearContent();
      sh.getRange(r, C['Claimed at']).clearContent();
      sh.getRange(r, C['Status']).setValue('Open');
      released++;
    });
    Logger.log(released + ' stale claims released.');
  } finally {
    lock.releaseLock();
  }
}

/** Run after filling the Staff sheet: gives every TA/faculty edit access to the sheet and view access to photos. */
function shareWithStaff() {
  const emails = staff_().map(s => s.email).filter(Boolean);
  if (!emails.length) throw new Error('Staff sheet is empty.');
  ss_().addEditors(emails);
  Logger.log('Shared with ' + emails.length + ' staff.');
}

function buildStaffSheet_(ss) {
  const sh = ss.insertSheet(STAFF);
  sh.getRange(1, 1, 1, 3).setValues([['Name', 'Email', 'Role']]).setFontWeight('bold').setBackground('#e8eaed');
  const me = Session.getEffectiveUser().getEmail();
  if (me) sh.getRange(2, 1, 1, 3).setValues([['Course coordinator', me, 'Faculty']]);
  sh.getRange('C2:C200').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['TA', 'Faculty'], true).build());
  sh.setFrozenRows(1);
  sh.setColumnWidth(1, 180); sh.setColumnWidth(2, 260);
}

function buildQueueSheet_(ss) {
  const sh = ss.insertSheet(QUEUE);
  sh.getRange(1, 1, 1, COLS.length).setValues([COLS])
    .setFontWeight('bold').setBackground('#1a73e8').setFontColor('#ffffff');
  sh.setFrozenRows(1);
  sh.setFrozenColumns(1);
  const widths = { 'ID': 80, 'Submitted': 130, 'Status': 100, 'Claimed by': 130, 'Claimed at': 130,
    'Category': 150, 'Reference': 150, 'Doubt': 360, 'Photos': 200, 'Student name': 150,
    'Roll no': 100, 'Medium': 110, 'Student email': 200, 'Answer': 360, 'Send reply': 85,
    'Replied at': 130, 'Internal notes': 200 };
  Object.entries(widths).forEach(([h, w]) => sh.setColumnWidth(C[h], w));
  sh.getRange(2, C['Doubt'], 2000, 1).setWrap(true);
  sh.getRange(2, C['Answer'], 2000, 1).setWrap(true);
  sh.getRange(2, 1, 2000, COLS.length).setVerticalAlignment('top');

  const colors = { Open: '#fce8e6', Claimed: '#fef7e0', Answered: '#e6f4ea', Escalated: '#f3e8fd', Closed: '#f1f3f4' };
  const rng = sh.getRange(2, 1, 2000, COLS.length);
  sh.setConditionalFormatRules(Object.entries(colors).map(([s, bg]) =>
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$C2="' + s + '"')
      .setBackground(bg).setRanges([rng]).build()));
  sh.getRange(1, 1, 1, COLS.length).createFilter();
}

function buildDashboard_(ss) {
  const sh = ss.insertSheet(DASH);
  const rows = [[CONFIG.COURSE + ' doubt queue: summary', ''], ['', ''], ['Total doubts', '=COUNTA(Queue!A2:A)']];
  CONFIG.STATUSES.forEach(s => rows.push([s, '=COUNTIF(Queue!C2:C,"' + s + '")']));
  rows.push(['', ''],
    ['Median reply time (hours)', '=IFERROR(ROUND(MEDIAN(FILTER((Queue!P2:P-Queue!B2:B)*24,Queue!P2:P<>"")),1),"—")']);
  CONFIG.MEDIUMS.forEach(m => rows.push([m, '=COUNTIF(Queue!L2:L,"' + String(m).replace(/"/g, '') + '")']));
  sh.getRange(1, 1, rows.length, 2).setValues(rows);
  sh.getRange('A1').setFontWeight('bold').setFontSize(14);
  sh.getRange('A3:A' + rows.length).setFontWeight('bold');

  sh.getRange('D1').setValue('Resolved per staff').setFontWeight('bold');
  sh.getRange('D2').setFormula('=IFERROR(QUERY(Queue!A1:Q,"select D, count(A) where D is not null and ' +
    '(C=\'Answered\' or C=\'Closed\') group by D order by count(A) desc label D \'Staff\', count(A) \'Resolved\'",1),"—")');
  sh.getRange('G1').setValue('Doubts by type').setFontWeight('bold');
  sh.getRange('G2').setFormula('=IFERROR(QUERY(Queue!A1:Q,"select F, count(A) where F is not null ' +
    'group by F order by count(A) desc label F \'Type\', count(A) \'Count\'",1),"—")');
  sh.setColumnWidth(1, 210); sh.setColumnWidth(4, 160); sh.setColumnWidth(7, 230);
}

// ───────────────────────────── TRIGGERS ─────────────────────────────
function onQueueEdit(e) {
  const rng = e.range;
  const sh = rng.getSheet();
  // The register or grade tabs may live in this same sheet: an edit there must reach the portal at once too.
  if (sh.getName() !== QUEUE && ((!course_().attendanceSheet && rng.getRow() > 3) || (!course_().gradeSheet && sh.getName() === course_().gradeTab))) onLinkedEdit(e);
  if (sh.getName() !== QUEUE || rng.getRow() < 2 || rng.getNumRows() > 1 || rng.getNumColumns() > 1) return;
  const r = rng.getRow(), col = rng.getColumn();
  const cell = h => sh.getRange(r, C[h]);
  const editor = (e.user && e.user.getEmail()) || '';
  const now = new Date();

  if (col === C['Status']) {
    const s = rng.getValue();
    if (s === 'Claimed') {
      if (!cell('Claimed by').getValue() && editor) cell('Claimed by').setValue(nameFor_(editor));
      if (!cell('Claimed at').getValue()) cell('Claimed at').setValue(now);
    } else if (s === 'Open') {
      cell('Claimed by').clearContent(); cell('Claimed at').clearContent();
    } else if (s === 'Escalated') {
      escalate_(sh, r, editor);
    }
  }

  if (col === C['Claimed by'] && rng.getValue()) {
    if (cell('Status').getValue() === 'Open') cell('Status').setValue('Claimed');
    if (!cell('Claimed at').getValue()) cell('Claimed at').setValue(now);
  }

  if (col === C['Send reply'] && rng.getValue() === true) {
    rng.setValue(false);
    const answer = String(cell('Answer').getValue()).trim();
    const to = cell('Student email').getValue();
    if (!answer || !to) {
      rng.setNote('Not sent: ' + (!answer ? 'write the answer first.' : 'no student email.'));
      return;
    }
    rng.clearNote();
    const by = cell('Claimed by').getValue() || nameFor_(editor) || CONFIG.COURSE + ' TA';
    const byEmail = emailFor_(by) || editor;
    const resend = !!cell('Replied at').getValue();
    const id = cell('ID').getValue();
    const mail = {
      to,
      subject: `[${CONFIG.COURSE}] ${resend ? 'Updated answer' : 'Answer'} to your doubt ${id}`,
      body: `Hi ${cell('Student name').getValue()},\n\nYour doubt (${id}):\n${cell('Doubt').getValue() || '(photo)'}\n\n` +
        `Answer:\n${answer}\n\n— ${by}, ${CONFIG.COURSE} teaching team\n` +
        `If this did not resolve it, reply to this email or submit a new doubt mentioning ${id}.`,
    };
    if (byEmail) mail.replyTo = byEmail;
    MailApp.sendEmail(mail);
    cell('Replied at').setValue(now);
    if (!cell('Claimed by').getValue()) cell('Claimed by').setValue(by);
    cell('Status').setValue('Answered');
  }
}

/** Not scheduled. Run by hand from the editor if you want a summary mailed to all staff. */
function sendDigest() {
  const sh = ss_().getSheetByName(QUEUE);
  const last = sh.getLastRow();
  if (last < 2) return;
  const data = sh.getRange(2, 1, last - 1, COLS.length).getValues();
  const now = Date.now();
  const v = (row, h) => row[C[h] - 1];
  const open = data.filter(x => v(x, 'Status') === 'Open');
  const esc = data.filter(x => v(x, 'Status') === 'Escalated');
  const stale = data.filter(x => ['Open', 'Claimed'].includes(v(x, 'Status')) &&
    (now - new Date(v(x, 'Submitted')).getTime()) / 36e5 > CONFIG.STALE_HOURS);
  if (!open.length && !esc.length && !stale.length) return;

  const line = x => `  ${v(x, 'ID')}  [${v(x, 'Status')}${v(x, 'Claimed by') ? ' – ' + v(x, 'Claimed by') : ''}]  ` +
    `${String(v(x, 'Doubt') || '(photo)').slice(0, 80)}`;
  const body = `Open: ${open.length}   Escalated: ${esc.length}   Waiting > ${CONFIG.STALE_HOURS} h: ${stale.length}\n\n` +
    (stale.length ? `Waiting too long:\n${stale.map(line).join('\n')}\n\n` : '') +
    (esc.length ? `Escalated to faculty:\n${esc.map(line).join('\n')}\n\n` : '') +
    `Queue: ${ss_().getUrl()}`;
  const to = staff_().map(s => s.email).join(',');
  if (to) MailApp.sendEmail(to, `[${CONFIG.COURSE}] Doubt digest — ${open.length} open`, body);
}

// ───────────────────────────── HELPERS ─────────────────────────────
function ss_() {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function nextId_() {
  const p = PropertiesService.getScriptProperties();
  const n = Number(p.getProperty('COUNTER') || 0) + 1;
  p.setProperty('COUNTER', String(n));
  return course_().idPrefix + '-' + String(n).padStart(4, '0');
}

function staff_() {
  const sh = ss_().getSheetByName(STAFF);
  if (!sh) return [];
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 3).getValues()
    .filter(r => r[1])
    .map(r => ({ name: String(r[0]).trim(), email: String(r[1]).trim().toLowerCase(), role: r[2] }));
}

function nameFor_(email) {
  const s = staff_().find(x => x.email === String(email).toLowerCase());
  return s ? s.name : email;
}

function emailFor_(name) {
  const s = staff_().find(x => x.name === name);
  return s ? s.email : '';
}

function applyRowValidation_(sh, r) {
  sh.getRange(r, C['Status']).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(CONFIG.STATUSES, true).build());
  sh.getRange(r, C['Claimed by']).setDataValidation(
    SpreadsheetApp.newDataValidation()
      .requireValueInRange(ss_().getSheetByName(STAFF).getRange('A2:A200'), true)
      .setAllowInvalid(true).build());
  sh.getRange(r, C['Send reply']).insertCheckboxes();
  sh.getRange(r, C['Submitted']).setNumberFormat('dd-mmm hh:mm');
  sh.getRange(r, C['Claimed at']).setNumberFormat('dd-mmm hh:mm');
  sh.getRange(r, C['Replied at']).setNumberFormat('dd-mmm hh:mm');
}

function escalate_(sh, r, editor) {
  const faculty = staff_().filter(s => s.role === 'Faculty').map(s => s.email);
  if (!faculty.length) {
    sh.getRange(r, C['Status']).setNote('No Faculty rows in Staff sheet — nobody was emailed.');
    return;
  }
  const g = h => sh.getRange(r, C[h]).getValue();
  MailApp.sendEmail({
    to: faculty.join(','),
    subject: `[${CONFIG.COURSE}] Escalated doubt ${g('ID')} — ${g('Category')}`,
    body: `Escalated by ${nameFor_(editor) || 'a TA'}.\n\nReference: ${g('Reference')}\n\nDoubt:\n${g('Doubt') || '(photo)'}\n` +
      `${g('Photos') ? '\nPhotos:\n' + g('Photos') + '\n' : ''}\nTA notes: ${g('Internal notes') || '—'}\n\n` +
      `To reply: open the queue, write in "Answer" on row ${r} and tick "Send reply".\n${ss_().getUrl()}`,
  });
}
