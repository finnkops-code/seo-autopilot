// Snelle zelftest van de HTML-analyse en de titlecontrole (npm test)
import assert from 'node:assert/strict';
import { analyse, sitemapLocs } from '../src/lib/html.mjs';
import { valid } from '../src/jobs/audit.mjs';
import { upsertSection } from '../src/lib/state.mjs';

const html = `<!doctype html><html lang="en-US"><head><title>Out of Bounds &amp; Lost Ball | Golf</title>
<meta name="description" content="What to do.">
<meta name="robots" content="index, follow"><link rel="canonical" href="https://x.org/a/">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Article"},{"@type":"FAQPage"}]}</script></head>
<body><h1>Out of bounds</h1><a href="/b/">B</a><a href="https://x.org/c/#top">C</a><a href="mailto:a@b">m</a><img src="a.jpg"><img src="b.jpg" alt="" width="1" height="1"></body></html>`;
const a = analyse(html, 'https://x.org/a/');
assert.equal(a.title, 'Out of Bounds & Lost Ball | Golf');
assert.equal(a.description, 'What to do.');
assert.equal(a.canonical, 'https://x.org/a/');
assert.deepEqual(a.h1, ['Out of bounds']);
assert.deepEqual(a.links.map(l => l.href), ['https://x.org/b/', 'https://x.org/c/']);
assert.equal(a.imgs.filter(i => i.alt === null).length, 1);
assert.deepEqual(a.ldTypes, ['Article', 'FAQPage']);
assert.deepEqual(sitemapLocs('<urlset><url><loc>https://x.org/a/</loc></url><url><loc> https://x.org/b/ </loc></url></urlset>'), ['https://x.org/a/', 'https://x.org/b/']);

const page = { title: 'Golf Rules 2026', description: '', h1: ['Rules of golf'] };
assert.equal(valid({ title: 'Rules of Golf Explained Simply for 2026', description: 'x'.repeat(130) }, page), true);
assert.equal(valid({ title: 'Rules of Golf: 15 Things to Know in 2026', description: 'x'.repeat(130) }, page), false, 'verzonnen getal');
assert.equal(valid({ title: 'Short', description: 'x'.repeat(130) }, page), false);

let r = upsertSection('', 'audit', 'A1');
r = upsertSection(r, 'pulse', 'P1');
r = upsertSection(r, 'audit', 'A2');
assert.ok(r.includes('A2') && !r.includes('A1') && r.includes('P1'));
console.log('Alle tests geslaagd');
