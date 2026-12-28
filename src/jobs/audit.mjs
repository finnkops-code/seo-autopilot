// Dagelijks: volledige crawl van alle sitemap-URL's en technische SEO-controle.
// Veilige fixes gaan automatisch: ontbrekende/te lange/dubbele titels en descriptions (via overrides.json) en
// interne links naar pagina's zonder inkomende links (via links.json). De rest komt in het rapport.
import { get, pool } from '../lib/http.mjs';
import { analyse, sitemapLocs } from '../lib/html.mjs';
import { loadJsonFile } from '../lib/state.mjs';
import { json, hasLLM } from '../lib/llm.mjs';

const norm = u => { const x = new URL(u); x.hash = ''; x.search = ''; return x.href; };
const pathOf = u => new URL(u).pathname;

export default async function audit({ site, state }) {
  const L = site.limits;
  const idx = await get(site.sitemap);
  const maps = sitemapLocs(idx.body).filter(m => m.endsWith('.xml'));
  const urls = new Set();
  for (const m of maps) { const r = await get(m); sitemapLocs(r.body).forEach(u => urls.add(norm(u))); }
  const list = [...urls].slice(0, L.crawlMax);
  console.log(`Crawl van ${list.length} URL's uit ${maps.length} sitemaps`);

  const pages = {}; const inbound = {};
  await pool(list, L.crawlConcurrency, async u => {
    const r = await get(u, { timeout: 30000 });
    const p = { status: r.status, location: r.location, ms: r.ms };
    if (r.status === 200 && /html/.test(r.ct)) {
      const a = analyse(r.body, u);
      Object.assign(p, { title: a.title, description: a.description, robots: a.robots, canonical: a.canonical, h1: a.h1,
        words: a.words, kb: Math.round(a.bytes / 1024), imgNoAlt: a.imgs.filter(i => i.alt === null).length,
        imgNoSize: a.imgs.filter(i => !i.w || !i.h).length, ldTypes: a.ldTypes, ldErrors: a.ldErrors.length });
      p.out = [...new Set(a.links.filter(l => l.href.startsWith(site.url)).map(l => norm(l.href)))];
      for (const t of p.out) if (t !== u) (inbound[t] ||= new Set()).add(u);
    }
    pages[u] = p;
  });

  // Interne links naar pagina's buiten de sitemap: status controleren (max. 400)
  const extra = [...new Set(Object.values(pages).flatMap(p => p.out || []))].filter(t => !pages[t]).slice(0, 400);
  const broken = [];
  await pool(extra, L.crawlConcurrency, async t => {
    const r = await get(t, { timeout: 20000 });
    if (r.status >= 400 || r.status === 0) broken.push({ url: t, status: r.status, from: [...(inbound[t] || [])].slice(0, 3) });
  });

  // Problemen verzamelen
  const issues = []; const add = (sev, type, url, detail = '') => issues.push({ sev, type, url, detail });
  const titles = {}, descs = {};
  for (const [u, p] of Object.entries(pages)) {
    if (p.status !== 200) { add(p.status >= 300 && p.status < 400 ? 'warn' : 'error', p.status >= 300 && p.status < 400 ? 'Redirect in sitemap' : 'Foutstatus in sitemap', u, `${p.status}${p.location ? ` → ${p.location}` : ''}`); continue; }
    if (/noindex/.test(p.robots || '')) add('error', 'Noindex in sitemap', u, p.robots);
    if (p.canonical && norm(p.canonical) !== u) add('warn', 'Canonical wijst elders heen', u, p.canonical);
    if (!p.canonical) add('warn', 'Geen canonical', u);
    if (!p.title) add('error', 'Geen title', u); else if (p.title.length > 65) add('warn', 'Title te lang', u, `${p.title.length} tekens`);
    if (!p.description) add('warn', 'Geen meta description', u); else if (p.description.length > 165) add('info', 'Description te lang', u, `${p.description.length} tekens`);
    if ((p.h1 || []).length !== 1) add('warn', `${(p.h1 || []).length} H1's`, u);
    if (p.imgNoAlt) add('info', 'Afbeeldingen zonder alt', u, `${p.imgNoAlt}×`);
    if (p.ldErrors) add('error', 'Ongeldige JSON-LD', u, `${p.ldErrors}×`);
    if (p.words < 150 && !/\/(page|tag)\//.test(u)) add('info', 'Weinig tekst', u, `${p.words} woorden`);
    if (p.ms > 3000) add('info', 'Trage server-respons', u, `${p.ms} ms`);
    if (p.title) (titles[p.title] ||= []).push(u);
    if (p.description) (descs[p.description] ||= []).push(u);
  }
  for (const [t, us] of Object.entries(titles)) if (us.length > 1) us.forEach(u => add('warn', 'Dubbele title', u, `${us.length}× "${t.slice(0, 50)}"`));
  for (const [d, us] of Object.entries(descs)) if (us.length > 1) us.forEach(u => add('info', 'Dubbele description', u, `${us.length}×`));
  for (const b of broken) add('error', 'Kapotte interne link', b.url, `${b.status} — gelinkt vanaf ${b.from.map(pathOf).join(', ')}`);
  const orphans = list.filter(u => pages[u]?.status === 200 && !inbound[u]?.size && pathOf(u) !== '/');
  orphans.forEach(u => add('warn', 'Geen inkomende interne links', u));

  // Veilige fixes
  const overrides = await loadJsonFile(site, 'overrides', {});
  const links = await loadJsonFile(site, 'links', {});
  // Paginatypes met een titeltest (job titles): een losse titel op één pagina zou die uit de test halen, vooral in groep A
  const tested = Object.values((site.files.titleTests && (await loadJsonFile(site, 'titleTests', null))?.types) || {}).map(t => new RegExp(t.match));
  const files = {}; const done = [];
  const fixable = issues.filter(i => ['Geen title', 'Title te lang', 'Dubbele title', 'Geen meta description'].includes(i.type))
    .map(i => i.url).filter((u, k, a) => a.indexOf(u) === k).filter(u => !overrides[pathOf(u)] && !tested.some(re => re.test(pathOf(u)))).slice(0, 10);
  if (fixable.length && hasLLM()) {
    for (const u of fixable) {
      const p = pages[u];
      const out = await json(`You are the SEO editor of ${site.name} (${site.topic}). Write a better HTML title and meta description for this page.
Rules: title max 60 characters, unique, natural, starts with the main topic, no brand name, no clickbait, no facts or numbers that are not in the input.
Description 120-155 characters, factual, one or two sentences. Language: English.
URL: ${u}
Current title: ${p.title || '(none)'}
Current description: ${p.description || '(none)'}
H1: ${(p.h1 || [])[0] || ''}
Return JSON: {"title": "...", "description": "..."}`);
      if (valid(out, p)) { overrides[pathOf(u)] = { title: out.title, description: out.description, source: 'audit', date: today() }; done.push(`Title/description herschreven: ${pathOf(u)}`); }
    }
  }
  // Pagina's zonder inkomende links: koppelen vanaf de ouderpagina of een zusterpagina met de meeste inkomende links
  let added = 0;
  for (const u of orphans) {
    if (added >= 15) break;
    const parent = pathOf(u).replace(/[^/]+\/$/, '');
    const siblings = list.filter(x => x !== u && pathOf(x).startsWith(parent) && pages[x]?.status === 200)
      .sort((a, b) => (inbound[b]?.size || 0) - (inbound[a]?.size || 0)).slice(0, 2);
    for (const s of siblings) {
      const sp = pathOf(s); const arr = (links[sp] ||= []);
      if (arr.length >= L.linksPerSource || arr.some(l => l.href === pathOf(u))) continue;
      arr.push({ href: pathOf(u), text: (pages[u].h1 || [])[0] || pages[u].title, source: 'audit-orphan', date: today() }); added++;
    }
  }
  if (added) done.push(`${added} interne links naar pagina's zonder inkomende links`);
  if (done.length) { files[site.files.overrides] = JSON.stringify(overrides, null, 1) + '\n'; files[site.files.links] = JSON.stringify(links, null, 1) + '\n'; }

  // Toestand: titels per pagina (voor de opportunities-job) en een korte historie
  state.audit = { date: today(), urls: list.length, errors: issues.filter(i => i.sev === 'error').length, warnings: issues.filter(i => i.sev === 'warn').length,
    pages: Object.fromEntries(Object.entries(pages).filter(([, p]) => p.status === 200).map(([u, p]) => [pathOf(u), { t: p.title, h: (p.h1 || [])[0] || '', in: inbound[u]?.size || 0 }])) };
  state.history = [...(state.history || []), { date: today(), job: 'audit', urls: list.length, errors: state.audit.errors, warnings: state.audit.warnings, fixes: done.length }].slice(-120);

  const byType = {}; for (const i of issues) (byType[`${i.sev}|${i.type}`] ||= []).push(i);
  const order = { error: 0, warn: 1, info: 2 };
  const rows = Object.entries(byType).sort(([a], [b]) => order[a.split('|')[0]] - order[b.split('|')[0]] || byType[b].length - byType[a].length);
  const md = [
    `Gecrawld: **${list.length}** URL's · fouten **${state.audit.errors}** · waarschuwingen **${state.audit.warnings}** · kapotte links ${broken.length} · pagina's zonder inkomende links ${orphans.length}.`,
    done.length ? `**Automatisch opgelost:**\n${done.map(d => `- ${d}`).join('\n')}` : '**Automatisch opgelost:** niets nodig.',
    rows.length ? `| Ernst | Probleem | Aantal | Voorbeelden |\n|---|---|---|---|\n${rows.map(([k, v]) => `| ${k.split('|')[0]} | ${k.split('|')[1]} | ${v.length} | ${v.slice(0, 3).map(i => `${pathOf(i.url)}${i.detail ? ` (${i.detail})` : ''}`).join('<br>')} |`).join('\n')}` : 'Geen problemen gevonden.',
  ].join('\n\n');
  return { reportTitle: 'Technische audit (dagelijks)', report: md, files, forceCommit: true, summary: `${list.length} URL's, ${done.length} fixes` };
}

const today = () => new Date().toISOString().slice(0, 10);
function valid(o, p) {
  if (!o || typeof o.title !== 'string' || typeof o.description !== 'string') return false;
  if (o.title.length < 15 || o.title.length > 62 || o.description.length < 70 || o.description.length > 165) return false;
  // Geen getallen verzinnen: elk getal in de nieuwe tekst moet al in de bestaande gegevens staan
  const src = `${p.title} ${p.description} ${(p.h1 || []).join(' ')}`;
  return [...`${o.title} ${o.description}`.matchAll(/\d+/g)].every(m => src.includes(m[0]));
}
export { valid };
