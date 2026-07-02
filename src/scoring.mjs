// ─────────────────────────────────────────────────────────────
// scoring.mjs — shared scoring constants
//
// The AI agents we score readiness for, the three readiness layers, and the
// letter-grade thresholds. Kept tiny and dependency-free so every surface
// (engine, CLI, server, function) shares one definition.
// ─────────────────────────────────────────────────────────────

// The AI shopping/search agents each check maps to.
export const AGENTS = { gpt: 'ChatGPT', gem: 'Gemini', plx: 'Perplexity', shop: 'Shopping' };

// The three readiness layers every check belongs to (via its group).
export const LAYERS = {
  1: 'Structural Readiness',     // can a crawler reach, render & parse it?
  2: 'Semantic Discoverability', // does NL search return the right products?
  3: 'Agent Workflow Readiness', // can an agent search → cart → checkout?
};

export const grade = (pct) => (pct >= 90 ? 'A' : pct >= 80 ? 'B' : pct >= 65 ? 'C' : pct >= 50 ? 'D' : 'F');

export default { AGENTS, LAYERS, grade };
