// Elk uur: snelle gezondheidscheck. Kritieke problemen (site plat, noindex, robots blokkeert alles, sitemap stuk)
// worden direct een GitHub-issue in de site-repo (= e-mail naar Finn). Geen commit, dus geen extra builds.
import { get, pool } from '../lib/http.mjs';
import { analyse, sitemapLocs } from '../lib/html.mjs';
import { newsSilence, SILENCE_TITLE } from '../lib/silence.mjs';

const TITLE = 'SEO autopilot: kritieke fout op de site';

export default async function pulse({ site }) {
  const crit = [], warn = [], ok = [];
  const home = await get(site.url + '/', { timeout: 20000 });
  if (home.status !== 200) crit.push(`Homepage geeft status ${home.status || home.error}`);
  else {
    const a = analyse(home.body, site.url + '/');
    if (/noindex/.test(a.robots)) crit.push(`Homepage heeft robots "${a.robots}"`);
    if (!a.title) crit.push('Homepage heeft geen <title>');
    ok.push(`homepage ${home.ms} ms`);
  }

  const robots = await get(site.url + '/robots.txt');
  if (robots.status !== 200) warn.push(`robots.txt status ${robots.status}`);
  else {
    const groups = robots.body.split(/\n(?=user-agent:)/i);
    const star = groups.find(g => /user-agent:\s*\*/i.test(g)) || '';
    if (/^\s*disallow:\s*\/\s*$/im.test(star)) crit.push('robots.txt blokkeert de hele site (Disallow: /)');
    if (!/sitemap:/i.test(robots.body)) warn.push('robots.txt noemt geen sitemap');
  }

  const idx = await get(site.sitemap);
  const maps = idx.status === 200 ? sitemapLocs(idx.body) : [];
  if (!maps.length) crit.push(`Sitemap-index ${site.sitemap} is leeg of geeft status ${idx.status}`);
  const urls = [];
  await pool(maps.filter(m => m.endsWith('.xml')), 4, async m => {
    const r = await get(m); if (r.status !== 200) warn.push(`Sitemap ${m} status ${r.status}`); else urls.push(...sitemapLocs(r.body));
  });

  // Steekproef van 15 URL's uit de sitemaps
  const sample = urls.sort(() => Math.random() - 0.5).slice(0, 15);
  let bad = 0;
  await pool(sample, 5, async u => {
    const r = await get(u, { timeout: 20000 });
    if (r.status !== 200) { bad++; warn.push(`${u} → ${r.status || r.error}`); return; }
    const a = analyse(r.body, u);
    if (/noindex/.test(a.robots)) { bad++; warn.push(`${u} staat in de sitemap maar heeft noindex`); }
  });
  if (sample.length && bad / sample.length > 0.3) crit.push(`${bad} van ${sample.length} steekproef-URL's werken niet of staan op noindex`);

  const http = await get(site.url.replace('https://', 'http://') + '/');
  if (!(http.status >= 300 && http.status < 400 && /^https:/.test(http.location || ''))) warn.push('http:// stuurt niet door naar https:// (Cloudflare: Always Use HTTPS)');

  const ads = await get(site.url + '/ads.txt');
  if (ads.status !== 200 || !/pub-\d+/.test(ads.body)) warn.push('ads.txt ontbreekt of bevat geen publisher-ID');

  const news = await newsSilence(site);
  if (news?.silent) warn.push(`Nieuwsstilte: ${news.line}`);

  const md = [
    crit.length ? `**Kritiek:**\n${crit.map(c => `- ${c}`).join('\n')}` : '**Kritiek:** niets gevonden.',
    warn.length ? `**Waarschuwingen:**\n${warn.slice(0, 20).map(c => `- ${c}`).join('\n')}` : '**Waarschuwingen:** geen.',
    `Gecontroleerd: homepage, robots.txt, ${maps.length} sitemaps (${urls.length} URL's), steekproef van ${sample.length} pagina's, http→https, ads.txt.`,
  ].join('\n\n');

  return {
    reportTitle: 'Pulse (elk uur)', report: md, state: false,
    alerts: [...(news?.notify ? [{ title: SILENCE_TITLE, body: news.body }] : []), ...(crit.length ? [{ title: TITLE, body: `Gevonden bij de controle van ${new Date().toISOString().slice(0, 16)} UTC:\n\n${crit.map(c => `- ${c}`).join('\n')}` }] : [])],
    closeAlerts: [...(crit.length ? [] : [{ title: TITLE, body: 'Bij de laatste controle is alles weer in orde. Issue automatisch gesloten.' }]),
      ...(news && !news.silent ? [{ title: SILENCE_TITLE, body: 'Er is weer een nieuw artikel verschenen. Issue automatisch gesloten.' }] : [])],
  };
}
