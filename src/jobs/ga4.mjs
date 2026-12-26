// Wekelijks: GA4 (alleen organisch verkeer). Welke landingspagina's trekken bezoekers, en waar haken ze snel af?
// Sterke pagina's worden bron voor interne links naar zwakke pagina's in dezelfde sectie (via links.json).
import { ga4, hasGoogle } from '../lib/google.mjs';
import { loadJsonFile } from '../lib/state.mjs';

const today = () => new Date().toISOString().slice(0, 10);

export default async function ga4Job({ site, state }) {
  if (!hasGoogle()) return { reportTitle: 'GA4 organisch (wekelijks)', report: 'Overgeslagen: secret GOOGLE_SA_JSON ontbreekt.', state: false };
  if (!site.ga4Property) return { reportTitle: 'GA4 organisch (wekelijks)', report: 'Overgeslagen: nog geen GA4-property ingesteld in sites.json.', state: false };
  const rows = await ga4(site.ga4Property, { dimensions: ['landingPage'], metrics: ['sessions', 'engagementRate', 'averageSessionDuration', 'screenPageViewsPerSession'], days: 28 });
  const pages = rows.filter(r => r.landingPage && r.landingPage !== '(not set)');
  const total = pages.reduce((a, r) => a + r.sessions, 0);
  const weak = pages.filter(r => r.sessions >= 20 && r.engagementRate < 0.45).slice(0, 10);
  const strong = pages.filter(r => r.sessions >= 20 && r.engagementRate >= 0.6).slice(0, 10);

  // Sterke pagina's linken door naar de best scorende pagina's in hun sectie die nog weinig bezoek krijgen
  const links = await loadJsonFile(site, 'links', {});
  const titles = state.audit?.pages || {};
  let added = 0; const files = {};
  for (const s of strong) {
    const sec = s.landingPage.split('/').slice(0, 2).join('/') + '/';
    const cands = Object.entries(titles).filter(([p, v]) => p !== s.landingPage && p.startsWith(sec) && v.in <= 2).slice(0, 2);
    for (const [p, v] of cands) {
      const arr = (links[s.landingPage] ||= []);
      if (arr.length >= site.limits.linksPerSource || arr.some(l => l.href === p)) continue;
      arr.push({ href: p, text: v.h || v.t, source: 'ga4-strong-page', date: today() }); added++;
    }
  }
  if (added) files[site.files.links] = JSON.stringify(links, null, 1) + '\n';
  state.ga4 = { date: today(), sessions28: total, top: pages.slice(0, 20).map(r => [r.landingPage, r.sessions]) };

  const t = (list) => `| Landingspagina | Sessies | Engagement | Gem. duur |\n|---|---|---|---|\n${list.map(r => `| ${r.landingPage} | ${r.sessions} | ${Math.round(r.engagementRate * 100)}% | ${Math.round(r.averageSessionDuration)} s |`).join('\n')}`;
  const md = [
    `Organische sessies laatste 28 dagen: **${total}** over ${pages.length} landingspagina's.`,
    `**Top 15:**\n${t(pages.slice(0, 15))}`,
    weak.length ? `**Lage betrokkenheid (onder 45%) — inhoud of zoekintentie verbeteren:**\n${t(weak)}` : '**Lage betrokkenheid:** geen pagina\'s boven de drempel.',
    added ? `**Automatisch:** ${added} interne links vanaf sterke pagina's naar pagina's met weinig inkomende links.` : '',
  ].filter(Boolean).join('\n\n');
  return { reportTitle: 'GA4 organisch (wekelijks)', report: md, files, forceCommit: true, summary: `${total} organische sessies` };
}
