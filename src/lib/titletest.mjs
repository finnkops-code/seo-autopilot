// Rekenwerk voor de titeltests (job titles): groepen, statistiek en beslisregels. Geen netwerk, dus los te testen (test/titletest.test.mjs).

// MOET gelijk blijven aan inB() in de site-repo (src/lib/title-tests.js), anders worden de verkeerde groepen vergeleken.
export function inB(salt, path) {
  let h = 0x811c9dc5;
  for (const c of `${salt}|${path}`) h = Math.imul(h ^ c.codePointAt(0), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) & 1) === 1;
}

export const RULES = {
  rampDays: 14,                    // Google moet de nieuwe titels eerst ophalen: deze dagen tellen niet mee
  minDays: 28,                     // minstens vier hele weken meten
  looks: [200, 400, 800, 1600],    // alleen bij deze aantallen klikken (A + B) wordt er beslist; dagelijks gluren geeft valse winnaars
  alpha: 0.025,                    // per meetmoment; over vier momenten samen hooguit 10% kans op een toevalstreffer
  maxDays: 180,                    // daarna is er geen verschil dat ertoe doet
  giveUpDays: 365,                 // ook met te weinig klikken een keer stoppen
};

// Ruwe CTR per positie. Alleen de verhouding tussen A en B telt, dus een fout in de curve raakt beide groepen even hard.
const CURVE = [0, .28, .15, .10, .07, .05, .04, .03, .025, .02, .018];
export const expectedCtr = pos => {
  const p = Math.max(1, pos);
  if (p >= 10) return CURVE[10] * (10 / p) ** 1.5;
  const i = Math.floor(p);
  return CURVE[i] + (CURVE[i + 1] - CURVE[i]) * (p - i);
};

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// pages: [{ b, clicks, impressions, expected }], één per pagina (ook pagina's zonder vertoningen).
// ctr = klikken gedeeld door de klikken die bij de posities horen; total = klikken per pagina (vangt een titel die posities kost).
// De p-waarden komen uit een permutatietoets op pagina's: een paar populaire pagina's in één groep telt dan niet als bewijs.
export function compare(pages, { rounds = 4000, seed = 1 } = {}) {
  const sum = g => pages.filter(p => p.b === g).reduce((a, p) => ({ n: a.n + 1, clicks: a.clicks + p.clicks, impressions: a.impressions + p.impressions, expected: a.expected + p.expected }), { n: 0, clicks: 0, impressions: 0, expected: 0 });
  const A = sum(false), B = sum(true), n = pages.length, all = { c: A.clicks + B.clicks, e: A.expected + B.expected };
  if (!A.expected || !B.expected || !all.c) return { A, B, ctrLift: null, ctrP: 1, totalLift: null, totalP: 1 };
  const stat = (c, e) => Math.log((c + .5) / Math.max(1e-9, e)) - Math.log((all.c - c + .5) / Math.max(1e-9, all.e - e));
  const tot = c => Math.log((c + .5) / B.n) - Math.log((all.c - c + .5) / A.n);
  const s0 = stat(B.clicks, B.expected), t0 = tot(B.clicks);
  const C = Float64Array.from(pages, p => p.clicks), E = Float64Array.from(pages, p => p.expected), idx = Int32Array.from(pages, (_, i) => i), rand = rng(seed);
  let hs = 0, ht = 0;
  for (let r = 0; r < rounds; r++) {
    let c = 0, e = 0;
    for (let i = 0; i < B.n; i++) { const j = i + Math.floor(rand() * (n - i)), k = idx[j]; idx[j] = idx[i]; idx[i] = k; c += C[k]; e += E[k]; }
    if (Math.abs(stat(c, e)) >= Math.abs(s0) - 1e-12) hs++;
    if (Math.abs(tot(c)) >= Math.abs(t0) - 1e-12) ht++;
  }
  return { A, B, ctrLift: Math.exp(s0) - 1, ctrP: (hs + 1) / (rounds + 1), totalLift: Math.exp(t0) - 1, totalP: (ht + 1) / (rounds + 1) };
}

// Uitkomst: { action: 'wait' | 'B' | 'A' | 'tie', looks, reason }. Alleen een bewezen winnaar vervangt de huidige titel.
export function decide(r, { days, age, looks = 0 }, R = RULES) {
  const clicks = r.A.clicks + r.B.clicks, reached = R.looks.filter(x => clicks >= x).length;
  const timeUp = age >= R.maxDays && reached > 0, wait = reason => ({ action: 'wait', looks, reason });
  if (age >= R.giveUpDays && !reached) return { action: 'tie', looks, reason: `na ${R.giveUpDays} dagen nog geen ${R.looks[0]} klikken` };
  if (days < R.minDays) return wait(`nog ${R.minDays - days} dagen meten`);
  if (reached <= looks && !timeUp) return wait(`volgende meetmoment bij ${R.looks[looks]} klikken`);
  const done = Math.max(reached, looks);
  // Veto: meer kliks per vertoning maar duidelijk minder bezoekers (of andersom) is geen winst
  const conflict = r.totalP < .1 && Math.sign(r.totalLift) !== Math.sign(r.ctrLift);
  if (r.ctrP < R.alpha && !conflict) return { action: r.ctrLift > 0 ? 'B' : 'A', looks: done, reason: 'duidelijk verschil' };
  if (done >= R.looks.length || timeUp) return { action: 'tie', looks: done, reason: conflict ? 'klikpercentage en bezoekersaantal spreken elkaar tegen' : 'geen aantoonbaar verschil' };
  return { action: 'wait', looks: done, reason: `nog geen duidelijk verschil; volgende meetmoment bij ${R.looks[done]} klikken` };
}

// Verdeling voor een nieuwe test: van 300 mogelijkheden de gelijkste, in aantal pagina's en in vertoningen tot nu toe
export function pickSalt(prefix, pages) {
  const total = pages.reduce((a, p) => a + p.impressions, 0); let best = null;
  for (let i = 1; i <= 300; i++) {
    const salt = `${prefix}-${i}`; let n = 0, imp = 0;
    for (const p of pages) if (inB(salt, p.path)) { n++; imp += p.impressions; }
    const score = Math.abs(n / Math.max(1, pages.length) - .5) + (total ? Math.abs(imp / total - .5) : 0);
    if (!best || score < best.score) best = { salt, score };
  }
  return best.salt;
}

// Test afronden: de winnaar blijft op alle pagina's staan, en de volgende variant uit de wachtrij neemt het tegen hem op
export function settle(T, outcome, r, today) {
  const { variant, start, salt } = T.test, won = outcome === 'B', x = v => (v == null ? null : Math.round(v * 1000) / 1000);
  (T.history ||= []).push({ id: variant.id, idea: variant.idea, titles: variant.titles, against: T.champion?.id || 'original', start, end: today, result: won ? 'won' : outcome === 'A' ? 'lost' : 'tie',
    ctrLift: x(r.ctrLift), p: x(r.ctrP), clicks: [r.A.clicks, r.B.clicks], impressions: [r.A.impressions, r.B.impressions] });
  if (won) T.champion = { ...variant, since: today };
  // Welke groep nu een andere titel krijgt: de site zet daar een verse lastmod op in de sitemap
  T.settled = [{ salt, group: won ? 'A' : 'B', date: today }];
  T.test = null;
}
export function startNext(type, T, pages, today) {
  if (T.test || !T.queue?.length) return null;
  const variant = T.queue.shift();
  T.test = { start: today, salt: pickSalt(variant.id, pages), looks: 0, variant };
  return variant;
}
