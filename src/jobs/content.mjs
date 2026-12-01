// Nieuwe pagina's op basis van kansen: Search Console-zoekopdrachten zonder goede pagina, Google Autocomplete en
// onderwerpen die concurrenten wel hebben en wij niet. Elk paginatype (golfregels én vrije gidsen), maar alleen
// evergreen onderwerpen; elke pagina gaat pas live na een strenge tweede controle, anders blijft hij concept.
import { json } from '../lib/llm.mjs';
import { suggestions, competitorTopics } from '../lib/research.mjs';
import { listDir } from '../lib/repo.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const daysSince = d => d ? (Date.now() - new Date(d).getTime()) / 864e5 : 999;
const CATS = ['How-to', 'Explained', 'Courses & travel', 'Equipment advice', 'Tours & players', 'Lists & comparisons'];

export async function contentGaps({ site, state, rows, titles, links, files, out }) {
  const ac = site.autoContent; if (!ac?.enabled) return;
  state.autoPages ||= {}; state.research ||= {};
  const made = () => Object.values(state.autoPages).filter(a => a.date === today());
  if (made().length >= ac.maxPerDay) return;

  // Onderzoek: concurrenten wekelijks verversen, autocomplete dagelijks
  if (daysSince(state.research.competitorsDate) > 7 && site.research?.competitors?.length) {
    state.research.competitors = await competitorTopics(site.research.competitors);
    state.research.competitorsDate = today();
  }
  const seeds = [...(site.research?.seeds || []), ...rows.sort((a, b) => b.impressions - a.impressions).slice(0, 10).map(r => r.query)];
  const suggest = await suggestions([...new Set(seeds)].sort(() => Math.random() - 0.5).slice(0, 14), { max: 70 });
  const gsc = [...new Set(rows.filter(r => r.impressions >= 3 && r.position > 12).map(r => r.query))].slice(0, 120);
  const comp = Object.entries(state.research.competitors || {}).flatMap(([d, ts]) => ts.slice(0, 120).map(t => `${t} [${d}]`));
  // Individuele golfbanen en tour-subpagina's weglaten (honderden regels): die vallen buiten het contentplan
  const existing = Object.entries(titles).filter(([p]) => !/^\/golf-courses\/[^/]+\/[^/]+\/[^/]+\//.test(p) && !/^\/tours\/[^/]+\/(leaderboard|schedule|money-list|news)\//.test(p))
    .map(([p, v]) => `${p} — ${v.t}`);
  const already = Object.keys(state.autoPages);
  const auto = await listDir(site.repo, site.files.autoDir, site.branch);
  console.log(`Contentonderzoek: ${gsc.length} GSC-queries, ${suggest.length} autocomplete-suggesties, ${comp.length} concurrentonderwerpen, ${existing.length} bestaande pagina's`);

  const planPrompt = `You are the SEO content strategist of ${site.name} (${site.url}), a site about ${site.topic}.
Find the best NEW evergreen pages to create today. Use three evidence sources:
A) Google Search Console queries where the site already appears but ranks poorly (no good page yet),
B) Google Autocomplete suggestions (real searches),
C) topics competitors cover that this site does not.
Rules:
- Propose at most ${ac.maxPerDay - made().length} pages, best opportunity first. Prefer topics backed by several sources and with clear search intent.
- Evergreen only: no news, no results, no transfers, no rumours, no dates that will expire, nothing about private people.
- Equipment advice must be generic (how to choose, what matters); never name prices or claim specs of specific models.
- Do NOT overlap with an existing page (check the list carefully, also near-duplicates) or with slugs already used: ${already.join(', ') || 'none'}.
- type "rule" = about the official Rules of Golf, penalties, relief, formats, handicaps (goes to ${ac.hub}); type "guide" = everything else (goes to /golf-guides/).
- For guides choose a category from: ${CATS.join(', ')}.
- factRisk: "low" if the facts are stable and well known, "medium" if some details vary, "high" if it depends on current or hard-to-verify facts. Never propose high.
- linkFrom: 1 to 3 existing page paths from the list that are closely related and should link to the new page.
Existing pages (plus a directory of individual golf course pages under /golf-courses/<country>/<state>/<course>/ and tour leaderboard/schedule pages):\n${existing.join('\n')}
A) Search Console queries:\n${gsc.join('\n') || '(none)'}
B) Autocomplete:\n${suggest.slice(0, 200).join('\n') || '(none)'}
C) Competitor topics:\n${comp.slice(0, 250).join('\n') || '(none)'}
Always propose pages when the evidence shows real search demand for a topic the site does not cover yet; only return an empty list if every candidate overlaps.
Return JSON: {"pages":[{"type":"rule|guide","category":"...","slug":"kebab-case","h1":"...","queries":["target searches"],"evidence":"A/B/C and why","factRisk":"low|medium","linkFrom":["/path/"]}],"note":"one sentence on why you chose these (or why none)"}`;
  let plan = await json(planPrompt, { temperature: 0.3, fullTries: 4 });
  if (plan && !(plan.pages || []).length) { console.log(`Contentplan leeg: ${plan.note || '(geen toelichting)'}; tweede poging`); plan = await json(planPrompt, { temperature: 0.7, fullTries: 4 }); }

  console.log(`Contentplan: ${plan ? (plan.pages || []).length : 'geen antwoord'} voorstellen${plan?.pages?.length ? ': ' + plan.pages.map(p => `${p.type}/${p.slug} (${p.factRisk})`).join(', ') : ''}`);
  for (const pg of (plan?.pages || [])) {
    if (made().length >= ac.maxPerDay) break;
    if (!/^[a-z0-9-]{3,70}$/.test(pg.slug || '') || pg.factRisk === 'high' || !['rule', 'guide'].includes(pg.type)) continue;
    const path = pg.type === 'rule' ? `${ac.hub}${pg.slug}/` : `/golf-guides/${pg.slug}/`;
    if (titles[path] || auto.includes(`${pg.slug}.json`) || state.autoPages[pg.slug]) continue;
    const page = await write(site, pg);
    if (!page) { out.push(`Contentvoorstel "${pg.h1}" mislukt (geen geldige of te dunne tekst)`); continue; }
    const check = await json(`You are a strict golf fact-checker and editor. Today is ${today()}.
Check every factual claim in this page (Rules of Golf 2023 edition and 2026 Model Local Rules, World Handicap System, golf technique,
course facts, history, terminology). Also check it is evergreen, helpful, not thin, not promotional and contains no invented statistics.
Return JSON: {"accurate": true|false, "confidence": 0-1, "problems": ["..."]}
Mark accurate=false if ANY claim is wrong, outdated, invented or uncertain.
Page JSON:\n${JSON.stringify(page)}`, { temperature: 0, fullTries: 3 });
    const publishedToday = Object.values(state.autoPages).filter(a => a.date === today() && !a.draft).length;
    const live = check?.accurate === true && (check.confidence || 0) >= 0.85 && !(check.problems || []).length
      && pg.factRisk === 'low' && publishedToday < ac.maxPublishedPerDay;
    page.draft = !live;
    page.auto = { created: today(), queries: pg.queries, evidence: pg.evidence, factRisk: pg.factRisk, check };
    files[`${site.files.autoDir}${pg.slug}.json`] = JSON.stringify(page, null, 1) + '\n';
    state.autoPages[pg.slug] = { date: today(), type: pg.type, path, draft: !live, h1: page.h1, problems: check?.problems || ['geen controle-antwoord'] };
    if (live) for (const from of (pg.linkFrom || []).filter(p => titles[p]).slice(0, 3)) {
      const arr = (links[from] ||= []);
      if (arr.length < site.limits.linksPerSource && !arr.some(l => l.href === path)) arr.push({ href: path, text: page.h1, source: 'new-page', date: today() });
    }
    out.push(live ? `Nieuwe pagina live: ${path} — ${page.h1} (bron: ${pg.evidence})`
      : `Nieuwe pagina als concept (niet live): ${path} — ${page.h1}. Reden: ${(check?.problems?.length ? check.problems : [pg.factRisk !== 'low' ? 'feitenrisico medium' : 'dagmaximum of onzekere controle']).join('; ').slice(0, 220)}`);
  }
  state.research.lastRun = { date: today(), gsc: gsc.length, autocomplete: suggest.length, competitors: comp.length };
}

async function write(site, pg) {
  const isRule = pg.type === 'rule';
  const p = await json(`Write a new evergreen page for ${site.name}, in English, for golfers searching: ${pg.queries.join('; ')}.
Topic: ${pg.h1}. ${isRule ? 'Explain it in your own words based on the official Rules of Golf (2023 edition) and current Model Local Rules; never quote the rule book.' : `Category: ${pg.category}. Practical, expert, specific and genuinely useful; write like an experienced golf coach and editor.`}
Be accurate and conservative: no invented statistics, no prices, no claims about specific product models, no news. If something varies, say so.
Return ONLY JSON in exactly this shape:
{"type":"${pg.type}","slug":"${pg.slug}","level":"${isRule ? 'Basics|Intermediate|Advanced' : pg.category}","rule":"${isRule ? 'e.g. Rule 14.3 or Definitions' : 'short kicker, e.g. How-to'}",
"title":"SEO title max 60 chars","description":"meta description 120-155 chars","h1":"...","quick":"direct 40-60 word answer to the main search",
"pen":null${isRule ? ' or {"stroke":"...","match":"..."}' : ''},
"sections":[{"h":"heading","p":["paragraph"]} or {"h":"...","ul":["..."]} or {"h":"...","steps":[["step title","explanation"]]} or {"h":"...","table":{"head":["..."],"rows":[["..."]]}}],
"faq":[["question","answer"]],"related":[${isRule ? '"slugs of existing rule pages, e.g. how-to-drop, penalty-strokes"' : ''}]}
Use 4 to 6 sections with real depth (at least 600 words in total) and 3 to 5 FAQs.`, { temperature: 0.4 });
  if (!p || p.slug !== pg.slug || !p.h1 || !p.quick || !Array.isArray(p.sections) || p.sections.length < 3 || !Array.isArray(p.faq)) return null;
  p.type = pg.type;
  // Opeenvolgende secties met dezelfde kop samenvoegen (het model splitst soms één sectie per alinea)
  p.sections = p.sections.reduce((acc, sec) => {
    const prev = acc[acc.length - 1];
    if (prev && prev.h === sec.h) { for (const k of ['p', 'ul', 'steps']) if (sec[k]) prev[k] = [...(prev[k] || []), ...sec[k]]; if (sec.table && !prev.table) prev.table = sec.table; }
    else acc.push({ ...sec });
    return acc;
  }, []);
  if (p.sections.length < 3) return null;
  if (isRule && !['Basics', 'Intermediate', 'Advanced'].includes(p.level)) p.level = 'Intermediate';
  if (!isRule) p.level = CATS.includes(pg.category) ? pg.category : 'Explained';
  if (p.title?.length > 65) p.title = p.title.slice(0, 62).replace(/\s+\S*$/, '');
  p.related = (p.related || []).filter(s => /^[a-z0-9-]+$/.test(s)).slice(0, 5);
  const words = JSON.stringify(p.sections).split(/\s+/).length;
  if (words < 400) return null; // te dun
  return p;
}
