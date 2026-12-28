// Titeltests met nagebootste Search Console-cijfers: weinig valse winnaars, echte winnaars gevonden, en de winnaar blijft staan (npm test)
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inB, compare, decide, settle, startNext, expectedCtr, RULES } from '../src/lib/titletest.mjs';

// Vaste uitkomsten: dezelfde staan in de rooktest van de site, zodat beide kopieën van inB() gelijk blijven
assert.deepEqual(['/teams/ajax/', '/teams/arsenal/', '/players/lionel-messi/', '/leagues/la-liga/table/', '/football-map/england/', '/teams/académico/'].map(p => +inB('check-1', p)).join(''), '110101');
const many = Array.from({ length: 4000 }, (_, i) => `/teams/club-${i}/`), share = many.filter(p => inB('x', p)).length / 4000;
assert.ok(share > .46 && share < .54, `scheve verdeling ${share}`);
assert.ok(expectedCtr(1) > expectedCtr(1.5) && expectedCtr(9.9) > expectedCtr(15) && expectedCtr(15) > expectedCtr(60));

let s = 7; const rnd = () => ((s = Math.imul(s, 48271) % 2147483647), Math.abs(s) / 2147483647);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const pois = l => { if (l > 30) return Math.max(0, Math.round(l + Math.sqrt(l) * gauss())); const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= rnd(); } while (p > L); return k - 1; };
// Eén test van begin tot eind: scheef verdeelde vertoningen, eigen posities en een eigen aantrekkelijkheid per pagina
function simulate(lift, n = 186) {
  const pages = Array.from({ length: n }, (_, i) => ({ b: i % 2 === 1, w: Math.exp(1.5 * gauss()), pos: 1 + 14 * rnd(), pull: Math.exp(.35 * gauss()), clicks: 0, impressions: 0, expected: 0 }));
  const scale = 60 / pages.reduce((a, p) => a + p.w * expectedCtr(p.pos), 0); // ±60 klikken per week
  let looks = 0;
  for (let week = 1; week <= 26; week++) {
    for (const p of pages) { const imp = pois(p.w * scale); p.impressions += imp; p.expected += imp * expectedCtr(p.pos); p.clicks += Math.min(imp, pois(imp * expectedCtr(p.pos) * p.pull * (p.b ? 1 + lift : 1))); }
    const d = decide(compare(pages, { rounds: 400, seed: week }), { days: week * 7, age: week * 7 + RULES.rampDays, looks });
    looks = d.looks; if (d.action !== 'wait') return d.action;
  }
  return 'wait';
}
const tally = (lift, runs) => { const t = { A: 0, B: 0, tie: 0, wait: 0 }; for (let i = 0; i < runs; i++) t[simulate(lift)]++; return t; };
const same = tally(0, 300), up = tally(.5, 80), down = tally(-.3, 80);
console.log('gelijk', same, '+50%', up, '-30%', down);
assert.ok((same.A + same.B) / 300 < .13, 'te veel valse winnaars');
assert.ok(up.B > 48 && up.A === 0, 'een duidelijk betere titel moet winnen');
assert.ok(down.A > 48 && down.B === 0, 'een duidelijk slechtere titel mag nooit blijven');

// Beslisregels
const r = (a, b, p, lift, tp = 1, tl = lift) => ({ A: { clicks: a, impressions: 1, expected: 1 }, B: { clicks: b, impressions: 1, expected: 1 }, ctrP: p, ctrLift: lift, totalP: tp, totalLift: tl });
assert.equal(decide(r(100, 150, .001, .5), { days: 20, age: 34 }).action, 'wait', 'minstens 28 dagen');
assert.equal(decide(r(50, 90, .001, .5), { days: 60, age: 74 }).action, 'wait', 'te weinig klikken');
assert.equal(decide(r(100, 150, .001, .5), { days: 60, age: 74 }).action, 'B');
assert.equal(decide(r(100, 150, .001, .5), { days: 60, age: 74, looks: 1 }).action, 'wait', 'niet tussentijds gluren');
assert.equal(decide(r(100, 150, .001, .5, .02, -.4), { days: 60, age: 74 }).action, 'wait', 'veto: posities verloren');
assert.equal(decide(r(100, 150, .3, .1), { days: 166, age: 180, looks: 1 }).action, 'tie');
assert.equal(decide(r(0, 0, 1, null), { days: 166, age: 180 }).action, 'wait', 'nieuwe site: doorgaan tot er klikken zijn');

// Winnaar blijft staan, ook als de volgende variant verliest
const T = { champion: null, test: { start: '2027-01-01', salt: 'a', looks: 1, variant: { id: 'v1', titles: ['een'] } }, queue: [{ id: 'v2', titles: ['twee'] }], history: [] };
settle(T, 'B', r(100, 150, .001, .5), '2027-03-01'); assert.equal(T.champion.id, 'v1'); assert.equal(T.settled[0].group, 'A');
startNext('x', T, many.map((path, i) => ({ path, impressions: i % 9 })), '2027-03-01'); assert.equal(T.test.variant.id, 'v2'); assert.equal(T.queue.length, 0);
settle(T, 'A', r(150, 100, .001, -.4), '2027-05-01'); assert.equal(T.champion.id, 'v1'); assert.equal(T.test, null); assert.equal(startNext('x', T, [], '2027-05-01'), null);

// De hele job, met een nagebootste Search Console
const dir = mkdtempSync(join(tmpdir(), 'titles-')); process.env.LOCAL_STATE_DIR = dir;
const site = { url: 'https://x.org', gscProperty: 'x', files: { titleTests: 'a/title-tests.json', titleReport: 'seo/TITELTESTS.md' } };
writeFileSync(join(dir, 'titleTests.json'), JSON.stringify({ types: { team: { label: 'Clubs', match: '^/teams/[^/]+/$', champion: null, test: { start: '2027-01-01', salt: 'a', looks: 0, variant: { id: 'v1', idea: 'i', titles: ['een'] } }, queue: [{ id: 'v2', idea: 'j', titles: ['twee'] }], history: [] } } }));
writeFileSync(join(dir, 'overrides.json'), JSON.stringify({ '/teams/club-0/': { title: 'vast' } }));
const { default: job } = await import('../src/jobs/titles.mjs');
// In de aanloop (10 januari) krijgt alleen A klikken; die dag mag niet meetellen. Daarna doet B het 60% beter.
let asked; const fetchRows = async (_, q) => ((asked = q), many.slice(0, 100).flatMap(p => [['2027-01-10', 0, 50], ['2027-02-01', 10, 6]].map(([date, b, a]) => (
  { page: `https://x.org${p}`, date, position: 3, impressions: 60, clicks: inB('a', p) ? b : a }))));
let out = await job({ site, state: {}, now: Date.parse('2027-01-20T09:00Z'), fetchRows });
assert.equal(out.files['a/title-tests.json'], undefined, 'te vroeg: niets wijzigen');
out = await job({ site, state: {}, now: Date.parse('2027-02-20T09:00Z'), fetchRows });
const c = JSON.parse(out.files['a/title-tests.json']).types.team;
assert.equal(asked.startDate, '2027-01-15'); assert.equal(c.champion.id, 'v1', 'aanloopdagen tellen niet mee'); assert.equal(c.test.variant.id, 'v2'); assert.equal(c.test.start, '2027-02-20');
assert.match(out.files['seo/TITELTESTS.md'], /Winnaars die blijven staan\n\n- \*\*Clubs:\*\* `een`/); assert.equal(out.alerts.length, 1);
assert.deepEqual(await job({ site: { files: {} }, state: {} }), { state: false }, 'site zonder titeltests');

const { proof } = await import('../src/jobs/opportunities.mjs'); // na LOCAL_STATE_DIR, die bij het laden wordt gelezen
// Losse titels (job opportunities): alleen houden bij bewijs
const base = { impressions: 2000, position: 4, clicks: 40 };
assert.equal(proof(base, { ...base, clicks: 80 }), 'better'); assert.equal(proof(base, { ...base, clicks: 15 }), 'worse'); assert.equal(proof(base, { ...base, clicks: 46 }), 'unknown'); assert.equal(proof(base, undefined), 'unknown');
console.log('Titeltests: alle tests geslaagd');
