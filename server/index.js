// Plugin entry: runs in an isolated child process. `ctx` is the only way to reach TREK.
const { definePlugin } = require('trek-plugin-sdk');
const { lookupPlace, wikiLang, aboutText, hasWikipediaLink } = require('./wikipedia');

const CACHE_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const HIT_TTL_MS = 30 * DAY_MS; // an article's lead rarely changes
const MISS_TTL_MS = 3 * DAY_MS; // retry sooner: the article may get written or the pin fixed
const MAX_TRIPS_TO_SCAN = 30;
// Plugin-private note on a place: "the About text was filled from Wikipedia once".
const FILLED_KEY = 'about';

// The card's sizes (instance setting "Card size"), smallest last. The widget draws them.
const CARD_SIZES = ['full', 'compact', 'slim', 'button'];
const DEFAULT_CARD_SIZE = 'button';

function cardSize(ctx) {
  const value = String((ctx.config && ctx.config.card_size) || '').trim().toLowerCase();
  return CARD_SIZES.includes(value) ? value : DEFAULT_CARD_SIZE;
}

// Every outcome is a 200 with a `state`, because the host turns a non-2xx answer into a
// rejected invoke() and the widget would lose the body. Each answer also carries the card
// `size`, so the widget needs no second request to learn how to draw itself.
function reply(ctx, body) {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, size: cardSize(ctx) }),
  };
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

function autoFillEnabled(ctx) {
  const value = ctx.config ? ctx.config.auto_fill : undefined;
  return !(value === false || value === 'false' || value === 0);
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

// Storing on a place needs the user's right to edit it, so for a read-only member this
// fails on every view. That is expected and costs only a repeated lookup, so it is silent.
async function remember(ctx, place, key, value) {
  try {
    await ctx.meta.set('place', place.id, key, value);
  } catch {
    // see above
  }
}

/**
 * The place a request is about and its Wikipedia article.
 * Returns `{ place, tripId, result }` (result null: no article), or `{ state }` when there
 * is nothing to show: 'no-place' or 'unavailable'.
 */
async function resolve(ctx, input) {
  // `previewPlaceId` only exists in dev-fixtures.json: the SDK's /preview page sends no
  // place, so this gives the dev preview one to show. TREK always sends placeId.
  const placeId = toId(input.placeId) || toId(ctx.config && ctx.config.previewPlaceId);
  if (!placeId) return { state: 'no-place' };

  let place = null;
  try {
    place = await findPlace(ctx, toId(input.tripId), placeId);
  } catch (err) {
    ctx.log.warn(`could not read place ${placeId}: ${err && err.message}`);
  }
  if (!place) return { state: 'no-place' };
  const tripId = toId(place.trip_id) || toId(input.tripId);

  const langs = languagesFor(ctx, input.lang);
  const cacheKey = `summary:${langs[0]}`;
  const cached = await readCache(ctx, place, cacheKey);
  if (cached !== undefined) return { place, tripId, result: cached };

  let result;
  try {
    result = await lookupPlace(place, langs, { contact: ctx.config && ctx.config.contact });
  } catch (err) {
    // fetch reports a blocked or failed connection as "fetch failed"; the cause says why.
    const cause = err && err.cause && err.cause.message ? ` (${err.cause.message})` : '';
    ctx.log.warn(`Wikipedia lookup failed for place ${placeId}: ${err && err.message}${cause}`);
    return { state: 'unavailable' };
  }
  await remember(ctx, place, cacheKey, { v: CACHE_VERSION, fp: fingerprint(place), at: Date.now(), result });
  return { place, tripId, result };
}

/**
 * What the place's "About the place" text (its `description`) holds right now:
 * 'empty', 'wikipedia' (it links to a Wikipedia article already) or 'other' (someone's own text).
 */
function aboutState(place) {
  const text = String(place.description || '').trim();
  if (!text) return 'empty';
  return hasWikipediaLink(text) ? 'wikipedia' : 'other';
}

/** Once filled, an About text the user then clears stays cleared. */
async function wasFilledBefore(ctx, place) {
  try {
    return !!(await ctx.meta.get('place', place.id, FILLED_KEY));
  } catch {
    return false;
  }
}

function found(ctx, result, about, extra) {
  return reply(ctx, { state: 'found', ...result, about, autoFill: false, ...extra });
}

module.exports = definePlugin({
  routes: [
    {
      // GET /summary?placeId=..&tripId=..&lang=..   (reads only)
      // -> { state: 'found', title, description, summary, url, lang, about, autoFill, size }
      //      about:    'empty' | 'wikipedia' | 'other', see aboutState
      //      autoFill: the widget should now POST /about to fill the empty About text
      //  | { state: 'none' }         no matching article
      //  | { state: 'no-place' }     no place given, or not one this user can read
      //  | { state: 'unavailable' }  Wikipedia could not be reached
      //    size: 'full' | 'compact' | 'slim' | 'button', on every answer, see cardSize
      method: 'GET',
      path: '/summary',
      auth: true,
      async handler(req, ctx) {
        const r = await resolve(ctx, req.query || {});
        if (r.state) return reply(ctx, { state: r.state });
        if (!r.result) return reply(ctx, { state: 'none' });
        const about = aboutState(r.place);
        const autoFill = about === 'empty' && autoFillEnabled(ctx) && !(await wasFilledBefore(ctx, r.place));
        return found(ctx, r.result, about, { autoFill });
      },
    },
    {
      // POST /about { placeId, tripId, lang, replace?, auto? }
      // Writes the summary and a link to the article into the place's About text.
      // An About text that already has content is only replaced with `replace: true`.
      // -> the /summary answer, plus `written: true | false` when a write was attempted.
      method: 'POST',
      path: '/about',
      auth: true,
      async handler(req, ctx) {
        const input = req.body && typeof req.body === 'object' ? req.body : {};
        const r = await resolve(ctx, input);
        if (r.state) return reply(ctx, { state: r.state });
        if (!r.result) return reply(ctx, { state: 'none' });

        const about = aboutState(r.place);
        if (about !== 'empty' && input.replace !== true) return found(ctx, r.result, about);
        // The automatic fill runs once per place and only while the admin has it switched on.
        if (input.auto === true && (!autoFillEnabled(ctx) || (await wasFilledBefore(ctx, r.place)))) {
          return found(ctx, r.result, about);
        }

        try {
          // TREK applies the user's own right to edit the place and tells every open client.
          await ctx.places.update(r.tripId, r.place.id, { description: aboutText(r.result) });
        } catch (err) {
          ctx.log.info(`could not write the About text of place ${r.place.id}: ${err && err.message}`);
          return found(ctx, r.result, about, { written: false });
        }
        await remember(ctx, r.place, FILLED_KEY, { at: Date.now(), url: r.result.url });
        return found(ctx, r.result, 'wikipedia', { written: true });
      },
    },
  ],
});
