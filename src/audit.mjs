// ─────────────────────────────────────────────────────────────
// audit.mjs — site-agnostic AI-discoverability check engine
//
// Scores a `site` bag (from fetch-site.mjs) + an extracted `catalog`
// (from extract.mjs) for ANY e-commerce URL, with weighted checks across
// three layers.
//
// The honest constraint for third-party sites:
//   • Layer 1 (structural)  → checked directly from fetched HTML/robots/feed.
//   • Layer 2 (semantic)    → run the discover-engine against the TARGET's own
//                             catalog, with queries derived from its data.
//   • Layer 3 (agent flow)  → capability DETECTION (we can't transact on a
//                             store we don't own).
// Checks that can't be assessed (e.g. no catalog) are marked assessable:false
// and excluded from the denominator, with a warning — never silently zeroed.
//
//   scanAudit({ site, catalog }) → structured report
// ─────────────────────────────────────────────────────────────
import { AGENTS, LAYERS, grade } from './scoring.mjs';
import Discover from './discover-engine.mjs';

const GROUP_LAYER = {
  Crawlability: 1, 'Structured Data': 1, 'SEO Basics': 1, 'Content Rendering': 1, 'Feed Quality': 1,
  'Semantic Discovery': 2,
  'Agent Workflow': 3,
};
// Levers that are GATING (fail = effectively invisible to AI crawlers).
const GATING = new Set(['robots-allow-gpt', 'robots-allow-gem', 'robots-allow-plx', 'content-home', 'content-product']);

// Strip an accidental HTML soft-404 returned for a text/JSON resource.
const txt = (s) => (s && !/<!doctype html|<html[\s>]/i.test(s) ? s : '');
const stripHtml = (h) => String(h).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const PRICE_RE = /(?:[$£€]\s?\d|[\d,]+\.\d{2})/;

// ── robots.txt: is `bot` actually allowed to crawl the root? ──
function parseRobots(t) {
  const groups = []; let cur = null; let lastWasUA = false;
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const m = line.match(/^(user-agent|allow|disallow)\s*:\s*(.*)$/i); if (!m) continue;
    const key = m[1].toLowerCase(); const val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasUA || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasUA = true;
    } else {
      if (!cur) { cur = { agents: ['*'], rules: [] }; groups.push(cur); }
      cur.rules.push({ key, val }); lastWasUA = false;
    }
  }
  return groups;
}
function robotsAllows(robots, bot) {
  if (!robots.trim()) return true;                 // no robots.txt → open to all
  const b = bot.toLowerCase();
  const groups = parseRobots(robots);
  const g = groups.find((x) => x.agents.includes(b)) || groups.find((x) => x.agents.includes('*'));
  if (!g) return true;
  const blocked = g.rules.some((r) => r.key === 'disallow' && r.val === '/');
  const allowed = g.rules.some((r) => r.key === 'allow' && (r.val === '/' || r.val === ''));
  return !(blocked && !allowed);
}

export function scanAudit({ site, catalog }) {
  const A = AGENTS;
  const index = site.index || '';
  const product = site.product || '';
  const ld = index + '\n' + product;             // combined HTML for schema scans
  const robots = txt(site.robots);
  const llms = txt(site.llms);
  const sitemap = site.sitemap || '';
  const feed = catalog.products || [];
  const hasCatalog = feed.length > 0;
  let acp = {}; try { acp = JSON.parse(site.acpRaw || '{}'); } catch { /* ignore */ }
  const openapi = txt(site.openapiRaw || '');

  const rx = (s, re) => re.test(s);

  const checks = [
    // ── Layer 1 · Crawlability ─────────────────────────────
    { id: 'robots', group: 'Crawlability', label: 'robots.txt exists', weight: 2, agents: [A.gpt, A.gem, A.plx, A.shop],
      pass: robots.length > 0, fix: 'Add a robots.txt at the site root.' },
    { id: 'robots-allow-gpt', group: 'Crawlability', label: 'Allows GPTBot / OAI-SearchBot (ChatGPT)', weight: 2, agents: [A.gpt],
      pass: robotsAllows(robots, 'GPTBot') && robotsAllows(robots, 'OAI-SearchBot'), fix: 'Do not Disallow GPTBot/OAI-SearchBot in robots.txt (allow the search bot to be cited).' },
    { id: 'robots-allow-gem', group: 'Crawlability', label: 'Allows Googlebot / Google-Extended (Gemini)', weight: 2, agents: [A.gem],
      pass: robotsAllows(robots, 'Googlebot') && robotsAllows(robots, 'Google-Extended'), fix: 'Allow Googlebot and Google-Extended in robots.txt.' },
    { id: 'robots-allow-plx', group: 'Crawlability', label: 'Allows PerplexityBot / ClaudeBot', weight: 1, agents: [A.plx],
      pass: robotsAllows(robots, 'PerplexityBot') && robotsAllows(robots, 'ClaudeBot'), fix: 'Allow PerplexityBot and ClaudeBot in robots.txt.' },
    { id: 'sitemap', group: 'Crawlability', label: 'sitemap.xml exists & discoverable', weight: 2, agents: [A.gem, A.shop],
      pass: rx(sitemap, /<urlset|<sitemapindex/i), fix: 'Generate a sitemap.xml at the root and reference it from robots.txt.' },
    { id: 'llms', group: 'Crawlability', label: 'llms.txt exists', weight: 1, agents: [A.gpt, A.plx],
      pass: llms.length > 0, fix: 'Add an llms.txt summarising the catalog (low weight today, good for IDE/agent demos).' },
    { id: 'feed', group: 'Crawlability', label: 'Machine-readable product feed exists', weight: 2, agents: [A.gpt, A.shop],
      pass: catalog.source === 'feed', fix: 'Expose the catalog as a products.json feed.' },

    // ── Layer 1 · Structured Data ──────────────────────────
    { id: 'ld-home', group: 'Structured Data', label: 'JSON-LD on the page', weight: 2, agents: [A.gpt, A.gem, A.plx],
      pass: rx(index, /application\/ld\+json/i), fix: 'Inject schema.org JSON-LD into the page <head>.' },
    { id: 'ld-itemlist', group: 'Structured Data', label: 'ItemList catalog schema', weight: 1, agents: [A.gem, A.shop],
      pass: rx(ld, /"@type"\s*:\s*"?ItemList/i), fix: 'Add an ItemList JSON-LD node listing products.' },
    { id: 'ld-product', group: 'Structured Data', label: 'Product schema with Offer', weight: 2, agents: [A.gpt, A.gem, A.shop],
      pass: rx(ld, /"@type"\s*:\s*"?Product/i) && rx(ld, /"@type"\s*:\s*"?(Offer|AggregateOffer)/i), fix: 'Embed Product JSON-LD nodes with an Offer (price + availability).' },
    { id: 'ld-org', group: 'Structured Data', label: 'Organization / WebSite schema', weight: 1, agents: [A.gem],
      pass: rx(ld, /"@type"\s*:\s*"?(Organization|WebSite)/i), fix: 'Add Organization/WebSite JSON-LD for brand identity.' },
    { id: 'ld-brand', group: 'Structured Data', label: 'Product JSON-LD carries a brand', weight: 2, agents: [A.gpt, A.gem, A.shop],
      pass: rx(product, /application\/ld\+json/i) && rx(product, /"brand"/i), fix: 'Include brand on per-product JSON-LD.' },

    // ── Layer 1 · SEO Basics ───────────────────────────────
    { id: 'seo-desc', group: 'SEO Basics', label: 'Meta description', weight: 1, agents: [A.gpt, A.gem, A.plx],
      pass: rx(index, /<meta\s+name=["']description["']/i), fix: 'Add a <meta name="description">.' },
    { id: 'seo-canonical', group: 'SEO Basics', label: 'Canonical URL', weight: 1, agents: [A.gem],
      pass: rx(index, /rel=["']canonical["']/i), fix: 'Add a <link rel="canonical">.' },
    { id: 'seo-og', group: 'SEO Basics', label: 'OpenGraph tags', weight: 1, agents: [A.gpt, A.plx],
      pass: rx(index, /og:title/i) && rx(index, /og:image/i), fix: 'Add OpenGraph (og:title, og:image) meta tags.' },
    { id: 'seo-twitter', group: 'SEO Basics', label: 'Twitter card', weight: 1, agents: [A.plx],
      pass: rx(index, /twitter:card/i), fix: 'Add a twitter:card meta tag.' },

    // ── Layer 1 · Content Rendering (decisive: no-JS readability) ──
    contentHomeCheck(index, feed, A),
    contentProductCheck(site, product, feed, A),
    variantsVisibleCheck(site, product, feed, A),

    // ── Layer 1 · Feed Quality (assessable only with a catalog) ──
    feedQuality('fq-brand', 'Products have a brand', 1, [A.shop], feed, (p) => !!p.brand, 'Add a brand to every product.'),
    feedQuality('fq-gtin', 'Products have GTIN/MPN', 1, [A.shop], feed, (p) => !!(p.gtin || p.mpn), 'Add GTIN/MPN identifiers to the feed.'),
    feedQuality('fq-avail', 'Products have availability', 2, [A.shop, A.gpt], feed, (p) => !!p.availability, 'Add an availability field to every product.'),
    feedQuality('fq-variants', 'Products have variants (size/colour)', 2, [A.shop, A.gpt], feed, (p) => Array.isArray(p.variants) && p.variants.length > 0, 'Add a variants array (size/colour + per-variant stock).'),
    feedQuality('fq-gcat', 'Google product category mapped', 1, [A.shop], feed, (p) => !!p.google_product_category, 'Map each product to a Google product category.'),
    feedQuality('fq-acp-flags', 'ACP eligibility flags on products', 2, [A.gpt, A.shop], feed, (p) => typeof p.enable_search === 'boolean' && typeof p.enable_checkout === 'boolean', 'Add enable_search/enable_checkout flags for Agentic Commerce.'),
    { id: 'fq-acp-feed', group: 'Feed Quality', label: 'ACP product feed (price + availability + checkout)', weight: 2, agents: [A.gpt, A.shop],
      pass: Array.isArray(acp.products) && acp.products.length > 0 && acp.products.every((i) => /\d\s+[A-Z]{3}$/.test(String(i.price || '')) && i.availability && typeof i.enable_checkout === 'boolean'),
      fix: 'Generate an ACP feed exposing price (e.g. "79 USD"), availability and enable_checkout.' },
  ];

  // ── Layer 2 · Semantic Discovery (derived from the TARGET's catalog) ──
  checks.push(...semanticChecks(feed, A));

  // ── Layer 3 · Agent Workflow (capability detection) ──
  checks.push(...agentWorkflowChecks({ feed, acp, openapi, ld }, A));

  // Finalize: layer, gating, default assessable.
  for (const c of checks) {
    c.layer = GROUP_LAYER[c.group];
    c.gating = GATING.has(c.id);
    if (c.assessable === undefined) c.assessable = true;
    c.pass = !!c.pass;
  }

  // ── Roll-ups (denominator excludes non-assessable checks) ──
  const live = (sub) => sub.filter((c) => c.assessable);
  const pctOf = (sub) => {
    const a = live(sub);
    const tot = a.reduce((s, c) => s + c.weight, 0);
    const got = a.reduce((s, c) => s + (c.pass ? c.weight : 0), 0);
    return tot ? Math.round((got / tot) * 100) : 0;
  };

  const overall = pctOf(checks);
  const groupNames = [...new Set(checks.map((c) => c.group))];
  const layers = Object.entries(LAYERS).map(([id, name]) => {
    const sub = live(checks.filter((c) => c.layer === Number(id)));
    return { id: Number(id), name, pct: pctOf(sub), assessable: sub.length, passed: sub.filter((c) => c.pass).length, total: checks.filter((c) => c.layer === Number(id)).length, grade: grade(pctOf(sub)) };
  });

  const warnings = [...(site.warnings || [])];
  if (!hasCatalog) warnings.push('No machine-readable catalog (feed or Product JSON-LD) found — Layer 2 (semantic) and feed-quality checks were skipped, not failed.');

  return {
    url: site.url, origin: site.origin,
    fetchedPages: site.fetchedPages || [],
    overall, grade: grade(overall),
    layers,
    agents: Object.values(A).map((name) => {
      const sub = live(checks.filter((c) => c.agents.includes(name)));
      const pct = pctOf(sub);
      return { name, pct, grade: grade(pct) };
    }),
    groups: groupNames.map((name) => {
      const all = checks.filter((c) => c.group === name);
      const sub = live(all);
      return { name, pct: pctOf(all), assessed: sub.length, passed: sub.filter((c) => c.pass).length, total: all.length };
    }),
    checks,
    passedCount: live(checks).filter((c) => c.pass).length,
    assessedCount: live(checks).length,
    total: checks.length,
    catalog: { extracted: feed.length, source: catalog.source, fields: catalog.fieldsPresent || [] },
    warnings,
  };
}

// ── Content rendering helpers ──────────────────────────────────
function contentHomeCheck(index, feed, A) {
  const base = { id: 'content-home', group: 'Content Rendering', label: 'Product content readable without JS', weight: 3, agents: [A.gpt, A.gem, A.plx, A.shop], fix: 'Render product names/prices in the raw server HTML — AI crawlers do not run JavaScript.' };
  if (feed.length) {
    const titles = feed.map((p) => p.title).filter((t) => t && t.length > 2);
    const hit = titles.filter((t) => index.includes(t)).length;
    return { ...base, pass: hit >= Math.min(3, titles.length) };
  }
  // No catalog: judge by whether the raw HTML actually carries shop content.
  const text = stripHtml(index);
  return { ...base, pass: text.length > 600 && PRICE_RE.test(text) };
}
function contentProductCheck(site, product, feed, A) {
  const base = { id: 'content-product', group: 'Content Rendering', label: 'Product detail readable without JS', weight: 3, agents: [A.gpt, A.gem, A.plx, A.shop], fix: 'Serve product detail pages as static/server-rendered HTML (title + price visible without JS).' };
  if (!site.productPages || !site.productPages.length) return { ...base, assessable: false };
  const titleHit = feed.some((p) => p.title && p.title.length > 2 && product.includes(p.title));
  const heading = /<h1[^>]*>\s*\S/i.test(product) && PRICE_RE.test(stripHtml(product));
  return { ...base, pass: titleHit || heading };
}
function variantsVisibleCheck(site, product, feed, A) {
  const base = { id: 'variants-visible', group: 'Content Rendering', label: 'Variants/sizes visible on product page', weight: 2, agents: [A.gpt, A.shop], fix: 'Render available sizes/variants in the static product HTML.' };
  if (!site.productPages || !site.productPages.length) return { ...base, assessable: false };
  const sizeInHtml = feed.some((p) => (p.variants || []).some((v) => v.size && product.includes(String(v.size))));
  const markup = /<option|data-variant|name=["']?(size|variant)|class=["'][^"']*\b(size|variant|swatch)/i.test(product);
  return { ...base, pass: sizeInHtml || markup };
}
function feedQuality(id, label, weight, agents, feed, pred, fix) {
  return { id, group: 'Feed Quality', label, weight, agents, fix, assessable: feed.length > 0, pass: feed.length > 0 && feed.every(pred) };
}

// ── Layer 2: semantic checks derived from the catalog ──────────
function semanticChecks(feed, A) {
  const skip = (id, label, weight, agents, fix) => ({ id, group: 'Semantic Discovery', label, weight, agents, fix, assessable: false, pass: false });
  if (feed.length < 2)
    return [skip('sem-color', 'Colour + price query filters correctly', 2, [A.gpt, A.gem, A.plx], 'Expose enough catalog data for NL search to be testable.')];

  const out = [];
  // Colour + price: pick a product that has both, query, assert hard filters hold.
  const cp = feed.find((p) => p.color && p.price > 0);
  if (cp) {
    const color = String(cp.color).split(/\s+/)[0];
    const max = Math.ceil(cp.price);
    const q = `${color} under $${max}`;
    out.push(semCheck('sem-color', 'Colour + price query filters correctly', 2, [A.gpt, A.gem, A.plx], feed, q,
      (r) => String(r.product.color).toLowerCase().includes(color.toLowerCase()) && r.product.price <= max,
      'Apply colour and price as hard filters when resolving a natural-language query.'));
  }
  // Brand query: results must all be that brand.
  const bp = feed.find((p) => p.brand);
  if (bp) {
    const q = String(bp.brand);
    out.push(semCheck('sem-brand', 'Brand query returns the right products', 2, [A.gpt, A.plx, A.shop], feed, q,
      (r) => String(r.product.brand || '').toLowerCase() === q.toLowerCase(),
      'Match brand names from the catalog so "<brand> shoes" resolves correctly.'));
  }
  // Size query (only if numeric sizes exist — what the NL engine can parse).
  const sized = feed.find((p) => (p.variants || []).some((v) => /\d/.test(String(v.size || '')) && v.availability === 'in_stock'));
  if (sized) {
    const v = sized.variants.find((x) => /\d/.test(String(x.size || '')) && x.availability === 'in_stock');
    const num = String(v.size).match(/\d+/)[0];
    const q = `size ${num}`;
    out.push(semCheck('sem-size', 'Size query respects per-variant inventory', 2, [A.gpt, A.shop], feed, q,
      (r) => (r.product.variants || []).some((x) => String(x.size).includes(num) && x.availability === 'in_stock'),
      'Resolve size requests against per-variant inventory.'));
  } else {
    out.push(skip('sem-size', 'Size query respects per-variant inventory', 2, [A.gpt, A.shop], 'Expose per-variant sizes + stock so size queries are testable.'));
  }
  return out;
}
function semCheck(id, label, weight, agents, feed, query, every, fix) {
  let pass = false;
  try {
    const { results } = Discover.discover(feed, query, { limit: 5 });
    pass = results.length > 0 && results.every(every);
  } catch { pass = false; }
  return { id, group: 'Semantic Discovery', label: `${label}  ⟨"${query}"⟩`, weight, agents, fix, pass };
}

// ── Layer 3: agent-workflow capability detection ───────────────
function agentWorkflowChecks({ feed, acp, openapi, ld }, A) {
  const acpOk = Array.isArray(acp.products) && acp.products.length > 0;
  return [
    { id: 'aw-feed', group: 'Agent Workflow', label: 'Agent-readable product data (search input)', weight: 2, agents: [A.gpt, A.shop],
      pass: feed.length > 0 && (acpOk || feed.every((p) => p.price > 0)), fix: 'Expose a structured feed/endpoint an agent can search (id, title, price).' },
    { id: 'aw-offer', group: 'Agent Workflow', label: 'Offers carry price + availability', weight: 2, agents: [A.gpt, A.shop],
      pass: feed.length > 0 && feed.every((p) => p.price > 0 && p.availability), fix: 'Ensure every offer has a concrete price and availability so agents can decide.' },
    { id: 'aw-variant', group: 'Agent Workflow', label: 'Per-variant inventory exposed', weight: 1, agents: [A.gpt, A.shop],
      pass: feed.length > 0 && feed.some((p) => (p.variants || []).some((v) => v.availability && v.inventory_quantity != null)), fix: 'Expose per-variant availability + stock so an agent never guesses.' },
    { id: 'aw-checkout', group: 'Agent Workflow', label: 'Checkout eligibility (ACP) signalled', weight: 2, agents: [A.gpt, A.shop],
      pass: (acpOk && acp.products.every((i) => typeof i.enable_checkout === 'boolean')) || (feed.length > 0 && feed.every((p) => typeof p.enable_checkout === 'boolean')), fix: 'Signal checkout eligibility (ACP enable_checkout) so agents can buy on the user\'s behalf.' },
    { id: 'aw-api', group: 'Agent Workflow', label: 'Agent API discoverable (OpenAPI / endpoints)', weight: 2, agents: [A.gpt, A.shop],
      pass: openapi.includes('openapi') || /\/api\/(search|cart|checkout)/i.test(ld), fix: 'Publish an OpenAPI contract / documented search→cart→checkout endpoints for agents.' },
  ];
}

export default { scanAudit };
