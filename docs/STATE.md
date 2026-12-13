# vault-streaming — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sat, 12 Dec 2026 20:19 (Claude, workstation session: iOS web client, pause when the app is left, shorter player bar, top-bar inset under the iOS 26 frosted bar)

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

- **2.21.4** (PR fix/ios-pwa-player): web client on phones and tablets pauses the player when the app is left (not in picture in picture), shows only previous, play/pause, next, seek bar, times, episodes, audio, subtitles, fullscreen, larger; also carries the pending workstation changes (shared user-state sync `src/user-state-sync.js` wired into main.js and web/server.js settings load/save, ASR tuning: denoise off, readrate 8, nemo-speech build dir `VW_NEMO_SPEECH_BUILD_DIR`, Nemotron left context 56, details-modal button styling and similar-row layout fix); iOS home-screen app keeps the top bar below the system's frosted status-bar overlay (WebKit bug 301994, no switch to turn it off; `--vw-top-inset` floor 24px in `css/mobile.css`). Not yet checked on the iPad itself.

## Next actions

Checked against the code on Sat, 12 Dec 2026; the July docs that listed these are in `docs/state/archive/`.

1. **Pull and restart on Clopeux-Desktop** (owed since 2.21.0, a cloud session can't reach the PC): `git pull`
   in vault-streaming, restart the VaultStreamingWeb runnable (Runnables window or runner API) and the desktop app
   if nobody is watching. Then play a 4K source with a 1080p ceiling: pause for a minute (the log shows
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
