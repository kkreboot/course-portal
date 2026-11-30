// Worker side: config, sessions, enrolment from the sheet's roll list, admin routes, health.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { _test } from '../src/worker.js';

const ENV = {
  GOOGLE_CLIENT_ID: 'demo.apps.googleusercontent.com', ALLOWED_DOMAIN: 'example.edu', COURSE: 'DEMO101',
  APPS_SCRIPT_URL: 'https://script.google.com/macros/s/AKfyDEMO/exec', API_SECRET: 'x'.repeat(32), SESSION_SECRET: 'y'.repeat(48),
  ASSETS: { fetch: async () => new Response('page') },
};
const ORIGIN = 'https://portal.example.workers.dev';
let calls = [];
let answers = {};

beforeEach(() => {
  _test.reset();
  calls = [];
  answers = {
    settings: { submissionsClose: '', modules: ['Module 1'], resolvedVia: [], course: { code: 'PHY101', timezone: 'Europe/London', domain: 'example.edu' } },
    ping: { version: 40, course: 'PHY101', students: 3, admins: 1 },
    me: {},
    students: { items: [] },
    saveStudents: { count: 2 },
  };
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const data = answers[body.action];
    return new Response(JSON.stringify(data === undefined ? { ok: false, status: 400, error: 'Unknown action: ' + body.action } : { ok: true, data }));
  };
});

async function cookie(s) {
  const token = await _test.signSession({ email: 'x@example.edu', name: 'X', role: 'student', admin: false, viewer: false, roll: '', exp: Date.now() + 3.6e6, ...s }, ENV);
  return 'dd_session=' + token;
}

async function hit(path, { session, body } = {}) {
  const headers = {};
  if (session) headers.Cookie = await cookie(session);
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; headers.Origin = ORIGIN; }
  const req = new Request(ORIGIN + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await worker.fetch(req, ENV, { waitUntil() {} });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test('config takes the course name and details from the sheet', async () => {
  const r = await hit('/api/config');
  assert.equal(r.status, 200);
  assert.equal(r.data.course, 'PHY101');
  assert.equal(r.data.courseInfo.timezone, 'Europe/London');
  assert.equal(r.data.clientId, ENV.GOOGLE_CLIENT_ID);
});

test('a student session carries the roll number from the roll list', async () => {
  const r = await hit('/api/me', { session: { email: 'b26xx9001@example.edu', roll: 'B26XX9001' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.roll, 'B26XX9001');
});

test('a student who is not on the roll list is refused', async () => {
  const r = await hit('/api/me', { session: { email: 'stranger@example.edu', roll: '' } });
  assert.equal(r.status, 403);
  assert.match(r.data.error, /roll list/);
});

test('signed-out requests get 401', async () => {
  assert.equal((await hit('/api/me')).status, 401);
});

test('only admins can replace the roll list; the rows reach Apps Script as sent', async () => {
  const rows = [{ roll: 'B26XX9001' }, { roll: 'B26XX9002' }];
  const student = await hit('/api/admin/students', { session: { roll: 'B26XX9001' }, body: { rows } });
  assert.equal(student.status, 403);
  const admin = await hit('/api/admin/students', { session: { email: 'owner@example.edu', admin: true }, body: { rows, dryRun: true } });
  assert.equal(admin.status, 200);
  const sent = calls.find((c) => c.action === 'saveStudents');
  assert.deepEqual(sent.payload, { rows, dryRun: true });
  assert.equal(sent.actor, 'owner@example.edu');
});

test('a POST from another origin is refused', async () => {
  const req = new Request(ORIGIN + '/api/admin/course', {
    method: 'POST', headers: { Origin: 'https://evil.example', Cookie: await cookie({ admin: true }), 'Content-Type': 'application/json' }, body: '{}',
  });
  const res = await worker.fetch(req, ENV, { waitUntil() {} });
  assert.equal(res.status, 403);
});

test('health lists the roll list and admins for an admin, without any secret', async () => {
  const r = await hit('/api/health', { session: { email: 'owner@example.edu', admin: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const names = r.data.checks.map((c) => c.name);
  for (const n of ['GOOGLE_CLIENT_ID', 'APPS_SCRIPT_URL', 'API_SECRET', 'SESSION_SECRET', 'Apps Script', 'Course', 'Roll list', 'Admins']) assert.ok(names.includes(n), n);
  assert.ok(!JSON.stringify(r.data).includes(ENV.API_SECRET));
  assert.ok(!JSON.stringify(r.data).includes('AKfyDEMO'));
});

test('health fails when the roll list is empty', async () => {
  answers.ping = { version: 40, course: 'PHY101', students: 0, admins: 1 };
  const r = await hit('/api/health', { session: { email: 'owner@example.edu', admin: true } });
  assert.equal(r.status, 503);
  assert.equal(r.data.checks.find((c) => c.name === 'Roll list').ok, false);
});

function kv() {
  const m = new Map();
  return { m, put: async (k, v) => { m.set(k, v); }, get: async (k, type) => (m.has(k) ? (type === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null) };
}

async function snapshot(env, ver, students) {
  const shards = Array.from({ length: 8 }, () => ({}));
  const shardOf = (r) => { let h = 0; for (let i = 0; i < r.length; i++) h = (h * 31 + r.charCodeAt(i)) >>> 0; return h % 8; };
  Object.entries(students).forEach(([r, v]) => { shards[shardOf(r)][r] = v; });
  return worker.fetch(new Request(ORIGIN + '/api/snapshot', { method: 'POST', headers: { 'X-Portal-Secret': ENV.API_SECRET, 'Content-Type': 'application/json' }, body: JSON.stringify({ ver, shards }) }), env, { waitUntil() {} });
}

test('snapshots: stored with the secret, served while current, ignored once the data version moves on', async () => {
  const env = { ...ENV, SNAP: kv() };
  const bad = await worker.fetch(new Request(ORIGIN + '/api/snapshot', { method: 'POST', headers: { 'X-Portal-Secret': 'wrong' }, body: '{}' }), env, { waitUntil() {} });
  assert.equal(bad.status, 401);
  answers.settings.dataVer = 'v1';
  answers.marks = { found: true, from: 'apps-script' };
  assert.equal((await snapshot(env, 'v1', { B26XX9001: { marks: { found: true, from: 'snapshot' }, attendance: null } })).status, 200);
  const session = { email: 'b26xx9001@example.edu', roll: 'B26XX9001' };
  const req = async () => { const c = await cookie(session); return worker.fetch(new Request(ORIGIN + '/api/marks', { headers: { Cookie: c } }), env, { waitUntil() {} }).then((r) => r.json()); };
  _test.reset();
  assert.equal((await req()).from, 'snapshot', 'current snapshot: served from Cloudflare');
  assert.ok(!calls.some((c) => c.action === 'marks'), 'Apps Script not asked');
  answers.settings.dataVer = 'v2';
  _test.reset();
  assert.equal((await req()).from, 'apps-script', 'data changed since the snapshot: asked live');
});

test('seating can be published with a bearer token, without a browser session or origin', async () => {
  answers.publishByToken = { published: 2, kind: 'classroom' };
  const res = await worker.fetch(new Request(ORIGIN + '/api/publish/seating', {
    method: 'POST', headers: { Authorization: 'Bearer cpt_abc', 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'classroom', rows: [{ roll: 'A' }, { roll: 'B' }] }),
  }), ENV, { waitUntil() {} });
  assert.equal(res.status, 200);
  const sent = calls.find((c) => c.action === 'publishByToken');
  assert.equal(sent.payload.token, 'cpt_abc');
  assert.equal(sent.payload.rows.length, 2);
  const none = await worker.fetch(new Request(ORIGIN + '/api/publish/seating', { method: 'POST', body: '{}' }), ENV, { waitUntil() {} });
  assert.equal(none.status, 401);
});
