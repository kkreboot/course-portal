/* Course calendar: classes from the register, exams, the doubt deadline and the admin's events. */
(() => {
  const $ = (s) => document.querySelector(s);
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let items = [];
  let cal = null;
  let course = 'Course';

  init().catch((e) => { $('#loading').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>'; });

  async function init() {
    const cfg = await DD.getConfig();
    course = cfg.course || course;
    document.querySelectorAll('.course').forEach((el) => { el.textContent = cfg.course; });
    document.querySelectorAll('.domain-at').forEach((el) => { el.textContent = cfg.domain ? '@' + cfg.domain : 'institute'; });
    const u = await DD.me();
    $('#loading').hidden = true;
    if (!u) {
      $('#signin').hidden = false;
      await DD.renderSignIn($('#gbtn'), (x) => { $('#signin').hidden = true; start(x); });
      return;
    }
    start(u);
  }

  async function start(u) {
    DD.userBadge($('#user'), u);
    const cfg = await DD.getConfig();
    if (cfg.portal && cfg.portal.calendar === false && !u.staff && !u.admin && !u.viewer) {
      $('#app').hidden = false;
      $('#calIcs').hidden = true;
      $('#calBox').innerHTML = '<div class="card"><p class="muted">The course calendar is turned off for now.</p></div>';
      return;
    }
    const as = new URLSearchParams(location.search).get('as');
    if (as && u.admin) {
      DD.setViewAs(as.trim().toUpperCase());
      $('#calInfo').textContent = 'Viewing as ' + as.trim().toUpperCase();
      document.querySelector('a[href="/"]').href = '/?as=' + encodeURIComponent(as.trim().toUpperCase());
    }
    $('#app').hidden = false;
    $('#calBox').innerHTML = '<p class="muted">Loading…</p>';
    let att = null;
    try {
      [cal, att] = await Promise.all([DD.api('/api/calendar'), u.roll ? DD.api('/api/attendance').catch(() => null) : null]);
    } catch (e) {
      $('#calBox').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>';
      return;
    }
    const marks = {};
    if (att && att.found) att.sessions.forEach((s) => { marks[s.label] = s.mark; });
    build(marks);
    if (cal.batches.length > 1) {
      $('#calBatch').hidden = false;
      $('#calBatch').innerHTML = '<option value="">All batches</option>' + cal.batches.map((b) => '<option>' + DD.esc(b.batch) + '</option>').join('');
      $('#calBatch').addEventListener('change', render);
    }
    $('#calPast').addEventListener('change', render);
    $('#calIcs').addEventListener('click', ics);
    render();
  }

  /** "05/08", "05/08/2026", "5-Aug", "2026-08-05", "18 September 2026, Friday" → a Date at local midnight, or null. */
  function parseDate(text) {
    const t = String(text || '').trim();
    let m = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    // Month names first: "18 September 2026 (04.30 PM)" must not read 04.30 as a date.
    m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,})\.?,?(?:[\s-]+(\d{4}))?/);
    if (m && MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) >= 0) return withYear(+m[1], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, m[3]);
    m = t.match(/\b([A-Za-z]{3,})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/);
    if (m && MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) >= 0) return withYear(+m[2], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, m[3]);
    m = t.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
    if (m) return withYear(+m[1], +m[2], m[3]);
    return null;
  }
  function withYear(d, mo, y) {
    let year = y ? +y : (mo >= 7 ? cal.year : cal.year + 1); // the academic year runs July to June
    if (year < 100) year += 2000;
    const out = new Date(year, mo - 1, d);
    return out.getMonth() === mo - 1 ? out : null;
  }
  /** "(04:30 PM to 06:30 PM)", "7:30 PM to 8:00 PM", "10:00-13:00" → { start: [h, m], end: [h, m] | null }. */
  function parseTime(text) {
    const re = /(\d{1,2})[:.](\d{2})\s*([AaPp][Mm])?/g;
    const hits = [...String(text || '').matchAll(re)].map((m) => {
      let h = +m[1];
      if (m[3]) { const pm = /p/i.test(m[3]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
      return [h, +m[2]];
    });
    return hits.length ? { start: hits[0], end: hits[1] || null } : null;
  }

  function build(marks) {
    items = [];
    const many = cal.batches.length > 1;
    cal.batches.forEach((b) => b.classes.forEach((c) => {
      const d = parseDate(c.date);
      if (!d) return;
      const mk = marks[c.label];
      items.push({ date: d, kind: 'class', batch: b.batch, title: 'Class ' + c.label + (many ? ' · ' + b.batch : ''),
        detail: c.held ? (mk === 'Y' ? 'You were present' : mk === 'N' ? 'You were absent' : mk === 'L' ? 'On leave' : mk === 'E' ? 'Excused absent' : 'Held') : '',
        tag: mk === 'Y' ? 'y' : mk === 'N' || mk === 'L' ? 'n' : '' });
    }));
    cal.exams.forEach((e) => {
      const d = parseDate(e.when);
      const where = e.room ? e.room + (e.block ? ', ' + (/^(row|block)\b/i.test(e.block) ? e.block : 'Block ' + e.block) : '') + (e.seat ? ', Seat ' + e.seat : '') : '';
      items.push({ date: d, kind: 'exam', title: e.exam, detail: [e.when, where].filter(Boolean).join(' · '), time: parseTime(e.when), undated: !d });
    });
    (cal.events || []).forEach((e) => {
      items.push({ date: parseDate(e.date), kind: 'event', title: e.title, detail: [e.time, e.note].filter(Boolean).join(' · '), time: parseTime(e.time) });
    });
    if (cal.deadline && Number.isFinite(Date.parse(cal.deadline))) {
      const dl = new Date(Date.parse(cal.deadline));
      items.push({ date: new Date(dl.getFullYear(), dl.getMonth(), dl.getDate()), kind: 'deadline', title: 'Last day for new doubts',
        detail: 'Until ' + dl.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: DD.tz() }) + ' (' + DD.tz() + ')', at: dl });
    }
    items = items.filter((x) => x.date || x.undated).sort((a, b) => (a.date || 0) - (b.date || 0));
  }

  function render() {
    const batch = $('#calBatch').value;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const show = items.filter((x) => (!batch || !x.batch || x.batch === batch) && ($('#calPast').checked || !x.date || x.date >= today));
    const next = items.find((x) => x.kind === 'class' && x.date >= today && (!batch || x.batch === batch));
    $('#calInfo').textContent = next ? 'Next class: ' + next.date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
    if (!show.length) {
      $('#calBox').innerHTML = '<div class="card"><p class="muted">Nothing ' + ($('#calPast').checked ? '' : 'coming up ') + 'on the calendar.</p></div>';
      return;
    }
    const byMonth = {};
    const order = [];
    show.forEach((x) => {
      const k = x.date ? x.date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'Date to be announced';
      if (!byMonth[k]) { byMonth[k] = []; order.push(k); }
      byMonth[k].push(x);
    });
    const kindName = { class: 'Class', exam: 'Exam', event: 'Event', deadline: 'Deadline' };
    $('#calBox').innerHTML = order.map((k) => '<div class="card cal-month"><h2 class="stat-title">' + DD.esc(k) + '</h2>' + byMonth[k].map((x) => {
      const isToday = x.date && x.date.getTime() === today.getTime();
      return '<div class="cal-row ' + x.kind + (isToday ? ' today' : '') + (x.date && x.date < today ? ' past' : '') + '">' +
        '<div class="cal-day">' + (x.date ? '<b>' + x.date.getDate() + '</b><span>' + x.date.toLocaleDateString('en-GB', { weekday: 'short' }) + '</span>' : '<b>?</b>') + '</div>' +
        '<div class="cal-what"><b>' + DD.esc(x.title) + '</b>' + (x.detail ? '<span class="small muted">' + DD.esc(x.detail) + '</span>' : '') + '</div>' +
        '<span class="cal-kind ' + x.kind + (x.tag ? ' mk-' + x.tag : '') + '">' + (isToday ? 'Today' : kindName[x.kind]) + '</span></div>';
    }).join('') + '</div>').join('');
  }

  /** An .ics file of everything dated: classes as all-day entries, exams and timed events in the course time zone. */
  function ics() {
    const pad = (n) => String(n).padStart(2, '0');
    const day = (d) => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
    const utc = (d) => d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + 'T' + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + '00Z';
    // A course-time wall clock on that date, as a real moment.
    const ist = (d, hm) => {
      const ymd = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
      return new Date(ymd + 'T' + pad(hm[0]) + ':' + pad(hm[1]) + ':00' + DD.offset(ymd));
    };
    const esc = (t) => String(t || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => '\\' + c);
    const batch = $('#calBatch').value;
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Course Portal//Calendar//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:' + esc(course)];
    const stamp = utc(new Date());
    items.filter((x) => x.date && (!batch || !x.batch || x.batch === batch)).forEach((x, i) => {
      lines.push('BEGIN:VEVENT', 'UID:' + day(x.date) + '-' + x.kind + '-' + i + '@' + location.host, 'DTSTAMP:' + stamp);
      if (x.kind === 'deadline' && x.at) {
        lines.push('DTSTART:' + utc(new Date(x.at.getTime() - 3600000)), 'DTEND:' + utc(x.at));
      } else if (x.time) {
        const s = ist(x.date, x.time.start);
        const e = x.time.end ? ist(x.date, x.time.end) : new Date(s.getTime() + 3600000);
        lines.push('DTSTART:' + utc(s), 'DTEND:' + utc(e));
      } else {
        const n = new Date(x.date); n.setDate(n.getDate() + 1);
        lines.push('DTSTART;VALUE=DATE:' + day(x.date), 'DTEND;VALUE=DATE:' + day(n));
      }
      lines.push('SUMMARY:' + esc(course + ' · ' + x.title), 'DESCRIPTION:' + esc(x.detail), 'END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }));
    a.download = course + '_calendar.ics';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
})();
