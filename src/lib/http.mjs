// Kleine fetch-helpers met time-out, user-agent en nette foutmeldingen.
export const UA = 'Mozilla/5.0 (compatible; SEOAutopilot/1.0; +https://github.com/finnkops-code/seo-autopilot)';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function get(url, { timeout = 30000, redirect = 'manual', headers = {} } = {}) {
  const t0 = Date.now();
  // Alleen voor lokaal testen: productie-URL's omleiden naar een lokale kopie (TEST_REWRITE="https://site|http://localhost:8765")
  if (process.env.TEST_REWRITE) { const [a, b] = process.env.TEST_REWRITE.split('|'); url = url.replace(a, b); }
  try {
    const r = await fetch(url, { redirect, headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(timeout) });
    const ct = r.headers.get('content-type') || '';
    const body = /text|xml|json|javascript/.test(ct) ? await r.text() : '';
    return { url, status: r.status, ok: r.ok, location: r.headers.get('location'), headers: r.headers, ct, body, ms: Date.now() - t0 };
  } catch (e) {
    return { url, status: 0, ok: false, error: `${e.name}: ${e.message}`, body: '', ms: Date.now() - t0 };
  }
}

// JSON-API's (Google, GitHub, LLM): gooit een fout met de body erbij als het niet lukt
export async function api(url, { method = 'GET', headers = {}, body, timeout = 60000 } = {}) {
  const r = await fetch(url, {
    method, signal: AbortSignal.timeout(timeout),
    headers: { 'User-Agent': UA, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json; try { json = text ? JSON.parse(text) : {}; } catch { json = null; }
  if (!r.ok) throw new Error(`${method} ${url.split('?')[0]} → ${r.status}: ${text.slice(0, 300)}`);
  if (json === null) throw new Error(`${method} ${url.split('?')[0]} → geen JSON: ${text.slice(0, 120)}`);
  return json;
}

// Gelijktijdig verwerken met een maximum
export async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
