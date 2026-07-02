// ─────────────────────────────────────────────────────────────
// recommend.mjs — turn failed checks into a prioritized action list
//
// Ordering (gating vs additive):
//   1. GATING levers first — fail = invisible (crawl access, no-JS HTML).
//   2. Then additive levers by weight (biggest score lift first).
// Non-assessable checks are not recommendations (nothing to fix yet).
//
//   recommend(report) → [{ priority, gating, label, layer, weight, impact, fix }]
// ─────────────────────────────────────────────────────────────

const LAYER_NAME = { 1: 'Structural', 2: 'Semantic', 3: 'Agent Workflow' };
const impactOf = (w, gating) => (gating ? 'Decisive' : w >= 3 ? 'Very high' : w >= 2 ? 'High' : 'Moderate');

export function recommend(report) {
  const failed = report.checks.filter((c) => c.assessable && !c.pass);
  failed.sort((a, b) => (Number(b.gating) - Number(a.gating)) || (b.weight - a.weight) || (a.layer - b.layer));
  return failed.map((c, i) => ({
    priority: i + 1,
    gating: !!c.gating,
    label: c.label,
    layer: c.layer,
    layerName: LAYER_NAME[c.layer],
    weight: c.weight,
    impact: impactOf(c.weight, c.gating),
    fix: c.fix,
  }));
}

export default { recommend };
