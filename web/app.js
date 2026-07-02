// ─────────────────────────────────────────────────────────────
// app.js — browser client for the AI Discoverability Scanner
//
// Posts a URL to the scan API (/api/scan) and renders the weighted score,
// per-layer/agent/category breakdowns and the prioritized fix list.
// Pure vanilla JS, no dependencies.
//
// API endpoint resolution (in order): ?api= query param → same-origin /api/scan.
// Optional ?url= auto-runs a scan on load (handy for sharing a result link).
// ─────────────────────────────────────────────────────────────
(function () {
  const $ = (id) => document.getElementById(id);
  const API = new URLSearchParams(location.search).get('api') || '/api/scan';

  const EXAMPLES = [
    'https://books.toscrape.com/',
    'https://www.gymshark.com/',
  ];

  const els = {
    input: $('urlInput'), btn: $('scanBtn'), examples: $('examples'),
    loading: $('loading'), loadingMsg: $('loadingMsg'), error: $('error'), results: $('results'),
    overall: $('overall'), grade: $('grade'), gauge: $('gauge'),
    scanUrl: $('scanUrl'), scanSub: $('scanSub'), agents: $('agents'),
    layers: $('layers'), groups: $('groups'),
    recs: $('recs'), recsBlock: $('recsBlock'), warnBlock: $('warnBlock'), warnings: $('warnings'),
  };

  const colorFor = (pct) => (pct >= 80 ? '#16a34a' : pct >= 50 ? '#f59e0b' : '#dc2626');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Build the example chips.
  EXAMPLES.forEach((u) => {
    const b = document.createElement('button');
    b.className = 'sc-ex';
    b.textContent = u.replace(/^https?:\/\//, '').replace(/\/$/, '');
    b.onclick = () => { els.input.value = u; run(); };
    els.examples.appendChild(b);
  });

  function show(view) {
    els.loading.hidden = view !== 'loading';
    els.error.hidden = view !== 'error';
    els.results.hidden = view !== 'results';
  }

  function barRow(label, sub, pct, valText) {
    const col = colorFor(pct);
    return `<div class="sc-bar-row">
      <div class="sc-bar-label">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</div>
      <div class="sc-bar-track"><div class="sc-bar-fill" style="width:${pct}%;background:${col}"></div></div>
      <div class="sc-bar-val">${valText}</div>
    </div>`;
  }

  function render(r) {
    // Scorecard
    els.overall.textContent = r.overall;
    els.grade.textContent = 'Grade ' + r.grade;
    els.gauge.style.setProperty('--pct', r.overall);
    els.gauge.style.setProperty('--col', colorFor(r.overall));
    els.scanUrl.textContent = r.url;
    els.scanSub.textContent = `Fetched ${r.fetchedPages.length} resource(s) · catalog: ${r.catalog.extracted} product(s) via ${r.catalog.source} · ${r.passedCount}/${r.assessedCount} assessable checks passed`;

    // Agent chips
    els.agents.innerHTML = r.agents.map((a) =>
      `<span class="sc-agent"><span class="dot" style="background:${colorFor(a.pct)}"></span>${esc(a.name)} <span class="pct">${a.pct}</span></span>`
    ).join('');

    // Layers
    els.layers.innerHTML = r.layers.map((l) => {
      const sub = l.assessable < l.total ? `${l.assessable}/${l.total} assessable` : '';
      return barRow(`Layer ${l.id} · ${l.name}`, sub, l.pct, `${l.pct} <span class="g">${l.grade}</span>`);
    }).join('');

    // Categories
    els.groups.innerHTML = r.groups.map((g) => {
      const na = g.assessed < g.total ? `${g.total - g.assessed} n/a` : '';
      return barRow(g.name, na, g.pct, `${g.passed}/${g.assessed}`);
    }).join('');

    // Recommendations
    if (r.recommendations.length) {
      els.recs.innerHTML = r.recommendations.map((rec) => {
        const badge = rec.gating
          ? '<span class="sc-badge gating">🔒 Gating</span>'
          : `<span class="sc-badge weight">+${rec.weight}w</span>`;
        return `<li class="sc-rec ${rec.gating ? 'gating' : ''}">
          <div class="sc-rec-head">
            <span class="sc-rec-title">${rec.priority}. ${esc(rec.label)}</span>
            ${badge}
            <span class="sc-badge layer">L${rec.layer} · ${esc(rec.impact)}</span>
          </div>
          <div class="sc-rec-fix">${esc(rec.fix)}</div>
        </li>`;
      }).join('');
    } else {
      els.recs.innerHTML = '<div class="sc-allpass">✓ All assessable checks passed — this store is AI-discoverable &amp; agent-ready.</div>';
    }

    // Warnings
    if (r.warnings && r.warnings.length) {
      els.warnBlock.hidden = false;
      els.warnings.innerHTML = r.warnings.map((w) => `<li>${esc(w)}</li>`).join('');
    } else {
      els.warnBlock.hidden = true;
    }

    show('results');
  }

  async function run() {
    const url = els.input.value.trim();
    if (!url) { els.input.focus(); return; }
    const target = /^https?:\/\//i.test(url) ? url : 'https://' + url;
    els.input.value = target;

    els.btn.disabled = true;
    els.loadingMsg.textContent = `Crawling ${target.replace(/^https?:\/\//, '')} as an AI bot…`;
    show('loading');

    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: target }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.message || data.error || `Scan failed (${res.status}).`);
      render(data);
      history.replaceState(null, '', `?url=${encodeURIComponent(target)}`);
    } catch (e) {
      els.error.textContent = `Could not scan that URL: ${e.message}`;
      show('error');
    } finally {
      els.btn.disabled = false;
    }
  }

  els.btn.addEventListener('click', run);
  els.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });

  // Auto-run if a ?url= was provided (shareable result links).
  const preset = new URLSearchParams(location.search).get('url');
  if (preset) { els.input.value = preset; run(); }
})();
