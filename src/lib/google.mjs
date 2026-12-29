// Google API's met een service account (secret GOOGLE_SA_JSON), zonder externe packages.
// Het service-accountadres moet als gebruiker zijn toegevoegd in Search Console en als Viewer in GA4.
import { createSign } from 'node:crypto';
import { api } from './http.mjs';

const SCOPES = ['https://www.googleapis.com/auth/webmasters.readonly', 'https://www.googleapis.com/auth/analytics.readonly'];
let cache = null;

export function hasGoogle() { return !!process.env.GOOGLE_SA_JSON; }

async function token() {
  if (cache && cache.exp > Date.now() + 60000) return cache.token;
  const sa = JSON.parse(process.env.GOOGLE_SA_JSON);
  const now = Math.floor(Date.now() / 1000);
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: SCOPES.join(' '), aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const sig = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`Google-token mislukt: ${JSON.stringify(j).slice(0, 200)}`);
  cache = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return cache.token;
}
const auth = async () => ({ Authorization: `Bearer ${await token()}` });
const day = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);

// Search Console: rijen met keys, clicks, impressions, ctr, position. Data loopt ~2 dagen achter.
export async function gsc(site, { dimensions = ['page'], days = 28, endOffset = 2, rowLimit = 25000, filters, startDate, endDate, dataState = 'final' } = {}) {
  const rows = []; let startRow = 0;
  for (;;) {
    const j = await api(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
      method: 'POST', headers: await auth(),
      body: { startDate: startDate || day(days + endOffset), endDate: endDate || day(endOffset), dimensions, rowLimit: Math.min(rowLimit, 25000), startRow, dataState,
        ...(filters ? { dimensionFilterGroups: [{ filters }] } : {}) },
    });
    rows.push(...(j.rows || []));
    if (!j.rows || j.rows.length < 25000 || rows.length >= rowLimit) break;
    startRow += 25000;
  }
  return rows.map(r => ({ ...Object.fromEntries(dimensions.map((d, i) => [d, r.keys[i]])), clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }));
}

// Search Console URL-inspectie (max. 2000 per dag per property)
export async function inspect(site, url) {
  const j = await api('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', {
    method: 'POST', headers: await auth(), body: { inspectionUrl: url, siteUrl: site },
  });
  const r = j.inspectionResult?.indexStatusResult || {};
  return { url, verdict: r.verdict, coverage: r.coverageState, robots: r.robotsTxtState, indexing: r.indexingState, lastCrawl: r.lastCrawlTime, canonical: r.googleCanonical };
}

// GA4 Data API
export async function ga4(property, { dimensions = ['landingPagePlusQueryString'], metrics = ['sessions', 'engagementRate', 'averageSessionDuration'], days = 28, limit = 1000, channel = 'Organic Search' } = {}) {
  const j = await api(`https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`, {
    method: 'POST', headers: await auth(),
    body: {
      dateRanges: [{ startDate: `${days}daysAgo`, endDate: 'yesterday' }],
      dimensions: dimensions.map(name => ({ name })), metrics: metrics.map(name => ({ name })), limit,
      ...(channel ? { dimensionFilter: { filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { value: channel } } } } : {}),
      orderBys: [{ metric: { metricName: metrics[0] }, desc: true }],
    },
  });
  return (j.rows || []).map(r => ({
    ...Object.fromEntries(dimensions.map((d, i) => [d, r.dimensionValues[i].value])),
    ...Object.fromEntries(metrics.map((m, i) => [m, Number(r.metricValues[i].value)])),
  }));
}
