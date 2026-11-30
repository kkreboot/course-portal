/* TA dashboard: queue, claim, answer, escalate. */
(() => {
  const $ = (s) => document.querySelector(s);
  const FILTERS = [
    ['Open', 'Open', (d) => d.status === 'Open'],
    ['Mine', 'Mine', (d, me) => d.claimedBy === me.name && (d.status === 'Claimed' || d.status === 'Escalated')],
    ['Claimed', 'Claimed', (d) => d.status === 'Claimed'],
    ['Escalated', 'Escalated', (d) => d.status === 'Escalated'],
    ['Answered', 'Answered', (d) => d.status === 'Answered'],
    ['Closed', 'Closed', (d) => d.status === 'Closed'],
    ['All', 'All', () => true],
  ];

  let me = null;
  let items = [];
  let resolvedOptions = [];
  let replies = [];    // saved replies shared by all staff: { title, text }
  let filter = 'Open';
  let selected = null;
  const drafts = {};
  const pending = {};  // doubt id → files picked for the answer but not yet saved
  const MAX_ANSWER_FILES = 3;
  let lastSync = 0;

  init().catch((e) => { $('#loading').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>'; });

  let idPrefix = 'DD';
  async function init() {
    const cfg = await DD.getConfig();
    idPrefix = (cfg.courseInfo && cfg.courseInfo.idPrefix) || idPrefix;
    document.querySelectorAll('.course').forEach((el) => { el.textContent = cfg.course; });
    document.querySelectorAll('.domain-at').forEach((el) => { el.textContent = cfg.domain ? '@' + cfg.domain : 'institute'; });
    document.title = cfg.course + ' Portal — TA';
    const d = DD.deadline(cfg.submissionsClose);
    if (d) {
      $('#deadlineLead').innerHTML = (d.closed ? 'Doubt submission closed on ' : 'Students can submit doubts till ') +
        '<span class="when">' + DD.esc(d.when) + '.</span>';
      $('#deadlineSub').textContent = d.closed
        ? 'No new doubts will arrive. Follow-ups on answered doubts can still come in.'
        : 'After this, the portal stops accepting new doubts. Follow-ups on answered doubts stay open.';
      $('#deadline').classList.toggle('closed', d.closed);
      $('#deadline').hidden = true; // TAs see no deadline banner; the deadline is set in Admin › Settings
    }
    const user = await DD.me();
    $('#loading').hidden = true;
    if (!user) {
      $('#signin').hidden = false;
      await DD.renderSignIn($('#gbtn'), (u) => { $('#signin').hidden = true; start(u); });
      return;
    }
    start(user);
  }

  /** The TA's own weekly duty and exam postings, from the TA duty tab of the course sheet. */
  async function loadDuty() {
    let d;
    try { d = await DD.api('/api/my-duty'); } catch { return; }
    if (!d.weekly.length && !d.exams.length) return;
    const where = (x) => [x.room, x.block && x.block !== '-' ? (/^(row|block)\b/i.test(x.block) ? x.block : 'Block ' + x.block) : (x.room ? 'whole room' : '')].filter(Boolean).join(', ');
    const exams = {};
    d.exams.forEach((x) => { (exams[x.exam] = exams[x.exam] || { when: x.when, rows: [] }).rows.push(x); });
    $('#dutyBody').innerHTML =
      (d.weekly.length ? '<h3 class="att-h">Every week</h3>' + d.weekly.map((w) => '<div class="duty-row"><b>' + DD.esc(w.duty) + '</b>' +
        (w.day ? ' · ' + DD.esc(w.day) : '') + (w.detail ? '<div class="small muted">' + DD.esc(w.detail) + '</div>' : '') + '</div>').join('') : '') +
      Object.keys(exams).map((k) => '<h3 class="att-h">' + DD.esc(k) + (exams[k].when ? ' · ' + DD.esc(exams[k].when) : '') + '</h3>' +
        exams[k].rows.map((x) => '<div class="duty-row"><b>' + DD.esc(x.duty) + '</b>' + (where(x) ? ' · ' + DD.esc(where(x)) : '') +
          (x.detail ? '<div class="small muted">' + DD.esc(x.detail) + '</div>' : '') + '</div>').join('')).join('');
    $('#dutySum').textContent = [d.weekly.map((w) => w.duty + (w.day ? ' (' + w.day + ')' : '')).join(', '), Object.keys(exams).length ? Object.keys(exams).length + ' exam posting' + (Object.keys(exams).length === 1 ? '' : 's') : '']
      .filter(Boolean).join(' · ');
    $('#duty').hidden = false;
  }

  /** Mark queries an admin has passed to this TA. */
  async function loadMyQueries() {
    let items;
    try { items = (await DD.api('/api/my-mark-queries')).items || []; } catch { return; }
    renderMyQueries(items);
  }
  function renderMyQueries(items) {
    if (!items.length) { $('#tmq').hidden = true; return; }
    const open = items.filter((q) => q.status !== 'Resolved');
    $('#tmqCount').textContent = open.length ? open.length + ' open' : 'all resolved';
    $('#tmqBody').innerHTML = items.map((q) => '<div class="mq-row' + (q.status === 'Resolved' ? ' done' : '') + '">' +
      '<div class="mq-head"><b>' + DD.esc(q.assessment) + ': ' + DD.esc(q.mark) + '</b><span>' + DD.esc(q.roll) + ' ' + DD.esc(q.name) + (q.batch ? ' · ' + DD.esc(q.batch) : '') + '</span>' +
      '<span class="small muted">' + DD.esc(q.id + ' · ' + q.time) + '</span><span class="tag ' + (q.status === 'Resolved' ? '' : 'warn') + '">' + DD.esc(q.status) + '</span></div>' +
      '<p class="mq-comment">' + DD.esc(q.comment) + '</p>' +
      (q.status === 'Resolved' ? '<p class="small muted">Resolved on ' + DD.esc(q.resolvedAt) + (q.note ? ': ' + DD.esc(q.note) : '') + '</p>' +
        '<p class="small">' + (q.notifiedAt === 'Not emailed' ? '<span class="tag">Resolved without email</span>' : q.notifiedAt ? '<span class="tag">Student emailed</span> <span class="muted">' + DD.esc(q.notifiedAt) + '</span>'
          : '<span class="tag warn">Student not emailed yet</span> <button class="btn sm" type="button" data-tnotify="' + DD.esc(q.id) + '">Email resolution</button>') + '</p>' :
        '<div class="mq-do"><input type="text" maxlength="500" placeholder="Note for the student, e.g. Rechecked, corrected to 8 / 10">' +
        '<button class="btn primary sm" type="button" data-tmq="' + DD.esc(q.id) + '">Resolve &amp; email student</button>' +
        '<button class="btn sm" type="button" data-tmq="' + DD.esc(q.id) + '" data-silent="1">Resolve, no email</button>' +
        '<a class="btn sm" href="mailto:' + DD.esc(DD.emailOf(q.roll)) + '?subject=' + encodeURIComponent('Your query about ' + q.assessment + ' (' + q.id + ')') + '">Email student</a></div>') +
      '</div>').join('');
    $('#tmqBody').querySelectorAll('[data-tmq]').forEach((btn) => btn.addEventListener('click', async () => {
      const note = btn.parentElement.querySelector('input').value.trim();
      if (!note) { DD.toast('Add a short note for the student.', 'error'); return; }
      DD.busy(btn, true, 'Saving…');
      try {
        const items = (await DD.api('/api/my-mark-queries', { id: btn.dataset.tmq, status: 'Resolved', note, silent: !!btn.dataset.silent })).items || [];
        const done = items.find((x) => x.id === btn.dataset.tmq);
        renderMyQueries(items);
        if (btn.dataset.silent) DD.toast('Resolved. No email sent.');
        else DD.toast(done && done.notifiedAt ? 'Resolved, and the student has been emailed your note.' : 'Resolved, but the email failed. Use Email resolution to retry.',
          done && done.notifiedAt ? undefined : 'error');
      } catch (e) { DD.toast(e.message, 'error'); DD.busy(btn, false); }
    }));
    $('#tmqBody').querySelectorAll('[data-tnotify]').forEach((btn) => btn.addEventListener('click', async () => {
      DD.busy(btn, true, 'Sending…');
      try {
        const r = await DD.api('/api/my-mark-queries', { notify: true, ids: [btn.dataset.tnotify] });
        renderMyQueries(r.items || []);
        DD.toast(r.sent ? 'Student emailed with your note.' : 'Not sent: ' + ((r.failed || [])[0] || 'already emailed.'), r.sent ? undefined : 'error');
      } catch (e) { DD.toast(e.message, 'error'); DD.busy(btn, false); }
    }));
    $('#tmq').hidden = false;
  }

  async function start(user) {
    DD.userBadge($('#user'), user);
    if (!user.staff) {
      $('#deniedEmail').textContent = user.email;
      $('#denied').hidden = false;
      $('#deniedOut').addEventListener('click', DD.logout);
      $('#refresh').hidden = true;
      return;
    }
    $('#app').hidden = false;
    document.querySelectorAll('.js-stats').forEach((a) => { a.hidden = false; });
    document.querySelectorAll('.js-admin').forEach((a) => { a.hidden = !user.admin && !user.viewer; });
    loadDuty();
    loadMyQueries();
    const h = decodeURIComponent(location.hash.slice(1));
    if (/^[A-Z][A-Z0-9]{0,7}-\d+$/.test(h)) { selected = h; filter = 'All'; }

    $('#refresh').addEventListener('click', () => load(false));
    $('#q').addEventListener('input', renderList);
    $('#fMedium').addEventListener('change', renderList);
    $('#fCategory').addEventListener('change', renderList);
    window.addEventListener('popstate', () => { if (!location.hash) closeDetail(); });

    await load(false);
    setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastSync > 55000) load(true);
    }, 15000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastSync > 30000) load(true);
    });
  }

  async function load(silent) {
    const btn = $('#refresh');
    if (!silent) DD.busy(btn, true, 'Loading…');
    try {
      const data = await DD.api('/api/queue');
      me = data.me;
      items = data.items || [];
      resolvedOptions = data.resolvedVia || [];
      replies = data.replies || [];
      lastSync = Date.now();
      fillFilters(data);
      renderChips();
      renderList();
      // Don't yank the editor away from someone who is typing.
      const typing = silent && document.activeElement && $('#detail').contains(document.activeElement);
      if (!typing) renderDetail();
      $('#synced').textContent = 'Updated ' + new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      if (e.status === 401) location.reload();
      else DD.toast(e.message, 'error');
    } finally {
      if (!silent) DD.busy(btn, false);
    }
  }

  function fillFilters(data) {
    const med = $('#fMedium');
    if (med.options.length === 1) {
      (data.mediums || []).forEach((m) => med.add(new Option(m, m)));
    }
    const cat = $('#fCategory');
    if (cat.options.length === 1) {
      (data.categories || []).forEach((c) => {
        cat.add(new Option(DD.en(c), c));
        if (c === data.lectureCategory) {
          (data.modules || []).forEach((m) => cat.add(new Option('\u00a0\u00a0' + m, 'module:' + m)));
        }
      });
    }
  }

  // ───────── List ─────────
  function renderChips() {
    const scrolled = $('#chips').scrollLeft; // on phones the row scrolls sideways; keep its place across re-renders
    $('#chips').innerHTML = FILTERS.map(([key, label, fn]) => {
      const n = items.filter((d) => fn(d, me)).length;
      return '<button class="chip" type="button" data-f="' + key + '" aria-pressed="' + (filter === key) + '">' +
        label + (key !== 'All' ? '<span class="n">' + n + '</span>' : '') + '</button>';
    }).join('');
    $('#chips').scrollLeft = scrolled;
    $('#chips').querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
      filter = b.dataset.f;
      renderChips();
      renderList();
    }));
  }

  function visible() {
    const fn = FILTERS.find((f) => f[0] === filter)[2];
    const q = $('#q').value.trim().toLowerCase();
    const med = $('#fMedium').value;
    const cat = $('#fCategory').value;
    const list = items.filter((d) => fn(d, me) &&
      (!med || String(d.medium).startsWith(med)) &&
      (!cat || (cat.startsWith('module:') ? d.module === cat.slice(7) : d.category === cat)) &&
      (!q || [d.id, d.name, d.roll, d.email, d.doubt, d.reference, d.module, d.claimedBy].join(' ').toLowerCase().includes(q)));
    // Oldest first for work queues, newest first for history.
    if (['Open', 'Mine', 'Claimed', 'Escalated'].includes(filter)) list.reverse();
    return list;
  }

  function renderList() {
    const list = visible();
    const box = $('#list');
    if (!list.length) {
      box.innerHTML = '<div class="empty">' + (filter === 'Open' ? 'No open doubts. 🎉' : 'Nothing here.') + '</div>';
      return;
    }
    box.innerHTML = list.map((d) =>
      '<button class="item" type="button" data-id="' + DD.esc(d.id) + '" aria-current="' + (d.id === selected) + '">' +
      '<div class="l1"><span class="id">' + DD.esc(d.id) + '</span>' + DD.pill(d.status) +
      (d.photos.length ? '<span title="Attachments">📎' + d.photos.length + '</span>' : '') +
      '<span class="t">' + DD.esc(DD.ago(d.submitted)) + '</span></div>' +
      '<div class="l2">' + DD.esc(firstLine(d.doubt) || '(photo only)') + '</div>' +
      '<div class="tags">' +
      (d.module ? '<span class="tag mod">' + DD.esc(shortModule(d.module)) + '</span>' : '') +
      '<span class="tag">' + DD.esc(shortCat(d.category)) + '</span>' +
      (d.duplicateOf ? '<span class="tag">Same as ' + DD.esc(d.duplicateOf) + '</span>' : '') + '</div>' +
      '<div class="l3">' + DD.esc(d.name) + ' · ' + DD.esc(d.roll) +
      (d.claimedBy ? ' · <b>' + DD.esc(d.claimedBy) + '</b>' : '') + '</div></button>').join('');
    box.querySelectorAll('.item').forEach((el) => el.addEventListener('click', () => select(el.dataset.id)));
  }

  function select(id) {
    selected = id;
    history.pushState(null, '', '#' + id);
    document.body.classList.add('has-detail');
    renderList();
    renderDetail();
    window.scrollTo(0, 0);
  }

  function closeDetail() {
    selected = null;
    document.body.classList.remove('has-detail');
    renderList();
    renderDetail();
  }

  // ───────── Detail ─────────
  function renderDetail() {
    const box = $('#detail');
    const d = items.find((x) => x.id === selected);
    if (!d) {
      document.body.classList.remove('has-detail');
      box.innerHTML = '<div class="card empty">Select a doubt from the list.</div>';
      return;
    }
    document.body.classList.add('has-detail');
    const mineOrFree = !d.claimedBy || d.claimedBy === me.name;
    const draft = drafts[d.id] != null ? drafts[d.id] : (d.answer || '');
    const photos = d.photos.map((url, i) => {
      const fid = (String(url).match(/[?&]id=([\w-]+)/) || [])[1];
      return '<a href="' + DD.esc(url) + '" target="_blank" rel="noopener">' +
        (fid ? '<img loading="lazy" alt="" src="https://drive.google.com/thumbnail?id=' + encodeURIComponent(fid) + '&sz=w400">' : '') +
        '<span>Attachment ' + (i + 1) + ' ↗</span></a>';
    }).join('');

    box.innerHTML =
      '<button class="btn sm back" type="button" id="back">← Back to list</button>' +
      '<div class="card">' +
      '<div class="head"><span class="did">#' + DD.esc(d.id) + '</span>' + DD.pill(d.status) +
      '<span class="dtime">' + DD.esc(DD.fmt(d.submitted)) + '</span></div>' +
      '<h2 class="dtitle">' + DD.esc(firstLine(d.doubt) || 'Doubt asked with a photo') + '</h2>' +
      '<div class="tags">' +
      (d.module ? '<span class="tag mod">' + DD.esc(d.module) + '</span>' : '') +
      '<span class="tag">' + DD.esc(DD.en(d.category)) + '</span>' +
      '<span class="tag">' + DD.esc(DD.en(d.medium)) + '</span></div>' +
      '<dl class="kv">' +
      '<dt>Student</dt><dd>' + DD.esc(d.name) + ' · ' + DD.esc(d.roll) + '</dd>' +
      '<dt>Email</dt><dd>' + DD.esc(d.email) + '</dd>' +
      (d.reference ? '<dt>Reference</dt><dd>' + DD.esc(d.reference) + '</dd>' : '') +
      '<dt>Asked</dt><dd>' + DD.esc(DD.fmt(d.submitted)) + ' (' + DD.esc(DD.ago(d.submitted)) + ')</dd>' +
      (d.claimedBy ? '<dt>Claimed by</dt><dd>' + DD.esc(d.claimedBy) + (d.claimedAt ? ' · ' + DD.esc(DD.fmt(d.claimedAt)) : '') + '</dd>' : '') +
      (d.repliedAt ? '<dt>Replied</dt><dd>' + DD.esc(DD.fmt(d.repliedAt)) + '</dd>' : '') +
      (d.resolvedVia ? '<dt>Resolved</dt><dd>' + DD.esc(d.resolvedVia) + ' · no email sent</dd>' : '') +
      (d.duplicateOf ? '<dt>Same as</dt><dd><a href="#' + DD.esc(d.duplicateOf) + '" data-goto="' + DD.esc(d.duplicateOf) + '">' +
        DD.esc(d.duplicateOf) + '</a> · gets that doubt\'s answer</dd>' : '') +
      '</dl>' +
      '<div class="text math">' + (d.doubt ? DD.esc(d.doubt) : '<span class="muted">(no text — see attachment)</span>') + '</div>' +
      (photos ? '<div class="section"><h3>Attachments</h3><div class="photos">' + photos + '</div></div>' : '') +

      '<div class="section"><div class="actions">' +
      (d.claimedBy === me.name
        ? '<button class="btn" type="button" data-act="unclaim">Release</button>'
        : '<button class="btn primary" type="button" data-act="claim">' + (d.claimedBy ? 'Take over' : 'Claim') + '</button>') +
      (d.status !== 'Escalated' ? '<button class="btn" type="button" data-act="escalate">Escalate to faculty</button>' : '') +
      (d.status !== 'Closed'
        ? '<button class="btn ghost" type="button" data-act="close">Close</button>'
        : '<button class="btn ghost" type="button" data-act="reopen">Reopen</button>') +
      '</div>' +
      '<div class="actions dup" style="margin-top:10px;align-items:center">' +
      (d.duplicateOf
        ? '<span class="small muted">Linked as a duplicate of ' + DD.esc(d.duplicateOf) + '.</span>' +
          '<button class="btn ghost sm" type="button" data-act="unlink">Unlink</button>'
        : '<span class="small muted">Same question as another doubt?</span>' +
          '<input type="text" id="dupOf" list="dupIds" placeholder="' + DD.esc(idPrefix) + '-0012" maxlength="12" aria-label="ID of the original doubt" style="width:120px">' +
          '<datalist id="dupIds">' + items.filter((x) => x.id !== d.id && !x.duplicateOf).slice(0, 80).map((x) =>
            '<option value="' + DD.esc(x.id) + '">' + DD.esc(firstLine(x.doubt).slice(0, 60)) + '</option>').join('') + '</datalist>' +
          '<button class="btn sm" type="button" data-act="duplicate">Mark as duplicate</button>') +
      '</div></div>' +

      '<div class="section"><h3>Answer</h3>' +
      (!mineOrFree ? '<p class="small muted" style="margin-top:0">Claimed by ' + DD.esc(d.claimedBy) + '. Coordinate before answering.</p>' : '') +
      '<div class="actions replies" style="margin-bottom:8px;align-items:center">' +
      '<select id="reply" aria-label="Saved replies"><option value="">Saved replies…</option>' +
      replies.map((x, i) => '<option value="' + i + '">' + DD.esc(x.title) + '</option>').join('') + '</select>' +
      '<button class="btn sm" type="button" id="replyInsert">Insert</button>' +
      '<button class="btn ghost sm" type="button" id="replyDelete">Delete</button>' +
      '<span class="spacer" style="flex:1"></span>' +
      '<button class="btn ghost sm" type="button" id="replySave">Save this answer as a reply</button></div>' +
      '<textarea id="answer" maxlength="10000" placeholder="Write the answer. Use the symbol buttons for equations. Paste a screenshot here, or attach a photo of handwritten working below.">' +
      DD.esc(draft) + '</textarea>' +
      '<div class="preview text" id="ansPreview" hidden></div>' +
      (d.answerFiles
        ? '<div class="small muted" style="margin-top:10px">Attached to this answer:</div>' + DD.answerFilesHtml(d.id, d.answerFiles) +
          '<button class="btn ghost sm" type="button" data-act="clearfiles">Remove attached files</button>'
        : '') +
      '<div class="actions" style="margin-top:10px;align-items:center">' +
      '<label class="btn sm" for="ansFiles">📎 Attach photo / PDF</label>' +
      '<input type="file" id="ansFiles" accept="image/*,application/pdf" multiple hidden>' +
      '<span class="small muted">Handwritten working is fine: photos are resized and emailed with the answer.</span></div>' +
      '<div class="thumbs" id="ansThumbs"></div>' +
      '<div class="actions" style="margin-top:10px">' +
      '<button class="btn primary" type="button" data-act="send">' + (d.repliedAt ? 'Send updated answer' : 'Send to student') + '</button>' +
      '<button class="btn" type="button" data-act="save">Save draft</button>' +
      '<button class="btn ghost" type="button" id="ansPrevBtn">Preview</button>' +
      '</div>' +
      (resolvedOptions.length
        ? '<div class="actions resolve" style="margin-top:12px;align-items:center">' +
          '<span class="small muted">Already resolved elsewhere?</span>' +
          '<select id="resolvedVia" aria-label="Resolved without email"><option value="">Choose…</option>' +
          resolvedOptions.map((o) => '<option' + (o === d.resolvedVia ? ' selected' : '') + '>' + DD.esc(o) + '</option>').join('') +
          '</select>' +
          '<button class="btn" type="button" data-act="resolve">Mark resolved (no email)</button></div>'
        : '') +
      '</div>' +

      '<div class="section"><h3>Internal notes</h3>' +
      (d.notes ? '<div class="text notes">' + DD.esc(d.notes) + '</div>' : '<p class="small muted" style="margin:0">None</p>') +
      '<div class="actions" style="margin-top:8px"><input type="text" id="note" maxlength="500" placeholder="Add a note for other TAs" style="flex:1;min-width:180px">' +
      '<button class="btn" type="button" data-act="note">Add</button></div></div>' +
      '</div>';

    DD.renderMath(box.querySelector('.math'));
    DD.fixFileImages(box);
    const files = pending[d.id] || (pending[d.id] = []);
    const thumbs = () => DD.renderPending($('#ansThumbs'), files,
      (i) => { files.splice(i, 1); thumbs(); },
      async (i) => {
        const marked = await DD.annotate(files[i]);
        if (marked) { files[i] = marked; thumbs(); }
      });
    thumbs();
    const room = () => files.length + (d.answerFiles || 0) < MAX_ANSWER_FILES;
    $('#ansFiles').addEventListener('change', async (ev) => {
      const picked = Array.from(ev.target.files || []);
      ev.target.value = '';
      for (const f of picked) {
        if (files.length + (d.answerFiles || 0) >= MAX_ANSWER_FILES) {
          DD.toast('At most ' + MAX_ANSWER_FILES + ' files per answer.', 'error');
          break;
        }
        try { files.push(await DD.prepareFile(f)); } catch (e) { DD.toast(e.message, 'error'); }
      }
      thumbs();
    });
    box.querySelectorAll('.photos img').forEach((img) => img.addEventListener('error', () => img.remove()));
    $('#back').addEventListener('click', () => { history.pushState(null, '', location.pathname); closeDetail(); });

    const ans = $('#answer');
    ans.before(DD.mathBar(ans));
    DD.pasteImages(ans, (f) => {
      if (!room()) return DD.toast('At most ' + MAX_ANSWER_FILES + ' files per answer.', 'error');
      files.push(f);
      thumbs();
      DD.toast('Image attached.');
    });
    box.querySelectorAll('[data-goto]').forEach((a) => a.addEventListener('click', (ev) => {
      ev.preventDefault();
      filter = 'All';
      renderChips();
      select(a.dataset.goto);
    }));
    $('#replyInsert').addEventListener('click', () => {
      const r = replies[Number($('#reply').value)];
      if (!$('#reply').value || !r) { DD.toast('Choose a saved reply first.', 'error'); return; }
      const start = ans.selectionStart;
      ans.value = ans.value.slice(0, start) + r.text + ans.value.slice(ans.selectionEnd);
      ans.focus();
      ans.setSelectionRange(start + r.text.length, start + r.text.length);
      ans.dispatchEvent(new Event('input'));
    });
    $('#replySave').addEventListener('click', async (ev) => {
      if (!ans.value.trim()) { DD.toast('Write the answer first.', 'error'); ans.focus(); return; }
      const title = (prompt('Short title for this saved reply (e.g. "Sign convention in Faraday\'s law"):') || '').trim();
      if (!title) return;
      await replyCall(ev.target, '/api/reply-save', { title, text: ans.value }, 'Saved as "' + title + '".');
    });
    $('#replyDelete').addEventListener('click', async (ev) => {
      const r = replies[Number($('#reply').value)];
      if (!$('#reply').value || !r) { DD.toast('Choose the saved reply to delete.', 'error'); return; }
      if (!confirm('Delete the saved reply "' + r.title + '" for all staff?')) return;
      await replyCall(ev.target, '/api/reply-delete', { title: r.title }, 'Saved reply deleted.');
    });
    ans.addEventListener('input', () => {
      drafts[d.id] = ans.value;
      const p = $('#ansPreview');
      if (!p.hidden) { p.textContent = ans.value; DD.renderMath(p); }
    });
    $('#ansPrevBtn').addEventListener('click', () => {
      const p = $('#ansPreview');
      p.hidden = !p.hidden;
      if (!p.hidden) { p.textContent = ans.value || 'Nothing to preview yet.'; DD.renderMath(p); }
    });
    box.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => act(b, d)));
  }

  async function act(btn, d) {
    const a = btn.dataset.act;
    const answer = ($('#answer') || {}).value || '';
    const files = (pending[d.id] || []).map(({ name, type, data }) => ({ name, type, data }));
    let path, body;
    switch (a) {
      case 'claim':
        path = '/api/claim'; body = { id: d.id, force: !!d.claimedBy };
        if (d.claimedBy && !confirm(d.claimedBy + ' has claimed this. Take it over?')) return;
        break;
      case 'unclaim': path = '/api/unclaim'; body = { id: d.id }; break;
      case 'duplicate': {
        const of = ($('#dupOf').value || '').trim().toUpperCase();
        if (!/^[A-Z][A-Z0-9]{0,7}-\d+$/.test(of)) { DD.toast('Enter the original doubt\'s ID, e.g. ' + idPrefix + '-0012.', 'error'); $('#dupOf').focus(); return; }
        const orig = items.find((x) => x.id === of);
        const answered = orig && (orig.repliedAt || orig.resolvedVia);
        if (!confirm('Mark ' + d.id + ' as the same question as ' + of + '?\n\n' + (answered
          ? d.name + ' will be sent the answer already given for ' + of + '.'
          : 'When ' + of + ' is answered, ' + d.name + ' will get the same answer.'))) return;
        path = '/api/duplicate'; body = { id: d.id, of };
        break;
      }
      case 'unlink': path = '/api/duplicate'; body = { id: d.id, of: '' }; break;
      case 'save': path = '/api/answer'; body = { id: d.id, answer, files, send: false }; break;
      case 'send':
        if (!answer.trim() && !files.length && !d.answerFiles) {
          DD.toast('Write the answer or attach a file first.', 'error'); $('#answer').focus(); return;
        }
        if (!confirm('Email this answer to ' + d.name + ' (' + d.email + ')?')) return;
        path = '/api/answer'; body = { id: d.id, answer, files, send: true };
        break;
      case 'resolve': {
        const via = ($('#resolvedVia') || {}).value || '';
        if (!via) { DD.toast('Choose how it was resolved.', 'error'); $('#resolvedVia').focus(); return; }
        path = '/api/answer'; body = { id: d.id, answer, files, send: false, resolvedVia: via };
        break;
      }
      case 'clearfiles':
        if (!confirm('Remove the files attached to this answer?')) return;
        path = '/api/answer'; body = { id: d.id, answer, send: false, clearFiles: true };
        break;
      case 'escalate':
        if (!confirm('Escalate ' + d.id + ' to faculty? They will be emailed.')) return;
        path = '/api/status'; body = { id: d.id, status: 'Escalated' };
        break;
      case 'close': path = '/api/status'; body = { id: d.id, status: 'Closed' }; break;
      case 'reopen': path = '/api/status'; body = { id: d.id, status: 'Open' }; break;
      case 'note': {
        const note = $('#note').value.trim();
        if (!note) { $('#note').focus(); return; }
        path = '/api/note'; body = { id: d.id, note };
        break;
      }
      default: return;
    }
    DD.busy(btn, true, 'Working…');
    try {
      const row = await DD.api(path, body);
      Object.assign(d, row);
      if (a === 'save' || a === 'send' || a === 'resolve') { delete drafts[d.id]; delete pending[d.id]; }
      // Answering an original also answers its duplicates on the server: fetch those rows too.
      if ((a === 'send' || a === 'resolve') && items.some((x) => x.duplicateOf === d.id)) load(true);
      DD.toast({ claim: 'Claimed.', unclaim: 'Released.', save: 'Draft saved.', send: 'Answer sent to student.', clearfiles: 'Files removed.', resolve: 'Marked resolved. No email sent.', duplicate: 'Linked as a duplicate.', unlink: 'Unlinked.',
        escalate: 'Escalated to faculty.', close: 'Closed.', reopen: 'Reopened.', note: 'Note added.' }[a]);
      renderChips();
      renderList();
      renderDetail();
    } catch (e) {
      DD.toast(e.message, 'error');
      DD.busy(btn, false);
      if (e.status === 409) load(true);
    }
  }

  /** Saves or deletes a shared saved reply, then refreshes the list in the answer box. */
  async function replyCall(btn, path, body, done) {
    DD.busy(btn, true, 'Working…');
    try {
      replies = (await DD.api(path, body)).replies || [];
      DD.toast(done);
      const sel = $('#reply');
      if (sel) {
        sel.innerHTML = '<option value="">Saved replies…</option>' +
          replies.map((x, i) => '<option value="' + i + '">' + DD.esc(x.title) + '</option>').join('');
      }
    } catch (e) {
      DD.toast(e.message, 'error');
    } finally {
      DD.busy(btn, false);
    }
  }

  function firstLine(s) {
    return String(s || '').split('\n').find((l) => l.trim()) || '';
  }

  /** "Module 2: Electrostatics" → "M2 Electrostatics" for the narrow list. */
  function shortModule(m) {
    return String(m).replace(/^Module\s*(\d+):\s*/, 'M$1 ');
  }

  function shortCat(c) {
    return DD.en(c);
  }
})();
