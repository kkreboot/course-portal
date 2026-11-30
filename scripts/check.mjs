#!/usr/bin/env node
// `npm run check`: syntax of every script, wrangler.toml filled in, and no leftover real data.
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const root = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
let failed = 0;
const pass = (m) => console.log('\x1b[32m✔\x1b[0m ' + m);
const fail = (m) => { failed++; console.log('\x1b[31m✖\x1b[0m ' + m); };
const warn = (m) => console.log('\x1b[33m!\x1b[0m ' + m);

const syntax = (label, code) => {
  const r = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: code, encoding: 'utf8' });
  const r2 = r.status === 0 ? r : spawnSync(process.execPath, ['--check'], { input: code, encoding: 'utf8' });
  if (r2.status === 0) pass(label); else fail(label + '\n' + r2.stderr.split('\n').slice(0, 4).join('\n'));
};

for (const f of readdirSync(new URL('public/', root)).filter((f) => f.endsWith('.js'))) syntax('public/' + f, read('public/' + f));
syntax('src/worker.js', read('src/worker.js'));
syntax('apps-script/*.gs (as one project)', ['Course.gs', 'DoubtDesk.gs', 'WebApi.gs', 'Sheets.gs'].map((f) => read('apps-script/' + f)).join('\n;\n'));

const toml = read('wrangler.toml');
const v = (k) => (toml.match(new RegExp('^' + k + '\\s*=\\s*"([^"]*)"', 'm')) || [])[1] || '';
if (/\.apps\.googleusercontent\.com$/.test(v('GOOGLE_CLIENT_ID')) && !v('GOOGLE_CLIENT_ID').startsWith('REPLACE_ME')) pass('GOOGLE_CLIENT_ID set');
else warn('GOOGLE_CLIENT_ID still the placeholder: run `npm run setup` before deploying');
if (v('ALLOWED_DOMAIN') === 'example.edu') warn('ALLOWED_DOMAIN is example.edu: set your institute domain');

// The versions GitHub announces must match the code.
const ver = JSON.parse(read('version.json'));
const pkg = JSON.parse(read('package.json')).version;
const wv = (read('src/worker.js').match(/PORTAL_VERSION = '([^']+)'/) || [])[1];
const sv = Number((read('apps-script/Sheets.gs').match(/SCRIPT_VERSION_ = (\d+)/) || [])[1]);
const av = Number((read('apps-script/WebApi.gs').match(/VERSION: (\d+)/) || [])[1]);
if (ver.portal === pkg && pkg === wv && ver.appsScript === sv && sv === av) pass('versions agree (portal ' + pkg + ', Apps Script ' + sv + ')');
else fail('version.json, package.json, worker.js, Sheets.gs and WebApi.gs disagree about the version');

// The repository must never carry a real class list: roll lists live in the course sheet.
for (const f of ['roster.txt', 'src/roster.js', 'staff.tsv']) {
  try { read(f); fail(f + ' exists: real student data belongs in the Google Sheet, not the repository'); } catch { /* good */ }
}

console.log(failed ? '\n' + failed + ' problem(s).' : '\nAll good.');
process.exit(failed ? 1 : 0);
