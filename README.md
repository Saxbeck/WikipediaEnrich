# Wikipedia Enrich

A [TREK](https://github.com/liketrek/TREK) plugin that fills a place's **About the place** text with a short
Wikipedia summary and a link to the article.

![The Wikipedia card on a place](./docs/screenshot.png)

## What it does

When you open a place in a trip, the plugin looks for the Wikipedia article about that place.

- **An empty About text is filled in.** The plugin writes a two-to-three sentence summary and a `Wikipedia`
  link to the article into the place's About text (the "About the place" field of the edit form, shown as
  *Description* in the details, under the name in the places list and the day plan, and in the PDF).
- **Text that is already there is left alone.** The Wikipedia card in the place's details then has an arrow
  that unfolds the summary and a **Use as About text** button, which replaces the text after asking.
- **A button opens the article.** The card is a single **Read on Wikipedia** button by default; an
  instance setting makes it larger (see [Card size](#card-size)).

The summary is the opening of the article cut at a sentence boundary (at most about 360 characters), not the
whole text. The automatic fill happens once per place: clear the About text afterwards and it stays cleared.
It needs the right to edit the place; members who may only view a trip just see the card.

An article is only used when it is clearly about the place:

1. Articles pinned within 1 km of the place whose title matches the place's name.
2. Otherwise a search by name, accepted only on a close title match that is not pinned more than 25 km away.
   A café called "Paris" in Copenhagen does not get the article about Paris.
   An article that covers only part of the name is not enough either: "Isetan Shinjuku" does not get the
   article about Shinjuku.
3. A place whose website already is a Wikipedia link uses that article directly.

Places without a matching article are not changed. Their card says so and offers **Search Wikipedia**: a
search box, filled with the place's name, that lists up to five articles. Picking one makes it the place's
article from then on, and an empty About text is filled from it. The pick is stored on the place, so it
needs the right to edit the place to last beyond the current view.

The search button next to **Read on Wikipedia** opens the same search for a place that already has an
article, to swap a wrong match. Picking another article also rewrites an About text that came from
Wikipedia; text you wrote yourself is never touched. **No article fits this place** removes the article
and its About text, and the place stays without one.

The summary is written in the user's TREK language when Wikipedia has the article in that language, and in
English otherwise. Answers are cached on the place for 30 days (3 days when nothing was found) and looked up
again when the place is renamed or moved.

## Card size

The card sits at the bottom of a place's details. **Card size** in the instance settings picks how much
room it takes there:

| Size | Shows | Height in the details |
|---|---|---|
| Button (default) | Only the **Read on Wikipedia** button | about 50 px |
| Slim | The article's title on one line, with a link icon | about 44 px |
| Compact | Title and short description, with a link icon | about 54 px |
| Full | A heading, title, short description and a full-size button | about 150 px |

In the three smaller sizes the summary and **Use as About text** stay folded behind an arrow, which is only
there when the summary is not already the place's About text. Full shows them without a click. TREK draws
the box around every plugin card and keeps it visible, so the card cannot be hidden completely.

## Screenshots

`docs/screenshot.png` shows the card at its default size for the Eiffel Tower in the SDK's preview frame,
for a place whose About text has not been filled, with the summary unfolded.

## Permissions

| Permission | Why |
|---|---|
| `db:read:trips` | Reads the opened place's name, coordinates, website and About text to find its article and to see whether the About text is empty. |
| `db:write:places` | Writes the summary into the place's About text. Only that one field is changed, and only for users who may edit the place. |
| `db:meta` | Caches the found summary on the place, in storage private to this plugin, so Wikipedia is not asked again on every view, notes that the About text was filled once, and remembers an article picked by hand. |
| `http:outbound:*.wikipedia.org` | Calls the Wikipedia API. The subdomain is the language edition (`en.`, `de.`, `fr.` ...), which depends on each user's language. |

The place's name and coordinates, and whatever is typed into the card's search box, are sent to Wikipedia as search terms. No user or trip information is sent.

## Setup

1. Install: pick the plugin on **Admin → Plugins → Discover** when your TREK uses our registry
   ([Saxbeck/trek-plugins](https://github.com/Saxbeck/trek-plugins)), or use **Upload plugin** and choose
   `plugin.zip` from the [latest release](https://github.com/Saxbeck/WikipediaEnrich/releases/latest).
2. Review the four permissions and turn on **Enable plugin**.
3. Open any place in a trip. Its About text is filled in, and the Wikipedia card appears at the bottom of
   the place's details.

Instance settings (plugin row → **⋯ → Instance settings**):

| Setting | Default | Meaning |
|---|---|---|
| Card size | Button | How large the Wikipedia card is in a place's details: Button, Slim, Compact or Full. See [Card size](#card-size). |
| Fill empty About texts automatically | on | Off: nothing is written until someone presses **Use as About text** on the card. |
| Wikipedia language | `auto` | `auto` follows each user's TREK language. Set a code such as `en`, `de` or `fr` to use one edition for everyone. English is tried when that edition has no article. |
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

## Release

1. Raise `version` in `trek-plugin.json` and `package.json`, commit and push.
2. Run **Actions → Release → Run workflow**, or push the tag (`git tag v1.2.3 && git push origin v1.2.3`).

The workflow runs the tests, packs the plugin and publishes `plugin.zip` as a GitHub release. Our registry
picks the release up within the hour, and TREK then offers it as an update. A version is released once: the
registry pins the zip's checksum, so the workflow refuses to replace an existing release.

## License

No license has been chosen for the plugin's code yet. Summaries are text from Wikipedia, available under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); the About text and the card link to the
article they come from.
