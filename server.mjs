// ─────────────────────────────────────────────────────────────
// server.mjs — local HTTP server: web UI + scan API on one origin
//
//   node server.mjs        (listens on http://localhost:8788)
//   npm run serve
//
// Mirrors netlify/functions/scan.mjs so you can run the whole thing locally
// without deploying. Open http://localhost:8788/ for the UI.
//
//   GET  /api/health
//   POST /api/scan   { "url": "https://store.example" }   → JSON report
//   GET  /api/scan?url=https://store.example              → JSON report
//   GET  /  (+ static files)                              → served from web/
// ─────────────────────────────────────────────────────────────
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize } from 'node:path';
import { scanUrl } from './src/scanner.mjs';

const PORT = process.env.PORT || 8788;
const WEB = join(dirname(fileURLToPath(import.meta.url)), 'web');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.xml': 'application/xml', '.txt': 'text/plain' };

async function serveStatic(res, pathname) {
  // Resolve safely inside web/ (no path traversal).
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(WEB, rel);
  if (!file.startsWith(WEB)) { res.writeHead(403); return res.end('forbidden'); }
  try {
    const body = await readFile(file);
    const ext = file.slice(file.lastIndexOf('.'));
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
}

const send = (res, code, body) => {
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body, null, 2));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); } });
  });

const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  try {
    if (path === '/api/health')
      return send(res, 200, { status: 'ok', service: 'AI Discoverability Scanner', usage: 'POST /api/scan { url }' });

    if (path === '/api/scan') {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const target = body.url || url.searchParams.get('url');
      if (!target) return send(res, 400, { error: 'missing_url', message: 'Provide { "url": "https://…" }.' });
      try {
        const report = await scanUrl(target);
        return send(res, 200, report);
      } catch (e) {
        return send(res, 422, { error: 'scan_failed', url: target, message: String((e && e.message) || e) });
      }
    }

    // Anything else → static file from web/ (index.html, css, js…).
    if (req.method === 'GET') return serveStatic(res, path);

    return send(res, 404, { error: 'not_found', path });
  } catch (e) {
    return send(res, 500, { error: 'server_error', message: String((e && e.message) || e) });
  }
});

server.listen(PORT, () => {
  console.log(`AI Discoverability Scanner → http://localhost:${PORT}/`);
  console.log(`API: curl -X POST localhost:${PORT}/api/scan -H 'Content-Type: application/json' -d '{"url":"https://example.com"}'`);
});
