/* Student page: sign in, ask a doubt, see my doubts. */
(() => {
  const $ = (s) => document.querySelector(s);
  const MAX_FILES = 3;

  let files = [];      // { name, type, data(base64), preview }
  let meta = null;     // categories, mediums, rollPattern from the sheet
  let myItems = [];
  let sortOrder = 'new';
  let draftKey = '';             // localStorage key of this student's unsent doubt
  let draftTimer = null;
  const openCards = new Set();   // doubt ids whose card is expanded
  let firstRender = true;

  // What a student sees for each internal status.
  const STATUS_LABEL = { Open: 'Submitted', Claimed: 'Under review', Escalated: 'Under review', Answered: 'Answered', Closed: 'Closed' };
  const ICON = {
    chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="m7.5 12.3 3 3 6-6.3" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  init().catch((e) => {
    $('#loading').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
  });

  let course = 'Course';
  let CFG = {};
  async function init() {
    const cfg = await DD.getConfig();
    CFG = cfg;
    course = cfg.course || course;
    document.querySelectorAll('.course').forEach((el) => { el.textContent = cfg.course; });
    document.querySelectorAll('.domain-at').forEach((el) => { el.textContent = cfg.domain ? '@' + cfg.domain : 'institute'; });
    document.title = cfg.course + ' Student Portal';
    showDeadline(cfg.submissionsClose);
    if (cfg.portal) on = Object.assign(on, cfg.portal);
    else on.ask = cfg.showAsk === true;
    applyAsk();
    const user = await DD.me();
    $('#loading').hidden = true;
    if (!user) {
      $('#signin').hidden = false;
      await DD.renderSignIn($('#gbtn'), (u) => { $('#signin').hidden = true; start(u); });
      return;
    }
    start(user);
  }

  let closed = false;

  /** Banner with the last moment for new doubts (course time zone) and a live countdown to it. */
  function showDeadline(iso) {
    const d = DD.deadline(iso);
    if (!d) return;
    const end = Date.parse(iso);
    const paint = () => {
      closed = Date.now() > end;
      $('#deadlineLead').innerHTML = (closed ? 'Doubt submission closed on ' : 'Doubt submission is open only till ') +
        '<span class="when">' + DD.esc(d.when) + '.</span>';
      $('#deadlineSub').textContent = closed
        ? 'New doubts are no longer accepted. You can still read your answers under My doubts.'
        : 'Please submit your doubts before the deadline. Submissions after this time will not be accepted.';
      $('#deadline').classList.toggle('closed', closed);
      $('#countdown').hidden = closed;
      closedWhen = d.when;
      $('#deadline').hidden = true; // no banner: the deadline only locks the submit button
    };
    const two = (n) => String(n).padStart(2, '0');
    const tick = () => {
      const left = Math.max(0, Math.floor((end - Date.now()) / 1000));
      $('#cdD').textContent = two(Math.floor(left / 86400));
      $('#cdH').textContent = two(Math.floor(left % 86400 / 3600));
      $('#cdM').textContent = two(Math.floor(left % 3600 / 60));
      $('#cdS').textContent = two(left % 60);
      if (!left && !closed) { paint(); applyClosed(); clearInterval(timer); }
    };
    paint();
    const timer = closed ? 0 : setInterval(tick, 1000);
    if (!closed) tick();
  }

  let isStaff = false;
  let closedWhen = '';
  /** After the deadline the form stays on screen but its submit button is locked. Staff keep the form. */
  function applyClosed() {
    const block = closed && !isStaff;
    $('#form').hidden = !$('#done').hidden;
    $('#closed').hidden = true;
    const btn = $('#submitBtn');
    btn.disabled = block;
    btn.classList.toggle('locked', block);
    btn.querySelector('span').textContent = block ? 'Submission closed' + (closedWhen ? ' on ' + closedWhen : '') : 'Submit Doubt';
    btn.title = block ? 'New doubts are no longer accepted. You can still read your answers under My doubts.' : '';
  }

  /** Admin opening the portal as a student (?as=ROLL): read only, everything loaded as that student. */
  async function startViewAs(user, roll) {
    DD.userBadge($('#user'), user);
    DD.setViewAs(roll);
    document.body.classList.add('viewing-as');
    on = { open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: false }; // an admin sees every section
    applyAsk();
    $('#viewAsBar').hidden = false;
    $('#viewAsWho').textContent = roll;
    document.querySelectorAll('a[href="/calendar"]').forEach((a) => { a.href = '/calendar?as=' + encodeURIComponent(roll); });
    $('#viewAsForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const r = $('#viewAsRoll').value.trim().toUpperCase().split(/\s/)[0];
      if (r) location.href = '/?as=' + encodeURIComponent(r) + location.hash;
    });
    $('#taLink').hidden = !user.staff;
    $('#app').hidden = false;
    $('#form').hidden = true;
    $('#closed').hidden = true;
    try {
      const v = await DD.api('/api/view-as');
      $('#viewAsWho').textContent = roll + (v.name ? ' · ' + v.name : '') + (v.batch ? ' · ' + v.batch + ' batch' : '') +
        (v.onRegister ? '' : ' (not on the register)') + (v.enrolled ? '' : ' (not on the portal roster, so they cannot sign in)');
    } catch (e) {
      $('#viewAsWho').textContent = roll + ': ' + e.message;
      return;
    }
    window.addEventListener('hashchange', showTab);
    if (!location.hash) location.hash = '#marks';
    showTab();
    loadAttendance();
    await loadMy();
  }

  async function start(user) {
    const params = new URLSearchParams(location.search);
    const as = params.get('as');
    if (as && user.admin) return startViewAs(user, as.trim().toUpperCase());
    // Instructors and TAs who open the portal's home link land on the TA dashboard.
    // "/?student=1" still shows the student page, e.g. for a TA who is also enrolled.
    if ((user.staff || ((user.admin || user.viewer) && !user.roll)) && !params.has('student')) {
      location.replace('/ta');
      return;
    }
    DD.userBadge($('#user'), user);
    draftKey = 'dd_draft_' + user.email;
    $('#taLink').hidden = !user.staff;
    $('#app').hidden = false;
    isStaff = !!user.staff; // staff can still submit after the deadline, e.g. to test
    applyClosed();
    $('#name').value = user.name || '';
    if (user.roll) {
      $('#roll').value = user.roll;
      $('#roll').readOnly = true;
    } else {
      try { $('#roll').value = localStorage.getItem('dd_roll') || ''; } catch { /* storage off */ }
    }

    // Students land on Marks after signing in, whatever tab they last had open. The one exception is
    // "#my": the answer emails link there so a student can read the reply straight away.
    if (location.hash !== '#my' || !on.my) history.replaceState(null, '', location.pathname + location.search + (HASH_OF[firstTab()] || '#marks'));
    window.addEventListener('hashchange', showTab);
    showTab();
    wireForm();
    loadAttendance();
    if (on.open !== false && (on.my || on.ask)) await loadMy();
  }

  // ───────── Tabs ─────────
  // Which sections an admin has switched on (Admin › Settings › Student portal).
  let on = { open: true, marks: true, attendance: true, seat: true, my: true, calendar: true, ask: false };
  let askOn = false;
  const TAB_OF = { Marks: 'marks', Att: 'attendance', My: 'my', Ask: 'ask' };
  function applyAsk() {
    askOn = !!on.ask;
    $('#tabAsk').hidden = !on.ask;
    $('#tabMarks').hidden = !on.marks;
    $('#tabAtt').hidden = !on.attendance;
    $('#tabMy').hidden = !on.my;
    document.querySelectorAll('.tabs .nav-ext').forEach((a) => { a.hidden = !on.calendar; });
    document.querySelectorAll('a[href^="/calendar"]').forEach((a) => { if (!a.closest('.tabs')) a.hidden = !on.calendar; });
    document.body.classList.toggle('ask-off', !on.ask);
    document.body.classList.toggle('portal-closed', on.open === false);
  }
  /** The first section that is switched on, in tab order. */
  function firstTab() {
    if (on.open === false) return '';
    return ['Marks', 'Att', 'My', 'Ask'].find((t) => on[TAB_OF[t]]) || '';
  }
  const HASH_OF = { Marks: '#marks', Att: '#attendance', My: '#my', Ask: '#ask' };

  let marksLoaded = false;
  const MARKS_SKELETON = '<div class="m-skel"><div class="sk sk-sum"></div>' + '<div class="sk sk-row"></div>'.repeat(6) + '</div>';
  async function loadMarks() {
    const box = $('#marksBody');
    box.innerHTML = MARKS_SKELETON;
    try {
      renderMarks(await DD.api('/api/marks'));
    } catch (e) {
      box.innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
    }
  }

  /** How the class's marks spread over ten bands of the maximum, the student's own band highlighted. Counts only. */
  function hist(x) {
    if (!x.hist || !x.max) return '';
    const top = Math.max(1, ...x.hist);
    const mine = x.mark !== null ? Math.max(0, Math.min(9, Math.floor(x.mark / x.max * 10))) : -1;
    return '<div class="mk-hist" role="img" aria-label="How the class scored; your band is highlighted">' + x.hist.map((n, i) =>
      '<i' + (i === mine ? ' class="me"' : '') + ' style="height:' + Math.round(n / top * 100) + '%" title="' + Math.round(x.max * i / 10 * 10) / 10 + '–' +
      Math.round(x.max * (i + 1) / 10 * 10) / 10 + ': ' + n + ' student' + (n === 1 ? '' : 's') + '"></i>').join('') + '</div>' +
      '<div class="mk-hist-axis"><span>0</span><span>' + x.max + '</span></div>';
  }

  function renderMarks(m) {
    const box = $('#marksBody');
    if (!m.found) {
      box.innerHTML = '<div class="empty">Your roll number is not on the grade sheet yet. If you think it should be, tell your TA.</div>';
      return;
    }
    if (!m.items.length) {
      box.innerHTML = '<div class="empty">Not evaluated yet.</div>';
      return;
    }
    const f = (v) => (v === null || v === undefined ? '' : String(Math.round(v * 100) / 100));
    const deregNote = m.dereg ? '<div class="dereg-bar inline"><b>Not counted in grading</b><span>' + DD.esc(m.dereg.text) + '</span></div>' : '';
    // The Major is not shown or counted until "Final marks" is on: the portal reports the total so far.
    // The Major (and the total out of 100) appear only once an admin shows the final marks; until then the server leaves them out.
    const FINAL = m.final === true;
    const GCR = !!(CFG.courseInfo && CFG.courseInfo.classroomAssignments); // assignment queries go through Google Classroom
    const parts = m.items.filter((x) => !x.total && (FINAL || !/major/i.test(x.label))), total = m.items.find((x) => x.total);
    const got = parts.filter((x) => x.mark !== null);
    const sum = got.reduce((a, x) => a + x.mark, 0), of = got.reduce((a, x) => a + (x.max || 0), 0);
    // Pre-major total, as the course instructors set it: (Q1 + Q2) + average of the assignments + Minor.
    // Every part is listed; one not evaluated reads "Not evaluated yet". Each evaluated assignment shows its mark,
    // but the average ("Not ready yet") and its share of the total wait until all of that student's assignments
    // are evaluated. The total is out of the sum of the weights (Admin › Course details). AB counts as 0.
    const val = (x) => (x && (x.mark !== null || x.text) ? (x.mark !== null ? x.mark : 0) : null);
    const find = (re) => parts.filter((x) => re.test(x.label));
    const done = (x) => !!x && (x.mark !== null || !!x.text);
    const allAssigns = find(/assign/i);
    const assignsDone = allAssigns.length > 0 && allAssigns.every(done);
    const quizzes = find(/quiz/i), assigns = allAssigns, minor = find(/minor/i)[0], major = FINAL ? find(/major/i)[0] : null;
    const qDone = quizzes.filter((x) => val(x) !== null);
    const qGot = qDone.reduce((t, x) => t + val(x), 0), qOf = qDone.reduce((t, x) => t + (x.max || 10), 0);
    const aVals = assignsDone ? assigns.map(val) : [];
    const aN = Math.max(1, assigns.length);
    // The weights come from Admin › Course details (scheme); the grade sheet's own maxima are used for each part.
    const W = Object.assign({ quizzes: 20, assignments: 10, minor: 25, major: 45 }, (CFG.courseInfo && CFG.courseInfo.scheme) || {});
    const aGot = aVals.length ? aVals.reduce((t, v) => t + v, 0) / aVals.length : 0, aOf = assigns[0] && assigns[0].max ? assigns[0].max : 10;
    const comp = [
      { name: 'Quizzes', note: quizzes.length > 1 ? 'sum of ' + quizzes.length : '', got: qDone.length ? qGot : null, of: qOf, full: W.quizzes },
      { name: 'Assignments', note: 'average of ' + aN, got: aVals.length ? aGot : null, of: aVals.length ? aOf : 0, full: W.assignments },
      { name: 'Minor', note: '', got: val(minor), of: val(minor) !== null ? W.minor : 0, full: W.minor },
    ].filter((c) => c.full > 0);
    if (FINAL && W.major > 0) comp.push({ name: 'Major', note: '', got: val(major), of: val(major) !== null ? W.major : 0, full: W.major });
    const PRE_MAJOR = comp.reduce((t, c) => t + c.full, 0);
    const tGot = comp.reduce((t, c) => t + (c.got || 0), 0), tOf = PRE_MAJOR;
    const complete = comp.every((c) => c.got !== null && c.of >= c.full);
    const rows = comp.map((c) => '<div class="tb-row"><span>' + c.name + (c.note ? ' <small>' + c.note + '</small>' : '') + '</span><b>' +
      (c.got === null ? '<span class="muted">—</span>' : f(c.got)) + '<small> / ' + c.full + '</small></b></div>').join('');
    const sheetTotal = total && total.mark !== null ? total.mark : null;
    const pending = '<span class="m-pending">Not evaluated yet</span>';
    const score = (got, max) => '<span class="m-score">' + got + '</span>' + (max ? '<span class="m-max">/ ' + max + '</span>' : '');
    const heldText = (d) => new Date(d + 'T12:00:00' + DD.offset(d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const markText = (x) => (x.mark !== null || x.text ? score(x.mark !== null ? f(x.mark) : DD.esc(x.text), x.max ? f(x.max) : '')
      : x.heldOn ? '<span class="m-pending held">Held on ' + heldText(x.heldOn) + ' · being evaluated</span>' : pending);
    // One table, assessments across: groups (with their weight) on top, each assessment and its
    // subtotal under them, then the student's marks, then a Report button or the report's status.
    const used = new Set(quizzes.concat(assigns, [minor, major]).filter(Boolean));
    const other = parts.filter((x) => !used.has(x));
    const cols = [];   // { kind: 'item'|'sub'|'total', x?, c?, label, max }
    const groups = []; // { label, span, cls }
    const addGroup = (label, items, subC, cls, subLabel) => {
      if (!items.length) return;
      items.forEach((x) => cols.push({ kind: 'item', x, label: x.label.replace(/^assignment\s*/i, 'A').replace(/^quiz\s*/i, 'Q'), full: x.label, max: x.max }));
      if (subC) cols.push({ kind: 'sub', c: subC, label: subLabel, full: subC.name + ' (' + subC.note + ')', max: subC.full });
      groups.push({ label, span: items.length + (subC ? 1 : 0), cls });
    };
    addGroup('Quizzes', quizzes, comp[0], 'g-q', 'Q₁+Q₂');
    addGroup('Assignments', assigns, comp[1], 'g-a', 'Average');
    if (minor) { cols.push({ kind: 'item', x: minor, label: 'Minor', full: minor.label, max: minor.max }); groups.push({ label: 'Minor', span: 1, cls: 'g-m' }); }
    if (major) { cols.push({ kind: 'item', x: major, label: 'Major', full: major.label, max: major.max }); groups.push({ label: 'Major', span: 1, cls: 'g-m' }); }
    other.forEach((x) => { cols.push({ kind: 'item', x, label: x.label, full: x.label, max: x.max }); groups.push({ label: x.label, span: 1, cls: '' }); });
    cols.push({ kind: 'total', label: FINAL ? 'Total' : 'Pre-major', full: FINAL ? 'Total' : 'Pre-major total', max: PRE_MAJOR });
    groups.push({ label: 'Total', span: 1, cls: 'g-t' });

    const cellMark = (col) => {
      if (col.kind === 'total') return '<span class="m-score">' + f(tGot) + '</span>';
      if (col.kind === 'sub' && col.c.name === 'Assignments' && col.c.got === null) return '<span class="m-chip wrap">Not ready yet</span>';
      if (col.kind === 'sub') return col.c.got === null ? '<span class="m-dash">—</span>' : '<span class="m-score">' + f(col.c.got) + '</span>';
      const x = col.x;
      if (x.mark !== null) return '<span class="m-score">' + f(x.mark) + '</span>';
      if (x.text) return '<span class="m-score m-text">' + DD.esc(x.text) + '</span>';
      if (x.heldOn) return '<span class="m-chip held wrap" title="Held on ' + heldText(x.heldOn) + '; marks will be updated soon">Held ' + heldText(x.heldOn) + ' · updated soon</span>';
      return '<span class="m-chip wrap">Not evaluated yet</span>';
    };
    const REPORT = m.reportOpen !== false; // admins can close mark queries (Settings › Mark reports)
    const cellAct = (col) => {
      if (col.kind !== 'item' || m.dereg) return '';
      const x = col.x;
      if (x.mark === null && !x.text) return '';
      const q = x.query;
      if (q && q.status !== 'Resolved') return '<span class="m-chip warn" title="Reported, being looked into">Reported</span>';
      if (!REPORT) return q ? '<span class="m-chip ok" title="Resolved">Resolved</span>' : '';
      return (q ? '<span class="m-chip ok" title="Resolved">Resolved</span>' : '') +
        (GCR && /assign/i.test(x.label) ? '<span class="m-gcr" title="Add a private comment on ' + DD.esc(x.label) + ' in Google Classroom">Comment in Classroom</span>'
          : '<button type="button" class="m-report" data-label="' + DD.esc(x.label) + '">Report</button>');   // assignment queries go through Google Classroom
    };
    const head1 = '<tr class="m-groups"><th class="m-rowlabel"></th>' + groups.map((g) => '<th colspan="' + g.span + '" class="' + g.cls + '">' + DD.esc(g.label) + '</th>').join('') + '</tr>';
    const head2 = '<tr class="m-cols"><th class="m-rowlabel"></th>' + cols.map((c) => '<th class="m-' + c.kind + '" title="' + DD.esc(c.full || c.label) + '">' +
      DD.esc(c.label) + '<small>/ ' + (c.max === undefined || c.max === null ? '?' : (typeof c.max === 'number' ? f(c.max) : c.max)) + '</small></th>').join('') + '</tr>';
    const rowMarks = '<tr class="m-marks"><th class="m-rowlabel">Your marks</th>' + cols.map((c) => '<td class="m-' + c.kind + '">' + cellMark(c) + '</td>').join('') + '</tr>';
    const anyAct = cols.some((c) => cellAct(c));
    const rowAct = anyAct ? '<tr class="m-acts"><th class="m-rowlabel">Problem?</th>' + cols.map((c) => '<td class="m-' + c.kind + '">' + cellAct(c) + '</td>').join('') + '</tr>' : '';
    // Phones: the same table turned on its side, one assessment per row, so nothing scrolls sideways.
    let gi = 0, left = groups.length ? groups[0].span : 0;
    const maxText = (c) => (c.max === undefined || c.max === null ? '?' : (typeof c.max === 'number' ? f(c.max) : c.max));
    const vRows = cols.map((c, i) => {
      if (i > 0 && left === 0) { gi += 1; left = groups[gi].span; }
      const g = groups[gi];
      const first = left === g.span;
      left -= 1;
      const head = first && g.span > 1 ? '<tr class="v-group ' + g.cls + '"><th colspan="' + (anyAct ? 3 : 2) + '">' + DD.esc(g.label) + '</th></tr>' : '';
      const name = c.kind === 'item' && g.span > 1 ? c.label : (c.kind === 'total' ? c.label : (c.kind === 'sub' ? c.label : g.label));
      return head + '<tr class="v-' + c.kind + (g.span > 1 && c.kind === 'item' ? ' v-in' : '') + '"><th title="' + DD.esc(c.full || c.label) + '">' + DD.esc(name) + '<small>/ ' + maxText(c) + '</small></th>' +
        '<td class="v-mark">' + cellMark(c) + '</td>' + (anyAct ? '<td class="v-act">' + cellAct(c) + '</td>' : '') + '</tr>';
    }).join('');
    const vTable = '<div class="mxv-wrap"><table class="mxv"><thead><tr><th>Assessment</th><th>Your marks</th>' + (anyAct ? '<th>Problem?</th>' : '') + '</tr></thead><tbody>' + vRows + '</tbody></table></div>';
    const reports = parts.filter((x) => x.query);
    const reportsList = reports.length ? '<div class="m-reports"><h4>Your reports</h4>' + reports.map((x) =>
      '<div class="m-rep"><b>' + DD.esc(x.label) + '</b> <span class="m-chip ' + (x.query.status === 'Resolved' ? 'ok' : 'warn') + '">' + DD.esc(x.query.status === 'Resolved' ? 'Resolved' : 'Being looked into') + '</span>' +
      (x.query.note ? '<div class="small">' + DD.esc(x.query.note) + '</div>' : '') + '</div>').join('') + '</div>' : '';
    const marksTable = '<div class="m-scroll"><table class="mx">' + '<thead>' + head1 + head2 + '</thead><tbody>' + rowMarks + rowAct + '</tbody></table></div>' + vTable +
      '<form class="m-repform" id="mRepForm" hidden><b id="mRepTitle"></b><textarea maxlength="1000" rows="3" placeholder="What looks wrong? For example: question 3 was not added to the total."></textarea>' +
      '<div class="mq-actions"><button class="btn primary sm" type="submit">Send</button><button class="btn sm" type="button" id="mRepCancel">Cancel</button>' +
      '<span class="small muted">Goes to the course instructors with your mark.</span></div></form>' +
      (!REPORT && !m.dereg ? '<p class="m-gcr-note"><b>Mark queries are now closed.</b> If something is still wrong, contact the course instructors.</p>' : '') +
      (GCR && REPORT && allAssigns.some(done) && !m.dereg ? '<p class="m-gcr-note"><b>Query about an assignment mark?</b> Add a private comment on that assignment in Google Classroom, ' +
        'saying which question and what you think was missed. The TA who evaluated it will look into it there.</p>' : '') + reportsList +
'';
    const totalTable = '';
    const scheme = '<details class="m-about"><summary>About these marks</summary>' +
      '<p class="small">Marks come from the course grade sheet. Only you can see yours. "Not evaluated yet" means that assessment has not been marked or released. The assignment average, and its share of the total, appears once all of your assignments are evaluated. ' +
      'If a mark looks wrong, press "Report" under it: the course instructors get it by email, and you see here when it is resolved. ' +
      (GCR ? 'For an assignment mark, add a private comment on that assignment in Google Classroom instead.' : '') + '</p>' +
      '<h4>How the ' + (FINAL ? 'total' : 'total so far') + ' is made</h4>' +
      '<div class="tablewrap"><table class="dtable"><thead><tr><th>Component</th><th>Considered</th><th>Marks</th><th class="num">Out of</th></tr></thead><tbody>' +
      '<tr><td>Quizzes</td><td>Both (2 of 2)</td><td>Q₁ + Q₂</td><td class="num">20</td></tr>' +
      '<tr><td>Assignments</td><td>All 3, once evaluated</td><td>(A₁ + A₂ + A₃) / 3</td><td class="num">10</td></tr>' +
      '<tr><td>Minor exam</td><td>—</td><td>Minor (/25)</td><td class="num">25</td></tr>' +
      (FINAL ? '<tr><td>Major exam</td><td>—</td><td>Major (/45)</td><td class="num">45</td></tr>' : '') +
      '<tr><td><b>' + (FINAL ? 'Total' : 'Pre-major total') + '</b></td><td></td><td></td><td class="num"><b>' + PRE_MAJOR + '</b></td></tr></tbody></table></div>' +
      '<p class="small muted">' + ((FINAL ? 'Total' : 'Total so far') + ' = ' + comp.map((c) => c.name === 'Assignments' ? 'assignment average' : c.name === 'Quizzes' ? 'quizzes' : c.name).join(' + ') + '. Out of ' + PRE_MAJOR) +
      '; a part not evaluated yet adds nothing until it is.</p></details>';
    const counted = [qDone.length ? 'quizzes' : '', aVals.length ? 'assignments' : '', val(minor) !== null ? 'Minor' : '', val(major) !== null ? 'Major' : ''].filter(Boolean);
    const shownText = counted.length ? 'Counted so far: ' + (counted.length > 1 ? counted.slice(0, -1).join(', ') + ' and ' + counted[counted.length - 1] : counted[0]) : 'Nothing evaluated yet';
    const summary = '<div class="m-summary"><div><span class="m-sum-label">' + (FINAL ? 'Total' : 'Pre-major total') + '</span>' +
      '<span class="m-sum-val">' + (tOf ? f(tGot) : '0') + '<small> / ' + PRE_MAJOR + '</small></span></div>' +
      '<div class="m-sum-meta">' + shownText + (allAssigns.length && !assignsDone ? '<span class="m-line">assignments are added once all are evaluated</span>' : '') + '</div></div>';
    box.innerHTML = deregNote + summary + marksTable + totalTable + scheme;
    wireQueries(m);
  }

  /** Under an evaluated mark: "Report a problem", or the state of the student's report about it. */
  function queryBlock(x, dereg) {
    const evaluated = x.mark !== null || !!x.text;
    if (!evaluated || dereg) return '';
    const q = x.query;
    const day = (t) => (t ? new Date(t.replace(' ', 'T') + ':00' + DD.offset(t)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
    if (q && q.status !== 'Resolved') {
      return '<div class="mq"><span class="tag warn">Reported on ' + DD.esc(day(q.time)) + ' · being looked into</span></div>';
    }
    return '<div class="mq">' +
      (q ? '<span class="tag">Resolved' + (q.note ? '' : '') + '</span>' + (q.note ? '<div class="small mq-note">' + DD.esc(q.note) + '</div>' : '') : '') +
      (/assign/i.test(x.label) ? '' : '<button type="button" class="linkish mq-open" data-label="' + DD.esc(x.label) + '">' + (q ? 'Report another problem' : 'Report a problem') + '</button>') +
      '<form class="mq-form" hidden><textarea maxlength="1000" rows="3" placeholder="What looks wrong? For example: question 3 was not added to the total."></textarea>' +
      '<div class="mq-actions"><button class="btn primary sm" type="submit">Send</button><button class="btn sm" type="button" data-cancel>Cancel</button>' +
      '<span class="small muted">Goes to the course instructors with your mark.</span></div></form></div>';
  }

  function wireQueries(m) {
    const form = $('#mRepForm');
    if (!form) return;
    let label = '';
    $('#marksBody').querySelectorAll('.m-report').forEach((btn) => btn.addEventListener('click', () => {
      label = btn.dataset.label;
      const it = m.items.find((x) => x.label === label);
      $('#mRepTitle').textContent = 'Report a problem with ' + label + (it && (it.mark !== null || it.text) ? ' (' + (it.mark !== null ? it.mark : it.text) + (it.max ? ' / ' + it.max : '') + ')' : '');
      form.hidden = false;
      form.querySelector('textarea').value = '';
      form.querySelector('textarea').focus();
      form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }));
    $('#mRepCancel').onclick = () => { form.hidden = true; };
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const comment = form.querySelector('textarea').value.trim();
      if (comment.length < 5) { DD.toast('Write what looks wrong.', 'error'); return; }
      const send = form.querySelector('[type=submit]');
      DD.busy(send, true, 'Sending…');
      try {
        await DD.api('/api/marks/query', { label, comment });
        DD.toast('Sent. The course team will look into it.');
        renderMarks(await DD.api('/api/marks'));
      } catch (e) {
        DD.toast(e.message, 'error');
        DD.busy(send, false);
      }
    };
  }


  function showTab() {
    if (on.open === false) { // student access is off: only the notice
      ['Ask', 'My', 'Att', 'Marks'].forEach((t) => { $('#view' + t).hidden = true; });
      $('#offNote').hidden = false;
      return;
    }
    // Marks is the landing tab; the doubt form is one tap away.
    const tab = location.hash === '#my' ? 'My' : location.hash === '#attendance' ? 'Att' : location.hash === '#ask' ? 'Ask' : 'Marks';
    if (!on[TAB_OF[tab]]) {
      const f = firstTab();
      if (!f) {
        ['Ask', 'My', 'Att', 'Marks'].forEach((t) => { $('#view' + t).hidden = true; });
        $('#offNote').hidden = false;
        return;
      }
      history.replaceState(null, '', location.pathname + location.search + HASH_OF[f]);
      return showTab();
    }
    $('#offNote').hidden = true;
    if (tab === 'Marks' && !marksLoaded) { marksLoaded = true; loadMarks(); }
    ['Ask', 'My', 'Att', 'Marks'].forEach((t) => {
      $('#view' + t).hidden = t !== tab;
      if (t === tab) $('#tab' + t).setAttribute('aria-current', 'page');
      else $('#tab' + t).removeAttribute('aria-current');
    });
    window.scrollTo(0, 0); // one section at a time on every screen size
  }

  // ───────── Data ─────────
  async function loadMy() {
    try {
      const data = await DD.api('/api/my');
      if (!meta) fillMeta(data);
      myItems = data.items || [];
      renderMy();
    } catch (e) {
      $('#myList').innerHTML = '<div class="card err">' + DD.esc(e.message) + '</div>';
      if (!meta) DD.toast(e.message, 'error');
    }
  }

  function fillMeta(data) {
    meta = data;
    (data.categories || []).forEach((c) => {
      $('#category').add(new Option(DD.en(c), c));
    });
    (data.modules || []).forEach((m) => $('#module').add(new Option(m, m)));
    const syncModule = () => {
      const on = $('#category').value === data.lectureCategory;
      $('#moduleField').hidden = !on;
      if (!on) $('#module').value = '';
    };
    $('#category').addEventListener('change', syncModule);
    syncModule();
    let saved = '';
    try { saved = localStorage.getItem('dd_medium') || ''; } catch { /* */ }
    $('#mediums').innerHTML = (data.mediums || []).map((m, i) =>
      '<label class="choice"><input type="radio" name="medium" value="' + DD.esc(m) + '"' +
      (m === saved ? ' checked' : '') + '><span>' + DD.esc(DD.en(m)) + '</span></label>').join('');
    restoreDraft();
  }

  // ───────── Attendance: the student's own row of the class register ─────────
  const MARK = {
    Y: { cls: 'y', sym: '✓', name: 'Present' },
    N: { cls: 'n', sym: '✗', name: 'Absent' },
    L: { cls: 'l', sym: 'L', name: 'Leave' },
    E: { cls: 'e', sym: 'E', name: 'Excused absent' },
    NA: { cls: 'na', sym: '–', name: 'Not applicable' },
    '': { cls: 'blank', sym: '·', name: 'Not recorded' },
  };

  /** "LHC110, Block E, Seat 12"; a hall read by rows gives "Row 3" and "Column 7" as they are. */
  function place(room, block, seat) {
    const parts = [room];
    if (block) parts.push(/^(row|block)\b/i.test(block) ? block : 'Block ' + block);
    if (seat) parts.push(/^(column|seat)\b/i.test(seat) ? seat : 'Seat ' + seat);
    return parts.join(', ');
  }

  /** A deregistered student is told, on every tab, that their marks will not be considered. */
  async function loadStatus() {
    try {
      const st = await DD.api('/api/my-status');
      if (st.dereg) { $('#deregText').textContent = st.dereg.text; $('#deregBar').hidden = false; }
    } catch { /* no notice */ }
  }

  async function loadSeat() {
    try {
      const s = await DD.api('/api/seat');
      const exams = s.exams || [];
      if (!s.classroom && !exams.length) return;
      const box = $('#seatBox');
      box.innerHTML = '<h3 class="att-h">My seat</h3><div class="seat-cards">' +
        (s.classroom ? '<div class="seat-card"><span class="small muted">Classroom</span><b>' + DD.esc(place(s.classroom.room, s.classroom.block)) + '</b><span class="small muted">Sit anywhere in your block.</span></div>' : '') +
        exams.map((e) => '<div class="seat-card exam"><span class="small muted">' + DD.esc(e.exam + (e.when ? ' · ' + e.when : '')) + '</span><b>' +
          DD.esc(place(e.room, e.block, e.seat)) + '</b></div>').join('') + '</div>';
      box.hidden = false;
    } catch { /* seating is optional: say nothing */ }
  }

  async function loadAttendance() {
    if (on.open === false) return;
    loadStatus();
    if (!on.attendance) return;
    if (on.seat) loadSeat();
    const box = $('#attBody');
    try {
      renderAttendance(await DD.api('/api/attendance'));
    } catch (e) {
      box.innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
    }
  }

  // Notice levels follow absences (5, 9, 13), as in the course's attendance mail.
  const LEVEL = {
    L1: 'Attendance notice: you have missed {n} classes.',
    L2: 'Second attendance notice: you have now missed {n} classes.',
    L3: 'Final attendance notice: you have missed {n} classes. Please meet the course instructor before the next class.',
  };

  /** Running percentage after each class held, against the requirement line. */
  function trend(a) {
    const pts = [];
    let y = 0, n = 0;
    a.sessions.forEach((s) => {
      if (s.mark === 'Y') y++; else if (s.mark === 'N' || s.mark === 'L') n++; // leave counts as not attended
      if (y + n) pts.push({ label: s.label, date: s.date, p: y / (y + n) * 100 });
    });
    if (pts.length < 2) return '';
    const W = 640, H = 170, L = 34, R = 10, T = 10, B = 22;
    const lo = Math.max(0, Math.min(a.threshold - 10, ...pts.map((q) => q.p)) - 5);
    const x = (i) => L + i * (W - L - R) / (pts.length - 1);
    const yy = (v) => T + (100 - v) * (H - T - B) / (100 - lo);
    const path = pts.map((q, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + yy(q.p).toFixed(1)).join(' ');
    const ticks = [lo, a.threshold, 100].filter((v, i, xs) => xs.indexOf(v) === i);
    const last = pts[pts.length - 1];
    const step = Math.ceil(pts.length / 8);
    return '<h3 class="att-h">How it has moved</h3><div class="att-trend"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Attendance after each class, now ' +
      Math.round(last.p) + '%">' +
      ticks.map((v) => '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy(v) + '" y2="' + yy(v) + '" stroke="currentColor" stroke-opacity="' + (v === a.threshold ? '.55' : '.12') +
        '"' + (v === a.threshold ? ' stroke-dasharray="5 4"' : '') + '/><text x="' + (L - 6) + '" y="' + (yy(v) + 4) + '" text-anchor="end" font-size="11" fill="currentColor" fill-opacity=".6">' +
        Math.round(v) + '%</text>').join('') +
      pts.map((q, i) => (i % step === 0 || i === pts.length - 1 ? '<text x="' + x(i) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="10.5" fill="currentColor" fill-opacity=".55">' +
        DD.esc(q.label) + '</text>' : '')).join('') +
      '<path d="' + path + '" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round"/>' +
      pts.map((q, i) => '<circle cx="' + x(i) + '" cy="' + yy(q.p) + '" r="' + (i === pts.length - 1 ? 4.5 : 2.5) + '" fill="var(--accent)"><title>' +
        DD.esc(q.label + (q.date ? ' · ' + q.date : '') + ': ' + (Math.round(q.p * 10) / 10) + '%') + '</title></circle>').join('') +
      '</svg></div>';
  }

  /** What the next classes do to the figure. */
  function forecast(a) {
    const t = a.threshold / 100, p = a.present, c = a.present + a.absent + (a.leave || 0);
    if (!c || !a.remaining) return '';
    const r1 = (v) => Math.round(v * 10) / 10 + '%';
    const cells = ['<div>If you attend the next class<b>' + r1((p + 1) / (c + 1) * 100) + '</b></div>',
      '<div>If you miss the next class<b>' + r1(p / (c + 1) * 100) + '</b></div>'];
    if (a.percent >= a.threshold) {
      const spare = Math.max(0, Math.floor(p / t - c + 1e-9));
      cells.push('<div>Classes you could miss and still have ' + a.threshold + '%<b>' + Math.min(spare, a.remaining) + '</b></div>');
    } else if (a.canReach) {
      cells.push('<div>Classes in a row to get back to ' + a.threshold + '%<b>' + a.toRecover + '</b></div>');
    } else {
      cells.push('<div>The most you can still reach<b>' + a.bestPossible + '%</b></div>');
    }
    return '<div class="att-forecast">' + cells.join('') + '</div>';
  }

  function renderAttendance(a) {
    const box = $('#attBody');
    if (!a.found) {
      box.innerHTML = '<div class="empty">Your roll number is not on the class register yet. If you attend ' + DD.esc(course) + ' classes, tell your TA.</div>';
      return;
    }
    if (!a.held) {
      box.innerHTML = '<div class="empty">No classes have been marked yet.</div>';
      return;
    }
    const ok = a.percent !== null && a.percent >= a.threshold;
    const state = ok ? 'good' : a.canReach ? 'warn' : 'bad';
    const msg = ok
      ? 'You meet the ' + a.threshold + '% attendance requirement.'
      : a.canReach
        ? 'You are below ' + a.threshold + '%. Attend the next ' + a.toRecover + ' class' + (a.toRecover === 1 ? '' : 'es') +
          ' in a row to get back to ' + a.threshold + '%.'
        : 'You are below ' + a.threshold + '%, and with ' + a.remaining + ' class' + (a.remaining === 1 ? '' : 'es') +
          ' left the most you can reach is ' + a.bestPossible + '%. Please meet the course instructors.';
    const icon = ok ? '✓' : '!';
    $('#attSub').textContent = 'From the ' + course + ' class register' + (a.batch ? ' · ' + a.batch + ' batch' : '') +
      (a.asOf ? ' · up to the class on ' + a.asOf : '') + '.';
    const stat = (label, value, cls) => '<div class="att-stat' + (cls ? ' ' + cls : '') + '"><b>' + DD.esc(String(value)) + '</b><span>' + DD.esc(label) + '</span></div>';
    box.innerHTML =
      '<div class="att-top">' +
      '<div class="att-pct ' + state + '"><b>' + (a.percent === null ? '—' : a.percent + '%') + '</b><span>attendance</span></div>' +
      '<div class="att-stats">' +
      stat('Present', a.present, 'y') + stat('Absent', a.absent, 'n') + (a.leave ? stat('Leave', a.leave, 'l') : '') +
      (a.excused ? stat('Excused absent', a.excused, 'e') : '') + stat('Classes held', a.held) +
      (a.remaining ? stat('Still to come', a.remaining) : '') + '</div></div>' +
      '<div class="att-msg ' + state + '" role="status"><span class="ico" aria-hidden="true">' + icon + '</span>' + DD.esc(msg) + '</div>' +
      (LEVEL[a.level] ? '<div class="att-msg level ' + (a.level === 'L3' ? 'bad' : 'warn') + '"><span class="ico" aria-hidden="true">' + a.level.slice(1) +
        '</span>' + DD.esc(LEVEL[a.level].replace('{n}', a.absent)) + '</div>' : '') +
      trend(a) + forecast(a) +
      '<h3 class="att-h">Class by class</h3>' +
      '<div class="att-grid">' + a.sessions.map((s) => {
        const m = MARK[s.mark] || MARK[''];
        return '<div class="att-cell ' + m.cls + '" title="' + DD.esc(s.label + (s.date ? ' · ' + s.date : '') + ': ' + m.name) + '">' +
          '<span class="sym" aria-hidden="true">' + m.sym + '</span><span class="lbl">' + DD.esc(s.label) + '</span>' +
          '<span class="dt">' + DD.esc(s.date) + '</span><span class="sr">' + DD.esc(m.name) + '</span></div>';
      }).join('') + '</div>' +
      '<div class="att-legend">' + ['Y', 'N', 'L', 'E', 'NA'].map((k) =>
        '<span><i class="att-cell ' + MARK[k].cls + '" aria-hidden="true">' + MARK[k].sym + '</i>' + MARK[k].name + '</span>').join('') + '</div>' +
      '<p class="small muted att-note">Leave (L) counts as a class not attended, as in the register. Excused absences (E), for example with a medical certificate, are not counted against you. ' +
      'If a mark looks wrong, tell your TA. The register is updated after each class.</p>';
  }

  // ───────── Draft: an unsent doubt survives closing the tab ─────────
  function saveDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      const d = { doubt: $('#doubt').value, category: $('#category').value, module: $('#module').value };
      try {
        if (d.doubt.trim()) localStorage.setItem(draftKey, JSON.stringify(d));
        else localStorage.removeItem(draftKey);
        $('#draftNote').hidden = !d.doubt.trim();
      } catch { /* storage off: no drafts */ }
    }, 500);
  }

  function clearDraft() {
    clearTimeout(draftTimer);
    try { localStorage.removeItem(draftKey); } catch { /* storage off */ }
    $('#draftNote').hidden = true;
  }

  function restoreDraft() {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(draftKey) || 'null'); } catch { /* unreadable: ignore */ }
    if (!d || !String(d.doubt || '').trim() || $('#doubt').value) return;
    $('#doubt').value = d.doubt;
    if ([...$('#category').options].some((o) => o.value === d.category)) {
      $('#category').value = d.category;
      $('#category').dispatchEvent(new Event('change'));
    }
    if ([...$('#module').options].some((o) => o.value === d.module)) $('#module').value = d.module;
    $('#doubt').dispatchEvent(new Event('input'));
    $('#draftNote').hidden = false;
    DD.toast('Your unsent draft was restored.');
  }

  function doubtCard(d) {
    const answered = d.answer || d.resolvedVia || d.answerFiles;
    const canFollow = answered && d.status !== 'Closed';
    const canDelete = !d.repliedAt && !d.resolvedVia;
    const canEdit = d.status === 'Open' && !answered; // until a TA picks it up
    const text = String(d.doubt || '');
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l.trim());
    const title = at < 0 ? '' : lines[at].trim();
    // The first line is the card's title; the body shows what follows (or the full line if it was cut short).
    const rest = (at < 0 ? '' : lines.slice(at + 1).join('\n').trim()) || (title.length > 90 ? title : '');
    const open = openCards.has(d.id);
    const by = d.answeredBy ? ' (by ' + DD.esc(d.answeredBy) + ')' : '';
    return '<article class="dcard" data-id="' + DD.esc(d.id) + '" data-open="' + open + '">' +
      '<button class="dhead" type="button" aria-expanded="' + open + '">' +
      '<span class="drow"><span class="did">#' + DD.esc(d.id) + '</span>' +
      '<span class="pill s-' + DD.esc(String(d.status || 'Open').toLowerCase()) + '">' + DD.esc(STATUS_LABEL[d.status] || d.status) + '</span>' +
      '<span class="dtime">' + DD.esc(DD.fmt(d.submitted)) + '</span></span>' +
      '<span class="dtitle">' + (title ? DD.esc(title.length > 90 ? title.slice(0, 90) + '…' : title) : 'Doubt asked with a photo') + '</span>' +
      '<span class="tags">' +
      (d.module ? '<span class="tag mod">' + DD.esc(d.module) + '</span>' : '') +
      (d.category ? '<span class="tag">' + DD.esc(DD.en(d.category)) + '</span>' : '') +
      (d.photos ? '<span class="tag">📎 ' + d.photos + '</span>' : '') + '</span>' +
      '<span class="chev">' + ICON.chevron + '</span></button>' +
      (rest ? '<div class="dtext text math">' + DD.esc(rest) + '</div>' : '') +
      '<div class="dbody">' +
      (answered
        ? '<div class="solution"><div class="shead">' + ICON.check +
          '<b>' + (d.resolvedVia ? DD.esc(d.resolvedVia) : 'Solution') + by + '</b>' +
          (d.repliedAt ? '<span class="dtime">' + DD.esc(DD.fmt(d.repliedAt)) + '</span>' : '') + '</div>' +
          (d.answer ? '<div class="text math">' + DD.esc(d.answer) + '</div>' : '') +
          DD.answerFilesHtml(d.id, d.answerFiles) + '</div>'
        : '<p class="small muted pending">' + (d.status === 'Escalated'
          ? 'Forwarded to the instructor.' : d.status === 'Claimed' ? 'A TA is working on this.' : 'Waiting for a TA.') + '</p>') +
      (canFollow
        ? '<details class="follow"><summary>Still unclear? Ask a follow-up</summary>' +
          '<textarea maxlength="3000" placeholder="What is still not clear?"></textarea>' +
          '<button class="btn primary sm" type="button" data-follow="' + DD.esc(d.id) + '">Send follow-up</button></details>'
        : '') +
      (canEdit || canDelete
        ? '<div class="actions">' +
          (canEdit ? '<button class="btn sm" type="button" data-edit="' + DD.esc(d.id) + '">Edit doubt</button>' : '') +
          (canDelete ? '<button class="btn danger sm" type="button" data-del="' + DD.esc(d.id) + '">Delete doubt</button>' : '') +
          '</div>'
        : '') +
      '</div></article>';
  }

  function renderMy() {
    const n = myItems.length;
    $('#myCount').textContent = n ? '(' + n + ')' : '';
    $('#myCount2').textContent = n ? '(' + n + ')' : '';
    $('#sort').hidden = n < 2;
    const list = $('#myList');
    if (!n) {
      list.innerHTML = '<div class="empty">You haven\'t asked any doubts yet.<br><a href="#ask">Ask your first one →</a></div>';
      return;
    }
    const items = sortOrder === 'old' ? myItems.slice().reverse() : myItems; // the server sends newest first
    if (firstRender) { openCards.add(items[0].id); firstRender = false; }
    list.innerHTML = items.map(doubtCard).join('');
    list.querySelectorAll('.math').forEach(DD.renderMath);
    DD.fixFileImages(list);
    list.querySelectorAll('.dhead').forEach((btn) => btn.addEventListener('click', () => {
      const card = btn.closest('.dcard');
      const open = card.dataset.open !== 'true';
      card.dataset.open = open;
      btn.setAttribute('aria-expanded', open);
      if (open) openCards.add(card.dataset.id); else openCards.delete(card.dataset.id);
    }));
    list.querySelectorAll('[data-follow]').forEach((btn) => btn.addEventListener('click', () => followUp(btn)));
    list.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', () => deleteDoubt(btn)));
    list.querySelectorAll('[data-edit]').forEach((btn) => btn.addEventListener('click', () => editDoubt(btn)));
  }

  /** Turns a card's body into a small form for changing the text, type and module of an unclaimed doubt. */
  function editDoubt(btn) {
    const d = myItems.find((x) => x.id === btn.dataset.edit);
    const body = btn.closest('.dbody');
    if (!d || !meta) return;
    const opts = (list, current) => list.map((v) =>
      '<option value="' + DD.esc(v) + '"' + (v === current ? ' selected' : '') + '>' + DD.esc(DD.en(v)) + '</option>').join('');
    body.innerHTML =
      '<div class="editor"><div class="row2">' +
      '<div class="field"><label>Type of doubt</label><select class="e-cat">' + opts(meta.categories || [], d.category) + '</select></div>' +
      '<div class="field e-modf"><label>Lecture module</label><select class="e-mod"><option value="">Select the relevant lecture module…</option>' +
      opts(meta.modules || [], d.module) + '</select></div></div>' +
      '<div class="field"><label>Your doubt</label><textarea class="e-text" maxlength="5000"></textarea></div>' +
      '<div class="actions"><button class="btn primary sm" type="button" data-save>Save changes</button>' +
      '<button class="btn sm" type="button" data-cancel>Cancel</button></div></div>';
    const cat = body.querySelector('.e-cat'), mod = body.querySelector('.e-mod'), text = body.querySelector('.e-text');
    text.value = d.doubt || '';
    text.before(DD.mathBar(text));
    const sync = () => { body.querySelector('.e-modf').hidden = cat.value !== meta.lectureCategory; };
    cat.addEventListener('change', sync);
    sync();
    text.focus();
    body.querySelector('[data-cancel]').addEventListener('click', renderMy);
    body.querySelector('[data-save]').addEventListener('click', async (ev) => {
      const lecture = cat.value === meta.lectureCategory;
      if (lecture && !mod.value) { DD.toast('Please choose the lecture module.', 'error'); mod.focus(); return; }
      DD.busy(ev.target, true, 'Saving…');
      try {
        await DD.api('/api/edit', { id: d.id, doubt: text.value.trim(), category: cat.value, module: lecture ? mod.value : '' });
        DD.toast(d.id + ' updated.');
        await loadMy();
      } catch (e) {
        DD.toast(e.message, 'error');
        DD.busy(ev.target, false);
        if (e.status === 409 || e.status === 404) loadMy();
      }
    });
  }

  async function deleteDoubt(btn) {
    const id = btn.dataset.del;
    if (!confirm('Delete ' + id + '? TAs will no longer see it. This cannot be undone.')) return;
    DD.busy(btn, true, 'Deleting…');
    try {
      await DD.api('/api/delete', { id });
      DD.toast(id + ' deleted.');
      await loadMy();
    } catch (e) {
      DD.toast(e.message, 'error');
      DD.busy(btn, false);
      if (e.status === 409 || e.status === 404) loadMy();
    }
  }

  async function followUp(btn) {
    const box = btn.closest('details').querySelector('textarea');
    const text = box.value.trim();
    if (!text) { box.focus(); return; }
    DD.busy(btn, true, 'Sending…');
    try {
      await DD.api('/api/followup', { id: btn.dataset.follow, text });
      DD.toast('Follow-up sent.');
      await loadMy();
    } catch (e) {
      DD.toast(e.message, 'error');
      DD.busy(btn, false);
    }
  }

  // ───────── Form ─────────
  function wireForm() {
    $('#files').addEventListener('change', async (ev) => {
      const picked = Array.from(ev.target.files || []);
      ev.target.value = '';
      for (const f of picked) {
        if (files.length >= MAX_FILES) { DD.toast('You can attach up to ' + MAX_FILES + ' files.', 'error'); break; }
        try {
          files.push(await DD.prepareFile(f));
        } catch (e) {
          DD.toast(e.message, 'error');
        }
      }
      renderThumbs();
    });

    $('#previewBtn').addEventListener('click', () => {
      const p = $('#preview');
      p.hidden = !p.hidden;
      if (!p.hidden) {
        p.textContent = $('#doubt').value || 'Nothing to preview yet.';
        DD.renderMath(p);
      }
    });
    const count = () => { $('#doubtCount').textContent = $('#doubt').value.length + ' / ' + $('#doubt').maxLength; };
    count();
    $('#doubt').before(DD.mathBar($('#doubt')));
    DD.pasteImages($('#doubt'), (f) => {
      if (files.length >= MAX_FILES) return DD.toast('You can attach up to ' + MAX_FILES + ' files.', 'error');
      files.push(f);
      renderThumbs();
      DD.toast('Image attached.');
    });
    $('#category').addEventListener('change', saveDraft);
    $('#module').addEventListener('change', saveDraft);
    $('#sort').addEventListener('change', (ev) => { sortOrder = ev.target.value; renderMy(); });
    $('#doubt').addEventListener('input', () => {
      count();
      saveDraft();
      const p = $('#preview');
      if (!p.hidden) { p.textContent = $('#doubt').value; DD.renderMath(p); }
    });

    $('#form').addEventListener('submit', submit);
    $('#askAnother').addEventListener('click', () => {
      $('#done').hidden = true;
      applyClosed();
      $('#doubt').focus();
    });
  }

  function renderThumbs() {
    DD.renderPending($('#thumbs'), files,
      (i) => { files.splice(i, 1); renderThumbs(); },
      async (i) => {
        const marked = await DD.annotate(files[i]);
        if (marked) { files[i] = marked; renderThumbs(); }
      });
  }

  function formError(msg, focusEl) {
    const el = $('#formErr');
    el.textContent = msg;
    el.hidden = !msg;
    if (focusEl) focusEl.focus();
  }

  async function submit(ev) {
    if (closed && !isStaff) { ev.preventDefault(); return; }
    ev.preventDefault();
    formError('');
    const medium = (document.querySelector('input[name=medium]:checked') || {}).value || '';
    const body = {
      name: $('#name').value.trim(),
      roll: $('#roll').value.trim().toUpperCase(),
      medium,
      category: $('#category').value,
      module: $('#module').value,
      doubt: $('#doubt').value.trim(),
      files: files.map(({ name, type, data }) => ({ name, type, data })),
    };
    if (!body.name) return formError('Please enter your name.', $('#name'));
    if (!body.roll || (meta && meta.rollPattern && !new RegExp(meta.rollPattern).test(body.roll))) {
      return formError('Please enter a valid roll number, e.g. B25CS1001.', $('#roll'));
    }
    if (!body.medium) return formError('Please choose your batch.');
    if (!body.category) return formError('Please choose the type of doubt.', $('#category'));
    if (meta && body.category === meta.lectureCategory && !body.module) {
      return formError('Please choose the lecture module.', $('#module'));
    }
    if (!body.doubt && !body.files.length) return formError('Type your doubt or attach a photo.', $('#doubt'));

    const btn = $('#submitBtn');
    DD.busy(btn, true, 'Submitting…');
    try {
      const res = await DD.api('/api/doubts', body);
      try {
        localStorage.setItem('dd_roll', body.roll);
        localStorage.setItem('dd_medium', body.medium);
      } catch { /* storage off */ }
      clearDraft();
      $('#doneId').textContent = res.id;
      $('#done').hidden = false;
      $('#form').hidden = true;
      $('#doubt').value = '';
      $('#doubt').dispatchEvent(new Event('input')); // resets the character counter
      $('#preview').hidden = true;
      files = [];
      renderThumbs();
      window.scrollTo(0, 0);
      loadMy();
    } catch (e) {
      formError(e.message);
    } finally {
      DD.busy(btn, false);
    }
  }
})();
