// Dagelijks: eigen beschrijvingen voor golfbaanpagina's (wgn-site, src/data/courses/detail/<id>.json → about).
// De feiten (aboutFacts) maakt wgn-site zelf: OpenStreetMap, Wikidata/Wikipedia, klimaat, vliegvelden. Gemini schrijft
// daaruit 3-5 alinea's; een tweede controle keurt alleen goed als ELKE bewering in de feiten staat. Banen met een
// goedgekeurde beschrijving worden indexeerbaar (indexable() in wgn-site/src/lib/courses.js).
import { json, hasLLM } from '../lib/llm.mjs';
import { listDir, readFile, hasRepo } from '../lib/repo.mjs';
import { pool } from '../lib/http.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const daysSince = d => (Date.now() - new Date(d).getTime()) / 864e5;

// Genoeg feiten voor een pagina die echt iets toevoegt: Wikipedia-tekst, of een in kaart gebrachte baan met context
const richness = f => (f.wiki ? 100 : 0) + (f.notableHoles?.length || 0) * 5 + (f.longestHole ? 5 : 0) + (f.architects?.length ? 15 : 0)
  + (f.opened ? 10 : 0) + (f.nearestAirport ? 5 : 0) + (f.mildestMonthsForGolf ? 5 : 0) + (f.par ? 5 : 0);
const enough = f => f.wiki || ((f.notableHoles?.length || 0) >= 3 && f.longestHole && f.par && f.nearestAirport);

export default async function courses({ site, state }) {
  const title = 'Golfbaanbeschrijvingen (dagelijks)';
  const C = { perDay: 20, scan: 150, retryDays: 30, ...(site.courses || {}) };
  if (!hasLLM() || !hasRepo()) return { reportTitle: title, report: 'Overgeslagen: LLM-sleutel of SITE_TOKEN ontbreekt.', state: false };
  state.courses ||= { done: {}, rejected: {} };
  const dir = 'src/data/courses/detail/';
  const names = (await listDir(site.repo, dir, site.branch)).filter(n => n.endsWith('.json'));
  const todo = names.map(n => n.slice(0, -5))
    .filter(id => !state.courses.done[id] && !(state.courses.rejected[id] && daysSince(state.courses.rejected[id].date) < C.retryDays))
    .sort(() => Math.random() - 0.5).slice(0, C.scan);

  // Kandidaten inlezen en de rijkste eerst
  const cands = [];
  await pool(todo, 6, async id => {
    try {
      const d = JSON.parse(await readFile(site.repo, `${dir}${id}.json`, site.branch));
      if (d.about?.length) { state.courses.done[id] = d.aboutDate || 'site'; return; }
      if (d.aboutFacts && enough(d.aboutFacts)) cands.push({ id, d, score: richness(d.aboutFacts) });
    } catch {}
  });
  cands.sort((a, b) => b.score - a.score);

  const files = {}; const out = [];
  for (const c of cands.slice(0, C.perDay)) {
    const f = c.d.aboutFacts;
    const text = await json(`You write factual golf course profiles for ${site.name}, for golfers planning a visit.
Use ONLY the facts below. Never add names, dates, numbers, awards, rankings, prices, history, scenery or descriptive claims that are not explicitly in the facts.
Write in your own words (do not copy sentences from the "wiki" text). No marketing language, no superlatives unless the facts state them.
Write ${f.wiki ? '4 to 5' : '3'} paragraphs of 60-110 words: 1) what and where, 2) history and design (only if in the facts), 3) how the course plays from the course data (par, par-3 and par-5 count, length, longest hole, named or notable holes, water, bunkers), 4) practical context: mildest months, July/January highs, elevation, nearest airport (only if in the facts). Skip a topic the facts do not cover.
FACTS (JSON):\n${JSON.stringify(f, null, 1)}
Return JSON: {"paragraphs":["...","..."]}`, { temperature: 0.3, fullTries: 2 });
    const paras = (text?.paragraphs || []).map(p => String(p).replace(/\s+/g, ' ').trim()).filter(p => p.length > 60).slice(0, 5);
    if (paras.length < 3) { state.courses.rejected[c.id] = { date: today(), why: 'geen bruikbare tekst' }; continue; }
    const check = await json(`You are a strict fact-checker. Compare the TEXT with the FACTS.
Every name, number, date, place and claim in the TEXT must be stated in or directly follow from the FACTS. Generic, uncontroversial golf wording ("a par-5 rewards a long drive") is allowed; anything specific that is not in the FACTS is a problem. Also flag copied sentences from the "wiki" text.
Return JSON: {"supported": true|false, "problems": ["..."]}
FACTS:\n${JSON.stringify(f)}\nTEXT:\n${paras.join('\n\n')}`, { temperature: 0, fullTries: 2 });
    if (!(check?.supported === true && !(check.problems || []).length)) {
      state.courses.rejected[c.id] = { date: today(), why: (check?.problems || ['geen controle-antwoord']).join('; ').slice(0, 200) };
      out.push(`Afgekeurd: ${f.name} — ${state.courses.rejected[c.id].why}`);
      continue;
    }
    const d = { ...c.d, about: paras, aboutBy: 'seo-autopilot', aboutDate: today() };
    delete d.aboutFacts;
    d.aboutFactsUsed = f; // bewaren: de site-refresh kan de tekst dan herkennen en behouden
    files[`${dir}${c.id}.json`] = JSON.stringify(d) + '\n';
    state.courses.done[c.id] = today();
    out.push(`Beschrijving: ${f.name} (${f.city || ''}${f.region ? `, ${f.region}` : ''})`);
  }

  const doneN = Object.keys(state.courses.done).length;
  const md = [
    `Banen met eigen beschrijving: **${doneN}** van ${names.length} verrijkte banen. Vandaag ${Object.keys(files).length} nieuw; ${cands.length} kandidaten met genoeg feiten in deze steekproef.`,
    out.length ? out.map(o => `- ${o}`).join('\n') : '- geen',
  ].join('\n\n');
  return { reportTitle: title, report: md, files, forceCommit: Object.keys(files).length > 0, summary: `${Object.keys(files).length} baanbeschrijvingen` };
}
