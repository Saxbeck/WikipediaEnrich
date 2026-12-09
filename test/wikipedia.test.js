// Run with `npm test`. No network: Wikipedia is replaced by a stubbed fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const { lookupPlace, searchArticles, fetchArticle, aboutText, hasWikipediaLink, userAgent, summarize, nameScore, wikiLang, parseWikipediaUrl } = require('../server/wikipedia');

/** A fetch that answers each API call from `answer(params, host)` and records the calls. */
function stubFetch(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const params = Object.fromEntries(url.searchParams);
    calls.push({ host: url.hostname, params, headers: init.headers });
    return { ok: true, status: 200, json: async () => ({ query: { pages: answer(params, url.hostname) } }) };
  };
  return { fetchImpl, calls };
}

const page = (title, extra = {}) => ({
  pageid: 1,
  ns: 0,
  title,
  extract: `${title} is a place. It is well known.`,
  canonicalurl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
  ...extra,
});

test('summarize keeps the first few sentences and drops pronunciation notes', () => {
  const extract =
    'The Eiffel Tower (  EYE-fəl; French: Tour Eiffel [tuʁ ɛfɛl] ) is a lattice tower on the Champ de Mars in Paris, France. ' +
    'It is named after the engineer Gustave Eiffel, whose company designed and built the tower from 1887 to 1889.\n\n' +
    'Locally nicknamed "La dame de fer", it was constructed as the centrepiece of the 1889 World\'s Fair. ' +
    'A fourth sentence that must not appear.';
  const summary = summarize(extract, 'en');
  assert.ok(summary.startsWith('The Eiffel Tower is a lattice tower'), summary);
  assert.ok(summary.endsWith('from 1887 to 1889.'), summary);
  assert.ok(summary.length <= 360);
});

test('summarize cuts one very long sentence at a word and marks the cut', () => {
  const summary = summarize(`Start ${'word '.repeat(200)}end.`, 'en');
  assert.ok(summary.length <= 361, String(summary.length));
  assert.ok(summary.endsWith('word…'), summary.slice(-12));
});

test('nameScore tolerates accents, case and disambiguators', () => {
  assert.equal(nameScore('Rundetårn', 'Rundetårn'), 1);
  assert.equal(nameScore('sacre coeur', 'Sacré-Cœur (Paris)') > 0, true);
  assert.equal(nameScore('Noma', 'Noma (restaurant)'), 1);
  assert.equal(nameScore('Tivoli', 'Tivoli Gardens'), 0.85);
  assert.equal(nameScore('Café Paris', 'Rundetårn'), 0);
});

test('wikiLang maps TREK locales to Wikipedia subdomains', () => {
  assert.equal(wikiLang('pt-BR'), 'pt');
  assert.equal(wikiLang('nb'), 'no');
  assert.equal(wikiLang('DE'), 'de');
  assert.equal(wikiLang('../evil'), null);
  assert.equal(wikiLang(undefined), null);
});

test('parseWikipediaUrl only accepts article links', () => {
  assert.deepEqual(parseWikipediaUrl('https://de.m.wikipedia.org/wiki/Brandenburger_Tor'), { lang: 'de', title: 'Brandenburger Tor' });
  assert.equal(parseWikipediaUrl('https://example.com/wiki/Foo'), null);
  assert.equal(parseWikipediaUrl(null), null);
});

test('a nearby article with a matching title wins', async () => {
  const { fetchImpl, calls } = stubFetch((p) => (p.generator === 'geosearch' ? [page('Champ de Mars'), page('Eiffel Tower')] : []));
  const result = await lookupPlace({ name: 'Eiffel Tower', lat: 48.8584, lng: 2.2945 }, ['en'], { fetchImpl });
  assert.equal(result.title, 'Eiffel Tower');
  assert.equal(result.url, 'https://en.wikipedia.org/wiki/Eiffel_Tower');
  assert.equal(calls.length, 1);
});

test('a name match pinned far away is rejected', async () => {
  // A café called "Paris" in Copenhagen must not get the article about the city.
  const { fetchImpl } = stubFetch((p) =>
    p.generator === 'search' ? [page('Paris', { coordinates: [{ lat: 48.8567, lon: 2.3522, primary: true }] })] : [],
  );
  const result = await lookupPlace({ name: 'Paris', lat: 55.6761, lng: 12.5683 }, ['en'], { fetchImpl });
  assert.equal(result, null);
});

test('disambiguation pages are skipped', async () => {
  const { fetchImpl } = stubFetch(() => [page('Tivoli', { pageprops: { disambiguation: '' } })]);
  assert.equal(await lookupPlace({ name: 'Tivoli' }, ['en'], { fetchImpl }), null);
});

test('falls back to the next language when the first has no article', async () => {
  const { fetchImpl, calls } = stubFetch((p, host) => (host === 'en.wikipedia.org' && p.generator === 'search' ? [page('Rundetaarn')] : []));
  const result = await lookupPlace({ name: 'Rundetaarn' }, ['da', 'en'], { fetchImpl });
  assert.equal(result.lang, 'en');
  assert.deepEqual(calls.map((c) => c.host), ['da.wikipedia.org', 'en.wikipedia.org']);
});

test('a place whose website is a Wikipedia article uses that article', async () => {
  const { fetchImpl, calls } = stubFetch((p) => (p.titles === 'Louvre' ? [page('Louvre')] : []));
  const result = await lookupPlace({ name: 'Museum', website: 'https://en.wikipedia.org/wiki/Louvre' }, ['da'], { fetchImpl });
  assert.equal(result.title, 'Louvre');
  assert.equal(calls.length, 1);
});

test('the admin contact is sent in the User-Agent, and cannot break out of it', async () => {
  const { fetchImpl, calls } = stubFetch(() => []);
  await lookupPlace({ name: 'Anywhere' }, ['en'], { fetchImpl, contact: 'https://trek.example.com' });
  assert.equal(calls[0].headers['user-agent'], 'trek-plugin-wikipedia-enrich/1.2 (https://trek.example.com)');
  assert.equal(userAgent('a)\r\nX-Evil: 1 (b'), 'trek-plugin-wikipedia-enrich/1.2 (aX-Evil: 1 b)');
  assert.equal(userAgent(''), 'trek-plugin-wikipedia-enrich/1.2 (TREK travel planner plugin)');
});

test('the About text is the summary plus a Markdown link that survives odd characters', () => {
  const text = aboutText({ summary: '1. FC Example *is* a [club] <b>.', url: 'https://en.wikipedia.org/wiki/Noma_(restaurant)' });
  assert.equal(text, '1\\. FC Example \\*is\\* a \\[club] \\<b>.\n\n[Wikipedia](https://en.wikipedia.org/wiki/Noma_%28restaurant%29)');
  assert.equal(hasWikipediaLink(text), true);
  assert.equal(hasWikipediaLink('Our own note, see https://example.com'), false);
});

test('searchArticles lists matches in search order, from the first language that has any', async () => {
  const { fetchImpl, calls } = stubFetch((p, host) =>
    host === 'da.wikipedia.org'
      ? []
      : [page('Round Tower (Copenhagen)', { index: 2 }), page('Rundetaarn', { index: 1, description: 'tower in Copenhagen' })],
  );
  const results = await searchArticles('  rundetårn  ', ['da', 'en'], { fetchImpl });
  assert.deepEqual(results.map((r) => r.title), ['Rundetaarn', 'Round Tower (Copenhagen)']);
  assert.deepEqual(results[0], { title: 'Rundetaarn', description: 'tower in Copenhagen', lang: 'en' });
  assert.equal(calls[0].params.gsrsearch, 'rundetårn');
  assert.deepEqual(await searchArticles('   ', ['en'], { fetchImpl }), []);
});

test('fetchArticle reads one article by title and refuses an unusable language', async () => {
  const { fetchImpl, calls } = stubFetch(() => [page('Rundetaarn')]);
  const result = await fetchArticle('Rundetaarn', 'en', { fetchImpl });
  assert.equal(result.title, 'Rundetaarn');
  assert.equal(result.lang, 'en');
  assert.equal(calls[0].params.titles, 'Rundetaarn');
  assert.equal(await fetchArticle('Rundetaarn', 'evil.example/', { fetchImpl }), null);
  assert.equal(calls.length, 1);
});

test('an article whose title is only part of the place name is not taken for the place', async () => {
  const far = { coordinates: [{ lat: 35.7, lon: 139.71, primary: true }] };
  const isetan = { name: 'Isetan Shinjuku', lat: 35.691574, lng: 139.704647 };
  // By name: "Shinjuku" (the ward) and "Isetan" (the chain) both only cover part of the name.
  let stub = stubFetch((p) => (p.generator === 'search' ? [page('Shinjuku', far), page('Isetan', far)] : []));
  assert.equal(await lookupPlace(isetan, ['en'], { fetchImpl: stub.fetchImpl }), null);
  // Next to the pin, a title that starts the name is the place ("Louvre Museum" -> "Louvre") ...
  stub = stubFetch((p) => (p.generator === 'geosearch' ? [page('Louvre')] : []));
  assert.equal((await lookupPlace({ name: 'Louvre Museum', lat: 48.86, lng: 2.33 }, ['en'], { fetchImpl: stub.fetchImpl })).title, 'Louvre');
  stub = stubFetch((p) => (p.generator === 'geosearch' ? [page('British Museum')] : []));
  assert.equal((await lookupPlace({ name: 'The British Museum', lat: 51.5, lng: -0.1 }, ['en'], { fetchImpl: stub.fetchImpl })).title, 'British Museum');
  // ... and one that only ends it is the area ("Isetan Shinjuku" -> "Shinjuku").
  stub = stubFetch((p) => (p.generator === 'geosearch' ? [page('Shinjuku')] : []));
  assert.equal(await lookupPlace(isetan, ['en'], { fetchImpl: stub.fetchImpl }), null);
  // A title longer than the name is still fine either way ("Tivoli" -> "Tivoli Gardens").
  stub = stubFetch((p) => (p.generator === 'search' ? [page('Tivoli Gardens', { coordinates: [{ lat: 55.67, lon: 12.57, primary: true }] })] : []));
  assert.equal((await lookupPlace({ name: 'Tivoli', lat: 55.6737, lng: 12.5681 }, ['en'], { fetchImpl: stub.fetchImpl })).title, 'Tivoli Gardens');
});
