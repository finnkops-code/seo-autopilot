// Dagelijks: kansen uit Search Console omzetten in wijzigingen.
// 1. Lopende title-tests evalueren (na 28 dagen): houden of terugdraaien.
// 2. Pagina's met te lage CTR voor hun positie: nieuwe title/description als test.
// 3. "Striking distance" (positie 5-20): extra interne links vanaf sterke pagina's in dezelfde sectie.
// 4. Contentgaten binnen het veilige sjabloon (golfregels): nieuwe pagina, alleen live na een tweede controle.
// 5. Indexering: sitemap-pagina's zonder vertoningen laten inspecteren.
import { gsc, inspect, hasGoogle } from '../lib/google.mjs';
import { json, hasLLM } from '../lib/llm.mjs';
import { loadJsonFile } from '../lib/state.mjs';
import { listDir, hasRepo } from '../lib/repo.mjs';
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
  let linkCount = 0;
  const strong = Object.entries(pagesAgg).filter(([, p]) => p.clicks > 0 || p.impressions > 100).sort((a, b) => b[1].impressions - a[1].impressions);
  const targets = Object.entries(pagesAgg).filter(([, p]) => p.position >= 5 && p.position <= 20 && p.impressions >= 30)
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

  // 4. Contentgaten binnen het veilige sjabloon
  const ac = site.autoContent;
  state.autoPages ||= {};
  const madeToday = Object.values(state.autoPages).filter(a => a.date === today());
  if (ac?.enabled && hasLLM() && hasRepo() && madeToday.length < ac.maxDraftsPerDay) {
    const existing = await listDir(site.repo, site.files.autoDir, site.branch);
    const hubPaths = Object.keys(titles).filter(p => p.startsWith(ac.hub) || p.includes('handicap'));
    const known = hubPaths.map(p => `${p} — ${titles[p].t}`).join('\n');
    const gapQueries = rows.filter(r => r.impressions >= 3 && r.position > 12).map(r => r.query)
      .filter((q, i, a) => a.indexOf(q) === i).slice(0, 150);
    if (gapQueries.length) {
      const plan = await json(`You plan new pages for the "${ac.hub}" section of ${site.name}. Allowed topics: ${ac.intent}.
Below are Google search queries the site already appears for, but too low (position > 12), and the existing pages.
Propose at most 2 NEW pages that would clearly answer a group of these queries and that do NOT overlap with an existing page.
Only propose topics that are about the official Rules of Golf, golf formats, handicaps, terminology or etiquette, with stable, verifiable facts.
Never propose news, people, prices, products or anything time-sensitive. If nothing fits, return an empty list.
Existing pages:\n${known}
Queries:\n${gapQueries.join('\n')}
Return JSON: {"pages": [{"slug": "kebab-case", "h1": "...", "queries": ["..."], "why": "..."}]}`, { temperature: 0.2 });
      for (const pg of (plan?.pages || []).slice(0, ac.maxDraftsPerDay - madeToday.length)) {
        if (!/^[a-z0-9-]{3,60}$/.test(pg.slug || '') || existing.includes(`${pg.slug}.json`) || titles[`${ac.hub}${pg.slug}/`] || state.autoPages[pg.slug]) continue;
        const page = await writePage(site, pg);
        if (!page) { out.push(`Contentvoorstel "${pg.h1}" mislukt (geen geldige tekst)`); continue; }
        const check = await json(`You are a strict Rules of Golf fact-checker (R&A/USGA Rules of Golf 2023 edition, Model Local Rules as of 2026, World Handicap System).
Check every factual claim in this page. Return JSON: {"accurate": true|false, "confidence": 0-1, "problems": ["..."]}
Mark accurate=false if ANY rule, penalty, number or procedure is wrong, outdated or uncertain.
Page JSON:\n${JSON.stringify(page)}`, { temperature: 0 });
        const publishedToday = Object.values(state.autoPages).filter(a => a.date === today() && !a.draft).length;
        const live = check?.accurate === true && (check.confidence || 0) >= 0.85 && !(check.problems || []).length && publishedToday < ac.maxPublishedPerDay;
        page.draft = !live; page.auto = { created: today(), queries: pg.queries, check };
        files[`${site.files.autoDir}${pg.slug}.json`] = JSON.stringify(page, null, 1) + '\n';
        state.autoPages[pg.slug] = { date: today(), draft: !live, h1: page.h1, problems: check?.problems || ['geen controle-antwoord'] };
        madeToday.push(state.autoPages[pg.slug]);
        out.push(live ? `Nieuwe pagina live: ${ac.hub}${pg.slug}/ — ${page.h1}` : `Nieuwe pagina als concept (niet live): ${pg.slug} — ${page.h1}. Reden: ${(check?.problems || ['controle onzeker']).join('; ').slice(0, 200)}`);
      }
    }
  }

  // 5. Indexering: pagina's uit de laatste audit zonder vertoningen (max. 60 inspecties per dag)
  const seen = new Set(Object.keys(pagesAgg));
  const unseen = Object.keys(titles).filter(p => !seen.has(p)).sort(() => Math.random() - 0.5).slice(0, 60);
  const notIndexed = [];
  await pool(unseen, 4, async p => {
    try { const r = await inspect(site.gscProperty, site.url + p); if (r.verdict !== 'PASS') notIndexed.push(`${p} (${r.coverage || r.verdict})`); }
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

async function writePage(site, pg) {
  const p = await json(`Write a new page for the "${site.autoContent.hub}" section of ${site.name}, in English, for golfers searching: ${pg.queries.join('; ')}.
Topic: ${pg.h1}. Explain it in your own words based on the official Rules of Golf (2023 edition) and current Model Local Rules; never quote the rule book.
Be accurate and conservative: if a detail varies by committee or local rule, say so. No news, no people, no products, no prices.
Return ONLY JSON in exactly this shape:
{"slug":"${pg.slug}","level":"Basics|Intermediate|Advanced","rule":"e.g. Rule 14.3 or Definitions","title":"SEO title max 60 chars",
"description":"meta description 120-155 chars","h1":"...","quick":"direct 40-60 word answer to the main query",
"pen":null or {"stroke":"...","match":"..."},
"sections":[{"h":"heading","p":["paragraph"]} or {"h":"...","ul":["..."]} or {"h":"...","steps":[["step title","explanation"]]} or {"h":"...","table":{"head":["..."],"rows":[["..."]]}}],
"faq":[["question","answer"]],"related":["slugs of existing related rule pages, e.g. how-to-drop, penalty-strokes, beginners"]}
Use 3 to 5 sections and 3 to 5 FAQs.`, { temperature: 0.3 });
  if (!p || p.slug !== pg.slug || !p.h1 || !p.quick || !Array.isArray(p.sections) || p.sections.length < 2 || !Array.isArray(p.faq)) return null;
  if (!['Basics', 'Intermediate', 'Advanced'].includes(p.level)) p.level = 'Intermediate';
  if (p.title?.length > 65) p.title = p.title.slice(0, 62).replace(/\s+\S*$/, '');
  p.related = (p.related || []).filter(s => /^[a-z0-9-]+$/.test(s)).slice(0, 5);
  return p;
}
const pct = x => `${x >= 0 ? '+' : ''}${Math.round(x * 100)}%`;
