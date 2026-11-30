/* Admin dashboard: attendance summary, signature sheets, seating, settings. */
(() => {
  const $ = (s) => document.querySelector(s);
  let saved = null;

  init().catch((e) => { $('#loading').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>'; });

  async function init() {
    const cfg = await DD.getConfig();
    course = cfg.course || course;
    document.querySelectorAll('.course').forEach((el) => { el.textContent = cfg.course; });
    document.title = cfg.course + ' Portal — Admin';
    document.querySelectorAll('.domain-at').forEach((el) => { el.textContent = cfg.domain ? '@' + cfg.domain : 'institute'; });
    document.querySelectorAll('.tz-name').forEach((el) => { el.textContent = DD.tz(); });
    const user = await DD.me();
    $('#loading').hidden = true;
    if (!user) {
      $('#signin').hidden = false;
      await DD.renderSignIn($('#gbtn'), (u) => { $('#signin').hidden = true; start(u); });
      return;
    }
    start(user);
  }

  async function start(user) {
    DD.userBadge($('#user'), user);
    if (!user.admin && !user.viewer) {
      $('#deniedText').textContent = 'Only course admins can open this page. You are signed in as ' + user.email +
        '. If you were just given access, sign out and sign in again.';
      $('#denied').hidden = false;
      return;
    }
    canEdit = !!user.admin;
    document.body.classList.toggle('viewonly', !canEdit);
    $('#app').hidden = false;
    // A fresh install opens on Course details until the roll list has students.
    AdminSetup.load().then((i) => { if (!i.students && !location.hash) location.hash = '#course'; }).catch(() => {});
    DD.api('/api/admin/mark-queries').then((r) => { mq = r.items || []; mqBadge(); }).catch(() => {});
    window.addEventListener('hashchange', route);
    route();
  }

  // ───────── Tabs ─────────
  const VIEWS = ['attendance', 'viewas', 'signatures', 'seating', 'queries', 'share', 'health', 'settings', 'course', 'students'];
  let canEdit = false;
  const opened = {};
  function route() {
    let v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'attendance';
    if ((v === 'settings' || v === 'viewas') && !canEdit) v = 'attendance';
    VIEWS.forEach((k) => { $('#view-' + k).hidden = k !== v; });
    document.querySelectorAll('.admin-tabs a').forEach((a) => {
      if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (opened[v]) return;
    opened[v] = true;
    ({ attendance: openAttendance, viewas: openViewAs, signatures: openSignatures, seating: openSeating, queries: openQueries, share: openShare, health: openHealth, settings: openSettings, course: () => AdminSetup.openCourse(canEdit), students: () => AdminSetup.openStudents(canEdit) })[v]();
  }

  async function openSettings() {
    try {
      saved = await DD.api('/api/settings');
    } catch (e) {
      $('#formErr').textContent = e.message;
      $('#formErr').hidden = false;
      return;
    }
    fill(saved);
    loadAccess();
    $('#accessForm').addEventListener('submit', saveAccess);
    loadMarksRelease();
    $('#marksForm').addEventListener('submit', saveMarksRelease);
    $('#marksRefresh').addEventListener('click', refreshMarks);
    loadEvents();
    $('#eventsForm').addEventListener('submit', saveEvents);
    AdminSetup.openToken();
    $('#noClose').addEventListener('change', syncClose);
    $('#reset').addEventListener('click', () => fill(saved));
    $('#form').addEventListener('submit', save);
  }

  // ───────── Shared data ─────────
  let reg = null;      // the class register, summarised
  let notices = [];    // Notice log: attendance and move mails already sent
  let seating = null;  // published seating
  let course = 'Course';

  async function loadRegister(fresh) {
    const raw = await DD.api('/api/admin/attendance' + (fresh ? '?fresh=1' : ''));
    reg = summarise(raw);
    return reg;
  }
  async function loadNotices() {
    try { notices = (await DD.api('/api/admin/notices')).items || []; } catch { notices = []; }
  }
  const RANK = { '': 0, L1: 1, L2: 2, L3: 3 };
  /** Highest attendance notice level a student has been written to at, from either tool. */
  function lastNotice(roll) {
    let best = '', when = '';
    notices.forEach((n) => {
      if (n.roll !== roll || !/^attendance_/.test(n.kind) || !/^(sent|handed-off)/.test(n.status)) return;
      const lv = n.level || 'L1';
      if (RANK[lv] >= RANK[best]) { best = lv; when = n.time; }
    });
    return { level: best, time: when };
  }

  async function loadSeating() {
    seating = await DD.api('/api/admin/seating');
    return seating;
  }

  /**
   * Per-student figures, the same arithmetic as the student's own Attendance tab:
   * percent = Y / (Y + N); E and N/A count neither way; a class is held for a batch once
   * anyone in that batch has a Y, N or E in it.
   */
  function summarise(raw) {
    // Deregistered students are not part of any class figure: everything below works on the rest.
    const deregSet = new Set(raw.deregistered || []);
    const allStudents = raw.students;
    raw = Object.assign({}, raw, { students: raw.students.filter((x) => !deregSet.has(x.roll)) });
    const t = raw.threshold;
    const levels = (raw.levels || []).slice().sort((a, b) => a[0] - b[0]);
    const batches = [...new Set(raw.students.map((s) => s.batch))];
    const held = {};
    batches.forEach((b) => {
      const mine = raw.students.filter((s) => s.batch === b);
      held[b] = raw.classes.map((c, i) => mine.some((s) => 'YNEL'.includes(s.marks[i] || '.')));
    });
    const students = raw.students.map((s, order) => {
      const h = held[s.batch];
      // L (leave) is not attended: it counts against the percentage as the register's own % does, shown separately.
      let present = 0, absent = 0, leave = 0, excused = 0;
      for (let i = 0; i < raw.classes.length; i++) {
        if (!h[i]) continue;
        const m = s.marks[i];
        if (m === 'Y') present++; else if (m === 'N') absent++; else if (m === 'L') leave++; else if (m === 'E') excused++;
      }
      const notn = absent;
      absent += leave;
      const counted = present + absent;
      const heldN = h.filter(Boolean).length;
      const remaining = raw.classes.length - heldN;
      const percent = counted ? Math.round(present / counted * 1000) / 10 : null;
      const below = percent !== null && percent < t;
      const toRecover = below ? Math.ceil((t / 100 * counted - present) / (1 - t / 100) - 1e-9) : 0;
      const best = counted + remaining ? Math.round((present + remaining) / (counted + remaining) * 1000) / 10 : null;
      let level = '';
      levels.forEach((l) => { if (absent >= l[0]) level = l[1]; });
      return Object.assign({}, s, { order, present, absent, leave, unexcused: notn, excused, counted, percent, below, toRecover,
        canReach: toRecover <= remaining, best, remaining, level });
    });
    const lastHeld = raw.classes.reduce((a, c, i) => (batches.some((b) => held[b][i]) ? i : a), -1);
    return Object.assign({}, raw, { batches, held, students, lastHeld, nextClass: raw.classes[lastHeld + 1] || null, allStudents, deregSet });
  }

  /** A roll number that opens that student's portal, read only, in a new tab (admins only). */
  const rollLink = (r) => (canEdit ? '<a class="mono" href="/?as=' + encodeURIComponent(r) + '#marks" target="_blank" rel="noopener" title="View the portal as this student">' + DD.esc(r) + '</a>' : '<span class="mono">' + DD.esc(r) + '</span>');
  const pct = (v) => (v === null || v === undefined ? '—' : v + '%');
  const mean = (xs) => (xs.length ? Math.round(xs.reduce((a, x) => a + x, 0) / xs.length * 10) / 10 : null);

  function download(name, rows) {
    const csv = rows.map((r) => r.map((v) => {
      const x = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x;
    }).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ───────── View as student ─────────
  function viewAs(roll) {
    if (roll) window.open('/?as=' + encodeURIComponent(roll) + '#marks', '_blank', 'noopener');
  }
  async function openViewAs() {
    $('#vaQuery').addEventListener('input', renderViewAs);
    $('#vaBatch').addEventListener('change', renderViewAs);
    $('#vaBranch').addEventListener('change', renderViewAs);
    $('#vaYear').addEventListener('change', renderViewAs);
    $('#vaForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const hits = vaMatches();
      const typed = $('#vaQuery').value.trim().toUpperCase().split(/\s/)[0];
      viewAs(hits.length === 1 ? hits[0].roll : typed);
    });
    try {
      if (!reg) await loadRegister(false);
      $('#vaBatch').innerHTML = '<option value="">All batches</option>' + reg.batches.map((b) => '<option>' + DD.esc(b) + '</option>').join('');
      const counts = {};
      reg.allStudents.forEach((x) => { const br = branchOf(x.roll); if (br) counts[br] = (counts[br] || 0) + 1; });
      // Backlog = anyone whose roll number is from an earlier year than the class's own (the most common prefix, B26 now).
      const yc = {};
      reg.allStudents.forEach((x) => { const y = yearOf(x.roll); if (y) yc[y] = (yc[y] || 0) + 1; });
      vaCurrent = Object.keys(yc).sort((a, b) => yc[b] - yc[a])[0] || '';
      const back = Object.keys(yc).filter((y) => y !== vaCurrent).sort();
      const nBack = back.reduce((t, y) => t + yc[y], 0);
      $('#vaYear').innerHTML = '<option value="">All students</option>' + (vaCurrent ? '<option value="current">' + vaCurrent + ' only (' + yc[vaCurrent] + ')</option>' : '') +
        (nBack ? '<option value="backlog">Backlog, not ' + vaCurrent + ' (' + nBack + ')</option>' + back.map((y) => '<option value="' + y + '">&nbsp;&nbsp;' + y + ' (' + yc[y] + ')</option>').join('') : '');
      $('#vaBranch').innerHTML = '<option value="">All branches</option>' + Object.keys(counts).sort().map((br) => '<option value="' + br + '">' + br + ' (' + counts[br] + ')</option>').join('');
      renderViewAs();
      $('#vaQuery').focus();
    } catch (e) {
      $('#vaList').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
    }
  }
  /** "B26XX9006" -> "CY": the branch code inside a roll number. */
  function branchOf(roll) { const m = String(roll).toUpperCase().match(/^[A-Z]\d{2}([A-Z]{2,4})\d/); return m ? m[1] : ''; }
  let vaCurrent = '';
  /** "B26XX9006" -> "B26": the entry year inside a roll number. */
  function yearOf(roll) { const m = String(roll).toUpperCase().match(/^([A-Z]\d{2})[A-Z]/); return m ? m[1] : ''; }
  function yearOk(roll) {
    const v = $('#vaYear').value, y = yearOf(roll);
    return !v || (v === 'current' ? y === vaCurrent : v === 'backlog' ? y !== vaCurrent : y === v);
  }
  function vaMatches() {
    const q = $('#vaQuery').value.trim().toLowerCase();
    const b = $('#vaBatch').value, br = $('#vaBranch').value;
    return (reg ? reg.allStudents : []).filter((x) => (!b || x.batch === b) && (!br || branchOf(x.roll) === br) && yearOk(x.roll) && (!q || x.roll.toLowerCase().includes(q) || String(x.name).toLowerCase().includes(q)));
  }
  function renderViewAs() {
    const hits = vaMatches();
    const shown = hits;
    $('#vaList').innerHTML = hits.length ? '<p class="small muted">' + hits.length + ' student' + (hits.length === 1 ? '' : 's') + '</p>' +
      '<div class="tablewrap"><table class="dtable"><thead><tr><th>Roll</th><th>Name</th><th>Batch</th><th></th></tr></thead><tbody>' +
      shown.map((x) => '<tr><td>' + DD.esc(x.roll) + '</td><td>' + DD.esc(x.name) + '</td><td>' + DD.esc(x.batch || '') + '</td>' +
        '<td class="num"><button class="btn sm" type="button" data-va="' + DD.esc(x.roll) + '">View as</button></td></tr>').join('') + '</tbody></table></div>'
      : '<p class="muted">No student matches.</p>';
    $('#vaList').querySelectorAll('[data-va]').forEach((btn) => btn.addEventListener('click', () => viewAs(btn.dataset.va)));
  }

  // ───────── Attendance summary ─────────
  async function openAttendance() {
    $('#attRefresh').addEventListener('click', () => refreshAttendance(true));
    $('#viewAsForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const r = $('#viewAsRoll').value.trim().toUpperCase().split(/\s/)[0];
      if (r) window.open('/?as=' + encodeURIComponent(r) + '#marks', '_blank', 'noopener');
    });
    $('#attXlsx').addEventListener('click', (e) => withBusy(e.target, attendanceWorkbook));
    $('#attReport').addEventListener('click', printReport);
    $('#riskLoad').addEventListener('click', loadRisk);
    $('#deregForm').addEventListener('submit', saveDereg);
    loadDereg();
    $('#riskXlsx').addEventListener('click', (e) => withBusy(e.target, riskWorkbook));
    ['#riskAtt', '#riskMarks', '#riskMode'].forEach((id) => $(id).addEventListener('input', renderRisk));
    $('#attBatch').addEventListener('change', () => { renderAttendance(); renderRisk(); });
    $('#attCsv').addEventListener('click', () => {
      if (!reg) return;
      download(course + '_attendance_summary.csv', [['Roll', 'Name', 'Batch', 'Present', 'Absent', 'Excused', 'Percent', 'Level', 'Classes to recover', 'Best possible %']]
        .concat(reg.students.map((s) => [s.roll, s.name, s.batch, s.present, s.absent, s.excused, s.percent, s.level,
          s.below ? (s.canReach ? s.toRecover : 'cannot reach') : '', s.best])));
    });
    await refreshAttendance(false);
  }

  async function refreshAttendance(fresh) {
    const btn = $('#attRefresh');
    DD.busy(btn, true, 'Loading…');
    try {
      await Promise.all([loadRegister(fresh), loadNotices()]);
      const sel = $('#attBatch');
      const keep = sel.value;
      sel.innerHTML = '<option value="">All batches</option>' + reg.batches.map((b) => '<option>' + DD.esc(b) + '</option>').join('');
      $('#viewAsList').innerHTML = reg.allStudents.map((x) => '<option value="' + DD.esc(x.roll + ' ' + x.name) + '">').join('');
      sel.value = reg.batches.includes(keep) ? keep : '';
      renderAttendance();
    } catch (e) {
      $('#attBox').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
    } finally {
      DD.busy(btn, false);
    }
  }

  function tile(label, value, sub) {
    return '<div class="tile card"><div class="tile-label">' + DD.esc(label) + '</div>' +
      '<div class="tile-value">' + DD.esc(String(value)) + '</div>' +
      (sub ? '<div class="tile-sub">' + DD.esc(sub) + '</div>' : '') + '</div>';
  }

  function barRows(rows) {
    const max = Math.max(1, ...rows.map((r) => r.n));
    return '<div class="barlist">' + rows.map((r) =>
      '<div class="barrow' + (r.warn ? ' warn' : '') + '" title="' + DD.esc(r.title || r.label) + '">' +
      '<span class="barlabel">' + DD.esc(r.label) + '</span>' +
      '<span class="bartrack"><span class="bar" style="width:' + (r.n ? Math.max(2, r.n / max * 100) : 0) + '%"></span></span>' +
      '<span class="barvalue">' + DD.esc(r.value === undefined ? String(r.n) : r.value) + '</span></div>').join('') + '</div>';
  }

  function renderAttendance() {
    const b = $('#attBatch').value;
    const t = reg.threshold;
    const list = reg.students.filter((s) => !b || s.batch === b);
    const withData = list.filter((s) => s.percent !== null);
    const below = withData.filter((s) => s.below).sort((x, y) => x.percent - y.percent || y.absent - x.absent);
    const cannot = below.filter((s) => !s.canReach);
    const heldIdx = reg.classes.map((c, i) => (b ? reg.held[b][i] : reg.batches.some((k) => reg.held[k][i])));
    const heldN = heldIdx.filter(Boolean).length;
    const last = reg.classes[heldIdx.lastIndexOf(true)];
    $('#attAsOf').textContent = last ? 'Up to ' + last.label + (last.date ? ' (' + last.date + ')' : '') + ' · read ' + DD.ago(reg.readAt) : '';

    if (!heldN) {
      $('#attBox').innerHTML = '<div class="card"><p class="muted">No classes have been marked yet.</p></div>';
      return;
    }
    const avg = mean(withData.map((s) => s.percent));
    let html = '<div class="tiles">' +
      tile('Students', list.length, (b ? b + ' batch' : reg.batches.length + ' batches') + (reg.deregSet.size ? ' · ' + reg.deregSet.size + ' deregistered not counted' : '')) +
      tile('Classes held', heldN, (reg.classes.length - heldN) + ' still to come') +
      tile('Average attendance', pct(avg), 'requirement ' + t + '%') +
      tile('Below ' + t + '%', below.length, cannot.length + ' cannot reach ' + t + '% any more') + '</div>';

    html += '<div class="statgrid">';
    if (!b && reg.batches.length > 1) {
      html += '<div class="card"><h2 class="stat-title">Batch comparison</h2><div class="tablewrap"><table class="dtable"><thead><tr>' +
        '<th>Batch</th><th class="num">Students</th><th class="num">Classes held</th><th class="num">Average</th><th class="num">Below ' + t + '%</th><th class="num">Cannot reach</th></tr></thead><tbody>' +
        reg.batches.map((k) => {
          const xs = reg.students.filter((s) => s.batch === k);
          const d = xs.filter((s) => s.percent !== null);
          const lo = d.filter((s) => s.below);
          return '<tr><td>' + DD.esc(k) + '</td><td class="num">' + xs.length + '</td><td class="num">' + reg.held[k].filter(Boolean).length +
            '</td><td class="num">' + pct(mean(d.map((s) => s.percent))) + '</td><td class="num">' + lo.length +
            '</td><td class="num">' + lo.filter((s) => !s.canReach).length + '</td></tr>';
        }).join('') + '</tbody></table></div></div>';
    }
    const bands = [['90% and above', (p) => p >= 90], [t + '% to 90%', (p) => p >= t && p < 90],
      ['60% to ' + t + '%', (p) => p >= 60 && p < t], ['Below 60%', (p) => p < 60]];
    html += '<div class="card"><h2 class="stat-title">Attendance bands</h2>' + barRows(bands.map(([label, f]) => {
      const n = withData.filter((s) => f(s.percent)).length;
      return { label, n, value: n + ' · ' + (withData.length ? Math.round(n / withData.length * 100) : 0) + '%' };
    })) + '</div>';

    const turnout = reg.classes.map((c, i) => {
      if (!heldIdx[i]) return null;
      let y = 0, n = 0;
      list.forEach((s) => { if (s.marks[i] === 'Y') y++; else if (s.marks[i] === 'N' || s.marks[i] === 'L') n++; });
      const p = y + n ? Math.round(y / (y + n) * 100) : 0;
      return { label: c.label + (c.date ? ' · ' + c.date : ''), n: p, value: p + '%', warn: p < t, title: c.label + ': ' + y + ' present, ' + n + ' absent' };
    }).filter(Boolean);
    html += '<div class="card"><h2 class="stat-title">Class by class <span class="muted small">share present; amber is under ' + t + '%</span></h2>' + barRows(turnout) + '</div>';
    html += '</div>';

    html += '<div class="card"><div class="panel-head"><div><h2 class="panel-title">Below ' + t + '% <span class="muted">(' + below.length + ')</span></h2>' +
      '<p class="panel-sub">Lowest first. Notice levels follow absences: ' + reg.levels.map((l) => l[1] + ' at ' + l[0]).join(', ') + '.</p></div>' +
      '<div class="toolbar"><input type="search" id="defSearch" placeholder="Search roll or name" aria-label="Search">' +
      '<button class="btn sm" type="button" id="defCsv">Download CSV</button></div></div>' +
      '<div class="tablewrap"><table class="dtable" id="defTable"><thead><tr><th>Roll</th><th>Name</th>' + (b ? '' : '<th>Batch</th>') +
      '<th class="num">Present</th><th class="num" title="N + L: leave counts as not attended">Absent</th><th class="num">Excused</th><th class="num">%</th><th>Level</th><th>Last notice</th><th>What it takes</th></tr></thead><tbody>' +
      (below.length ? below.map((s) => '<tr data-q="' + DD.esc((s.roll + ' ' + s.name).toLowerCase()) + '"><td>' + rollLink(s.roll) + '</td><td>' + DD.esc(s.name) + '</td>' +
        (b ? '' : '<td>' + DD.esc(s.batch) + '</td>') + '<td class="num">' + s.present + '</td><td class="num">' + s.absent + (s.leave ? ' <span class="small muted">(' + s.leave + ' L)</span>' : '') + '</td><td class="num">' + s.excused +
        '</td><td class="num"><b>' + pct(s.percent) + '</b></td><td>' + (s.level ? '<span class="lvl">' + s.level + '</span>' : '') + '</td><td class="small">' +
        (() => { const n = lastNotice(s.roll); return n.level ? n.level + ' · ' + DD.esc(n.time.slice(0, 10)) : '<span class="muted">none</span>'; })() + '</td><td>' +
        (s.canReach ? '<span class="tag warn">Attend next ' + s.toRecover + '</span>' : '<span class="tag bad">Cannot reach · best ' + pct(s.best) + '</span>') + '</td></tr>').join('')
        : '<tr><td colspan="10" class="muted">Everyone with marks is at or above ' + t + '%.</td></tr>') +
      '</tbody></table></div></div>';
    html += noticeCard(below);
    $('#attBox').innerHTML = html;
    wireNotices();
    $('#defSearch').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      document.querySelectorAll('#defTable tbody tr[data-q]').forEach((tr) => { tr.hidden = q && !tr.dataset.q.includes(q); });
    });
    $('#defCsv').addEventListener('click', () => download(course + '_defaulters' + (b ? '_' + b : '') + '.csv',
      [['Roll', 'Name', 'Batch', 'Present', 'Absent', 'Excused', 'Percent', 'Level', 'Can reach ' + t + '%', 'Classes to recover', 'Best possible %']]
        .concat(below.map((s) => [s.roll, s.name, s.batch, s.present, s.absent, s.excused, s.percent, s.level, s.canReach ? 'yes' : 'no', s.canReach ? s.toRecover : '', s.best]))));
  }

  // ───────── Attendance notices ─────────
  let due = [];
  function noticeCard(below) {
    due = below.filter((s) => s.level && RANK[s.level] > RANK[lastNotice(s.roll).level]);
    const t = reg.threshold;
    return '<div class="card" id="noticeCard"><div class="panel-head"><div><h2 class="panel-title">Attendance notices <span class="muted">(' + due.length + ' due)</span></h2>' +
      '<p class="panel-sub">Students below ' + t + '% who have reached a notice level they have not been written to at yet, by this page. ' +
      'Each gets the course\'s agreed wording: "attend the next N in a row" if ' + t + '% is still reachable, otherwise "meet the course instructors". Instructors are in Cc.</p></div></div>' +
      (due.length ? '<div class="formgrid">' +
        '<div class="field"><label for="ntMeet">Meet the instructors by <span class="muted">(cannot-reach notices)</span></label><input type="text" id="ntMeet" maxlength="60" placeholder="e.g. 31 October 2026"></div>' +
        '<div class="field"><label for="ntDocs">Documents by <span class="muted">(optional, defaults to the same date)</span></label><input type="text" id="ntDocs" maxlength="60"></div></div>' +
        '<div class="field"><label for="ntCons">Consequence line <span class="muted">(optional, cannot-reach notices; states institute policy, so only what is official)</span></label><textarea id="ntCons" rows="2"></textarea></div>' +
        '<div class="field"><label for="ntNote">Extra paragraph <span class="muted">(optional, before "Regards,")</span></label><textarea id="ntNote" rows="2"></textarea></div>' +
        '<div class="tablewrap"><table class="dtable" id="ntTable"><thead><tr><th><input type="checkbox" id="ntAll" checked aria-label="Select all"></th><th>Roll</th><th>Name</th><th>Batch</th><th class="num">%</th><th class="num">Absent</th><th>Level</th><th>Last notice</th><th>Notice</th></tr></thead><tbody>' +
        due.map((s) => '<tr><td><input type="checkbox" class="ntPick" value="' + DD.esc(s.roll) + '" checked></td><td>' + rollLink(s.roll) + '</td><td>' + DD.esc(s.name) +
          '</td><td>' + DD.esc(s.batch) + '</td><td class="num">' + pct(s.percent) + '</td><td class="num">' + s.absent + (s.leave ? ' <span class="small muted">(' + s.leave + ' L)</span>' : '') + '</td><td><span class="lvl">' + s.level + '</span></td><td class="small">' +
          (lastNotice(s.roll).level || '<span class="muted">none</span>') + '</td><td>' + (s.canReach ? '<span class="tag warn">Can still reach</span>' : '<span class="tag bad">Meet instructors</span>') + '</td></tr>').join('') +
        '</tbody></table></div>' +
        '<div class="actions"><button class="btn" type="button" id="ntPreview">Preview</button>' +
        '<button class="btn primary admin-only" type="button" id="ntSend">Send selected</button><span class="muted small" id="ntInfo"></span></div>' +
        '<div id="ntOut"></div>'
        : '<p class="muted">Nobody is due a notice.</p>') + '</div>';
  }

  function noticeOpts() {
    return { rolls: [...document.querySelectorAll('.ntPick:checked')].map((x) => x.value), meetBy: $('#ntMeet').value.trim(),
      documentsBy: $('#ntDocs').value.trim(), consequence: $('#ntCons').value.trim(), note: $('#ntNote').value.trim() };
  }

  function wireNotices() {
    if (!$('#ntTable')) return;
    const count = () => { $('#ntInfo').textContent = document.querySelectorAll('.ntPick:checked').length + ' selected'; };
    $('#ntAll').addEventListener('change', (e) => { document.querySelectorAll('.ntPick').forEach((x) => { x.checked = e.target.checked; }); count(); });
    document.querySelectorAll('.ntPick').forEach((x) => x.addEventListener('change', count));
    count();
    $('#ntPreview').addEventListener('click', async () => {
      const o = noticeOpts();
      if (!o.rolls.length) return DD.toast('Select at least one student.', 'error');
      const btn = $('#ntPreview');
      DD.busy(btn, true, 'Composing…');
      try {
        // One of each kind is enough to read the wording; the figures differ per student.
        const pickKinds = [];
        const want = due.filter((s) => o.rolls.includes(s.roll));
        const a = want.find((s) => s.canReach), b = want.find((s) => !s.canReach);
        if (a) pickKinds.push(a.roll);
        if (b) pickKinds.push(b.roll);
        const r = await DD.api('/api/admin/notices/preview', Object.assign({}, o, { rolls: pickKinds }));
        $('#ntOut').innerHTML = r.items.map((m) => '<div class="mailprev"><div class="small muted">To ' + DD.esc(m.to || m.roll) + (m.cc ? ' · Cc ' + DD.esc(m.cc) : '') +
          '</div><b>' + DD.esc(m.subject || m.status) + '</b><pre>' + DD.esc(m.body || '') + '</pre></div>').join('') +
          '<p class="small muted">One example of each kind of notice. Daily mail allowance left: ' + r.quota + '.</p>';
      } catch (e) {
        DD.toast(e.message, 'error');
      } finally {
        DD.busy(btn, false);
      }
    });
    $('#ntSend').addEventListener('click', async () => {
      const o = noticeOpts();
      if (!o.rolls.length) return DD.toast('Select at least one student.', 'error');
      const cannot = due.filter((s) => o.rolls.includes(s.roll) && !s.canReach).length;
      if (cannot && !o.meetBy && !confirm(cannot + ' of these get the "meet the instructors" notice, and no date is set, so it will say "as soon as possible". Continue?')) return;
      if (!confirm('Send ' + o.rolls.length + ' attendance notice' + (o.rolls.length === 1 ? '' : 's') + ' from your account, with the course instructors in Cc? This cannot be undone.')) return;
      const btn = $('#ntSend');
      DD.busy(btn, true, 'Sending…');
      let sent = 0;
      const failed = [];
      try {
        for (let i = 0; i < o.rolls.length; i += 20) {
          $('#ntInfo').textContent = 'Sending ' + (i + 1) + '–' + Math.min(o.rolls.length, i + 20) + ' of ' + o.rolls.length + '…';
          const r = await DD.api('/api/admin/notices/send', Object.assign({}, o, { rolls: o.rolls.slice(i, i + 20) }));
          r.items.forEach((m) => { if (m.status === 'sent') sent++; else failed.push(m.roll + ': ' + m.status); });
        }
        DD.toast(sent + ' sent' + (failed.length ? ', ' + failed.length + ' not sent' : '') + '.', failed.length ? 'error' : undefined);
        if (failed.length) alert('Not sent:\n' + failed.join('\n'));
      } catch (e) {
        DD.toast((sent ? sent + ' sent, then: ' : '') + e.message, 'error');
      } finally {
        DD.busy(btn, false);
        await loadNotices();
        renderAttendance();
      }
    });
  }

  // ───────── Excel downloads, built from the live sheets at the moment of download ─────────
  async function withBusy(btn, fn) {
    DD.busy(btn, true, 'Building…');
    try { await fn(); } catch (e) { DD.toast(e.message, 'error'); } finally { DD.busy(btn, false); }
  }

  async function saveWorkbook(name, sheets) {
    if (!window.XLSX) await DD.loadScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
    const X = window.XLSX;
    const wb = X.utils.book_new();
    sheets.forEach((sh) => {
      const ws = X.utils.aoa_to_sheet(sh.rows);
      const widths = sh.rows[0].map((_, c) => Math.min(60, Math.max(6, ...sh.rows.slice(0, 400).map((r) => String(r[c] == null ? '' : r[c]).length + 2))));
      ws['!cols'] = widths.map((w) => ({ wch: w }));
      if (sh.rows.length > 1 && sh.filter !== false) ws['!autofilter'] = { ref: X.utils.encode_range({ s: { r: sh.head || 0, c: 0 }, e: { r: sh.rows.length - 1, c: sh.rows[0].length - 1 } }) };
      X.utils.book_append_sheet(wb, ws, sh.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
    });
    wb.Props = { Title: name, Author: course + ' Course Portal', CreatedDate: new Date() };
    X.writeFile(wb, name);
  }

  const stamp = () => new Date().toLocaleString('en-GB', { timeZone: DD.tz(), day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fileDate = () => indiaParts(new Date().toISOString()).date;
  const about = (what) => ({ name: 'About', filter: false, rows: [
    [course + ' · ' + what], ['Built', stamp() + ' (' + DD.tz() + '), from the live Google Sheets'],
    ['Class register', (document.querySelector('[data-link=register]') || {}).href || ''],
    ['Portal sheet', (document.querySelector('[data-link=portal]') || {}).href || ''],
    ['Note', 'A snapshot: download again for the latest figures, or open the live sheets above.']] });

  async function attendanceWorkbook() {
    await Promise.all([loadRegister(true), loadNotices()]);
    const t = reg.threshold;
    const S = reg.students;
    const fig = (s) => [s.roll, s.name, s.batch, s.present, s.absent, s.leave, s.excused, s.counted, s.percent, s.level, lastNotice(s.roll).level || '',
      s.below ? (s.canReach ? s.toRecover : 'cannot reach') : '', s.best];
    const head = ['Roll', 'Name', 'Batch', 'Present', 'Not attended (N + L)', 'of which leave (L)', 'Excused', 'Counted', 'Percent', 'Level', 'Last notice', 'Classes to recover', 'Best possible %'];
    const held = reg.classes.map((c, i) => reg.batches.some((b) => reg.held[b][i]));
    const markName = { Y: 'Y', N: 'N', L: 'L', E: 'E', A: 'N/A', '.': '' };
    const sheets = [
      { name: 'Summary', rows: [head].concat(S.map(fig)) },
      { name: 'Below ' + t + '%', rows: [head].concat(S.filter((s) => s.below).sort((a, b) => a.percent - b.percent).map(fig)) },
      { name: 'Per class', rows: [['Roll', 'Name', 'Batch'].concat(reg.classes.filter((c, i) => held[i]).map((c) => c.label + (c.date ? ' ' + c.date : '')))]
        .concat(S.map((s) => [s.roll, s.name, s.batch].concat(reg.classes.map((c, i) => (held[i] ? markName[s.marks[i]] : null)).filter((x, i) => held[i])))) },
      { name: 'Classes', rows: [['Class', 'Date'].concat(reg.batches.flatMap((b) => [b + ' present', b + ' absent', b + ' excused', b + ' %']))]
        .concat(reg.classes.map((c, i) => [c.label, c.date].concat(reg.batches.flatMap((b) => {
          if (!reg.held[b][i]) return ['', '', '', 'not held'];
          let y = 0, n = 0, e = 0;
          S.forEach((s) => { if (s.batch !== b) return; if (s.marks[i] === 'Y') y++; else if (s.marks[i] === 'N' || s.marks[i] === 'L') n++; else if (s.marks[i] === 'E') e++; });
          return [y, n, e, y + n ? Math.round(y / (y + n) * 1000) / 10 : ''];
        })))) },
      { name: 'Batches', rows: [['Batch', 'Students', 'Classes held', 'Average %', 'Below ' + t + '%', 'Cannot reach']].concat(reg.batches.map((b) => {
        const xs = S.filter((s) => s.batch === b), d = xs.filter((s) => s.percent !== null);
        return [b, xs.length, reg.held[b].filter(Boolean).length, mean(d.map((s) => s.percent)), d.filter((s) => s.below).length, d.filter((s) => s.below && !s.canReach).length];
      })) },
      { name: 'Notice log', rows: [['Time', 'Roll', 'Kind', 'Level', 'Subject', 'Status', 'By']].concat(notices.map((n) => [n.time, n.roll, n.kind, n.level, n.subject, n.status, n.by])) },
      { name: 'Deregistered', rows: [['Roll', 'Name', 'Batch', 'Note']].concat(reg.allStudents.filter((x) => reg.deregSet.has(x.roll)).map((x) => [x.roll, x.name, x.batch, 'Not counted in any sheet of this file'])) },
      about('Attendance'),
    ];
    await saveWorkbook(course + '_Attendance_' + fileDate() + '.xlsx', sheets);
  }

  async function seatingWorkbook() {
    const [, duty] = await Promise.all([loadSeating(), DD.api('/api/admin/ta-duty').catch(() => ({ items: [] }))]);
    if (!reg) await loadRegister(false).catch(() => null);
    const batch = {};
    (reg ? reg.students : []).forEach((s) => { batch[s.roll] = s.batch; });
    const c = (seating.classroom || []).slice().sort((a, b) => natural(a.room, b.room) || natural(a.block, b.block) || natural(a.seat, b.seat));
    const rb = roomBlocks();
    const sheets = [
      { name: 'Classroom', rows: [['Roll', 'Name', 'Room', 'Block', 'Seat', 'Seated batch', 'Register batch', 'Published']]
        .concat(c.map((r) => [r.roll, r.name, r.room, r.block, r.seat, r.cohort, batch[r.roll] || '', r.published])) },
      { name: 'Blocks', rows: [['Room', 'Block', 'Batch', 'Students', 'Seats', 'Free']].concat(Object.keys(rb).sort(natural).flatMap((room) =>
        Object.keys(rb[room]).sort(natural).map((b) => { const x = rb[room][b]; return [room, b, x.cohort, x.n, x.seats || '', x.seats ? x.seats - x.n : '']; }))) },
    ];
    (seating.exams || []).forEach((e) => sheets.push({ name: e.exam, rows: [['Roll', 'Name', 'Room', 'Block', 'Seat', 'When']]
      .concat(e.rows.slice().sort((a, b) => natural(a.room, b.room) || natural(a.block, b.block) || natural(a.seat, b.seat)).map((r) => [r.roll, r.name, r.room, r.block, r.seat, e.when])) }));
    sheets.push({ name: 'Moves', rows: [['Time', 'Roll', 'Name', 'From', 'To', 'Reason', 'By', 'Mailed', 'Applied on dashboard']]
      .concat((seating.moves || []).map((m) => [m.time, m.roll, m.name, m.from, m.to, m.note, m.by, m.mailed, m.applied])) });
    sheets.push({ name: 'TA duty', rows: [['Kind', 'Exam', 'When', 'Roll', 'Name', 'Duty', 'Room', 'Block or day', 'Detail']]
      .concat((duty.items || []).map((d) => [d.kind, d.exam, d.when, d.roll, d.name, d.duty, d.room, d.block, d.detail])) });
    sheets.push(about('Seating'));
    await saveWorkbook(course + '_Seating_' + fileDate() + '.xlsx', sheets);
  }

  async function activityWorkbook() {
    const [a] = await Promise.all([DD.api('/api/admin/audit'), loadNotices()]);
    await saveWorkbook(course + '_Activity_' + fileDate() + '.xlsx', [
      { name: 'Activity', rows: [['Time', 'Who', 'Action', 'Detail']].concat((a.items || []).map((x) => [x.time, x.who, x.action, x.detail])) },
      { name: 'Notice log', rows: [['Time', 'Roll', 'Kind', 'Level', 'Subject', 'Status', 'By']].concat(notices.map((n) => [n.time, n.roll, n.kind, n.level, n.subject, n.status, n.by])) },
      about('Activity'),
    ]);
  }

  // ───────── Attendance report (print or save as PDF) ─────────
  function printReport() {
    if (!reg) return;
    const t = reg.threshold, S = reg.students;
    const d = S.filter((s) => s.percent !== null);
    const below = d.filter((s) => s.below).sort((a, b) => a.percent - b.percent || b.absent - a.absent);
    const heldAny = reg.classes.map((c, i) => reg.batches.some((b) => reg.held[b][i]));
    const heldN = heldAny.filter(Boolean).length;
    const last = reg.classes[heldAny.lastIndexOf(true)];
    const avg = mean(d.map((s) => s.percent));
    const turn = reg.classes.map((c, i) => {
      if (!heldAny[i]) return null;
      let y = 0, n = 0;
      S.forEach((s) => { if (s.marks[i] === 'Y') y++; else if (s.marks[i] === 'N' || s.marks[i] === 'L') n++; });
      return { c, y, n, p: y + n ? Math.round(y / (y + n) * 1000) / 10 : null };
    });
    const held = turn.filter(Boolean);
    // Observations: read off the figures, never written by hand.
    const obs = [];
    if (reg.batches.length > 1) {
      const a = reg.batches.map((b) => ({ b, m: mean(d.filter((s) => s.batch === b).map((s) => s.percent)) })).sort((x, y) => y.m - x.m);
      obs.push(a[0].b + ' averages ' + pct(a[0].m) + ', ' + a[a.length - 1].b + ' ' + pct(a[a.length - 1].m) + ' (a gap of ' + Math.round((a[0].m - a[a.length - 1].m) * 10) / 10 + ' points).');
    }
    obs.push(below.length + ' of ' + d.length + ' students (' + Math.round(below.length / Math.max(1, d.length) * 100) + '%) are below ' + t + '%; ' +
      below.filter((s) => !s.canReach).length + ' of them can no longer reach it even by attending every remaining class.');
    const lowC = held.slice().sort((a, b) => a.p - b.p)[0];
    if (lowC) obs.push('Lowest turnout: ' + lowC.c.label + (lowC.c.date ? ' (' + lowC.c.date + ')' : '') + ' at ' + lowC.p + '%.');
    if (held.length >= 8) {
      const first = mean(held.slice(0, 4).map((x) => x.p)), lastF = mean(held.slice(-4).map((x) => x.p));
      obs.push('Turnout over the last four classes averages ' + pct(lastF) + ', against ' + pct(first) + ' over the first four (' + (lastF >= first ? 'up ' : 'down ') + Math.abs(Math.round((lastF - first) * 10) / 10) + ' points).');
    }
    const under = held.filter((x) => x.p !== null && x.p < t).length;
    obs.push(under + ' of ' + held.length + ' classes had turnout under ' + t + '%.');
    const ex = S.reduce((a, s) => a + s.excused, 0);
    if (ex) obs.push(ex + ' excused absences are recorded; they count neither for nor against a student.');
    const notHeld = reg.classes.length - heldN;

    const tile = (l, v, sub) => '<div class="rp-tile"><span>' + DD.esc(l) + '</span><b>' + DD.esc(String(v)) + '</b>' + (sub ? '<small>' + DD.esc(sub) + '</small>' : '') + '</div>';
    const bar = (p, warn) => '<span class="rp-bar"><i style="width:' + Math.max(0, Math.min(100, p || 0)) + '%"' + (warn ? ' class="warn"' : '') + '></i></span>';
    const bands = [['90% and above', (p) => p >= 90], [t + '% to 90%', (p) => p >= t && p < 90], ['60% to ' + t + '%', (p) => p >= 60 && p < t], ['Below 60%', (p) => p < 60]];
    $('#reportOut').innerHTML =
      '<section class="rp-page"><header class="rp-head"><b>' + DD.esc(course) + ' · Attendance report</b><span>Up to ' + DD.esc(last ? last.label + (last.date ? ' (' + last.date + ')' : '') : '-') +
        ' · built ' + DD.esc(stamp()) + '</span></header>' +
      '<div class="rp-tiles">' + tile('Students', S.length, reg.batches.join(', ')) + tile('Classes held', heldN, notHeld + ' still to come') +
        tile('Average attendance', pct(avg), 'requirement ' + t + '%') + tile('Below ' + t + '%', below.length, below.filter((s) => !s.canReach).length + ' cannot reach it') + '</div>' +
      '<h3>Observations</h3><ul class="rp-obs">' + obs.map((o) => '<li>' + DD.esc(o) + '</li>').join('') + '</ul>' +
      '<h3>Batch comparison</h3><table class="rp-t"><thead><tr><th>Batch</th><th>Students</th><th>Classes held</th><th>Average</th><th>Below ' + t + '%</th><th>Cannot reach</th></tr></thead><tbody>' +
        reg.batches.map((b) => { const xs = S.filter((s) => s.batch === b), dd = xs.filter((s) => s.percent !== null), lo = dd.filter((s) => s.below);
          return '<tr><td>' + DD.esc(b) + '</td><td>' + xs.length + '</td><td>' + reg.held[b].filter(Boolean).length + '</td><td>' + pct(mean(dd.map((s) => s.percent))) + '</td><td>' + lo.length + '</td><td>' + lo.filter((s) => !s.canReach).length + '</td></tr>'; }).join('') +
        '</tbody></table>' +
      '<h3>Attendance bands</h3><table class="rp-t"><tbody>' + bands.map(([l, f]) => { const n = d.filter((s) => f(s.percent)).length, p = d.length ? n / d.length * 100 : 0;
          return '<tr><td>' + DD.esc(l) + '</td><td class="rp-w">' + bar(p) + '</td><td>' + n + '</td><td>' + Math.round(p) + '%</td></tr>'; }).join('') + '</tbody></table></section>' +
      '<section class="rp-page"><h3>Class by class</h3><p class="rp-note">Share present (Y out of Y + N). Amber: under ' + t + '%.</p><table class="rp-t"><thead><tr><th>Class</th><th>Date</th><th>Present</th><th>Absent</th><th class="rp-w">Turnout</th><th>%</th></tr></thead><tbody>' +
        turn.map((x, i) => (x ? '<tr><td>' + x.c.label + '</td><td>' + DD.esc(x.c.date) + '</td><td>' + x.y + '</td><td>' + x.n + '</td><td class="rp-w">' + bar(x.p, x.p < t) + '</td><td>' + pct(x.p) + '</td></tr>'
          : '<tr class="rp-dim"><td>' + reg.classes[i].label + '</td><td>' + DD.esc(reg.classes[i].date) + '</td><td colspan="4">not held yet</td></tr>')).join('') + '</tbody></table></section>' +
      '<section class="rp-page"><h3>Below ' + t + '% (' + below.length + ')</h3><p class="rp-note"><span class="rp-key amber"></span>can still reach ' + t + '%: attend the stated number of classes in a row. ' +
        '<span class="rp-key purple"></span>cannot reach ' + t + '% even by attending every remaining class: the best figure still open is shown.</p>' +
        '<table class="rp-t"><thead><tr><th>#</th><th>Roll</th><th>Name</th><th>Batch</th><th>P</th><th>A</th><th>E</th><th>%</th><th>Level</th><th>What it takes</th></tr></thead><tbody>' +
        below.map((s, i) => '<tr class="' + (s.canReach ? 'amber' : 'purple') + '"><td>' + (i + 1) + '</td><td class="mono">' + s.roll + '</td><td>' + DD.esc(s.name) + '</td><td>' + DD.esc(s.batch) + '</td><td>' + s.present + '</td><td>' + s.absent + (s.leave ? ' (' + s.leave + ' L)' : '') + '</td><td>' + s.excused +
          '</td><td><b>' + pct(s.percent) + '</b></td><td>' + (s.level || '') + '</td><td>' + (s.canReach ? 'attend next ' + s.toRecover : 'best ' + pct(s.best)) + '</td></tr>').join('') + '</tbody></table></section>' +
      '<section class="rp-page"><h3>Method</h3><ul class="rp-obs">' +
        '<li>Source: the class register (' + DD.esc((reg.source || []).join(', ')) + '), read live when this report was built.</li>' +
        '<li>Marks: Y present, N absent, L leave (not attended: counted with N, as in the register\'s own %), E excused (counted neither way), N/A not applicable (a late admission), blank not recorded.</li>' +
        '<li>Attendance % = Y ÷ (Y + N + L). A class counts as held for a batch once anyone in that batch has a Y, N, L or E in it.</li>' +
        '<li>Classes to recover: the fewest classes in a row that bring a student back to ' + t + '%, i.e. the smallest k with (Y + k) ÷ (Y + N + k) ≥ ' + t / 100 + '. At ' + t + '% every class missed costs three to make up.</li>' +
        '<li>Best possible %: (Y + R) ÷ (Y + N + R), where R is the number of classes still to be held for that batch.</li>' +
        '<li>Notice levels follow absences: ' + reg.levels.map((l) => l[1] + ' at ' + l[0]).join(', ') + '.</li>' +
        '<li>The same arithmetic decides which attendance notice a student is sent, so this report and the notices cannot disagree.</li></ul></section>';
    document.body.classList.add('printing-report');
    const done = () => { document.body.classList.remove('printing-report'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 50);
  }

  // ───────── Exam seating mail ─────────
  let emExam = null;
  async function openExamMail(e) {
    emExam = e;
    $('#examMailCard').hidden = false;
    $('#emExam').textContent = '· ' + e.exam;
    $('#emOut').innerHTML = '';
    $('#emGroups').innerHTML = '<p class="muted">Loading…</p>';
    $('#examMailCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    try {
      const r = await DD.api('/api/admin/exam-mail/preview', { exam: e.exam, studentsIn: 'to' });
      $('#emGroups').innerHTML = '<div class="tablewrap"><table class="dtable"><thead><tr><th><input type="checkbox" id="emAll" checked aria-label="Select all"></th><th>Mail for</th><th class="num">Students</th><th class="num">TAs in Bcc</th><th class="num">Copies</th><th>Already mailed</th></tr></thead><tbody>' +
        r.items.map((g) => '<tr><td><input type="checkbox" class="emPick" value="' + DD.esc(g.key) + '"' + (g.already >= g.students ? '' : ' checked') + '></td><td><b>' + DD.esc(g.where) + '</b></td><td class="num">' + g.students +
          '</td><td class="num">' + g.tas + '</td><td class="num">' + g.messages + '</td><td>' + (g.already ? (g.already >= g.students ? '<span class="tag">all ' + g.already + '</span>' : '<span class="tag warn">' + g.already + ' of ' + g.students + '</span>') : '<span class="muted">no</span>') + '</td></tr>').join('') +
        '</tbody></table></div><p class="small muted">' + r.items.length + ' mails. "Copies": a block of more than about 45 goes out as several identical mails, since each mail can reach at most 50 people. Daily allowance left: ' + r.quota + ' recipients.' +
        (r.items.some((g) => g.tas) ? '' : ' No TA postings for this exam are in the TA duty tab, so no TA is in Bcc.') + '</p>';
      $('#emAll').addEventListener('change', (ev) => document.querySelectorAll('.emPick').forEach((x) => { x.checked = ev.target.checked; }));
    } catch (err) {
      $('#emGroups').innerHTML = '<p class="err">' + DD.esc(err.message) + '</p>';
    }
  }

  async function examMail(mode) {
    if (!emExam) return;
    const groups = [...document.querySelectorAll('.emPick:checked')].map((x) => x.value);
    if (!groups.length) return DD.toast('Select at least one block.', 'error');
    const body = { exam: emExam.exam, groups, studentsIn: (document.querySelector('input[name=emIn]:checked') || {}).value, withSeats: $('#emSeats').checked };
    if (mode === 'send' && !confirm('Send ' + groups.length + ' exam seating mail' + (groups.length === 1 ? '' : 's') + ' for ' + emExam.exam + ' from your account? This cannot be undone.')) return;
    const btn = mode === 'send' ? $('#emSend') : $('#emPreview');
    DD.busy(btn, true, mode === 'send' ? 'Sending…' : 'Composing…');
    try {
      const out = [];
      const chunk = mode === 'send' ? 4 : groups.length;
      for (let i = 0; i < groups.length; i += chunk) {
        if (mode === 'send') $('#emInfo').textContent = 'Sending ' + (i + 1) + '–' + Math.min(groups.length, i + chunk) + ' of ' + groups.length + '…';
        const r = await DD.api('/api/admin/exam-mail/' + mode, Object.assign({}, body, { groups: groups.slice(i, i + chunk) }));
        out.push(...r.items);
      }
      $('#emInfo').textContent = '';
      if (mode === 'preview') {
        const m = out[0];
        $('#emOut').innerHTML = '<div class="mailprev"><div class="small muted">' + m.students + ' students in ' + (body.studentsIn === 'bcc' ? 'Bcc' : 'To') + ' · instructors in Cc · ' + m.tas + ' TAs in Bcc</div><b>' +
          DD.esc(m.subject) + '</b><pre>' + DD.esc(m.body) + '</pre></div><p class="small muted">The first of ' + out.length + '; the others differ only in room and block' + (body.withSeats ? ' and the seat list' : '') + '.</p>';
      } else {
        const bad = out.filter((x) => x.status !== 'sent');
        DD.toast(out.length - bad.length + ' of ' + out.length + ' mails sent.', bad.length ? 'error' : undefined);
        if (bad.length) alert('Not fully sent:\n' + bad.map((x) => x.where + ': ' + x.status).join('\n'));
        openExamMail(emExam);
      }
    } catch (err) {
      DD.toast(err.message, 'error');
    } finally {
      DD.busy(btn, false);
    }
  }

  // ───────── Mark queries ─────────
  let mq = [];
  let ev = { count: 0, tas: [], staff: [] };
  async function openQueries() {
    $('#mqFilter').addEventListener('change', renderQueries);
    $('#mqRefresh').addEventListener('click', loadQueries);
    $('#mqNotifyAll').addEventListener('click', () => {
      const ids = mq.filter(unmailed).map((q) => q.id);
      if (!ids.length) return;
      if (!confirm('Email ' + ids.length + ' student' + (ids.length === 1 ? '' : 's') + ' that their query is resolved, with the note?\n\nEach is sent once; they are marked as emailed.')) return;
      notifyQueries(ids, false, $('#mqNotifyAll'));
    });
    $('#evFile').addEventListener('change', uploadEvaluators);
    await loadEvaluators();
    await loadQueries();
  }
  async function loadEvaluators() {
    try { ev = await DD.api('/api/admin/evaluators'); } catch (e) { $('#evStatus').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>'; return; }
    renderEvaluators();
  }
  function renderEvaluators() {
    if (!ev.count) { $('#evStatus').innerHTML = '<p class="muted">No evaluation plan uploaded yet.</p>'; return; }
    const missing = ev.tas.filter((t) => !t.email);
    $('#evStatus').innerHTML = '<p><b>' + ev.count + '</b> students, <b>' + ev.tas.length + '</b> evaluators.' +
      (missing.length ? ' <span class="tag warn">Not in the Staff sheet: ' + DD.esc(missing.map((t) => t.name).join(', ')) + '</span>' : ' <span class="tag">All evaluators are in the Staff sheet</span>') + '</p>' +
      '<div class="tablewrap"><table class="dtable"><thead><tr><th>Evaluator</th><th>Email</th><th class="num">Students</th></tr></thead><tbody>' +
      ev.tas.map((t) => '<tr><td>' + DD.esc(t.name) + '</td><td>' + (t.email ? DD.esc(t.email) : '<span class="muted">not in Staff sheet</span>') + '</td><td class="num">' + t.students + '</td></tr>').join('') +
      '</tbody></table></div>';
  }
  /** Minimal CSV reader: quoted fields, commas and newlines inside quotes. */
  function parseCsv(text) {
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; continue; }
      if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += c;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  async function uploadEvaluators(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const grid = parseCsv(await file.text());
    const hi = grid.findIndex((r) => r.some((c) => /roll/i.test(c)));
    if (hi < 0) { DD.toast('No "Roll no." column found in that file.', 'error'); return; }
    const h = grid[hi].map((c) => c.trim());
    const col = (re) => h.findIndex((c) => re.test(c));
    const c = { roll: col(/roll/i), name: col(/name/i), batch: col(/batch|medium/i), a1: col(/assignment\W*1\b.*ta|a1.*ta/i), a23: col(/assignment\W*2.*ta|a2.*ta/i) };
    if (c.a1 < 0 && c.a23 < 0) { DD.toast('No "Assignment-1 TA" or "Assignment-2 & 3 TA" column found.', 'error'); return; }
    const rows = grid.slice(hi + 1).map((r) => ({ roll: (r[c.roll] || '').trim(), name: c.name >= 0 ? r[c.name] : '', batch: c.batch >= 0 ? r[c.batch] : '',
      a1: c.a1 >= 0 ? (r[c.a1] || '').trim() : '', a23: c.a23 >= 0 ? (r[c.a23] || '').trim() : '' })).filter((r) => r.roll && (r.a1 || r.a23));
    if (!confirm('Replace the evaluator list with ' + rows.length + ' students from ' + file.name + '? Only the TA columns are kept; any marks in the file are ignored.')) return;
    try {
      ev = await DD.api('/api/admin/evaluators', { rows });
      renderEvaluators();
      DD.toast('Saved ' + ev.count + ' students.');
      renderQueries();
      loadQueries();
    } catch (err) { DD.toast(err.message, 'error'); }
  }
  async function loadQueries() {
    try {
      mq = (await DD.api('/api/admin/mark-queries')).items || [];
      renderQueries();
    } catch (e) {
      $('#mqList').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
    }
  }
  function staffName(email) {
    const st = (ev.staff || []).find((x) => x.email === String(email || '').toLowerCase());
    return st ? st.name : String(email || '').split('@')[0];
  }
  function taOptions(q) {
    const pick = q.assignedTo || (q.suggested && q.suggested.email) || '';
    const list = (ev.staff || []).slice().sort((a, b) => a.name.localeCompare(b.name));
    return '<option value="">Choose…</option>' + list.map((x) => '<option value="' + DD.esc(x.email) + '"' + (x.email === pick ? ' selected' : '') + '>' +
      DD.esc(x.name) + (q.suggested && q.suggested.email === x.email ? ' (evaluated it)' : '') + '</option>').join('');
  }
  const NO_MAIL = 'Not emailed';   // matches NO_MAIL_ in WebApi.gs
  function unmailed(q) { return q.status === 'Resolved' && !q.notifiedAt; }
  async function notifyQueries(ids, again, btn) {
    DD.busy(btn, true, 'Sending…');
    try {
      const r = await DD.api('/api/admin/mark-queries', { notify: true, ids, again });
      mq = r.items || mq;
      DD.busy(btn, false);
      renderQueries();
      DD.toast(r.sent + ' student' + (r.sent === 1 ? '' : 's') + ' emailed.' + (r.skipped ? ' ' + r.skipped + ' skipped (already emailed or not resolved).' : '') +
        (r.failed && r.failed.length ? ' Failed: ' + r.failed.join(', ') : ''), r.failed && r.failed.length ? 'error' : undefined);
    } catch (e) {
      DD.toast(e.message, 'error');
      DD.busy(btn, false);
    }
  }
  function mqBadge() {
    const n = mq.filter((q) => q.status !== 'Resolved').length;
    $('#mqCount').textContent = n;
    $('#mqCount').hidden = !n;
  }
  function renderQueries() {
    mqBadge();
    const f = $('#mqFilter').value;
    const pend = mq.filter(unmailed).length;
    const opts = $('#mqFilter').options;
    opts[0].textContent = 'Open (' + mq.filter((q) => q.status !== 'Resolved').length + ')';
    opts[1].textContent = 'Resolved (' + mq.filter((q) => q.status === 'Resolved').length + ')';
    opts[2].textContent = 'Resolved, student not emailed (' + pend + ')';
    opts[3].textContent = 'All (' + mq.length + ')';
    $('#mqNotifyAll').hidden = !pend;
    $('#mqNotifyAll').textContent = 'Email resolved students (' + pend + ')';
    const list = f === 'all' ? mq : f === 'resolved' ? mq.filter((q) => q.status === 'Resolved')
      : f === 'unmailed' ? mq.filter(unmailed) : mq.filter((q) => q.status !== 'Resolved');
    $('#mqList').innerHTML = list.length ? list.map((q) =>
      '<div class="mq-row' + (q.status === 'Resolved' ? ' done' : '') + '"><div class="mq-head"><b>' + DD.esc(q.assessment) + ': ' + DD.esc(q.mark) + '</b>' +
      '<span>' + rollLink(q.roll) + ' ' + DD.esc(q.name) + (q.batch ? ' · ' + DD.esc(q.batch) : '') + '</span>' +
      '<span class="small muted">' + DD.esc(q.id + ' · ' + q.time) + '</span>' +
      '<span class="tag ' + (q.status === 'Resolved' ? '' : 'warn') + '">' + DD.esc(q.status) + '</span></div>' +
      '<p class="mq-comment">' + DD.esc(q.comment) + '</p>' +
      (q.status === 'Resolved' ? '<p class="small muted">Resolved by ' + DD.esc(staffName(q.resolvedBy)) + ' on ' + DD.esc(q.resolvedAt) + (q.note ? ': ' + DD.esc(q.note) : '') + '</p>' +
        '<p class="small">' + (q.notifiedAt === NO_MAIL ? '<span class="tag">Resolved without email</span>'
          : q.notifiedAt ? '<span class="tag">Student emailed</span> <span class="muted">' + DD.esc(q.notifiedAt) + ' by ' + DD.esc(staffName(q.notifiedBy)) + '</span>'
          : '<span class="tag warn">Student not emailed yet</span>') +
        ' <button class="btn sm admin-only" type="button" data-notify="' + DD.esc(q.id) + '"' +
        (q.notifiedAt === NO_MAIL ? ' data-again="1" data-nomail="1">Email anyway' : q.notifiedAt ? ' data-again="1">Email again' : '>Email resolution') + '</button></p>' : '') +
      (q.assignedTo ? '<p class="small"><span class="tag">With ' + DD.esc(staffName(q.assignedTo)) + '</span> <span class="muted">since ' + DD.esc(q.assignedAt) + '</span></p>' : '') +
      (q.status !== 'Resolved' && /assign/i.test(q.assessment) ? '<div class="mq-do admin-only"><label class="small muted">Evaluator</label><select data-ta="' + DD.esc(q.id) + '">' + taOptions(q) + '</select>' +
        '<button class="btn sm" type="button" data-transfer="' + DD.esc(q.id) + '">' + (q.assignedTo ? 'Transfer again' : 'Transfer to TA') + '</button>' +
        (q.suggested && !q.suggested.email ? '<span class="small muted">' + DD.esc(q.suggested.name) + ' is not in the Staff sheet</span>' : '') + '</div>' : '') +
      '<div class="mq-do admin-only"><input type="text" maxlength="500" placeholder="Note for the student, e.g. Corrected to 8 / 10" value="' + DD.esc(q.note || '') + '">' +
      (q.status === 'Resolved' ? '<button class="btn sm" type="button" data-mq="' + DD.esc(q.id) + '" data-st="Open">Reopen</button>'
        : '<button class="btn primary sm" type="button" data-mq="' + DD.esc(q.id) + '" data-st="Resolved">Resolve &amp; email student</button>' +
          '<button class="btn sm" type="button" data-mq="' + DD.esc(q.id) + '" data-st="Resolved" data-silent="1">Resolve, no email</button>') +
      (q.status === 'Resolved' ? '' : '<a class="btn sm" href="mailto:' + DD.esc(DD.emailOf(q.roll)) + '?subject=' + encodeURIComponent('Your query about ' + q.assessment + ' (' + q.id + ')') + '">Email student</a>') + '</div></div>').join('')
      : '<p class="muted">' + ({ all: 'No mark queries yet.', resolved: 'No resolved queries yet.', unmailed: 'Every resolved student has been emailed.' }[f] || 'No open mark queries.') + '</p>';
    $('#mqList').querySelectorAll('[data-notify]').forEach((btn) => btn.addEventListener('click', () => {
      if (btn.dataset.again && !btn.dataset.nomail && !confirm('This student was already emailed. Send the resolution mail again?')) return;
      notifyQueries([btn.dataset.notify], !!btn.dataset.again, btn);
    }));
    $('#mqList').querySelectorAll('[data-transfer]').forEach((btn) => btn.addEventListener('click', async () => {
      const email = $('#mqList').querySelector('select[data-ta="' + btn.dataset.transfer + '"]').value;
      if (!email) { DD.toast('Choose a TA first.', 'error'); return; }
      DD.busy(btn, true, 'Sending…');
      try {
        mq = (await DD.api('/api/admin/mark-queries', { id: btn.dataset.transfer, assign: true, email })).items || [];
        renderQueries();
        DD.toast('Passed to ' + staffName(email) + '. They have been emailed and can resolve it from the TA dashboard.');
      } catch (e) {
        DD.toast(e.message, 'error');
        DD.busy(btn, false);
      }
    }));
    $('#mqList').querySelectorAll('[data-mq]').forEach((btn) => btn.addEventListener('click', async () => {
      const note = btn.parentElement.querySelector('input').value.trim();
      DD.busy(btn, true, 'Saving…');
      try {
        mq = (await DD.api('/api/admin/mark-queries', { id: btn.dataset.mq, status: btn.dataset.st, note, silent: !!btn.dataset.silent })).items || [];
        renderQueries();
        const done = mq.find((x) => x.id === btn.dataset.mq);
        DD.toast(btn.dataset.st !== 'Resolved' ? 'Reopened.' : btn.dataset.silent ? 'Marked resolved. No email sent.' : done && done.notifiedAt ? 'Marked resolved and the student emailed.'
          : 'Marked resolved, but the email to the student failed. Use Email resolution to retry.', done && !done.notifiedAt && btn.dataset.st === 'Resolved' ? 'error' : undefined);
      } catch (e) {
        DD.toast(e.message, 'error');
        DD.busy(btn, false);
      }
    }));
  }

  // ───────── Share the portal: QR code ─────────
  async function openShare() {
    $('#qrUrl').value = location.origin + '/';
    $('#qrTitle').value = course + ' Course Portal';
    $('#qrNote').value = 'Scan to see your marks, attendance and seat, and to ask doubts. Sign in with your institute account.';
    try {
      if (!window.QRCode) await DD.loadScript('https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js');
    } catch {
      $('#qrBox').innerHTML = '<p class="err small">Could not load the QR code maker. Check the connection and open this page again.</p>';
      return;
    }
    ['#qrUrl', '#qrTitle', '#qrNote'].forEach((id) => $(id).addEventListener('input', drawQr));
    $('#qrPrint').addEventListener('click', printQr);
    $('#qrPng').addEventListener('click', () => {
      const src = qrImage(1024);
      if (!src) return;
      const a = document.createElement('a');
      a.href = src;
      a.download = course + '_portal_QR.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    $('#qrCopy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('#qrUrl').value.trim()); DD.toast('Link copied.'); } catch { DD.toast('Copy failed: select the link and copy it.', 'error'); }
    });
    drawQr();
  }

  /** A PNG data URL of the code at the given pixel size, with a white quiet zone (high error correction). */
  function qrImage(px) {
    const url = $('#qrUrl').value.trim();
    if (!url) return '';
    const tmp = document.createElement('div');
    new QRCode(tmp, { text: url, width: px, height: px, correctLevel: QRCode.CorrectLevel.H, colorDark: '#000000', colorLight: '#ffffff' });
    const c = tmp.querySelector('canvas');
    const pad = Math.round(px * 0.06);
    const out = document.createElement('canvas');
    out.width = out.height = px + pad * 2;
    const g = out.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(c, pad, pad);
    return out.toDataURL('image/png');
  }

  function drawQr() {
    const src = qrImage(320);
    $('#qrBox').innerHTML = src ? '<img src="' + src + '" alt="QR code for ' + DD.esc($('#qrUrl').value.trim()) + '">' : '<p class="muted small">Enter a link.</p>';
  }

  function printQr() {
    const src = qrImage(1200);
    if (!src) return;
    const url = $('#qrUrl').value.trim();
    $('#qrPoster').innerHTML = '<div class="qp-head"><div class="qp-inst">' + DD.esc((AdminSetup.info && AdminSetup.info().institute) || '') + '</div><h1>' + DD.esc($('#qrTitle').value.trim()) + '</h1></div>' +
      '<img class="qp-code" src="' + src + '" alt="">' +
      '<p class="qp-note">' + DD.esc($('#qrNote').value.trim()) + '</p>' +
      '<p class="qp-url">' + DD.esc(url.replace(/^https?:\/\//, '').replace(/\/$/, '')) + '</p>';
    document.body.classList.add('printing-qr');
    const done = () => { document.body.classList.remove('printing-qr'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    // The poster image must be decoded before the print preview is taken.
    const img = $('#qrPoster img');
    (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; })).then(() => setTimeout(() => window.print(), 60));
  }

  // ───────── Health and activity ─────────
  let audit = [];
  let gradeRolls = null;
  async function openHealth() {
    $('#healthRun').addEventListener('click', () => runHealth(true));
    $('#auditSearch').addEventListener('input', renderAudit);
    $('#auditXlsx').addEventListener('click', (e) => withBusy(e.target, activityWorkbook));
    $('#auditClear').addEventListener('click', async (e) => {
      if (!confirm('Clear the activity list? Every entry is moved to the "Audit archive" tab of the portal sheet, so nothing is lost; this list starts empty.')) return;
      const btn = e.currentTarget;
      DD.busy(btn, true, 'Clearing…');
      try {
        audit = (await DD.api('/api/admin/audit/clear', {})).items || [];
        renderAudit();
        DD.toast('Activity cleared. The old entries are in the Audit archive tab.');
      } catch (err) {
        DD.toast(err.message, 'error');
      } finally {
        DD.busy(btn, false);
      }
    });
    await runHealth();
  }

  async function runHealth(fresh) {
    const btn = $('#healthRun');
    DD.busy(btn, true, 'Checking…');
    try {
      // Opening the tab uses the register cached for two minutes; "Check again" reads it fresh.
      const [, , , a, gm] = await Promise.all([fresh === true || !reg ? loadRegister(fresh === true) : reg, loadSeating(), loadNotices(), DD.api('/api/admin/audit'),
        DD.api('/api/admin/marks').catch(() => null)]);
      audit = a.items || [];
      gradeRolls = gm ? gm.rolls : null;
      renderHealth();
      renderAudit();
    } catch (e) {
      $('#healthBox').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
    } finally {
      DD.busy(btn, false);
    }
  }

  function renderHealth() {
    const out = [];
    const add = (state, title, detail, list) => out.push({ state, title, detail, list: list || [] });
    const rolls = (xs) => xs.slice(0, 12).join(', ') + (xs.length > 12 ? ' … (' + xs.length + ')' : '');
    const c = seating.classroom || [];
    const seat = {};
    c.forEach((r) => { seat[r.roll] = r; });
    const onReg = new Set(reg.allStudents.map((s) => s.roll));

    (reg.duplicates || []).length ? add('fail', 'Roll numbers on two batch sheets', 'Each student should be on one batch sheet of the register.', reg.duplicates)
      : add('ok', 'Every student is on one batch sheet', reg.students.length + ' students on ' + (reg.source || []).join(', ') + '.');

    const SYNCED = (seating.moves || []).some((m) => m.applied);
    if (!c.length) add('warn', 'No classroom seating published', 'Publish it on Seating › Publish from a CSV, or with a publishing token.');
    else {
      const noBlock = reg.students.filter((s) => !seat[s.roll]).map((s) => s.roll);
      noBlock.length ? add('fail', noBlock.length + ' on the register with no classroom block', 'They see no block on the portal and are missing from block signature sheets.', noBlock)
        : add('ok', 'Everyone on the register has a block', c.length + ' students seated.');
      const extra = c.filter((r) => !onReg.has(r.roll)).map((r) => r.roll);
      extra.length ? add('warn', extra.length + ' seated but not on the register', 'Left the course, or not added to the register yet.', extra)
        : add('ok', 'Everyone seated is on the register', '');
      const mismatch = reg.students.filter((s) => seat[s.roll] && seat[s.roll].cohort && seat[s.roll].cohort.toLowerCase() !== String(s.batch).toLowerCase());
      mismatch.length ? add('fail', mismatch.length + ' sit in one batch and are marked in the other', 'The register sheet and the room disagree. Move the register row, or move the student.',
        mismatch.map((s) => s.roll + ' (register ' + s.batch + ', seated ' + seat[s.roll].cohort + ')'))
        : add('ok', 'Register batch matches the room for everyone', '');
      const rb = roomBlocks();
      const over = [];
      Object.keys(rb).forEach((room) => Object.keys(rb[room]).forEach((b) => { const x = rb[room][b]; if (x.seats && x.n > x.seats) over.push(room + ' ' + b + ' (' + x.n + ' of ' + x.seats + ')'); }));
      over.length ? add('warn', 'Blocks over capacity', '', over) : add('ok', 'No block is over capacity', '');
      const noSeat = c.filter((r) => !r.seat).map((r) => r.roll);
      if (SYNCED && noSeat.length) add('warn', noSeat.length + ' moved on the portal, seat not given yet', 'Apply the moves in your seating tool, then publish classroom blocks again.', noSeat);
    }
    // A seating tool that reads the Seat moves tab marks each move Applied; without one there is nothing to check.
    if (SYNCED) {
      const pending = (seating.moves || []).filter((m) => !m.applied);
      pending.length ? add('warn', pending.length + ' portal moves not applied in your seating tool', 'Until they are, its seating files and printed block sheets still have the old blocks.', pending.map((m) => m.roll + ' → ' + m.to))
        : add('ok', 'Every portal move is applied in your seating tool', '');
      const failedMoves = (seating.moves || []).filter((m) => /^not applied/.test(m.applied || ''));
      if (failedMoves.length) add('fail', 'Moves the seating tool could not apply', '', failedMoves.map((m) => m.roll + ': ' + m.applied));
    }

    const gaps = [];
    reg.batches.forEach((b) => {
      const idx = reg.held[b].map((h, i) => (h ? i : -1)).filter((i) => i >= 0);
      reg.students.filter((s) => s.batch === b).forEach((s) => idx.forEach((i) => { if (s.marks[i] === '.') gaps.push(s.roll + ' ' + reg.classes[i].label); }));
    });
    gaps.length ? add('warn', gaps.length + ' blank marks in classes already held', 'Nobody recorded Y, N or E. Fill them in, or mark N/A for a late joiner.', gaps)
      : add('ok', 'No blank marks in classes held', '');

    (seating.exams || []).forEach((e) => {
      const has = new Set(e.rows.map((r) => r.roll));
      const miss = reg.students.filter((s) => !has.has(s.roll)).map((s) => s.roll);
      miss.length ? add('warn', e.exam + ': ' + miss.length + ' registered students have no exam seat', '', miss) : add('ok', e.exam + ': every registered student has a seat', '');
    });

    if (gradeRolls) {
      const g = new Set(gradeRolls);
      const noMarks = reg.students.filter((x) => !g.has(x.roll)).map((x) => x.roll);
      const notReg = gradeRolls.filter((r) => !onReg.has(r));
      noMarks.length ? add('warn', noMarks.length + ' on the register but not on the grade sheet', 'They see "not on the grade sheet" on their Marks tab.', noMarks)
        : add('ok', 'Everyone on the register is on the grade sheet', '');
      if (notReg.length) add('warn', notReg.length + ' on the grade sheet but not on the register', '', notReg);
    }
    const dueN = reg.students.filter((s) => s.below && s.level && RANK[s.level] > RANK[lastNotice(s.roll).level]).length;
    dueN ? add('warn', dueN + ' students due an attendance notice', 'See Attendance › Attendance notices.') : add('ok', 'No attendance notice is due', '');
    const failedMail = notices.filter((n) => /^failed/.test(n.status));
    if (failedMail.length) add('fail', failedMail.length + ' mails failed to send', '', failedMail.map((n) => n.roll + ' ' + n.kind + ': ' + n.status));

    const order = { fail: 0, warn: 1, ok: 2 };
    out.sort((a, b) => order[a.state] - order[b.state]);
    const n = (k) => out.filter((x) => x.state === k).length;
    $('#healthBox').innerHTML = '<p class="small muted">' + out.length + ' checks · ' + n('ok') + ' ok · ' + n('warn') + ' to look at · ' + n('fail') + ' wrong</p>' +
      out.map((x) => '<div class="hc ' + x.state + '"><span class="hc-ico" aria-hidden="true">' + ({ ok: '✓', warn: '!', fail: '✕' })[x.state] + '</span><div><b>' + DD.esc(x.title) + '</b>' +
        (x.detail ? '<div class="small muted">' + DD.esc(x.detail) + '</div>' : '') + (x.list.length ? '<div class="small mono hc-list">' + DD.esc(rolls(x.list)) + '</div>' : '') + '</div></div>').join('');
  }

  function renderAudit() {
    const q = ($('#auditSearch').value || '').trim().toLowerCase();
    const rows = audit.filter((a) => !q || (a.time + ' ' + a.who + ' ' + a.action + ' ' + a.detail).toLowerCase().includes(q));
    $('#auditBox').innerHTML = rows.length ? '<div class="tablewrap"><table class="dtable"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody>' +
      rows.slice(0, 200).map((a) => '<tr><td class="mono">' + DD.esc(a.time) + '</td><td class="small">' + DD.esc(a.who) + '</td><td><b>' + DD.esc(a.action) + '</b></td><td class="small">' + DD.esc(a.detail) + '</td></tr>').join('') +
      '</tbody></table></div>' : '<p class="muted">' + (q ? 'Nothing matches.' : 'Nothing recorded yet.') + '</p>';
  }

  // ───────── Signature sheets ─────────
  async function openSignatures() {
    $('#sigDate').value = indiaParts(new Date().toISOString()).date;
    ['#sigGroup', '#sigExam', '#sigClass', '#sigDate', '#sigPct'].forEach((id) => $(id).addEventListener('change', () => {
      if (id === '#sigGroup' || id === '#sigExam') buildChoices();
      renderSheets();
    }));
    $('#sigClass').addEventListener('input', renderSheets);
    $('#sigPrint').addEventListener('click', () => {
      if (!$('#sigOut').children.length) return;
      window.print();
    });
    $('#sigOut').innerHTML = '<p class="muted">Loading the class register…</p>';
    try {
      await Promise.all([reg ? reg : loadRegister(false), seating ? seating : loadSeating().catch(() => null)]);
    } catch (e) {
      $('#sigOut').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
      return;
    }
    fillExams();
    buildChoices();
    renderSheets();
  }

  function fillExams() {
    const exams = (seating && seating.exams) || [];
    $('#sigExam').innerHTML = exams.map((e, i) => '<option value="' + i + '">' + DD.esc(e.exam + (e.when ? ' · ' + e.when : '')) + '</option>').join('');
  }

  const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

  /** [{ key, title, rows: [{ roll, name, extra }] }] for the chosen grouping. */
  function groups() {
    const by = $('#sigGroup').value;
    const byRoll = {};
    reg.students.forEach((s) => { byRoll[s.roll] = s; });
    if (by === 'batch') {
      return reg.batches.map((b) => ({ key: b, title: b + ' batch', rows: reg.students.filter((s) => s.batch === b) }));
    }
    const src = by === 'block' ? (seating && seating.classroom) || [] : (((seating && seating.exams) || [])[Number($('#sigExam').value)] || {}).rows || [];
    const out = {}, order = [];
    src.slice().sort((x, y) => natural(x.room, y.room) || natural(x.block, y.block) || natural(x.seat, y.seat)).forEach((r) => {
      const key = r.room + ' · ' + r.block;
      const blk = /^(row|block)\b/i.test(r.block) ? r.block : 'Block ' + r.block;
      if (!out[key]) { out[key] = { key, title: r.room + ', ' + blk, rows: [] }; order.push(key); }
      const s = byRoll[r.roll];
      out[key].rows.push(Object.assign({ roll: r.roll, name: r.name, percent: null, cohort: r.cohort }, s || {}, { seat: r.seat }));
    });
    return order.map((k) => out[k]);
  }

  let examHeading = '';
  function buildChoices() {
    const by = $('#sigGroup').value;
    $('#sigExamField').hidden = by !== 'exam';
    if (by === 'exam') {
      const e = ((seating && seating.exams) || [])[Number($('#sigExam').value)];
      if (e) $('#sigClass').value = e.exam;
    } else if (examHeading && $('#sigClass').value === examHeading) {
      $('#sigClass').value = ''; // leaving exam mode: drop the exam name, the class number stays optional
    }
    const e2 = by === 'exam' ? ((seating && seating.exams) || [])[Number($('#sigExam').value)] : null;
    examHeading = e2 ? e2.exam : '';
    const gs = groups();
    $('#sigWhich').innerHTML = gs.length
      ? gs.map((g, i) => '<label class="check inline"><input type="checkbox" value="' + i + '" checked> ' + DD.esc(g.title) + ' <span class="muted">(' + g.rows.length + ')</span></label>').join('')
      : '<span class="muted small">' + (by === 'batch' ? 'No students on the register.' : 'Nothing published yet: see the Seating tab.') + '</span>';
    $('#sigWhich').querySelectorAll('input').forEach((x) => x.addEventListener('change', renderSheets));
  }

  /** "English", "Hindi", or "English and Hindi" for a block or exam room holding both. */
  function batchOf(g) {
    const bs = [...new Set(g.rows.map((s) => s.batch || s.cohort).filter(Boolean))];
    return bs.length ? bs.join(' and ') : '-';
  }

  function renderSheets() {
    if (!reg) return;
    const gs = groups();
    const pick = [...$('#sigWhich').querySelectorAll('input:checked')].map((x) => gs[Number(x.value)]).filter(Boolean);
    const exam = $('#sigGroup').value === 'exam';
    const showPct = $('#sigPct').checked;
    const heading = $('#sigClass').value.trim();
    const by = $('#sigGroup').value;
    const d = $('#sigDate').value;
    const date = d ? new Date(d + 'T12:00:00' + DD.offset(d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const asOf = reg.classes[reg.lastHeld];
    let serial = 0;
    $('#sigOut').innerHTML = pick.map((g) => {
      if (!exam) serial = 0; // an exam numbers straight through every room; a class sheet starts at 1
      const cols = 4 + (showPct ? 1 : 0) + (exam ? 1 : 0);
      return '<section class="sig-sheet"><table class="sig-table"><thead>' +
        '<tr><th colspan="' + cols + '" class="sig-head"><div class="sig-title"><b>' + DD.esc(course) + '</b> · ' + (exam ? 'Exam Attendance Sheet' : 'Class Attendance Sheet') + '</div>' +
        '<div class="sig-meta">' + (by === 'batch' ? '' : '<span><b>' + DD.esc(g.title) + '</b></span>') +
        '<span>Batch: <b>' + DD.esc(batchOf(g)) + '</b></span>' +
        (heading ? '<span>' + (exam ? DD.esc(heading) : 'Class No.: <b>' + DD.esc(heading) + '</b>') + '</span>' : '') +
        '<span>Date: ' + (date ? DD.esc(date) : '______________') + '</span></div></th></tr>' +
        '<tr><th class="sn">#</th>' + (exam ? '<th class="seat">Seat</th>' : '') + '<th class="roll">Roll number</th><th>Name</th>' +
        (showPct ? '<th class="pct">Attendance' + (asOf ? '<small>to ' + DD.esc(asOf.label) + '</small>' : '') + '</th>' : '') + '<th class="sign">Signature</th></tr></thead><tbody>' +
        g.rows.map((s) => '<tr><td class="sn">' + (++serial) + '</td>' + (exam ? '<td class="seat">' + DD.esc(s.seat || '') + '</td>' : '') +
          '<td class="roll">' + DD.esc(s.roll) + '</td><td class="name">' + DD.esc(s.name || '') + '</td>' +
          (showPct ? '<td class="pct">' + (s.percent === null || s.percent === undefined ? '-' : Math.round(s.percent) + '%') + '</td>' : '') +
          '<td class="sign"></td></tr>').join('') +
        '</tbody></table><div class="sig-foot"><span>Students: ' + g.rows.length + '</span><span>Present: ________</span><span>Absent: ________</span>' +
        '<span>' + (exam ? 'Invigilator' : 'TA') + ': ____________________</span></div></section>';
    }).join('');
    const n = pick.reduce((a, g) => a + g.rows.length, 0);
    $('#sigCount').textContent = pick.length ? pick.length + ' sheet' + (pick.length === 1 ? '' : 's') + ', ' + n + ' students. Print at 100% on A4.' : '';
  }

  // ───────── Seating ─────────
  let upload = null;
  async function openSeating() {
    $('#seatKind').addEventListener('change', seatKind);
    $('#seatFile').addEventListener('change', readUpload);
    $('#seatRoom').addEventListener('input', previewUpload);
    $('#seatForm').addEventListener('submit', publishUpload);
    $('#seatXlsx').addEventListener('click', (e) => withBusy(e.target, seatingWorkbook));
    $('#emPreview').addEventListener('click', () => examMail('preview'));
    $('#emSend').addEventListener('click', () => examMail('send'));
    $('#emClose').addEventListener('click', () => { $('#examMailCard').hidden = true; });
    $('#moveWho').addEventListener('input', moveSync);
    $('#moveRoom').addEventListener('change', () => { moveBlocks(); moveSync(); });
    $('#moveBlock').addEventListener('change', moveSync);
    $('#moveForm').addEventListener('submit', doMove);
    seatKind();
    await refreshSeating();
  }

  function seatKind() {
    const exam = $('#seatKind').value === 'exam';
    $('#seatExamField').hidden = !exam;
    $('#seatWhenField').hidden = !exam;
    previewUpload();
  }

  async function refreshSeating() {
    try {
      await loadSeating();
      renderSeating();
    } catch (e) {
      $('#seatStatus').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
    }
  }

  function countBy(rows, f) {
    const m = {};
    rows.forEach((r) => { const k = f(r); m[k] = (m[k] || 0) + 1; });
    return Object.keys(m).sort(natural).map((k) => [k, m[k]]);
  }

  function renderSeating() {
    const c = seating.classroom || [];
    let html = '<h3 class="att-h">Classroom</h3>';
    if (!c.length) html += '<p class="muted">No classroom seating published yet.</p>';
    else {
      html += '<p class="small muted">' + c.length + ' students · published ' + DD.esc([...new Set(c.map((r) => r.published))].sort().pop() || '') + '</p>' +
        countBy(c, (r) => r.room).map(([room, n]) => '<div class="seatroom"><b>' + DD.esc(room) + '</b> <span class="muted">' + n + ' students</span><div class="chips">' +
          countBy(c.filter((r) => r.room === room), (r) => r.block).map(([bk, m]) => '<span class="blk">Block ' + DD.esc(bk) + ' · ' + m + '</span>').join('') + '</div></div>').join('');
      if (reg) {
        const seated = new Set(c.map((r) => r.roll));
        const missing = reg.students.filter((s) => !seated.has(s.roll));
        if (missing.length) html += '<p class="small warn-text">' + missing.length + ' students on the register have no classroom block: ' + DD.esc(missing.slice(0, 8).map((s) => s.roll).join(', ')) + (missing.length > 8 ? '…' : '') + '</p>';
      }
    }
    html += '<h3 class="att-h">Exams</h3>';
    const ex = seating.exams || [];
    if (!ex.length) html += '<p class="muted">No exam seats published yet.</p>';
    else {
      html += '<div class="tablewrap"><table class="dtable"><thead><tr><th>Exam</th><th>When</th><th class="num">Students</th><th>Rooms</th><th>Published</th><th></th></tr></thead><tbody>' +
        ex.map((e, i) => '<tr><td><b>' + DD.esc(e.exam) + '</b></td><td>' + DD.esc(e.when || '') + '</td><td class="num">' + e.rows.length + '</td><td>' +
          DD.esc(countBy(e.rows, (r) => r.room).map(([r, n]) => r + ' (' + n + ')').join(', ')) + '</td><td>' + DD.esc(e.published || '') +
          '</td><td class="nowrap"><button class="btn sm" type="button" data-mail="' + i + '">Mail students</button> <button class="btn sm admin-only" type="button" data-del="' + i + '">Remove</button></td></tr>').join('') + '</tbody></table></div>';
    }
    $('#seatStatus').innerHTML = html;
    renderMove();
    $('#seatStatus').querySelectorAll('[data-mail]').forEach((btn) => btn.addEventListener('click', () => openExamMail(ex[Number(btn.dataset.mail)])));
    $('#seatStatus').querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', async () => {
      const e = ex[Number(btn.dataset.del)];
      if (!confirm('Remove the seats for "' + e.exam + '"? Students will no longer see them.')) return;
      DD.busy(btn, true, 'Removing…');
      try {
        seating = await DD.api('/api/admin/seating/delete', { exam: e.exam });
        renderSeating();
        if (opened.signatures && reg) { fillExams(); buildChoices(); renderSheets(); }
        DD.toast('Removed.');
      } catch (err) {
        DD.toast(err.message, 'error');
        DD.busy(btn, false);
      }
    }));
  }

  // ───────── Move a student ─────────
  /** Rooms and blocks to offer: the published Rooms tab if there is one, else what the seating uses. */
  function roomBlocks() {
    const c = (seating && seating.classroom) || [];
    const m = {};
    ((seating && seating.rooms) || []).forEach((r) => { (m[r.room] = m[r.room] || {})[r.block] = { seats: r.seats, cohort: r.cohort, n: 0 }; });
    c.forEach((r) => {
      const room = (m[r.room] = m[r.room] || {});
      const b = (room[r.block] = room[r.block] || { seats: 0, cohort: r.cohort, n: 0 });
      b.n++;
      if (!b.cohort) b.cohort = r.cohort;
    });
    return m;
  }

  function moveWho() {
    const v = $('#moveWho').value.trim().toUpperCase().split(/\s/)[0];
    return ((seating && seating.classroom) || []).find((r) => r.roll === v) || null;
  }

  function renderMove() {
    const c = (seating && seating.classroom) || [];
    $('#moveForm').hidden = !c.length;
    $('#moveList').innerHTML = c.map((r) => '<option value="' + DD.esc(r.roll + ' ' + r.name) + '">').join('');
    const rb = roomBlocks();
    const keep = $('#moveRoom').value;
    $('#moveRoom').innerHTML = Object.keys(rb).sort(natural).map((room) => {
      const coh = [...new Set(Object.values(rb[room]).map((b) => b.cohort).filter(Boolean))].join('/');
      return '<option value="' + DD.esc(room) + '">' + DD.esc(room + (coh ? ' (' + coh + ')' : '')) + '</option>';
    }).join('');
    if (keep && rb[keep]) $('#moveRoom').value = keep;
    moveBlocks();
    const mv = (seating && seating.moves) || [];
    const synced = mv.some((m) => m.applied);
    $('#moveLog').innerHTML = mv.length ? '<h3 class="att-h">Recent moves</h3><div class="tablewrap"><table class="dtable"><thead><tr><th>When</th><th>Student</th><th>From</th><th>To</th><th>Reason</th><th>Mailed</th>' + (synced ? '<th>Seating tool</th>' : '') + '</tr></thead><tbody>' +
      mv.slice(0, 15).map((m) => '<tr><td class="mono">' + DD.esc(m.time) + '</td><td><span class="mono">' + DD.esc(m.roll) + '</span> ' + DD.esc(m.name) +
        '</td><td>' + DD.esc(m.from) + '</td><td><b>' + DD.esc(m.to) + '</b></td><td>' + DD.esc(m.note || '') + '</td><td>' + (m.mailed ? '✓' : '<span class="muted">no</span>') + '</td>' +
        (synced ? '<td>' + (m.applied ? '<span class="tag">applied ' + DD.esc(m.applied) + '</span>' : '<span class="tag warn">not yet</span>') + '</td>' : '') + '</tr>').join('') +
      '</tbody></table></div>' : '';
    moveSync();
  }

  function moveBlocks() {
    const rb = roomBlocks()[$('#moveRoom').value] || {};
    const keep = $('#moveBlock').value;
    $('#moveBlock').innerHTML = Object.keys(rb).sort(natural).map((k) => {
      const b = rb[k];
      const full = b.seats && b.n >= b.seats;
      return '<option value="' + DD.esc(k) + '">Block ' + DD.esc(k) + ' · ' + b.n + (b.seats ? ' of ' + b.seats + (full ? ' (full)' : '') : ' students') + '</option>';
    }).join('');
    if (keep && rb[keep]) $('#moveBlock').value = keep;
  }

  function moveSync() {
    const who = moveWho();
    const room = $('#moveRoom').value, block = $('#moveBlock').value;
    const rb = roomBlocks();
    $('#moveNow').textContent = who ? 'Now in ' + who.room + ', Block ' + who.block + (who.cohort ? ' · ' + who.cohort + ' batch' : '') : '';
    const same = who && who.room === room && who.block === block;
    const b = (rb[room] || {})[block];
    const toCohort = b && b.cohort;
    let warn = '';
    if (same) warn = 'That is where they are now.';
    else if (who && who.room !== room) warn = 'This switches the batch' + (toCohort && who.cohort ? ' from ' + who.cohort + ' to ' + toCohort : '') +
      '. Also move their row in the Class Attendance register, so their attendance is marked in the new batch.';
    if (b && b.seats && b.n >= b.seats && !same) warn += (warn ? ' ' : '') + 'Block ' + block + ' is full: you will be asked to confirm.';
    $('#moveWarn').textContent = warn;
    $('#moveGo').disabled = !who || !room || !block || same;
  }

  async function doMove(ev) {
    ev.preventDefault();
    const who = moveWho();
    if (!who) return;
    const body = { roll: who.roll, room: $('#moveRoom').value, block: $('#moveBlock').value, note: $('#moveNote').value.trim(),
      notify: $('#moveNotify').checked, effective: $('#moveEffective').value.trim() };
    const b = (roomBlocks()[body.room] || {})[body.block];
    if (b && b.seats && b.n >= b.seats) {
      if (!confirm('Block ' + body.block + ' is full (' + b.n + ' of ' + b.seats + '). Move ' + who.roll + ' there anyway?')) return;
      body.force = true;
    } else if (!confirm('Move ' + who.roll + ' ' + who.name + ' from ' + who.room + ', Block ' + who.block + ' to ' + body.room + ', Block ' + body.block + '?')) return;
    const err = $('#moveErr');
    err.hidden = true;
    const btn = $('#moveGo');
    DD.busy(btn, true, 'Moving…');
    try {
      seating = await DD.api('/api/admin/seating/move', body);
      $('#moveWho').value = '';
      $('#moveNote').value = '';
      renderSeating();
      if (opened.signatures && reg) { buildChoices(); renderSheets(); }
      const m = (seating.moves || [])[0];
      DD.toast('Moved ' + who.roll + ' to ' + body.room + ', Block ' + body.block + '.' +
        (body.notify ? (m && m.roll === who.roll && m.mailed ? ' Student emailed.' : ' The email could not be sent: see Health › Activity.') : ''));
      $('#moveEffective').value = '';
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    } finally {
      DD.busy(btn, false);
      moveSync();
    }
  }

  /** Small RFC 4180 reader: quoted fields, doubled quotes, CRLF. */
  function parseCsv(text) {
    const rows = [];
    let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { row.push(f); f = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(f); rows.push(row); row = []; f = '';
      } else f += ch;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim()));
  }

  async function readUpload() {
    upload = null;
    const file = $('#seatFile').files[0];
    if (!file) return previewUpload();
    const rows = parseCsv((await file.text()).replace(/^\ufeff/, ''));
    const head = (rows[0] || []).map((h) => h.trim().toLowerCase());
    const col = (...names) => head.findIndex((h) => names.includes(h));
    const ix = { roll: col('roll', 'roll number', 'rollno', 'roll no'), name: col('name'), room: col('room'), block: col('block'),
      seat: col('seat'), cohort: col('cohort', 'medium', 'batch') };
    upload = { name: file.name, ix, rows: rows.slice(1) };
    if (!$('#seatExam').value && $('#seatKind').value === 'exam') $('#seatExam').value = file.name.replace(/\.csv$/i, '').replace(/[_-]+/g, ' ');
    previewUpload();
  }

  function uploadRows() {
    if (!upload) return [];
    const { ix } = upload;
    const room = $('#seatRoom').value.trim();
    const get = (r, k) => (ix[k] >= 0 ? String(r[ix[k]] || '').trim() : '');
    return upload.rows.map((r) => ({ roll: get(r, 'roll').toUpperCase(), name: get(r, 'name'), room: get(r, 'room') || room,
      block: get(r, 'block'), seat: get(r, 'seat'), cohort: get(r, 'cohort') })).filter((r) => DD.rollRe().test(r.roll));
  }

  function previewUpload() {
    const err = (m) => { $('#seatErr').textContent = m; $('#seatErr').hidden = !m; };
    err('');
    $('#seatPublish').disabled = true;
    if (!upload) { $('#seatPreview').textContent = ''; return; }
    if (upload.ix.roll < 0 || upload.ix.block < 0) { $('#seatPreview').textContent = ''; return err('The file needs a Roll column and a Block column.'); }
    $('#seatRoomField').hidden = upload.ix.room >= 0;
    const rows = uploadRows();
    if (!rows.length) return err('No rows with a valid roll number.');
    if (rows.some((r) => !r.room)) { $('#seatPreview').textContent = rows.length + ' students.'; return err('Type the room: this file has no Room column.'); }
    $('#seatPreview').innerHTML = DD.esc(rows.length + ' students · ') + countBy(rows, (r) => r.room + ' block ' + r.block)
      .map(([k, n]) => DD.esc(k + ': ' + n)).join(', ');
    $('#seatPublish').disabled = false;
  }

  async function publishUpload(ev) {
    ev.preventDefault();
    const exam = $('#seatKind').value === 'exam';
    const body = { kind: exam ? 'exam' : 'classroom', rows: uploadRows() };
    if (exam) {
      body.exam = $('#seatExam').value.trim();
      body.when = $('#seatWhen').value.trim();
      if (!body.exam) { $('#seatErr').textContent = 'Give the exam a name.'; $('#seatErr').hidden = false; return; }
    }
    const rooms = [...new Set(body.rows.map((r) => r.room))].join(', ');
    if (!confirm(exam ? 'Publish ' + body.rows.length + ' seats for "' + body.exam + '"? This replaces any seats already published for it.'
      : 'Publish classroom seating for ' + rooms + '? This replaces what is published for ' + rooms + '.')) return;
    const btn = $('#seatPublish');
    DD.busy(btn, true, 'Publishing…');
    try {
      seating = await DD.api('/api/admin/seating', body);
      renderSeating();
      DD.toast('Published. Students see it within 5 minutes.');
      $('#seatForm').reset();
      upload = null;
      seatKind();
      if (opened.signatures && reg) { fillExams(); buildChoices(); renderSheets(); }
    } catch (e) {
      $('#seatErr').textContent = e.message;
      $('#seatErr').hidden = false;
    } finally {
      DD.busy(btn, false);
      $('#seatPublish').disabled = !upload;
    }
  }

  // ───────── Calendar events ─────────
  async function loadEvents() {
    try {
      const c = await DD.api('/api/calendar');
      $('#events').value = (c.events || []).map((e) => [e.date, e.time, e.title, e.note].join(' | ').replace(/( \| )+$/, '')).join('\n');
    } catch (e) { $('#eventsErr').textContent = e.message; $('#eventsErr').hidden = false; }
  }
  async function saveEvents(ev) {
    ev.preventDefault();
    $('#eventsErr').hidden = true;
    const bad = [];
    const events = lines($('#events')).map((l, i) => {
      const [date, a, b, c] = l.split('|').map((x) => x.trim());
      const timeFirst = /^\d{1,2}[:.]\d{2}/.test(a || '');
      const e = { date, time: timeFirst ? a : '', title: timeFirst ? b || '' : a || '', note: timeFirst ? c || '' : b || '' };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !e.title) bad.push('line ' + (i + 1));
      return e;
    });
    if (bad.length) { $('#eventsErr').textContent = 'Use YYYY-MM-DD | time (optional) | title | note (optional). Check ' + bad.join(', ') + '.'; $('#eventsErr').hidden = false; return; }
    const btn = $('#eventsSave');
    DD.busy(btn, true, 'Saving…');
    try {
      await DD.api('/api/admin/events', { events });
      await loadEvents();
      DD.toast('Calendar events saved.');
    } catch (e) { $('#eventsErr').textContent = e.message; $('#eventsErr').hidden = false; } finally { DD.busy(btn, false); }
  }

  // ───────── Deregistered ─────────
  const DEREG_KIND = { dereg: 'Deregistered', attendance: 'Attendance below 75%, removed from grading and deregistered', other: 'Other' };
  async function loadDereg() {
    try { renderDereg((await DD.api('/api/admin/dereg')).items || []); } catch (e) { $('#deregList').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>'; }
  }
  function renderDereg(items) {
    $('#deregN').textContent = '(' + items.length + ')';
    const byKind = {};
    items.forEach((d) => { (byKind[d.kind] = byKind[d.kind] || []).push(d); });
    $('#deregList').innerHTML = items.length ? Object.keys(DEREG_KIND).filter((k) => byKind[k]).map((k) =>
      '<h3 class="att-h">' + DD.esc(DEREG_KIND[k]) + ' (' + byKind[k].length + ')</h3><div class="tablewrap"><table class="dtable"><thead><tr><th>Roll</th><th>Name</th><th>Date</th><th>Note</th><th>By</th><th></th></tr></thead><tbody>' +
      byKind[k].map((d) => '<tr><td>' + rollLink(d.roll) + '</td><td>' + DD.esc(d.name) + '</td><td>' + DD.esc(d.date || '') + '</td><td class="small">' + DD.esc(d.reason || '') +
        '</td><td class="small">' + DD.esc(String(d.by).split('@')[0] + ' · ' + d.time) + '</td><td><button class="btn sm admin-only" type="button" data-restore="' + DD.esc(d.roll) + '">Restore</button></td></tr>').join('') +
      '</tbody></table></div>').join('') : '<p class="muted">Nobody is deregistered.</p>';
    $('#deregList').querySelectorAll('[data-restore]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!confirm('Restore ' + btn.dataset.restore + ' to grading? They will be counted again and their portal notice removed.')) return;
      DD.busy(btn, true, 'Restoring…');
      try { renderDereg((await DD.api('/api/admin/dereg', { restore: true, roll: btn.dataset.restore })).items || []); DD.toast('Restored.'); await refreshAttendance(true); }
      catch (e) { DD.toast(e.message, 'error'); DD.busy(btn, false); }
    }));
  }
  async function saveDereg(ev) {
    ev.preventDefault();
    const err = $('#deregErr');
    err.hidden = true;
    const rolls = $('#deregRolls').value.toUpperCase().split(/[^A-Z0-9._-]+/).filter((r) => r && DD.rollRe().test(r));
    if (!rolls.length) { err.textContent = 'Give at least one roll number.'; err.hidden = false; return; }
    const body = { rolls, kind: $('#deregKind').value, date: $('#deregDate').value.trim(), reason: $('#deregReason').value.trim() };
    if (body.kind === 'other' && !body.reason) { err.textContent = 'Write the reason for "Other".'; err.hidden = false; return; }
    const unknown = reg ? rolls.filter((r) => !reg.allStudents.some((x) => x.roll === r)) : [];
    if (!confirm('Deregister ' + rolls.join(', ') + '?' + (unknown.length ? '\n\nNot on the register: ' + unknown.join(', ') : '') +
      '\n\nThey will be left out of grading and analysis, and see a notice on their portal.')) return;
    const btn = $('#deregSave');
    DD.busy(btn, true, 'Saving…');
    try {
      renderDereg((await DD.api('/api/admin/dereg', body)).items || []);
      $('#deregRolls').value = ''; $('#deregReason').value = '';
      DD.toast('Deregistered ' + rolls.length + '.');
      await refreshAttendance(true);
    } catch (e) { err.textContent = e.message; err.hidden = false; } finally { DD.busy(btn, false); }
  }

  // ───────── At risk ─────────
  let risk = null;
  async function loadRisk() {
    const btn = $('#riskLoad');
    DD.busy(btn, true, 'Loading…');
    try {
      risk = await DD.api('/api/admin/at-risk');
      if (!$('#riskAtt').dataset.set) { $('#riskAtt').value = risk.threshold; $('#riskAtt').dataset.set = '1'; }
      renderRisk();
    } catch (e) {
      $('#riskBox').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
    } finally {
      DD.busy(btn, false);
    }
  }
  function riskList() {
    const ta = Number($('#riskAtt').value), tm = Number($('#riskMarks').value), both = $('#riskMode').value === 'both';
    const b = $('#attBatch').value;
    return risk.students.filter((s) => !b || s.batch === b).map((s) => {
      const lowA = s.percent !== null && s.percent < ta;
      const lowM = !!(s.marks && s.marks.percent !== null && s.marks.percent < tm);
      return Object.assign({ lowA, lowM }, s);
    }).filter((s) => (both ? s.lowA && s.lowM : s.lowA || s.lowM))
      // both low first, then by the worse of the two figures
      .sort((x, y) => (y.lowA && y.lowM) - (x.lowA && x.lowM) || Math.min(x.percent ?? 100, x.marks ? x.marks.percent ?? 100 : 100) - Math.min(y.percent ?? 100, y.marks ? y.marks.percent ?? 100 : 100));
  }
  function renderRisk() {
    if (!risk) return;
    const list = riskList();
    $('#riskN').textContent = '(' + list.length + ')';
    const both = list.filter((s) => s.lowA && s.lowM).length;
    $('#riskBox').innerHTML = (risk.assessments.length ? '<p class="small muted">Marks: ' + risk.assessments.map((a) => DD.esc(a.label) + ' /' + a.max).join(', ') +
      ' (assessments with marks entered, total excluded). ' + both + ' low on both.</p>' : '<p class="small muted">No marks entered on the grade sheet yet: attendance only.</p>') +
      '<div class="tablewrap"><table class="dtable"><thead><tr><th>Roll</th><th>Name</th><th>Batch</th><th class="num">Attendance</th><th class="num">Marks</th><th class="num">Below average in</th><th>Why</th></tr></thead><tbody>' +
      (list.length ? list.map((s) => '<tr><td>' + rollLink(s.roll) + '</td><td>' + DD.esc(s.name) + '</td><td>' + DD.esc(s.batch) + '</td><td class="num">' +
        (s.lowA ? '<b>' + pct(s.percent) + '</b>' : pct(s.percent)) + (s.lowA && !s.canReach ? ' <span class="tag bad">cannot reach</span>' : '') + '</td><td class="num">' +
        (s.marks && s.marks.n ? (s.lowM ? '<b>' + pct(s.marks.percent) + '</b>' : pct(s.marks.percent)) + ' <span class="small muted">(' + s.marks.got + '/' + s.marks.of + ')</span>' : '<span class="muted">—</span>') +
        '</td><td class="num">' + (s.marks && s.marks.n ? s.marks.underAverage + ' of ' + s.marks.n : '') + '</td><td>' +
        (s.lowA && s.lowM ? '<span class="tag bad">both</span>' : s.lowA ? '<span class="tag warn">attendance</span>' : '<span class="tag warn">marks</span>') + '</td></tr>').join('')
        : '<tr><td colspan="7" class="muted">Nobody below those bars.</td></tr>') + '</tbody></table></div>';
  }
  async function riskWorkbook() {
    if (!risk) await loadRisk();
    const list = riskList();
    const head = ['Roll', 'Name', 'Batch', 'Attendance %', 'Present', 'Absent', 'Can reach ' + risk.threshold + '%', 'Marks %', 'Marks got', 'Marks out of', 'Below class average in', 'Why']
      .concat(risk.assessments.map((a) => a.label + ' /' + a.max));
    await saveWorkbook(course + '_At_risk_' + fileDate() + '.xlsx', [
      { name: 'At risk', rows: [head].concat(list.map((s) => [s.roll, s.name, s.batch, s.percent, s.present, s.absent, s.canReach ? 'yes' : 'no',
        s.marks ? s.marks.percent : '', s.marks ? s.marks.got : '', s.marks ? s.marks.of : '', s.marks ? s.marks.underAverage : '',
        s.lowA && s.lowM ? 'both' : s.lowA ? 'attendance' : 'marks'].concat(risk.assessments.map((a, i) => (s.marks ? s.marks.each[i] : ''))))) },
      { name: 'Bars', filter: false, rows: [['Attendance below', $('#riskAtt').value + '%'], ['Marks below', $('#riskMarks').value + '% of the maximum'], ['Rule', $('#riskMode').value],
        ['Assessments'].concat(risk.assessments.map((a) => a.label + ' /' + a.max + ' (class average ' + a.average + ')'))] },
      about('At risk'),
    ]);
  }

  // ───────── Marks release ─────────
  function fillMarks(m) {
    $('#marksInfo').textContent = m.students + ' students on the "' + m.tab + '" tab.' + (m.saved ? '' : ' Nothing saved yet: every assessment with marks entered is shown, except the total.');
    $('#marksAvg').checked = m.showAverage !== false;
    $('#marksCols').innerHTML = m.columns.length ? '<div class="tablewrap"><table class="dtable"><thead><tr><th>Show</th><th>Assessment</th><th class="num">Out of</th><th class="num">Marks entered</th><th class="num">Class average</th></tr></thead><tbody>' +
      m.columns.map((c) => '<tr><td><input type="checkbox" class="mkPick" value="' + DD.esc(c.key) + '"' + (m.released.includes(c.key) ? ' checked' : '') + '></td><td><b>' + DD.esc(c.label) + '</b>' +
        (c.total ? ' <span class="tag">total</span>' : '') + '<div class="small muted">' + DD.esc(c.key) + '</div></td><td class="num">' + (c.max === null ? '?' : c.max) + '</td><td class="num">' + c.entered + ' of ' + m.students +
        '</td><td class="num">' + (c.average === null ? '—' : c.average) + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="muted">No assessment columns found.</p>';
  }
  async function refreshMarks() {
    const btn = $('#marksRefresh');
    DD.busy(btn, true, 'Refreshing…');
    try {
      fillMarks(await DD.api('/api/admin/marks/refresh', {}));
      DD.toast('Done. Students now see the grade sheet as it is.');
    } catch (e) { DD.toast(e.message, 'error'); } finally { DD.busy(btn, false); }
  }
  async function loadMarksRelease() {
    try { fillMarks(await DD.api('/api/admin/marks')); } catch (e) { $('#marksCols').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>'; }
  }
  async function saveMarksRelease(ev) {
    ev.preventDefault();
    const keys = [...document.querySelectorAll('.mkPick:checked')].map((x) => x.value);
    const btn = $('#marksSave');
    $('#marksErr').hidden = true;
    DD.busy(btn, true, 'Saving…');
    try {
      fillMarks(await DD.api('/api/admin/marks', { keys, showAverage: $('#marksAvg').checked }));
      DD.toast('Saved. Students see the change straight away.');
    } catch (e) {
      $('#marksErr').textContent = e.message;
      $('#marksErr').hidden = false;
    } finally {
      DD.busy(btn, false);
    }
  }

  // ───────── Access ─────────
  function fillAccess(a) {
    $('#owners').textContent = (a.owners || []).join(', ');
    $('#admins').value = (a.admins || []).join('\n');
    $('#viewers').value = (a.viewers || []).join('\n');
  }
  async function loadAccess() {
    try { fillAccess(await DD.api('/api/admin/access')); } catch (e) { $('#accessErr').textContent = e.message; $('#accessErr').hidden = false; }
  }
  async function saveAccess(ev) {
    ev.preventDefault();
    const btn = $('#accessSave');
    $('#accessErr').hidden = true;
    DD.busy(btn, true, 'Saving…');
    try {
      fillAccess(await DD.api('/api/admin/access', { admins: lines($('#admins')), viewers: lines($('#viewers')) }));
      DD.toast('Access saved. It applies at each person\'s next sign-in.');
    } catch (e) {
      $('#accessErr').textContent = e.message;
      $('#accessErr').hidden = false;
    } finally {
      DD.busy(btn, false);
    }
  }

  /** ISO moment → { date: "2026-11-07", time: "23:59" } in the course time zone. */
  function indiaParts(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return null;
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: DD.tz(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return { date: p.year + '-' + p.month + '-' + p.day, time: p.hour + ':' + p.minute };
  }

  function fill(s) {
    const parts = indiaParts(s.submissionsClose);
    $('#noClose').checked = !parts;
    $('#closeDate').value = parts ? parts.date : '';
    $('#closeTime').value = parts ? parts.time : '23:59';
    const pt = Object.assign({ open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: s.showAsk === true }, s.portal || {});
    $('#pMarks').checked = pt.marks; $('#pAttendance').checked = pt.attendance; $('#pSeat').checked = pt.seat;
    $('#pMy').checked = pt.my; $('#pCalendar').checked = pt.calendar; $('#showAsk').checked = pt.ask;
    $('#pOpen').checked = pt.open !== false;
    const openState = () => { $('#pOpenState').textContent = $('#pOpen').checked ? 'On: students can use the portal' : 'Off: the portal is closed to students'; };
    // The switch applies at once, on its own: it saves the last saved settings with only access changed,
    // so half-finished edits elsewhere on this page are not saved along with it.
    $('#pOpen').onchange = async () => {
      const box = $('#pOpen');
      const want = box.checked;
      if (!want && !confirm('Turn student access off now? Students will see only "The student portal is closed for now" until you turn it back on.')) {
        box.checked = true; openState(); return;
      }
      box.disabled = true;
      $('#pOpenState').textContent = want ? 'Turning on…' : 'Turning off…';
      try {
        const base = saved || {};
        const portal = Object.assign({ open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: base.showAsk === true }, base.portal || {}, { open: want });
        saved = await DD.api('/api/settings', { submissionsClose: base.submissionsClose || '', modules: base.modules || [], resolvedVia: base.resolvedVia || [],
          showAsk: portal.ask, portal });
        DD.toast(want ? 'Student access is on.' : 'Student access is off. Students see the "closed" notice within about a minute.');
      } catch (e) {
        box.checked = !want;
        DD.toast(e.message, 'error');
      } finally {
        box.disabled = false;
        openState();
      }
    };
    openState();
    $('#pFinal').checked = pt.final === true;
    const finalState = () => { $('#pFinalState').textContent = $('#pFinal').checked ? 'Shown: Major and total out of 100 are visible to students' : 'Hidden: students see the pre-major total out of 55'; };
    $('#pFinal').onchange = async () => {
      const box = $('#pFinal');
      const want = box.checked;
      if (!confirm(want ? 'Show all marks to students now, including the Major and the total out of 100?\n\nCheck the grade sheet first: students see it within about a minute.'
        : 'Hide the Major and the total from students again?')) { box.checked = !want; finalState(); return; }
      box.disabled = true;
      $('#pFinalState').textContent = want ? 'Showing…' : 'Hiding…';
      try {
        const base = saved || {};
        const portal = Object.assign({ open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: base.showAsk === true }, base.portal || {}, { final: want });
        saved = await DD.api('/api/settings', { submissionsClose: base.submissionsClose || '', modules: base.modules || [], resolvedVia: base.resolvedVia || [],
          showAsk: portal.ask, portal });
        try { await DD.api('/api/admin/marks/refresh', {}); } catch (e) { /* the cache expires within a minute anyway */ }
        DD.toast(want ? 'All marks are now visible to students, with the Major and the total out of 100.' : 'The Major and the total are hidden from students again.');
      } catch (e) {
        box.checked = !want;
        DD.toast(e.message, 'error');
      } finally {
        box.disabled = false;
        finalState();
      }
    };
    finalState();
    $('#pReport').checked = pt.report !== false;
    const reportState = () => { $('#pReportState').textContent = $('#pReport').checked ? 'On: students can report a mark' : 'Off: mark queries are closed to students'; };
    $('#pReport').onchange = async () => {
      const box = $('#pReport');
      const want = box.checked;
      if (!want && !confirm('Close mark queries now? Students will no longer see the Report buttons and the portal will refuse new reports. Reports already sent stay open for you to resolve.')) {
        box.checked = true; reportState(); return;
      }
      box.disabled = true;
      $('#pReportState').textContent = want ? 'Turning on…' : 'Turning off…';
      try {
        const base = saved || {};
        const portal = Object.assign({ open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: base.showAsk === true }, base.portal || {}, { report: want });
        saved = await DD.api('/api/settings', { submissionsClose: base.submissionsClose || '', modules: base.modules || [], resolvedVia: base.resolvedVia || [],
          showAsk: portal.ask, portal });
        DD.toast(want ? 'Students can report marks again.' : 'Mark queries are closed. Students see this within about a minute.');
      } catch (e) {
        box.checked = !want;
        DD.toast(e.message, 'error');
      } finally {
        box.disabled = false;
        reportState();
      }
    };
    reportState();
    $('#modules').value = (s.modules || []).join('\n');
    $('#resolvedVia').value = (s.resolvedVia || []).join('\n');
    syncClose();
    error('');
  }

  function syncClose() {
    const off = $('#noClose').checked;
    $('#closeDate').disabled = off;
    $('#closeTime').disabled = off;
  }

  function error(msg) {
    $('#formErr').textContent = msg;
    $('#formErr').hidden = !msg;
  }

  const lines = (el) => el.value.split('\n').map((x) => x.trim()).filter(Boolean);

  async function save(ev) {
    ev.preventDefault();
    error('');
    let close = '';
    if (!$('#noClose').checked) {
      if (!$('#closeDate').value) return error('Choose the deadline date, or tick "No deadline".');
      // The last second of the chosen minute, in the course time zone.
      close = $('#closeDate').value + 'T' + ($('#closeTime').value || '23:59') + ':59' + DD.offset($('#closeDate').value);
    }
    const body = { submissionsClose: close, modules: lines($('#modules')), resolvedVia: lines($('#resolvedVia')), showAsk: $('#showAsk').checked,
      portal: { open: ((saved || {}).portal || {}).open !== false, marks: $('#pMarks').checked, attendance: $('#pAttendance').checked, seat: $('#pSeat').checked, my: $('#pMy').checked,
        calendar: $('#pCalendar').checked, ask: $('#showAsk').checked, final: ((saved || {}).portal || {}).final === true, report: ((saved || {}).portal || {}).report !== false } };
    if (!body.modules.length) return error('Add at least one lecture module.');
    if (!body.resolvedVia.length) return error('Add at least one "resolved without email" option.');
    if (close && Date.parse(close) < Date.now() &&
      !confirm('That deadline is already in the past, so students will see "closed" straight away. Save anyway?')) return;
    const btn = $('#save');
    DD.busy(btn, true, 'Saving…');
    try {
      saved = await DD.api('/api/settings', body);
      fill(saved);
      DD.toast('Settings saved.');
    } catch (e) {
      error(e.message);
    } finally {
      DD.busy(btn, false);
    }
  }
})();
