#!/usr/bin/env node
// `npm run demo`: the real pages on http://localhost:8788 with the invented DEMO101 class.
// No Google, no Cloudflare: demo/mock.js answers every /api call inside the browser.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT || 8788);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.csv': 'text/csv', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

createServer(async (req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/') path = '/index.html';
  else if (!extname(path)) path += '.html';
  const file = path === '/demo/mock.js' ? join(ROOT, 'demo/mock.js') : join(ROOT, 'public', normalize(path).replace(/^(\.\.[/\\])+/, ''));
  try {
    let body = await readFile(file);
    if (extname(file) === '.html') body = Buffer.from(body.toString().replace('<script src="/common.js"></script>', '<script src="/demo/mock.js"></script>\n  <script src="/common.js"></script>'));
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end(await readFile(join(ROOT, 'public/404.html')).catch(() => 'Not found'));
  }
}).listen(PORT, () => {
  console.log('Demo running: http://localhost:' + PORT + '   (student)');
  console.log('              http://localhost:' + PORT + '/ta   http://localhost:' + PORT + '/admin');
  console.log('Sample data only. Ctrl+C to stop.');
});
