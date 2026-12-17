// Dagelijks: bestaande pagina's laten groeien.
// 1. Content gap: zoekopdrachten waarop een pagina al verschijnt (positie 4-40) maar die de pagina niet echt beantwoordt
//    (kernwoorden ontbreken in de tekst) → extra secties + FAQ, gericht op precies die zoekopdrachten.
// 2. Refresh: pagina's waarvan klikken of vertoningen >= 30% dalen t.o.v. de 28 dagen ervoor → dezelfde behandeling.
// 3. Na 28 dagen meten we de doel-queries: beter of gelijk = houden, duidelijk slechter = uitbreiding weer weghalen.
// Uitbreidingen staan in src/data/seo/extras.json (Base.astro toont ze onder de pagina, met FAQ-schema).
import { gsc, hasGoogle } from '../lib/google.mjs';
import { json, hasLLM } from '../lib/llm.mjs';
import { loadJsonFile } from '../lib/state.mjs';
import { get, pool } from '../lib/http.mjs';
import { decode } from '../lib/html.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const daysSince = d => (Date.now() - new Date(d).getTime()) / 864e5;
const STOP = new Set('the a an of in on at to for and or is are was were be by with vs versus how what why when where who which do does can you your my i me best golf'.split(' '));
const words = q => q.toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
const stem = w => w.replace(/(ies|es|s|ing|ed)$/, '');
// Pagina's waar uitbreiden niet past: nieuws (tijdgebonden) en live data-pagina's
const SKIP = [/^\/news\//, /^\/tours\/[^/]+\/(leaderboard|schedule|money-list|news)\//, /^\/(golf-news|golf-leaderboards|golf-schedule|search|account)\//, /^\/$/];

function pageText(html) {
  const body = html.slice(Math.max(0, html.search(/<main\b/i)));
  const main = body.slice(0, body.search(/<\/main>/i) > 0 ? body.search(/<\/main>/i) : body.length);
  return decode(main.replace(/<(script|style|noscript|nav)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export default async function refresh({ site, state }) {
  const title = 'Content gap & refresh (dagelijks)';
  if (!hasGoogle()) return { reportTitle: title, report: 'Overgeslagen: secret GOOGLE_SA_JSON ontbreekt.', state: false };
  const L = { perDay: 3, minQueryImpr: 5, cooldownDays: 45, evalDays: 28, ...(site.refresh || {}) };
  const out = []; const files = {};
  const extras = await loadJsonFile(site, 'extras', {});
  state.refresh ||= {};
  const pathOf = u => new URL(u).pathname;

  const cur = await gsc(site.gscProperty, { dimensions: ['page', 'query'], days: 28, rowLimit: 50000 });
  const prev = await gsc(site.gscProperty, { dimensions: ['page'], days: 28, endOffset: 30 });
  const pages = {};
  for (const r of cur) {
    if (!r.page.startsWith(site.url)) continue;
    const p = (pages[pathOf(r.page)] ||= { clicks: 0, impressions: 0, queries: [] });
    p.clicks += r.clicks; p.impressions += r.impressions; p.queries.push(r);
  }
  const prevPages = Object.fromEntries(prev.filter(r => r.page.startsWith(site.url)).map(r => [pathOf(r.page), r]));

  // 1. Lopende uitbreidingen evalueren
  for (const [path, ex] of Object.entries(state.refresh)) {
    if (ex.status !== 'running' || daysSince(ex.date) < L.evalDays) continue;
    const qs = new Set(ex.queries);
    const now = (pages[path]?.queries || []).filter(q => qs.has(q.query));
    const impr = now.reduce((a, q) => a + q.impressions, 0);
    const pos = impr ? now.reduce((a, q) => a + q.position * q.impressions, 0) / impr : null;
    const clicks = now.reduce((a, q) => a + q.clicks, 0);
    ex.result = { impressions: impr, position: pos, clicks };
    const b = ex.baseline;
    // Duidelijk slechter: posities gemiddeld >3 plekken gezakt én minder vertoningen → uitbreiding weghalen
    if (pos && b.position && pos > b.position + 3 && impr < b.impressions) {
      delete extras[path]; ex.status = 'reverted';
      out.push(`Uitbreiding ${path} teruggedraaid: doel-queries van positie ${b.position.toFixed(1)} naar ${pos.toFixed(1)}`);
    } else {
      ex.status = 'kept';
      out.push(`Uitbreiding ${path} blijft: doel-queries positie ${b.position?.toFixed(1) ?? '–'} → ${pos?.toFixed(1) ?? '–'}, vertoningen ${b.impressions} → ${impr}, klikken ${b.clicks} → ${clicks}`);
    }
  }

  // 2. Kandidaten zoeken
  const cands = [];
  for (const [path, p] of Object.entries(pages)) {
    if (SKIP.some(re => re.test(path))) continue;
    const last = state.refresh[path];
    if (last && daysSince(last.date) < L.cooldownDays) continue;
    const gapQs = p.queries.filter(q => q.impressions >= L.minQueryImpr && q.position >= 4 && q.position <= 40);
    const pv = prevPages[path];
    const decay = pv && pv.impressions >= 50 && (p.impressions < pv.impressions * 0.7 || (pv.clicks >= 5 && p.clicks < pv.clicks * 0.7));
    if (!gapQs.length && !decay) continue;
    cands.push({ path, p, gapQs, decay, pv, score: gapQs.reduce((a, q) => a + q.impressions, 0) + (decay ? pv.impressions * 0.5 : 0) });
  }
  cands.sort((a, b) => b.score - a.score);

  // 3. Per kandidaat: pagina ophalen, ontbrekende queries bepalen, uitbreiding laten schrijven en controleren
  let done = 0;
  for (const c of cands.slice(0, L.perDay * 4)) {
    if (done >= L.perDay || !hasLLM()) break;
    const r = await get(site.url + c.path, { redirect: 'follow' });
    if (!r.ok) continue;
    // Pagina's op noindex (bijv. onverrijkte golfbanen) overslaan: uitbreiden levert daar niets op
    if (/<meta[^>]+name=["']robots["'][^>]+content=["'][^"']*noindex/i.test(r.body)) continue;
    const text = pageText(r.body);
    const have = new Set(words(text).map(stem));
    const missing = c.gapQs.filter(q => { const w = words(q.query).map(stem); return w.length && w.some(x => !have.has(x)); })
      .sort((a, b) => b.impressions - a.impressions).slice(0, 12);
    if (!missing.length && !c.decay) continue;
    const targets = missing.length ? missing : (c.gapQs.length ? c.gapQs : c.p.queries).slice(0, 8);
    if (!targets.length) continue;
    const h1 = decode((r.body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1]?.replace(/<[^>]+>/g, '') || '');
    const ext = await json(`You are the senior SEO editor of ${site.name} (${site.topic}).
This existing page appears in Google for the searches below but does not answer them well${c.decay ? ', and its traffic is declining' : ''}.
Write an ADDITION to the page (it will be shown below the existing content) that directly answers these searches.
Rules:
- Only add what the page is missing; do not repeat what it already says.
- Evergreen, accurate and conservative. No news, no results, no prices, no invented statistics, numbers or years that are not in the page text.
- Do not claim specs of specific products. If something varies, say so.
- 1 to 3 sections (each: heading + 1-3 paragraphs of 50-120 words) and 2 to 4 FAQs with concise answers (40-80 words).
- Use the searchers' wording naturally in headings and questions.
Page: ${site.url}${c.path}
H1: ${h1}
Searches (impressions, position): ${targets.map(q => `${q.query} (${q.impressions}, ${q.position.toFixed(1)})`).join('; ')}
Current page text (excerpt):\n${text.slice(0, 7000)}
Return JSON: {"sections":[{"h":"...","p":["..."]}],"faq":[["question","answer"]],"factRisk":"low|medium|high"}`, { temperature: 0.4, fullTries: 3 });
    if (!ext || !Array.isArray(ext.sections) || !ext.sections.length || ext.factRisk === 'high') { out.push(`Uitbreiding ${c.path} overgeslagen (geen bruikbare tekst of hoog feitenrisico)`); continue; }
    const check = await json(`You are a strict golf fact-checker. Today is ${today()}.
Check every claim in this addition to the page "${h1}" (Rules of Golf 2023 edition, World Handicap System, technique, course and tour facts, history).
Also reject it if it is thin, promotional, repeats the page, or contains invented numbers.
Return JSON: {"accurate": true|false, "confidence": 0-1, "problems": ["..."]}
Addition:\n${JSON.stringify(ext)}`, { temperature: 0, fullTries: 3 });
    const ok = check?.accurate === true && (check.confidence || 0) >= 0.85 && !(check.problems || []).length && ext.factRisk === 'low';
    const qs = targets.map(q => q.query);
    const tImpr = targets.reduce((a, q) => a + q.impressions, 0);
    state.refresh[c.path] = {
      status: ok ? 'running' : 'rejected', date: today(), reason: c.decay ? 'decay' : 'gap', queries: qs,
      baseline: { impressions: tImpr, clicks: targets.reduce((a, q) => a + q.clicks, 0),
        position: tImpr ? targets.reduce((a, q) => a + q.position * q.impressions, 0) / tImpr : null },
      problems: check?.problems || (check ? [] : ['geen controle-antwoord']),
    };
    if (!ok) { out.push(`Uitbreiding ${c.path} afgekeurd door de controle: ${(check?.problems || ['onzeker']).join('; ').slice(0, 200)}`); continue; }
    extras[c.path] = { sections: ext.sections.slice(0, 3), faq: (ext.faq || []).slice(0, 4), queries: qs, source: c.decay ? 'refresh' : 'content-gap', date: today() };
    done++;
    out.push(`${c.decay ? 'Refresh' : 'Content gap'} ${c.path}: ${ext.sections.length} secties + ${(ext.faq || []).length} FAQ voor ${qs.slice(0, 4).join(', ')}${qs.length > 4 ? ' …' : ''}`);
  }

  // AdSense-gereedheid: herindienen pas bij duidelijke interesse van gebruikers (afwijzing 17-12-2026, 'content van weinig waarde')
  const clicks28 = Object.values(pages).reduce((a, p) => a + p.clicks, 0);
  const ADS = site.adsenseReadyClicks28 || 1000;
  const alerts = [];
  if (clicks28 >= ADS && !state.adsenseReadyAlerted) {
    state.adsenseReadyAlerted = today();
    alerts.push({ title: 'AdSense: klaar om opnieuw in te dienen', body: `Organische klikken (28 dagen): **${clicks28}** (drempel ${ADS}). Vraag in AdSense een nieuwe beoordeling aan.` });
  }
  if (done || out.some(o => /teruggedraaid/.test(o))) files[site.files.extras] = JSON.stringify(extras, null, 1) + '\n';
  const running = Object.entries(state.refresh).filter(([, e]) => e.status === 'running');
  const md = [
    `AdSense-gereedheid: **${clicks28}** organische klikken in 28 dagen (drempel om opnieuw in te dienen: ${ADS}).`,
    `Kandidaten: **${cands.length}** pagina's met zoekopdrachten die ze niet goed beantwoorden of met dalend verkeer.`,
    out.length ? `**Acties vandaag:**\n${out.map(o => `- ${o}`).join('\n')}` : '**Acties vandaag:** geen.',
    `**Lopende uitbreidingen:** ${running.length}${running.length ? '\n' + running.slice(0, 15).map(([p, e]) => `- ${p} sinds ${e.date} (${e.reason}): ${e.queries.slice(0, 3).join(', ')}`).join('\n') : ''}`,
  ].join('\n\n');
  return { reportTitle: title, report: md, files, alerts, forceCommit: out.length > 0, summary: `${done} uitbreidingen` };
}
