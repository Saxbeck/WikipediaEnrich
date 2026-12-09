// The two routes against a small stand-in for TREK's `ctx`. No network, no SDK needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// TREK injects `trek-plugin-sdk` into the plugin process; here definePlugin is the identity.
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'trek-plugin-sdk' ? { definePlugin: (def) => def } : realLoad.call(this, request, ...rest);
};
const plugin = require('../server/index.js');
Module._load = realLoad;

const ARTICLE = {
  pageid: 1,
  ns: 0,
  title: 'Eiffel Tower',
  description: 'Tower in Paris, France',
  extract: 'The Eiffel Tower is a lattice tower in Paris, France. It was built from 1887 to 1889.',
  canonicalurl: 'https://en.wikipedia.org/wiki/Eiffel_Tower',
};
const ABOUT =
  'The Eiffel Tower is a lattice tower in Paris, France. It was built from 1887 to 1889.\n\n' +
  '[Wikipedia](https://en.wikipedia.org/wiki/Eiffel_Tower)';

/** A trip with one place, as much of `ctx` as the plugin uses, and a Wikipedia that knows one article. */
function setup({ description, config = {}, canEdit = true } = {}) {
  const place = { id: 7, trip_id: 3, name: 'Eiffel Tower', lat: 48.8584, lng: 2.2945, description };
  const meta = new Map();
  const writes = [];
  let lookups = 0;
  const ctx = {
    config: { language: 'auto', auto_fill: true, ...config },
    log: { info() {}, warn() {}, error() {} },
    trips: { getPlaces: async (tripId) => (tripId === 3 ? [{ ...place }] : []), listMine: async () => [{ id: 3 }] },
    places: {
      update: async (tripId, placeId, input) => {
        if (!canEdit) throw new Error('RESOURCE_FORBIDDEN: place_edit required');
        writes.push({ tripId, placeId, input });
        Object.assign(place, input);
        return place;
      },
    },
    meta: {
      get: async (type, id, key) => meta.get(`${type}:${id}:${key}`) ?? null,
      set: async (type, id, key, value) => {
        if (!canEdit) throw new Error('RESOURCE_FORBIDDEN: place_edit required');
        meta.set(`${type}:${id}:${key}`, value);
      },
    },
  };
  const fetchStub = async () => {
    lookups += 1;
    return { ok: true, status: 200, json: async () => ({ query: { pages: [ARTICLE] } }) };
  };
  const route = (method, path) => plugin.routes.find((r) => r.method === method && r.path === path);
  const call = async (method, path, payload) => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchStub;
    try {
      const req = method === 'GET' ? { query: payload } : { body: payload };
      const res = await route(method, path).handler(req, ctx);
      assert.equal(res.status, 200);
      return JSON.parse(res.body);
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  return {
    place,
    writes,
    meta,
    search: (extra) => call('GET', '/search', { placeId: '7', tripId: '3', lang: 'en', ...extra }),
    pick: (extra) => call('POST', '/pick', { placeId: '7', tripId: '3', lang: 'en', ...extra }),
    lookups: () => lookups,
    summary: (extra) => call('GET', '/summary', { placeId: '7', tripId: '3', lang: 'en', ...extra }),
    about: (extra) => call('POST', '/about', { placeId: '7', tripId: '3', lang: 'en', ...extra }),
  };
}

test('reading the summary never writes, and asks for the fill when About is empty', async () => {
  const t = setup();
  const data = await t.summary();
  assert.equal(data.state, 'found');
  assert.equal(data.about, 'empty');
  assert.equal(data.autoFill, true);
  assert.equal(t.writes.length, 0);
});

test('the automatic fill writes the summary and a link into the About text', async () => {
  const t = setup();
  const data = await t.about({ auto: true });
  assert.equal(data.written, true);
  assert.equal(data.about, 'wikipedia');
  assert.deepEqual(t.writes, [{ tripId: 3, placeId: 7, input: { description: ABOUT } }]);
  // From now on the card reports the text as in place and asks for nothing more.
  const again = await t.summary();
  assert.equal(again.about, 'wikipedia');
  assert.equal(again.autoFill, false);
  assert.equal(t.lookups(), 1, 'the second request is served from the cache on the place');
});

test('an About text the user cleared after the fill is not filled again on its own', async () => {
  const t = setup();
  await t.about({ auto: true });
  t.place.description = '';
  const data = await t.summary();
  assert.equal(data.about, 'empty');
  assert.equal(data.autoFill, false);
  assert.equal((await t.about({ auto: true })).written, undefined);
  assert.equal(t.writes.length, 1);
  // Asking for it by hand still works.
  assert.equal((await t.about({ replace: true })).written, true);
  assert.equal(t.place.description, ABOUT);
});

test("someone's own About text is only replaced when asked to", async () => {
  const t = setup({ description: 'Our own note.' });
  const read = await t.summary();
  assert.equal(read.about, 'other');
  assert.equal(read.autoFill, false);
  assert.equal((await t.about({ auto: true })).about, 'other');
  assert.equal((await t.about({})).about, 'other');
  assert.equal(t.place.description, 'Our own note.');
  const replaced = await t.about({ replace: true });
  assert.equal(replaced.written, true);
  assert.equal(t.place.description, ABOUT);
});

test('a member who may not edit the place gets the summary and no write', async () => {
  const t = setup({ canEdit: false });
  const data = await t.about({ auto: true });
  assert.equal(data.state, 'found');
  assert.equal(data.written, false);
  assert.equal(data.about, 'empty');
  assert.equal(t.place.description, undefined);
});

test('with the automatic fill switched off, nothing is written until asked', async () => {
  const t = setup({ config: { auto_fill: false } });
  assert.equal((await t.summary()).autoFill, false);
  assert.equal((await t.about({ auto: true })).written, undefined);
  assert.equal(t.writes.length, 0);
  assert.equal((await t.about({ replace: true })).written, true);
});

test('a place the user cannot read, or no place at all, is reported as such', async () => {
  const t = setup();
  assert.deepEqual(await t.summary({ placeId: '999' }), { state: 'no-place', size: 'button' });
  assert.deepEqual(await t.summary({ placeId: undefined }), { state: 'no-place', size: 'button' });
  assert.deepEqual(await t.about({ placeId: '999', replace: true }), { state: 'no-place', size: 'button' });
  assert.equal(t.writes.length, 0);
});

test('every answer carries the card size, which is "button" unless the admin picks another', async () => {
  assert.equal((await setup().summary()).size, 'button');
  assert.equal((await setup({ config: { card_size: 'compact' } }).summary()).size, 'compact');
  assert.equal((await setup({ config: { card_size: 'Full' } }).about()).size, 'full');
  assert.equal((await setup({ config: { card_size: 'huge' } }).summary()).size, 'button');
});

test('searching by hand lists articles, by the place name unless other words are given', async () => {
  const t = setup({ description: 'Our own note.' });
  const byName = await t.search();
  assert.equal(byName.state, 'results');
  assert.equal(byName.query, 'Eiffel Tower');
  assert.deepEqual(byName.results, [{ title: 'Eiffel Tower', description: 'Tower in Paris, France', lang: 'en' }]);
  assert.equal((await t.search({ q: '  iron lady  ' })).query, 'iron lady');
  assert.equal(t.writes.length, 0);
  assert.equal((await t.search({ placeId: '999' })).state, 'no-place');
});

test('a picked article becomes the place\'s article and is remembered', async () => {
  const t = setup();
  const data = await t.pick({ title: 'Eiffel Tower', articleLang: 'en' });
  assert.equal(data.state, 'found');
  assert.equal(data.url, 'https://en.wikipedia.org/wiki/Eiffel_Tower');
  assert.equal(data.written, true); // the About text was empty: the pick fills it
  assert.equal(t.place.description, ABOUT);
  assert.equal(t.meta.get('place:7:pick').title, 'Eiffel Tower');
  // The next view needs no lookup: the pick was cached as the summary.
  const before = t.lookups();
  assert.equal((await t.summary()).title, 'Eiffel Tower');
  assert.equal(t.lookups(), before);
});

test('a pick needs a title and a usable language', async () => {
  const t = setup();
  assert.equal((await t.pick({ title: '', articleLang: 'en' })).state, 'none');
  assert.equal((await t.pick({ title: 'Eiffel Tower', articleLang: 'not a language' })).state, 'none');
  assert.equal((await t.pick({ title: 'Eiffel Tower', articleLang: 'en', placeId: '999' })).state, 'no-place');
});

const OTHER_ARTICLE_ABOUT = 'Shinjuku is a special ward of Tokyo.\n\n[Wikipedia](https://en.wikipedia.org/wiki/Shinjuku)';

test('picking another article rewrites an About text that came from Wikipedia, never the user\'s own', async () => {
  const wrong = setup({ description: OTHER_ARTICLE_ABOUT });
  const data = await wrong.pick({ title: 'Eiffel Tower', articleLang: 'en' });
  assert.equal(data.written, true);
  assert.equal(data.about, 'wikipedia');
  assert.equal(wrong.place.description, ABOUT);

  const own = setup({ description: 'Our own note.' });
  const kept = await own.pick({ title: 'Eiffel Tower', articleLang: 'en' });
  assert.equal(kept.about, 'other');
  assert.equal(own.writes.length, 0);

  const off = setup({ config: { auto_fill: false } });
  assert.equal((await off.pick({ title: 'Eiffel Tower', articleLang: 'en' })).about, 'empty');
  assert.equal(off.writes.length, 0);
});

test('"no article fits" is remembered, clears a Wikipedia About text and stops the lookup', async () => {
  const t = setup({ description: OTHER_ARTICLE_ABOUT });
  assert.deepEqual(await t.pick({ none: true }), { state: 'none', size: 'button' });
  assert.equal(t.place.description, '');
  assert.deepEqual(t.meta.get('place:7:pick').none, true);
  const before = t.lookups();
  assert.equal((await t.summary()).state, 'none');
  assert.equal(t.lookups(), before);

  const own = setup({ description: 'Our own note.' });
  await own.pick({ none: true });
  assert.equal(own.place.description, 'Our own note.');
});
