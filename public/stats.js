/* Statistics for TAs and faculty: counts only, no student names. */
(() => {
  const $ = (s) => document.querySelector(s);

  init().catch((e) => { $('#loading').innerHTML = '<p class="err">' + DD.esc(e.message) + '</p>'; });

  async function init() {
    const cfg = await DD.getConfig();
    document.querySelectorAll('.course').forEach((el) => { el.textContent = cfg.course; });
    document.querySelectorAll('.domain-at').forEach((el) => { el.textContent = cfg.domain ? '@' + cfg.domain : 'institute'; });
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
    if (!user.staff && !user.admin) {
      $('#deniedText').textContent = 'Statistics are for the course TAs and faculty. You are signed in as ' + user.email + '.';
      $('#denied').hidden = false;
      $('#refresh').hidden = true;
      return;
    }
    $('#adminLink').hidden = !user.admin && !user.viewer;
    $('#app').hidden = false;
    $('#refresh').addEventListener('click', load);
    await load();
  }

  async function load() {
    const btn = $('#refresh');
    DD.busy(btn, true, 'Loading…');
    try {
      render(await DD.api('/api/stats'));
    } catch (e) {
      DD.toast(e.message, 'error');
    } finally {
      DD.busy(btn, false);
    }
  }

  function tile(label, value, sub) {
    return '<div class="tile card"><div class="tile-label">' + DD.esc(label) + '</div>' +
      '<div class="tile-value">' + DD.esc(value) + '</div>' +
      (sub ? '<div class="tile-sub">' + DD.esc(sub) + '</div>' : '') + '</div>';
  }

  function hours(h) {
    if (h == null) return '—';
    return h < 48 ? h + ' h' : (Math.round(h / 24 * 10) / 10) + ' days';
  }

  /** One row per category: label, a bar scaled to the largest value, and the count in text. */
  function bars(rows, shorten) {
    if (!rows || !rows.length) return '<p class="muted small">Nothing to show yet.</p>';
    const max = Math.max(...rows.map((r) => r.n));
    const total = rows.reduce((a, r) => a + r.n, 0);
    return '<div class="barlist" role="table">' + rows.map((r) => {
      const label = shorten ? shorten(r.label) : r.label;
      const share = Math.round(r.n / total * 100);
      return '<div class="barrow" role="row" title="' + DD.esc(r.label + ': ' + r.n + ' (' + share + '%)') + '">' +
        '<span class="barlabel" role="cell">' + DD.esc(label) + '</span>' +
        '<span class="bartrack" role="presentation"><span class="bar" style="width:' + Math.max(2, r.n / max * 100) + '%"></span></span>' +
        '<span class="barvalue" role="cell">' + r.n + '</span></div>';
    }).join('') + '</div>';
  }

  /** Fourteen columns, one per day. The count shows on hover and for the busiest day. */
  function days(rows, unit) {
    const max = Math.max(1, ...rows.map((r) => r.n));
    const peak = rows.reduce((a, r, i) => (r.n > rows[a].n ? i : a), 0);
    return '<div class="daychart" style="grid-template-columns:repeat(' + rows.length + ',minmax(0,1fr))" role="img" aria-label="' + (unit === 'week' ? 'Doubts submitted each week' : 'Doubts submitted on each of the last 14 days') + '">' + rows.map((r, i) =>
      '<div class="daycol" title="' + DD.esc((unit === 'week' ? 'Week of ' : '') + r.label + ': ' + r.n + (r.n === 1 ? ' doubt' : ' doubts')) + '">' +
      '<span class="dayvalue">' + (r.n && (unit === 'week' || i === peak) ? r.n : '') + '</span>' +
      '<span class="daybar" style="height:' + (r.n ? Math.max(4, r.n / max * 100) : 0) + '%"></span>' +
      '<span class="daylabel">' + (unit === 'week' || i % 2 === (rows.length - 1) % 2 ? DD.esc(r.label) : '') + '</span></div>').join('') + '</div>';
  }

  function render(s) {
    const pct = s.total ? Math.round(s.answered / s.total * 100) + '% of all doubts' : '';
    $('#tiles').innerHTML =
      tile('Total doubts', s.total, '') +
      tile('Answered or closed', s.answered, pct) +
      tile('Waiting', s.waiting, s.waitingLong ? s.waitingLong + ' for more than ' + s.staleHours + ' h' : 'none older than ' + s.staleHours + ' h') +
      tile('Median reply time', hours(s.reply.medianHours), s.reply.count ? 'average ' + hours(s.reply.averageHours) + ' over ' + s.reply.count + ' emailed answers' : 'no emailed answers yet');
    const wk = (s.byWeek || []).length > 1;
    $('#byDay').innerHTML = days(wk ? s.byWeek : (s.byDay || []), wk ? 'week' : 'day');
    $('#byDayTitle').innerHTML = wk ? 'Doubts per week <span class="muted small">' + (s.closedAt ? 'until submissions closed' : 'this term') + '</span>'
      : 'Doubts per day <span class="muted small">last 14 days</span>';
    $('#byModule').innerHTML = bars(s.byModule);
    $('#byCategory').innerHTML = bars(s.byCategory, DD.en);
    $('#byStatus').innerHTML = bars(s.byStatus);
    $('#byStaff').innerHTML = bars(s.byStaff);
    $('#byResolution').innerHTML = bars(s.byResolution);
    $('#byMedium').innerHTML = bars(s.byMedium, DD.en);
  }
})();
