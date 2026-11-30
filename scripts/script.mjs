#!/usr/bin/env node
// The Apps Script side from the command line, with Google's clasp tool (no copy-pasting files).
//   npm run script:create   new Google Sheet + bound script, files pushed   (once)
//   npm run script:push     send apps-script/*.gs to the script
//   npm run script:deploy   push, then publish a new version of the web app (same URL every time)
// First time only: allow the Apps Script API at https://script.google.com/home/usersettings.
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const CLASP = ['-y', '@google/clasp@2.4.2'];
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const DEPLOY_FILE = '.clasp-deployment';
const run = (args, capture) => {
  const r = spawnSync(NPX, CLASP.concat(args), { stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8' });
  if (r.status !== 0) { console.error('\nclasp ' + args.join(' ') + ' failed.'); process.exit(r.status || 1); }
  return r.stdout || '';
};
const loggedIn = () => existsSync(process.env.HOME + '/.clasprc.json') || run(['login', '--status'], true).includes('logged in');

const cmd = process.argv[2];
if (!loggedIn()) run(['login']);

if (cmd === 'create') {
  if (existsSync('.clasp.json')) { console.error('.clasp.json exists: this folder is already linked to a script. Use npm run script:push.'); process.exit(1); }
  const title = process.argv[3] || 'Course Portal';
  // clasp writes appsscript.json into rootDir on create; keep ours.
  const manifest = readFileSync('apps-script/appsscript.json', 'utf8');
  run(['create', '--type', 'sheets', '--title', title, '--rootDir', 'apps-script']);
  writeFileSync('apps-script/appsscript.json', manifest);
  if (existsSync('apps-script/Code.js')) renameSync('apps-script/Code.js', '.clasp-unused-Code.js');
  run(['push', '--force']);
  console.log('\nDone. Open the new Google Sheet (link above), reload it, and use the menu Course Portal › Set up this sheet.' +
    '\nThen: Course Portal › Generate API secret, and `npm run script:deploy` for the web app URL.');
} else if (cmd === 'push') {
  run(['push', '--force']);
} else if (cmd === 'deploy') {
  run(['push', '--force']);
  const id = existsSync(DEPLOY_FILE) ? readFileSync(DEPLOY_FILE, 'utf8').trim() : '';
  const out = run(id ? ['deploy', '--deploymentId', id, '--description', 'Course Portal'] : ['deploy', '--description', 'Course Portal'], true);
  process.stdout.write(out);
  const m = out.match(/(AKfy[\w-]{20,})/);
  if (m) {
    writeFileSync(DEPLOY_FILE, m[1] + '\n');
    console.log('\nWeb app URL: https://script.google.com/macros/s/' + m[1] + '/exec' + (id ? '  (same as before)' : '  ← give this to `npm run setup`'));
  }
} else {
  console.log('Usage: npm run script:create [title] | script:push | script:deploy');
  process.exit(1);
}
