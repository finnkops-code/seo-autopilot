// Maandag: één overzicht per week als GitHub-issue (GitHub mailt Finn), zonder tokens.
// Search Console 7 dagen vs. de 7 dagen ervoor, stijgers en dalers, AI-zoekverkeer (ChatGPT, Perplexity, Gemini,
// Copilot, Claude) uit GA4, wat de autopilot deed (tests, uitbreidingen, nieuwe pagina's, links) en de AdSense-drempel.
import { gsc, ga4, hasGoogle } from '../lib/google.mjs';
import { get } from '../lib/http.mjs';
import { sitemapLocs } from '../lib/html.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const daysSince = d => (Date.now() - new Date(d).getTime()) / 864e5;
const pct = (a, b) => (b ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}%` : (a ? 'nieuw' : '–'));
const AI = /chatgpt|openai|perplexity|gemini\.google|bard|copilot|claude\.ai|anthropic|you\.com|phind|deepseek|meta\.ai/i;

export default async function weekly({ site, state }) {
  if (!hasGoogle()) return { reportTitle: 'Weekoverzicht', report: 'Overgeslagen: geen Google-toegang.', state: false };
  const pathOf = u => new URL(u).pathname;
  const [cur, prev] = await Promise.all([
    gsc(site.gscProperty, { dimensions: ['page'], days: 7 }),
    gsc(site.gscProperty, { dimensions: ['page'], days: 7, endOffset: 9 }),
  ]);
  const sum = rows => rows.reduce((a, r) => ({ c: a.c + r.clicks, i: a.i + r.impressions }), { c: 0, i: 0 });
  const S = sum(cur), P = sum(prev);
  const prevBy = Object.fromEntries(prev.map(r => [pathOf(r.page), r]));
  const moves = cur.map(r => ({ p: pathOf(r.page), c: r.clicks, i: r.impressions, d: r.impressions - (prevBy[pathOf(r.page)]?.impressions || 0), pos: r.position }));
  const up = [...moves].sort((a, b) => b.d - a.d).slice(0, 5);
  const curSet = new Set(moves.map(m => m.p));
  const down = Object.entries(prevBy).map(([p, r]) => ({ p, d: (moves.find(m => m.p === p)?.i || 0) - r.impressions })).sort((a, b) => a.d - b.d).slice(0, 5);

  // AI-zoekverkeer (alle kanalen, op bron)
  let ai = [], aiPages = [], aiErr = '';
  try {
    const src = await ga4(site.ga4Property, { dimensions: ['sessionSource'], metrics: ['sessions', 'engagedSessions'], days: 7, channel: null, limit: 500 });
    ai = src.filter(r => AI.test(r.sessionSource));
    const lp = await ga4(site.ga4Property, { dimensions: ['sessionSource', 'landingPage'], metrics: ['sessions'], days: 28, channel: null, limit: 2000 });
    const agg = {};
    for (const r of lp.filter(r => AI.test(r.sessionSource))) agg[r.landingPage] = (agg[r.landingPage] || 0) + r.sessions;
    aiPages = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 8);
    state.aiPages = Object.fromEntries(aiPages);
  } catch (e) { aiErr = e.message.slice(0, 120); }

  // Google Discover & News: de 8 nieuwste artikelen nalopen op de vereisten
  const disc = [];
  try {
    const ns = await get(site.url + '/news-sitemap.xml', { redirect: 'follow' });
    const arts = (ns.ok ? sitemapLocs(ns.body) : []).slice(0, 8);
    for (const u of arts) {
      const r = await get(u, { redirect: 'follow' }); if (!r.ok) { disc.push(`${pathOf(u)}: HTTP ${r.status}`); continue; }
      const h = String(r.body); const miss = [];
      if (!/max-image-preview:large/i.test(h)) miss.push('max-image-preview:large');
      const w = +(h.match(/property=["']og:image:width["'][^>]*content=["'](\d+)/i) || h.match(/content=["'](\d+)["'][^>]*property=["']og:image:width/i) || [])[1] || 0;
      if (!/property=["']og:image["']/i.test(h)) miss.push('og:image'); else if (w && w < 1200) miss.push(`afbeelding ${w}px (<1200)`);
      if (!/"@type":\s*"(NewsArticle|Article)"/.test(h)) miss.push('NewsArticle-schema');
      if (!/"author"/.test(h)) miss.push('auteur');
      if (!/"dateModified"/.test(h)) miss.push('dateModified');
      if (miss.length) disc.push(`${pathOf(u)}: ${miss.join(', ')}`);
    }
    state.discover = { date: today(), checked: arts.length, issues: disc.length };
  } catch (e) { disc.push('controle mislukt: ' + e.message.slice(0, 80)); }

  // Wat de autopilot deed in 7 dagen
  const exps = Object.entries(state.experiments || {});
  const newTests = exps.filter(([, e]) => daysSince(e.start) <= 7).length;
  const decided = exps.filter(([, e]) => e.end && daysSince(e.end) <= 7);
  const ref = Object.entries(state.refresh || {});
  const links = Object.values(state.cannib || {}).filter(d => daysSince(d) <= 7).length + Object.values(state.boost || {}).filter(d => daysSince(d) <= 7).length;
  const newPages = Object.values(state.seen || {}).filter(d => daysSince(d) <= 7).length;
  const clicks28 = (state.history || []).filter(h => h.job === 'opportunities').at(-1)?.clicks28 ?? '?';
  const aiSessions = ai.reduce((a, r) => a + r.sessions, 0);
  (state.weekly ||= []).push({ date: today(), clicks: S.c, impressions: S.i, ai: aiSessions });
  state.weekly = state.weekly.slice(-104);

  const body = [
    `## Search Console (7 dagen t/m ${new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10)})`,
    `| | Deze week | Vorige week | Verschil |\n|---|---|---|---|\n| Klikken | ${S.c} | ${P.c} | ${pct(S.c, P.c)} |\n| Vertoningen | ${S.i} | ${P.i} | ${pct(S.i, P.i)} |\n| Pagina's met vertoningen | ${cur.length} | ${prev.length} | ${pct(cur.length, prev.length)} |`,
    `**Stijgers (vertoningen):**\n${up.map(m => `- ${m.p}: +${m.d} (${m.i} vert., pos ${m.pos.toFixed(1)})`).join('\n') || '- geen'}`,
    `**Dalers:**\n${down.filter(m => m.d < 0).map(m => `- ${m.p}: ${m.d}`).join('\n') || '- geen'}`,
    `## AI-zoekverkeer (GA4)`,
    aiErr ? `Fout bij ophalen: ${aiErr}` : `Deze week **${aiSessions}** sessies uit AI-assistenten${ai.length ? ': ' + ai.map(r => `${r.sessionSource} ${r.sessions}`).join(', ') : ''}.${aiPages.length ? `\n\nPagina's die AI-assistenten het vaakst doorsturen (28 dagen):\n${aiPages.map(([p, n]) => `- ${p}: ${n}`).join('\n')}` : ''}`,
    `## Wat de autopilot deed`,
    `- Title-tests: ${newTests} gestart, ${decided.length} afgerond${decided.length ? ` (${decided.map(([p, e]) => `${p}: ${e.status}`).join(', ')})` : ''}`,
    `- Content-uitbreidingen lopend: ${ref.filter(([, e]) => e.status === 'running').length}, behouden: ${ref.filter(([, e]) => e.status === 'kept').length}, teruggedraaid: ${ref.filter(([, e]) => e.status === 'reverted').length}`,
    `- Nieuwe pagina's in de sitemap: ${newPages}`,
    `- Extra interne links (indexatie en kannibalisatie): ${links}`,
    `## Google Discover & News`,
    state.discover?.checked ? (disc.length ? `Van de ${state.discover.checked} nieuwste artikelen missen er ${disc.length} iets:\n${disc.map(d => `- ${d}`).join('\n')}` : `Alle ${state.discover.checked} nieuwste artikelen voldoen (grote afbeelding, max-image-preview:large, NewsArticle, auteur, dateModified).`) : disc.join('; '),
    `## AdSense`,
    `Organische klikken laatste 28 dagen: **${clicks28}** van de 1.000 die nodig zijn om opnieuw in te dienen.`,
    `\nVolledig rapport: seo/REPORT.md in wgn-site.`,
  ].join('\n\n');
  const md = `Weekoverzicht verstuurd als issue. Klikken ${S.c} (${pct(S.c, P.c)}), vertoningen ${S.i} (${pct(S.i, P.i)}), AI-sessies ${aiSessions}.`;
  return { reportTitle: 'Weekoverzicht (maandag)', report: md, alerts: [{ title: `Weekoverzicht SEO ${today()}`, body }], forceCommit: true, summary: 'weekoverzicht' };
}
