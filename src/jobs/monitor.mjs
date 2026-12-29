// Dagelijks 03:53 UTC: wachter op wat stil kan breken, zonder tokens.
// 1. Gestructureerde data: per paginatype één voorbeeld-URL, alle JSON-LD uitlezen en verplichte velden per type controleren.
// 2. Core Web Vitals: PageSpeed Insights (gratis, mobiel) per paginatype; veldwaarden van echte bezoekers (CrUX) als die er zijn.
// 3. Rankings: zoekopdrachten die >5 posities zakken (7 dagen vs. de 7 dagen ervoor, min. 20 vertoningen).
// 4. Widget-adoptie: sites die de leaderboard-widget insluiten (uit de Worker, /_seo/embeds.json); een nieuwe site = melding.
import { get } from '../lib/http.mjs';
import { gsc, hasGoogle } from '../lib/google.mjs';
import { sitemapLocs } from '../lib/html.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { profileOf } from '../lib/profile.mjs';

// Reserve zonder sleutel of quotum: Lighthouse zelf draaien in de GitHub-runner (Chrome staat er standaard op)
function lighthouse(url) {
  try {
    execFileSync('npx', ['-y', 'lighthouse@12', url, '--output=json', '--output-path=/tmp/lh.json', '--only-categories=performance', '--form-factor=mobile', '--quiet', '--chrome-flags=--headless=new --no-sandbox'], { timeout: 180000, stdio: 'ignore' });
    return JSON.parse(readFileSync('/tmp/lh.json', 'utf8'));
  } catch { return null; }
}

const today = () => new Date().toISOString().slice(0, 10);
const REQUIRED = {
  NewsArticle: ['headline', 'datePublished', 'image', 'author'], Article: ['headline', 'datePublished', 'author'],
  Person: ['name'], ProfilePage: ['mainEntity'], FAQPage: ['mainEntity'], SportsEvent: ['name', 'startDate', 'location'],
  BreadcrumbList: ['itemListElement'], Organization: ['name', 'logo'], WebSite: ['name', 'url'], ItemList: ['itemListElement'],
};

function ldNodes(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let j; try { j = JSON.parse(m[1]); } catch { out.push({ '@type': '(ongeldige JSON)' }); continue; }
    const walk = n => { if (Array.isArray(n)) return n.forEach(walk); if (!n || typeof n !== 'object') return; if (n['@graph']) walk(n['@graph']); if (n['@type']) out.push(n); };
    walk(j);
  }
  return out;
}

export default async function monitor({ site, state }) {
  const M = (state.monitor ||= {});
  const alerts = []; const lines = [];

  // Voorbeeld-URL per paginatype uit de sitemaps (de nieuwste nieuws-URL komt uit de news-sitemap)
  const urls = new Set(['/']);
  for (const sm of ['/news-sitemap.xml', '/page-sitemap.xml', '/sitemap_index.xml']) {
    const r = await get(site.url + sm, { redirect: 'follow' }).catch(() => null);
    if (!r?.ok) continue;
    let locs = sitemapLocs(r.body);
    if (sm.endsWith('index.xml')) { for (const child of locs.slice(0, 8)) { const c = await get(child, { redirect: 'follow' }).catch(() => null); if (c?.ok) sitemapLocs(c.body).forEach(u => urls.add(new URL(u).pathname)); } }
    else locs.forEach(u => urls.add(new URL(u).pathname));
  }
  const sample = profileOf(site).templates.map(([name, re]) => [name, [...urls].find(p => re.test(p))]).filter(([, p]) => p);

  // 1. Schema
  const schemaErr = [];
  for (const [name, p] of sample) {
    const r = await get(site.url + p, { redirect: 'follow' }).catch(() => null);
    if (!r?.ok) { schemaErr.push(`${name} (${p}): pagina gaf ${r?.status || 'geen antwoord'}`); continue; }
    const nodes = ldNodes(r.body);
    if (!nodes.length && name !== 'home') schemaErr.push(`${name} (${p}): geen gestructureerde data`);
    for (const n of nodes) {
      const types = [].concat(n['@type']);
      for (const t of types) {
        if (t === '(ongeldige JSON)') { schemaErr.push(`${name} (${p}): JSON-LD is ongeldig`); continue; }
        const miss = (REQUIRED[t] || []).filter(f => n[f] == null || (Array.isArray(n[f]) && !n[f].length) || n[f] === '');
        if (miss.length) schemaErr.push(`${name} (${p}): ${t} mist ${miss.join(', ')}`);
      }
    }
  }
  lines.push(`**Gestructureerde data** (${sample.length} paginatypes): ${schemaErr.length ? `${schemaErr.length} probleem/problemen\n${schemaErr.map(e => `- ${e}`).join('\n')}` : 'alles in orde ✅'}`);
  const newSchema = schemaErr.filter(e => !(M.schemaErr || []).includes(e));
  if (newSchema.length) alerts.push({ title: `Schema-fout op ${today()}`, body: `Nieuwe fouten in gestructureerde data (kan rich results kosten):\n\n${newSchema.map(e => `- ${e}`).join('\n')}` });
  M.schemaErr = schemaErr;

  // 2. Core Web Vitals (PageSpeed Insights, mobiel). Zonder sleutel is het quotum klein: max. 4 types per dag, roterend.
  const psi = (M.psi ||= {});
  // Volgorde: eerst trage types zonder diagnose, dan nooit gemeten, dan het oudst gemeten
  const prio = n => { const x = psi[n]; return x?.lcp > 2500 && !x.lcpEl ? 0 : x?.score == null ? 1 : 2; };
  const order = sample.slice().sort((a, b) => prio(a[0]) - prio(b[0]) || (psi[a[0]]?.date || '').localeCompare(psi[b[0]]?.date || '')).slice(0, 4);
  for (const [name, p] of order) {
    const key = process.env.PSI_API_KEY ? `&key=${process.env.PSI_API_KEY}` : '';
    const r = await get(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(site.url + p)}&strategy=mobile&category=performance${key}`, { timeout: 90000 }).catch(() => null);
    let j = r?.ok ? JSON.parse(r.body) : null;
    if (!j) { const lh = lighthouse(site.url + p); if (lh) j = { lighthouseResult: lh, source: 'lighthouse' }; }
    if (!j) { psi[name] = { ...(psi[name] || {}), error: r?.status || 'timeout', date: today() }; continue; }
    const a = j.lighthouseResult?.audits || {}; const f = j.loadingExperience?.metrics || {};
    psi[name] = { date: today(), path: p, src: j.source || 'psi', score: Math.round((j.lighthouseResult?.categories?.performance?.score || 0) * 100),
      lcp: Math.round(a['largest-contentful-paint']?.numericValue || 0), cls: +(a['cumulative-layout-shift']?.numericValue || 0).toFixed(3),
      tbt: Math.round(a['total-blocking-time']?.numericValue || 0),
      lcpEl: (a['largest-contentful-paint-element']?.details?.items?.[0]?.items?.[0]?.node?.snippet || '').slice(0, 140),
      fixes: Object.values(a).filter(x => x.details?.type === 'opportunity' && (x.details.overallSavingsMs || 0) >= 300).sort((x, y) => y.details.overallSavingsMs - x.details.overallSavingsMs).slice(0, 3).map(x => `${x.title} (−${Math.round(x.details.overallSavingsMs)} ms)`),
      field: f.LARGEST_CONTENTFUL_PAINT_MS ? { lcp: f.LARGEST_CONTENTFUL_PAINT_MS.percentile, inp: f.INTERACTION_TO_NEXT_PAINT?.percentile, cls: (f.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile || 0) / 100 } : null };
    const x = psi[name];
    const poor = x.lcp > 4000 || x.cls > 0.25 || (x.field && (x.field.lcp > 4000 || x.field.inp > 500 || x.field.cls > 0.25));
    if (poor && !(M.cwvPoor || []).includes(name)) alerts.push({ title: `Core Web Vitals slecht: ${name}`, body: `${site.url}${p} (mobiel): score ${x.score}, LCP ${x.lcp} ms, CLS ${x.cls}, TBT ${x.tbt} ms${x.field ? `; echte bezoekers: LCP ${x.field.lcp} ms, INP ${x.field.inp} ms, CLS ${x.field.cls}` : ''}.` });
    M.cwvPoor = [...new Set([...(M.cwvPoor || []).filter(n => n !== name), ...(poor ? [name] : [])])];
  }
  const diag = Object.entries(psi).filter(([, x]) => x.lcp > 2500 && (x.lcpEl || x.fixes?.length)).map(([n, x]) => `- ${n}: LCP-element \`${x.lcpEl || '?'}\`${x.fixes?.length ? `; winst: ${x.fixes.join(', ')}` : ''}`);
  lines.push(`**Core Web Vitals** (mobiel, lab${Object.values(psi).some(x => x.field) ? ' + echte bezoekers' : ''}):\n\n| Type | Score | LCP | CLS | TBT | Gemeten |\n|---|---|---|---|---|---|\n${Object.entries(psi).map(([n, x]) => x.error && !x.score ? `| ${n} | fout ${x.error} | | | | ${x.date} |` : `| ${n} | ${x.score} | ${x.lcp} ms | ${x.cls} | ${x.tbt} ms | ${x.date} |`).join('\n')}${diag.length ? `\n\nWaar de tijd zit:\n${diag.join('\n')}` : ''}`);

  // 3. Rankings
  if (hasGoogle()) {
    const [cur, prev] = await Promise.all([gsc(site.gscProperty, { dimensions: ['query'], days: 7 }), gsc(site.gscProperty, { dimensions: ['query'], days: 7, endOffset: 9 })]);
    const P = Object.fromEntries(prev.map(r => [r.query, r]));
    const drops = cur.filter(r => P[r.query] && r.impressions + P[r.query].impressions >= 20 && r.position - P[r.query].position > 5 && P[r.query].position <= 30)
      .map(r => ({ q: r.query, from: P[r.query].position, to: r.position, impr: r.impressions })).sort((a, b) => (b.to - b.from) * b.impr - (a.to - a.from) * a.impr).slice(0, 10);
    const gains = cur.filter(r => P[r.query] && r.impressions >= 10 && P[r.query].position - r.position > 5).length;
    lines.push(`**Rankings** (7 dagen vs. week ervoor): ${drops.length} daler(s) >5 posities, ${gains} stijger(s).${drops.length ? '\n' + drops.map(d => `- "${d.q}": ${d.from.toFixed(1)} → ${d.to.toFixed(1)} (${d.impr} vertoningen)`).join('\n') : ''}`);
    const fresh = drops.filter(d => !(M.drops || []).includes(d.q));
    if (fresh.length >= 3) alerts.push({ title: `Ranking-daling ${today()}: ${fresh.length} zoekopdrachten`, body: fresh.map(d => `- "${d.q}": positie ${d.from.toFixed(1)} → ${d.to.toFixed(1)}`).join('\n') + '\n\nDe refresh-job pakt dalende pagina\'s automatisch op; dit is ter info.' });
    M.drops = drops.map(d => d.q);
  }

  // 3b. Instorting: laatste 2 volledige dagen tegenover de mediaan van de 7 dagen ervoor (één melding per instorting)
  if (hasGoogle()) {
    const d = (await gsc(site.gscProperty, { dimensions: ['date'], days: 10 })).sort((a, b) => a.date.localeCompare(b.date));
    const last = d.slice(-2), base = d.slice(-9, -2).map(r => r.impressions).sort((a, b) => a - b), med = base[Math.floor(base.length / 2)] || 0;
    const down = last.length === 2 && med >= 200 && last.every(r => r.impressions < med * 0.4);
    if (down && !M.crash) alerts.push({ title: `Vertoningen ingestort (${last[0].date})`, body: `Mediaan week ervoor: ${med} per dag. Nu: ${last.map(r => `${r.date}: ${r.impressions}`).join(', ')}.\n\nControleer Search Console → Handmatige acties en de Google Search Status Dashboard. Job \`diag\` zet alle dagcijfers in seo/diag.json.` });
    // Pas weer 'hersteld' als de laatste twee dagen boven 60% van het niveau van vóór de instorting liggen
    if (down && !M.crash) M.crash = { date: last[0].date, base: med };
    else if (M.crash && last.every(r => r.impressions > M.crash.base * 0.6)) { alerts.push({ title: `Vertoningen hersteld (${last[1].date})`, body: `Weer ${last[1].impressions} per dag; vóór de instorting van ${M.crash.date} was dat ${M.crash.base}.` }); M.crash = null; }
    if (M.crash) lines.push(`**Zichtbaarheid**: ingestort sinds ${M.crash.date} (was ${M.crash.base} vertoningen per dag, nu ${last.at(-1)?.impressions}).`);
  }

  // 4. Widget-adoptie
  const r = await get(site.url + '/_seo/embeds.json?days=35').catch(() => null);
  const hosts = {};
  if (r?.ok) for (const day of Object.values(JSON.parse(r.body).data || {})) for (const [k, n] of Object.entries(day)) { const [h, tour] = k.split('|'); (hosts[h] ||= { views: 0, tours: new Set() }).views += n; hosts[h].tours.add(tour); }
  const known = (M.embedHosts ||= {});
  const newHosts = Object.keys(hosts).filter(h => !known[h]);
  for (const h of newHosts) known[h] = today();
  lines.push(`**Widget-adoptie** (35 dagen): ${Object.keys(hosts).length ? Object.entries(hosts).sort((a, b) => b[1].views - a[1].views).map(([h, x]) => `${h} (${x.views} weergaven, ${[...x.tours].join('/')})`).join(', ') : 'nog geen externe sites'}.`);
  if (newHosts.length) alerts.push({ title: `Widget ingesloten door ${newHosts.join(', ')}`, body: `De widget draait nu op: ${newHosts.map(h => `https://${h}`).join(', ')}. Controleer of de bronvermelding (link naar ${new URL(site.url).hostname}) er nog staat; een korte bedankmail is een goede linkbuilding-kans.` });

  return { reportTitle: 'Monitor: schema, Core Web Vitals, rankings, widget', report: lines.join('\n\n'), alerts, forceCommit: true, summary: `${schemaErr.length} schemafouten, ${newHosts.length} nieuwe widget-sites` };
}
