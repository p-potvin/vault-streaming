# vault-streaming — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Thu, 31 Dec 2026 (Claude Opus 5.6: episodes asked for by the number releases use, 2.48.3)

## Mandate

The VaultWares streaming client: TMDB discovery, sources through the debrid gateway (vault-debrid), library and watch
history, the player (transcode to a quality ceiling, audio-track picker, subtitles, clips, upscale), as an Electron
desktop app plus a web client for phones and tablets. Split out of vault-explorer in July 2026
(`EXTRACTION-NOTES.md`). Tailnet only.

## Live now

- **Web server on Clopeux-Desktop**: 2.46.0 since Wed, 30 Dec 2026 07:53. **Everything is served from this PC** since 07:54 that
  day (`docs/COMET-AT-HOME.md`): the tailnet's name points here, the **Home Front Door** runnable (116) answers 443 and Comet's 5173.
- **Desktop app** 2.44.0 installed there on Wed, 30 Dec 2026, from `dist\vault-streaming-setup-2.44.0.exe` (signed). Each `npm run dist` takes the next third number (`package.json` is not
  rewritten) and removes the installers before it (`scripts/build-installer.cjs`).
- **Taste profile** `vault-streaming/default` in the shared store since Thu, 24 Dec 2026 16:12: 54 titles, all known to
  the catalog; 129 plays, 30 ratings, 24 on the watchlist.
- Web client: `web/server.js` on 8722, the **VaultStreamingWeb runnable** (vault-runnables; the old Windows task
  stays disabled on purpose). greencloud's nginx site for the name is kept as the way back only.
- **The iOS app's video does not cross greencloud** (2.45.1, `web/direct-video.js`): the playlist, served through it,
  names every segment by this PC's tailnet address and a ticket (12 h, video only, one address). Browsers stay on the
  front door (https page, http video), trailers too. A device that never comes for its segments is relayed for an hour, with a log
  line `[web:direct]`. `VW_WEB_DIRECT=off` switches it off. Not yet seen on a real iPad.
- **Sources come from vault-debrid** (its own repository; runnable 117, port 8801 on this PC): search, ready checks, links and
  downloads on the debrid services, whose keys only it holds. A source's `url` is a `watch` address that keeps working; links saved
  before that (`comet:/playback/…`) are asked for by their hash (`oldLink`, `src/debrid/client.js`).
- The installed desktop app has its own `.env` (`resources\.env`, packaged at build time): it points here too.
- Kept about a week, unused, as a way back: **Comet** and StremThru here (runnable 115, `docs/COMET-AT-HOME.md`), Comet's containers on
  OVH (`/opt/vw-comet`) and the **Debrid Egress Proxy** runnable (89).

## In flight

- **Stop what is left on OVH and greencloud** once films have been watched on the iPad, the TV and a browser over the new route.

## Lately (older ones: `docs/state/SESSIONS.md`)

- **2.48.3** (branch `claude/release-numbers`, Thu, 31 Dec 2026): **a series our catalog keeps in another order is asked for by the number
  releases use** (`src/release-numbers.js`). Such a series (`order_locked`) was searched by our own number, so our S18E13 opened the
  releases' S18E13, two seasons earlier. The numbers are joined by the online catalog's episode id and kept on the series
  (`release_numbers`, 30 days). Search, downloads, the streaming sites and the subtitle search by number use them. A file that names
  another episode is refused; with nothing ready, older releases under our own number are taken when they name the episode. Not
  settled by any of it: an older release whose file names no episode. Watch history from before is not changed.
  `tests/test_release_numbers.js`.
- **2.48.1** (branch `claude/front-door-more-sites`, Wed, 30 Dec 2026): **the front door can serve other programs of this PC**:
  `VW_FRONT_SITES` in `.env`, steps in `docs/COMET-AT-HOME.md`. A name without a certificate is left out and never stops
  streaming's. Switched on for one other page since Thu, 31 Dec 2026 01:01. `tests/test_front_door.js`.
- **2.48.0** (branch `claude/vault-debrid`, Wed, 30 Dec 2026): **sources through vault-debrid**. A release whose audio is not in the
  settings' language is kept aside while up to three others are looked at; nothing ready: a debrid service fetches the best release and
  the screen says how far it is; before that, the title is offered on a streaming site's own page when `STREAMING_SITES` names one
  (`js/streaming/site-player.js`, desktop and web only, no watch history). The former resolver, the backup debrid's client and the unused Usenet code are gone.
  `tests/test_debrid_gateway.js`, `tests/test_stream_picker.js`.
- **2.47.0** (branch `claude/comet-native`, Wed, 30 Dec 2026): **Comet runs natively on Windows** instead of in WSL: under half the
  memory. StremThru is built from source (`docs/COMET-AT-HOME.md`), `tests/test_comet_home.js`.
- **2.46.0** (branch `claude/home-front-door`, Wed, 30 Dec 2026): **this PC's own https door** (`web/service/front-door.js`:
  the name's certificate, the token, the viewer's address, tailnet only; Comet for the TV on 5173) and **Comet at home**
  (`web/service/start-comet.ps1`, `web/service/comet/run.py`). The Prime pill has its logo and blue; player buttons' icons are centred
  (`tests/test_player_button_centering.js`, needs Chrome); titles in Arvo (vaultwares-themes PR 32).

- **2.44.1** (branch `claude/episode-ratings`, Wed, 30 Dec 2026): **every episode's public rating comes from our own catalog**
  (`raggae.episodeRatings`, `GET /v1/catalog/episode-ratings`, vault-raggae 0.86.0; the outside source stays for what it lacks,
  and for a gateway without the route). `matchPublicEpisodes` (`js/player/episodes.js`) also matches by the English names, by
  the same name under another number, and by number and year in a season that is otherwise in the same order.
- **2.44.0** (branch `claude/front-page-player-fixes`, Wed, 30 Dec 2026): **For You is the front page.** Continue watching,
  the For You rows, then "Popular movies and series" (the grid) under them; the rows go away as soon as something is
  searched, asked, filtered or a service is picked. Every row is a **shelf** (`js/shelf.js`: arrows, no scrollbar) of the
  same cards as the grid (`window.catalogCard`). A row says what it is named after (`about`, `src/for-you.js`): the person or
  the title in the heading opens its page. **The kind can be All** (the default): movies and series together, in Discover,
  the services and Ask (`discoverBoth`, `askCards`). **Header**: tabs as words at the left, search and Ask at the right;
  under them one line with All / Movies / Series, the services (their colours and logos; press again to leave) and
  Advanced. **One column rule**, `--vs-cols` (`css/header.css`, `css/mobile.css`): always even, a Continue watching item is two
  posters wide, so the edges line up. **Player**: the previous/next preview stays while the cursor moves inside the
  button, the episode panel starts under the title bar and is more compact, Jump to starts at the line itself
  (vault-raggae's transcript has each line's times). **Details**: an episode's whole box plays it. **Episode ratings**: the
  online catalog's average counts only from 10 votes (one vote made whole series 10/10); the ratings source has few
  episodes of some older series, which then show no rating.
- **2.43.0** (branch `claude/people-episodes-player`, Wed, 30 Dec 2026): a person's page has an **Episodes** button, and each
  of their series a small one on its poster: a window lists the episodes they were in, by season (`js/person-episodes.js`,
  `personEpisodes` in `src/people.js`: guest episodes from the cast catalog, main-cast seasons from the online catalog's credit
  pages, at most 8 requests per series, kept 6 hours). The **player bar** follows vault-hub's: clip, jump to and who-is-this in the
  top right corner, the seek bar on its own row, icons without words (the picked quality and audio are in the tooltip),
  picture-in-picture at the bottom. In fullscreen `#player-topbar` moves into `.video-wrapper`, the only element on screen
  then. The empty strip under the top bar on phones and tablets is gone.
- **2.42.0** (branch `claude/redesign`, Sat, 26 Dec 2026): **the app wears the VaultWares Redesign** (michael's choice, Sat,
  26 Dec 2026; rules in `DESIGN.md`). `css/index.css` loads `vaultwares-themes/vaultwares-redesign/redesign.css`; the
  `--vault-*`, `--vt-*` and `--console-*` names are gone, colours come from `--vwr-*` only. The player's base rules moved from
  the old theme into `css/player.css`. `js/icons.js` is generated from the theme's icons (`js/icons.v2.js` removed).
  Labels are in normal case, provider pills are plain chips, public ratings are gold, the page no longer asks Google for fonts.
  **Not changed:** the native iPhone app (`ios/VaultStreaming/Theme.swift`); its web screens follow the server.

- **2.41.0** (branch `claude/neutral-terms-and-ui`, Sat, 26 Dec 2026 06:10): **no outside service is named in the app any more** (michael, Sat,
  26 Dec 2026): screens, logs, file names, functions, ids and channels say Catalog, Trailer, Ratings, Debrid, Backup debrid,
  Subtitles, Resolver, AI upscaling. **Kept on purpose**, because something outside reads them: service addresses, `.env`
  keys, `.access` file names, saved and wire fields (`tmdbId`, `imdb_id`, `raw_enrichment.tmdb`, `isOpenSubtitles`,
  `openSubtitlesKey`), id prefixes (`tmdb:`, `imdb:`, `comet:`, `wyzie:`), model names, and the provider pills (they name
  what is filtered). The installed iPhone and TV apps ask by the old channel names: `OLD_CHANNELS` in `web/ipc-bridge.js`
  translates them (`tests/test_old_channel_names.js`); remove a line only when no installed app uses it. The iPhone app's
  texts are changed too, seen at its next build.
  **Posters gone from Continue watching**: the history had saved the placeholder's address, or the TV app's page address in
  front of the real one. `realPoster` (`src/image-links.js`) refuses both on save and `src/watch-history.js` repairs saved
  rows when it loads. **Search boxes** are as tall as the buttons beside them, the focus ring is the app's accent, and
  every `title` is shown by our own tooltip (`js/tooltip.js`), also in full screen. The row of outside links on a title's
  page had no place on the page since 2.31.0: removed (`js/streaming/badges.js`).
- **2.40.0** (branch `vw-claude/quality-switch`, Thu, 24 Dec 2026 18:16): **changing quality no longer goes through the source
  list.** A title reopened from its last source knew only that one, so the menu offered nothing but "Other sources…"; and a
  quality whose release failed fell over to another quality. Now `switchStreamQuality` (`js/streaming/stream-flow.js`) opens a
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
  `src/catalog.js`). Not `GET /v1/find`: it has no votes floor, and a description then finds mostly obscure titles. Same `search-catalog` channel, so every client has it.
- **Comet stream proxy off** (Wed 16 Dec 2026, operator's call, a trial): `PROXY_DEBRID_STREAM=False` in
  `/opt/vw-comet/.env.comet` (backup `.env.comet.bak-20261216-053156`); `/playback/` now redirects the player to the
  debrid link, so video goes debrid CDN -> PC instead of through comet-vpn and OVH. Revert: `True`, then
  `docker compose up -d comet`. Comet's API calls still leave from comet-vpn (AllDebrid's from the PC's egress proxy).


## What the server offers its clients (iOS, vault-tv)

`POST /api/invoke { channel, args: [ { … } ] }` with the token; a device is its tailnet address or `X-VW-Device`.

- `for-you:rows` `{ language, liked: [{ mediaType, tmdbId, title?, weight }], disliked: [{ mediaType, tmdbId }], seen:
  ["movie:603"] }` -> `{ success, rows: [{ id, kind, title, items: [card] }] }`. A card may carry `reasons: [{ field, value,
  app }]` (at most 3, only what speaks for it; `value` in English), from that device's own taste, or on the PC the shared one. Up to about 15 s on a cold catalog.
- `get-rating-details` `{ imdbId, season }` -> `{ success, episodes: [{ episode, title, released, rating }] }`: IMDb's ratings of a season.
  Check the date or the name before showing one (`matchImdbEpisodes`, `js/player/episodes.js`).
- `search-catalog` `{ query, page, language }`: titles, and what fits a description. `raggae-ask` `{ look, mediaType, yearMin,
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

1. **Desktop app**: install 2.41.x on Clopeux-Desktop (michael), then change quality on a real stream: not checked yet.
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
  (`src/debrid/candidates.js`; TorBox stays hardcoded off). A torrent offered by two services keeps the better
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
- Wed, 30 Dec 2026, michael: vault-debrid is the gateway to all things debrid; this app and vault-hub move to it first. When the opened
  file does not have the wanted language, the next release is tried.
- Wed, 22 Jul 2026, michael: all debrid and torrent traffic goes through Comet; never call Real-Debrid directly. (Now vault-debrid.)

## Ideas

- A "this device" line in Settings for the web client (`web/devices.js` already resolves the tailnet name).
- Sub-views for Movies and Series under Discover (the format toggle covers most of it today).
