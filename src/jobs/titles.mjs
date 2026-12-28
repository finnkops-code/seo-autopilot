// Dagelijks: A/B-tests op titles per paginatype (alleen sites met files.titleTests in sites.json).
// De site geeft de helft van de pagina's variant B (src/lib/title-tests.js daar); hier wordt gemeten met Search Console, beslist en
// de volgende test gestart. Een winnaar blijft staan tot een nieuwe variant hem aantoonbaar verslaat. Regels: src/lib/titletest.mjs.
import { gsc, hasGoogle } from '../lib/google.mjs';
import { loadJsonFile } from '../lib/state.mjs';
import { inB, compare, decide, settle, startNext, expectedCtr, RULES } from '../lib/titletest.mjs';

const iso = t => new Date(t).toISOString().slice(0, 10), DAY = 864e5;
const plus = (d, n) => iso(Date.parse(d) + n * DAY), between = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const pct = x => (x == null ? '–' : `${x >= 0 ? '+' : ''}${Math.round(x * 100)}%`);

// now en fetchRows zijn alleen voor de tests in te vullen
export default async function titles({ site, state, now = Date.now(), fetchRows = gsc }) {
  if (!site.files.titleTests) return { state: false };
  if (!hasGoogle() && fetchRows === gsc) throw new Error('Secret GOOGLE_SA_JSON ontbreekt');
  const cfg = await loadJsonFile(site, 'titleTests', null);
  if (!cfg?.types) throw new Error(`${site.files.titleTests} ontbreekt of is geen geldige JSON`);
  const overrides = await loadJsonFile(site, 'overrides', {});
  const today = iso(now), end = plus(today, -2); // Search Console loopt twee dagen achter
  const types = Object.entries(cfg.types).map(([key, T]) => ({ key, T, re: new RegExp(T.match) }));

  // Eén keer ophalen voor alle tests; voor de verdeling van een volgende test zijn minstens 28 dagen nodig
  const startDate = [...types.filter(x => x.T.test).map(x => plus(x.T.test.start, RULES.rampDays)), plus(end, -28)].sort()[0];
  const rows = (await fetchRows(site.gscProperty, { dimensions: ['page', 'date'], startDate, endDate: end, rowLimit: 1e6 }))
    .filter(r => r.page.startsWith(site.url)).map(r => ({ ...r, path: new URL(r.page).pathname }));
  const live = Object.keys(state.audit?.pages || {});

  const news = [], lines = [];
  let changed = false;
  for (const { key, T, re } of types) {
    // Pagina's met een vaste titel uit overrides.json doen niet mee: die krijgen geen variant
    const mine = rows.filter(r => re.test(r.path) && !overrides[r.path]?.title);
    const paths = [...new Set([...live.filter(p => re.test(p) && !overrides[p]?.title), ...mine.map(r => r.path)])];
    const collect = from => {
      const m = new Map(paths.map(p => [p, { path: p, clicks: 0, impressions: 0, expected: 0 }]));
      for (const r of mine) if (r.date >= from) { const p = m.get(r.path); p.clicks += r.clicks; p.impressions += r.impressions; p.expected += r.impressions * expectedCtr(r.position); }
      return [...m.values()];
    };
    let r = null, d = null;
    if (T.test) {
      const from = plus(T.test.start, RULES.rampDays), days = Math.max(0, between(from, end) + 1);
      r = compare(collect(from).map(p => ({ ...p, b: inB(T.test.salt, p.path) })));
      d = decide(r, { days, age: between(T.test.start, today), looks: T.test.looks });
      if (d.action !== 'wait') {
        const { variant } = T.test, old = T.champion?.titles[0] || 'de oorspronkelijke titel';
        settle(T, d.action, r, today); changed = true;
        news.push(`### ${T.label}\n\n${{ B: `**Nieuwe winnaar:** \`${variant.titles[0]}\` staat nu op alle pagina's.`, A: `**De huidige titel wint** en blijft staan (${old}). De variant \`${variant.titles[0]}\` is weg.`, tie: `**Geen winnaar** (${d.reason}). De huidige titel blijft staan (${old}).` }[d.action]}\n\n`
          + `Klikpercentage van de variant, gecorrigeerd voor positie: ${pct(r.ctrLift)} (kans op toeval ${(r.ctrP * 100).toFixed(1)}%). Klikken: ${r.A.clicks} met de huidige titel, ${r.B.clicks} met de variant.`);
      } else if (d.looks !== T.test.looks) { T.test.looks = d.looks; changed = true; }
    }
    const next = startNext(key, T, collect(plus(end, -28)), today);
    if (next) { changed = true; news.push(`${T.label}: nieuwe test gestart met \`${next.titles[0]}\` (${next.idea}).`); }
    lines.push({ T, r: next || !T.test ? null : r, d });
  }

  const files = {};
  if (changed) files[site.files.titleTests] = JSON.stringify(cfg, null, 1) + '\n';
  // Het overzicht wekelijks (maandag) of bij een wijziging; elke dag committen zou elke dag een extra site-build geven
  if (changed || new Date(now).getUTCDay() === 1) files[site.files.titleReport] = overview(lines, today, end);
  console.log(overview(lines, today, end));
  return { files, state: false, summary: news.length ? `${news.length} wijziging(en) in titeltests` : 'titeltests bijgewerkt',
    alerts: news.length ? [{ title: 'Titeltests: uitslagen', body: news.join('\n\n') }] : [] };
}

export function overview(lines, today, end) {
  const cell = s => String(s).replace(/\|/g, '\\|'), code = s => `\`${cell(s)}\``;
  const done = lines.flatMap(({ T }) => (T.history || []).map(h => ({ ...h, label: T.label }))).sort((a, b) => (a.end < b.end ? 1 : -1));
  return [
    '# Titeltests', `_Bijgewerkt op ${today}, met cijfers van Search Console tot en met ${end}. Automatisch gemaakt; zelf een variant toevoegen kan in \`src/data/seo/title-tests.json\` onder \`queue\`._`,
    '## Lopende tests', '| Paginatype | Huidige titel (A) | Variant (B) | Sinds | Klikken A / B | Vertoningen A / B | Verschil in klikpercentage | Stand |\n|---|---|---|---|---|---|---|---|',
  ].join('\n\n') + '\n' + lines.filter(x => x.T.test).map(({ T, r, d }) => `| ${T.label} | ${T.champion ? code(T.champion.titles[0]) : 'oorspronkelijk'} | ${code(T.test.variant.titles[0])} | ${T.test.start} | ${r ? `${r.A.clicks} / ${r.B.clicks}` : '–'} | ${r ? `${r.A.impressions} / ${r.B.impressions}` : '–'} | ${r && r.A.clicks + r.B.clicks >= RULES.looks[0] ? pct(r.ctrLift) : 'te weinig klikken'} | ${r ? d.reason : 'net gestart'} |`).join('\n')
    + `\n\n## Winnaars die blijven staan\n\n${lines.filter(x => x.T.champion).map(({ T }) => `- **${T.label}:** ${code(T.champion.titles[0])}, sinds ${T.champion.since}`).join('\n') || 'Nog geen. Tot er een variant wint, houdt elk paginatype zijn oorspronkelijke titel.'}`
    + `\n\n## Afgeronde tests\n\n${done.map(h => `- ${h.end}, ${h.label}: ${code(h.titles[0])} ${{ won: 'won', lost: 'verloor', tie: 'gaf geen verschil' }[h.result]} (${pct(h.ctrLift)}, ${h.clicks[0]} / ${h.clicks[1]} klikken)`).join('\n') || 'Nog geen.'}`
    + `\n\n## Zonder test\n\n${lines.filter(x => !x.T.test).map(({ T }) => `- ${T.label}: de wachtrij is leeg`).join('\n') || 'Alle paginatypes hebben een lopende test.'}\n`;
}
