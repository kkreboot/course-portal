#!/usr/bin/env node
// `npm run setup`: fills in wrangler.toml, deploys the Worker and stores its three secrets.
// Safe to run again: press Enter to keep any value already set. Secrets are sent straight to
// Cloudflare through wrangler and never written to disk or printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import readline from 'node:readline';

const TOML = new URL('../wrangler.toml', import.meta.url);
const WRANGLER = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const bold = (s) => '\x1b[1m' + s + '\x1b[0m';
const dim = (s) => '\x1b[2m' + s + '\x1b[0m';
const ok = (s) => console.log('\x1b[32m✔\x1b[0m ' + s);
const warn = (s) => console.log('\x1b[33m!\x1b[0m ' + s);

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
let muted = false;
rl._writeToOutput = function (s) { if (!muted || /\n/.test(s)) rl.output.write(muted ? '\n' : s); };
const ask = (q, def = '') => new Promise((res) => rl.question(q + (def ? dim(' [' + def + ']') : '') + ': ', (a) => res(a.trim() || def)));
const askSecret = (q) => new Promise((res) => { rl.question(q + ': ', (a) => { muted = false; res(a.trim()); }); muted = true; });

function wrangler(args, input) {
  return new Promise((resolve) => {
    const p = spawn(WRANGLER, ['wrangler', ...args], { stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'] });
    if (input !== undefined) { p.stdin.write(input); p.stdin.end(); }
    p.on('close', (code) => resolve(code === 0));
  });
}

function getVar(toml, key) { const m = toml.match(new RegExp('^' + key + '\\s*=\\s*"([^"]*)"', 'm')); return m ? m[1] : ''; }
function setVar(toml, key, value) { return toml.replace(new RegExp('^(' + key + '\\s*=\\s*)"[^"]*"', 'm'), '$1' + JSON.stringify(value)); }

async function main() {
  console.log('\n' + bold('Course Portal setup') + '\n' + dim('Press Enter to keep the value in brackets.') + '\n');

  // 1. Cloudflare account
  const who = spawnSync(WRANGLER, ['wrangler', 'whoami'], { encoding: 'utf8' });
  if (who.status !== 0 || /not authenticated|You are not/i.test(who.stdout + who.stderr)) {
    console.log('Signing in to Cloudflare: a browser window opens.');
    if (!(await wrangler(['login']))) throw new Error('Cloudflare sign-in did not finish. Run `npx wrangler login`, then `npm run setup` again.');
  }
  ok('Signed in to Cloudflare');

  // 2. wrangler.toml
  let toml = readFileSync(TOML, 'utf8');
  const name = await ask('Worker name (the site is https://<name>.<your-subdomain>.workers.dev)', toml.match(/^name\s*=\s*"([^"]+)"/m)[1]);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error('A Worker name is lower-case letters, digits and hyphens.');
  toml = toml.replace(/^name\s*=\s*"[^"]*"/m, 'name = ' + JSON.stringify(name));
  let cid = getVar(toml, 'GOOGLE_CLIENT_ID');
  cid = await ask('Google OAuth client ID', cid.startsWith('REPLACE_ME') ? '' : cid);
  if (!/\.apps\.googleusercontent\.com$/.test(cid)) throw new Error('The client ID ends in .apps.googleusercontent.com (README, step 4).');
  toml = setVar(toml, 'GOOGLE_CLIENT_ID', cid);
  const domain = (await ask('Institute email domain (only these accounts can sign in; "-" for any Google account)', getVar(toml, 'ALLOWED_DOMAIN'))).replace(/^@/, '');
  toml = setVar(toml, 'ALLOWED_DOMAIN', domain === '-' ? '' : domain.toLowerCase());
  toml = setVar(toml, 'COURSE', await ask('Course code (shown until the sheet answers)', getVar(toml, 'COURSE')));
  if (!/^\[\[kv_namespaces\]\]/m.test(toml)) {
    const fast = (await ask('Turn on fast pages (student pages served from Cloudflare KV, free)? y/n', 'y')).toLowerCase().startsWith('y');
    if (fast) {
      const r = spawnSync(WRANGLER, ['wrangler', 'kv', 'namespace', 'create', name + '-snap'], { encoding: 'utf8' });
      const id = ((r.stdout || '') + (r.stderr || '')).match(/id\s*=\s*"([0-9a-f]{32})"|"id":\s*"([0-9a-f]{32})"/);
      if (id) {
        toml = toml.replace(/# \[\[kv_namespaces\]\]\n# binding = "SNAP"\n# id = "your-namespace-id"/, '[[kv_namespaces]]\nbinding = "SNAP"\nid = "' + (id[1] || id[2]) + '"');
        if (!/^\[\[kv_namespaces\]\]/m.test(toml)) toml += '\n[[kv_namespaces]]\nbinding = "SNAP"\nid = "' + (id[1] || id[2]) + '"\n';
        ok('KV namespace created for fast pages');
      } else warn('Could not create the KV namespace; fast pages stay off (README, "Faster pages").');
    }
  }
  writeFileSync(TOML, toml);
  ok('wrangler.toml saved');

  // 3. Secrets
  console.log('\n' + dim('From the Apps Script editor or `npm run script:deploy` (README, steps 2-3):'));
  let saved = '';
  try { saved = readFileSync(new URL('../.clasp-deployment', import.meta.url), 'utf8').trim(); } catch { /* not linked */ }
  let url = await ask('Apps Script web app URL (ends in /exec)', saved ? 'https://script.google.com/macros/s/' + saved + '/exec' : '');
  if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url) && !/^AKfy[\w-]{20,}$/.test(url)) throw new Error('That is not an Apps Script web app URL (https://script.google.com/macros/s/…/exec).');
  const secret = await askSecret('API secret printed by generateApiSecret() (hidden; Enter to keep the current one)');
  rl.close();

  // 4. Deploy, then secrets (a secret needs the Worker to exist).
  console.log('\n' + bold('Deploying…'));
  if (!(await wrangler(['deploy']))) throw new Error('Deploy failed: see the message above.');
  const put = async (key, value) => {
    if (!value) return warn(key + ' kept as it was');
    if (await wrangler(['secret', 'put', key], value)) ok(key + ' stored');
    else throw new Error('Could not store ' + key + '.');
  };
  await put('APPS_SCRIPT_URL', url);
  await put('API_SECRET', secret);
  const existing = spawnSync(WRANGLER, ['wrangler', 'secret', 'list'], { encoding: 'utf8' });
  if (!/SESSION_SECRET/.test(existing.stdout || '')) await put('SESSION_SECRET', randomBytes(48).toString('base64url'));
  else ok('SESSION_SECRET already set (kept, so nobody is signed out)');

  console.log('\n' + bold('Almost done.') + '\n' +
    '  1. In Google Cloud Console › Credentials › your OAuth client, add the site to ' + bold('Authorized JavaScript origins') + ':\n' +
    '       https://' + name + '.<your-subdomain>.workers.dev   (the address wrangler printed above)\n' +
    '  2. Open that address + /admin and sign in as the first admin.\n' +
    '  3. Admin › Course details: check everything, then Admin › Students: upload the roll list.\n' +
    '  4. Admin › Health shows a green checklist when everything is connected.\n');
}

main().catch((e) => { rl.close(); console.error('\n\x1b[31m✖\x1b[0m ' + e.message); process.exit(1); });
