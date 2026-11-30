/* Shared helpers for the student page and TA dashboard. */
const DD = (() => {
  let configPromise = null;
  let katexPromise = null;
  const KATEX = 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/';

  function getConfig() {
    if (!configPromise) {
      configPromise = api('/api/config').then((cfg) => {
        const c = cfg.courseInfo || {};
        if (c.timezone) TZ = c.timezone;
        DOMAIN = c.domain || cfg.domain || '';
        ROLL = c.rollPattern || '';
        return cfg;
      });
    }
    return configPromise;
  }

  // The course time zone and email domain (Admin › Course details), known once the config has loaded.
  let TZ = 'Asia/Kolkata';
  let DOMAIN = '';
  const tz = () => TZ;
  /** "+05:30": the course time zone's UTC offset on a yyyy-mm-dd date (today if none). */
  function offset(date) {
    const d = new Date((date || new Date().toISOString().slice(0, 10)).slice(0, 10) + 'T12:00:00Z');
    let v = '';
    try { v = (new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' }).formatToParts(d).find((x) => x.type === 'timeZoneName') || {}).value || ''; } catch { /* old browser */ }
    const m = v.match(/GMT([+-]\d{2}):?(\d{2})?/);
    return m ? m[1] + ':' + (m[2] || '00') : '+00:00';
  }
  let ROLL = '';
  /** What a roll number looks like (Admin › Course details); anything roll-shaped when unset. */
  function rollRe() {
    try { return ROLL ? new RegExp(ROLL, 'i') : /^[A-Z0-9._-]{2,30}$/i; } catch { return /^[A-Z0-9._-]{2,30}$/i; }
  }
  /** A student's institute address, for mailto links. */
  const emailOf = (roll) => String(roll || '').toLowerCase() + '@' + DOMAIN;

  // Admin "view as student": these GETs carry ?as=ROLL, and the Worker answers as that student.
  let viewAs = '';
  const VIEW_AS = ['/api/view-as', '/api/my-status', '/api/my', '/api/attendance', '/api/marks', '/api/seat', '/api/calendar'];
  function setViewAs(roll) { viewAs = String(roll || '').toUpperCase(); }

  async function api(path, body) {
    if (viewAs && body === undefined && VIEW_AS.includes(path.split('?')[0])) {
      path += (path.includes('?') ? '&' : '?') + 'as=' + encodeURIComponent(viewAs);
    }
    const opts = { credentials: 'same-origin' };
    if (body !== undefined) {
      opts.method = 'POST';
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch {
      throw Object.assign(new Error('Network error — check your connection and try again.'), { status: 0 });
    }
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw Object.assign(new Error(data.error || 'Error ' + res.status), { status: res.status });
    return data;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector('script[src="' + src + '"]')) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  async function me() {
    try {
      return await api('/api/me');
    } catch (e) {
      if (e.status === 401) return null;
      throw e;
    }
  }

  async function renderSignIn(el, onSignedIn) {
    const cfg = await getConfig();
    await loadScript('https://accounts.google.com/gsi/client');
    google.accounts.id.initialize({
      client_id: cfg.clientId,
      hd: cfg.domain || undefined,
      ux_mode: 'popup',
      callback: async (resp) => {
        try {
          onSignedIn(await api('/auth/google', { credential: resp.credential }));
        } catch (e) {
          toast(e.message, 'error');
        }
      },
    });
    el.innerHTML = '';
    google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', width: 280 });
  }

  async function logout() {
    try { await api('/auth/logout', {}); } catch { /* ignore */ }
    try { google.accounts.id.disableAutoSelect(); } catch { /* not loaded */ }
    location.href = '/';
  }

  function userChip(el, user) {
    el.innerHTML =
      (user.picture ? '<img src="' + esc(user.picture) + '" alt="" referrerpolicy="no-referrer">' : '') +
      '<span class="who" title="' + esc(user.email) + '">' + esc(user.name || user.email) + '</span>' +
      '<button class="btn ghost sm" type="button">Sign out</button>';
    el.querySelector('button').addEventListener('click', logout);
    el.hidden = false;
  }

  /** Header badge: name, a second line (roll number or role), initials, and Sign out. */
  function userBadge(el, user) {
    const name = user.name || user.email;
    const initials = name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
    el.innerHTML =
      '<span class="uinfo"><b title="' + esc(user.email) + '">' + esc(name) + '</b>' +
      '<span>' + esc(user.staff ? (user.role === 'Faculty' ? 'Faculty' : 'Teaching Assistant') : (user.roll || user.email)) + '</span></span>' +
      '<span class="avatar" aria-hidden="true">' + esc(initials) + '</span>' +
      '<button class="btn ghost sm" type="button">Sign out</button>';
    el.querySelector('button').addEventListener('click', logout);
    el.hidden = false;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmt(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  /** { when: "07 Nov 2026, 11:59 PM" (course time zone), closed } for the submission deadline, or null if none is set. */
  function deadline(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return null;
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
    }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return {
      when: p.day + ' ' + p.month + ' ' + p.year + ', ' + p.hour + ':' + p.minute + ' ' + p.dayPeriod.toUpperCase(),
      closed: Date.now() > t,
    };
  }

  function ago(iso) {
    if (!iso) return '';
    const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (isNaN(mins)) return '';
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + ' min ago';
    const h = Math.round(mins / 60);
    if (h < 24) return h + ' h ago';
    const d = Math.round(h / 24);
    return d + (d === 1 ? ' day ago' : ' days ago');
  }

  function pill(status) {
    const s = String(status || 'Open');
    return '<span class="pill s-' + esc(s.toLowerCase()) + '">' + esc(s) + '</span>';
  }

  let toastTimer = null;
  function toast(msg, kind) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = 'toast' + (kind === 'error' ? ' error' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'error' ? 6000 : 3500);
  }

  function loadKatex() {
    if (!katexPromise) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = KATEX + 'katex.min.css';
      document.head.appendChild(link);
      katexPromise = loadScript(KATEX + 'katex.min.js').then(() => loadScript(KATEX + 'contrib/auto-render.min.js'));
    }
    return katexPromise;
  }

  /** Renders $...$, $$...$$, \(...\), \[...\] inside el. Never throws. */
  async function renderMath(el) {
    if (!el) return;
    const txt = el.textContent || '';
    if (!/[$\\]/.test(txt)) return;
    try {
      await loadKatex();
      renderMathInElement(el, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '\\[', right: '\\]', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\(', right: '\\)', display: false },
        ],
        throwOnError: false,
      });
    } catch { /* show plain text */ }
  }

  function busy(btn, on, label) {
    if (!btn) return;
    if (on) {
      btn.dataset.label = btn.innerHTML; // innerHTML, so a button's icon comes back with its label
      btn.textContent = label || 'Please wait…';
      btn.disabled = true;
    } else {
      if (btn.dataset.label != null) btn.innerHTML = btn.dataset.label;
      btn.disabled = false;
    }
  }

  // ───────── Attachments ─────────
  const MAX_PDF_BYTES = 4 * 1024 * 1024;
  const MAX_SIDE = 1800;

  /** File from an <input type=file> → { name, type, data(base64), preview }. Photos are resized to JPEG. */
  async function prepareFile(f) {
    if (f.type === 'application/pdf') {
      if (f.size > MAX_PDF_BYTES) throw new Error(f.name + ' is larger than 4 MB.');
      return { name: f.name, type: f.type, data: await toBase64(f), preview: '' };
    }
    if (!f.type.startsWith('image/')) throw new Error(f.name + ' is not an image or PDF.');
    const blob = await shrink(f);
    return { name: f.name, type: 'image/jpeg', data: await toBase64(blob), preview: URL.createObjectURL(blob) };
  }

  async function shrink(file) {
    let src;
    try {
      src = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      src = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not read ' + file.name + '. Try a JPG or PNG.'));
        img.src = URL.createObjectURL(file);
      });
    }
    const w = src.width, h = src.height;
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * k);
    canvas.height = Math.round(h * k);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process ' + file.name))), 'image/jpeg', 0.82));
  }

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = () => reject(new Error('Could not read file.'));
      r.readAsDataURL(blob);
    });
  }

  /** Thumbnails for files picked but not yet sent. onRemove(i) for ×; onMark(i), if given, for the pen on photos. */
  function renderPending(box, files, onRemove, onMark) {
    box.innerHTML = files.map((f, i) =>
      '<div class="thumb">' + (f.preview ? '<img src="' + f.preview + '" alt="">' : '📄 PDF') +
      (f.preview && onMark ? '<button type="button" class="mark" title="Draw on this photo" aria-label="Draw on ' + esc(f.name) + '" data-m="' + i + '">✏️</button>' : '') +
      '<button type="button" aria-label="Remove ' + esc(f.name) + '" data-i="' + i + '">×</button></div>').join('');
    box.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => onRemove(Number(b.dataset.i))));
    box.querySelectorAll('button[data-m]').forEach((b) => b.addEventListener('click', () => onMark(Number(b.dataset.m))));
  }

  /**
   * Opens a photo full-screen so the user can draw on it (circle a step, underline a term).
   * Resolves with the updated file object, or null if cancelled.
   */
  function annotate(file) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onerror = () => resolve(null);
      img.onload = () => {
        const ov = document.createElement('div');
        ov.className = 'modal';
        ov.innerHTML =
          '<div class="modal-card" role="dialog" aria-label="Draw on the photo">' +
          '<div class="modal-head"><b>Mark the photo</b><span class="small muted">Draw to circle or underline the part you mean.</span></div>' +
          '<div class="canvas-wrap"><canvas></canvas></div>' +
          '<div class="modal-actions">' +
          '<span class="swatches">' + ['#d92d20', '#1f4e8c', '#111111'].map((c, i) =>
            '<button type="button" class="swatch" data-c="' + c + '" aria-pressed="' + (i === 0) + '" aria-label="Pen colour" style="background:' + c + '"></button>').join('') + '</span>' +
          '<button type="button" class="btn sm" data-a="undo">Undo</button>' +
          '<button type="button" class="btn sm" data-a="clear">Clear</button>' +
          '<span class="spacer"></span>' +
          '<button type="button" class="btn" data-a="cancel">Cancel</button>' +
          '<button type="button" class="btn primary" data-a="done">Done</button></div></div>';
        document.body.appendChild(ov);
        const canvas = ov.querySelector('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        const strokes = [];
        let colour = '#d92d20';
        let current = null;
        const paint = () => {
          ctx.drawImage(img, 0, 0);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.lineWidth = Math.max(3, canvas.width / 220);
          strokes.forEach((st) => {
            ctx.strokeStyle = st.colour;
            ctx.beginPath();
            st.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
            if (st.pts.length === 1) ctx.lineTo(st.pts[0][0] + 0.1, st.pts[0][1]);
            ctx.stroke();
          });
        };
        const at = (ev) => {
          const r = canvas.getBoundingClientRect();
          return [(ev.clientX - r.left) * canvas.width / r.width, (ev.clientY - r.top) * canvas.height / r.height];
        };
        canvas.addEventListener('pointerdown', (ev) => {
          ev.preventDefault();
          try { canvas.setPointerCapture(ev.pointerId); } catch { /* drawing still works without capture */ }
          current = { colour, pts: [at(ev)] };
          strokes.push(current);
          paint();
        });
        canvas.addEventListener('pointermove', (ev) => { if (current) { current.pts.push(at(ev)); paint(); } });
        const end = () => { current = null; };
        canvas.addEventListener('pointerup', end);
        canvas.addEventListener('pointercancel', end);
        const close = (result) => { ov.remove(); resolve(result); };
        ov.querySelectorAll('.swatch').forEach((b) => b.addEventListener('click', () => {
          colour = b.dataset.c;
          ov.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', x === b));
        }));
        ov.querySelector('[data-a=undo]').addEventListener('click', () => { strokes.pop(); paint(); });
        ov.querySelector('[data-a=clear]').addEventListener('click', () => { strokes.length = 0; paint(); });
        ov.querySelector('[data-a=cancel]').addEventListener('click', () => close(null));
        ov.querySelector('[data-a=done]').addEventListener('click', () => {
          if (!strokes.length) return close(null);
          canvas.toBlob(async (blob) => {
            if (!blob) return close(null);
            close({ name: file.name, type: 'image/jpeg', data: await toBase64(blob), preview: URL.createObjectURL(blob) });
          }, 'image/jpeg', 0.85);
        });
        paint();
      };
      img.src = file.preview;
    });
  }

  /** Pasting a screenshot or photo into a text box adds it as an attachment: add(fileObject) decides whether to keep it. */
  function pasteImages(textarea, add) {
    textarea.addEventListener('paste', async (ev) => {
      const images = Array.from((ev.clipboardData && ev.clipboardData.items) || [])
        .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
        .map((it) => it.getAsFile()).filter(Boolean);
      if (!images.length) return;
      ev.preventDefault();
      for (const f of images) {
        try {
          const named = new File([f], f.name && f.name !== 'image.png' ? f.name : 'pasted-image.png', { type: f.type });
          add(await prepareFile(named));
        } catch (e) {
          toast(e.message, 'error');
        }
      }
    });
  }

  const MATH_KEYS = [
    ['$ $', '', 'Wrap the selection as an equation'],
    ['x²', '^{2}', 'Power'], ['xₙ', '_{n}', 'Subscript'], ['a⁄b', '\\frac{a}{b}', 'Fraction'], ['√', '\\sqrt{x}', 'Square root'],
    ['∫', '\\int_{a}^{b}', 'Integral'], ['∮', '\\oint', 'Closed integral'], ['Σ', '\\sum_{i=1}^{n}', 'Sum'],
    ['∂', '\\partial', 'Partial derivative'], ['∇', '\\nabla', 'Del'], ['A→', '\\vec{A}', 'Vector'], ['x̂', '\\hat{x}', 'Unit vector'],
    ['·', '\\cdot', 'Dot product'], ['×', '\\times', 'Cross product'], ['≈', '\\approx', 'Approximately'], ['≠', '\\neq', 'Not equal'],
    ['≤', '\\leq', 'At most'], ['≥', '\\geq', 'At least'], ['∞', '\\infty', 'Infinity'],
    ['α', '\\alpha', 'alpha'], ['β', '\\beta', 'beta'], ['θ', '\\theta', 'theta'], ['λ', '\\lambda', 'lambda'], ['μ₀', '\\mu_0', 'mu nought'],
    ['ε₀', '\\epsilon_0', 'epsilon nought'], ['π', '\\pi', 'pi'], ['ρ', '\\rho', 'rho'], ['σ', '\\sigma', 'sigma'], ['φ', '\\phi', 'phi'], ['ω', '\\omega', 'omega'],
  ];

  /**
   * A row of buttons that type equation symbols into `textarea`. Outside an equation the
   * symbol is wrapped in $…$; inside one it is inserted as is.
   */
  function mathBar(textarea) {
    const bar = document.createElement('div');
    bar.className = 'mathbar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Equation symbols');
    bar.innerHTML = MATH_KEYS.map(([label, , title], i) =>
      '<button type="button" data-k="' + i + '" title="' + esc(title) + '">' + esc(label) + '</button>').join('');
    bar.addEventListener('mousedown', (ev) => ev.preventDefault()); // keep the text box focused
    bar.addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      const snippet = MATH_KEYS[Number(b.dataset.k)][1];
      const start = textarea.selectionStart, end = textarea.selectionEnd;
      const before = textarea.value.slice(0, start), sel = textarea.value.slice(start, end), after = textarea.value.slice(end);
      const inMath = (before.replace(/\\\$/g, '').match(/\$/g) || []).length % 2 === 1;
      const insert = snippet === '' ? '$' + sel + '$' : (inMath ? snippet : '$' + snippet + '$');
      textarea.value = before + insert + (snippet === '' ? '' : sel) + after;
      const caret = snippet === '' && !sel ? start + 1 : start + insert.length;
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
      textarea.dispatchEvent(new Event('input'));
    });
    return bar;
  }

  /** "Lab / <Hindi>" → "Lab": the sheet keeps bilingual values, the site shows English. */
  function en(s) {
    return String(s == null ? '' : s).split(' / ')[0];
  }

  function fileUrl(id, kind, n) {
    return '/api/file?id=' + encodeURIComponent(id) + '&kind=' + kind + '&n=' + n;
  }

  /** Links (with image previews) to the files attached to an answer. PDFs fall back to a text link. */
  function answerFilesHtml(id, count) {
    if (!count) return '';
    let html = '<div class="afiles">';
    for (let n = 0; n < count; n++) {
      const u = fileUrl(id, 'answer', n);
      html += '<a href="' + u + '" target="_blank" rel="noopener"><img loading="lazy" src="' + u + '" alt="Answer attachment ' + (n + 1) + '">' +
        '<span>Attachment ' + (n + 1) + ' ↗</span></a>';
    }
    return html + '</div>';
  }

  /** Call after inserting answerFilesHtml: a PDF can't be shown as <img>, so keep only its link. */
  function fixFileImages(root) {
    root.querySelectorAll('.afiles img').forEach((img) => img.addEventListener('error', () => {
      img.parentElement.classList.add('doc');
      img.remove();
    }));
  }

  return { getConfig, api, me, renderSignIn, logout, userChip, esc, fmt, ago, pill, toast, renderMath, busy,
    prepareFile, renderPending, fileUrl, answerFilesHtml, fixFileImages, en, deadline, userBadge,
    annotate, pasteImages, mathBar, loadScript, setViewAs, tz, offset, emailOf, rollRe };
})();
