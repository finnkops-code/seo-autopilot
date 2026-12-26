// Alles wat per sport verschilt: categorieën, paden, vaktermen, nieuwsbronnen en controle-instructies.
// Een site kiest zijn profiel met "profile" in sites.json. Nieuwe sport = nieuw blok hier + nieuw blok in sites.json.
const golf = {
  sport: 'golf', who: 'golfers',
  categories: ['How-to', 'Explained', 'Courses & travel', 'Equipment advice', 'Tours & players', 'Lists & comparisons'],
  levels: ['Basics', 'Intermediate', 'Advanced'], defaultLevel: 'Intermediate',
  guideHub: '/golf-guides/',
  skipExisting: [/^\/golf-courses\/[^/]+\/[^/]+\/[^/]+\//, /^\/tours\/[^/]+\/(leaderboard|schedule|money-list|news)\//],
  existingNote: 'plus a directory of individual golf course pages under /golf-courses/<country>/<state>/<course>/ and tour leaderboard/schedule pages',
  ruleAbout: 'the official Rules of Golf, penalties, relief, formats, handicaps',
  factScope: 'Rules of Golf 2023 edition and 2026 Model Local Rules, World Handicap System, golf technique,\ncourse facts, history, terminology',
  refreshScope: 'Rules of Golf 2023 edition, World Handicap System, technique, course and tour facts, history',
  ruleBasis: 'the official Rules of Golf (2023 edition) and current Model Local Rules', writer: 'an experienced golf coach and editor',
  ruleKicker: 'e.g. Rule 14.3 or Definitions', rulePen: ' or {"stroke":"...","match":"..."}', ruleRelated: 'e.g. how-to-drop, penalty-strokes',
  refreshSkip: [/^\/news\//, /^\/tours\/[^/]+\/(leaderboard|schedule|money-list|news)\//, /^\/(golf-news|golf-leaderboards|golf-schedule|search|account)\//, /^\/$/],
  templates: [['home', /^\/$/], ['nieuws', /^\/news\/[^/]+\/$/], ['speler', /^\/players\/[^/]+\/$/], ['toernooi', /^\/tournaments\/[^/]+\/$/],
    ['tour', /^\/tours\/[^/]+\/$/], ['gids', /^\/golf-guides\/[^/]+\/$/], ['regel', /^\/golf-rules\/[^/]+\/$/]],
  trend: /\b(golf|pga|lpga|liv golf|dp world tour|ryder cup|solheim|masters|open championship|u\.s\. open|the open|korn ferry|tee times?|leaderboard|birdie|hole[- ]in[- ]one|caddie)\b/i,
  geos: ['US', 'GB', 'IE', 'AU', 'CA', 'ZA'], entitiesFile: 'src/data/players/players.json', entity: 'speler', entities: 'Spelers',
  newsMaps: [
    ['Golf Monthly', 'https://www.golfmonthly.com/sitemap-news.xml'], ['Golf.com', 'https://golf.com/news-sitemap.xml'],
    ["Today's Golfer", 'https://www.todays-golfer.com/sitemap-news.xml'], ['National Club Golfer', 'https://www.nationalclubgolfer.com/news-sitemap.xml'],
    ['Golf Digest', 'https://www.golfdigest.com/sitemap-news.xml'], ['Golfweek', 'https://golfweek.usatoday.com/news-sitemap.xml'],
    ['Bunkered', 'https://www.bunkered.co.uk/sitemap-news.xml'], ['Golf Channel', 'https://www.golfchannel.com/sitemap-news.xml'],
  ],
  trendLabel: 'Golftrend', trendWord: 'golf', maxTrendAlerts: 99,
};

const football = {
  sport: 'football (soccer)', who: 'football fans and players',
  categories: ['How-to', 'Explained', 'Leagues & cups', 'Teams & players', 'Tactics', 'Lists & comparisons'],
  levels: ['Basics', 'Fouls and cards', 'Match and competition'], defaultLevel: 'Basics',
  guideHub: '/football-guides/',
  skipExisting: [/^\/teams\/[^/]+\//, /^\/leagues\/[^/]+\/(table|fixtures|top-scorers|news)\//],
  existingNote: 'plus club pages under /teams/<club>/ and table, fixtures and top-scorers pages for every league under /leagues/<league>/',
  ruleAbout: 'the Laws of the Game: offside, fouls, cards, restarts, VAR, substitutions, match length, shoot-outs',
  factScope: 'IFAB Laws of the Game 2026/27 edition, competition formats that are currently in force, football history, tactics,\nterminology',
  refreshScope: 'IFAB Laws of the Game 2026/27 edition, competition formats, tactics, club and league facts, history',
  ruleBasis: 'the official IFAB Laws of the Game (2026/27 edition)', writer: 'an experienced football coach and editor',
  ruleKicker: 'e.g. Law 12 or VAR protocol', rulePen: '', ruleRelated: 'e.g. offside, handball, penalty-kick',
  refreshSkip: [/^\/news\//, /^\/leagues\/[^/]+\/(table|fixtures|top-scorers|news)\//, /^\/teams\//, /^\/(football-news|live-scores|football-fixtures|football-tables|leagues|search|account)\/$/, /^\/$/],
  templates: [['home', /^\/$/], ['nieuws', /^\/news\/[^/]+\/[^/]+\/$/], ['competitie', /^\/leagues\/[^/]+\/$/], ['stand', /^\/leagues\/[^/]+\/table\/$/],
    ['programma', /^\/leagues\/[^/]+\/fixtures\/$/], ['club', /^\/teams\/[^/]+\/$/], ['gids', /^\/football-guides\/[^/]+\/$/], ['regel', /^\/football-rules\/[^/]+\/$/]],
  trend: /\b(football club|premier league|champions league|europa league|conference league|la ?liga|serie a|bundesliga|ligue 1|eredivisie|mls|fa cup|carabao cup|copa del rey|world cup|nations league|afcon|wsl|nwsl|soccer|transfer (news|window)|line[- ]?ups?)\b/i,
  geos: ['US', 'GB', 'IE', 'NG', 'ZA', 'IN', 'AU', 'CA'], entitiesFile: 'src/data/football-cache/*', entity: 'club', entities: 'Clubs',
  newsMaps: [
    ['BBC Sport', 'https://www.bbc.co.uk/sitemaps/https-sitemap-uk-news-1.xml'], ['Goal', 'https://www.goal.com/en/news-sitemap.xml'],
    ['FourFourTwo', 'https://www.fourfourtwo.com/sitemap-news.xml'], ['90min', 'https://www.90min.com/news-sitemap.xml'],
    ['Football London', 'https://www.football.london/map_news.xml'], ['World Soccer Talk', 'https://worldsoccertalk.com/news-sitemap.xml'],
  ],
  trendLabel: 'Voetbaltrend', trendWord: 'voetbal', maxTrendAlerts: 1,
};
const PROFILES = { golf, football };
export const profileOf = site => { const p = PROFILES[site.profile || 'golf']; if (!p) throw new Error(`Onbekend profiel: ${site.profile}`); return p; };
export const siteRepoName = site => site.repo.split('/')[1];
