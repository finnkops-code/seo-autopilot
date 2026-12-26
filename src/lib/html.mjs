// Lichte HTML-analyse zonder packages: genoeg voor SEO-controles op onze eigen, voorspelbare HTML.
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
export const decode = s => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e] ?? m));
const text = s => decode(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')); return m ? decode(m[2] ?? m[3] ?? m[4]) : null; }
// Attribuut zonder waarde (<img alt>) telt als leeg, niet als ontbrekend
const attrOrEmpty = (tag, name) => attr(tag, name) ?? (new RegExp(`\\s${name}(\\s|/|>|$)`, 'i').test(tag) ? '' : null);
const tags = (html, name) => html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) || [];
const meta = (html, key, val) => { const t = tags(html, 'meta').find(t => (attr(t, key) || '').toLowerCase() === val); return t ? attr(t, 'content') : null; };

export function analyse(html, pageUrl) {
  const head = html.slice(0, html.search(/<body\b/i) > 0 ? html.search(/<body\b/i) : html.length);
  const title = text((head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
  const canonicalTag = tags(head, 'link').find(t => /(^|\s)canonical(\s|$)/i.test(attr(t, 'rel') || ''));
  const body = html.slice(head.length);
  const main = body.replace(/<(script|style|noscript|textarea)[\s\S]*?<\/\1>/gi, '');
  const h1 = (main.match(/<h1\b[\s\S]*?<\/h1>/gi) || []).map(text);
  const links = [];
  for (const t of tags(main, 'a')) {
    const href = attr(t, 'href'); if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) continue;
    try { const u = new URL(href, pageUrl); u.hash = ''; links.push({ href: u.href, rel: (attr(t, 'rel') || '').toLowerCase() }); } catch {}
  }
  const imgs = tags(main, 'img').map(t => ({ src: attr(t, 'src'), alt: attrOrEmpty(t, 'alt'), w: attr(t, 'width'), h: attr(t, 'height') }));
  const ld = []; const ldErrors = [];
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const j = JSON.parse(m[1]); ld.push(...(j['@graph'] || [j])); } catch (e) { ldErrors.push(e.message); }
  }
  return {
    title, description: meta(head, 'name', 'description'), robots: (meta(head, 'name', 'robots') || '').toLowerCase(),
    canonical: canonicalTag ? new URL(attr(canonicalTag, 'href'), pageUrl).href : null,
    lang: attr((html.match(/<html\b[^>]*>/i) || [''])[0], 'lang'),
    h1, links, imgs, ldTypes: ld.map(n => n['@type']).flat().filter(Boolean), ldErrors,
    words: text(main).split(' ').filter(Boolean).length, bytes: Buffer.byteLength(html),
  };
}

export function sitemapLocs(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => decode(m[1]));
}
