#!/usr/bin/env node
// `npm run update`: the latest code from GitHub, the Worker redeployed, and (if this folder was
// linked with `npm run script:create`) the Apps Script pushed and its web app updated in place.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const step = (label, cmd, args) => {
  console.log('\n\x1b[1m' + label + '\x1b[0m');
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.status !== 0) { console.error('\x1b[31m✖\x1b[0m ' + label + ' failed.'); process.exit(r.status || 1); }
};

step('Getting the latest code', 'git', ['pull', '--ff-only']);
step('Installing', NPM, ['install', '--no-audit', '--no-fund']);
step('Checking', NPM, ['run', 'check']);
if (existsSync('.clasp.json')) step('Updating the Apps Script and its web app', NPM, ['run', 'script:deploy']);
else console.log('\n! The Apps Script is not linked to this folder: paste the files in apps-script/ into the editor and deploy a new version (README, step 3).');
step('Deploying the portal', NPX, ['wrangler', 'deploy']);
console.log('\n\x1b[32m✔\x1b[0m Up to date. Admin › Health shows the versions.');
