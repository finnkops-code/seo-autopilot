// Startpunt: node src/run.mjs <job> [site]   (jobs: pulse, audit, opportunities, ga4)
// Elke job geeft { files, report, alerts, closeAlerts, state } terug; hier wordt alles in één commit weggeschreven.
import { readFileSync } from 'node:fs';
import { loadState, loadReport, upsertSection, writeLocal, stamp } from './lib/state.mjs';
import { commit, alert, closeAlert, hasRepo } from './lib/repo.mjs';
import { llmLog } from './lib/llm.mjs';

const [job = 'pulse', siteKey = 'wgn'] = process.argv.slice(2);
const DRY = process.env.DRY_RUN === '1';
const sites = JSON.parse(readFileSync(new URL('../sites.json', import.meta.url), 'utf8'));
if (!sites[siteKey]) throw new Error(`Onbekende site: ${siteKey}`);
const site = { key: siteKey, ...sites[siteKey] };
if (!site.url) throw new Error(`Onbekende site: ${siteKey}`);

// Site nog niet live: niets doen (en dus ook geen storingsmails)
if (site.enabled === false) { console.log(`${site.name} staat nog uit (enabled: false in sites.json).`); process.exit(0); }

const mod = await import(`./jobs/${job}.mjs`);
const state = await loadState(site);
const t0 = Date.now();
console.log(`▶ ${job} voor ${site.name} (${DRY ? 'proefdraai' : 'live'})`);

let res;
try {
  res = await mod.default({ site, state, dry: DRY });
} catch (e) {
  console.error(e);
  if (hasRepo() && !DRY) await alert(site.repo, `SEO autopilot: job ${job} faalt`, `De job **${job}** liep op ${stamp()} vast:\n\n\`\`\`\n${String(e.stack || e).slice(0, 1500)}\n\`\`\``);
  process.exit(1);
}

const files = { ...(res.files || {}) };
const llm = llmLog.length ? `\n\n_LLM-aanroepen: ${llmLog.filter(l => l.ok).length} gelukt, ${llmLog.filter(l => !l.ok).length} mislukt${llmLog.find(l => !l.ok) ? ` (laatste fout: ${llmLog.filter(l => !l.ok).pop().error})` : ''}._` : '';
if (res.report) {
  const report = upsertSection(await loadReport(site), job, `## ${res.reportTitle || job}\n\n_Laatst bijgewerkt: ${stamp()} · duur ${Math.round((Date.now() - t0) / 1000)} s_\n\n${res.report}${llm}`);
  files[site.files.report] = report;
}
if (res.state !== false) files[site.files.state] = JSON.stringify({ ...state, updated: new Date().toISOString() }, null, 1) + '\n';

console.log((res.report || '(geen rapport)') + llm);
if (DRY || !hasRepo()) {
  const where = writeLocal(files) ? `naar ${process.env.LOCAL_STATE_DIR}` : 'nergens (proefdraai)';
  console.log(`Bestanden ${where}:`, Object.keys(files).join(', '));
} else {
  // Alleen committen als er inhoudelijk iets verandert (niet voor alleen een tijdstempel), zodat er geen onnodige site-builds komen
  const meaningful = Object.keys(res.files || {}).length > 0 || res.forceCommit;
  if (meaningful) {
    const c = await commit(site.repo, site.branch, files, `SEO autopilot (${job}): ${res.summary || 'update'}`);
    console.log(c ? `Commit ${c.sha.slice(0, 7)}: ${c.files.join(', ')}` : 'Niets gewijzigd');
  } else console.log('Geen site-wijzigingen; geen commit.');
  for (const a of res.alerts || []) await alert(site.repo, a.title, a.body);
  for (const a of res.closeAlerts || []) await closeAlert(site.repo, a.title, a.body);
}
console.log(`✔ klaar in ${Math.round((Date.now() - t0) / 1000)} s`);
