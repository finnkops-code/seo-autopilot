# SEO Autopilot

Draait dag en nacht op GitHub Actions en verbetert de SEO van [World Golf News](https://worldgolfnews.org) zonder tussenkomst.

**Meerdere sites:** `sites.json` heeft één blok per site (`wgn`, `wfn`); wat per sport verschilt staat in `src/lib/profile.mjs`.
`enabled: false` = site nog niet live, alle jobs slaan hem over.
Deze repo is openbaar (onbeperkte gratis Actions-minuten) en bevat alleen code. Data, rapport en wijzigingen staan in de
privé site-repo `finnkops-code/wgn-site` onder `seo/`; sleutels staan in de repository secrets.

## Wat hij doet

| Job | Wanneer | Wat |
|---|---|---|
| `pulse` | elk uur | Homepage, robots.txt, sitemaps, steekproef van 15 pagina's, http→https, ads.txt. Kritieke fout → GitHub-issue in wgn-site (= e-mail). Geen commit. |
| `audit` | dagelijks 02:23 UTC | Crawlt alle sitemap-URL's: statuscodes, noindex, canonicals, titles/descriptions (ontbrekend, te lang, dubbel), H1's, alt-teksten, JSON-LD, kapotte interne links, pagina's zonder inkomende links, dunne en trage pagina's. **Fixt automatisch** titles/descriptions en interne links. |
| `opportunities` | dagelijks 06:47 UTC | Search Console (28 dagen): title-tests op pagina's met te lage CTR (na 28 dagen houden of terugdraaien), interne links naar pagina's op positie 5–20, **nieuwe pagina's van elk type** op basis van Search Console, Google Autocomplete en de sitemaps van concurrenten (wekelijks ververst), URL-inspectie van pagina's zonder vertoningen. |
| `titles` | dagelijks 09:29 UTC | A/B-tests op titles per paginatype (nu alleen `wfn`): meet beide groepen in Search Console, houdt de winnaar en start de volgende variant. Rekenregels: `src/lib/titletest.mjs`. Uitleg: README van wfn-site, "Titeltests". |
| `expert` | dagelijks 13:41 UTC | Werklijst voor de SEO-expert (nu alleen `wfn`): echte dalers met oorzaak, kansen op verwachte klikken, nieuwe zoekvragen en uitkomsten van eerder werk. Rekenregels: `src/lib/expert.mjs`. Een geplande Claude-taak voert de lijst uit volgens `seo/expert/RUN.md` in wfn-site; daarom staan `autoContent` en `refresh` (teksten door de gratis AI) voor `wfn` uit. |
| `ga4` | maandag 07:15 UTC | Organische landingspagina's en betrokkenheid; sterke pagina's linken door naar zwakke pagina's in dezelfde sectie. |

### Wat hij zelf mag wijzigen (veilige types)
- `src/data/seo/overrides.json` — title en meta description per URL (Base.astro gebruikt deze boven Yoast/standaard).
- `src/data/seo/links.json` — extra interne links per pagina (blok "Related on World Golf News", max. 6 per pagina).
- `src/content/auto/<slug>.json` — nieuwe pagina's: `type: "rule"` (golfregels, /golf-rules/) of `type: "guide"` (alle andere
  evergreen onderwerpen, /golf-guides/: how-to, uitleg, banen & reizen, equipment-advies, tours & spelers, lijsten). Max. 3 per dag,
  waarvan max. 2 live. Live alleen bij laag feitenrisico én een tweede LLM-controle zonder enig twijfelpunt; anders `draft: true`
  (wordt niet gebouwd) en staat hij in het rapport. Nieuwe pagina's krijgen meteen interne links vanaf 1–3 verwante pagina's.

Alles van één run gaat in één commit; Cloudflare bouwt de site daarna vanzelf.

### Waarborgen
- Geen verzonnen feiten: nieuwe titels mogen geen getallen bevatten die niet al in de pagina of zoekopdrachten staan.
- Title-tests worden na 28 dagen gemeten tegen de verwachte CTR voor de positie; slechter = automatisch terugdraaien.
- Nieuwe content alleen evergreen: geen nieuws, uitslagen, prijzen of claims over specifieke productmodellen.
- Onderzoek: Google Autocomplete (gratis, geen volumes) en alleen de URL's uit openbare sitemaps van concurrenten; er wordt geen inhoud gekopieerd.
- Limieten per dag in `sites.json` (`limits`, `autoContent`).

## Rapport
`seo/REPORT.md` in wgn-site, met per job een eigen sectie. Toestand (tests, historie) in `seo/state.json`.

## Instellen (eenmalig)
1. **Google Cloud** (gratis): project → APIs *Google Search Console API* en *Google Analytics Data API* aanzetten →
   service account maken → JSON-sleutel downloaden. Het e-mailadres van het service account toevoegen als gebruiker in
   Search Console (property `sc-domain:worldgolfnews.org`, *Volledig*) en als *Viewer* in GA4 (property 565780192).
2. **Gemini-sleutel**: aistudio.google.com → *Get API key* (gratis tier).
3. **SITE_TOKEN**: GitHub → Settings → Developer settings → Fine-grained token, alleen repo `wgn-site`,
   permissions *Contents: Read and write* en *Issues: Read and write*.
4. In deze repo: Settings → Secrets and variables → Actions → `GOOGLE_SA_JSON` (hele JSON), `GEMINI_API_KEY`, `SITE_TOKEN`.
5. Actions → *SEO autopilot* → *Run workflow* met job `audit` om te testen.

## Lokaal testen
```bash
DRY_RUN=1 LOCAL_STATE_DIR=/tmp/sa node src/run.mjs audit wgn
```
Zonder secrets slaan de Google- en LLM-onderdelen zichzelf over.

## Later: World Baseball News
Een tweede site toevoegen = een blok in `sites.json` en dezelfde hooks (overrides, links, auto-map) in die site-repo.
