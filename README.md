# beatsaver-stats

Collects the stats of my BeatSaver maps every day and shows them on a GitHub Pages site. No build step, no dependencies.

[collect.yml](.github/workflows/collect.yml) runs [collect.mjs](collect.mjs) every 3 hours and just after midnight, then
publishes the site. Each run overwrites the numbers of the current day (Amsterdam time), so a late or failed run doesn't
lose the day. To take a snapshot right now: Actions → Collect and publish → Run workflow.

| File in `data/` | Contents |
| --- | --- |
| `totals.json` | Profile totals per day. Up to 24 December 2026 they come from an older spreadsheet. |
| `daily/YYYY-MM.json` | Per day and map: `[upvotes, downvotes, rating, reviews]`. Starts on 25 December 2026. |
| `maps.json` | Name, upload date, cover and status of each map. Upload events come from here. |
| `packs.json` | My playlists. Packs are the curated ones, plus those with a "Pack release" event. |
| `pack-maps.json`, `pack-daily/` | The same as `maps.json` and `daily/`, for maps by others in my packs. They don't count towards my totals. |
| `planned-packs.json` | Packs made on the site before their playlist is public: their maps, and later the playlist they became. |
| `auto-events.json` | Rankings, new versions and removals noticed by the collector. |
| `events.json` | Events added by hand on the site. |

## Adding events

Click "Unlock editing" on the site and paste a fine-grained access token of the account that owns this repository, with
access to only this repository and Contents set to Read and write. The token is stored only in that browser.

## Trying changes locally

    deno run --allow-net --allow-read --allow-write dev.ts

Open http://localhost:8123. Events you save there are written to `data/` on disk.
