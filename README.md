# beatsaver-stats

Collects the stats of my BeatSaver maps every day and shows them on a GitHub Pages site. No build step, no dependencies.

[collect.yml](.github/workflows/collect.yml) runs [collect.mjs](collect.mjs) every 3 hours and just after midnight, then
publishes the site. Each run overwrites the numbers of the current day (Amsterdam time), so a late or failed run doesn't
lose the day. After midnight, [collect-plays.mjs](collect-plays.mjs) also counts the plays of the day before. To take a snapshot right now: Actions → Collect and publish → Run workflow.

While the site is open, it also looks at the vote totals of the profile on BeatSaver every minute, and only if those changed at the
votes of all maps. That's only shown, not stored.

| File in `data/` | Contents |
| --- | --- |
| `totals.json` | Profile totals per day. Up to 24 December 2026 they come from an older spreadsheet. |
| `daily/YYYY-MM.json` | Per day and map: `[upvotes, downvotes, rating, reviews]`. Starts on 25 December 2026. |
| `maps.json` | Name, upload date, cover and status of each map. Upload events come from here. |
| `packs.json` | My playlists. Packs are the curated ones, plus those with a "Pack release" event. |
| `pack-maps.json`, `pack-daily/` | The same as `maps.json` and `daily/`, for maps by others in my packs. They don't count towards my totals. |
| `planned-packs.json` | Packs made on the site before their playlist is public: their maps, and later the playlist they became. |
| `plays/YYYY-MM.json` | Per day and map: `[new on both sites, new only on BeatLeader, new only on ScoreSaber, improved, ScoreSaber total, BeatLeader total]`. |
| `plays-estimated.json` | Per map: the new plays per day before the exact counting started, with each player's latest score as their new play, and how many of those were on both sites or only on ScoreSaber. From a one-time run of [import-plays.mjs](import-plays.mjs). |
| `play-boards.json` | The last known number of scores per difficulty, to compare with the next day. |
| `plays-failed.json` | How often counting the plays of a day failed. It's tried at most 3 times a day, spread out. Delete this file to try again sooner. |
| `auto-events.json` | Rankings, new versions and removals noticed by the collector. |
| `events.json` | Events added by hand on the site. |

## Plays

A new play is a player's first score on a difficulty, on ScoreSaber or BeatLeader. Players on both sites count once. Improved scores
come from BeatLeader only: ScoreSaber can't list scores by date, so finding them there would take thousands of requests every day.
The rules are in [count-plays.mjs](count-plays.mjs). A counted day never changes. Known limits:

- Some players have a different id on each site, and count twice if their name and time don't match either.
- Scores that ScoreSaber removes can hide new ones from players who are only there.
- After a late run, ScoreSaber-only scores from after midnight count for the day before.

## Adding events

Click "Unlock editing" on the site and paste a fine-grained access token of the account that owns this repository, with
access to only this repository and Contents set to Read and write. The token is stored only in that browser.

## Trying changes locally

    deno run --allow-net --allow-read --allow-write dev.ts

Open http://localhost:8123. Events you save there are written to `data/` on disk.
