// Gratis zoekwoord- en concurrentieonderzoek:
// - Google Autocomplete: echte zoekvragen rond een onderwerp (geen volumes, wel wat mensen typen).
// - Sitemaps van concurrenten: welke onderwerpen zij hebben (alleen URL's lezen, geen pagina-inhoud kopiëren).
import { get, sleep, pool } from './http.mjs';
import { sitemapLocs } from './html.mjs';

export async function autocomplete(q, hl = 'en', gl = 'us') {
  const r = await get(`https://suggestqueries.google.com/complete/search?client=firefox&hl=${hl}&gl=${gl}&q=${encodeURIComponent(q)}`, { timeout: 15000 });
  try { return (JSON.parse(r.body)[1] || []).map(s => String(s).toLowerCase()); } catch { return []; }
}

// Seeds × modifiers, beleefd (±1 verzoek per 1,2 s), met een maximum per run
export async function suggestions(seeds, { modifiers = ['', 'how to', 'what is', 'can you', 'best', 'why', 'vs'], max = 90 } = {}) {
  const qs = []; for (const s of seeds) for (const m of modifiers) qs.push(m ? (m === 'vs' ? `${s} vs` : `${m} ${s}`) : s);
  const out = new Map();
  for (const q of qs.sort(() => Math.random() - 0.5).slice(0, max)) {
    for (const s of await autocomplete(q)) if (!out.has(s)) out.set(s, q);
    await sleep(1200);
  }
  return [...out.keys()];
}

// Onderwerpen uit de sitemaps van concurrenten: slug → leesbare titel
export async function competitorTopics(competitors, { perSite = 400 } = {}) {
  const res = {};
  await pool(competitors, 2, async c => {
    try {
      let maps = c.sitemaps || [];
      if (!maps.length) { const rb = await get(`https://${c.domain}/robots.txt`); maps = [...rb.body.matchAll(/^sitemap:\s*(\S+)/gim)].map(m => m[1]); }
      const urls = [];
      const queue = [...maps]; let fetched = 0;
      while (queue.length && fetched < 25 && urls.length < perSite * 4) {
        const m = queue.shift(); fetched++;
        if (c.skipMaps && new RegExp(c.skipMaps, 'i').test(m)) continue;
        const r = await get(m, { timeout: 25000 });
        if (r.status !== 200) continue;
        const locs = sitemapLocs(r.body);
        if (/<sitemapindex/i.test(r.body)) queue.push(...locs.filter(l => !c.skipMaps || !new RegExp(c.skipMaps, 'i').test(l)).slice(0, 40));
        else urls.push(...locs);
      }
      const inc = c.include ? new RegExp(c.include, 'i') : null, exc = new RegExp(c.exclude || '/(news|tag|author|page|category|video)/', 'i');
      const topics = urls.filter(u => (!inc || inc.test(u)) && !exc.test(u))
        .map(u => decodeURIComponent(new URL(u).pathname.split('/').filter(Boolean).pop() || ''))
        .map(s => s.replace(/\.(html?|php)$/, '').replace(/[-_]+/g, ' ').replace(/\b\d{5,}\b/g, '').trim())
        .filter(s => s.split(' ').length >= 2 && s.length < 90);
      res[c.domain] = [...new Set(topics)].sort(() => Math.random() - 0.5).slice(0, perSite);
    } catch (e) { res[c.domain] = []; console.log(`Concurrent ${c.domain}: ${e.message}`); }
  });
  return res;
}
