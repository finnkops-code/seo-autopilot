// Rekenregels voor de job expert (geen netwerk, geen AI): welke pagina's dalen echt, waar ligt de meeste winst, en werkte een eerdere ingreep?
// De Claude-run in de site-repo (seo/expert/RUN.md) leest alleen de uitkomst.
const EXPECT = [0, .28, .15, .10, .07, .05, .04, .03, .025, .02, .018];
export const ctrAt = pos => (pos > 20 ? .002 : pos > 10 ? .008 : EXPECT[Math.max(1, Math.round(pos))]);
export const daysSince = (d, now = Date.now()) => (now - new Date(d).getTime()) / 864e5;

// Rijen (page, evt. query) optellen per pad; positie gewogen naar vertoningen
export function perPage(rows, base) {
  const out = {};
  for (const r of rows) {
    if (!r.page.startsWith(base + '/')) continue;
    const p = (out[new URL(r.page).pathname] ||= { clicks: 0, impressions: 0, w: 0, queries: [] });
    p.clicks += r.clicks; p.impressions += r.impressions; p.w += r.position * r.impressions;
    if (r.query) p.queries.push(r);
  }
  for (const p of Object.values(out)) { p.position = p.impressions ? p.w / p.impressions : null; delete p.w; p.queries.sort((a, b) => b.impressions - a.impressions); }
  return out;
}

// Dalers met oorzaak. Alleen 'positie' en 'klikpercentage' vragen om werk; 'vraag' is minder zoekvolume (seizoen, afgelopen toernooi).
export function decliners(cur, prev, { minImpr = 100, minClicks = 8, drop = .3 } = {}) {
  const out = [];
  for (const [path, b] of Object.entries(prev)) {
    const a = cur[path] || { clicks: 0, impressions: 0, position: null, queries: [] };
    const lostI = b.impressions >= minImpr && a.impressions < b.impressions * (1 - drop);
    const z = (b.clicks - a.clicks) / Math.sqrt(a.clicks + b.clicks || 1);
    const lostC = b.clicks >= minClicks && a.clicks < b.clicks * (1 - drop) && z > 1.645;
    const slid = b.impressions >= minImpr && a.impressions >= minImpr / 4 && a.position - b.position >= 3;
    if (!lostI && !lostC && !slid) continue;
    const gone = a.impressions < b.impressions * .1;
    const cause = gone ? 'verdwenen' : a.position - b.position >= 1.5 ? 'positie' : a.impressions < b.impressions * (1 - drop) ? 'vraag' : 'klikpercentage';
    const lost = Math.max(b.clicks - a.clicks, (b.impressions - a.impressions) * ctrAt(b.position), slid ? b.impressions * (ctrAt(b.position) - ctrAt(a.position)) : 0);
    out.push({ path, cause, lost, from: b, to: a, queries: (a.queries || []).slice(0, 5).map(q => q.query) });
  }
  return out.sort((x, y) => (x.cause === 'vraag') - (y.cause === 'vraag') || y.lost - x.lost);
}

// Kansen: hoeveel klikken per 28 dagen levert plek 3 op, voor zoekopdrachten waarop de pagina nu op 4-30 staat
export function chances(cur, { minImpr = 10 } = {}) {
  const out = [];
  for (const [path, p] of Object.entries(cur)) {
    const qs = p.queries.filter(q => q.impressions >= minImpr && q.position >= 3.5 && q.position <= 30)
      .map(q => ({ ...q, gain: q.impressions * Math.max(0, ctrAt(3) - Math.max(q.clicks / q.impressions, ctrAt(q.position))) * (q.position <= 12 ? 1 : .4) }))
      .sort((a, b) => b.gain - a.gain);
    const gain = qs.reduce((n, q) => n + q.gain, 0);
    if (gain > 0) out.push({ path, gain, position: p.position, impressions: p.impressions, clicks: p.clicks, queries: qs.slice(0, 6) });
  }
  return out.sort((a, b) => b.gain - a.gain);
}

// Uitkomst van een ingreep, afgezet tegen de ontwikkeling van de hele site (een jonge site groeit vanzelf)
export function verdict(before, after, siteGrowth = 1) {
  if (!after?.impressions && !before?.impressions) return 'geen vertoningen';
  if (!before?.impressions) return after.impressions >= 20 ? 'positief' : 'te weinig data';
  if (before.impressions + (after?.impressions || 0) < 60) return 'te weinig data';
  if (!after?.impressions) return 'negatief';
  const gain = before.position - after.position, rel = after.impressions / before.impressions / Math.max(.2, siteGrowth);
  if (gain >= 1 && rel > .8 || rel >= 1.3 && gain > -1.5) return 'positief';
  if (gain <= -2 || rel < .6 && gain < .5) return 'negatief';
  return 'neutraal';
}
