// Toestand en rapport staan in de (privé) site-repo onder seo/, zodat er niets gevoeligs in deze openbare repo komt.
import { readJson, readFile, hasRepo } from './repo.mjs';
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';

const LOCAL = process.env.LOCAL_STATE_DIR; // voor lokaal testen zonder SITE_TOKEN

export async function loadState(site) {
  const empty = { version: 1, experiments: {}, links: {}, autoPages: {}, audit: {}, pulse: {}, history: [] };
  if (LOCAL) { const p = `${LOCAL}/state.json`; return existsSync(p) ? { ...empty, ...JSON.parse(readFileSync(p, 'utf8')) } : empty; }
  if (!hasRepo()) return empty;
  return { ...empty, ...(await readJson(site.repo, site.files.state, {}, site.branch)) };
}
export async function loadJsonFile(site, key, fallback) {
  if (LOCAL) { const p = `${LOCAL}/${key}.json`; return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback; }
  if (!hasRepo()) return fallback;
  return readJson(site.repo, site.files[key], fallback, site.branch);
}
export async function loadReport(site) {
  if (LOCAL) { const p = `${LOCAL}/REPORT.md`; return existsSync(p) ? readFileSync(p, 'utf8') : ''; }
  return hasRepo() ? (await readFile(site.repo, site.files.report, site.branch)) || '' : '';
}
export function writeLocal(files) {
  if (!LOCAL) return false;
  mkdirSync(LOCAL, { recursive: true });
  for (const [p, c] of Object.entries(files)) writeFileSync(`${LOCAL}/${p.split('/').pop()}`, c);
  return true;
}

// Rapport: per job een eigen sectie, de rest blijft staan
export function upsertSection(report, job, md) {
  const head = '# SEO Autopilot — rapport\n\nAutomatisch bijgewerkt door finnkops-code/seo-autopilot. Elke job overschrijft alleen zijn eigen sectie.\n';
  const start = `<!-- ${job}:start -->`, end = `<!-- ${job}:end -->`;
  const block = `${start}\n${md.trim()}\n${end}`;
  if (!report.includes('# SEO Autopilot')) report = head;
  return report.includes(start) ? report.replace(new RegExp(`${start}[\\s\\S]*?${end}`), block) : `${report.trim()}\n\n${block}\n`;
}
export const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
