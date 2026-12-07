#!/usr/bin/env node
// `npm run build:pages`: the offline demo as a static site in site/, for GitHub Pages.
// The portal's pages use root paths (/app.css, /ta, ...), which break when the site is served from a
// sub-folder such as kkreboot.github.io/course-portal/, so this copy rewrites them to relative ones
// and loads demo/mock.js before the page scripts. The real portal (public/) is not changed.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'site');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync(join(ROOT, 'public'), OUT, { recursive: true });
mkdirSync(join(OUT, 'demo'));
cpSync(join(ROOT, 'demo', 'mock.js'), join(OUT, 'demo', 'mock.js'));
cpSync(join(ROOT, 'docs', 'screenshots'), join(OUT, 'screenshots'), { recursive: true });

const ROUTES = ['ta', 'admin', 'calendar', 'stats'];
let changed = 0;
const rewrite = (file, fn) => {
  const p = join(OUT, file);
  const before = readFileSync(p, 'utf8');
  const after = fn(before);
  if (after !== before) changed++;
  writeFileSync(p, after);
};

for (const f of readdirSync(OUT).filter((f) => f.endsWith('.html'))) {
  rewrite(f, (s) => {
    s = s.replace(/(src|href)="\/(?!\/)([^"]*)"/g, (m, attr, rest) => {
      if (rest === '') return attr + '="./"';
      const route = rest.match(/^([a-z]+)([?#].*)?$/);
      if (route && ROUTES.includes(route[1])) return attr + '="' + route[1] + '.html' + (route[2] || '') + '"';
      return attr + '="' + rest + '"';
    });
    return s.replace('<script src="common.js"></script>', '<script src="demo/mock.js"></script>\n  <script src="common.js"></script>');
  });
}

for (const f of readdirSync(OUT).filter((f) => f.endsWith('.js'))) {
  rewrite(f, (s) => s
    .replace(/(['"])\/\?/g, '$1./?')                                  // '/?as=' and "/?student=1"
    .replace(new RegExp(`(['"])\\/(${ROUTES.join('|')})([?'"])`, 'g'), '$1$2.html$3')  // '/ta', "/calendar?as="
    .replace(/location\.href = '\/'/g, "location.href = './'")
    .replace(/a\[href="\/"\]/g, 'a[href="./"]'));
}

rewrite('demo/mock.js', (s) => s
  .replace("realFetch('/samples/students_sample.csv')", "realFetch('samples/students_sample.csv')")
  // Work out the page from the last part of the address, whatever folder the site is served from.
  .replace("const page = location.pathname.replace(/\\.html$/, '').replace(/\\/$/, '') || '/';",
    "const page = '/' + (location.pathname.split('/').pop() || '').replace(/\\.html$/, '').replace(/^index$/, '');")
  .replace("link('/', 'Student') + link('/ta', 'TA') + link('/admin', 'Admin') + link('/calendar', 'Calendar')",
    "link('./', 'Student') + link('ta.html', 'TA') + link('admin.html', 'Admin') + link('calendar.html', 'Calendar')")
  .replace("(page === href.replace(/\\/$/, '') || (href === '/' && page === '/'))",
    "(page === '/' + href.replace(/\\.html$/, '').replace(/^\\.\\/$/, ''))"));

writeFileSync(join(OUT, '.nojekyll'), '');
const left = [];
for (const f of readdirSync(OUT).filter((f) => /\.(html|js)$/.test(f))) {
  const s = readFileSync(join(OUT, f), 'utf8');
  (s.match(/(src|href)="\/[^/"][^"]*"/g) || []).forEach((m) => left.push(f + ': ' + m));
}
if (left.length) { console.error('Root paths left:\n' + left.join('\n')); process.exit(1); }
console.log('site/ built (' + changed + ' files rewritten). Try it: npx http-server site  or  python3 -m http.server -d site');
