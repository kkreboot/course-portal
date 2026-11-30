// Runs the Apps Script files in a Node vm with in-memory stand-ins for the Google services they use.
// Each call to load() gives a fresh, isolated project: its own spreadsheet, properties, cache and outbox.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url);
const FILES = ['apps-script/Course.gs', 'apps-script/DoubtDesk.gs', 'apps-script/WebApi.gs', 'apps-script/Sheets.gs'];

/** A1 like "C2:C200" or "A1" → [row, col, rows, cols]. */
function a1(ref) {
  const cell = (s) => {
    const m = /^([A-Z]+)(\d+)?$/.exec(s);
    const col = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    return [m[2] ? Number(m[2]) : 1, col];
  };
  const [a, b] = ref.split(':');
  const [r1, c1] = cell(a);
  const [r2, c2] = b ? cell(b) : [r1, c1];
  return [r1, c1, r2 - r1 + 1, c2 - c1 + 1];
}

function makeSheet(name, grid = [], id = 0) {
  let data = grid.map((r) => r.slice());
  const sheet = {
    getName: () => name,
    getSheetId: () => id,
    getLastRow: () => { let n = data.length; while (n && data[n - 1].every((v) => v === '' || v == null)) n--; return n; },
    getLastColumn: () => Math.max(0, ...data.map((r) => r.length)),
    getDataRange: () => sheet.getRange(1, 1, Math.max(1, data.length), Math.max(1, sheet.getLastColumn())),
    getRange(r, c, nr = 1, nc = 1) {
      if (typeof r === 'string') [r, c, nr, nc] = a1(r);
      const read = (fmt) => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
        const v = (data[r - 1 + i] || [])[c - 1 + j];
        return fmt ? (v == null ? '' : v instanceof Date ? v.toISOString() : String(v)) : (v == null ? '' : v);
      }));
      const write = (vals) => vals.forEach((row, i) => row.forEach((v, j) => {
        while (data.length < r + i) data.push([]);
        data[r - 1 + i][c - 1 + j] = v;
      }));
      const range = new Proxy({
        getValues: () => read(false),
        getDisplayValues: () => read(true),
        getValue: () => read(false)[0][0],
        setValues: (v) => { write(v); return range; },
        setValue: (v) => { write([[v]]); return range; },
        setFormula: (v) => { write([[v]]); return range; },
        clearContent: () => { write(Array.from({ length: nr }, () => Array(nc).fill(''))); return range; },
        getRow: () => r,
        createTextFinder: (text) => ({ matchEntireCell: () => ({ findNext: () => {
          for (let i = 0; i < nr; i++) if (String((data[r - 1 + i] || [])[c - 1]) === String(text)) return { getRow: () => r + i };
          return null;
        } }) }),
      }, { get: (t, k) => (k in t ? t[k] : () => range) }); // formatting calls are accepted and ignored
      return range;
    },
    deleteRows: (r, n) => { data.splice(r - 1, n); },
    setName: (n) => { name = n; return proxy; },
    _data: () => data,
  };
  const proxy = new Proxy(sheet, { get: (t, k) => (k in t ? t[k] : () => proxy) });
  return proxy;
}

function makeBook(id, tabs = {}) {
  let sheets = Object.entries(tabs).map(([n, g], i) => makeSheet(n, g, i + 1));
  return {
    getId: () => id,
    getName: () => id,
    getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id + '/edit',
    getSheets: () => sheets,
    getSheetByName: (n) => sheets.find((s) => s.getName() === n) || null,
    insertSheet: (n) => { const s = makeSheet(n, [], sheets.length + 1); sheets.push(s); return s; },
    deleteSheet: (s) => { sheets = sheets.filter((x) => x !== s); },
    setSpreadsheetTimeZone() {},
    addEditors() {},
  };
}

/**
 * A fresh project. `books` maps extra spreadsheet IDs to { tabName: grid } (a register, a grade sheet).
 * `user` is who "runs" functions in the editor.
 */
export function load({ books = {}, user = 'owner@example.edu' } = {}) {
  const props = {};
  const cache = {};
  const outbox = [];
  const created = [];
  const fetched = [];
  const main = makeBook('MAIN_SHEET_ID_0000000000000000');
  const all = { [main.getId()]: main };
  Object.entries(books).forEach(([id, tabs]) => { all[id] = makeBook(id, tabs); });
  const sandbox = {
    console, JSON, Math, Date, Object, Array, String, Number, RegExp, Error, isFinite, isNaN, encodeURIComponent,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => main,
      create: (name) => { const id = 'NEW_' + Object.keys(all).length + '_000000000000000000000'; const b = makeBook(id, { Sheet1: [] }); b.getName = () => name; all[id] = b; created.push(b); return b; },
      openById: (id) => { if (!all[id]) throw new Error('No spreadsheet ' + id); return all[id]; },
      newDataValidation: () => new Proxy({}, { get: (t, k) => (k === 'build' ? () => ({}) : () => t.self) }),
      newConditionalFormatRule: () => new Proxy({}, { get: (t, k) => (k === 'build' ? () => ({}) : () => t.self) }),
      flush() {},
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = String(v); },
      setProperties: (o) => Object.assign(props, o),
      deleteProperty: (k) => { delete props[k]; },
    }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; },
      removeAll: (ks) => ks.forEach((k) => delete cache[k]),
    }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      formatDate: (d) => new Date(d).toISOString().slice(0, 16).replace('T', ' '),
      getUuid: () => [8, 4, 4, 4, 12].map((n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')).join('-'),
    },
    MailApp: { sendEmail: (m, subject, body) => outbox.push(typeof m === 'string' ? { to: m, subject, body } : m) },
    Session: { getEffectiveUser: () => ({ getEmail: () => user }) },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: () => chain() },
    DriveApp: { createFolder: () => ({ getId: () => 'folder', addViewers() {} }), getFolderById: () => ({ addViewers() {} }), getFileById: () => ({ addEditors() {} }) },
    UrlFetchApp: { fetch: (url, opt) => { fetched.push({ url, opt }); return { getResponseCode: () => 200, getContentText: () => '{}' }; } },
    ContentService: { createTextOutput: (s) => ({ setMimeType: () => s }), MimeType: { JSON: 'json' } },
    Logger: { log() {} },
  };
  sandbox.SpreadsheetApp.newDataValidation = () => chain();
  sandbox.SpreadsheetApp.newConditionalFormatRule = () => chain();
  vm.createContext(sandbox);
  const src = FILES.map((f) => readFileSync(new URL(f, ROOT), 'utf8')).join('\n;\n');
  // Top-level const/let stay inside the script scope; expose what the tests call.
  vm.runInContext(src + '\n;globalThis.__api = { doPost, setup, pushSnapshot, onLinkedEdit, dataVer_, parseRegister_, generateApiSecret, course_, roster_, rollOf_, emailOf_, actorRoll_, attendanceFor_, publicCourse_, owners_, ss_ };', sandbox);
  const api = sandbox.__api;
  /** Calls an action the way the Worker does, returning { ok, data | status, error }. */
  const call = (action, actor, payload = {}) => {
    const out = api.doPost({ postData: { contents: JSON.stringify({ secret: props.API_SECRET, action, actor, payload }) } });
    return JSON.parse(out);
  };
  return { api, call, props, cache, outbox, main, books: all, sandbox, created, fetched };
}

function chain() {
  const p = new Proxy({}, { get: (t, k) => (k === 'build' ? () => ({}) : () => p) });
  return p;
}
