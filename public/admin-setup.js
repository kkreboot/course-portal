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

  return { load, openCourse, openStudents, info: () => (info ? info.course : null) };
})();
