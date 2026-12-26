// Wekelijks (woensdag): linkbuilding via outreach.
// 1. Gemini met Google Search zoekt websites voor wie de gratis live-leaderboardwidget of de toernooi- en spelerspagina's
//    echt nuttig zijn: golfclubs met een nieuwspagina, golfverenigingen en -societies, golfbloggers, golfreis- en
//    coachingsites, kleine golfmedia. Grote media en concurrenten vallen af.
// 2. Elke site wordt gecontroleerd (bestaat, bereikbaar) en we zoeken een openbaar contactadres op de eigen domeinnaam.
// 3. Gemini schrijft per site een korte, persoonlijke mail met één concreet aanbod. Geen overdreven claims, met afmeldzin.
// 4. Wachtrij: seo/outreach-queue.json in wgn-site. De WGN Data Hub (Apps Script) verstuurt max. 10 per dag vanuit
//    Finns Gmail en stuurt na 7 dagen één herinnering. Elke domeinnaam wordt maar één keer benaderd.
import { json, grounded, hasLLM } from '../lib/llm.mjs';
import { get } from '../lib/http.mjs';
import { decode } from '../lib/html.mjs';
import { readJson } from '../lib/repo.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const BIG = /golf\.com|golfdigest|golfmonthly|golfchannel|pgatour|europeantour|dpworldtour|lpga\.com|livgolf|espn|bbc\.|skysports|nytimes|guardian|todays-golfer|todaysgolfer|nationalclubgolfer|golfwrx|mygolfspy|usga|randa|theopen|masters\.com|wikipedia|facebook|instagram|twitter|x\.com|youtube|tiktok|linkedin|reddit|amazon|worldgolfnews|worldbaseballnews/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

async function findEmail(url) {
  const d = host(url); const found = new Set();
  for (const path of ['', 'contact', 'contact-us', 'contact/', 'about', 'about-us']) {
    const r = await get(new URL(path, url.endsWith('/') ? url : url + '/').href, { redirect: 'follow', timeout: 15000 }).catch(() => null);
    if (!r?.ok) continue;
    for (const m of String(r.body).replace(/&#64;|\[at\]|\(at\)/gi, '@').matchAll(EMAIL)) {
      const e = m[0].toLowerCase();
      if (/^(no-?reply|donotreply|do-not-reply|mailer-daemon|postmaster|webmaster|privacy|gdpr|avg)@/.test(e) || /\.(png|jpe?g|gif|webp|svg)$/.test(e)) continue;
      if (e.endsWith('@' + d) || e.split('@')[1]?.endsWith('.' + d)) found.add(e);
    }
    if (found.size) break;
  }
  // Voorkeur voor algemene adressen (info@, contact@, news@, office@, secretary@ ...)
  return [...found].sort((a, b) => (/^(info|contact|hello|news|office|secretary|admin|media|editor|press|enquir)/.test(b) ? 1 : 0) - (/^(info|contact|hello|news|office|secretary|admin|media|editor|press|enquir)/.test(a) ? 1 : 0))[0] || null;
}

export default async function outreach({ site, state }) {
  const title = 'Outreach (wekelijks)';
  const O = { perWeek: 15, ...(site.outreach || {}) };
  if (O.enabled === false) return { reportTitle: title, report: 'Staat uit voor deze site.', state: false };
  if (!hasLLM()) return { reportTitle: title, report: 'Overgeslagen: geen Gemini-sleutel.', state: false };
  state.outreach ||= { domains: {} };
  const queue = await readJson(site.repo, site.files.outreachQueue, [], site.branch);
  const known = new Set([...Object.keys(state.outreach.domains), ...queue.map(q => q.domain)]);
  const out = [];

  // 1. Prospects zoeken (wisselende invalshoek per week)
  const angles = ['golf club websites in the UK and Ireland that publish club news', 'golf clubs in the United States with a news or blog section',
    'golf societies and golf associations with their own website', 'independent golf bloggers who write about the pro tours',
    'golf travel blogs and golf holiday websites', 'golf coaching and golf fitness websites with a blog', 'golf clubs in Australia, New Zealand and South Africa with a news page',
    'small golf news websites and golf podcasts with a website', 'golf clubs in continental Europe with an English-language website'];
  const angle = angles[Math.floor(Date.now() / (7 * 864e5)) % angles.length];
  const res = await grounded(`Use Google Search to find 25 real, currently active websites of this kind: ${angle}.
They should plausibly want a free live professional-golf leaderboard widget on their site or link to a golf results and history resource.
Exclude big media, tours, governing bodies, social networks and shops. Only include sites you found in the search results, with their real homepage URL.
Return JSON: {"sites":[{"name":"...","url":"https://...","type":"golf club|society|blog|travel|coaching|media","why":"one specific sentence about what is on the site"}]}`);
  let cands = (res?.data?.sites || []).filter(s => s.url && !BIG.test(s.url) && !known.has(host(s.url))).slice(0, 25);
  let via = 'Gemini + Google Search';
  // Reserve zonder zoekmachine: golfclubs en -banen met een officiële website uit Wikidata (gratis, CC0)
  if (!cands.length) {
    via = 'Wikidata (golfclubs met officiële website)';
    const countries = ['Q145', 'Q30', 'Q27', 'Q408', 'Q664', 'Q16', 'Q258', 'Q22', 'Q55', 'Q34', 'Q35', 'Q20'];
    const week = Math.floor(Date.now() / (7 * 864e5));
    for (let k = 0; k < 4 && cands.length < 60; k++) {
    const c = countries[(week * 4 + k) % countries.length];
    const q = `SELECT ?item ?itemLabel ?site WHERE { VALUES ?type { wd:Q1048525 wd:Q11905862 } ?item wdt:P31 ?type; wdt:P17 wd:${c}; wdt:P856 ?site. SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } LIMIT 400`;
    let rows = [];
    for (let i = 0; i < 3 && !rows.length; i++) {
      const r = await get(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(q)}`, { redirect: 'follow', timeout: 90000, headers: { Accept: 'application/sparql-results+json' } }).catch(e => ({ ok: false, status: e.message }));
      if (r?.ok) { try { rows = JSON.parse(r.body).results?.bindings || []; } catch {} }
      else { console.log(`Wikidata poging ${i + 1}: ${r?.status}`); await new Promise(res => setTimeout(res, 20000)); }
    }
    console.log(`Wikidata ${c}: ${rows.length} clubs met website`);
    cands = cands.concat(rows.map(b => ({ name: b.itemLabel?.value, url: b.site?.value, type: 'golf club', why: `${b.itemLabel?.value} is a golf club or course listed on Wikidata with its own website.` }))
      .filter(s => s.url && s.name && !/^Q\d+$/.test(s.name) && !BIG.test(s.url) && !known.has(host(s.url)))
      .sort(() => Math.random() - 0.5).slice(0, 40));
    }
  }

  // 2. Controleren en contactadres zoeken
  const ready = [];
  for (const s of cands) {
    if (ready.length >= O.perWeek) break;
    const d = host(s.url); known.add(d);
    const home = await get(s.url, { redirect: 'follow', timeout: 15000 }).catch(() => null);
    if (!home?.ok) { state.outreach.domains[d] = { date: today(), status: 'unreachable' }; continue; }
    const email = await findEmail(s.url);
    if (!email) { state.outreach.domains[d] = { date: today(), status: 'no-email' }; continue; }
    const titleTag = decode((String(home.body).match(/<title[^>]*>([^<]*)/i) || [])[1] || '').trim().slice(0, 120) || s.name;
    const lang = ((String(home.body).match(/<html[^>]*\blang=["']?([a-z]{2})/i) || [])[1] || 'en').toLowerCase();
    ready.push({ ...s, domain: d, email, pageTitle: titleTag, lang });
  }

  // 3. Persoonlijke mail per site
  for (const p of ready) {
    const mail = await json(`Write a short cold email from Finn Kops, editor of World Golf News (${site.url}), to the team behind "${p.name}" (${p.url}, a ${p.type}).
What we know about them: ${p.why}. Their homepage title: "${p.pageTitle}".
Offer ONE thing: our free live golf leaderboard widget (${site.url}/widgets/) for their website (PGA Tour, DP World Tour, LIV Golf, LPGA; updates every minute; copy and paste; free, only a small credit line). If they are a blog or media site, mention instead that our tournament pages (${site.url}/tournaments/) and player profiles (${site.url}/players/) with every winner since 2016 are free to link to as a reference.
Write the email in the language with ISO code "${p.lang}" (the language of their website); keep the product names in English.
Rules: 70-120 words, friendly and direct. Do NOT claim to have visited, played, read or admired anything of theirs, and give no opinion about their course or site: we only know their name, type and website. No flattery, no invented facts, no pressure, plain text, Right before the signature, add this sentence translated into the email's language: "If this isn't for you, just let me know and I won't email you again." Then sign as "Finn Kops, World Golf News". Nothing after the signature.
Return JSON: {"subject":"max 60 characters","body":"..."}`, { temperature: 0.6 });
    if (!mail?.subject || !mail?.body || mail.body.length > 1400) continue;
    if (!/World Golf News\s*$/.test(mail.body.trim())) mail.body = mail.body.trim().replace(/\n[^\n]*$/, m => /World Golf News/.test(m) ? m : '') ; // niets na de handtekening
    queue.push({ id: `${p.domain}-${today()}`, domain: p.domain, name: p.name, url: p.url, type: p.type, lang: p.lang, email: p.email, subject: mail.subject, body: mail.body, status: 'queued', created: today() });
    state.outreach.domains[p.domain] = { date: today(), status: 'queued' };
    out.push(`${p.name} (${p.domain}, ${p.type}) → ${p.email}`);
  }

  const files = { [site.files.outreachQueue]: JSON.stringify(queue, null, 1) + '\n' };
  const queued = queue.filter(q => q.status === 'queued').length;
  const md = [
    `Bron: ${via}. Invalshoek deze week: _${angle}_. Gevonden: ${cands.length} nieuwe sites, ${ready.length} met contactadres, ${out.length} mails in de wachtrij.`,
    out.length ? out.map(o => `- ${o}`).join('\n') : '- geen nieuwe',
    `Wachtrij: **${queued}** klaar om te versturen (de WGN Data Hub verstuurt max. 10 per dag). Totaal benaderde domeinen: ${Object.keys(state.outreach.domains).length}.`,
  ].join('\n\n');
  return { reportTitle: title, report: md, files, forceCommit: true, summary: `${out.length} outreach-mails klaargezet` };
}
