# Wikipedia Enrich

A [TREK](https://github.com/liketrek/TREK) plugin that adds a short Wikipedia summary, and a button to open the
article, to a place's details.

![The Wikipedia card on a place](./docs/screenshot.png)

## What it does

When you open a place in a trip, the plugin looks for the Wikipedia article about that place and shows a card
with the article's title, a two-to-three sentence summary and a **Read on Wikipedia** button. The summary is
the opening of the article cut at a sentence boundary (at most about 360 characters), not the whole text.

An article is only shown when it is clearly about the place:

1. Articles pinned within 1 km of the place whose title matches the place's name.
2. Otherwise a search by name, accepted only on a close title match that is not pinned more than 25 km away.
   A café called "Paris" in Copenhagen does not get the article about Paris.
3. A place whose website already is a Wikipedia link uses that article directly.

Places without a matching article show a one-line note instead.

The summary is written in the user's TREK language when Wikipedia has the article in that language, and in
English otherwise. Answers are cached on the place for 30 days (3 days when nothing was found) and looked up
again when the place is renamed or moved.

## Screenshots

`docs/screenshot.png` shows the card for the Eiffel Tower in the SDK's preview frame.

## Permissions

| Permission | Why |
|---|---|
| `db:read:trips` | Reads the opened place's name, coordinates and website to find its article. Nothing is changed. |
| `db:meta` | Caches the found summary on the place, in storage private to this plugin, so Wikipedia is not asked again on every view. |
| `http:outbound:*.wikipedia.org` | Calls the Wikipedia API. The subdomain is the language edition (`en.`, `de.`, `da.` ...), which depends on each user's language. |

The place's name and coordinates are sent to Wikipedia as search terms. No user or trip information is sent.

## Setup

1. Install: **Admin → Plugins → Upload plugin** and choose `plugin.zip` (see [Build](#build)), or pick the
   plugin on the Discover tab once it is in the registry.
2. Review the three permissions and turn on **Enable plugin**.
3. Open any place in a trip. The Wikipedia card appears in the place's details.

Instance settings (plugin row → **⋯ → Instance settings**):

| Setting | Default | Meaning |
|---|---|---|
| Wikipedia language | `auto` | `auto` follows each user's TREK language. Set a code such as `en`, `de` or `da` to use one edition for everyone. English is tried when that edition has no article. |
| Contact for Wikipedia | empty | A URL or email address for your instance. Wikipedia's API asks clients to identify themselves and throttles those that do not; the value is sent in the `User-Agent` header of the plugin's requests. |

Requires TREK 4.0 or newer.

## Build

```bash
npm test                      # unit tests, no network
npx trek-plugin-sdk dev       # http://localhost:4317/preview with hot reload
npx trek-plugin-sdk pack      # writes plugin.zip for Admin → Plugins → Upload
```

The dev preview has no place to open, so `dev-fixtures.json` names one (`config.previewPlaceId`) from its
sample trip. Change the id there to preview another sample place.

## License

No license has been chosen for the plugin's code yet. Summaries are text from Wikipedia, available under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); the card credits Wikipedia and links to the
article.
