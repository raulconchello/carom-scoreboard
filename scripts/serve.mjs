#!/usr/bin/env node
// Minimal static server for dist/, for local testing only (no dependencies).
//   node scripts/serve.mjs [--port 8080] [--host 127.0.0.1]
// Like GitHub Pages: /es redirects to /es/, unknown paths get 404.html with status 404.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

export function createServer(dir = path.join(ROOT, 'dist')) {
  const base = path.resolve(dir);
  return http.createServer((req, res) => {
    const send = (status, file, headers = {}) => {
      res.writeHead(status, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...headers });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    };
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
    const file = path.join(base, pathname);
    if (file !== base && !file.startsWith(base + path.sep)) { res.writeHead(403); return res.end(); }
    let stat = null;
    try { stat = fs.statSync(file); } catch {}
    if (stat && stat.isDirectory()) {
      if (!pathname.endsWith('/')) { res.writeHead(301, { Location: pathname + '/' }); return res.end(); }
      if (fs.existsSync(path.join(file, 'index.html'))) return send(200, path.join(file, 'index.html'));
    } else if (stat && stat.isFile()) return send(200, file);
    const notFound = path.join(base, '404.html');
    if (fs.existsSync(notFound)) return send(404, notFound);
    res.writeHead(404); res.end('Not found');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
  const port = Number(arg('port', process.env.PORT || 8080));
  const host = arg('host', '127.0.0.1');
  createServer().listen(port, host, () => console.log(`Serving dist/ at http://${host}:${port}/`));
}
