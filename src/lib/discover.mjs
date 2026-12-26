// Google Discover & News: nieuwste artikelen nalopen op de vereisten (grote afbeelding ≥1200px, max-image-preview:large,
// NewsArticle-schema, auteur, dateModified) en de koplengte. Gebruikt door weekly (overzicht) en trends (dagelijks, met melding).
import { get } from './http.mjs';
import { sitemapLocs, decode } from './html.mjs';

export async function discoverCheck(site, n = 8) {
  const pathOf = u => new URL(u).pathname;
  const ns = await get(site.url + '/news-sitemap.xml', { redirect: 'follow' });
  const arts = (ns.ok ? sitemapLocs(ns.body) : []).slice(0, n);
  const issues = {};
  for (const u of arts) {
    const r = await get(u, { redirect: 'follow' }); if (!r.ok) { issues[pathOf(u)] = [`HTTP ${r.status}`]; continue; }
    const h = String(r.body); const miss = [];
    if (!/max-image-preview:large/i.test(h)) miss.push('max-image-preview:large');
    const w = +(h.match(/property=["']og:image:width["'][^>]*content=["'](\d+)/i) || h.match(/content=["'](\d+)["'][^>]*property=["']og:image:width/i) || [])[1] || 0;
    if (!/property=["']og:image["']/i.test(h)) miss.push('og:image'); else if (w && w < 1200) miss.push(`afbeelding ${w}px breed (Discover wil ≥1200)`);
    if (!/"@type":\s*"(NewsArticle|Article)"/.test(h)) miss.push('NewsArticle-schema');
    if (!/"author"/.test(h)) miss.push('auteur');
    if (!/"dateModified"/.test(h)) miss.push('dateModified');
    const h1 = decode((h.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1]?.replace(/<[^>]+>/g, '').trim() || '');
    if (h1 && h1.length > 110) miss.push(`kop ${h1.length} tekens (Discover kapt lange koppen af)`);
    if (miss.length) issues[pathOf(u)] = miss;
  }
  return { checked: arts.length, issues };
}
