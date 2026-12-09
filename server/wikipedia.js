// Wikipedia lookup for a TREK place: find the article that is about the place and cut
// its lead section down to a short summary. No TREK APIs in here, so it can be tested
// with a stubbed fetch (see test/wikipedia.test.js).

const USER_AGENT_BASE = 'trek-plugin-wikipedia-enrich/1.2';
const REQUEST_TIMEOUT_MS = 6000;

// How far from the place's pin an article may be and still count as "the same thing".
const NEARBY_RADIUS_M = 1000;
const NAME_SEARCH_MAX_DISTANCE_KM = 25;

// Name similarity needed to accept an article (0..1, see nameScore).
const MIN_SCORE_NEARBY = 0.6;
const MIN_SCORE_BY_NAME = 0.85;

const SUMMARY_MAX_CHARS = 360;
const SUMMARY_MAX_SENTENCES = 3;
const SUMMARY_ENOUGH_CHARS = 160;

// The search a person runs by hand when no article matched on its own.
const SEARCH_RESULTS = 5;
const SEARCH_QUERY_MAX_CHARS = 100;

/** TREK locale ("de", "pt-BR", "zh-TW") -> Wikipedia subdomain, or null if unusable. */
function wikiLang(locale) {
  if (typeof locale !== 'string') return null;
  const primary = locale.trim().toLowerCase().split(/[-_]/)[0];
  if (!/^[a-z]{2,3}$/.test(primary)) return null;
  if (primary === 'nb') return 'no'; // Norwegian Bokmål lives at no.wikipedia.org
  return primary;
}

/** Lowercase, strip accents, punctuation and a trailing "(disambiguator)". */
function normalizeName(name) {
  return String(name || '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** How well an article title matches a place name: 1 = same, 0 = nothing in common. */
function nameScore(placeName, articleTitle) {
  const a = normalizeName(placeName);
  const b = normalizeName(articleTitle);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ta = a.split(' ');
  const tb = b.split(' ');
  const setB = new Set(tb);
  const shared = ta.filter((t) => setB.has(t)).length;
  if (shared === 0) return 0;
  // Every word of the shorter name appears in the longer one ("Tivoli" / "Tivoli Gardens").
  if (shared === Math.min(ta.length, tb.length)) return 0.85;
  return shared / new Set([...ta, ...tb]).size;
}

function distanceKm(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function splitSentences(text, lang) {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      const seg = new Intl.Segmenter(lang || 'en', { granularity: 'sentence' });
      return Array.from(seg.segment(text), (s) => s.segment.trim()).filter(Boolean);
    } catch {
      // unknown locale: fall through to the regex
    }
  }
  return text.split(/(?<=[.!?。！？])\s+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * The first few sentences of an article's lead section, at most SUMMARY_MAX_CHARS long.
 * Wikipedia's plain-text extract leaves the shell of pronunciation notes behind
 * ("Eiffel Tower (  EYE-fəl; French: ... [tuʁ ɛfɛl] ) is ..."), so those go first.
 */
function summarize(extract, lang) {
  let text = String(extract || '')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ');
  text = text
    .replace(/\s*\((?=\s|[;,])[^()]*\)/g, '') // "(  EYE-fəl; French: ...)"
    .replace(/\s*\([^()]*\[[^\]]*\][^()]*\)/g, '') // "(French: [tuʁ ɛfɛl])"
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();
  if (!text) return '';

  let out = '';
  let count = 0;
  for (const sentence of splitSentences(text, lang)) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (out && next.length > SUMMARY_MAX_CHARS) break;
    out = next;
    count += 1;
    if (count >= SUMMARY_MAX_SENTENCES || out.length >= SUMMARY_ENOUGH_CHARS) break;
  }
  if (out.length > SUMMARY_MAX_CHARS) {
    const cut = out.slice(0, SUMMARY_MAX_CHARS);
    const lastSpace = cut.lastIndexOf(' ');
    out = `${(lastSpace > 200 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s]+$/, '')}…`;
  }
  return out;
}

/**
 * Wikipedia asks API clients for a User-Agent that says who to contact, and throttles
 * those without one. `contact` is the admin's URL or email from the plugin settings.
 */
function userAgent(contact) {
  const clean = String(contact || '').replace(/[^\x20-\x7e]|[()]/g, '').trim().slice(0, 120);
  return `${USER_AGENT_BASE} (${clean || 'TREK travel planner plugin'})`;
}

async function queryWikipedia(lang, params, { fetchImpl, contact }) {
  const url = new URL(`https://${lang}.wikipedia.org/w/api.php`);
  const all = {
    action: 'query',
    format: 'json',
    formatversion: '2',
    redirects: '1',
    prop: 'extracts|info|coordinates|description|pageprops',
    exintro: '1',
    explaintext: '1',
    exlimit: 'max',
    inprop: 'url',
    ppprop: 'disambiguation',
    ...params,
  };
  for (const [k, v] of Object.entries(all)) url.searchParams.set(k, v);
  const res = await fetchImpl(url, {
    headers: { 'user-agent': userAgent(contact), accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Wikipedia answered HTTP ${res.status}`);
  const data = await res.json();
  if (data && data.error) throw new Error(`Wikipedia error: ${data.error.code || 'unknown'}`);
  const pages = (data && data.query && data.query.pages) || [];
  return pages.filter(
    (p) => p && !p.missing && p.ns === 0 && p.extract && !(p.pageprops && 'disambiguation' in p.pageprops),
  );
}

function pageCoords(page) {
  const c = Array.isArray(page.coordinates) ? page.coordinates.find((x) => x.primary) || page.coordinates[0] : null;
  return c && typeof c.lat === 'number' && typeof c.lon === 'number' ? c : null;
}

/**
 * True when the article's title is only a part of the place's name: "Shinjuku" for the
 * department store "Isetan Shinjuku", "Paris" for "Hotel Paris Opera". Such an article is
 * usually about the area or the chain the place belongs to, not about the place.
 */
function titleIsPartOfName(placeName, articleTitle) {
  const place = normalizeName(placeName).split(' ');
  const title = normalizeName(articleTitle).split(' ');
  return title.length < place.length && title.every((t) => place.includes(t));
}

/** Leading words that say nothing about which place it is ("The British Museum"). */
const LEADING_FILLER = new Set(['the', 'le', 'la', 'les', 'el', 'los', 'las', 'il', 'der', 'die', 'das', 'de', 'het']);

/**
 * A part-of-the-name title is still the place itself when the name merely adds a kind or a
 * location to it: "Louvre Museum" -> "Louvre", "Eiffel Tower Paris" -> "Eiffel Tower". The
 * title then starts the name. "Isetan Shinjuku" -> "Shinjuku" does not.
 */
function titleStartsName(placeName, articleTitle) {
  const place = normalizeName(placeName).split(' ');
  while (place.length > 1 && LEADING_FILLER.has(place[0])) place.shift();
  const title = normalizeName(articleTitle).split(' ');
  while (title.length > 1 && LEADING_FILLER.has(title[0])) title.shift();
  return title.every((t, i) => place[i] === t);
}

/**
 * The best-matching page by title. `partOfName` says what to do with a title that is only
 * a part of the place's name: 'never' accept it, or accept it only when it is the 'start'.
 */
function bestByName(pages, placeName, minScore, partOfName) {
  let best = null;
  for (const page of pages) {
    const score = nameScore(placeName, page.title);
    if (score < minScore) continue;
    if (titleIsPartOfName(placeName, page.title)) {
      if (partOfName === 'never' || !titleStartsName(placeName, page.title)) continue;
    }
    if (!best || score > best.score) best = { page, score };
  }
  return best ? best.page : null;
}

function toResult(page, lang) {
  const summary = summarize(page.extract, lang);
  if (!summary) return null;
  return {
    title: page.title,
    description: page.description || null,
    summary,
    url: page.canonicalurl || page.fullurl || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(page.title)}`,
    lang,
  };
}

/** "https://de.wikipedia.org/wiki/Brandenburger_Tor" -> { lang: 'de', title: 'Brandenburger Tor' } */
function parseWikipediaUrl(value) {
  try {
    const u = new URL(String(value));
    const m = /^([a-z]{2,3})(?:\.m)?\.wikipedia\.org$/.exec(u.hostname);
    if (!m || !u.pathname.startsWith('/wiki/')) return null;
    const title = decodeURIComponent(u.pathname.slice('/wiki/'.length)).replace(/_/g, ' ');
    return title ? { lang: m[1], title } : null;
  } catch {
    return null;
  }
}

/**
 * Find the article about `place` on one language edition.
 * 1. Articles pinned within NEARBY_RADIUS_M of the place whose title matches its name.
 * 2. Otherwise a search by name, accepted only on a close title match that is not
 *    pinned somewhere else (a café called "Paris" must not get the article on Paris).
 * A title that is only a part of the name ("Shinjuku" for "Isetan Shinjuku") is accepted
 * in step 1 when it starts the name, and never in step 2.
 */
async function findInLanguage(place, lang, http) {
  const name = String(place.name || '').trim();
  if (!name) return null;
  const hasCoords = Number.isFinite(place.lat) && Number.isFinite(place.lng);

  if (hasCoords) {
    const nearby = await queryWikipedia(
      lang,
      {
        generator: 'geosearch',
        ggscoord: `${place.lat}|${place.lng}`,
        ggsradius: String(NEARBY_RADIUS_M),
        ggslimit: '20',
      },
      http,
    );
    const hit = bestByName(nearby, name, MIN_SCORE_NEARBY, 'start');
    if (hit) return toResult(hit, lang);
  }

  const byName = await queryWikipedia(
    lang,
    { generator: 'search', gsrsearch: name, gsrlimit: '5', gsrnamespace: '0' },
    http,
  );
  const plausible = byName.filter((page) => {
    const c = pageCoords(page);
    // With a pin on the place, the article must be pinned too, and close by.
    if (hasCoords) return !!c && distanceKm(place.lat, place.lng, c.lat, c.lon) <= NAME_SEARCH_MAX_DISTANCE_KM;
    return true;
  });
  // Away from the pin there is nothing but the name to go on, so the title has to cover it.
  const hit = bestByName(plausible, name, MIN_SCORE_BY_NAME, 'never');
  return hit ? toResult(hit, lang) : null;
}

/**
 * Look a place up on Wikipedia. Tries each language in order and returns the first hit:
 * `{ title, description, summary, url, lang }`, or null when no article matches.
 * A place whose website already is a Wikipedia article uses that article.
 * `options.contact` goes into the User-Agent; `options.fetchImpl` replaces fetch in tests.
 */
async function lookupPlace(place, langs, options = {}) {
  const http = { fetchImpl: options.fetchImpl || fetch, contact: options.contact };
  const linked = parseWikipediaUrl(place.website);
  if (linked) {
    const pages = await queryWikipedia(linked.lang, { titles: linked.title }, http);
    const result = pages[0] ? toResult(pages[0], linked.lang) : null;
    if (result) return result;
  }
  for (const lang of langs) {
    const result = await findInLanguage(place, lang, http);
    if (result) return result;
  }
  return null;
}

/**
 * A free-text search on one language edition after the other, for the person to pick from
 * when no article matched the place on its own. Returns up to `limit` articles of the first
 * language that has any, best match first: `[{ title, description, lang }]`.
 */
async function searchArticles(query, langs, options = {}) {
  const http = { fetchImpl: options.fetchImpl || fetch, contact: options.contact };
  const text = String(query || '').trim().slice(0, SEARCH_QUERY_MAX_CHARS);
  if (!text) return [];
  const limit = options.limit || SEARCH_RESULTS;
  for (const lang of langs) {
    const pages = await queryWikipedia(
      lang,
      { generator: 'search', gsrsearch: text, gsrlimit: String(limit), gsrnamespace: '0' },
      http,
    );
    if (pages.length === 0) continue;
    // The API returns pages by id; `index` is the search rank.
    return pages
      .sort((a, b) => (a.index || 0) - (b.index || 0))
      .map((page) => ({ title: page.title, description: page.description || null, lang }));
  }
  return [];
}

/** One article by its exact title: `{ title, description, summary, url, lang }`, or null. */
async function fetchArticle(title, lang, options = {}) {
  const http = { fetchImpl: options.fetchImpl || fetch, contact: options.contact };
  const name = String(title || '').trim();
  const edition = wikiLang(lang);
  if (!name || !edition) return null;
  const pages = await queryWikipedia(edition, { titles: name }, http);
  return pages[0] ? toResult(pages[0], edition) : null;
}

/**
 * Escape what Markdown would read as formatting, so a summary shows as the plain text it
 * is. Only the characters that change the rendering: a few TREK lists show the raw text.
 */
function escapeMarkdown(text) {
  return String(text)
    .replace(/([\\`*[<~])/g, '\\$1')
    .replace(/^(\s*\d+)([.)])/, '$1\\$2') // "1. FC Köln" is not a numbered list
    .replace(/^(\s*)([#+>-])/, '$1\\$2');
}

/** A URL that is safe inside a Markdown link: "Noma_(restaurant)" would end the link early. */
function markdownUrl(url) {
  return String(url).replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');
}

/**
 * The text written into a place's "About the place" field (its `description`), which TREK
 * renders as Markdown: the summary, then a link to the article that also credits the source.
 */
function aboutText(result) {
  return `${escapeMarkdown(result.summary)}\n\n[Wikipedia](${markdownUrl(result.url)})`;
}

/** True when a text already links to a Wikipedia article, i.e. it came from here or says the same. */
function hasWikipediaLink(text) {
  return /\(<?https:\/\/[a-z-]{2,12}(\.m)?\.wikipedia\.org\/wiki\/[^)\s]+\)/.test(String(text || ''));
}

module.exports = { lookupPlace, searchArticles, fetchArticle, aboutText, hasWikipediaLink, escapeMarkdown, userAgent, summarize, nameScore, titleIsPartOfName, titleStartsName, normalizeName, wikiLang, parseWikipediaUrl, distanceKm };
