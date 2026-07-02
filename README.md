# AI Discoverability Scanner

Score **any e-commerce URL** for how discoverable and buyable it is by AI agents
(ChatGPT, Gemini, Perplexity, AI shopping) — and get a **prioritized list of fixes**.

It crawls a site the way real AI bots do — as `GPTBot`, **without executing
JavaScript** — then runs weighted checks across three layers and returns a score
plus ranked recommendations.

```
node bin/scan.mjs https://books.toscrape.com/
```
```
OVERALL AI-READINESS
  █████░░░░░░░░░░░░░░░░  24/100  (grade F)
…
APPROACHES TO RAISE THE SCORE (priority order)
   1. robots.txt exists            +2w  [L1 · High]
   2. sitemap.xml exists …         +2w  [L1 · High]
   3. Machine-readable product feed exists  …
```

## Install / run

Requires **Node 18+** (uses native `fetch`). Zero dependencies.

```bash
# CLI
node bin/scan.mjs <url>            # pretty report
node bin/scan.mjs <url> --json     # raw JSON (the API contract)

# Web UI + API on one origin → http://localhost:8788/
npm run serve                      # (= node server.mjs)

# As an installed CLI
npm link && ai-scan <url>
```

Or use the engine directly:

```js
import { scanUrl } from 'ai-discoverability-scanner';
const report = await scanUrl('https://store.example');
console.log(report.overall, report.recommendations);
```

## HTTP API

`POST /api/scan` with `{ "url": "https://store.example" }` → JSON report
(also `GET /api/scan?url=…`). Served locally by `server.mjs` and in production by
the Netlify function in [`netlify/functions/scan.mjs`](netlify/functions/scan.mjs)
(routed via [`netlify.toml`](netlify.toml)).

```bash
curl -X POST localhost:8788/api/scan \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://store.example"}'
```

## What it scores

Weighted checks across three layers. A check that can't be assessed for a given
site (e.g. no machine-readable catalog to test semantic search against) is marked
**not assessable** and excluded from the denominator — never silently failed.

| Layer | What it measures | How |
|------|------------------|-----|
| **1 · Structural Readiness** | Can a crawler reach, render & parse it? | robots.txt (allows GPTBot/OAI-SearchBot, Googlebot/Google-Extended, PerplexityBot/ClaudeBot), sitemap, llms.txt, JSON-LD (Product/Offer/Brand/Org/ItemList), SEO meta, **content readable without JS**, feed quality (GTIN/MPN, availability, variants, ACP flags) |
| **2 · Semantic Discoverability** | Does NL search return the right products? | Extracts the site's own catalog (JSON-LD or feed) and runs the bundled NL engine with queries **derived from that catalog** (colour+price, brand, size), asserting the stated filters hold |
| **3 · Agent Workflow Readiness** | Can an agent act on it? | Capability detection: agent-readable product data, offers with price+availability, per-variant inventory, ACP checkout eligibility, a discoverable agent API (OpenAPI / endpoints) |

### The honest constraint

For a store you don't own, you can fetch its HTML/robots/feed but you **cannot run
its checkout or its search engine**. So Layer 1 is checked directly; Layer 2 runs
the bundled NL engine against the target's **own extracted catalog**; and Layer 3
is **capability detection**, not a live transaction. Most real stores score low on
Layer 3 today — that's accurate, and it's the upgrade path (Agentic Commerce / ACP).

## Response shape

```jsonc
{
  "url": "…", "overall": 78, "grade": "B",
  "fetchedPages": ["…"],
  "layers":  [{ "id":1, "name":"Structural Readiness", "pct":92, "grade":"A", "passed":24, "assessable":24, "total":26 }],
  "agents":  [{ "name":"ChatGPT", "pct":80, "grade":"B" }],
  "groups":  [{ "name":"Crawlability", "pct":100, "passed":7, "assessed":7, "total":7 }],
  "checks":  [{ "id","group","layer","label","weight","pass","assessable","gating","fix" }],
  "recommendations": [{ "priority":1, "gating":true, "label":"…", "layer":1, "weight":3, "impact":"Decisive", "fix":"…" }],
  "catalog": { "extracted": 24, "source": "jsonld", "fields": ["price","brand","gtin","variants"] },
  "warnings": ["…"]
}
```

## Architecture

```
src/
  fetch-site.mjs      smart crawl (page + robots/sitemap/llms + 2–3 product pages + feed/ACP/OpenAPI probes); SSRF-guarded
  extract.mjs         JSON-LD / feed → canonical catalog
  discover-engine.mjs NL discovery engine (pure) — powers Layer 2
  scoring.mjs         agents, layers, grade thresholds
  audit.mjs           weighted checks + roll-ups
  recommend.mjs       failed checks → ranked fixes (gating first, then weight)
  scanner.mjs         scanUrl(): the pipeline
bin/scan.mjs          CLI
server.mjs            local web UI + API (one origin)
web/                  static UI (index.html, styles.css, app.js)
netlify/functions/    serverless /api/scan
```

## Safety

Server-side fetches are guarded: http(s) only, private/loopback hosts rejected
(basic SSRF guard), per-request timeout, response-size cap, and a hard page cap.

## License

MIT
