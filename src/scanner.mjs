// ─────────────────────────────────────────────────────────────
// scanner.mjs — one entry point: URL → full AI-discoverability report
//
// Ties the pipeline together so the CLI (bin/scan.mjs), the local server
// (server.mjs) and the serverless function share one code path:
//
//   fetch-site → extract catalog → weighted audit → recommendations
//
//   await scanUrl('https://store.example')  → report (+ report.recommendations)
// ─────────────────────────────────────────────────────────────
import { fetchSite } from './fetch-site.mjs';
import { extractCatalog } from './extract.mjs';
import { scanAudit } from './audit.mjs';
import { recommend } from './recommend.mjs';

export async function scanUrl(url) {
  const site = await fetchSite(url);
  const catalog = extractCatalog(site);
  const report = scanAudit({ site, catalog });
  report.recommendations = recommend(report);
  return report;
}

export default { scanUrl };
