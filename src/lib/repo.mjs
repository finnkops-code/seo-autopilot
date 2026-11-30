// Lezen en schrijven in de site-repo via de GitHub API (secret SITE_TOKEN: fine-grained token met
// Contents read/write en Issues read/write op alleen die repo). Alle wijzigingen van één run gaan in één commit.
import { api } from './http.mjs';

const GH = 'https://api.github.com';
const hdr = () => ({ Authorization: `Bearer ${process.env.SITE_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
export const hasRepo = () => !!process.env.SITE_TOKEN;

export async function readFile(repo, path, ref = 'main') {
  try {
    const j = await api(`${GH}/repos/${repo}/contents/${path}?ref=${ref}`, { headers: hdr() });
    return Buffer.from(j.content, 'base64').toString('utf8');
  } catch (e) { if (/→ 404/.test(e.message)) return null; throw e; }
}
export async function readJson(repo, path, fallback, ref) {
  const t = await readFile(repo, path, ref);
  try { return t ? JSON.parse(t) : fallback; } catch { return fallback; }
}
export async function listDir(repo, path, ref = 'main') {
  try { return (await api(`${GH}/repos/${repo}/contents/${path}?ref=${ref}`, { headers: hdr() })).map(f => f.name); }
  catch (e) { if (/→ 404/.test(e.message)) return []; throw e; }
}

// files: { 'pad/naar/bestand': 'inhoud' }. Alleen gewijzigde bestanden komen in de commit.
export async function commit(repo, branch, files, message) {
  // Kan botsen met een gelijktijdige commit (bijv. de golfbanen-workflow): dan opnieuw vanaf de nieuwste stand
  for (let i = 0; ; i++) {
    try { return await commitOnce(repo, branch, files, message); }
    catch (e) { if (i >= 3 || !/→ (409|422)/.test(e.message)) throw e; await new Promise(r => setTimeout(r, 5000 * (i + 1))); }
  }
}
async function commitOnce(repo, branch, files, message) {
  const changed = {};
  for (const [p, c] of Object.entries(files)) if ((await readFile(repo, p, branch)) !== c) changed[p] = c;
  if (!Object.keys(changed).length) return null;
  const ref = await api(`${GH}/repos/${repo}/git/ref/heads/${branch}`, { headers: hdr() });
  const base = await api(`${GH}/repos/${repo}/git/commits/${ref.object.sha}`, { headers: hdr() });
  const tree = await api(`${GH}/repos/${repo}/git/trees`, { method: 'POST', headers: hdr(), body: {
    base_tree: base.tree.sha, tree: Object.entries(changed).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })) } });
  const c = await api(`${GH}/repos/${repo}/git/commits`, { method: 'POST', headers: hdr(), body: {
    message, tree: tree.sha, parents: [ref.object.sha], author: { name: 'SEO Autopilot', email: 'seo-autopilot@users.noreply.github.com' } } });
  await api(`${GH}/repos/${repo}/git/refs/heads/${branch}`, { method: 'PATCH', headers: hdr(), body: { sha: c.sha } });
  return { sha: c.sha, files: Object.keys(changed) };
}

// Eén open issue per soort melding; bestaat hij al, dan komt er een reactie bij (GitHub mailt Finn bij beide)
export async function alert(repo, title, body) {
  const open = await api(`${GH}/repos/${repo}/issues?state=open&labels=seo-autopilot&per_page=50`, { headers: hdr() });
  const hit = open.find(i => i.title === title);
  if (hit) return api(`${GH}/repos/${repo}/issues/${hit.number}/comments`, { method: 'POST', headers: hdr(), body: { body } });
  return api(`${GH}/repos/${repo}/issues`, { method: 'POST', headers: hdr(), body: { title, body, labels: ['seo-autopilot'] } });
}
export async function closeAlert(repo, title, body) {
  const open = await api(`${GH}/repos/${repo}/issues?state=open&labels=seo-autopilot&per_page=50`, { headers: hdr() });
  const hit = open.find(i => i.title === title);
  if (!hit) return;
  await api(`${GH}/repos/${repo}/issues/${hit.number}/comments`, { method: 'POST', headers: hdr(), body: { body } });
  await api(`${GH}/repos/${repo}/issues/${hit.number}`, { method: 'PATCH', headers: hdr(), body: { state: 'closed' } });
}
