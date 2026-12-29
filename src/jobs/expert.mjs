// Dagelijks, zonder AI: de werklijst voor de SEO-expert (Claude, een paar keer per week, zie seo/expert/RUN.md in de site-repo).
// Schrijft seo/expert/brief.md (kort, dit is alles wat Claude leest) en results.json (uitkomsten van eerdere ingrepen).
// log.json is van Claude: [{ date, path, type, what, queries }]. Hier komt per regel een nulmeting en na 28 en 56 dagen een oordeel bij.
import { gsc, hasGoogle } from '../lib/google.mjs';
import { readJson, hasRepo } from '../lib/repo.mjs';
import { suggestions } from '../lib/research.mjs';
import { perPage, decliners, chances, verdict, daysSince } from '../lib/expert.mjs';

const iso = d => new Date(d).toISOString().slice(0, 10), today = () => iso(Date.now()), plus = (d, n) => iso(new Date(d).getTime() + n * 864e5);
// Autocomplete dwaalt af (schaken, leger, American football)
const NOISE = /\b(college|nfl|nba|nhl|mlb|fantasy|portal|chess|army|navy|tiktok|snapchat|ebay|roblox|cricket|rugby|tennis|golf|baseball|basketball|hockey|physical|american football|high school|on tv (today|tonight))\b/i;
const n0 = x => Math.round(x), pos = x => (x == null ? '–' : x.toFixed(1));

export default async function expert({ site, state }) {
  const title = 'Werklijst voor de SEO-expert (dagelijks)';
  const E = site.expert; if (!E?.enabled) return { state: false };
  if (!hasGoogle()) return { reportTitle: title, report: 'Overgeslagen: secret GOOGLE_SA_JSON ontbreekt.', state: false };
  const P = site.gscProperty, dir = E.dir || 'seo/expert/';
  const load = (f, d) => (hasRepo() ? readJson(site.repo, dir + f, d, site.branch) : d);
  const [log, results, tests] = [await load('log.json', []), await load('results.json', {}), site.files.titleTests && hasRepo() ? await readJson(site.repo, site.files.titleTests, {}, site.branch) : {}];

  const [q28, p28, p28b, p7, p7b] = await Promise.all([
    gsc(P, { dimensions: ['page', 'query'], days: 28, rowLimit: 50000 }), gsc(P, { days: 28 }), gsc(P, { days: 28, endOffset: 30 }), gsc(P, { days: 7 }), gsc(P, { days: 7, endOffset: 9 })]);
  const sum = rows => rows.reduce((a, r) => ({ c: a.c + r.clicks, i: a.i + r.impressions, w: a.w + r.position * r.impressions }), { c: 0, i: 0, w: 0 });
  const S = { cur: sum(p28), prev: sum(p28b), w: sum(p7), wb: sum(p7b) };
  const pages = perPage(p28, site.url), withQ = perPage(q28, site.url), prev = perPage(p28b, site.url);
  for (const [k, v] of Object.entries(pages)) v.queries = withQ[k]?.queries || [];

  // Uitkomsten van eerder werk
  for (const e of log) {
    const id = `${e.date}|${e.path}`, r = (results[id] ||= {});
    const window = async (from, to) => { const x = perPage(await gsc(P, { startDate: from, endDate: to, filters: [{ dimension: 'page', operator: 'equals', expression: site.url + e.path }] }), site.url)[e.path]; return x ? { clicks: x.clicks, impressions: x.impressions, position: x.position } : { clicks: 0, impressions: 0, position: null }; };
    if (!r.before && daysSince(e.date) >= 3) r.before = { ...(await window(plus(e.date, -28), plus(e.date, -1))), site: sum(await gsc(P, { startDate: plus(e.date, -28), endDate: plus(e.date, -1) })).i };
    // De eerste week telt niet mee: Google moet de nieuwe versie nog ophalen
    for (const d of [28, 56]) if (r.before && !r['d' + d] && daysSince(e.date) >= d + 10) {
      const from = plus(e.date, d - 21), to = plus(e.date, d + 6), after = await window(from, to), siteNow = sum(await gsc(P, { startDate: from, endDate: to })).i;
      r['d' + d] = { ...after, verdict: verdict(r.before, after, r.before.site ? siteNow / r.before.site : 1), date: today() };
    }
  }

  // Met rust laten: pas bewerkt, nieuws (tijdelijk) en datapagina's zonder eigen tekst
  const cool = new Set(log.filter(e => daysSince(e.date) < (E.cooldownDays || 28)).map(e => e.path));
  const skip = [/^\/news\//, /^\/matches\//, /^\/(search|account)\//], own = p => !skip.some(re => re.test(p)) && !cool.has(p);
  const down = decliners(pages, prev).filter(d => own(d.path)), work = down.filter(d => d.cause !== 'vraag');
  const opp = chances(pages).filter(c => own(c.path));
  const single = Object.entries(state.experiments || {}).filter(([, x]) => x.status === 'running').map(([p]) => p);
  const groups = Object.values(tests.types || {}).filter(t => t.test).map(t => t.match);

  // Zoekvragen: gratis Autocomplete rond de seeds van de site en de eigen beste zoekopdrachten, alleen wat nog niet eerder is getoond
  const seen = (state.expertSeen ||= {}), H = Object.values(state.audit?.pages || {}).map(p => ` ${p.h || ''} `.toLowerCase());
  for (const [k, d] of Object.entries(seen)) if (daysSince(d) > 45) delete seen[k];
  const seeds = [...new Set([...(E.seeds || []), ...opp.slice(0, 6).map(o => o.queries[0].query), ...(site.research?.seeds || [])])];
  const shift = Math.floor(Date.now() / 864e5) % Math.max(1, seeds.length), pick = [...seeds.slice(shift), ...seeds.slice(0, shift)].slice(0, 8);
  const about = new RegExp(E.topic || '.', 'i');
  let ideas = [];
  try { ideas = (await suggestions(pick, { modifiers: ['', 'how', 'when', 'what is', 'who'], max: 36 })).filter(s => s.split(' ').length >= 3 && about.test(s) && !NOISE.test(s) && !seen[s] && !H.some(h => h.includes(` ${s} `))).slice(0, 25); } catch (e) { console.log('Autocomplete:', e.message); }
  for (const s of ideas) seen[s] = today();

  // Belangrijke pagina's die Google nog niet heeft opgenomen (alleen soorten met eigen tekst)
  const important = p => /^\/(football-guides|football-rules)\/|^\/leagues\/[^/]+\/$|^\/[^/]+\/$/.test(p);
  const inspected = Object.entries(state.index || {}).filter(([p]) => important(p)), out = inspected.filter(([p, x]) => !x.ok && !pages[p]).map(([p, x]) => `${p} (${x.coverage}, ${x.date})`);
  const mode = work.length ? 'herstel' : opp.some(o => o.gain >= 3) ? 'kansen' : 'opbouw';
  const alarms = [];
  if (S.wb.c >= 30 && S.w.c < S.wb.c * .7) alarms.push(`Klikken 7 dagen ${S.wb.c} → ${S.w.c}. Eerst kijken of het aan één soort pagina, één onderwerp of het seizoen ligt.`);
  if (state.audit?.errors) alarms.push(`${state.audit.errors} technische fout(en) in de laatste audit, zie seo/REPORT.md, sectie audit.`);
  const judged = Object.entries(results).flatMap(([id, r]) => ['d28', 'd56'].filter(k => r[k] && daysSince(r[k].date) < 8).map(k => { const [d, p] = id.split('|'), e = log.find(x => x.date === d && x.path === p); return `${p} (${d}, ${e?.what || '?'}): ${k.slice(1)} dagen **${r[k].verdict}**, positie ${pos(r.before.position)} → ${pos(r[k].position)}, vertoningen ${r.before.impressions} → ${r[k].impressions}, klikken ${r.before.clicks} → ${r[k].clicks}`; }));
  const list = (a, none = '- geen') => (a.length ? a.map(x => `- ${x}`).join('\n') : none);

  const brief = [`# Werklijst ${today()}`, `_Gemaakt door seo-autopilot, job expert. Niet met de hand wijzigen._`,
    `**Accent: ${mode}**`,
    `## Alarm\n${list(alarms)}`,
    `## Cijfers\n28 dagen: ${S.cur.c} klikken (was ${S.prev.c}), ${S.cur.i} vertoningen (was ${S.prev.i}), positie ${pos(S.cur.i ? S.cur.w / S.cur.i : null)}, ${p28.length} pagina's met vertoningen.\n7 dagen: ${S.w.c} klikken (was ${S.wb.c}), ${S.w.i} vertoningen (was ${S.wb.i}).`,
    `## Herstel: dalers waar inhoud, positie of klikpercentage de oorzaak is\n${list(work.slice(0, 6).map(d => `${d.path}: ${d.cause}, positie ${pos(d.from.position)} → ${pos(d.to.position)}, vertoningen ${d.from.impressions} → ${d.to.impressions}, klikken ${d.from.clicks} → ${d.to.clicks}${d.queries.length ? `; zoekt op: ${d.queries.join(', ')}` : ''}`))}`,
    `Minder zoekvraag, niets doen: ${down.filter(d => d.cause === 'vraag').slice(0, 5).map(d => d.path).join(', ') || 'geen'}.`,
    `## Kansen: geschatte extra klikken per 28 dagen op plek 3\n${list(opp.slice(0, 8).map(o => `${o.path}: +${n0(o.gain)}, positie ${pos(o.position)}, ${o.impressions} vert.; ${o.queries.map(q => `${q.query} (${pos(q.position)}, ${q.impressions})`).join(', ')}`))}`,
    `## Nieuwe zoekvragen (Autocomplete, zonder volume)\n${list(ideas)}`,
    `## Belangrijk, maar nog niet in Google (${out.length} van ${inspected.length} gecontroleerd)\n${list(out.slice(0, 8))}`,
    `## Uitkomsten van eerder werk (laatste week)\n${list(judged)}`,
    `## Titel met rust laten (lopende test)\n${list([...single.slice(0, 15), ...groups.map(g => `groepstest: \`${g}\``)])}`,
  ].join('\n\n') + '\n';
  const files = { [dir + 'brief.md']: brief, [dir + 'results.json']: JSON.stringify(results, null, 1) + '\n' };
  return { reportTitle: title, report: `Accent **${mode}** · ${work.length} dalers om te herstellen · ${opp.length} pagina's met kansen · ${ideas.length} nieuwe zoekvragen. Volledig: \`${dir}brief.md\`.`, files, summary: `werklijst, accent ${mode}` };
}
