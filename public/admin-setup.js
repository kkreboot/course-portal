/* Admin › Course details and Admin › Students (the roll list). Loaded before admin.js, which routes to these views. */
const AdminSetup = (() => {
  const $ = (s) => document.querySelector(s);
  const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  let info = null;      // { course, defaults, students, links }
  let roster = [];      // current roll list
  let pending = null;   // rows parsed from the chosen file

  const showErr = (id, msg) => { const e = $(id); e.textContent = msg || ''; e.hidden = !msg; };
  const lines = (v) => String(v || '').split('\n').map((x) => x.trim()).filter(Boolean);

  /** Course details, once per page load: fills the sheet links and the student count badge. */
  async function load() {
    if (!info) info = await DD.api('/api/admin/course');
    const links = info.links || {};
    document.querySelectorAll('[data-link]').forEach((a) => {
      const href = links[a.dataset.link];
      if (href) a.href = href; else a.hidden = true;
    });
    const n = $('#stuCount');
    if (n) { n.textContent = info.students || '!'; n.hidden = false; n.title = info.students ? info.students + ' students' : 'The roll list is empty'; }
    return info;
  }

  // ───────── Course details ─────────
  async function openCourse(canEdit) {
    try { await load(); } catch (e) { showErr('#courseErr', e.message); return; }
    fillCourse(info.course);
    if (!canEdit) $('#courseForm').querySelectorAll('input,textarea,button').forEach((x) => { x.disabled = true; });
    $('#courseForm').addEventListener('submit', saveCourse);
    document.querySelectorAll('[data-inspect]').forEach((b) => b.addEventListener('click', () => inspect(b.dataset.inspect, b)));
    DD.api('/api/admin/last-edit').then((r) => {
      const e = r.edit;
      if (e) $('#lastEdit').textContent = 'Last change in a linked sheet: ' + e.sheet + (e.tab ? ', ' + e.tab : '') + (e.cell ? ' ' + e.cell : '') +
        (e.by ? ' by ' + e.by : '') + ', ' + DD.fmt(e.at) + '. Students see it on their next page load.';
    }).catch(() => {});
    if (!canEdit) return;
    const today = new Date().toISOString().slice(0, 10);
    $('#rStart').value = today;
    $('#rEnd').value = new Date(Date.now() + 120 * 864e5).toISOString().slice(0, 10);
    $('#mkRegister').addEventListener('click', makeRegister);
    $('#mkGrades').addEventListener('click', makeGrades);
    $('#syncCheck').addEventListener('click', () => sync(true));
    $('#syncRun').addEventListener('click', () => sync(false));
  }

  /** "Lecture 1" → /^Lecture\s*\d+$/ : one example heading stands for every heading of its shape. */
  function shapeOf(example) {
    const t = String(example || '').trim();
    if (!t || /^C\d+$/i.test(t)) return '';
    if (/^\/.+\/$/.test(t)) return t;
    return '/^' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d+/g, '\\d+').replace(/\s+/g, '\\s*') + '$/';
  }

  async function inspect(kind, btn) {
    const box = $('#inspect-' + kind);
    box.hidden = false;
    box.innerHTML = '<p class="muted small">Reading the sheet…</p>';
    const body = kind === 'grades'
      ? { kind, link: $('#cGradeSheet').value.trim(), gradeRoll: $('#cGradeRoll').value.trim() }
      : { kind, link: $('#cAttSheet').value.trim(), registerRoll: $('#cRegRoll').value.trim(), registerClass: shapeOf($('#cRegClass').value) };
    DD.busy(btn, true, 'Testing…');
    try {
      const r = await DD.api('/api/admin/sheets/inspect', body);
      box.innerHTML = renderInspect(r);
    } catch (e) {
      box.innerHTML = '<p class="err small">' + DD.esc(e.message) + '</p>';
    } finally {
      DD.busy(btn, false);
    }
  }

  function renderInspect(r) {
    if (!r.tabs.length) {
      return '<div class="banner warn small"><b>Nothing recognised in ' + DD.esc(r.title || 'this sheet') + '.</b> ' +
        (r.kind === 'grades' ? 'The grade sheet needs a roll-number column.' : 'The register needs a roll-number column and class columns.') +
        ' Name its headings under <i>My sheets use their own column headings</i> and press Test again. Headings found:' +
        r.preview.map((t) => '<div><b>' + DD.esc(t.name) + ':</b> ' + t.headings.slice(0, 14).map((h) => '<code>' + DD.esc(h) + '</code>').join(' ') + '</div>').join('') + '</div>';
    }
    const rows = r.tabs.map((t) => r.kind === 'grades'
      ? '<li><b>' + DD.esc(t.name) + '</b>: ' + t.students + ' students' + (t.notOnRoll ? ', <span class="warn-t">' + t.notOnRoll + ' not on the roll list</span>' : '') +
        '<br><span class="muted">' + t.columns.map((c) => DD.esc(c.label) + (c.max ? ' /' + c.max : '') + (c.total ? ' (total)' : '')).join(' · ') + '</span></li>'
      : '<li><b>' + DD.esc(t.name) + '</b>' + (t.combined ? ' <span class="muted">(combined copy)</span>' : '') + ': ' + t.students + ' students, ' + t.classes + ' classes, ' + t.held + ' held' +
        (t.last ? ', last ' + DD.esc(t.last) : '') + (t.notOnRoll ? ', <span class="warn-t">' + t.notOnRoll + ' not on the roll list</span>' : '') + '</li>');
    return '<div class="banner ok small"><b>' + DD.esc(r.title || 'Sheet') + '</b> reads correctly.<ul>' + rows.join('') + '</ul>' +
      (r.missing ? '<span class="warn-t">' + r.missing + ' students on the roll list are not in the register:</span> use <i>Keep them in step</i> below.' : '') +
      '<span class="muted"> Save course details to use it.</span></div>';
  }

  async function makeRegister() {
    showErr('#mkErr', '');
    const days = [...document.querySelectorAll('#rDays input:checked')].map((x) => Number(x.value));
    const body = { start: $('#rStart').value, end: $('#rEnd').value, days, holidays: lines($('#rHolidays').value), share: $('#mkShare').checked };
    if ($('#cAttSheet').value.trim() && !confirm('A class register is already linked. Create a new one and link it instead? The old sheet is kept as it is.')) return;
    await make('/api/admin/sheets/create-register', body, $('#mkRegister'), (r) => 'Class register created: ' + r.tabs.map((t) => DD.esc(t.name) + ' (' + t.students + ')').join(', ') + ', ' + r.classes + ' classes.');
  }
  async function makeGrades() {
    showErr('#mkErr', '');
    const n = (id) => Number($(id).value) || 0;
    const body = { quizzes: n('#gQ'), quizMax: n('#gQm'), assignments: n('#gA'), assignMax: n('#gAm'), minorMax: n('#gMi'), majorMax: n('#gMa'), share: $('#mkShare').checked };
    if ($('#cGradeSheet').value.trim() && !confirm('A grade sheet is already linked. Create a new one and link it instead? The old sheet is kept as it is.')) return;
    await make('/api/admin/sheets/create-grades', body, $('#mkGrades'), (r) => 'Grade sheet created: ' + r.students + ' students, ' + r.columns.map(DD.esc).join(' · ') + '.');
  }
  async function make(path, body, btn, text) {
    DD.busy(btn, true, 'Creating…');
    try {
      const r = await DD.api(path, body);
      $('#mkOut').innerHTML = '<div class="banner ok small">' + text(r) + ' <a href="' + DD.esc(r.url) + '" target="_blank" rel="noopener">Open it ↗</a>' +
        (r.shared ? ' Shared with ' + r.shared + ' admin' + (r.shared === 1 ? '' : 's') + '.' : '') + '</div>';
      info = await DD.api('/api/admin/course');
      fillCourse(info.course);
      load();
    } catch (e) {
      showErr('#mkErr', e.message);
    } finally {
      DD.busy(btn, false);
    }
  }

  async function sync(dryRun) {
    const out = $('#syncOut');
    out.textContent = dryRun ? 'Checking…' : 'Adding…';
    const res = {};
    for (const target of ['register', 'grades']) {
      try { res[target] = await DD.api('/api/admin/sheets/sync', { target, dryRun }); } catch (e) { res[target] = { error: e.message }; }
    }
    const line = (name, r) => '<div><b>' + name + ':</b> ' + (r.error ? '<span class="err">' + DD.esc(r.error) + '</span>'
      : (r.added ? r.added + (dryRun ? ' to add' : ' added') + (r.byTab ? ' (' + r.byTab.map((t) => DD.esc(t.tab) + ' ' + t.count).join(', ') + ')' : '') +
        (dryRun && r.rolls.length ? ': <span class="mono">' + r.rolls.slice(0, 12).map(DD.esc).join(', ') + (r.added > 12 ? ', …' : '') + '</span>' : '')
        : 'nothing missing') + (r.note ? ' (' + DD.esc(r.note) + ')' : '')) + '</div>';
    out.innerHTML = line('Class register', res.register) + line('Grade sheet', res.grades);
    $('#syncRun').disabled = !dryRun || !((res.register && res.register.added) || (res.grades && res.grades.added));
    if (!dryRun) DD.toast('Roll list copied into the sheets.');
  }

  function fillCourse(c) {
    $('#cCode').value = c.code || '';
    $('#cTitle').value = c.title || '';
    $('#cInstitute').value = c.institute || '';
    $('#cDepartment').value = c.department || '';
    $('#cSession').value = c.session || '';
    $('#cTimezone').value = c.timezone || '';
    $('#cInstructors').value = (c.instructors || []).map((i) => (i.name || '') + (i.email ? ' | ' + i.email : '')).join('\n');
    $('#cSignature').value = c.signature || '';
    $('#cAttSignature').value = c.attendanceSignature || '';
    $('#cDomain').value = c.domain || '';
    $('#cRoll').value = c.rollPattern || '';
    $('#cEmailFromRoll').checked = c.emailFromRoll !== false;
    $('#cBatches').value = (c.batches || []).join('\n');
    $('#cThreshold').value = c.threshold;
    $('#cYear').value = c.calendarYear;
    $('#cAttSheet').value = c.attendanceSheet || '';
    $('#cAttTab').value = c.attendanceTab || '';
    $('#cGradeSheet').value = c.gradeSheet || '';
    $('#cGradeTab').value = c.gradeTab || '';
    $('#cPortalUrl').value = c.portalUrl || '';
    $('#cPrefix').value = c.idPrefix || '';
    $('#cRegRoll').value = c.registerRoll || '';
    $('#cRegClass').value = c.registerClass || '';
    $('#cGradeRoll').value = c.gradeRoll || '';
    $('#cGcr').checked = c.classroomAssignments === true;
    const w = c.scheme || {};
    $('#wQuiz').value = w.quizzes; $('#wAssign').value = w.assignments; $('#wMinor').value = w.minor; $('#wMajor').value = w.major;
  }

  async function saveCourse(ev) {
    ev.preventDefault();
    showErr('#courseErr', '');
    const instructors = lines($('#cInstructors').value).map((l) => {
      const [name, email] = l.split('|').map((x) => (x || '').trim());
      return { name: name || '', email: email || '' };
    });
    const course = {
      code: $('#cCode').value.trim(), title: $('#cTitle').value.trim(), institute: $('#cInstitute').value.trim(),
      department: $('#cDepartment').value.trim(), session: $('#cSession').value.trim(), timezone: $('#cTimezone').value.trim() || 'UTC',
      instructors, signature: $('#cSignature').value.trim(), attendanceSignature: $('#cAttSignature').value.trim(),
      domain: $('#cDomain').value.trim().replace(/^@/, ''), rollPattern: $('#cRoll').value.trim(), emailFromRoll: $('#cEmailFromRoll').checked,
      batches: lines($('#cBatches').value), threshold: Number($('#cThreshold').value), calendarYear: Number($('#cYear').value),
      attendanceSheet: $('#cAttSheet').value.trim(), attendanceTab: $('#cAttTab').value.trim(),
      gradeSheet: $('#cGradeSheet').value.trim(), gradeTab: $('#cGradeTab').value.trim(),
      classroomAssignments: $('#cGcr').checked,
      registerRoll: $('#cRegRoll').value.trim(), registerClass: shapeOf($('#cRegClass').value), gradeRoll: $('#cGradeRoll').value.trim(),
      scheme: { quizzes: Number($('#wQuiz').value) || 0, assignments: Number($('#wAssign').value) || 0, minor: Number($('#wMinor').value) || 0, major: Number($('#wMajor').value) || 0 },
      portalUrl: $('#cPortalUrl').value.trim() || location.origin + '/', idPrefix: $('#cPrefix').value.trim().toUpperCase() || 'DD',
    };
    try { Intl.DateTimeFormat('en', { timeZone: course.timezone }); } catch { showErr('#courseErr', course.timezone + ' is not a time zone name.'); return; }
    if (!course.code) { showErr('#courseErr', 'Enter the course code.'); return; }
    const btn = $('#courseSave');
    btn.disabled = true;
    try {
      info = await DD.api('/api/admin/course', { course });
      fillCourse(info.course);
      document.querySelectorAll('.course').forEach((el) => { el.textContent = info.course.code; });
      DD.toast('Course details saved. Pages pick them up within a minute.');
    } catch (e) {
      showErr('#courseErr', e.message);
    } finally {
      btn.disabled = false;
    }
  }

  // ───────── Publishing token and snapshots (Settings) ─────────
  async function openToken() {
    const state = (r) => { $('#tokenState').textContent = r.exists ? 'A token exists, made ' + DD.fmt(r.createdAt) + '. It is shown only once; make a new one if it is lost.' : 'No token yet: nothing can publish here without signing in.'; };
    try { state(await DD.api('/api/admin/publish-token', { action: 'status' })); } catch (e) { $('#tokenState').textContent = e.message; }
    $('#tokenMake').addEventListener('click', async () => {
      if (!confirm('Make a new token? Any older token stops working.')) return;
      const r = await DD.api('/api/admin/publish-token', { action: 'create' });
      $('#tokenOut').innerHTML = '<div class="banner ok small">Copy it now; it is not shown again.<br><code class="mono" style="user-select:all;word-break:break-all">' + DD.esc(r.token) + '</code><br>Portal address: <code>' + DD.esc(location.origin) + '</code></div>';
      state({ exists: true, createdAt: r.createdAt });
    });
    $('#tokenRevoke').addEventListener('click', async () => {
      if (!confirm('Revoke the token? Tools using it can no longer publish until you make a new one.')) return;
      state(await DD.api('/api/admin/publish-token', { action: 'revoke' }));
      $('#tokenOut').innerHTML = '';
    });
    $('#snapNow').addEventListener('click', async () => {
      $('#snapOut').textContent = 'Sending…';
      try { $('#snapOut').textContent = (await DD.api('/api/admin/snapshot', {})).result; } catch (e) { $('#snapOut').textContent = e.message; }
    });
  }

  // ───────── Students ─────────
  async function openStudents(canEdit) {
    try {
      await load();
      roster = (await DD.api('/api/admin/students')).items || [];
    } catch (e) {
      $('#stuList').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
      return;
    }
    renderList();
    $('#stuSearch').addEventListener('input', renderList);
    $('#stuCsv').addEventListener('click', () => csv((info.course.code || 'course') + '_roll_list.csv',
      [['Roll', 'Name', 'Batch', 'Email']].concat(roster.map((s) => [s.roll, s.name, s.batch, s.email]))));
    if (!canEdit) return;
    $('#stuFile').addEventListener('change', chooseFile);
    $('#stuUpload').addEventListener('click', upload);
    $('#gcLoad').addEventListener('click', loadCourses);
    $('#gcCourse').addEventListener('change', () => { $('#gcUse').disabled = !$('#gcCourse').value; $('#gcGradesRow').hidden = true; });
    $('#gcUse').addEventListener('click', useClassroom);
    $('#gcGrades').addEventListener('click', () => classroomGrades(true));
  }

  // ───────── Google Classroom ─────────
  async function loadCourses() {
    const out = $('#gcOut');
    out.textContent = 'Loading your Classroom courses…';
    try {
      const r = await DD.api('/api/admin/classroom/courses', {});
      $('#gcCourse').innerHTML = '<option value="">Choose a course</option>' + r.courses.map((c) => '<option value="' + DD.esc(c.id) + '">' + DD.esc(c.name + (c.section ? ' · ' + c.section : '')) + '</option>').join('');
      out.textContent = r.courses.length ? r.courses.length + ' active course' + (r.courses.length === 1 ? '' : 's') + '.' : 'No active Classroom courses where the deploying account is a teacher.';
    } catch (e) {
      out.innerHTML = '<span class="err">' + DD.esc(e.message) + '</span>';
    }
  }

  async function useClassroom() {
    const id = $('#gcCourse').value;
    const out = $('#gcOut');
    out.textContent = 'Reading the class list…';
    try {
      const r = await DD.api('/api/admin/classroom/roster', { courseId: id });
      out.innerHTML = r.rows.length + ' students in Classroom' + (r.unmatched ? ', <span class="warn-t">' + r.unmatched + ' whose email does not look like a roll number</span> (they are left out)' : '') + '.';
      const rows = r.rows.filter((x) => x.ok).map((x) => ({ roll: x.roll, name: x.name, batch: x.batch, email: x.email }));
      await preview(rows, 'Google Classroom');
      const w = await DD.api('/api/admin/classroom/work', { courseId: id });
      if (w.work.length && info && info.course.gradeSheet !== undefined) {
        const cols = await DD.api('/api/admin/sheets/inspect', { kind: 'grades', link: info.course.gradeSheet || '' }).catch(() => null);
        const names = cols && cols.tabs[0] ? cols.tabs[0].columns.filter((c) => !c.total).map((c) => c.label) : [];
        $('#gcWork').innerHTML = w.work.map((x) => '<option value="' + DD.esc(x.id) + '">' + DD.esc(x.title + (x.maxPoints ? ' (/' + x.maxPoints + ')' : '')) + '</option>').join('');
        $('#gcCol').innerHTML = names.map((n) => '<option>' + DD.esc(n) + '</option>').join('');
        $('#gcGradesRow').hidden = !names.length;
      }
    } catch (e) {
      out.innerHTML = '<span class="err">' + DD.esc(e.message) + '</span>';
    }
  }

  async function classroomGrades(dryRun) {
    const body = { courseId: $('#gcCourse').value, workId: $('#gcWork').value, column: $('#gcCol').value, dryRun };
    const out = $('#gcOut');
    try {
      const r = await DD.api('/api/admin/classroom/grades', body);
      if (dryRun) {
        if (!r.filled) { out.textContent = r.graded + ' graded in Classroom; nothing to copy (' + r.kept + ' already have a mark in the sheet' + (r.notInSheet ? ', ' + r.notInSheet + ' not in the sheet' : '') + ').'; return; }
        if (!confirm('Copy ' + r.filled + ' marks into the "' + body.column + '" column? Only empty cells are filled; ' + r.kept + ' marks already there stay as they are.')) return;
        return classroomGrades(false);
      }
      out.textContent = r.filled + ' marks copied into "' + body.column + '".';
      DD.toast('Grades copied.');
    } catch (e) {
      out.innerHTML = '<span class="err">' + DD.esc(e.message) + '</span>';
    }
  }

  function renderList() {
    const q = $('#stuSearch').value.trim().toLowerCase();
    const rows = roster.filter((s) => !q || (s.roll + ' ' + s.name + ' ' + s.batch).toLowerCase().includes(q));
    $('#stuN').textContent = '(' + roster.length + ')';
    if (!roster.length) {
      $('#stuList').innerHTML = '<div class="empty">The roll list is empty, so no student can sign in yet. Upload it above.</div>';
      return;
    }
    $('#stuList').innerHTML = '<div class="tablewrap"><table class="dtable"><thead><tr><th>#</th><th>Roll</th><th>Name</th><th>Batch</th><th>Email</th></tr></thead><tbody>' +
      rows.slice(0, 1000).map((s, i) => '<tr><td class="num">' + (i + 1) + '</td><td class="mono">' + DD.esc(s.roll) + '</td><td>' + DD.esc(s.name) +
        '</td><td>' + DD.esc(s.batch) + '</td><td class="small muted">' + DD.esc(s.email || '(roll@domain)') + '</td></tr>').join('') +
      '</tbody></table></div>' + (rows.length > 1000 ? '<p class="muted small">First 1000 shown: search to narrow.</p>' : '');
  }

  /** Header cell → field. Accepts the usual spellings: "Roll No.", "Roll Number", "Enrolment No", "Medium", ... */
  function fieldOf(h) {
    const x = String(h || '').toLowerCase().replace(/[^a-z]/g, '');
    if (/^(roll|rollno|rollnumber|enrol+mentno|enrol+mentnumber|enrol+ment|studentid|id|regno|registrationno|registrationnumber)$/.test(x)) return 'roll';
    if (/^(name|studentname|fullname)$/.test(x)) return 'name';
    if (/^(batch|medium|section|group|cohort|division)$/.test(x)) return 'batch';
    if (/^(email|emailid|emailaddress|mail|instituteemail)$/.test(x)) return 'email';
    return '';
  }

  /** Rows of a file as arrays of strings: CSV/TSV read here, Excel through SheetJS. */
  async function readGrid(file) {
    if (/\.xlsx?$/i.test(file.name)) {
      if (!window.XLSX) await DD.loadScript(XLSX_URL);
      const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
      for (const name of wb.SheetNames) {
        const grid = window.XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
        if (grid.some((r) => r.some((c) => fieldOf(c) === 'roll'))) return grid;
      }
      return window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
    }
    const text = (await file.text()).replace(/^﻿/, '');
    const delim = text.split('\n')[0].includes('\t') ? '\t' : ',';
    return parseCsv(text, delim);
  }

  function parseCsv(text, d) {
    const out = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === d) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); out.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell || row.length) { row.push(cell); out.push(row); }
    return out;
  }

  async function chooseFile() {
    pending = null;
    $('#stuUpload').disabled = true;
    $('#stuPreview').innerHTML = '';
    showErr('#stuErr', '');
    const file = $('#stuFile').files[0];
    if (!file) return;
    let grid;
    try { grid = await readGrid(file); } catch (e) { showErr('#stuErr', 'Could not read the file: ' + e.message); return; }
    const head = grid.findIndex((r) => r.some((c) => fieldOf(c) === 'roll'));
    let rows;
    if (head < 0) {
      // No header: one roll number per line (the first column).
      rows = grid.map((r) => ({ roll: String(r[0] || '').trim() })).filter((r) => r.roll);
    } else {
      const map = {};
      grid[head].forEach((c, i) => { const f = fieldOf(c); if (f && map[f] === undefined) map[f] = i; });
      rows = grid.slice(head + 1).map((r) => ({
        roll: String(r[map.roll] || '').trim(), name: map.name >= 0 ? String(r[map.name] || '').trim() : '',
        batch: map.batch >= 0 ? String(r[map.batch] || '').trim() : '', email: map.email >= 0 ? String(r[map.email] || '').trim() : '',
      })).filter((r) => r.roll);
    }
    if (!rows.length) { showErr('#stuErr', 'No roll numbers found. The file needs a column headed "Roll" (or "Roll No", "Roll Number", "Enrolment No").'); return; }
    await preview(rows, file.name);
  }

  /** Checks rows with the server (dry run) and shows what replacing the list would change. */
  async function preview(rows, source) {
    pending = null;
    $('#stuUpload').disabled = true;
    showErr('#stuErr', '');
    const file = { name: source };
    let check;
    try { check = await DD.api('/api/admin/students', { rows, dryRun: true }); } catch (e) { showErr('#stuErr', e.message); return; }
    pending = rows;
    $('#stuPreview').innerHTML = '<div class="banner">' +
      '<b>' + check.count + ' students</b> in ' + DD.esc(file.name) + ': ' + check.added + ' new, ' + check.removed + ' no longer on the list' +
      (check.duplicates.length ? ', ' + check.duplicates.length + ' duplicate row' + (check.duplicates.length === 1 ? '' : 's') + ' skipped' : '') + '.' +
      (check.removed ? '<br><span class="small">Students not on the new list can no longer sign in: ' + check.removedRolls.map(DD.esc).join(', ') + (check.removed > check.removedRolls.length ? ', …' : '') + '</span>' : '') +
      '<div class="tablewrap" style="margin-top:8px"><table class="dtable"><thead><tr><th>Roll</th><th>Name</th><th>Batch</th><th>Email</th></tr></thead><tbody>' +
      rows.slice(0, 5).map((r) => '<tr><td class="mono">' + DD.esc(r.roll) + '</td><td>' + DD.esc(r.name) + '</td><td>' + DD.esc(r.batch) + '</td><td>' + DD.esc(r.email) + '</td></tr>').join('') +
      '</tbody></table></div>' + (rows.length > 5 ? '<span class="small muted">First 5 of ' + rows.length + ' rows.</span>' : '') + '</div>';
    $('#stuUpload').disabled = false;
  }

  async function upload() {
    if (!pending) return;
    if (!confirm('Replace the roll list with ' + pending.length + ' students? Students not on the new list can no longer sign in.')) return;
    const btn = $('#stuUpload');
    btn.disabled = true;
    try {
      const r = await DD.api('/api/admin/students', { rows: pending });
      roster = (await DD.api('/api/admin/students')).items || [];
      info = null;
      await load();
      renderList();
      $('#stuPreview').innerHTML = '';
      $('#stuFile').value = '';
      pending = null;
      DD.toast('Roll list saved: ' + r.count + ' students.');
    } catch (e) {
      showErr('#stuErr', e.message);
      btn.disabled = false;
    }
  }

  function csv(name, rows) {
    const text = rows.map((r) => r.map((v) => { const x = String(v == null ? '' : v); return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; }).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  return { load, openCourse, openStudents, openToken, info: () => (info ? info.course : null) };
})();
