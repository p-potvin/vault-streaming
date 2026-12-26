# vault-streaming — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sat, 26 Dec 2026 04:18 (Claude Opus 5.6: signed installer, 2.40.1)

## Mandate

The VaultWares streaming client: TMDB discovery, debrid and Usenet resolution through Comet, library and watch
history, the player (transcode to a quality ceiling, audio-track picker, subtitles, clips, upscale), as an Electron
desktop app plus a web client for phones and tablets. Split out of vault-explorer in July 2026
(`EXTRACTION-NOTES.md`). Tailnet only.

## Live now

- **Web server on Clopeux-Desktop**: 2.40.0 since Thu, 24 Dec 2026 18:17 (page and OMDb season ratings checked there).
- **Desktop installer** 2.40.1 built there on Sat, 26 Dec 2026, signed, not installed:
  `dist\vault-streaming-setup-2.40.1.exe`. Each `npm run dist` takes the next third number (`package.json` is not
  rewritten) and removes the installers before it (`scripts/build-installer.cjs`).
- **Taste profile** `vault-streaming/default` in the shared store since Thu, 24 Dec 2026 16:12: 54 titles, all known to
  the catalog; 129 plays, 30 ratings, 24 on the watchlist.
- Web client: `web/server.js` on 8722, the **VaultStreamingWeb runnable** (vault-runnables; the old Windows task
  stays disabled on purpose). greencloud nginx serves `streaming.vaultwares.ca`, tailnet only (`web/service/`).
- Comet on OVH (`100.67.25.118`) holds the debrid keys; the app never calls a debrid service directly.
- **Comet's debrid client is our own StremThru** (since Sat, 12 Dec 2026): container `stremthru` in `/opt/vw-comet`,
  inside `comet-vpn`, on 127.0.0.1:8090, peering with the public instance off (`STREMTHRU_PEER_URI=-`). Before that,
  Comet used the public StremThru (its default `STREMTHRU_URL`), which received every debrid key.
- **AllDebrid API calls leave from Clopeux-Desktop**: AllDebrid refuses VPN exits ("Servers are not allowed"), so
  StremThru tunnels AllDebrid's API only (`STREMTHRU_STORE_TUNNEL=*:false,alldebrid:api`) through
  `web/service/debrid-egress-proxy.py`, the **Debrid Egress Proxy runnable** (100.71.101.21:8796; OVH peer and
  AllDebrid hosts only; firewall rule and tailnet ACL for OVH -> 8796). The video itself still comes over the VPN.
  If that runnable is down, StremThru exits at startup (it checks the tunnel's IP) and every debrid call fails.

## In flight

- None.

## Lately (older ones: `docs/state/SESSIONS.md`)

- **2.40.0** (branch `vw-claude/quality-switch`, Thu, 24 Dec 2026 18:16): **changing quality no longer goes through the source
  list.** A title reopened from its last source knew only that one, so the menu offered nothing but "Other sources…"; and a
  quality whose release failed fell over to another quality. Now `switchStreamQuality` (`js/streaming/rd-flow.js`) opens a
  release of the quality asked for (up to 4 tried), searching once when only the last source is known; the current stream plays
  on until the new link is ready. Position, audio language (the same track by title when there are several) and
  subtitles carry over, also for a source picked by hand and the "Original" badge. The list opens only when no release
  of that quality plays.
- **2.39.0** (branch `vw-claude/episodes-panel`, Thu, 24 Dec 2026 18:13): **the episodes panel goes from the control bar to the
  very top of the app**, with a light shade over the video; a click outside or Escape closes it and the video plays on (the
  app's bar can't be dragged meanwhile: Windows would keep its clicks). Phones keep their layout. Each episode: its
  description on two lines with "Show more", **IMDb's rating** and **the viewer's own**. IMDb's comes from OMDb, one request
  for the season looked at, kept a day; it is shown only when the air date or the name agrees, since IMDb and TMDB number
  some series differently. The catalog's episode `rating` is TMDB's vote: never label it IMDb. The viewer's is
  `appSettings.myEpisodeRatings` (`tv:<tmdb>:<season>:<episode>` -> 0-10), apart from `myRatings`, per device, and not in
  the user state shared between the apps. In the taste it counts for the series, by the average and by half, only when
  the series has no rating of its own. The pause icon has no gap any more (`js/icons.js`; the shared set still has it).
- **2.38.0** (branch `vw-claude/own-taste-per-device`, Thu, 24 Dec 2026): **the shared taste orders and explains the PC's
  For You only** (the desktop app and this machine's own requests, with the gateway on this machine). Any other device
  gets its own order and at most two reasons, genres it liked itself. The server decides (`sharedTaste`, `device`), never
  the client, and answers are kept per device. A request that can't be placed (unknown address, malformed device id) is
  now a device of its own, `other-<address>`; before, it read and wrote the PC's history, settings and taste. A new device
  no longer starts with a copy of the PC's Library, ratings, followed shows and series skips.
- **2.37.1** (branch `vw-claude/no-raw-link-first`, Thu, 24 Dec 2026): from the unmerged `vw-codex-midplay-reload`
  (15 Dec): **a stream no longer plays its raw link from 0:00 while the audio probe runs** (up to 12 s), then jumps to the
  transcode at the resume point, which looked like a reload and could overwrite the resume point. Desktop app and HLS
  clients; the MediaSource web clients had it since 2.21.8. The spinner now stays until it plays. Not checked: a real play.
  `feat/trailers-played-from-pc` (4 Dec) holds nothing more than `main` (#46). Both branches are kept.
- **2.37.0** (branch `vw-claude/not-for-me`, Thu, 24 Dec 2026): **"not for me" counts in the For You rows of the device
  that said it**, and of no other. The server adds the device's own live marks to `for-you:rows` (`notForMe`, read from its
  taste history; the desktop app does the same with the PC's): a title is in no row and counts as disliked, even on the
  watchlist; a genre is left out of every row; a person gets no row. `not_for_me_clear` undoes it at the next answer.
  `taste:summary` also lists the titles marked (`notForMe`).
- **2.36.0** (branch `vw-claude/search-by-meaning`, Thu, 24 Dec 2026): **a title search that is a description is
  answered by meaning too** ("movie where a man relives the same day" found nothing). Three words or more, page 1, and
  no known title holding them all: what the Ask bar's search finds goes after the word matches (`withMeaning` in
  `src/tmdb.js`). Not `GET /v1/find`: it has no votes floor, and a description then finds mostly obscure titles. Same `search-tmdb` channel, so every client has it.
- **2.35.0** (branch `vw-claude/for-you-desktop`, Thu, 24 Dec 2026): **For You on the desktop and in browsers**, a pill
  beside All (`js/for-you.js`; the iOS app and the TV had these rows, the desktop did not). The taste is read as those
  clients read it. A slow catalog read (over 12 s) costs its row, not the whole answer, and rows liked only by a rating
  are named from the catalog. The provider pills wrap instead of sliding under the search box in a narrow window.
- **2.34.0** (branch `vw-claude/for-you-shared-taste`, Thu, 24 Dec 2026): **For You asks the taste shared between the
  apps** (`POST /v1/taste-groups/general/score`, vault-raggae #259). `src/for-you.js` still builds the rows from the
  device's own taste; the shared score then orders titles inside a row, drops a "not for me" from any app, and leaves
  up to three `reasons` on a card. One request per answer (kept 10 min), 2.5 s at most; no route, no gateway or no
  answer: the rows as before.
- **2.33.0** (branch `vw-claude/device-taste`, Thu, 24 Dec 2026): **the TV, the phones and browsers have a taste
  history**. They only report where they are (`watch-history:set-progress`, 10 to 30 s apart) and save their settings;
  `web/device-taste.js` turns that into the template's plays, seeks and marks, so no client changes (no iOS build owed
  for it). One database per device, `devices/<device>/vault-streaming-taste.db`, started from what the device had
  already watched, rated and listed. Per device on purpose (michael, Tue, 22 Dec 2026): `vault-streaming/default` in the
  shared store is the PC's taste only.
- **2.32.0** (branch `vw-claude/taste-profile`, Thu, 24 Dec 2026): **the taste profile**. The web server builds a
  template v1 profile, with anti-taste, from `vault-streaming-taste.db` plus the ratings and the watchlist
  (`src/taste-profile.js`), and sends it to the shared store as `vault-streaming/default` (PUT, loopback). First look 2
  min after the start, then every 15 min; sent only when something changed, at most hourly, and once a day anyway.
  Titles are described by the catalog, one request at a time, kept a month (`title_facts` in the taste database).
  Ratings and watchlist become marks there (`syncMarks`): before, the 30 ratings of the PC were in no taste history.
  The watchlist weighs 1 (the template's `like` is 2.5): it says "I want to see it". `VW_TASTE_PUBLISH=0` turns it off.
- **Comet stream proxy off** (Wed 16 Dec 2026, operator's call, a trial): `PROXY_DEBRID_STREAM=False` in
  `/opt/vw-comet/.env.comet` (backup `.env.comet.bak-20261216-053156`); `/playback/` now redirects the player to the
  debrid link, so video goes debrid CDN -> PC instead of through comet-vpn and OVH. Revert: `True`, then
  `docker compose up -d comet`. Comet's API calls still leave from comet-vpn (AllDebrid's from the PC's egress proxy).


## What the server offers its clients (iOS, vault-tv)

`POST /api/invoke { channel, args: [ { … } ] }` with the token; a device is its tailnet address or `X-VW-Device`.

- `for-you:rows` `{ language, liked: [{ mediaType, tmdbId, title?, weight }], disliked: [{ mediaType, tmdbId }], seen:
  ["movie:603"] }` -> `{ success, rows: [{ id, kind, title, items: [card] }] }`. A card may carry `reasons: [{ field, value,
  app }]` (at most 3, only what speaks for it; `value` in English), from that device's own taste, or on the PC the shared one. Up to about 15 s on a cold catalog.
- `get-omdb-details` `{ imdbId, season }` -> `{ success, episodes: [{ episode, title, released, rating }] }`: IMDb's ratings of a season.
  Check the date or the name before showing one (`matchImdbEpisodes`, `js/player/episodes.js`).
- `search-tmdb` `{ query, page, language }`: titles, and what fits a description. `raggae-ask` `{ look, mediaType, yearMin,
  yearMax, genres, language }` or `{ sentence, language }`; `raggae-episodes` `{ tmdbId, query }`: an episode by scene;
  `raggae-similar` `{ mediaType, tmdbId, language }`; `people-search` `{ query }` -> `{ people: [{ id, name, photo,
  department }] }`.
- Taste: nothing to send for plays, ratings and watchlist (read from `watch-history:set-progress`, `:mark-watched` and
  `save-settings`). Only marks those cannot say go through `taste:events` `{ events: [{ kind: "not_for_me" |
  "not_for_me_clear" | "dislike", target: "item" | "genre" | "person"…, value }] }`. Do not send play events too: they
  would count twice. `taste:summary` reads the device's totals and
  the titles it marked (`notForMe: ["movie:603"]`). A `not_for_me` counts in that device's `for-you:rows` at once.

## Next actions

The rest checked against the code on Sat, 12 Dec 2026; the July docs that listed these are in `docs/state/archive/`.

1. **Desktop app**: install 2.40.0 on Clopeux-Desktop (michael), then change quality on a real stream: not checked yet.
   **iOS app**: built within the last two days (michael, Thu, 24 Dec 2026), casting work included. Left: on an iPad, play
   a movie and read `logs/web-server.log` (`ffmpeg at N x real time` under 1, or `segment N kept the viewer waiting`: a slow source).
2. **Live subtitles in the player.** The main process side exists (`src/live-subtitles.js`, Nemotron streaming
   model, `warm/start/stop-live-subtitles`, preload `startLiveSubtitles`), but no renderer button or overlay calls
   it. Add the control and the overlay; feed it the audio track the picker chose.
3. **Volume boost to 150 %**: Web Audio `GainNode` on the player, created on the first move past 100 %, with a
   fallback to 100 % when the source is not CORS-clean. The ASR gain slider in the subtitles modal is a different
   thing; leave it.
4. **Web client on desktop browsers**: use the HLS route (hls.js where there is no native HLS) so seeking past the
   buffer works; phones already use it.
5. **AllDebrid / TorBox look inactive** (July report: no loading state, falls back to RD). Debrid fixes landed on
   Fri, 20 Nov 2026; check once on the PC before building anything.
6. **Disk writes**: check that the resolved-link cache, watch history and thumbnails don't write on every tick.
7. **Subtitle styling** (font size, background opacity) and more translation targets.
8. **Overlapping speakers** in AI subtitles: the overlay should not stack two cues on top of each other.
9. **iOS catch-up (from closed PR #39): code done in 2.21.0, real-device checks left.** Done: transcode
   backpressure (`transcode-stream-pause` / `-resume`, by session; the player pauses ffmpeg above 35 s ahead or 30
   queued chunks and resumes under 18 s and 15), pruning to 20 s behind the playhead, a full SourceBuffer evicts
   and retries the same chunk instead of dropping it (`js/player/transcode-buffer.js`, tested in
   `tests/test_transcode_mse.js` and, with a real ffmpeg, `tests/test_transcode_backpressure.js`); `buildArgs`
   `emptyMoov` (the web route's native `<video>` now gets the progressive form) and optional `-map ...?`; a seek-bar
   click on a transcoded stream restarts the transcode there (`transcodeSeek`), and `<video>` errors while one
   session replaces another are ignored. iPhone Safari and the native app already used HLS (Nov 21), so this
   mostly helps the desktop app and the web client in Chrome / Firefox / Android. Left, needs devices: play a
   transcoded title on an iPhone (web client and native app) and in desktop Chrome through the web client (the
   piped route's new MP4 form), long enough to cross the 35 s watermark, with a pause and a seek past the buffer.

## Operator asks

- **Copies of the PC's Library on the devices already known** (Thu, 24 Dec 2026): 22 or 23 of its 24 titles are in each
  device's own Library, and 25 of the TV's 26 ratings equal the PC's; some were copied when the device was first seen, and
  For You reads them as that device's taste. Nothing was removed: which of them the viewer wants can't be told.
  Recommendation: name the devices that are not yours, and only those are cleared, after a backup.

## Decisions on record

- Thu, 24 Dec 2026, michael: the shared general taste must not order or explain another device's rows; only the PC's.

- Thu, 24 Dec 2026, michael: each device keeps its own taste, because some devices are not his. What the TV, phones and
  browsers play or mark goes to their own taste history only; never blend them into `vault-streaming/default`, which is
  the PC's.
- Thu, 24 Dec 2026, michael: the AllDebrid and Real-Debrid keys were not compromised and need no change.
- Mon, 14 Dec 2026, michael: Moments ("embedding") stops whenever the playing device is not the PC itself. Claude:
  also pause Moments reads already running while another device plays (they share the GPU and Comet's VPN path);
  the web client prefers 1080p sources since it transcodes to 1080p anyway; Jump to and Who is this leave the
  player bar in every browser, as on the home-screen app.
- Sat, 12 Dec 2026, michael: Real-Debrid does not disclose its cache any more; Comet's [RD⚡] means nothing. Since
  2.21.3 a Real-Debrid entry is never cached (`cacheFlagMeaningful`, candidates.js; `isCometCached`, search.js): it
  is shown as [RD], ranked with the uncached ones, and gets the strict size probe. An AllDebrid ⚡ still counts, so a
  release AllDebrid has cached is tried first and keeps its Real-Debrid link as `alt`.
- Sat, 12 Dec 2026, Claude: a lapsed service is read from Comet's "[❌] <service>" entry instead of a hardcoded list
  (`src/realdebrid/candidates.js`; TorBox stays hardcoded off). A torrent offered by two services keeps the better
  entry and the other's link as `alt`; `rd-flow.js` tries `alt` right after a failure, within the same time budget.
- Sat, 12 Dec 2026, Claude: the iOS catch-up was redone on current `main`, not merged from PR #39's branch: `main` had
  moved on (session ids, timestampOffset, HLS for Safari), so only the buffer handling, the MP4 option and the
  seek-bar restart were carried over. `web/service/start-web.ps1`'s comment now names the runnable.
- Sat, 12 Dec 2026, michael: close PR #39 and keep its iOS catch-up work as a TODO (Next action 9).
- Sat, 12 Dec 2026, Claude: `TODO.md`, `ROADMAP.md`, `TASKS.md`, `PLAN-2026-07-22.md`, `HANDOFF.md` (21 Nov) and
  `agent-ledger.md` (May 2026, from the vault-explorer days) moved to `docs/state/archive/`: most of what they listed
  as open is done (audio-track picker, OpenSubtitles v5 with IMDb-id episode matching, clip IPC module, upscale
  control, watch-status cues on cards, library backup, flag icons in the build). The real open items are above.
- Sun, 29 Nov 2026, michael: every server runs as a runnable; the VaultStreamingWeb task was imported and disabled.
- Wed, 22 Jul 2026, michael: all debrid and torrent traffic goes through Comet; never call Real-Debrid directly.

## Ideas

- A "this device" line in Settings for the web client (`web/devices.js` already resolves the tailnet name).
- Sub-views for Movies and Series under Discover (the format toggle covers most of it today).
