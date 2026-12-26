// Dagelijks 05:47 UTC (vóór de Europese ochtend): kansen voor de nieuwsdesk, zonder tokens.
// 1. Google Trends (gratis RSS, VS, VK, Ierland, Australië, Canada, Zuid-Afrika): trending zoekopdrachten die over golf
//    gaan (golftermen of een speler met een profiel op de site).
// 2. Nieuwsgaten: golfnieuws van de laatste 36 uur bij concurrenten (hun news-sitemaps) over spelers of onderwerpen
//    die in onze eigen artikelen van de laatste 72 uur niet voorkomen.
// Uitvoer: seo/news-desk.md in wgn-site; bij een golftrend ook een melding (mail) zodat de nieuwsdesk er snel op zit.
import { get } from '../lib/http.mjs';
import { readJson } from '../lib/repo.mjs';
import { decode } from '../lib/html.mjs';
import { discoverCheck } from '../lib/discover.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const GOLF = /\b(golf|pga|lpga|liv golf|dp world tour|ryder cup|solheim|masters|open championship|u\.s\. open|the open|korn ferry|tee times?|leaderboard|birdie|hole[- ]in[- ]one|caddie)\b/i;
const GEOS = ['US', 'GB', 'IE', 'AU', 'CA', 'ZA'];
const NEWS_MAPS = [
  ['Golf Monthly', 'https://www.golfmonthly.com/sitemap-news.xml'], ['Golf.com', 'https://golf.com/news-sitemap.xml'],
  ["Today's Golfer", 'https://www.todays-golfer.com/sitemap-news.xml'], ['National Club Golfer', 'https://www.nationalclubgolfer.com/news-sitemap.xml'],
  ['Golf Digest', 'https://www.golfdigest.com/sitemap-news.xml'], ['Golfweek', 'https://golfweek.usatoday.com/news-sitemap.xml'],
  ['Bunkered', 'https://www.bunkered.co.uk/sitemap-news.xml'], ['Golf Channel', 'https://www.golfchannel.com/sitemap-news.xml'],
];
const tag = (xml, t) => [...xml.matchAll(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'gi'))].map(m => decode(m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()));

export default async function trends({ site, state }) {
  const title = 'Nieuwsdesk: golftrends en nieuwsgaten (dagelijks)';
  const players = Object.values(await readJson(site.repo, 'src/data/players/players.json', {}, site.branch)).filter(p => p.active !== false);
  const names = players.map(p => p.name).filter(n => n.includes(' '));
  const nameIn = t => names.filter(n => t.toLowerCase().includes(n.toLowerCase()));

  // 1. Google Trends
  const hits = []; const trendStatus = [];
  for (const geo of GEOS) {
    const r = await get(`https://trends.google.com/trending/rss?geo=${geo}`, { redirect: 'follow' }).catch(e => ({ status: e.message.slice(0, 40) }));
    trendStatus.push(`${geo}:${r?.ok ? (String(r.body).match(/<item>/gi) || []).length : r?.status}`);
    if (!r?.ok) continue;
    for (const item of String(r.body).split(/<item>/i).slice(1)) {
      const q = tag(item, 'title')[0] || '';
      const news = tag(item, 'ht:news_item_title');
      const traffic = tag(item, 'ht:approx_traffic')[0] || '';
      const text = [q, ...news].join(' | ');
      const who = nameIn(text);
      if (!GOLF.test(text) && !who.length) continue;
      hits.push({ q, geo, traffic, news: news.slice(0, 2), who, url: tag(item, 'ht:news_item_url')[0] || '' });
    }
  }
  const trendKey = h => h.q.toLowerCase();
  state.trends ||= { seen: {} };
  const fresh = hits.filter(h => !state.trends.seen[trendKey(h)]);
  for (const h of hits) state.trends.seen[trendKey(h)] = today();
  for (const [k, d] of Object.entries(state.trends.seen)) if ((Date.now() - new Date(d)) / 864e5 > 14) delete state.trends.seen[k];

  // 2. Nieuwsgaten t.o.v. onze eigen artikelen
  const ours = await get(site.url + '/news-sitemap.xml', { redirect: 'follow' }).catch(() => null);
  const ourText = ours?.ok ? tag(ours.body, 'news:title').join(' ').toLowerCase() : '';
  const since = Date.now() - 36 * 3600e3;
  const gaps = []; const reached = [];
  // News-sitemap per bron zoeken: eerst robots.txt (adres verandert soms), anders het standaardadres
  const findMap = async url => {
    const origin = new URL(url).origin;
    const rb = await get(origin + '/robots.txt', { redirect: 'follow', timeout: 15000 }).catch(() => null);
    const listed = rb?.ok ? [...String(rb.body).matchAll(/^sitemap:\s*(\S+)/gim)].map(m => m[1]) : [];
    for (const u of [...listed.filter(u => /news/i.test(u)), url]) {
      const r = await get(u, { redirect: 'follow', timeout: 20000 }).catch(() => null);
      if (r?.ok && /<url>/i.test(r.body)) return r;
      if (r?.ok && /<sitemap>/i.test(r.body)) { const child = tag(r.body, 'loc')[0]; const c = child && await get(child, { redirect: 'follow', timeout: 20000 }).catch(() => null); if (c?.ok) return c; }
    }
    return null;
  };
  for (const [name, url] of NEWS_MAPS) {
    const r = await findMap(url);
    if (!r) continue;
    reached.push(name);
    for (const u of String(r.body).split(/<url>/i).slice(1)) {
      const t = tag(u, 'news:title')[0]; const d = tag(u, 'news:publication_date')[0]; const loc = tag(u, 'loc')[0];
      if (!t || (d && new Date(d).getTime() < since)) continue;
      const who = nameIn(t);
      if (!who.length && !GOLF.test(t)) continue;
      const missing = who.filter(n => !ourText.includes(n.toLowerCase()));
      if (who.length && !missing.length) continue; // die spelers hebben we zelf al gecoverd
      gaps.push({ source: name, title: t, who: missing.length ? missing : who, url: loc });
    }
  }
  // Per speler groeperen: hoe meer bronnen, hoe groter het verhaal
  const byWho = {};
  for (const g of gaps) for (const n of (g.who.length ? g.who : ['(algemeen)'])) (byWho[n] ||= []).push(g);
  const ranked = Object.entries(byWho).filter(([n]) => n !== '(algemeen)').sort((a, b) => new Set(b[1].map(x => x.source)).size - new Set(a[1].map(x => x.source)).size).slice(0, 12);

  const md = [
    `# Nieuwsdesk ${today()}`,
    `Automatisch gemaakt door de SEO-autopilot (job trends). Bronnen: Google Trends (${GEOS.join(', ')}) en de news-sitemaps van ${reached.length ? reached.join(', ') : 'geen bereikbare concurrent'}.`,
    `## Trending golfzoekopdrachten`,
    hits.length ? hits.map(h => `- **${h.q}** (${h.geo}${h.traffic ? `, ${h.traffic}` : ''})${h.who.length ? ` · speler: ${h.who.join(', ')}` : ''}${h.news[0] ? ` · in het nieuws: ${h.news[0]}` : ''}`).join('\n') : '- Geen golfonderwerp in de trends vandaag.',
    `## Spelers in het nieuws die wij nog niet hebben (laatste 36 uur)`,
    ranked.length ? ranked.map(([n, arr]) => `- **${n}** (${new Set(arr.map(x => x.source)).size} bron(nen)): ${arr.slice(0, 2).map(x => `"${x.title}" (${x.source})`).join('; ')}`).join('\n') : '- Geen gaten gevonden.',
  ].join('\n\n') + '\n';

  // Discover-check van de nieuwste artikelen; melding alleen voor artikelen die nog niet eerder gemeld zijn
  let disc = { checked: 0, issues: {} };
  try { disc = await discoverCheck(site, 10); } catch {}
  state.trends.discoverSeen ||= {};
  const newDisc = Object.entries(disc.issues).filter(([p]) => !state.trends.discoverSeen[p]);
  for (const [p] of newDisc) state.trends.discoverSeen[p] = today();
  for (const [p, d] of Object.entries(state.trends.discoverSeen)) if ((Date.now() - new Date(d)) / 864e5 > 30) delete state.trends.discoverSeen[p];
  const alerts = fresh.length ? [{ title: `Golftrend ${today()}: ${fresh.slice(0, 3).map(h => h.q).join(', ')}`,
    body: `Trending in Google:\n\n${fresh.map(h => `- **${h.q}** (${h.geo}${h.traffic ? `, ${h.traffic}` : ''})${h.news[0] ? `: ${h.news[0]}` : ''}${h.url ? ` (${h.url})` : ''}`).join('\n')}\n\nSnel een artikel hierover vergroot de kans op Top Stories. Volledig overzicht: seo/news-desk.md in wgn-site.` }] : [];
  if (newDisc.length) alerts.push({ title: `Discover: ${newDisc.length} nieuw artikel(en) missen iets (${today()})`, body: `Deze artikelen voldoen niet aan de eisen voor Google Discover:\n\n${newDisc.map(([p, m]) => `- ${site.url}${p}: ${m.join(', ')}`).join('\n')}\n\nMeestal is dit een te kleine uitgelichte afbeelding in WordPress (minimaal 1200px breed nodig).` });
  const report = `Discover-check: ${disc.checked} nieuwste artikelen, ${Object.keys(disc.issues).length} met een probleem${Object.keys(disc.issues).length ? ` (${Object.entries(disc.issues).map(([p, m]) => `${p}: ${m.join(', ')}`).join('; ')})` : ''}. Trends-feeds (items per land): ${trendStatus.join(', ')}. ${hits.length} golftrend(s) (${fresh.length} nieuw), ${ranked.length} speler(s) in het nieuws die wij nog niet hebben. Overzicht: seo/news-desk.md.${reached.length < NEWS_MAPS.length ? ` News-sitemaps niet bereikbaar: ${NEWS_MAPS.filter(([n]) => !reached.includes(n)).map(([n]) => n).join(', ')}.` : ''}`;
  return { reportTitle: title, report, files: { [site.files.newsDesk]: md }, alerts, forceCommit: true, summary: `${hits.length} trends, ${ranked.length} gaten` };
}
