// ─────────────────────────────────────────────────────────────
// fetch-site.mjs — smart fetcher for the AI-discoverability scanner
//
// Given ANY e-commerce URL, fetch it the way an AI crawler would and gather
// the signals the audit needs. Fetches as an AI-crawler UA (no JS execution,
// like the real bots), with an SSRF guard, per-request timeout and a page cap.
//
//   fetchSite('https://store.example/p/123')
//     → { url, origin, index, product, productPages[], robots, sitemap,
//         llms, feedRaw, acpRaw, openapiRaw, fetchedPages[], warnings[] }
//
// The returned `site` bag is consumed by extract.mjs + audit.mjs.
// ─────────────────────────────────────────────────────────────

const UA = 'GPTBot/1.0 (+https://openai.com/gptbot)'; // crawl as an AI bot — no JS, raw HTML
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 3 * 1024 * 1024; // 3 MB cap per response
const MAX_PRODUCT_PAGES = 3;

// Product-looking URL paths (heuristic). Matches /products/123, /p/123,
// /dp/B0..., and file styles like /product-10.html or /item_42.
const PRODUCT_PATH = /\/(?:products?|p|dp|item|sku|listing)(?:[/\-_]|$)/i;

// ── SSRF guard: only public http(s) hosts ─────────────────────
function assertPublicUrl(u) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    throw new Error(`Unsupported protocol "${u.protocol}" — only http(s) URLs can be scanned.`);
  const host = u.hostname.toLowerCase();
  const isPrivate =
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.') ||                       // bare hostnames (intranet)
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (isPrivate) throw new Error(`Refusing to scan a private/loopback host "${host}".`);
}

// ── One safe fetch: UA, timeout, size cap, never throws ───────
async function fetchText(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/json,application/xml,*/*' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!r.ok) return { ok: false, status: r.status, text: '', finalUrl: r.url || url };
    const buf = await r.arrayBuffer();
    const text = new TextDecoder('utf-8').decode(buf.byteLength > MAX_BYTES ? buf.slice(0, MAX_BYTES) : buf);
    return { ok: true, status: r.status, text, finalUrl: r.url || url };
  } catch (e) {
    return { ok: false, status: 0, text: '', error: String((e && e.message) || e), finalUrl: url };
  } finally {
    clearTimeout(t);
  }
}

// Absolute, same-origin URLs from <a href> and sitemap <loc>, deduped.
function discoverProductUrls({ origin, pageHtml, sitemapXml, pageUrl }) {
  const found = new Set();
  const add = (raw) => {
    try {
      const abs = new URL(raw, pageUrl);
      if (abs.origin !== origin) return;            // same-origin only
      abs.hash = '';
      const s = abs.toString();
      if (s === pageUrl) return;                    // skip the page we already have
      if (PRODUCT_PATH.test(abs.pathname)) found.add(s);
    } catch { /* ignore malformed hrefs */ }
  };
  for (const m of sitemapXml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) add(m[1]);
  for (const m of pageHtml.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["']/gi)) add(m[1]);
  return [...found].slice(0, MAX_PRODUCT_PAGES);
}

export async function fetchSite(inputUrl, { maxProductPages = MAX_PRODUCT_PAGES } = {}) {
  const u = new URL(inputUrl);
  assertPublicUrl(u);
  const origin = u.origin;
  const pageUrl = u.toString();
  const warnings = [];
  const fetchedPages = [];

  // 1. Core signals in parallel: the page + the three root files.
  const [page, robots, sitemapRoot, llms] = await Promise.all([
    fetchText(pageUrl),
    fetchText(`${origin}/robots.txt`),
    fetchText(`${origin}/sitemap.xml`),
    fetchText(`${origin}/llms.txt`),
  ]);
  if (!page.ok) warnings.push(`Could not fetch the page (${page.status || page.error || 'network error'}).`);
  fetchedPages.push(pageUrl);

  // robots.txt may point to a non-default sitemap — follow it if root had none.
  let sitemap = sitemapRoot;
  if (!sitemap.ok || !sitemap.text.includes('<urlset')) {
    const ref = robots.text.match(/^\s*Sitemap:\s*(\S+)/im);
    if (ref) { const s = await fetchText(ref[1]); if (s.ok) sitemap = s; }
  }

  // 2. Discover & fetch up to N product pages (sitemap + on-page links).
  const productUrls = discoverProductUrls({
    origin, pageHtml: page.text, sitemapXml: sitemap.text, pageUrl,
  }).slice(0, maxProductPages);
  const productResults = await Promise.all(productUrls.map(fetchText));
  const productPages = [];
  productUrls.forEach((url, i) => {
    if (productResults[i].ok) { productPages.push({ url, html: productResults[i].text }); fetchedPages.push(url); }
  });
  if (!productPages.length) warnings.push('No internal product pages discovered (sitemap/links) — product-level checks use the scanned page only.');

  // 3. Discover machine-readable feeds (best-effort; common conventions).
  const feedCandidates = ['/products.json', '/feed.json', '/api/products.json'];
  let feedRaw = '';
  for (const path of feedCandidates) {
    const r = await fetchText(`${origin}${path}`);
    if (r.ok && r.text.trim().startsWith('[')) { feedRaw = r.text; fetchedPages.push(`${origin}${path}`); break; }
    if (r.ok && r.text.includes('"products"')) { feedRaw = r.text; fetchedPages.push(`${origin}${path}`); break; }
  }
  const acpCandidates = ['/api/feed.acp.json', '/feed.acp.json'];
  let acpRaw = '';
  for (const path of acpCandidates) {
    const r = await fetchText(`${origin}${path}`);
    if (r.ok && r.text.includes('"products"')) { acpRaw = r.text; fetchedPages.push(`${origin}${path}`); break; }
  }

  // An OpenAPI contract is the clearest "agent API discoverable" signal.
  let openapiRaw = '';
  for (const path of ['/api/openapi.json', '/openapi.json']) {
    const r = await fetchText(`${origin}${path}`);
    if (r.ok && r.text.includes('openapi')) { openapiRaw = r.text; fetchedPages.push(`${origin}${path}`); break; }
  }

  return {
    url: pageUrl,
    origin,
    index: page.text,                              // the scanned page
    product: productPages[0]?.html || page.text,   // representative product page
    productPages,
    robots: robots.text,
    sitemap: sitemap.text,
    llms: llms.text,
    feedRaw,
    acpRaw,
    openapiRaw,
    fetchedPages,
    warnings,
  };
}

export default { fetchSite };
