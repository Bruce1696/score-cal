// ─────────────────────────────────────────────────────────────
// extract.mjs — turn a scanned site into a canonical product catalog
//
// AI crawlers understand a store through its machine-readable data, not its
// pixels. This module pulls that data two ways and normalizes it into the
// shape discover-engine.mjs expects, so Layer-2 (semantic) checks can run
// against the TARGET site's own catalog:
//
//   1. JSON-LD  — every <script type="application/ld+json"> across the pages
//                 we fetched (Product / ItemList / @graph nodes).
//   2. JSON feed — a discovered products.json / feed (array or {products:[]}).
//
//   extractCatalog(site) → { products[], source, fieldsPresent[] }
//
// Best-effort and defensive: malformed JSON is skipped, never thrown.
// ─────────────────────────────────────────────────────────────

// Pull and parse every JSON-LD block from an HTML string.
function parseJsonLd(html) {
  const nodes = [];
  const re = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    for (const n of flattenLd(data)) nodes.push(n);
  }
  return nodes;
}

// Flatten arrays, @graph containers and ItemList into individual nodes.
function flattenLd(data, out = []) {
  if (Array.isArray(data)) { data.forEach((d) => flattenLd(d, out)); return out; }
  if (!data || typeof data !== 'object') return out;
  if (Array.isArray(data['@graph'])) data['@graph'].forEach((d) => flattenLd(d, out));
  if (Array.isArray(data.itemListElement))
    data.itemListElement.forEach((el) => flattenLd(el?.item || el, out));
  out.push(data);
  return out;
}

const typeOf = (n) => [].concat(n?.['@type'] || []).map((t) => String(t).toLowerCase());
const isProduct = (n) => typeOf(n).includes('product');

const toNumber = (v) => {
  if (v == null) return undefined;
  const n = parseFloat(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : undefined;
};

const normAvailability = (v) => {
  const s = String(v || '').toLowerCase();
  if (/instock|in_stock|available/.test(s)) return 'in_stock';
  if (/outofstock|out_of_stock|soldout|sold_out|discontinued/.test(s)) return 'out_of_stock';
  return undefined;
};

const firstOffer = (offers) => (Array.isArray(offers) ? offers[0] : offers) || {};

// Map one schema.org Product node → canonical product.
function productFromLd(n, idx) {
  const offer = firstOffer(n.offers);
  const offersArr = Array.isArray(n.offers) ? n.offers : [];
  const brand = typeof n.brand === 'object' ? n.brand?.name : n.brand;
  const rating = n.aggregateRating
    ? { rate: toNumber(n.aggregateRating.ratingValue) || 0, count: toNumber(n.aggregateRating.reviewCount || n.aggregateRating.ratingCount) || 0 }
    : { rate: 0, count: 0 };
  // Variants: a multi-offer Product is the most common variant signal in JSON-LD.
  const variants = offersArr.length > 1
    ? offersArr.map((o) => ({
        size: o.name || o.sku || '',
        sku: o.sku,
        availability: normAvailability(o.availability) || 'in_stock',
        inventory_quantity: normAvailability(o.availability) === 'out_of_stock' ? 0 : 1,
        price: toNumber(o.price),
      }))
    : [];
  return {
    id: n.sku || n.productID || n.mpn || `ld-${idx}`,
    title: n.name || '',
    description: typeof n.description === 'string' ? n.description : '',
    price: toNumber(offer.price ?? offer.lowPrice) ?? 0,
    currency: offer.priceCurrency || 'USD',
    category: String(n.category || '').toLowerCase(),
    color: String(n.color || '').toLowerCase(),
    material: String(n.material || ''),
    brand: brand || undefined,
    gtin: n.gtin13 || n.gtin || n.gtin12 || n.gtin8 || undefined,
    mpn: n.mpn || undefined,
    availability: normAvailability(offer.availability),
    rating,
    variants,
    _from: 'jsonld',
  };
}

// Map one JSON-feed entry → canonical product (keep original fields too, so
// feed-quality checks can read store-native keys like google_product_category).
function productFromFeed(p, idx) {
  return {
    ...p,
    id: p.id ?? p.sku ?? `feed-${idx}`,
    title: p.title || p.name || '',
    description: typeof p.description === 'string' ? p.description : '',
    price: toNumber(p.price) ?? 0,
    category: String(p.category || p.google_product_category || '').toLowerCase(),
    color: String(p.color || '').toLowerCase(),
    material: String(p.material || ''),
    brand: p.brand || undefined,
    availability: normAvailability(p.availability) || p.availability,
    rating: p.rating && typeof p.rating === 'object' ? p.rating : { rate: toNumber(p.rating) || 0, count: 0 },
    variants: Array.isArray(p.variants) ? p.variants : [],
    _from: 'feed',
  };
}

// Which canonical fields are actually populated across the catalog.
const TRACKED_FIELDS = ['price', 'brand', 'gtin', 'mpn', 'color', 'category', 'availability', 'variants', 'rating'];
function presentFields(products) {
  return TRACKED_FIELDS.filter((f) =>
    products.some((p) => {
      const v = p[f];
      if (Array.isArray(v)) return v.length > 0;
      if (f === 'rating') return v && v.rate > 0;
      return v != null && v !== '' && v !== 0;
    }));
}

export function extractCatalog(site) {
  // 1. Prefer a real JSON feed if we found one (richest, most reliable).
  let feed = [];
  if (site.feedRaw) {
    try {
      const parsed = JSON.parse(site.feedRaw);
      feed = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.products) ? parsed.products : []);
    } catch { /* ignore */ }
  }
  if (feed.length) {
    const products = feed.map(productFromFeed).filter((p) => p.title);
    if (products.length) return { products, source: 'feed', fieldsPresent: presentFields(products) };
  }

  // 2. Fall back to JSON-LD harvested across the page + product pages.
  const html = [site.index, ...(site.productPages || []).map((p) => p.html)].join('\n');
  const ldProducts = parseJsonLd(html).filter(isProduct).map(productFromLd).filter((p) => p.title);
  // Dedupe by title (the same product can appear in ItemList + on its own page).
  const seen = new Set();
  const products = ldProducts.filter((p) => { const k = p.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  if (products.length) return { products, source: 'jsonld', fieldsPresent: presentFields(products) };

  return { products: [], source: 'none', fieldsPresent: [] };
}

export default { extractCatalog };
