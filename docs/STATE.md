# vault-streaming — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Thu, 24 Dec 2026 (Claude, laptop session with the PC over SSH: taste profile)

## Mandate

The VaultWares streaming client: TMDB discovery, debrid and Usenet resolution through Comet, library and watch
history, the player (transcode to a quality ceiling, audio-track picker, subtitles, clips, upscale), as an Electron
desktop app plus a web client for phones and tablets. Split out of vault-explorer in July 2026
(`EXTRACTION-NOTES.md`). Tailnet only.

## Live now

- **2.21.1** on `main` (Sat, 12 Dec 2026: AllDebrid is used again as soon as Comet stops reporting it lapsed; each
  torrent carries the other service's link as `alt`, tried when Real-Debrid refuses). 2.21.0 the same day: transcode
  backpressure, buffer pruning, seek-bar restart. The desktop app and the web server on Clopeux-Desktop still run
  2.20.1 until someone pulls and restarts (Next action 1).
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
- Not verified from this session (cloud, no access to the PC).

## In flight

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
- **2.31.0** (branch `vw-claude/title-and-people-pages`, Tue, 22 Dec 2026; desktop and web client, the iOS app is unchanged).
  (1) **A title is a full page** (same element as the old details window, `css/pages.css`): backdrop, facts, whole
  overview, every episode with still and description, cast with characters, crew by job. (2) **Person pages** and a
  **People tab** (`js/people.js`, `src/people.js`; IPC `people-person`, `people-title`, `people-search`,
  `people-followed-news`): whole body of work by role, like / follow (`appSettings.people`, kept per device: the shared
  user state only carries the library and ratings), new titles from followed people. Data is the gateway's cast catalog;
  TMDB is asked once per person for a missing biography. (3) `js/streaming/pages.js` keeps the pages opened: Back,
  Escape, Alt+Left, the mouse's back button; a page steps aside while something plays and returns when the player closes.
  (4) **Episodes panel**: from the top of the player to its control bar, with descriptions; a click outside closes it
  without pausing. Tests: `test_people.js`.
- **2.30.4, iOS app 2.16.4** (branch `vw-claude/youthful-darwin-rhdwla`, Tue, 22 Dec 2026). (1) **Subtitles on the TV
  while casting**: the app draws its captions over its own player, so the TV never had them. It now uploads the cues it
  shows as WebVTT, delay applied (invoke `cast:subtitles`, kept in memory with the ticket), and gives the TV
  `/cast/<ticket>/subs/<id>.vtt` as a `GCKMediaTrack`, active from the load. Tracks only go to the TV with the media: a
  new track or delay reloads the same stream where the TV is (1.2 s after the last tap); off / on only switches the
  track; a growing AI transcript reloads only when the TV nears the last line it has. (2) The "Playing on <TV>" card was
  over the player's play button: now one line under the top bar.
  **Needs both** the web server on Clopeux-Desktop pulled and restarted, and a new iOS build (the operator starts it).
  Checked: `test_cast_tickets.js` 5/5; `CastManager.swift` and `WebVTTParser.swift` compiled with Swift 5.8 on Linux
  against hand-written stand-ins for the Cast SDK, 21 scenarios. Not checked: an Xcode build against the real SDK, a
  real TV, the layout on a screen. (3) **The phone is the TV's remote while casting**: the player's own controls only
  drive this device, so they are hidden and `castControls` (same layout: close, play / pause, 10 s skips, seek bar)
  drives the TV; lock screen and headset commands too. Closing the player leaves the TV playing, as before.
- **2.30.3, iOS app 2.16.3** (branch `claude/cast-cors-source-menu`, Sun, 20 Dec 2026). (1) **Cast: TV black, "no media
  selected"**: greencloud's nginx log showed two receivers. The onn box (100.93.218.48, tailnet) got the playlist (200)
  four times and never asked for a segment: through `streaming.vaultwares.ca` the response carried
  `Access-Control-Allow-Origin: *` twice (nginx adds it, the app added it too), which a browser refuses. The app now
  leaves that header out when greencloud's nginx passed the request on (`web/devices.js` `viaProxy`; the cast route and
  `/api/media`). The other receiver, an older Chromecast reaching nginx from the home public address, got 403:
  `streaming.vaultwares.ca` serves the tailnet only; opening `/cast/` to it is the operator's call (not done).
  (2) **Source list**: a Menu, rebuilt by every position update, closed at once and could not scroll: now a sheet like
  the subtitles. Picking a source only tried Real-Debrid and, when that failed, said nothing while the old source played
  on: a magnet-only release now goes through Deepbrid (as the first open does) and a source that does not open says why.
  (3) **AllDebrid on the iPad** (operator: "is alldebrid also considered?"): the server keeps each release's
  AllDebrid link as `alt` (643 of 643 Dune: Part Two sources have one) and the desktop app tries it when Real-Debrid
  refuses; the iPad ignored it. It now tries `alt` after Real-Debrid, at first open and when a source is picked.
  Note: the greencloud nginx config is not the one in `web/service/` (the live one adds CORS headers).
- **2.30.2, iOS app 2.16.2** (branch `claude/faster-stream-open`, Sun, 20 Dec 2026; operator: "Preparing stream" very
  slow). Measured on a debrid link (Dune: Part Two): HLS playlist 9.7 s (ffprobe 6.4 s, then the MKV index 4.8 s), init
  5.1 s, first segment 2.1 s; the iPad's audio probe (another ffprobe, 5.6 s) ran beside it and, when the wanted track
  was not track 0, the iPad opened the stream again with it: all of it twice (~35 s). Now: `src/source-probe.js` keeps
  one ffprobe and one index read per link (15 min), shared by `probe-audio-tracks` and the HLS route; the index is read
  beside the probe (the audio probe starts it); the iPad waits for the audio choice (at most 10 s) and opens once with
  it (Nemotron detection of untagged tracks still runs after the open). ffmpeg's own start (~5 s) is round trips to
  the debrid host: a lighter `-probesize` / `-analyzeduration` saved nothing (5.2 vs 4.9 s), left as it is.
  Tests: `test_source_probe.js` 5/5, HLS copy, web full length, playback devices, MSE, audio language.
- **2.30.1, iOS app 2.16.1** (branch `claude/cast-discovery-translate`, Sun, 20 Dec 2026): (1) **Cast found no TV**:
  the Cast SDK waits for a first tap on a cast button before it searches (`startDiscoveryAfterFirstTapOnCastButton`,
  on by default), and the player showed its button only once a device was found, so it never searched. Discovery now
  starts at launch and the button is always shown. (2) **French AI subtitles on the PC and web client never came**:
  they were made only from the vault-raggae AI transcript of the stream (`subtitles:ai-translated`). A stream now asks
  `subtitles:ai-from-catalog` first, as the iOS app does (English subtitle file translated through Hugging Face,
  progress "Translating subtitles… n/total" in the menu), and falls back to the transcript when the catalog has
  nothing. Server side checked live (Dune: Part Two, 1081 lines, about 200 lines per 1.5 to 2 min). Not checked: the
  menu in a running player, a real cast. Not this repo: `%TEMP%\package.json` (`"type": "module"`, another project,
  Aug 2026) breaks tests that write a script to `%TEMP%` (`test_wyzie_subtitles.js` passes with TMP elsewhere).
- **2.30.0, iOS app 2.16.0** (branch `claude/ios-cast-icon-retry`, Sun, 20 Dec 2026; operator's list the same day):
  (1) **Google Cast**: the AirPlay button listed only the iPad's speakers; Google TV speaks Google Cast. The app adds
  the Cast SDK (SPM `googlecast/google-cast-ios-sdk` 4.8.6, `GoogleCastDynamic`; `NSBonjourServices`,
  `NSLocalNetworkUsageDescription`), a cast button in the player bar and a "Playing on <TV>" card
  (`ios/VaultStreaming/CastManager.swift`). The TV's Default Media Receiver gets the encoded H.264 HLS through
  `/cast/<ticket>/api/hls/...` (`web/cast-tickets.js`: invoke `cast:ticket`, 12 h, HLS routes only, CORS); the
  player waits paused and mirrors the TV's position (history, audio switch, hand-back). Needs the TV on the tailnet
  (the living-room box is). (2) **App icon**: the drawn badge had transparent corners, which iOS fills with white:
  now on an opaque dark square. (3) **Instant refusal on Play**: a resolution that fails within 8 s is tried once
  more by itself; server side, two playlist requests at once shared nothing and the second deleted the session the
  first named (init 404): the copy probe is now one promise per session. (4) **5-minute stall mid-play**: the tests
  shared the live server's segment folder and emptied it on start (my test runs, 11:1x and 11:30); ffmpeg then failed
  to start in the missing folder (`exited -4058`) until the app reloaded. Tests use `VW_HLS_ROOT`; the route
  recreates a missing folder and remakes its segments. (5) The player bar's own X is gone (the video controls' X
  closes; onDisappear saves the position). Also: an audio probe failure logged a cut Comet config (the tail had no
  `/eyJ`): `redact` now catches a long base64 run before a Comet route, and the probe redacts before cutting.
  Checks: `test_hls_copy.js` 9/9, `test_cast_tickets.js` 2/2, web full length, playback devices, MSE, audio language.
  Not checked: no Swift compiler here (GitHub build), no cast to a real TV.

- **2.29.1** (branch `claude/hls-copy-hevc-chain`, Sun, 20 Dec 2026; operator: the iOS app and vault-tv can't start
  playback, "Stream Error resource unavailable" on iOS, reload fails too; the desktop app plays). Two server bugs,
  read from `logs/web-server.log` and the session folders in `%TEMP%\vault-streaming-hls-8722`:
  (1) iOS copy mode on HEVC (x265 with B-frames): ffmpeg made hundreds of fragments at 20x real time but only
  segments 0-1 ever became whole, so AVPlayer waited on segment 2 until the 45 s time-out (503). `copyChain` joined
  fragments by ffmpeg's EXTINF, which said 10.427 s for GOPs of 10.26 s (off by up to 0.42 s; the H.264 title that
  played was off by 0.04 s), past `TIME_TOL` 0.25. Each fragment's length now comes from its own trun sample
  durations (`web/fmp4.js` `fragmentDuration`): on the stuck sessions' files every fragment then joins the next
  with 0.0000 s gap. (2) the encoded route (`/api/hls` without copy, and the MediaSource transcode) scaled with
  `scale=-2:<ceiling>`, enlarging a wide 720p (1280x534) to 2590x1080, over H.264 level 4.1: NVENC "Invalid
  Level", ffmpeg exits at once, every retry too. `fitScale` (`src/ipc/transcode.ipc.js`): fit a 16:9 box of the
  ceiling, never enlarge. Checks: `tests/test_hls_copy.js` 7/7 (B-frame HEVC chain, fit sizes), transcode MSE /
  backpressure, web full length, playback fixes. Not checked: an iPhone after the server restart.
  vault-tv not solved here: it plays Comet's link itself in ExoPlayer (not this route); the failing titles both
  start with a TrueHD 7.1 track (the desktop app remuxes it to AAC). The box's logcat had no `VaultTV-Player` lines
  left; a capture during a failed play is the next step (vault-tv).

- **2.29.0, iOS app 2.15.0** (branch `claude/ios-subs-search-foryou`, Sat, 19 Dec 2026; operator's iOS list):
  (1) the Featured banner still took Continue Watching's taps: `.clipped()` clips the drawing, not the hit area, so
  its picture and gradient no longer take taps at all and Continue Watching sits above it (`zIndex`). (2) AI subtitles
  never started on iOS (the row needed a finished Moments transcript). New `subtitles:ai-from-catalog`
  (`src/ipc/subtitles.ipc.js`): an OpenSubtitles file in another language (English made by people first,
  `pickCatalogSource`) downloaded and translated by `translate_cues.py` (hf_translate's prompt,
  `openai/gpt-oss-120b:cheapest`); no Nemotron, no ASR. A job (a film takes minutes, an iOS request 25 s): the app
  asks every 3 s, the row shows searching / downloading / translating n %, the result is selected when ready.
  Language: Settings' subtitle language, French when off. (3) the subtitle delay section is the first of the sheet.
  (4) title search (`src/raggae.js` `searchTitles`): a query with a number 1-20 is also asked as words ("Dune 2" ->
  "Dune two"), and hits are ranked by how many of the query's words the title holds (2 = two = II) before votes: by
  votes alone, well-known films matching only "two" went ahead of the sequels. Smart search sends the words form.
  (5) Discover opens on For You; below its rows the All grid follows, and scrolling into it switches the pill to All
  (back up, to For You); a pill tapped is a plain tab change. Checks: `tests/test_ai_subtitles_from_catalog.js`,
  `tests/test_search_numbers.js`, the transcript subtitle test. Not checked: no Swift compiler here, no live
  OpenSubtitles + translation run, no gateway query (the probe hung). Needs the web server pulled and restarted.
  vault-tv "can't play anything": nothing found on this side (`search-torrents` takes its IMDb id, its ExoPlayer
  follows Comet's http -> https redirect); its STATE says the box still runs a v0.14.0 build through the old gateway.

- **2.28.0, iOS app 2.14.0** (branch `vw-codex-ios-feed-foryou`, Thu, 17 Dec 2026 09:30; operator's iPad-first list):
  Discover: the featured banner's picture is held at its top in a box of the banner's size (it lost its top and its
  hidden part covered Continue Watching and took its taps); For You replaces the Disney+ pill: rows from
  `for-you:rows` (`src/for-you.js`, shared by desktop and web server) built from the device's ratings, finished titles
  and watchlist: "Because you liked X", a director "fan" row, "Because you like <actor>", "Popular now, picked for
  you" (liked genres), "Something different" (outside liked and disliked genres); ranked by taste, popularity
  (votes) and recency; rows snap to a poster (iOS 17+). Library is now My Feed (Watchlist, Watched & rated); History
  is Resume / Continuer (in progress, last 9 months, richer cards that open the details sheet; play button resumes).
  Details: + Watchlist button, my rating (0-10, kept on the device, `RatingsStore`) beside IMDb's, on every card too;
  the YouTube link row is gone. Search: a Smart mode (`search-smart`: the catalog's hybrid search, apart from
  Titles and Describe it) and a camera button (photo or library -> `raggae-who` -> the person's titles via
  `tmdb-person-credits`). Player: buttons a little bigger, the bar's arrow points left in landscape, the subtitle
  sheet opens full height and is not closed by a drag. Checks: `tests/test_for_you.js`, raggae / ask / devices /
  catalog tests. Not checked: no Swift compiler here, the GitHub build is the first compile; nothing tried on a
  device. Needs the web server on Clopeux-Desktop pulled and restarted for `for-you:rows` and `search-smart`.
- **2.27.2** (branch `vw-codex-mse-detached-guard`, Thu, 17 Dec 2026 07:40): a transcode whose `<video>` was given
  another source without being stopped kept running: every timeupdate read `SourceBuffer.buffered` on a removed
  buffer (`Uncaught InvalidStateError`, seen on Clopeux-Desktop Wed, 16 Dec 2026 20:44) and ffmpeg kept feeding
  nothing. `js/player/transcode.js` now reads the buffer only while its MediaSource is attached, and stops the
  transcode when that MediaSource closes under a running session. Checks: transcode / playback tests. Not checked:
  a real play. Note: Clopeux-Desktop runs an installed 2.22.0 build, so 2.27.1's logging is not there yet; the
  Thu, 17 Dec 2026 07:11 reload was direct play (no transcode), error 3 (decode) at 1103 s, and recovered.
- **2.27.1** (branch `vw-codex-reload-diagnostics`, Wed, 16 Dec 2026): "Reloading the stream…" mid-play is the auto
  reload after a MediaError (`js/player/player.js`). The log only had the error's code, which cannot tell an expired
  or dropped debrid link from a bad transcode chunk. It now logs the browser's message, direct or transcode (copied or
  encoded, ffmpeg paused by backpressure or running, chunks queued), seconds buffered ahead and since the last progress;
  the main process logs ffmpeg's source reconnects / read errors and its last stderr lines on a failed exit. Next:
  read those lines after a reload on Clopeux-Desktop (`%APPDATA%\vault-streaming\logs`) and fix the cause they show.
- **2.25.0, iOS app 2.11.0** (branch `claude/ios-copy-hls`, Wed, 16 Dec 2026; operator: "get rid of the remuxing for
  the iOS native app ... better to pick another stream rather than transcode a whole file"): `/api/hls/index.m3u8?copy=1`
  sends the video as it is (H.264 8-bit, HEVC 8/10-bit, any height, not DV profile 7) in fMP4 segments cut on the
  source's keyframes (`web/mkv-cues.js` reads the MKV's Cues with 3 byte-range reads; `web/fmp4.js` places ffmpeg's
  fragments by their tfdt); only the audio is encoded (AAC, up to 5.1). Anything else falls back to the encoded
  playlist. The iOS app asks for copy and its picker ranks AV1 / VP9 / XviD / Hi10P / AVI / MP4 and sources above
  Max Stream Quality lower. Checks: `tests/test_hls_copy.js` 5/5; a 2 h HEVC 720p MKV played in hls.js (start, seeks
  to 525 s / 1500 s / 3000 s, end; 0 dropped frames). Not checked: an iPhone (AVPlayer), a debrid link (range reads
  through Comet's redirect). vault-tv needs none of this: ExoPlayer plays the source file itself.
- **2.24.0** (branch `claude/ai-subs-from-moments`, Wed 16 Dec 2026; operator's ask the same day): the CC menu's "AI
  subtitles (French)" come from the Moments transcript (vault-raggae, Nemotron; the language it heard is recorded)
  instead of vw better-subtitles reading the whole source a second time with its own ffmpeg. `subtitles:ai-translated`
  (`src/ipc/subtitles.ipc.js`): the transcript as it is when French, else its lines translated by
  `python-scripts/translate_cues.py` (vault-commander's `cli/utils/hf_translate.py`, the same prompt and model as vw
  better-subtitles: translation plus word-level ASR fixes, cues kept one to one, `openai/gpt-oss-120b:cheapest`; the
  vw_media Translator only when vault-commander is missing or fails), each line once (`translations.json` in the subtitle cache). The menu waits for the transcript and
  follows it as it grows. A library file without a transcript still uses better-subtitles. Checks:
  `tests/test_ai_subtitles_from_transcript.js` 4/4 offline, plus one live run through the handler (English -> French).
  Not checked: in the app.
- **2.23.0** (branch `claude/prefer-smaller-sources`, Wed 16 Dec 2026; operator's ask the same day): size ratio in
  `rankTorrents` (`js/streaming/ranking.js`, `preferSmallerCopies`): a source more than 5x the size of a copy at 720p
  or better goes after that copy, when the copy is no less cached, no worse for the preferred language, no worse a fit
  (not a pack where the other is the episode) and not rejected for autoplay. The heavy source stays next in the queue.
  Desktop app and web client alike. Checks: `tests/test_stream_picker.js` 23/23, `test_web_playback_devices.js`
  (desktop case updated to the new rule). Not checked: a real play.
- **Comet stream proxy off** (Wed 16 Dec 2026, operator's call, a trial): `PROXY_DEBRID_STREAM=False` in
  `/opt/vw-comet/.env.comet` (backup `.env.comet.bak-20261216-053156`); `/playback/` now redirects the player to the
  debrid link, so video goes debrid CDN -> PC instead of through comet-vpn and OVH. Revert: `True`, then
  `docker compose up -d comet`. Comet's API calls still leave from comet-vpn (AllDebrid's from the PC's egress proxy).

- **2.22.0** (branch `feat/french-ai-subtitles-wyzie`, Tue, 15 Dec 2026; michael's ask the same day):
  (1) CC menu row "AI subtitles (French)": runs vw better-subtitles on the PC (`start-live-subtitles`) on the audio
  track being listened to (`-map 0:a:N`), with `-TranslateTo fr -TranslateFrom <that track's language>`, or no
  translation when the track is French; reads the whole source first, so it takes a while; shown when ready unless
  another subtitle was picked meanwhile. A new playback stops a job still running. (2) Wyzie (`src/wyzie.js`,
  sub.wyzie.io) as the backup subtitle source: `subtitles:search` adds Wyzie results (by IMDb id, else TMDB id,
  season, episode) for each asked language OpenSubtitles has nothing in; `download-subtitle-track` takes
  `wyzie:<id>` (cached `wyzie-<id>.vtt`). Key: `WYZIE_API_KEY`, else
  `%USERPROFILE%\Desktop\Github Repos\.access\wyzie_subtitles_api_key.txt` (or `%USERPROFILE%\Github Repos\...`,
  or `.access` beside this repo); never logged or sent to the renderer. Checks: `tests/test_wyzie_subtitles.js`
  (offline). Not verified on the PC (no live Wyzie request, no better-subtitles run from this session).
  Also: the stream-audio extraction no longer logs its ffmpeg arguments (the stream address carries access keys).
- **2.21.8** (merged as #63; branch `fix/web-playback-full-length-and-reload`, Tue, 15 Dec 2026; michael's report the same day):
  (1) in a browser without HLS (desktop Chrome / Firefox, Android) a stream played ~10.5 s, stopped, and play
  repeated those seconds; the first source was then taken for a provider error clip. Cause: `/api/transcode`'s
  progressive MP4 (`emptyMoov: false` since 2.21.0) has a moov whose duration is its first fragment (10.43 s at
  NVENC's 250-frame keyframe interval); the browser believed it, and the status-clip guard (`duration < 60`)
  fired. It became the usual path with 2.21.6 (1080p sources first: no transcode decision, so the bare address
  played through the piped route; 4K sources had gone through MediaSource). Fix: those browsers
  (`window.__vwServerTranscode`, web-overrides.js) play every stream through the MediaSource transcode, which
  sets the probed runtime; no piped ffmpeg starts first; the status clip is recognised from the probe's
  `durationSeconds` (the source file itself), the `<video>` duration only where it is the source's (desktop app,
  HLS); no seek-bar preview copy in the web client. The piped route is now only `fallbackDirect`'s.
  (2) the automatic reload after a mid-play error ("Reloading the stream…") left the web client's video stopped
  at 0: `reloadStream` compared `vp.src` (the rewritten `/api/hls/...` address) with the address it set, never
  equal, so it neither seeked nor resumed. Now it compares `vp._vwSourceUrl`. HLS: a reload keeps its session
  (key without `reload=`), its duration and segments; the ffmpeg on the old link stops and the next segment
  starts one on the fresh link. PR #62 (autoplay off before the transcode decision) was closed unmerged at
  michael's request: those were not the reloads he meant.
  Checked: `tests/test_web_full_length.js` 6/6 (real ffmpeg for the cause), playback_fixes, transcode_mse,
  transcode_backpressure, series_resume, web_playback_devices, version. Not checked: a real play in a browser.
  Known limit: the server's MediaSource transcode is one ffmpeg (`transcode.ipc.js`), so two browsers playing at
  once stop each other's; HLS (iPad) is per title.

- **2.21.7** (branch `vw-codex-rd-cached-again`, Mon, 14 Dec 2026): regression from 2.21.3 fixed. 2.21.3 treated every
  Comet `[RD⚡]` as uncached, so releases Real-Debrid had lost their place at the head of the play queue, the 8 tries
  went to releases it did not have (each answered with Comet's MEDIA_NOT_CACHED_YET video, shown as "downloading")
  and playback fell through to Deepbrid, which has far fewer. A Real-Debrid ⚡ counts as cached again
  (`src/realdebrid/candidates.js` `NO_CACHE_SIGNAL` is empty); a false ⚡ is still caught by the size probe in
  `src/realdebrid/stream.js`. The AllDebrid `alt` from 2.21.1 is kept. `isCometCached` now returns a boolean.
  Checked: `node tests/test_stream_picker.js` 19/19, `test_version.js`. Not checked: a real play in the app.
- **2.21.6** (PR perf/web-playback-other-devices): a movie stuttered on the iPad (Safari and the home-screen app,
  over LAN; michael, Mon 14 Dec 2026). What the code shows about the path: the iPad gets HLS (`web/hls-route.js`),
  every 6 s segment transcoded on the PC by ffmpeg (NVENC, 1080p); ffmpeg reads the source from Comet's
  `/playback/` URL, i.e. debrid CDN -> Comet's VPN exit -> OVH -> tailnet -> PC (`PROXY_DEBRID_STREAM`); the ranking
  picked the best cached source, usually a 4K remux (50-80 Mbps) for a 1080p output; after 15 s of play Moments
  read the title a second time through the same path, with its models on the same GPU; and `streaming.vaultwares.ca`
  is greencloud's nginx (`web/service/streaming.vaultwares.ca.conf`), so segments go PC -> greencloud -> iPad, not
  straight over the LAN. Changed: (1) Moments is off for plays on another device (`web/moments-guard.js`: the
  hand-over is refused server-side and the page drops `indexPlayback`, so no lighter copy is resolved either), and
  Moments reads already running are paused while another device plays, resumed 2 min after (only those this server
  paused); (2) the web client ranks a 1080p source first (`window.__vwSourceCeiling`, `js/streaming/ranking.js`:
  above 1080p scores like a 720p, remux and HDR/DV bonuses off; desktop app unchanged); (3) HLS: a stopped ffmpeg
  restarts while the viewer still has 90 s of segments (it used to restart only when Safari asked for a missing
  segment: a stall per restart), 4 min ahead instead of 2, and the log prints ffmpeg's speed once a minute and every
  segment that kept the viewer waiting; (4) the browser player bar drops Jump to and Who is this in every web client
  (`css/mobile.css`), and the page's js/css links carry `?v=<version>` with `index.html` sent `no-cache`, so a Safari
  tab can't keep an older bar. Not measured: a cloud session can't reach the PC (Next action 1).

- **2.21.5** (PR fix/mobile-player-topbar): web client on phones and tablets: the player's title reads "Title - (Year) - FR" (audio language of the playing track; everywhere, desktop too), larger top bar and title (beats the console theme's `redesign-player.css` !important), seek bar back on the button row (phones under 600px keep it on its own row), page and grid containers locked while the player is open (`js/mobile.js` pins the body), iOS standalone top floor raised to 44px and applied to the player's top bar. 2.21.4 (merged): pause when the app is left, shorter player bar. Not yet checked on the iPad.

## Next actions

Checked against the code on Sat, 12 Dec 2026; the July docs that listed these are in `docs/state/archive/`.

1. **Pull and restart on Clopeux-Desktop** (owed since 2.21.0, a cloud session can't reach the PC): `git pull`
   in vault-streaming, restart the VaultStreamingWeb runnable (Runnables window or runner API) and the desktop app
   if nobody is watching. 2.21.6: play a movie on the iPad and read the web server log: `[web:hls] ... ffmpeg at
   N x real time` under 1 means the source path (Comet's VPN exit) or the encode is too slow; `segment N kept the
   viewer waiting` lines are the stalls. `nslookup streaming.vaultwares.ca` on the iPad's network says whether it
   is greencloud (100.73.93.84) or the PC. Then play a 4K source with a 1080p ceiling: pause for a minute (the log shows
   `stdout paused`, no QuotaExceeded), click the seek bar past the buffer (playback restarts there).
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

- **Rotate the AllDebrid and Real-Debrid keys** (Sat, 12 Dec 2026): the public StremThru instance received both
  until today; then put the new keys in Comet's config. AllDebrid was renewed the same day.

## Decisions on record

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
