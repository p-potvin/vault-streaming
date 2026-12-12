# vault-streaming — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sat, 12 Dec 2026 14:40 (Claude, cloud session, docs tidy)

## Mandate

The VaultWares streaming client: TMDB discovery, debrid and Usenet resolution through Comet, library and watch
history, the player (transcode to a quality ceiling, audio-track picker, subtitles, clips, upscale), as an Electron
desktop app plus a web client for phones and tablets. Split out of vault-explorer in July 2026
(`EXTRACTION-NOTES.md`). Tailnet only.

## Live now

- **2.20.1** on `main` (Tue, 08 Dec 2026). Desktop app on Clopeux-Desktop.
- Web client: `web/server.js` on 8722, the **VaultStreamingWeb runnable** (vault-runnables; the old Windows task
  stays disabled on purpose). greencloud nginx serves `streaming.vaultwares.ca`, tailnet only (`web/service/`).
- Comet on OVH (`100.67.25.118`) holds the debrid keys; the app never calls a debrid service directly.
- Not verified from this session (cloud, no access to the PC).

## In flight

- PR #39: a WIP from a Nov 6 stash (iOS container: transcode, player, web overrides), draft, predates `main`. See
  Operator asks.

## Next actions

Checked against the code on Sat, 12 Dec 2026; the July docs that listed these are in `docs/state/archive/`.

1. **Live subtitles in the player.** The main process side exists (`src/live-subtitles.js`, Nemotron streaming
   model, `warm/start/stop-live-subtitles`, preload `startLiveSubtitles`), but no renderer button or overlay calls
   it. Add the control and the overlay; feed it the audio track the picker chose.
2. **Volume boost to 150 %**: Web Audio `GainNode` on the player, created on the first move past 100 %, with a
   fallback to 100 % when the source is not CORS-clean. The ASR gain slider in the subtitles modal is a different
   thing; leave it.
3. **Web client on desktop browsers**: use the HLS route (hls.js where there is no native HLS) so seeking past the
   buffer works; phones already use it.
4. **AllDebrid / TorBox look inactive** (July report: no loading state, falls back to RD). Debrid fixes landed on
   Fri, 20 Nov 2026; check once on the PC before building anything.
5. **Disk writes**: check that the resolved-link cache, watch history and thumbnails don't write on every tick.
6. **Subtitle styling** (font size, background opacity) and more translation targets.
7. **Overlapping speakers** in AI subtitles: the overlay should not stack two cues on top of each other.
8. `web/service/start-web.ps1`'s comment still says a scheduled task runs it: update it with the next code change.

## Operator asks

- **A1 (Sat, 12 Dec 2026):** PR #39 holds your old stashed iOS-container work. Close it, or should an agent rebase
  it onto `main`? I'd close it: `main` has moved on (HLS route, transcode changes since November) and the iOS
  README already describes the current path. Blocks: nothing.

## Decisions on record

- Sat, 12 Dec 2026, Claude: `TODO.md`, `ROADMAP.md`, `TASKS.md`, `PLAN-2026-07-22.md`, `HANDOFF.md` (21 Nov) and
  `agent-ledger.md` (May 2026, from the vault-explorer days) moved to `docs/state/archive/`: most of what they listed
  as open is done (audio-track picker, OpenSubtitles v5 with IMDb-id episode matching, clip IPC module, upscale
  control, watch-status cues on cards, library backup, flag icons in the build). The real open items are above.
- Sun, 29 Nov 2026, michael: every server runs as a runnable; the VaultStreamingWeb task was imported and disabled.
- Wed, 22 Jul 2026, michael: all debrid and torrent traffic goes through Comet; never call Real-Debrid directly.

## Ideas

- A "this device" line in Settings for the web client (`web/devices.js` already resolves the tailnet name).
- Sub-views for Movies and Series under Discover (the format toggle covers most of it today).
