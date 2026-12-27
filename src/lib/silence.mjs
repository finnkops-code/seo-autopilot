// Nieuwsstilte: waarschuwt als er te lang geen nieuw artikel is verschenen (de ChatGPT-redactie valt dan stil, zoals van
// 21 t/m 27 december 2026 bij WGN). Grens per site in sites.json → newsSilenceHours; zonder dat veld geen controle.
import { get } from './http.mjs';
export const SILENCE_TITLE = 'Redactie staat stil: geen nieuwe artikelen';

export async function newsSilence(site, now = new Date()) {
  const max = site.newsSilenceHours; if (!max) return null;
  const r = await get(`${site.url}/wp-json/wp/v2/posts?per_page=1&_fields=link,date_gmt`);
  let p; try { p = r.ok ? JSON.parse(r.body)[0] : null; } catch { p = null; }
  if (!p?.date_gmt) return null; // WordPress tijdelijk onbereikbaar: geen vals alarm
  const hours = Math.floor((now - new Date(p.date_gmt + 'Z')) / 36e5);
  const silent = hours >= max;
  // Pulse draait elk uur; melden we om 07 en 17 uur UTC, dan komen er hooguit twee mails per dag
  return { hours, silent, notify: silent && [7, 17].includes(now.getUTCHours()),
    line: `laatste artikel ${hours} uur geleden (grens ${max})`,
    body: `Het laatste nieuwe artikel op ${site.url} is **${hours} uur** oud (grens: ${max} uur).\n\nLaatste artikel: ${p.link}\n\nControleer in ChatGPT → Gepland of de nieuwstaak draait en wat de laatste uitvoering meldt. "Nu uitvoeren" in het menu van de taak start direct een ronde.` };
}
