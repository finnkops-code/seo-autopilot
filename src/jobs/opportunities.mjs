// Dagelijks: kansen uit Search Console omzetten in wijzigingen.
// 1. Lopende title-tests evalueren (na 28 dagen): houden of terugdraaien.
// 2. Pagina's met te lage CTR voor hun positie: nieuwe title/description als test.
// 3. "Striking distance" (positie 5-20): extra interne links vanaf sterke pagina's in dezelfde sectie.
// 4. Nieuwe pagina's van elk type (regels en gidsen) op basis van Search Console, Autocomplete en concurrenten.
// 5. Indexering: sitemap-pagina's zonder vertoningen laten inspecteren.
import { gsc, inspect, hasGoogle } from '../lib/google.mjs';
import { json, hasLLM } from '../lib/llm.mjs';
import { loadJsonFile } from '../lib/state.mjs';
import { hasRepo } from '../lib/repo.mjs';
import { contentGaps } from './content.mjs';
import { valid } from './audit.mjs';
import { pool } from '../lib/http.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const daysSince = d => (Date.now() - new Date(d).getTime()) / 864e5;
// Verwachte CTR per positie (ruwe branchecurve); alleen gebruikt om uitschieters naar beneden te vinden
const EXPECT = [0, .28, .15, .10, .07, .05, .04, .03, .025, .02, .018];
const expected = pos => EXPECT[Math.min(10, Math.max(1, Math.round(pos)))] || .01;

export default async function opportunities({ site, state }) {
  if (!hasGoogle()) return { reportTitle: 'Kansen uit Search Console (dagelijks)', report: 'Overgeslagen: secret GOOGLE_SA_JSON ontbreekt.', state: false };
  const L = site.limits; const out = []; const files = {};
  const overrides = await loadJsonFile(site, 'overrides', {});
  const links = await loadJsonFile(site, 'links', {});
  const pathOf = u => new URL(u).pathname;
  // Site met titeltests per paginatype (job titles): die types en nieuwsartikelen (te kort in trek) hier overslaan, en een losse
  // titel alleen houden als hij aantoonbaar beter is
  const strict = !!site.files.titleTests;
  const tested = strict ? [/^\/news\//, ...Object.values((await loadJsonFile(site, 'titleTests', null))?.types || {}).map(t => new RegExp(t.match))] : [];

  const rows = await gsc(site.gscProperty, { dimensions: ['page', 'query'], days: 28, rowLimit: 50000 });
  const pagesAgg = {};
  for (const r of rows) {
    if (!r.page.startsWith(site.url)) continue; // http- en www-varianten negeren
    const p = (pagesAgg[pathOf(r.page)] ||= { clicks: 0, impressions: 0, posW: 0, queries: [] });
    p.clicks += r.clicks; p.impressions += r.impressions; p.posW += r.position * r.impressions; p.queries.push(r);
  }
  for (const p of Object.values(pagesAgg)) { p.position = p.posW / Math.max(1, p.impressions); p.ctr = p.clicks / Math.max(1, p.impressions); p.queries.sort((a, b) => b.impressions - a.impressions); }
  const titles = state.audit?.pages || {};

  // 1. Lopende tests evalueren
  state.experiments ||= {};
  for (const [path, ex] of Object.entries(state.experiments)) {
    if (ex.status !== 'running' || daysSince(ex.start) < L.titleTestDays) continue;
    const now = pagesAgg[path];
    if (strict) {
      const v = proof(ex.baseline, now);
      if (v === 'unknown' && daysSince(ex.start) < 120) continue; // nog niet te zeggen: morgen weer kijken
      ex.end = today(); ex.result = { ctr: now?.ctr ?? 0, position: now?.position ?? null, impressions: now?.impressions ?? 0 };
      if (v === 'better') { ex.status = 'kept'; overrides[path] = { ...overrides[path], source: 'ctr-test-kept' }; out.push(`Test ${path}: aantoonbaar meer klikken, nieuwe title blijft`); }
      else { ex.status = 'reverted'; if (ex.previous) overrides[path] = ex.previous; else delete overrides[path]; out.push(`Test ${path}: ${v === 'worse' ? 'minder klikken' : 'geen bewezen winst'}, oude title terug`); }
      continue;
    }
    ex.end = today();
    if (!now || now.impressions < 50) { ex.status = 'inconclusive'; out.push(`Test ${path}: te weinig vertoningen, override blijft staan`); continue; }
    // CTR vergelijken met wat bij de nieuwe positie verwacht mag worden (corrigeert voor rankingverschuivingen)
    const before = ex.baseline.ctr / expected(ex.baseline.position), after = now.ctr / expected(now.position);
    ex.result = { ctr: now.ctr, position: now.position, impressions: now.impressions, lift: after / Math.max(1e-6, before) - 1 };
    if (after < before * 0.9) {
      if (ex.previous) overrides[path] = ex.previous; else delete overrides[path];
      ex.status = 'reverted'; out.push(`Test ${path}: CTR slechter (${pct(ex.result.lift)}), teruggedraaid`);
    } else { ex.status = 'kept'; overrides[path] = { ...overrides[path], source: 'ctr-test-kept' }; out.push(`Test ${path}: CTR ${pct(ex.result.lift)}, nieuwe title blijft`); }
  }

  // 2. Lage CTR → nieuwe title/description
  const candidates = Object.entries(pagesAgg)
    .filter(([path, p]) => p.impressions >= 50 && p.position <= 12 && p.ctr < expected(p.position) * 0.6)
    .filter(([path]) => !tested.some(re => re.test(path)))
    .filter(([path]) => !state.experiments[path] || daysSince(state.experiments[path].start) > 60)
    .sort((a, b) => b[1].impressions - a[1].impressions).slice(0, L.titleTestsPerDay);
  if (hasLLM()) for (const [path, p] of candidates) {
    const cur = titles[path] || {};
    const res = await json(`You are the SEO editor of ${site.name} (${site.topic}). This page ranks on Google but gets too few clicks for its position.
Write a more compelling title and meta description that match what searchers want, using the real search queries below.
Rules: title max 60 characters, include the most important query naturally near the start, no brand name, no clickbait, no ALL CAPS,
do not add facts, numbers or years that are not in the input. Description 120-155 characters, factual, with a clear reason to click.
URL: ${site.url}${path}
Current title: ${cur.t || '(unknown)'}
H1: ${cur.h || ''}
Average position: ${p.position.toFixed(1)}, CTR: ${(p.ctr * 100).toFixed(1)}%
Top queries (impressions): ${p.queries.slice(0, 8).map(q => `${q.query} (${q.impressions})`).join('; ')}
Return JSON: {"title": "...", "description": "..."}`);
    const srcText = { title: `${cur.t} ${p.queries.map(q => q.query).join(' ')}`, description: '', h1: [cur.h] };
    if (!valid(res, srcText)) continue;
    state.experiments[path] = { status: 'running', start: today(), previous: overrides[path] || null, new: res,
      baseline: { ctr: p.ctr, position: p.position, impressions: p.impressions, clicks: p.clicks } };
    overrides[path] = { title: res.title, description: res.description, source: 'ctr-test', date: today() };
    out.push(`Nieuwe title-test: ${path} — "${res.title}" (CTR nu ${(p.ctr * 100).toFixed(1)}% op positie ${p.position.toFixed(1)})`);
  }

  // 3. Striking distance → interne links
  // Alleen tussen pagina's die nu live in de sitemap staan (audit-crawl): Search Console kent nog weken lang
  // verwijderde URL's (bijv. de golfbanen, 410 sinds 17-12-2026). Oude links naar zulke pagina's ruimen we op.
  const liveSet = new Set(Object.keys(titles));
  const isLive = p => !liveSet.size || liveSet.has(p);
  let pruned = 0;
  for (const [sPath, arr] of Object.entries(links)) {
    if (!isLive(sPath)) { delete links[sPath]; pruned++; continue; }
    const keep = arr.filter(l => isLive(l.href)); pruned += arr.length - keep.length;
    if (keep.length) links[sPath] = keep; else delete links[sPath];
  }
  if (pruned) out.push(`${pruned} interne link(s) naar of vanaf verwijderde pagina's opgeruimd`);
  let linkCount = 0;
  const strong = Object.entries(pagesAgg).filter(([p, v]) => isLive(p) && (v.clicks > 0 || v.impressions > 100)).sort((a, b) => b[1].impressions - a[1].impressions);
  const targets = Object.entries(pagesAgg).filter(([path, p]) => isLive(path) && p.position >= 5 && p.position <= 20 && p.impressions >= 30)
    .sort((a, b) => b[1].impressions - a[1].impressions).slice(0, 15);
  for (const [tPath, t] of targets) {
    if (linkCount >= L.linksPerDay) break;
    const section = tPath.split('/').slice(0, 2).join('/') + '/';
    const words = new Set(t.queries.slice(0, 5).flatMap(q => q.query.toLowerCase().split(/\s+/)).filter(w => w.length > 3));
    const sources = strong.filter(([sPath]) => sPath !== tPath && (sPath.startsWith(section) || [...words].some(w => sPath.includes(w))))
      .filter(([sPath]) => !(links[sPath] || []).some(l => l.href === tPath) && (links[sPath] || []).length < L.linksPerSource).slice(0, 2);
    const text = titles[tPath]?.h || t.queries[0]?.query;
    if (!text) continue;
    for (const [sPath] of sources) { (links[sPath] ||= []).push({ href: tPath, text, source: 'striking-distance', date: today() }); linkCount++; }
    if (sources.length) out.push(`Interne links naar ${tPath} (positie ${t.position.toFixed(1)}) vanaf ${sources.map(s => s[0]).join(', ')}`);
  }

  // 4. Nieuwe pagina's (alle typen) op basis van Search Console, Autocomplete en concurrenten
  if (hasLLM() && hasRepo()) {
    try { await contentGaps({ site, state, rows, titles, links, files, out }); }
    catch (e) { out.push(`Contentonderzoek mislukt: ${e.message.slice(0, 160)}`); }
  }

  // 5. Indexering: pagina's uit de laatste audit zonder vertoningen (max. 60 inspecties per dag)
  const seen = new Set(Object.keys(pagesAgg));
  const unseen = Object.keys(titles).filter(p => !seen.has(p)).sort(() => Math.random() - 0.5).slice(0, 60);
  const notIndexed = [];
  await pool(unseen, 4, async p => {
    try {
      const r = await inspect(site.gscProperty, site.url + p);
      // Bewaren voor de job growth (indexatie-boost)
      (state.index ||= {})[p] = { date: today(), ok: r.verdict === 'PASS', coverage: r.coverage || r.verdict, ...(r.lastCrawl ? { crawl: r.lastCrawl.slice(0, 10) } : {}) };
      if (r.verdict !== 'PASS') notIndexed.push(`${p} (${r.coverage || r.verdict})`);
    }
    catch (e) { if (!notIndexed.error) notIndexed.error = e.message.slice(0, 120); }
  });

  files[site.files.overrides] = JSON.stringify(overrides, null, 1) + '\n';
  files[site.files.links] = JSON.stringify(links, null, 1) + '\n';
  const tot = Object.values(pagesAgg).reduce((a, p) => ({ c: a.c + p.clicks, i: a.i + p.impressions }), { c: 0, i: 0 });
  state.history = [...(state.history || []), { date: today(), job: 'opportunities', clicks28: tot.c, impressions28: tot.i, actions: out.length }].slice(-120);
  const running = Object.entries(state.experiments).filter(([, e]) => e.status === 'running');
  const top = Object.entries(pagesAgg).sort((a, b) => b[1].clicks - a[1].clicks || b[1].impressions - a[1].impressions).slice(0, 10);
  const md = [
    `Laatste 28 dagen (Search Console): **${tot.c}** klikken, **${tot.i}** vertoningen, ${Object.keys(pagesAgg).length} pagina's met vertoningen.`,
    out.length ? `**Acties vandaag:**\n${out.map(o => `- ${o}`).join('\n')}` : '**Acties vandaag:** geen (geen kandidaten boven de drempels).',
    `**Lopende title-tests:** ${running.length}${running.length ? '\n' + running.slice(0, 15).map(([p, e]) => `- ${p} sinds ${e.start}: "${e.new.title}"`).join('\n') : ''}`,
    `**Niet geïndexeerd (steekproef van ${unseen.length} pagina's zonder vertoningen):** ${notIndexed.length}${notIndexed.error ? ` — inspectiefout: ${notIndexed.error}` : ''}${notIndexed.length ? '\n' + notIndexed.slice(0, 15).map(n => `- ${n}`).join('\n') : ''}`,
    `**Top-pagina's:**\n| Pagina | Klikken | Vertoningen | Positie |\n|---|---|---|---|\n${top.map(([p, v]) => `| ${p} | ${v.clicks} | ${v.impressions} | ${v.position.toFixed(1)} |`).join('\n')}`,
  ].join('\n\n');
  return { reportTitle: 'Kansen uit Search Console (dagelijks)', report: md, files, forceCommit: true, summary: `${out.length} acties` };
}

// Klikken tegenover wat bij de positie hoort, voor en na. 'better' of 'worse' alleen bij 95% zekerheid (Poisson, eenzijdig).
export function proof(before, now) {
  if (!now || !before) return 'unknown';
  const e0 = before.impressions * expected(before.position), e1 = now.impressions * expected(now.position);
  if (now.clicks + before.clicks < 20 || !e0 || !e1) return 'unknown';
  const z = Math.log(((now.clicks + .5) / e1) / ((before.clicks + .5) / e0)) / Math.sqrt(1 / (now.clicks + .5) + 1 / (before.clicks + .5));
  return z > 1.645 ? 'better' : z < -1.645 ? 'worse' : 'unknown';
}

const pct = x => `${x >= 0 ? '+' : ''}${Math.round(x * 100)}%`;
