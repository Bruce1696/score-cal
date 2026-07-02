#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────
// bin/scan.mjs — terminal view of the AI-discoverability scanner
//
//   node bin/scan.mjs <url>          → score any e-commerce URL
//   node bin/scan.mjs <url> --json   → raw JSON report (the API contract)
//   ai-scan <url>                    → when installed globally
// ─────────────────────────────────────────────────────────────
import { scanUrl } from '../src/scanner.mjs';

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m',
};
const bar = (pct) => {
  const n = Math.round(pct / 5);
  const col = pct >= 80 ? C.green : pct >= 50 ? C.yellow : C.red;
  return col + '█'.repeat(n) + C.dim + '░'.repeat(20 - n) + C.reset;
};

const url = process.argv[2];
if (!url) {
  console.error('Usage: ai-scan <url> [--json]');
  process.exit(1);
}
const asJson = process.argv.includes('--json');

let r;
try {
  r = await scanUrl(url);
} catch (e) {
  console.error(`${C.red}Scan failed: ${String((e && e.message) || e)}${C.reset}`);
  process.exit(1);
}

if (asJson) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }

console.log(`\n${C.bold}╔══════════════════════════════════════════════════════╗${C.reset}`);
console.log(`${C.bold}║   AI DISCOVERABILITY SCANNER                         ║${C.reset}`);
console.log(`${C.bold}╚══════════════════════════════════════════════════════╝${C.reset}`);
console.log(`${C.dim}URL: ${r.url}${C.reset}`);
console.log(`${C.dim}Fetched: ${r.fetchedPages.length} resource(s) · catalog: ${r.catalog.extracted} product(s) via ${r.catalog.source}${C.reset}\n`);

console.log(`${C.bold}OVERALL AI-READINESS${C.reset}`);
console.log(`  ${bar(r.overall)}  ${C.bold}${r.overall}/100  (grade ${r.grade})${C.reset}\n`);

console.log(`${C.bold}READINESS BY LAYER${C.reset}`);
for (const l of r.layers) {
  const note = l.assessable < l.total ? C.dim + ` (${l.assessable}/${l.total} assessable)` + C.reset : '';
  console.log(`  ${('Layer ' + l.id + ' · ' + l.name).padEnd(34)} ${bar(l.pct)}  ${String(l.pct).padStart(3)}/100  ${l.grade}  ${C.dim}(${l.passed}/${l.assessable})${C.reset}${note}`);
}

console.log(`\n${C.bold}PER-AGENT READINESS${C.reset}`);
for (const a of r.agents)
  console.log(`  ${a.name.padEnd(11)} ${bar(a.pct)}  ${String(a.pct).padStart(3)}/100  ${a.grade}`);

console.log(`\n${C.bold}BY CATEGORY${C.reset}`);
for (const g of r.groups) {
  const skipped = g.assessed < g.total ? C.dim + `  (${g.total - g.assessed} n/a)` + C.reset : '';
  console.log(`  ${g.name.padEnd(20)} ${bar(g.pct)}  ${g.passed}/${g.assessed}${skipped}`);
}

if (r.recommendations.length) {
  console.log(`\n${C.bold}${C.cyan}APPROACHES TO RAISE THE SCORE (priority order)${C.reset}`);
  for (const rec of r.recommendations) {
    const tag = rec.gating ? `${C.red}🔒 GATING${C.reset}` : `${C.dim}+${rec.weight}w${C.reset}`;
    console.log(`  ${String(rec.priority).padStart(2)}. ${rec.label}  ${tag} ${C.dim}[L${rec.layer} · ${rec.impact}]${C.reset}`);
    console.log(`      ${C.cyan}→ ${rec.fix}${C.reset}`);
  }
} else {
  console.log(`\n${C.green}All assessable checks passed — this store is AI-discoverable & agent-ready.${C.reset}`);
}

if (r.warnings.length) {
  console.log(`\n${C.yellow}NOTES${C.reset}`);
  for (const w of r.warnings) console.log(`  ${C.dim}• ${w}${C.reset}`);
}

console.log(`\n${C.dim}Passed ${r.passedCount}/${r.assessedCount} assessable checks (${r.total} total).${C.reset}\n`);
