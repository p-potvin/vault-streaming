# vault-streaming — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Fri, 01 Jan 2027 (Claude Opus 5.6: an episode that is not out yet is said to be so, 2.49.3)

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

- **The iPhone app going on to its next source** when one is dead (410, 2.49.1): tested here, not yet seen on a phone. 2.49.1 plays there.
- **A list that fills live in the iPhone / iPad app** needs an app change and a build; until then it gets one early answer.
- **Stop what is left on OVH and greencloud** once films have been watched on the iPad, the TV and a browser over the new route.

## Lately (older ones: `docs/state/SESSIONS.md`)

- **2.49.3** (branch `claude/not-out-yet`, Fri, 01 Jan 2027): **"isn't out yet, it airs on …" instead of "no source found"** (`src/unaired.js`),
  and the same for an episode its season does not have. It is still searched: a ready release that names the episode plays. The iPhone
  and iPad apps show it without a build: the web server fails their request with the sentence, in the language the app is shown in.
- **2.49.2** (branch `claude/faster-jumps`, Fri, 01 Jan 2027): **a jump waits about 3 s instead of 9** (starting: 3 instead of 5; 4 episodes of a
  1080p remux). Each start of ffmpeg read the file's head, end and index again, one request after the other. It now reads through
  `web/source-relay.js` (127.0.0.1), which keeps those (12 MB a film, 8 films). What is left is the piece itself coming in.
- **2.49.1** (branch `claude/iphone-playback`, Fri, 01 Jan 2027): **the iPhone played nothing after 2.49.0.** A film with chapters had them as a
  text track in its init segment, which Apple's player refuses ("Cannot Complete Action"); `-map_chapters -1` gives back the same bytes
  as before 2.49.0. And a source that is dead: the gateway is asked why ffmpeg got nothing, and one it refuses twice is answered 410 in
  seconds, so the app goes on to its next source (it was 45 s for each piece, ffmpeg started every 2 s).
- **2.49.0** (branch `claude/external-playback-and-live-search`, Fri, 01 Jan 2027): **why phones and tablets hung, and sources as they land.**
  **Playback** (`web/hls-route.js`, `web/fmp4.js`): ffmpeg had the pieces and the server never sent them. They were placed by decode
  time while the playlist has the time shown; on many HEVC films the two are up to 0.38 s apart, over the 0.25 s allowed, so some
  pieces never counted as made, always the same ones. Only jumping past them helped; the PC plays the file itself and never saw it.
  Pieces are now read from one fragmented MP4 a run and placed by the time shown (ffmpeg's hls muxer also wrote wrong times at open
  GOPs). A source that breaks off, goes silent (10 s) or gets nowhere (20 s) is opened again on a fresh link; the app's reload keeps
  its session. **Search** (`src/debrid/search.js`): the list so far is pushed on `search-torrents-progress` and fills on screen;
  playing starts once a good one is there. An app that takes its list in one piece (iPhone, iPad, TV) gets it when there is enough
  (`enough`). English audio is searched by the English title, French audio by both. **Logs**: every line has its time
  (`web/server-log.js`), `[web:request]` says which device waited for what, `[web:hls] … over:` sums a playback up.
  `tests/test_hls_external_devices.js`, `tests/test_search_live.js`. Needs vault-debrid 0.5.0 for its part (ready checks as
  releases land, a second title).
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
