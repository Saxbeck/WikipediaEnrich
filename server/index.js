// Plugin entry: runs in an isolated child process. `ctx` is the only way to reach TREK.
const { definePlugin } = require('trek-plugin-sdk');
const { lookupPlace, wikiLang } = require('./wikipedia');

const CACHE_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const HIT_TTL_MS = 30 * DAY_MS; // an article's lead rarely changes
const MISS_TTL_MS = 3 * DAY_MS; // retry sooner: the article may get written or the pin fixed
const MAX_TRIPS_TO_SCAN = 30;

// Every outcome is a 200 with a `state`, so the widget reads the same answer whether the
// host passes a non-2xx body through or turns it into a rejected invoke().
function reply(body) {
  return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

function toId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** The languages to try, in order: the configured one (or the viewer's), then English. */
function languagesFor(ctx, requested) {
  const configured = String((ctx.config && ctx.config.language) || 'auto').trim().toLowerCase();
  const first = wikiLang(configured === 'auto' ? requested : configured) || 'en';
  return first === 'en' ? ['en'] : [first, 'en'];
}

/** Read a place the acting user may see. TREK checks trip membership on every read. */
async function findPlace(ctx, tripId, placeId) {
  if (tripId) {
    const places = await ctx.trips.getPlaces(tripId);
    return places.find((p) => p.id === placeId) || null;
  }
  // No trip in the widget context: look through the user's own trips.
  const trips = await ctx.trips.listMine();
  for (const trip of trips.slice(0, MAX_TRIPS_TO_SCAN)) {
    const places = await ctx.trips.getPlaces(trip.id);
    const place = places.find((p) => p.id === placeId);
    if (place) return place;
  }
  return null;
}

/** Changes when the place is renamed or moved, which invalidates the cached answer. */
function fingerprint(place) {
  const round = (n) => (Number.isFinite(n) ? Number(n).toFixed(4) : '');
  return [place.name || '', round(place.lat), round(place.lng), place.website || ''].join('|');
}

async function readCache(ctx, place, key) {
  try {
    const hit = await ctx.meta.get('place', place.id, key);
    if (!hit || hit.v !== CACHE_VERSION || hit.fp !== fingerprint(place)) return undefined;
    const ttl = hit.result ? HIT_TTL_MS : MISS_TTL_MS;
    return Date.now() - hit.at < ttl ? hit.result : undefined;
  } catch {
    return undefined; // the cache is a nicety; never fail the request over it
  }
}

async function writeCache(ctx, place, key, result) {
  try {
    await ctx.meta.set('place', place.id, key, { v: CACHE_VERSION, fp: fingerprint(place), at: Date.now(), result });
  } catch (err) {
    ctx.log.warn(`could not cache the summary for place ${place.id}: ${err && err.message}`);
  }
}

module.exports = definePlugin({
  routes: [
    {
      // GET /summary?placeId=..&tripId=..&lang=..
      // -> { state: 'found', title, description, summary, url, lang }
      //  | { state: 'none' }         no matching article
      //  | { state: 'no-place' }     no place given, or not one this user can read
      //  | { state: 'unavailable' }  Wikipedia could not be reached
      method: 'GET',
      path: '/summary',
      auth: true,
      async handler(req, ctx) {
        const query = req.query || {};
        // `previewPlaceId` only exists in dev-fixtures.json: the SDK's /preview page sends
        // no place, so this gives the dev preview one to show. TREK always sends placeId.
        const placeId = toId(query.placeId) || toId(ctx.config && ctx.config.previewPlaceId);
        if (!placeId) return reply({ state: 'no-place' });

        let place;
        try {
          place = await findPlace(ctx, toId(query.tripId), placeId);
        } catch (err) {
          ctx.log.warn(`could not read place ${placeId}: ${err && err.message}`);
        }
        if (!place) return reply({ state: 'no-place' });

        const langs = languagesFor(ctx, query.lang);
        const cacheKey = `summary:${langs[0]}`;
        const cached = await readCache(ctx, place, cacheKey);
        if (cached !== undefined) return reply(cached ? { state: 'found', ...cached } : { state: 'none' });

        let result;
        try {
          result = await lookupPlace(place, langs, { contact: ctx.config && ctx.config.contact });
        } catch (err) {
          // fetch reports a blocked or failed connection as "fetch failed"; the cause says why.
          const cause = err && err.cause && err.cause.message ? ` (${err.cause.message})` : '';
          ctx.log.warn(`Wikipedia lookup failed for place ${placeId}: ${err && err.message}${cause}`);
          return reply({ state: 'unavailable' });
        }
        await writeCache(ctx, place, cacheKey, result);
        return reply(result ? { state: 'found', ...result } : { state: 'none' });
      },
    },
  ],
});
