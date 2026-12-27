// Dagelijks, zonder tokens:
// 1. Nieuwe pagina's volgen (sitemap) → src/data/seo/fresh.json; de site toont ze 14 dagen in "New on World Golf News"
//    op de homepage, zodat Google ze snel via een sterke pagina vindt. (IndexNow regelt de site zelf, bij elke deploy.)
// 2. Indexatie-boost: pagina's die bij de URL-inspectie (opportunities) na 21 dagen nog niet in Google staan, krijgen
//    links vanaf de sterkste verwante pagina's. Elke pagina hooguit eens per 30 dagen.
// 3. Kannibalisatie: zoekopdrachten waarop meerdere eigen pagina's vertoningen krijgen → de zwakkere pagina linkt met
//    die zoekopdracht als ankertekst naar de sterkere, zodat Google weet welke pagina de hoofdpagina is.
import { gsc, hasGoogle } from '../lib/google.mjs';
import { loadJsonFile } from '../lib/state.mjs';
import { get } from '../lib/http.mjs';
import { sitemapLocs } from '../lib/html.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const daysSince = d => (Date.now() - new Date(d).getTime()) / 864e5;
const section = p => p.split('/').slice(0, 2).join('/') + '/';

export default async function growth({ site, state }) {
  const title = 'Groei: nieuwe pagina\'s, indexatie en kannibalisatie (dagelijks)';
  const G = { freshDays: 14, freshMax: 24, boostAfterDays: 21, boostPerDay: 10, boostEveryDays: 30, cannibPerDay: 10, minQueryImpr: 20, ...(site.growth || {}) };
  const out = []; const files = {};
  const titles = state.audit?.pages || {};
  const pathOf = u => new URL(u).pathname;
  const links = await loadJsonFile(site, 'links', {});

  // 1. Sitemap uitlezen en nieuwe URL's registreren
  const idx = await get(site.sitemap);
  const parts = idx.ok ? sitemapLocs(idx.body) : [];
  const live = new Set();
  for (const u of parts) { const r = await get(u); if (r.ok) for (const l of sitemapLocs(r.body)) live.add(pathOf(l)); }
  const firstRun = !state.seen;
  state.seen ||= {};
  let added = 0;
  for (const p of live) if (!state.seen[p]) { state.seen[p] = firstRun ? '2026-12-16' : today(); added++; }
  for (const p of Object.keys(state.seen)) if (!live.has(p)) delete state.seen[p];
  const fresh = Object.entries(state.seen)
    .filter(([p, d]) => daysSince(d) <= G.freshDays && !/^\/(news|about)\//.test(p) && p.split('/').filter(Boolean).length >= 2 && titles[p]?.h)
    .sort((a, b) => b[1].localeCompare(a[1]) || a[0].localeCompare(b[0]))
    .slice(0, G.freshMax).map(([p, d]) => ({ path: p, title: titles[p].h, date: d }));
  files[site.files.fresh] = JSON.stringify(fresh, null, 1) + '\n';
  if (added && !firstRun) out.push(`${added} nieuwe URL('s) in de sitemap`);
  const isLive = p => live.has(p);

  if (!hasGoogle()) return { reportTitle: title, report: `Sitemap: ${live.size} URL's. Search Console ontbreekt; alleen fresh.json bijgewerkt.`, files, summary: 'fresh' };
  const rows = await gsc(site.gscProperty, { dimensions: ['page', 'query'], days: 28, rowLimit: 50000 });
  const pages = {};
  for (const r of rows) {
    if (!r.page.startsWith(site.url)) continue;
    const p = pathOf(r.page); if (!isLive(p)) continue;
    const a = (pages[p] ||= { clicks: 0, impressions: 0 }); a.clicks += r.clicks; a.impressions += r.impressions;
  }
  // Pagina's met vertoningen staan per definitie in de index
  for (const p of Object.keys(pages)) if (state.index?.[p] && !state.index[p].ok) state.index[p] = { date: today(), ok: true, coverage: 'impressions' };
  const strong = Object.entries(pages).sort((a, b) => b[1].clicks - a[1].clicks || b[1].impressions - a[1].impressions).map(([p]) => p);
  const addLink = (from, to, text, source) => {
    if (from === to || !isLive(from) || !isLive(to) || !text) return false;
    const arr = (links[from] ||= []);
    if (arr.some(l => l.href === to) || arr.length >= (site.limits?.linksPerSource || 6) + 2) return false;
    arr.push({ href: to, text, source, date: today() }); return true;
  };

  // 2. Indexatie-boost
  state.boost ||= {};
  const stuck = Object.entries(state.index || {})
    .filter(([p, r]) => !r.ok && isLive(p) && daysSince(state.seen[p] || today()) >= G.boostAfterDays && !(state.boost[p] && daysSince(state.boost[p]) < G.boostEveryDays))
    .map(([p]) => p).slice(0, G.boostPerDay);
  for (const p of stuck) {
    const sec = section(p);
    const from = [...strong.filter(s => section(s) === sec), sec, '/', ...strong].filter((s, i, a) => a.indexOf(s) === i && s !== p).filter(isLive).slice(0, 3);
    const n = from.filter(f => addLink(f, p, titles[p]?.h, 'index-boost')).length;
    state.boost[p] = today();
    if (n) out.push(`Indexatie-boost ${p}: ${n} link(s) vanaf ${from.slice(0, n).join(', ')}`);
  }

  // 3. Kannibalisatie
  const byQuery = {};
  for (const r of rows) {
    if (!r.page.startsWith(site.url)) continue;
    const p = pathOf(r.page); if (!isLive(p)) continue;
    (byQuery[r.query] ||= []).push({ p, ...r });
  }
  // Eenmalig (v2): links van de eerste versie opruimen, die koos de hoofdpagina alleen op klikken/positie
  if (!state.cannibV2) {
    for (const [k, arr] of Object.entries(links)) { links[k] = arr.filter(l => l.source !== 'cannibalisation'); if (!links[k].length) delete links[k]; }
    state.cannib = {}; state.cannibV2 = true; out.push('Kannibalisatie-links van versie 1 opgeruimd');
  }
  state.cannib ||= {};
  // Relevantie: hoeveel woorden van de zoekopdracht in pad + H1 staan; bij gelijkspel wint de bovenliggende pagina
  // (de hub boven het schema), daarna klikken en positie.
  const words = q => q.toLowerCase().split(/\s+/).filter(w => w.length > 1);
  const rel = (q, p) => { const hay = `${p} ${(titles[p]?.h || '')}`.toLowerCase().replace(/[-/]/g, ' '); return words(q).filter(w => hay.includes(w)).length; };
  const depth = p => p.split('/').filter(Boolean).length;
  const conflicts = Object.entries(byQuery)
    .map(([q, arr]) => [q, arr.filter(x => x.impressions >= 5)])
    .filter(([q, arr]) => arr.length >= 2 && arr.reduce((a, x) => a + x.impressions, 0) >= G.minQueryImpr)
    .sort((a, b) => b[1].reduce((s, x) => s + x.impressions, 0) - a[1].reduce((s, x) => s + x.impressions, 0));
  let fixed = 0; const listed = [];
  for (const [q, arr] of conflicts) {
    arr.sort((a, b) => rel(q, b.p) - rel(q, a.p) || depth(a.p) - depth(b.p) || b.clicks - a.clicks || a.position - b.position);
    const [main, ...rest] = arr;
    // Geen duidelijke winnaar op inhoud (beide even relevant en even diep): niets doen, alleen melden
    if (rest.length && rel(q, main.p) === rel(q, rest[0].p) && depth(main.p) === depth(rest[0].p) && main.clicks === rest[0].clicks) { listed.push(`"${q}": geen duidelijke hoofdpagina, overgeslagen`); continue; }
    listed.push(`"${q}": ${arr.map(x => `${x.p} (pos ${x.position.toFixed(1)}, ${x.impressions} vert.)`).join(' vs ')}`);
    if (fixed >= G.cannibPerDay) continue;
    for (const w of rest) {
      const key = `${q}|${w.p}`;
      if (state.cannib[key]) continue;
      if ((links[main.p] || []).some(l => l.href === w.p && l.source === 'cannibalisation')) continue; // nooit over en weer
      if (addLink(w.p, main.p, q.replace(/\b\w/g, c => c.toUpperCase()), 'cannibalisation')) {
        state.cannib[key] = today(); fixed++;
        out.push(`Kannibalisatie "${q}": ${w.p} linkt nu naar ${main.p}`);
      }
    }
  }
  files[site.files.links] = JSON.stringify(links, null, 1) + '\n';

  // 4. Indexatie-diagnose per paginatype, met Googlebot-bezoeken uit de Worker (/_seo/crawl.json, 35 dagen)
  const crawl = {};
  try {
    const r = await get(site.url + '/_seo/crawl.json?days=35');
    if (r.ok) for (const day of Object.values(JSON.parse(r.body).data || {})) for (const [p, n] of Object.entries(day)) crawl[p] = (crawl[p] || 0) + n;
  } catch {}
  const typeOf = p => { const s = p.split('/').filter(Boolean); return s.length === 0 ? 'home' : s.length === 1 ? 'hubs' : `/${s[0]}/`; };
  const T = {};
  for (const p of live) {
    const t = typeOf(p); const x = (T[t] ||= { pages: 0, impr: 0, notIdx: 0, inspected: 0, crawled: 0 });
    x.pages++; if (pages[p]) x.impr++; if (crawl[p]) x.crawled++;
    const ins = state.index?.[p]; if (ins) { x.inspected++; if (!ins.ok) x.notIdx++; }
  }
  const crawlTotal = Object.values(crawl).reduce((a, b) => a + b, 0);
  // Automatische noindex: gecrawld (≥2x) maar na 60 dagen niet geïndexeerd en nooit vertoningen → Google vindt de pagina
  // te dun; noindex voorkomt dat zulke pagina's de kwaliteitsindruk van de hele site drukken. Max. 25 per dag.
  const noindex = await loadJsonFile(site, 'noindex', {});
  let ni = 0;
  for (const [p, ins] of Object.entries(state.index || {})) {
    if (ni >= 25 || noindex[p] || ins.ok || !isLive(p) || pages[p]) continue;
    if (!G.noindexTypes.some(t => p.startsWith(t))) continue;
    if (daysSince(state.seen[p] || today()) < 60 || (crawl[p] || 0) < 2) continue;
    noindex[p] = { date: today(), reason: `gecrawld ${crawl[p]}x, niet geïndexeerd (${ins.coverage}), geen vertoningen` }; ni++;
  }
  if (ni) { files[site.files.noindex] = JSON.stringify(noindex, null, 1) + '\n'; out.push(`${ni} dunne pagina('s) op noindex gezet (gecrawld maar na 60 dagen niet geïndexeerd)`); }
  state.indexDiag = { date: today(), crawlTotal, types: T };
  // Verouderde noindex: Google zag ooit noindex (bv. previewperiode), maar de pagina staat nu indexeerbaar in de sitemap.
  // Verse lastmod in de sitemap (recrawl.json) + de indexatie-boost hierboven laten Google terugkomen. Na 30 dagen opnieuw.
  const recrawl = await loadJsonFile(site, 'recrawl', {});
  let rc = 0;
  for (const [p, ins] of Object.entries(state.index || {})) {
    if (!/noindex/i.test(ins.coverage || '') || !isLive(p) || noindex[p]) continue;
    if (recrawl[p] && daysSince(recrawl[p]) < 30) continue;
    recrawl[p] = new Date().toISOString(); rc++;
  }
  for (const p of Object.keys(recrawl)) if (state.index?.[p]?.ok) delete recrawl[p];
  if (rc) { files[site.files.recrawl] = JSON.stringify(recrawl, null, 1) + '\n'; out.push(`${rc} pagina('s) met verouderde noindex bij Google: verse lastmod in de sitemap`); }

  const notIdx = Object.entries(state.index || {}).filter(([p, r]) => !r.ok && isLive(p)).length;
  const md = [
    `Sitemap: **${live.size}** URL's · nieuw in de laatste ${G.freshDays} dagen (zonder nieuws): **${fresh.length}** op de homepage · bekend als niet geïndexeerd: **${notIdx}**.`,
    out.length ? `**Acties vandaag:**\n${out.map(o => `- ${o}`).join('\n')}` : '**Acties vandaag:** geen.',
    `**Indexatie per paginatype** (Googlebot-bezoeken laatste 35 dagen: ${crawlTotal}${crawlTotal ? '' : ', meting loopt sinds 26 dec'}):\n\n| Type | Pagina's | Met vertoningen | Gecrawld | Geïnspecteerd, niet geïndexeerd |\n|---|---|---|---|---|\n${Object.entries(T).sort((a, b) => b[1].pages - a[1].pages).map(([t, x]) => `| ${t} | ${x.pages} | ${x.impr} (${Math.round(100 * x.impr / x.pages)}%) | ${x.crawled} | ${x.notIdx}/${x.inspected} |`).join('\n')}`,
    `**Zoekopdrachten met meerdere eigen pagina's:** ${conflicts.length}${listed.length ? '\n' + listed.slice(0, 10).map(l => `- ${l}`).join('\n') : ''}`,
  ].join('\n\n');
  return { reportTitle: title, report: md, files, forceCommit: true, summary: `${out.length} acties` };
}
