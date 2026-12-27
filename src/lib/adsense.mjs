// Is de site klaar voor een nieuwe AdSense-beoordeling? Telt nieuwsartikelen met genoeg diepgang, dagen met een publicatie en
// organische sessies (GA4-job, wekelijks). Drempels per site in sites.json → adsenseReady. Zonder dat blok: geen melding.
import { get } from './http.mjs';

export async function adsenseReadiness(site, state) {
  const R = site.adsenseReady; if (!R) return { ready: false, md: '**AdSense-gereedheid:** niet ingesteld voor deze site.' };
  const posts = [];
  for (let page = 1; page <= 10; page++) {
    const r = await get(`${site.url}/wp-json/wp/v2/posts?per_page=100&page=${page}&_fields=link,date,content`);
    let batch; try { batch = r.ok ? JSON.parse(r.body) : null; } catch { batch = null; }
    if (!Array.isArray(batch)) { if (page === 1) return { ready: false, md: `**AdSense-gereedheid:** artikelen niet op te halen (HTTP ${r.status}).` }; break; }
    posts.push(...batch); if (batch.length < 100) break;
  }
  const words = p => (p.content?.rendered || '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  const short = posts.filter(p => words(p) < R.minWords);
  const deep = posts.length - short.length;
  const days = new Set(posts.filter(p => Date.now() - new Date(p.date).getTime() < 28 * 864e5).map(p => p.date.slice(0, 10))).size;
  const sessions = state.ga4?.sessions28 || 0;
  const checks = [
    [deep >= R.articles, `artikelen van minstens ${R.minWords} woorden: **${deep}** (doel ${R.articles})`],
    [short.length === 0, `te korte artikelen: **${short.length}** (doel 0)`],
    [days >= R.activeDays28, `dagen met nieuws in de laatste 28: **${days}** (doel ${R.activeDays28})`],
    [sessions >= R.sessions28, `organische sessies in 28 dagen: **${sessions}** (doel ${R.sessions28})`],
  ];
  const ready = checks.every(([ok]) => ok);
  return { ready, md: `**AdSense-gereedheid: ${ready ? 'klaar om in te dienen' : 'nog niet indienen'}** (eigen vuistregels)\n${checks.map(([ok, t]) => `- ${ok ? '✅' : '❌'} ${t}`).join('\n')}` };
}
