// ─────────────────────────────────────────────────────────────
// netlify/functions/scan.mjs — AI-discoverability scanner API (serverless)
//
// Scores ANY e-commerce URL and returns a weighted score + prioritized fixes.
// Same engine as the CLI (src/scanner.mjs); esbuild bundles it.
//
//   POST /api/scan   { "url": "https://store.example" }   → JSON report
//   GET  /api/scan?url=https://store.example              → JSON report
//   GET  /api/scan   (no url)                             → health
//
// Routing is configured in netlify.toml ([[redirects]] → this function).
// ─────────────────────────────────────────────────────────────
import { scanUrl } from '../../src/scanner.mjs';

const json = (statusCode, body) => ({
  statusCode,
  headers: {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  },
  body: JSON.stringify(body, null, 2),
});

export const handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return json(204, {});

  let body = {};
  try { body = event.body ? JSON.parse(event.body) : {}; } catch { /* ignore */ }
  const target = body.url || event.queryStringParameters?.url;

  if (!target)
    return json(200, { status: 'ok', service: 'AI Discoverability Scanner', usage: 'POST /api/scan { url }' });

  try {
    const report = await scanUrl(target);
    return json(200, report);
  } catch (e) {
    return json(422, { error: 'scan_failed', url: target, message: String((e && e.message) || e) });
  }
};
