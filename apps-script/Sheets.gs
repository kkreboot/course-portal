/**
 * Course Portal: the sheets side.
 *
 *   - the "Course Portal" menu in the course sheet's toolbar
 *   - creating a class register and a grade sheet in the format the portal reads
 *   - checking a sheet link (and mapping headings when a sheet uses its own names)
 *   - adding students from the roll list to the register and grade sheet
 *   - importing the roll list (and assignment grades) from Google Classroom
 *   - a token for the seating dashboard to publish seating
 *   - snapshots pushed to the Worker, so student pages load without waiting on this script
 *   - the edit trigger that makes a change in a linked sheet show on the portal at once
 */

const SCRIPT_VERSION_ = 41; // compared with version.json on GitHub by Admin › Health

// ───────────────────────────── HANDLERS (looked up by doPost) ─────────────────────────────
// A function rather than a top-level object, so the order of the files in the editor never matters.
function extraHandlers_() {
  return {
    course: apiCourse_, saveCourse: apiSaveCourse_, students: apiStudents_, saveStudents: apiSaveStudents_,
    inspectSheet: apiInspectSheet_, createRegister: apiCreateRegister_, createGradeSheet: apiCreateGradeSheet_,
    syncRoster: apiSyncRoster_, classroomCourses: apiClassroomCourses_, classroomRoster: apiClassroomRoster_,
    classroomWork: apiClassroomWork_, classroomGrades: apiClassroomGrades_, publishToken: apiPublishToken_,
    publishByToken: apiPublishByToken_, snapshotNow: apiSnapshotNow_, lastEdit: apiLastEdit_,
  };
}

// ───────────────────────────── DATA VERSION ─────────────────────────────
/*
 * DATA_VER changes whenever what a student sees may have changed (a sheet edit, a release, a mark
 * query, ...). Cached copies and snapshots carry the version they were made from, so a stale copy is
 * never served.
 */
function dataVer_() { return PropertiesService.getScriptProperties().getProperty('DATA_VER') || '0'; }
function touchData_() {
  PropertiesService.getScriptProperties().setProperty('DATA_VER', String(Date.now()) + Math.floor(Math.random() * 1000));
  CacheService.getScriptCache().removeAll(['admin_att', 'roster']);
}
function bumpMarks_() {
  PropertiesService.getScriptProperties().setProperty('MARKS_VER', Date.now() + '-' + Math.floor(Math.random() * 1e9));
  touchData_();
}
/** A heading matcher: the saved heading (exact, ignoring case and spaces, or a /regex/), else the default. */
function headingRe_(saved, fallback) {
  const s = String(saved || '').trim();
  if (!s) return fallback;
  const m = s.match(/^\/(.+)\/$/);
  if (m) { try { return new RegExp(m[1], 'i'); } catch (err) { return fallback; } }
  return new RegExp('^' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*') + '$', 'i');
}

// ───────────────────────────── EDITS IN LINKED SHEETS ─────────────────────────────
/** Installable trigger on the register and the grade sheet: the portal shows the change on the next page load. */
function onLinkedEdit(e) {
  const id = e && e.source ? e.source.getId() : '';
  const grades = id && id === (sheetId_(course_().gradeSheet) || ss_().getId()) && (!e.range || e.range.getSheet().getName() === course_().gradeTab || sheetId_(course_().gradeSheet));
  if (grades) bumpMarks_(); else touchData_();
  const who = (e && e.user && e.user.getEmail && e.user.getEmail()) || '';
  PropertiesService.getScriptProperties().setProperty('LAST_EDIT', JSON.stringify({
    sheet: grades ? 'grade sheet' : 'class register', tab: e && e.range ? e.range.getSheet().getName() : '',
    cell: e && e.range ? e.range.getA1Notation() : '', by: who, at: new Date().toISOString(),
  }));
}

function apiLastEdit_(actor) {
  requireViewer_(actor);
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('LAST_EDIT') || 'null'); } catch (err) { return null; }
}

/** Triggers for the linked sheets and the snapshot timer; called by installTriggers(). */
function installLinkedTriggers_() {
  const own = ss_().getId();
  const ids = [sheetId_(course_().attendanceSheet), sheetId_(course_().gradeSheet)].filter((x, i, a) => x && x !== own && a.indexOf(x) === i);
  ids.forEach(id => {
    try { ScriptApp.newTrigger('onLinkedEdit').forSpreadsheet(id).onEdit().create(); } catch (err) { console.error('edit trigger for ' + id + ': ' + err.message); }
  });
  ScriptApp.newTrigger('pushSnapshot').timeBased().everyMinutes(15).create();
}

// ───────────────────────────── THE SHEET MENU ─────────────────────────────
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('Course Portal')
      .addItem('Set up this sheet', 'menuSetup')
      .addItem('Generate API secret…', 'menuSecret')
      .addSeparator()
      .addItem('Check class register', 'menuCheckRegister')
      .addItem('Check grade sheet', 'menuCheckGrades')
      .addItem('Add missing students to register and grade sheet', 'menuSyncRoster')
      .addSeparator()
      .addItem('Refresh the portal now', 'menuRefresh')
      .addItem('Open the admin page', 'menuOpenAdmin')
      .addItem('About', 'menuAbout')
      .addToUi();
  } catch (err) { /* not opened from a sheet */ }
}

/** An alert in the sheet when there is one, else the log. */
function say_(title, text) {
  try { SpreadsheetApp.getUi().alert(title, text, SpreadsheetApp.getUi().ButtonSet.OK); } catch (err) { Logger.log(title + ': ' + text); }
}
function me_() { return String(Session.getEffectiveUser().getEmail() || owners_()[0] || '').toLowerCase(); }

function menuSetup() { setup(); say_('Course Portal', 'The sheet is ready. Course admin: ' + owners_().join(', ') + '.\n\nNext: Course Portal › Generate API secret, then Deploy › New deployment › Web app (README, step 3).'); }

function menuSecret() {
  const props = PropertiesService.getScriptProperties();
  let ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (err) { /* editor */ }
  if (props.getProperty('API_SECRET') && ui) {
    const r = ui.alert('Make a new API secret?', 'One already exists. A new one disconnects the portal until you store it in Cloudflare (npm run setup). Continue?', ui.ButtonSet.YES_NO);
    if (r !== ui.Button.YES) return;
  }
  const secret = generateApiSecret();
  if (ui) ui.alert('API secret', 'Copy this into `npm run setup` when it asks for the API secret. Keep it private.\n\n' + secret, ui.ButtonSet.OK);
}

function menuCheckRegister() { say_('Class register', checkAttendanceRegister()); }
function menuCheckGrades() { say_('Grade sheet', checkGradeSheet()); }
function menuSyncRoster() {
  const a = apiSyncRoster_(me_(), { target: 'register' }), b = apiSyncRoster_(me_(), { target: 'grades' });
  touchData_();
  say_('Roll list', 'Class register: ' + a.added + ' added' + (a.note ? ' (' + a.note + ')' : '') + '.\nGrade sheet: ' + b.added + ' added' + (b.note ? ' (' + b.note + ')' : '') + '.');
}
function menuRefresh() {
  touchData_();
  const r = pushSnapshot(true);
  say_('Course Portal', 'Cached copies cleared: students see the sheets as they are now.' + (r ? '\n' + r : ''));
}
function menuOpenAdmin() {
  const url = portalUrl_();
  if (!url) return say_('Course Portal', 'Set the portal address on Admin › Course details first.');
  const html = HtmlService.createHtmlOutput('<p style="font:14px sans-serif"><a href="' + url + 'admin" target="_blank">Open ' + url + 'admin</a></p>').setWidth(360).setHeight(80);
  SpreadsheetApp.getUi().showModalDialog(html, 'Admin page');
}
function menuAbout() {
  say_('Course Portal', 'Script version ' + SCRIPT_VERSION_ + '\nCourse ' + course_().code + ' · ' + roster_().list.length + ' students on the roll list\nhttps://github.com/kkreboot/course-portal');
}

// ───────────────────────────── CHECK A SHEET LINK ─────────────────────────────
/**
 * What the portal finds in a register or grade sheet, before the link is saved. p: { kind, link,
 * registerRoll, registerClass, gradeRoll } (the headings to try instead of the saved ones).
 */
function apiInspectSheet_(actor, p) {
  requireAdmin_(actor);
  const kind = p.kind === 'grades' ? 'grades' : 'register';
  const id = sheetId_(p.link);
  let book;
  try { book = id ? SpreadsheetApp.openById(id) : ss_(); } catch (err) {
    throw apiErr_(400, 'Cannot open that sheet. Share it (Viewer) with ' + me_() + ', then try again.');
  }
  const saved = courseCache_;
  courseCache_ = Object.assign({}, course_(), {
    registerRoll: p.registerRoll !== undefined ? clean_(p.registerRoll, 80) : course_().registerRoll,
    registerClass: p.registerClass !== undefined ? clean_(p.registerClass, 80) : course_().registerClass,
    gradeRoll: p.gradeRoll !== undefined ? clean_(p.gradeRoll, 80) : course_().gradeRoll,
  });
  try {
    const roll = roster_().byRoll;
    const out = { kind: kind, title: book.getName ? book.getName() : '', tabs: [], preview: [] };
    book.getSheets().forEach(sh => {
      const grid = sh.getDataRange().getDisplayValues();
      if (kind === 'register') {
        const reg = parseRegister_(grid);
        if (!reg) return;
        const rolls = grid.slice(reg.header + 1).map(r => String(r[reg.rollCol]).trim().toUpperCase()).filter(Boolean);
        const held = reg.sessions.filter(x => x.held);
        out.tabs.push({ name: sh.getName(), students: rolls.length, classes: reg.sessions.length, held: held.length,
          last: held.length ? held[held.length - 1].label + (held[held.length - 1].date ? ' (' + held[held.length - 1].date + ')' : '') : '',
          combined: reg.batchCol >= 0, notOnRoll: rolls.filter(r => !roll[r]).length });
      } else {
        const g = parseGrades_(grid);
        if (!g || (book.getId() === ss_().getId() && sh.getName() !== course_().gradeTab)) return;
        out.tabs.push({ name: sh.getName(), students: g.rows.length, notOnRoll: g.rows.filter(r => !roll[String(r[g.rollCol]).trim().toUpperCase()]).length,
          columns: g.cols.map(c => ({ label: c.label, max: c.max, total: c.total })) });
      }
    });
    if (!out.tabs.length) {
      // Nothing recognised: show the top rows of the first tabs (headings only) so the admin can name the columns.
      book.getSheets().slice(0, 3).forEach(sh => {
        const grid = sh.getDataRange().getDisplayValues().slice(0, 6).map(r => r.slice(0, 14));
        const head = grid.reduce((best, r) => (r.filter(String).length > best.filter(String).length ? r : best), []);
        out.preview.push({ name: sh.getName(), headings: head.filter(String) });
      });
    }
    if (kind === 'register' && out.tabs.length) {
      const seen = {};
      book.getSheets().forEach(sh => { const grid = sh.getDataRange().getDisplayValues(); const reg = parseRegister_(grid); if (reg) grid.slice(reg.header + 1).forEach(r => { seen[String(r[reg.rollCol]).trim().toUpperCase()] = true; }); });
      out.missing = roster_().list.filter(s => !seen[s.roll]).length;
    }
    return out;
  } finally {
    courseCache_ = saved;
  }
}

// ───────────────────────────── CREATE THE SHEETS ─────────────────────────────
function colA1_(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

/** Class dates from a timetable: p.start, p.end (yyyy-mm-dd), p.days (0 = Sunday ... 6), p.holidays (yyyy-mm-dd). */
function classDates_(p) {
  const start = new Date(String(p.start) + 'T12:00:00'), end = new Date(String(p.end) + 'T12:00:00');
  if (isNaN(start) || isNaN(end) || end < start) throw apiErr_(400, 'Give a start and an end date, the end after the start.');
  const days = (Array.isArray(p.days) ? p.days : []).map(Number).filter(d => d >= 0 && d <= 6);
  if (!days.length) throw apiErr_(400, 'Choose the days the class meets.');
  const off = {};
  (Array.isArray(p.holidays) ? p.holidays : []).forEach(h => { off[String(h).trim()] = true; });
  const out = [];
  for (let d = new Date(start); d <= end && out.length < 200; d.setDate(d.getDate() + 1)) {
    const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (days.indexOf(d.getDay()) >= 0 && !off[iso]) out.push(String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0'));
  }
  if (!out.length) throw apiErr_(400, 'No class falls on those days between those dates.');
  return out;
}

/** The roll list grouped by batch, in roll order: [{ tab, students }]. */
function batchGroups_() {
  const list = roster_().list.slice().sort((a, b) => (a.roll < b.roll ? -1 : 1));
  if (!list.length) throw apiErr_(400, 'Upload the roll list first (Admin › Students).');
  const groups = {}, order = [];
  list.forEach(s => {
    const tab = (s.batch || 'Register').replace(/\s+medium$/i, '').slice(0, 60) || 'Register';
    if (!groups[tab]) { groups[tab] = []; order.push(tab); }
    groups[tab].push(s);
  });
  return order.map(t => ({ tab: t, students: groups[t] }));
}

function shareWithAdmins_(file) {
  const a = access_();
  const emails = a.owners.concat(a.admins).filter(e => e && e !== me_());
  if (emails.length) DriveApp.getFileById(file.getId()).addEditors(emails);
  return emails.length;
}

/** A new class register from the roll list and a timetable, linked in Settings › Course. */
function apiCreateRegister_(actor, p) {
  requireAdmin_(actor);
  const dates = classDates_(p);
  const groups = batchGroups_();
  const c = course_();
  const book = SpreadsheetApp.create(clean_(p.title, 120) || (c.code + ' Class register'));
  const first = book.getSheets()[0];
  groups.forEach((g, i) => {
    const sh = i === 0 ? first.setName(g.tab) : book.insertSheet(g.tab);
    const n = dates.length, lastCol = 4 + n, lastRow = 3 + g.students.length;
    const C1 = colA1_(5), CN = colA1_(lastCol);
    sh.getRange(1, 1).setValue(c.code + ' ' + c.title + ' · Class register · ' + g.tab).setFontWeight('bold').setFontSize(13);
    sh.getRange(2, 4, 1, n + 1).setValues([['Date'].concat(dates)]).setNumberFormat('@');
    sh.getRange(3, 1, 1, lastCol).setValues([['SR', 'Roll Number', 'Name', '%'].concat(dates.map((_, k) => 'C' + (k + 1)))])
      .setFontWeight('bold').setBackground('#0e2f5c').setFontColor('#ffffff');
    const rows = g.students.map((s, k) => {
      const r = 4 + k, rg = C1 + r + ':' + CN + r;
      return [k + 1, s.roll, s.name, '=IFERROR(ROUND(COUNTIF(' + rg + ',"Y")/(COUNTIF(' + rg + ',"Y")+COUNTIF(' + rg + ',"N")+COUNTIF(' + rg + ',"L"))*100,1),"")'];
    });
    if (rows.length) sh.getRange(4, 1, rows.length, 4).setValues(rows);
    sh.getRange(4, 2, Math.max(1, rows.length), 1).setNumberFormat('@');
    const marks = sh.getRange(4, 5, Math.max(1, g.students.length), n);
    marks.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Y', 'N', 'L', 'E', 'N/A'], true).setAllowInvalid(true).build())
      .setHorizontalAlignment('center');
    const rule = (text, bg) => SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(text).setBackground(bg).setRanges([marks]).build();
    sh.setConditionalFormatRules([rule('Y', '#e6f4ea'), rule('N', '#fce8e6'), rule('L', '#fef7e0'), rule('E', '#e8f0fe')]);
    sh.setFrozenRows(3);
    sh.setFrozenColumns(4);
    sh.setColumnWidth(2, 110); sh.setColumnWidth(3, 190);
    for (let k = 5; k <= lastCol; k++) sh.setColumnWidth(k, 46);
    sh.getRange(1, 1, lastRow, 4).setVerticalAlignment('middle');
  });
  const shared = p.share ? shareWithAdmins_(book) : 0;
  saveCourseFields_(actor, { attendanceSheet: book.getUrl(), attendanceTab: '', registerRoll: '', registerClass: '' });
  audit_(actor, 'Class register created', groups.map(g => g.tab + ' (' + g.students.length + ')').join(', ') + '; ' + dates.length + ' classes');
  return { url: book.getUrl(), tabs: groups.map(g => ({ name: g.tab, students: g.students.length })), classes: dates.length, shared: shared };
}

/** A new grade sheet from the roll list and the marks scheme, linked in Settings › Course. */
function apiCreateGradeSheet_(actor, p) {
  requireAdmin_(actor);
  const c = course_();
  const nQ = Math.max(0, Math.min(10, Number(p.quizzes) || 0)), nA = Math.max(0, Math.min(10, Number(p.assignments) || 0));
  const qMax = Number(p.quizMax) || 10, aMax = Number(p.assignMax) || 10, miMax = Number(p.minorMax) || 0, maMax = Number(p.majorMax) || 0;
  const list = roster_().list.slice().sort((a, b) => (a.roll < b.roll ? -1 : 1));
  if (!list.length) throw apiErr_(400, 'Upload the roll list first (Admin › Students).');
  const heads = ['S.No.', 'Roll No', 'Name', 'Batch'];
  const parts = [];
  for (let i = 1; i <= nQ; i++) parts.push({ h: 'Quiz ' + i + ' (/' + qMax + ')', kind: 'q', max: qMax });
  for (let i = 1; i <= nA; i++) parts.push({ h: 'Assignment ' + i + ' (/' + aMax + ')', kind: 'a', max: aMax });
  if (miMax) parts.push({ h: 'Minor (/' + miMax + ')', kind: 'mi', max: miMax });
  if (maMax) parts.push({ h: 'Major (/' + maMax + ')', kind: 'ma', max: maMax });
  if (!parts.length) throw apiErr_(400, 'Add at least one assessment.');
  const W = c.scheme || {};
  const outOf = ['quizzes', 'assignments', 'minor', 'major'].reduce((t, k) => t + (Number(W[k]) || 0), 0) || 100;
  const book = SpreadsheetApp.create(clean_(p.title, 120) || (c.code + ' Grade sheet'));
  const sh = book.getSheets()[0].setName(c.gradeTab || 'Grades');
  sh.getRange(1, 1, 1, heads.length + parts.length + 1).setValues([heads.concat(parts.map(x => x.h)).concat(['Total (/' + outOf + ')'])])
    .setFontWeight('bold').setBackground('#0e2f5c').setFontColor('#ffffff');
  const col = (k) => parts.map((x, i) => (x.kind === k ? colA1_(5 + i) : null)).filter(Boolean);
  const rows = list.map((s, k) => {
    const r = 2 + k, cell = (L) => 'N(' + L + r + ')';
    const sumMax = (kind) => parts.filter(x => x.kind === kind).reduce((t, x) => t + x.max, 0);
    const bits = [];
    if (col('q').length && W.quizzes) bits.push('(' + col('q').map(cell).join('+') + ')*' + W.quizzes + '/' + sumMax('q'));
    if (col('a').length && W.assignments) bits.push('(' + col('a').map(cell).join('+') + ')/' + col('a').length + '*' + W.assignments + '/' + aMax);
    if (col('mi').length && W.minor) bits.push(cell(col('mi')[0]) + '*' + W.minor + '/' + miMax);
    if (col('ma').length && W.major) bits.push(cell(col('ma')[0]) + '*' + W.major + '/' + maMax);
    return [k + 1, s.roll, s.name, s.batch].concat(parts.map(() => '')).concat([bits.length ? '=ROUND(' + bits.join('+') + ',2)' : '']);
  });
  sh.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  sh.getRange(2, 2, rows.length, 1).setNumberFormat('@');
  sh.setFrozenRows(1);
  sh.setFrozenColumns(3);
  sh.setColumnWidth(2, 110); sh.setColumnWidth(3, 190);
  const shared = p.share ? shareWithAdmins_(book) : 0;
  saveCourseFields_(actor, { gradeSheet: book.getUrl(), gradeTab: sh.getName(), gradeRoll: '' });
  audit_(actor, 'Grade sheet created', list.length + ' students; ' + parts.map(x => x.h).join(', '));
  return { url: book.getUrl(), students: list.length, columns: parts.map(x => x.h), shared: shared };
}

/** Saves a few course fields without the full form (used after creating a sheet). */
function saveCourseFields_(actor, fields) {
  let saved = {};
  try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('COURSE_INFO') || '{}') || {}; } catch (err) { /* none */ }
  PropertiesService.getScriptProperties().setProperty('COURSE_INFO', JSON.stringify(Object.assign(saved, fields)));
  courseCache_ = null;
  try { installTriggers(); } catch (err) { console.error('triggers: ' + err.message); }
}

// ───────────────────────────── ROLL LIST → REGISTER / GRADE SHEET ─────────────────────────────
/**
 * Appends students who are on the roll list but missing from the register (to their batch's tab) or
 * from the grade sheet. Never changes or removes an existing row. p: { target: register | grades, dryRun }.
 */
function apiSyncRoster_(actor, p) {
  requireAdmin_(actor);
  const list = roster_().list;
  if (p.target === 'grades') {
    const g = gradeSheet_();
    const sh = gradeBook_().getSheetByName(g.tab);
    const have = {};
    g.rows.forEach(r => { have[String(r[g.rollCol]).trim().toUpperCase()] = true; });
    const add = list.filter(s => !have[s.roll]);
    if (!p.dryRun && add.length) {
      const width = sh.getLastColumn();
      const last = sh.getLastRow();
      const rows = add.map(s => { const r = Array(width).fill(''); r[g.rollCol] = s.roll; if (g.nameCol >= 0) r[g.nameCol] = s.name; return r; });
      sh.getRange(last + 1, 1, rows.length, width).setValues(rows);
      audit_(actor, 'Students added to the grade sheet', add.map(s => s.roll).join(', ').slice(0, 400));
    }
    return { added: add.length, rolls: add.map(s => s.roll).slice(0, 50) };
  }
  const book = attendanceBook_();
  const tabs = book.getSheets().map(sh => { const grid = sh.getDataRange().getDisplayValues(); const reg = parseRegister_(grid); return reg ? { sh, grid, reg } : null; }).filter(Boolean);
  const batchTabs = tabs.filter(t => t.reg.batchCol < 0);
  if (!batchTabs.length) return { added: 0, note: 'no register tab found' };
  const have = {};
  tabs.forEach(t => t.grid.slice(t.reg.header + 1).forEach(r => { have[String(r[t.reg.rollCol]).trim().toUpperCase()] = true; }));
  const add = list.filter(s => !have[s.roll]);
  const byTab = {};
  add.forEach(s => {
    const want = (s.batch || '').replace(/\s+medium$/i, '').toLowerCase();
    const t = batchTabs.find(x => x.sh.getName().toLowerCase() === want) || batchTabs.find(x => want && x.sh.getName().toLowerCase().indexOf(want) >= 0) || batchTabs[0];
    (byTab[t.sh.getName()] = byTab[t.sh.getName()] || { t: t, students: [] }).students.push(s);
  });
  if (!p.dryRun) {
    Object.keys(byTab).forEach(k => {
      const { t, students } = byTab[k];
      const width = t.sh.getLastColumn(), last = t.sh.getLastRow();
      const srCol = t.grid[t.reg.header].findIndex(c => /^(sr|s\.?\s*no\.?|serial.*)$/i.test(String(c).trim()));
      const rows = students.map((s, i) => {
        const r = Array(width).fill('');
        r[t.reg.rollCol] = s.roll;
        if (t.reg.nameCol >= 0) r[t.reg.nameCol] = s.name;
        if (srCol >= 0) r[srCol] = last - t.reg.header + i;
        return r;
      });
      t.sh.getRange(last + 1, 1, rows.length, width).setValues(rows);
    });
    if (add.length) audit_(actor, 'Students added to the class register', Object.keys(byTab).map(k => k + ': ' + byTab[k].students.length).join(', '));
  }
  return { added: add.length, byTab: Object.keys(byTab).map(k => ({ tab: k, count: byTab[k].students.length })), rolls: add.map(s => s.roll).slice(0, 50) };
}

// ───────────────────────────── GOOGLE CLASSROOM ─────────────────────────────
/*
 * Needs the Google Classroom API advanced service (in appsscript.json; by hand: Services ＋ › Google
 * Classroom API). It acts as the account that deployed the script, so it sees that account's courses.
 */
function classroom_() {
  if (typeof Classroom === 'undefined') throw apiErr_(400, 'Turn on the Google Classroom API in the Apps Script editor (Services ＋ › Google Classroom API), deploy a new version, then try again.');
  return Classroom;
}

function apiClassroomCourses_(actor) {
  requireAdmin_(actor);
  const out = [];
  let token;
  do {
    const r = classroom_().Courses.list({ teacherId: 'me', courseStates: ['ACTIVE'], pageSize: 100, pageToken: token });
    (r.courses || []).forEach(c => out.push({ id: c.id, name: c.name, section: c.section || '' }));
    token = r.nextPageToken;
  } while (token);
  return { courses: out };
}

function classroomStudents_(courseId) {
  const out = [];
  let token;
  do {
    const r = classroom_().Courses.Students.list(String(courseId), { pageSize: 200, pageToken: token });
    (r.students || []).forEach(s => out.push({ userId: s.userId, name: (s.profile && s.profile.name && s.profile.name.fullName) || '', email: String((s.profile && s.profile.emailAddress) || '').toLowerCase() }));
    token = r.nextPageToken;
  } while (token);
  return out;
}

/** Students of a Classroom course as roll-list rows: the roll number is the part of the email before @. */
function apiClassroomRoster_(actor, p) {
  requireAdmin_(actor);
  const re = rollRe_(), dom = course_().domain;
  const rows = classroomStudents_(p.courseId).map(s => {
    const local = s.email.split('@')[0].toUpperCase();
    const custom = !dom || !s.email.endsWith('@' + dom) || !course_().emailFromRoll;
    return { roll: local, name: s.name, batch: '', email: custom ? s.email : '', ok: re.test(local) };
  });
  return { rows: rows, unmatched: rows.filter(r => !r.ok).length };
}

function apiClassroomWork_(actor, p) {
  requireAdmin_(actor);
  const r = classroom_().Courses.CourseWork.list(String(p.courseId), { pageSize: 100 });
  return { work: (r.courseWork || []).map(w => ({ id: w.id, title: w.title, maxPoints: w.maxPoints || null })) };
}

/**
 * Copies assigned grades of one Classroom assignment into a grade-sheet column (by its heading).
 * Only empty cells are filled; a mark already in the sheet is never overwritten. p.dryRun counts only.
 */
function apiClassroomGrades_(actor, p) {
  requireAdmin_(actor);
  const heading = clean_(p.column, 120);
  const g = gradeSheet_();
  const col = g.cols.find(c => c.key === heading || c.label === heading);
  if (!col) throw apiErr_(400, 'The grade sheet has no column "' + heading + '".');
  const byUser = {};
  classroomStudents_(p.courseId).forEach(s => { byUser[s.userId] = s.email; });
  const grades = {};
  let token;
  do {
    const r = classroom_().Courses.CourseWork.StudentSubmissions.list(String(p.courseId), String(p.workId), { pageSize: 300, pageToken: token });
    (r.studentSubmissions || []).forEach(sub => {
      if (sub.assignedGrade === undefined || sub.assignedGrade === null) return;
      const email = byUser[sub.userId];
      const roll = email ? (rollOf_(email) || email.split('@')[0].toUpperCase()) : '';
      if (roll) grades[roll] = sub.assignedGrade;
    });
    token = r.nextPageToken;
  } while (token);
  const sh = gradeBook_().getSheetByName(g.tab);
  let filled = 0, kept = 0, missing = 0;
  const firstRow = g.header + 2;
  const all = sh.getRange(firstRow, 1, Math.max(1, sh.getLastRow() - firstRow + 1), sh.getLastColumn()).getDisplayValues();
  const src = g.cols.find(c => c.key === col.key);
  Object.keys(grades).forEach(roll => {
    const i = all.findIndex(r => String(r[g.rollCol]).trim().toUpperCase() === roll);
    if (i < 0) { missing++; return; }
    if (String(all[i][src.col]).trim() !== '') { kept++; return; }
    filled++;
    if (!p.dryRun) sh.getRange(firstRow + i, src.col + 1).setValue(grades[roll]);
  });
  if (!p.dryRun && filled) { audit_(actor, 'Classroom grades copied', heading + ': ' + filled + ' marks'); bumpMarks_(); }
  return { graded: Object.keys(grades).length, filled: filled, kept: kept, notInSheet: missing };
}

// ───────────────────────────── SEATING DASHBOARD TOKEN ─────────────────────────────
/** p.action: status | create | revoke. The token is shown once, when created. */
function apiPublishToken_(actor, p) {
  requireAdmin_(actor);
  const props = PropertiesService.getScriptProperties();
  if (p.action === 'create') {
    const token = 'cpt_' + (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('PUBLISH_TOKEN', token);
    props.setProperty('PUBLISH_TOKEN_AT', new Date().toISOString());
    audit_(actor, 'Publishing token created', 'for the seating dashboard');
    return { token: token, createdAt: props.getProperty('PUBLISH_TOKEN_AT') };
  }
  if (p.action === 'revoke') {
    props.deleteProperty('PUBLISH_TOKEN');
    audit_(actor, 'Publishing token revoked', '');
  }
  return { exists: !!props.getProperty('PUBLISH_TOKEN'), createdAt: props.getProperty('PUBLISH_TOKEN_AT') || '' };
}

/** Seating published by the dashboard with the token: same as Admin › Seating › Publish from a CSV. */
function apiPublishByToken_(actor, p) {
  const want = PropertiesService.getScriptProperties().getProperty('PUBLISH_TOKEN');
  if (!want || String(p.token || '') !== want) throw apiErr_(403, 'That publishing token is not valid. Make a new one on Admin › Settings.');
  return publishSeatingCore_('seating dashboard', p);
}

// ───────────────────────────── SNAPSHOTS FOR THE WORKER ─────────────────────────────
/*
 * Every 15 minutes (and on "Refresh the portal now"), if anything changed since the last push, the
 * marks and attendance pages of every student are built here and sent to the Worker, which keeps them
 * in Cloudflare KV. Student pages then load from Cloudflare instead of waiting on this script. Each
 * snapshot carries the data version, and the Worker uses it only while that version is current.
 * Needs the portal address in Settings › Course and a KV namespace bound as SNAP (README).
 */
const SNAP_SHARDS_ = 8;
function shardOf_(roll) { let h = 0; for (let i = 0; i < roll.length; i++) h = (h * 31 + roll.charCodeAt(i)) >>> 0; return h % SNAP_SHARDS_; }

function pushSnapshot(force) {
  const props = PropertiesService.getScriptProperties();
  const url = portalUrl_();
  if (!url || props.getProperty('SNAPSHOT_OFF') === '1') return '';
  const ver = dataVer_();
  if (force !== true && props.getProperty('SNAP_VER') === ver) return '';
  const today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  const count = props.getProperty('SNAP_DAY') === today ? Number(props.getProperty('SNAP_COUNT') || 0) : 0;
  if (count >= 40) return 'Snapshot skipped: 40 already sent today (Cloudflare KV free-plan writes).';
  const shards = Array.from({ length: SNAP_SHARDS_ }, () => ({}));
  const queries = {};
  readTab_(QUERY_TAB_).forEach(o => { (queries[o.Roll] = queries[o.Roll] || []).push(o); });
  roster_().list.forEach(s => {
    const email = emailOf_(s.roll);
    let marks = null, att = null;
    try { marks = apiMarks_(email, { queries: queries[s.roll] || [] }); } catch (err) { marks = null; }
    try { att = attendanceFor_(s.roll); } catch (err) { att = null; }
    shards[shardOf_(s.roll)][s.roll] = { marks: marks, attendance: att };
  });
  const res = UrlFetchApp.fetch(url + 'api/snapshot', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'X-Portal-Secret': props.getProperty('API_SECRET') || '' },
    payload: JSON.stringify({ ver: ver, at: new Date().toISOString(), shards: shards }),
  });
  if (res.getResponseCode() === 200) {
    props.setProperties({ SNAP_VER: ver, SNAP_DAY: today, SNAP_COUNT: String(count + 1) });
    return 'Snapshot sent to the portal.';
  }
  if (res.getResponseCode() === 404 || res.getResponseCode() === 501) props.setProperty('SNAPSHOT_OFF', '1'); // no KV bound: stop trying
  return 'Snapshot not stored (HTTP ' + res.getResponseCode() + ').';
}

function apiSnapshotNow_(actor) {
  requireAdmin_(actor);
  PropertiesService.getScriptProperties().deleteProperty('SNAPSHOT_OFF');
  return { result: pushSnapshot(true) || 'Nothing to send: set the portal address in Course details.' };
}
