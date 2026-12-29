// Handmatig: ruwe diagnosecijfers (Search Console per dag/pagina/zoekopdracht, inspectie, GA4) naar seo/diag.json in de
// privé site-repo. Geen cijfers in de log, want deze repo is openbaar.
import { gsc, inspect, ga4 } from '../lib/google.mjs';
import { get } from '../lib/http.mjs';
import { sitemapLocs } from '../lib/html.mjs';

const day = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
const attempt = async f => { try { return await f(); } catch (e) { return { error: String(e.message).slice(0, 200) }; } };
export default async function diag({ site }) {
  const P = site.gscProperty, range = { startDate: day(45), endDate: day(0), dataState: 'all' };
  const strip = rows => rows.map(r => [r.date, new URL(r.page).pathname, r.clicks, r.impressions, +r.position.toFixed(1)]);
  const out = { made: new Date().toISOString() };
  out.daily = await attempt(() => gsc(P, { dimensions: ['date'], ...range }));
  out.dailyPages = await attempt(async () => strip(await gsc(P, { dimensions: ['date', 'page'], rowLimit: 100000, ...range })));
  out.dailyCountry = await attempt(() => gsc(P, { dimensions: ['date', 'country'], ...range }));
  out.dailyQueries = await attempt(() => gsc(P, { dimensions: ['date', 'query'], rowLimit: 100000, ...range }));
  out.ga4 = await attempt(() => ga4(site.ga4Property, { dimensions: ['date', 'sessionSourceMedium'], metrics: ['sessions'], days: 45, limit: 5000, channel: null }));
  out.ga4Pages = await attempt(() => ga4(site.ga4Property, { dimensions: ['landingPage', 'sessionSourceMedium'], metrics: ['sessions', 'engagementRate'], days: 28, limit: 3000, channel: null }));
  // Inspectie: alle pagina's uit de sitemap (max. 600; Google staat 2000 per dag toe)
  const urls = [];
  for (const m of sitemapLocs((await get(site.sitemap)).body)) urls.push(...sitemapLocs((await get(m)).body));
  urls.length = Math.min(urls.length, 600);
  out.inspect = [];
  for (let i = 0; i < urls.length; i += 8)
    out.inspect.push(...await Promise.all(urls.slice(i, i + 8).map(u => attempt(() => inspect(P, u)))));
  return { files: { 'seo/diag.json': JSON.stringify(out) }, state: false, summary: 'diagnosecijfers' };
}
