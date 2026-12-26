// Tekstgeneratie: Google Gemini (gratis tier, secret GEMINI_API_KEY) met GitHub Models als reserve.
// Altijd JSON terug; mislukt alles, dan null (de bot slaat de taak dan over en meldt het in het rapport).
import { api, sleep } from './http.mjs';

export const llmLog = [];
const MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';

function parse(text) {
  if (!text) return null;
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  let t = (m ? m[1] : text).trim();
  try { return JSON.parse(t); } catch {}
  // Kleine reparaties: tekst rond het object, komma's voor een sluithaakje, losse regeleinden in strings
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  t = t.replace(/,\s*([}\]])/g, '$1').replace(/[\u0000-\u001f]+/g, ' ');
  try { return JSON.parse(t); } catch { return null; }
}

async function gemini(prompt, temperature, fullTries = 1) {
  // Overbelast (503/500/429)? Even wachten, opnieuw, en daarna het lichtere model proberen
  let last;
  // Gratis tier: het volle model is vaak bezet, dus één poging en dan het lichtere model (drie pogingen)
  for (const [model, tries] of [[MODEL, fullTries], [process.env.GEMINI_FALLBACK_MODEL || 'gemini-flash-lite-latest', 3]]) {
    for (let i = 0; i < tries; i++) {
      try { return await geminiOnce(model, prompt, temperature); }
      catch (e) { last = e; if (!/→ (5\d\d|429)/.test(e.message)) throw e; console.log(`Gemini ${model} bezet (${e.message.match(/→ (\d+)/)?.[1]}), poging ${i + 1}`); await sleep(15000 * (i + 1)); }
    }
  }
  throw last;
}
async function geminiOnce(model, prompt, temperature) {
  const j = await api(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST', headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY }, timeout: 300000,
    body: { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature, responseMimeType: 'application/json', maxOutputTokens: 16384 } },
  });
  return j.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
}

async function githubModels(prompt, temperature, _ = 1) {
  const j = await api('https://models.github.ai/inference/chat/completions', {
    method: 'POST', timeout: 120000,
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: { model: 'openai/gpt-4.1-mini', temperature, messages: [{ role: 'system', content: 'Reply with valid JSON only.' }, { role: 'user', content: prompt }] },
  });
  return j.choices?.[0]?.message?.content || '';
}

// Gratis reserve: Cloudflare Workers AI (dagelijks gratis tegoed op Finns Cloudflare-account). Werkt zodra de secret
// CF_AI_TOKEN (API-token met recht 'Workers AI: Read') in deze repo staat; het account-ID is niet geheim.
const CF_ACCOUNT = process.env.CF_ACCOUNT_ID || 'b260d75c375bf09e7278ac02db844340';
async function cloudflareAI(prompt, temperature, _ = 1) {
  let last;
  for (const model of ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct-fast']) {
    try {
      const j = await api(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/ai/run/${model}`, {
        method: 'POST', timeout: 180000, headers: { Authorization: `Bearer ${process.env.CF_AI_TOKEN}` },
        body: { temperature, max_tokens: 4096, messages: [{ role: 'system', content: 'Reply with valid JSON only, no explanation.' }, { role: 'user', content: prompt }] },
      });
      const r = j.result?.response;
      return typeof r === 'string' ? r : JSON.stringify(r ?? '');
    } catch (e) { last = e; if (!/→ (5\d\d|429)/.test(e.message)) throw e; }
  }
  throw last;
}

export function hasLLM() { return !!(process.env.GEMINI_API_KEY || process.env.CF_AI_TOKEN); }

export async function json(prompt, { temperature = 0.4, fullTries = 1 } = {}) {
  // GitHub Models antwoordt al weken alleen 'OK' en is daarom geschrapt
  const providers = [process.env.GEMINI_API_KEY && ['gemini', gemini], process.env.CF_AI_TOKEN && ['cloudflare', cloudflareAI]].filter(Boolean);
  for (const [name, fn] of providers) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await fn(prompt, temperature, fullTries);
        const out = parse(raw);
        if (out) { llmLog.push({ provider: name, ok: true }); return out; }
        llmLog.push({ provider: name, ok: false, error: 'geen geldige JSON' });
        console.log(`LLM ${name}: geen geldige JSON (${raw.length} tekens): ${raw.slice(0, 160).replace(/\s+/g, ' ')} … ${raw.slice(-120).replace(/\s+/g, ' ')}`);
      } catch (e) {
        llmLog.push({ provider: name, ok: false, error: e.message.slice(0, 300) });
        console.log(`LLM ${name} fout: ${e.message.slice(0, 300)}`);
        if (/429/.test(e.message)) await sleep(20000); else break;
      }
    }
  }
  return null;
}

// Gemini met Google Search (grounding): voor onderzoek waarbij echte, bestaande websites nodig zijn.
// Geeft { data, sources } terug; data is de JSON uit het antwoord, sources de URL's die Google als bron gaf.
export async function grounded(prompt, { temperature = 0.2 } = {}) {
  if (!process.env.GEMINI_API_KEY) return null;
  // Search grounding: op de gratis laag nu vaak 429 (quotum). Dan valt de aanroeper terug op een andere bron.
  for (const model of [process.env.GEMINI_SEARCH_MODEL || MODEL]) {
    for (let i = 0; i < 2; i++) {
      try {
        const j = await api(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST', headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY }, timeout: 300000,
          body: { contents: [{ role: 'user', parts: [{ text: prompt + '\nAnswer with JSON only, in a ```json block.' }] }], tools: [{ google_search: {} }], generationConfig: { temperature, maxOutputTokens: 16384 } },
        });
        const c = j.candidates?.[0];
        const text = c?.content?.parts?.map(p => p.text || '').join('') || '';
        const sources = (c?.groundingMetadata?.groundingChunks || []).map(g => g.web?.uri).filter(Boolean);
        const data = parse(text);
        llmLog.push({ provider: 'gemini-search', ok: !!data });
        if (data) return { data, sources };
        console.log(`Gemini-search ${model}: geen JSON (finish ${c?.finishReason}, ${text.length} tekens, ${sources.length} bronnen): ${text.slice(0, 300).replace(/\s+/g, ' ')}`);
        break;
      } catch (e) {
        console.log(`Gemini-search ${model} fout: ${e.message.slice(0, 300)}`);
        if (!/→ (5\d\d|429)/.test(e.message)) { llmLog.push({ provider: 'gemini-search', ok: false, error: e.message.slice(0, 100) }); break; }
        if (/→ 429/.test(e.message)) break; // quotum op: volgend model
        await sleep(15000 * (i + 1));
      }
    }
  }
  return null;
}
