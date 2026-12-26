import SwiftUI
import AVFoundation
import MediaPlayer
import Combine

/// Coordinates `AVPlayer` HLS playback, audio track selection, WebVTT subtitles & AI transcripts,
/// dead-link auto-reload, Keep-Warm / Moments indexing, and series episode flow.
@MainActor
public final class PlayerViewModel: NSObject, ObservableObject {
    @Published public var currentItem: StreamPlaybackItem
    @Published public var player: AVPlayer? = nil

    @Published public var isLoadingStream: Bool = true
    @Published public var statusBanner: String? = nil
    @Published public var errorMessage: String? = nil

    @Published public var currentPosition: Double = 0
    @Published public var currentDuration: Double = 0
    @Published public var isPlaying: Bool = false

    // Audio
    @Published public var audioTracks: [AudioTrackInfo] = []
    @Published public var selectedAudioIndex: Int? = nil

    // Subtitles & Transcript
    @Published public var subtitleTracks: [SubtitleTrack] = []
    @Published public var selectedSubtitleId: String? = nil // nil = off, "ai_transcript" = AI
    @Published public var activeSubtitleText: String? = nil
    @Published public var subtitleSyncOffset: Double = 0
    @Published public var transcriptStatus: TranscriptStatus? = nil
    /// AI subtitles asked for in the subtitle sheet (a catalog file translated on the server); nil = not asked
    @Published public var aiSubtitleStatus: AiSubtitleStatus? = nil

    // Series Flow
    @Published public var seasons: [SeasonSummary] = []
    @Published public var selectedEpisodeSeason: Int = 1
    @Published public var seasonEpisodes: [EpisodeItem] = []
    @Published public var showProgressMap: [String: WatchProgressRecord] = [:]
    @Published public var prevEpisode: (season: Int, episode: Int, info: EpisodeItem?)? = nil
    @Published public var nextEpisode: (season: Int, episode: Int, info: EpisodeItem?)? = nil
    @Published public var currentEpisodeName: String? = nil

    // Up Next Overlay
    @Published public var showUpNextCard: Bool = false
    @Published public var upNextCountdown: Int? = nil
    @Published public var showEpisodesDrawer: Bool = false

    private var activeCues: [SubtitleCue] = []
    private var timeObserverToken: Any?
    private var statusObserver: NSKeyValueObservation?
    private var rateObserver: NSKeyValueObservation?
    private var endObserverToken: Any?
    private var failureObserverToken: Any?

    private var lastProgressSaveAt: Date = .distantPast
    private var lastKeepWarmAt: Date = .distantPast
    private var playedSeconds: Double = 0
    private var momentsIndexed: Bool = false
    private var introSkipDone: Bool = false
    private var preloadedNext: Bool = false
    private var upNextDismissed: Bool = false
    private var creditsDone: Bool = false
    private var hasEnded: Bool = false

    private var autoReloadCount: Int = 0
    private var lastGoodPosition: Double = 0
    private var lastReloadAt: Date? = nil
    private var countdownTask: Task<Void, Never>? = nil
    /// A fresh open waiting for the audio choice before it builds the player item.
    private var openTask: Task<Void, Never>? = nil
    private var transcriptPollTask: Task<Void, Never>? = nil
    private var aiSubtitleTask: Task<Void, Never>? = nil
    private var artworkTask: Task<Void, Never>? = nil
    private var cachedArtwork: MPMediaItemArtwork? = nil
    private var remoteCommandCleanups: [() -> Void] = []
    private var hasCleanedUp: Bool = false
    // Google Cast (CastManager): where the last load started, and the TV's position mirrored into currentPosition
    private var lastResumeAt: Double = 0
    private var castPositionSink: AnyCancellable? = nil

    public let onFinish: (_ position: Double, _ duration: Double, _ completed: Bool) -> Void

    public init(
        item: StreamPlaybackItem,
        onFinish: @escaping (_ position: Double, _ duration: Double, _ completed: Bool) -> Void
    ) {
        self.currentItem = item
        self.currentPosition = item.startPosition
        self.lastGoodPosition = item.startPosition
        self.selectedEpisodeSeason = item.season ?? 1
        self.onFinish = onFinish
        super.init()
    }

    public var effectiveRawId: String {
        if let r = currentItem.rawId, !r.isEmpty { return r }
        if let t = currentItem.tmdbId, t > 0 { return String(t) }
        return currentItem.title
    }

    public var isSeriesEpisode: Bool {
        currentItem.mediaType == "tv" && currentItem.season != nil && currentItem.episode != nil
    }

    public var headerTitle: String {
        if isSeriesEpisode, let s = currentItem.season, let e = currentItem.episode {
            var parts = [currentItem.title, L10n.shortSeasonEpisode(s, e)]
            if let epName = currentEpisodeName, !epName.isEmpty {
                parts.append(epName)
            }
            return parts.joined(separator: " · ")
        }
        return currentItem.title
    }

    // MARK: - Lifecycle

    public func start() {
        configureAudioSession()
        UIApplication.shared.isIdleTimerDisabled = true
        setupRemoteControls()
        attachCast()
        loadCurrentItem(resumeAt: currentItem.startPosition, audioIndex: nil)
    }

    // MARK: - Google Cast

    /// While casting, the TV plays and this player waits paused; the TV's position stands for currentPosition, so an
    /// audio switch, a reload, the history and the hand-back all start from where the TV is.
    private func attachCast() {
        let cast = CastManager.shared
        cast.mediaProvider = { [weak self] in self?.castMedia() }
        cast.onCastStarted = { [weak self] in
            guard let self else { return }
            self.lastResumeAt = self.currentPosition > 1 ? self.currentPosition : self.lastGoodPosition
            self.player?.pause()
        }
        cast.onCastEnded = { [weak self] position in
            guard let self, let player = self.player else { return }
            if position > 1 {
                self.currentPosition = position
                self.lastGoodPosition = position
                player.seek(to: CMTime(seconds: position, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
            }
            player.play()
        }
        castPositionSink = cast.$remotePosition.sink { [weak self] p in
            Task { @MainActor [weak self] in
                guard let self, CastManager.shared.isCasting, p > 1 else { return }
                self.currentPosition = p
                self.lastGoodPosition = p
            }
        }
    }

    private func castMedia() -> CastManager.Media {
        // a poster on this server needs the token, which the TV does not have: only an outside picture is sent
        let poster = currentItem.posterUrl.flatMap(URL.init(string:)).flatMap { url -> URL? in
            guard let host = url.host, url.scheme?.hasPrefix("http") == true,
                  host != Api.shared.activeServerURL.host else { return nil }
            return url
        }
        return CastManager.Media(
            sourceURL: currentItem.url.absoluteString,
            audioIndex: selectedAudioIndex,
            title: currentItem.title,
            subtitle: isSeriesEpisode ? headerTitle : nil,
            posterURL: poster,
            position: lastResumeAt,
            duration: currentDuration,
            subtitles: castSubtitles()
        )
    }

    private func castSubtitles() -> CastManager.Subtitles? {
        guard let id = selectedSubtitleId, !activeCues.isEmpty else { return nil }
        let language: String?
        switch id {
        case "ai_transcript": language = transcriptStatus?.lang
        case "ai_catalog": language = aiSubtitleStatus?.lang
        default: language = subtitleTracks.first(where: { $0.id == id })?.language
        }
        return CastManager.Subtitles(
            trackId: id,
            cues: activeCues,
            offset: subtitleSyncOffset,
            language: language,
            name: language.flatMap { Locale.current.localizedString(forLanguageCode: $0) } ?? tr("Subtitles", "Sous-titres"),
            isComplete: id != "ai_transcript" || transcriptStatus?.partial != true
        )
    }

    public func cleanup() {
        guard !hasCleanedUp else { return }
        hasCleanedUp = true

        countdownTask?.cancel()
        countdownTask = nil
        openTask?.cancel()
        openTask = nil
        transcriptPollTask?.cancel()
        transcriptPollTask = nil
        aiSubtitleTask?.cancel()
        aiSubtitleTask = nil
        artworkTask?.cancel()
        artworkTask = nil

        for remove in remoteCommandCleanups {
            remove()
        }
        remoteCommandCleanups.removeAll()

        castPositionSink?.cancel()
        castPositionSink = nil
        CastManager.shared.detachPlayer()

        detachPlayerObservers()
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil

        UIApplication.shared.isIdleTimerDisabled = false
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil

        let finalCompleted = creditsDone || AppConfig.isWatchedAt(position: currentPosition, duration: currentDuration)
        let pos = currentPosition
        let dur = currentDuration
        let item = currentItem
        let rawId = effectiveRawId

        Task {
            if finalCompleted {
                await Api.shared.markWatched(
                    mediaType: item.mediaType ?? "movie",
                    rawId: rawId,
                    title: item.title,
                    posterUrl: item.posterUrl,
                    year: item.year,
                    season: item.season,
                    episode: item.episode
                )
            } else if dur > 0 && pos > 1 {
                await Api.shared.recordProgress(
                    mediaType: item.mediaType ?? "movie",
                    tmdbId: item.tmdbId,
                    rawId: rawId,
                    title: item.title,
                    position: pos,
                    duration: dur,
                    completed: false,
                    posterUrl: item.posterUrl,
                    year: item.year,
                    season: item.season,
                    episode: item.episode,
                    lastSource: item.sourceStream
                )
            }
        }

        onFinish(pos, dur, finalCompleted)
    }

    // MARK: - Stream Loading

    private func configureAudioSession() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .moviePlayback, policy: .longFormVideo)
            try session.setActive(true)
        } catch {
            print("[NativePlayer] Failed to set AVAudioSession category: \(error)")
        }
    }

    private func loadCurrentItem(resumeAt: Double, audioIndex: Int?, cacheBust: Bool = false) {
        detachPlayerObservers()
        openTask?.cancel()
        openTask = nil
        isLoadingStream = true
        errorMessage = nil

        // A fresh title or source: the audio track is chosen first (the server's audio probe, at most
        // audioChoiceWaitSeconds), then the stream opens once with it. It used to open with track 0 at once and open
        // again with the chosen track when the probe answered, so the server prepared the stream twice (operator,
        // Sun 20 Dec 2026: "Preparing stream" very slow; measured 17 s per open, twice when the wanted track is not
        // the first).
        if audioIndex == nil && !cacheBust {
            resetForFreshItem()
            let url = currentItem.url.absoluteString
            openTask = Task { [weak self] in
                let result = await Self.probeAudio(url: url, preferredLang: AppConfig.preferredStreamLang,
                                                   seconds: Self.audioChoiceWaitSeconds)
                guard let self, !Task.isCancelled, self.currentItem.url.absoluteString == url else { return }
                let chosen = self.applyAudioProbe(result)
                self.attachItem(resumeAt: resumeAt, audioIndex: chosen == 0 ? nil : chosen, cacheBust: false)
                if let result, result.needsDetection == true {
                    await self.detectAudioAndSwitch(result, chosen: chosen ?? 0)
                }
            }
            return
        }
        attachItem(resumeAt: resumeAt, audioIndex: audioIndex, cacheBust: cacheBust)
    }

    private static let audioChoiceWaitSeconds: Double = 10

    /// The server's audio probe, or nil when it fails or takes longer than `seconds` (the stream then opens on the
    /// file's first track, as before).
    private static func probeAudio(url: String, preferredLang: String, seconds: Double) async -> AudioProbeResult? {
        await withTaskGroup(of: AudioProbeResult?.self) { group in
            group.addTask { await Api.shared.probeAudioTracks(url: url, preferredLang: preferredLang) }
            group.addTask {
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
    }

    /// The probe's tracks and choice as the player's; the chosen index, or nil without a probe.
    private func applyAudioProbe(_ result: AudioProbeResult?) -> Int? {
        guard let result, let tracks = result.tracks, !tracks.isEmpty else { return nil }
        audioTracks = tracks
        let chosen = result.chosenAudioIndex ?? tracks[0].audioIndex
        selectedAudioIndex = chosen
        return chosen
    }

    private func attachItem(resumeAt: Double, audioIndex: Int?, cacheBust: Bool) {
        let sourceURLString = currentItem.url.absoluteString
        let targetURL: URL
        if let hls = Api.shared.hlsURL(for: sourceURLString, audioIndex: audioIndex, maxHeight: AppConfig.maxStreamHeight) {
            if cacheBust, var comps = URLComponents(url: hls, resolvingAgainstBaseURL: false) {
                var items = comps.queryItems ?? []
                items.append(URLQueryItem(name: "reload", value: String(Int(Date().timeIntervalSince1970))))
                comps.queryItems = items
                targetURL = comps.url ?? hls
            } else {
                targetURL = hls
            }
        } else {
            targetURL = currentItem.url
        }

        let asset = AVURLAsset(url: targetURL, options: ["AVURLAssetHTTPHeaderFieldsKey": Api.shared.authHeaders])
        let playerItem = AVPlayerItem(asset: asset)

        let avPlayer = player ?? AVPlayer()
        avPlayer.replaceCurrentItem(with: playerItem)
        self.player = avPlayer

        attachObservers(for: avPlayer, item: playerItem, resumeAt: resumeAt)
        lastResumeAt = resumeAt
        if CastManager.shared.isCasting {
            // the TV plays the new source / track; this player waits paused
            avPlayer.pause()
            Task { await CastManager.shared.sendCurrent() }
        }
    }

    /// Per-episode state, on a fresh episode / source load (not on an audio switch or a reload).
    private func resetForFreshItem() {
        do {
            audioTracks = []   // the probe that opens this item fills them
            playedSeconds = 0
            momentsIndexed = false
            introSkipDone = false
            preloadedNext = false
            upNextDismissed = false
            creditsDone = false
            hasEnded = false
            showUpNextCard = false
            upNextCountdown = nil
            countdownTask?.cancel()
            activeCues = []
            activeSubtitleText = nil
            selectedSubtitleId = nil
            currentEpisodeName = nil
            loadPosterArtworkOnce()

            Task { await loadSubtitlesAndTranscript() }
            if isSeriesEpisode {
                Task { await loadSeriesContext() }
            }
        }
    }

    private func detachPlayerObservers() {
        statusObserver?.invalidate()
        statusObserver = nil
        rateObserver?.invalidate()
        rateObserver = nil
        if let endToken = endObserverToken {
            NotificationCenter.default.removeObserver(endToken)
            endObserverToken = nil
        }
        if let fToken = failureObserverToken {
            NotificationCenter.default.removeObserver(fToken)
            failureObserverToken = nil
        }
        if let tToken = timeObserverToken {
            player?.removeTimeObserver(tToken)
            timeObserverToken = nil
        }
    }

    private func attachObservers(for avPlayer: AVPlayer, item: AVPlayerItem, resumeAt: Double) {
        statusObserver = item.observe(\.status, options: [.new]) { [weak self] observed, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                switch observed.status {
                case .readyToPlay:
                    self.isLoadingStream = false
                    self.statusBanner = nil
                    let dur = observed.duration.seconds
                    if dur.isFinite && dur > 0 {
                        self.currentDuration = dur
                        // Provider error status clip check (< 60 s for a movie)
                        if !self.isSeriesEpisode && dur < 60 && self.autoReloadCount < 1 {
                            await self.tryNextCandidateOnFailure()
                            return
                        }
                    }

                    var seekTarget = resumeAt
                    if seekTarget <= 5, !self.introSkipDone, self.isSeriesEpisode {
                        self.introSkipDone = true
                        let skip = AppConfig.seriesSkip(for: self.effectiveRawId).intro
                        if skip > 0 && (self.currentDuration <= 0 || Double(skip) < self.currentDuration - 60) {
                            seekTarget = Double(skip)
                            self.showTransientBanner(tr("Intro skipped (\(skip) s)", "Intro passée (\(skip) s)"))
                        }
                    }

                    if seekTarget > 1 && (self.currentDuration <= 0 || seekTarget < self.currentDuration - 3) {
                        let target = CMTime(seconds: seekTarget, preferredTimescale: 600)
                        _ = await avPlayer.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
                    }
                    if !CastManager.shared.isCasting { avPlayer.play() }

                case .failed:
                    self.isLoadingStream = false
                    await self.handleStreamFailure(error: observed.error)

                default:
                    break
                }
            }
        }

        rateObserver = avPlayer.observe(\.timeControlStatus, options: [.new]) { [weak self] p, _ in
            Task { @MainActor [weak self] in
                self?.isPlaying = (p.timeControlStatus == .playing)
                self?.updateNowPlaying()
            }
        }

        endObserverToken = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemDidPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleEpisodeEnded()
            }
        }

        failureObserverToken = NotificationCenter.default.addObserver(
            forName: .AVPlayerItemFailedToPlayToEndTime,
            object: item,
            queue: .main
        ) { [weak self] notification in
            let err = notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
            Task { @MainActor [weak self] in
                await self?.handleStreamFailure(error: err)
            }
        }

        let interval = CMTime(seconds: 0.5, preferredTimescale: 600)
        timeObserverToken = avPlayer.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            Task { @MainActor [weak self] in
                self?.onTimeTick(seconds: time.seconds)
            }
        }
    }

    private func onTimeTick(seconds: Double) {
        guard seconds.isFinite else { return }
        currentPosition = max(0, seconds)

        if let dur = player?.currentItem?.duration.seconds, dur.isFinite && dur > 0 {
            currentDuration = dur
        }

        if isPlaying && currentPosition > 1 {
            lastGoodPosition = currentPosition
            playedSeconds += 0.5
            if let lastReloadAt, Date().timeIntervalSince(lastReloadAt) >= 60 {
                autoReloadCount = 0
                self.lastReloadAt = nil
            }
        }

        // Update active subtitle cue
        activeSubtitleText = WebVTTParser.activeCue(in: activeCues, at: currentPosition, offset: subtitleSyncOffset)

        let now = Date()

        // Progress save every 10 s
        if isPlaying && now.timeIntervalSince(lastProgressSaveAt) >= 10 && currentDuration > 0 && currentPosition > 1 && !creditsDone {
            lastProgressSaveAt = now
            let completed = AppConfig.isWatchedAt(position: currentPosition, duration: currentDuration)
            let item = currentItem
            let rawId = effectiveRawId
            let pos = currentPosition
            let dur = currentDuration
            Task {
                await Api.shared.recordProgress(
                    mediaType: item.mediaType ?? "movie",
                    tmdbId: item.tmdbId,
                    rawId: rawId,
                    title: item.title,
                    position: pos,
                    duration: dur,
                    completed: completed,
                    posterUrl: item.posterUrl,
                    year: item.year,
                    season: item.season,
                    episode: item.episode,
                    lastSource: item.sourceStream
                )
            }
        }

        // Keep-warm while paused every 60 s
        if !isPlaying && now.timeIntervalSince(lastKeepWarmAt) >= 60 {
            lastKeepWarmAt = now
            let urlStr = currentItem.url.absoluteString
            Task { await Api.shared.keepStreamWarm(url: urlStr) }
        }

        // Moments indexing after 2 minutes of playback
        if !momentsIndexed && playedSeconds >= 120 {
            momentsIndexed = true
            let idx = selectedAudioIndex ?? 0
            let track = audioTracks.first { $0.audioIndex == idx }
            let item = currentItem
            let rawId = effectiveRawId
            let dur = currentDuration > 0 ? currentDuration : nil
            Task {
                await Api.shared.indexMomentsPlayback(
                    url: item.url.absoluteString,
                    title: item.title,
                    rawId: rawId,
                    mediaType: item.mediaType ?? "movie",
                    season: item.season,
                    episode: item.episode,
                    audioIndex: idx,
                    language: track?.lang ?? "und",
                    languageSource: track?.langSource ?? "none",
                    durationSec: dur,
                    sourceRelease: item.sourceStream?.cleanReleaseTitle
                )
            }
        }

        // Series Up Next, Preload, and Credits End
        if isSeriesEpisode && currentDuration >= 60 {
            let end = effectiveEndSeconds
            let remaining = end - currentPosition

            if !preloadedNext && remaining <= NextEpisodePreloader.preloadBeforeEndSeconds && remaining > 0,
               let next = nextEpisode {
                preloadedNext = true
                NextEpisodePreloader.shared.preload(
                    mediaTitle: currentItem.title,
                    rawId: effectiveRawId,
                    tmdbId: currentItem.tmdbId,
                    season: next.season,
                    episode: next.episode
                )
            }

            let upNextThreshold = Double(AppConfig.upNextSeconds)
            if upNextThreshold > 0 && !showUpNextCard && !upNextDismissed && !hasEnded && remaining <= upNextThreshold && remaining > 0,
               nextEpisode != nil {
                showUpNextCard = true
            }

            if !hasEnded && currentPosition >= min(end, currentDuration - 1) {
                creditsDone = true
                handleEpisodeEnded()
            }
        }

        updateNowPlaying()
    }

    private var effectiveEndSeconds: Double {
        guard currentDuration > 0 else { return .infinity }
        let outro = AppConfig.seriesSkip(for: effectiveRawId).outro
        if outro > 0 && Double(outro) < currentDuration - 30 {
            return currentDuration - Double(outro)
        }
        return currentDuration
    }

    // MARK: - Audio Track Choice

    /// The probe found tracks with no language tag while a specific language is wanted: Nemotron listens to up to
    /// two of them (after the stream has opened), and the player switches when one is the wanted language.
    private func detectAudioAndSwitch(_ result: AudioProbeResult, chosen: Int) async {
        let preferred = AppConfig.preferredStreamLang
        guard let undetermined = result.undetermined, !undetermined.isEmpty else { return }
        let url = currentItem.url.absoluteString
        for idx in undetermined.prefix(2) where idx != chosen {
            if let detectedLang = await Api.shared.detectAudioLanguage(
                url: url,
                audioIndex: idx,
                durationSeconds: result.durationSeconds
            ), detectedLang == preferred {
                guard currentItem.url.absoluteString == url, selectedAudioIndex == chosen else { return }
                selectedAudioIndex = idx
                let pos = currentPosition > 1 ? currentPosition : lastGoodPosition
                loadCurrentItem(resumeAt: pos, audioIndex: idx)
                return
            }
        }
    }

    public func selectAudioTrack(_ track: AudioTrackInfo) {
        guard selectedAudioIndex != track.audioIndex else { return }
        selectedAudioIndex = track.audioIndex
        let pos = currentPosition > 1 ? currentPosition : lastGoodPosition
        loadCurrentItem(resumeAt: pos, audioIndex: track.audioIndex)
    }

    // MARK: - Subtitles & AI Transcript

    private func loadSubtitlesAndTranscript() async {
        let tracks = await Api.shared.fetchSubtitles(
            mediaType: currentItem.mediaType ?? "movie",
            tmdbId: currentItem.tmdbId,
            rawId: effectiveRawId,
            title: currentItem.title,
            year: currentItem.year.flatMap(Int.init),
            season: currentItem.season,
            episode: currentItem.episode,
            langs: "en,fr"
        )
        self.subtitleTracks = tracks.preferredFirst()

        // Check AI transcript status & poll while preparing
        await refreshTranscriptStatus()
        startTranscriptPollingIfNeeded()

        // Auto-select default subtitle language
        let pref = AppConfig.defaultSubtitleLang
        guard pref != "none", pref != "off", !pref.isEmpty else { return }

        if let best = tracks.first(where: {
            $0.language.lowercased().hasPrefix(pref.lowercased()) && !$0.machineTranslated
        }) ?? tracks.first(where: { $0.language.lowercased().hasPrefix(pref.lowercased()) }) {
            await selectSubtitleTrack(best)
        } else if let st = transcriptStatus, st.state == "ready",
                  (st.lang ?? "").lowercased().hasPrefix(pref.lowercased()) {
            await selectAiTranscript()
        }
    }

    private func refreshTranscriptStatus() async {
        if let st = try? await Api.shared.fetchTranscript(
            mediaType: currentItem.mediaType ?? "movie",
            rawId: effectiveRawId,
            season: currentItem.season,
            episode: currentItem.episode
        ) {
            self.transcriptStatus = st
        }
    }

    private func startTranscriptPollingIfNeeded() {
        transcriptPollTask?.cancel()
        transcriptPollTask = Task { [weak self] in
            // up to 2 h (a transcript grows with the film); cleanup() cancels it when the player closes
            for _ in 0..<480 {
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                guard !Task.isCancelled, let self else { return }
                let cuesBefore = self.transcriptStatus?.cues ?? 0
                await self.refreshTranscriptStatus()
                guard let st = self.transcriptStatus else { continue }
                // the transcript grows while the server reads the source ("ready" + partial): reload the shown
                // captions as cues are added, and keep polling until it is complete
                if st.state == "ready", self.selectedSubtitleId == "ai_transcript", (st.cues ?? 0) > cuesBefore {
                    await self.selectAiTranscript()
                }
                if st.state == "failed" || (st.state == "ready" && st.partial != true) {
                    return
                }
            }
        }
    }

    /// The language AI subtitles are made in: the subtitle language set in Settings, French when it is off.
    public var aiSubtitleLanguage: String {
        let pref = AppConfig.defaultSubtitleLang.lowercased()
        return (pref.isEmpty || pref == "none" || pref == "off") ? "fr" : String(pref.prefix(2))
    }

    /// AI subtitles (operator, Sat 19 Dec 2026): the server takes a catalog subtitle file in another language and
    /// translates it (no speech recognition), which takes a minute or two; shown once ready unless another subtitle
    /// was picked meanwhile.
    public func requestAiSubtitles() {
        if aiSubtitleStatus?.state == "working" { return }
        if let st = aiSubtitleStatus, st.state == "ready" {
            Task { await self.selectAiSubtitles(st) }
            return
        }
        let pickedBefore = selectedSubtitleId
        let target = aiSubtitleLanguage
        aiSubtitleStatus = AiSubtitleStatus(state: "working", step: "searching", done: nil, total: nil,
                                            path: nil, lang: target, from: nil, translated: nil, error: nil)
        showTransientBanner(tr("Preparing AI subtitles…", "Préparation des sous-titres IA…"))
        aiSubtitleTask?.cancel()
        aiSubtitleTask = Task { [weak self] in
            // up to ~15 min: a long film's translation goes in chunks of 200 lines
            for attempt in 0..<300 {
                if attempt > 0 { try? await Task.sleep(nanoseconds: 3_000_000_000) }
                guard !Task.isCancelled, let self else { return }
                let st: AiSubtitleStatus
                do {
                    st = try await Api.shared.fetchAiCatalogSubtitles(
                        mediaType: self.currentItem.mediaType ?? "movie",
                        rawId: self.effectiveRawId,
                        title: self.currentItem.title,
                        year: self.currentItem.year.flatMap(Int.init),
                        season: self.currentItem.season,
                        episode: self.currentItem.episode,
                        targetLang: target
                    )
                } catch {
                    if attempt < 3 { continue }   // a dropped request: ask again
                    self.aiSubtitleStatus = AiSubtitleStatus(state: "failed", step: nil, done: nil, total: nil, path: nil,
                                                             lang: target, from: nil, translated: nil,
                                                             error: error.localizedDescription)
                    self.showTransientBanner(tr("AI subtitles failed.", "Échec des sous-titres IA."))
                    return
                }
                guard !Task.isCancelled else { return }
                self.aiSubtitleStatus = st
                if st.state == "ready" {
                    if self.selectedSubtitleId == pickedBefore {
                        await self.selectAiSubtitles(st)
                        self.showTransientBanner(tr("AI subtitles ready.", "Sous-titres IA prêts."))
                    }
                    return
                }
                if st.state == "failed" {
                    self.showTransientBanner(st.error ?? tr("AI subtitles failed.", "Échec des sous-titres IA."))
                    return
                }
            }
        }
    }

    private func selectAiSubtitles(_ st: AiSubtitleStatus) async {
        guard let path = st.path, let url = Api.shared.mediaFileURL(serverPath: path) else { return }
        await loadVTT(from: url, trackId: "ai_catalog")
    }

    public func disableSubtitles() {
        selectedSubtitleId = nil
        activeCues = []
        activeSubtitleText = nil
        CastManager.shared.subtitlesChanged()
    }

    public func selectAiTranscript() async {
        guard let st = transcriptStatus, st.state == "ready",
              let path = st.path,
              let url = Api.shared.mediaFileURL(serverPath: path) else {
            return
        }
        await loadVTT(from: url, trackId: "ai_transcript")
    }

    public func selectSubtitleTrack(_ track: SubtitleTrack) async {
        do {
            let url: URL
            if let fileId = track.fileId {
                url = try await Api.shared.downloadSubtitleTrack(fileId: fileId)
            } else if let remoteId = track.remoteId {
                url = try await Api.shared.downloadSubtitleTrack(remoteId: remoteId)
            } else if let uStr = track.url, let parsed = URL(string: uStr) {
                url = parsed
            } else {
                return
            }
            await loadVTT(from: url, trackId: track.id)
        } catch {
            showTransientBanner(tr("Subtitle download failed.", "Échec du téléchargement des sous-titres."))
        }
    }

    private func loadVTT(from url: URL, trackId: String) async {
        do {
            let data = try await Api.shared.fetchData(from: url)
            guard let text = String(data: data, encoding: .utf8)
                ?? String(data: data, encoding: .isoLatin1) else {
                return
            }
            self.activeCues = WebVTTParser.parse(text)
            self.selectedSubtitleId = trackId
            self.activeSubtitleText = WebVTTParser.activeCue(
                in: self.activeCues,
                at: self.currentPosition,
                offset: self.subtitleSyncOffset
            )
            CastManager.shared.subtitlesChanged()
        } catch {
            showTransientBanner(tr("Could not read subtitle file.", "Impossible de lire ce fichier de sous-titres."))
        }
    }

    public func shiftSubtitleSync(_ delta: Double) {
        subtitleSyncOffset = (subtitleSyncOffset + delta).rounded(toPlaces: 2)
        activeSubtitleText = WebVTTParser.activeCue(in: activeCues, at: currentPosition, offset: subtitleSyncOffset)
        CastManager.shared.subtitlesChanged()
    }

    // MARK: - Stream Switching & Dead-Link Reload

    /// The source picked in the player's source list. It used to resolve only through Real-Debrid and, when that
    /// failed (a magnet-only release, or one not cached yet), to stop without a word while the old source played on:
    /// it looked like the list sent you back to the picker's choice (operator, Sun 20 Dec 2026). Now a magnet-only
    /// release goes through Deepbrid, as the first open does, and a source that does not open says why.
    public func switchStreamCandidate(_ candidate: TorrentStream) async {
        guard candidate.id != currentItem.sourceStream?.id else { return }
        let resumeAt = currentPosition > 1 ? currentPosition : lastGoodPosition
        statusBanner = tr("Opening this source…", "Ouverture de cette source…")
        var failure: String? = nil
        var opened: URL? = nil
        do {
            let hasURL = !(candidate.url ?? "").isEmpty
            if hasURL, let resolved = try await Api.shared.resolveStream(candidate) {
                if resolved.success == true, let uStr = resolved.streamUrl, let url = URL(string: uStr) {
                    opened = url
                } else if resolved.notCachedYet == true || resolved.notCached == true {
                    failure = tr("This source is not ready on the debrid service yet.", "Cette source n'est pas encore prête sur le service debrid.")
                } else {
                    failure = resolved.error
                }
            }
            // the same release through AllDebrid (or another service)
            if opened == nil, let alt = candidate.altStream,
               let resolved = try? await Api.shared.resolveStream(alt),
               resolved.success == true, let uStr = resolved.streamUrl, let url = URL(string: uStr) {
                opened = url
            }
            if opened == nil, !(candidate.magnet ?? "").isEmpty || !(candidate.hash ?? "").isEmpty,
               let db = try? await Api.shared.resolveDeepbridStream(candidate, season: currentItem.season, episode: currentItem.episode),
               db.success == true, let uStr = db.streamUrl, let url = URL(string: uStr) {
                opened = url
            }
        } catch {
            failure = error.localizedDescription
        }
        guard let url = opened else {
            statusBanner = nil
            showTransientBanner(tr("This source did not open", "Cette source n'a pas ouvert") + (failure.map { ": \($0)" } ?? "."),
                                seconds: 6)
            return
        }
        autoReloadCount = 0
        currentItem = StreamPlaybackItem(
            url: url,
            title: currentItem.title,
            posterUrl: currentItem.posterUrl,
            year: currentItem.year,
            startPosition: resumeAt,
            mediaType: currentItem.mediaType,
            tmdbId: currentItem.tmdbId,
            rawId: currentItem.rawId,
            season: currentItem.season,
            episode: currentItem.episode,
            sourceStream: candidate,
            candidates: currentItem.candidates
        )
        statusBanner = nil
        selectedAudioIndex = nil
        loadCurrentItem(resumeAt: resumeAt, audioIndex: nil, cacheBust: false)
    }

    public func reloadActiveStream(auto: Bool = false) async {
        let resumeAt = currentPosition > 1 ? currentPosition : lastGoodPosition
        lastReloadAt = Date()
        showTransientBanner(tr("Reloading stream…", "Rechargement du flux…"))

        if let src = currentItem.sourceStream,
           let resolved = try? await Api.shared.resolveStream(src),
           resolved.success == true,
           let uStr = resolved.streamUrl,
           let url = URL(string: uStr) {
            currentItem = StreamPlaybackItem(
                url: url,
                title: currentItem.title,
                posterUrl: currentItem.posterUrl,
                year: currentItem.year,
                startPosition: resumeAt,
                mediaType: currentItem.mediaType,
                tmdbId: currentItem.tmdbId,
                rawId: currentItem.rawId,
                season: currentItem.season,
                episode: currentItem.episode,
                sourceStream: src,
                candidates: currentItem.candidates
            )
            loadCurrentItem(resumeAt: resumeAt, audioIndex: selectedAudioIndex, cacheBust: true)
            return
        }

        if auto {
            loadCurrentItem(resumeAt: resumeAt, audioIndex: selectedAudioIndex, cacheBust: true)
        } else {
            await tryNextCandidateOnFailure()
        }
    }

    private func handleStreamFailure(error: Error?) async {
        if autoReloadCount < 3 {
            autoReloadCount += 1
            await reloadActiveStream(auto: true)
            return
        }
        await tryNextCandidateOnFailure(fallbackError: error)
    }

    private func tryNextCandidateOnFailure(fallbackError: Error? = nil) async {
        let currentId = currentItem.sourceStream?.id
        let remaining = currentItem.candidates.filter { $0.id != currentId && $0.url != nil }
        for candidate in remaining.prefix(4) {
            if let resolved = try? await Api.shared.resolveStream(candidate),
               resolved.success == true,
               let uStr = resolved.streamUrl,
               let url = URL(string: uStr) {
                autoReloadCount = 0
                // the new source has its own tracks: probe and choose again (a stale index kept the old label while
                // a:0 played, and stopped the probe from choosing)
                selectedAudioIndex = nil
                let pos = lastGoodPosition
                currentItem = StreamPlaybackItem(
                    url: url,
                    title: currentItem.title,
                    posterUrl: currentItem.posterUrl,
                    year: currentItem.year,
                    startPosition: pos,
                    mediaType: currentItem.mediaType,
                    tmdbId: currentItem.tmdbId,
                    rawId: currentItem.rawId,
                    season: currentItem.season,
                    episode: currentItem.episode,
                    sourceStream: candidate,
                    candidates: remaining
                )
                loadCurrentItem(resumeAt: pos, audioIndex: nil, cacheBust: false)
                return
            }
        }
        errorMessage = fallbackError?.localizedDescription
            ?? tr("Stream playback failed.", "Erreur lors de la lecture du flux.")
    }

    // MARK: - Series Flow (Adjacent Episodes, Up Next, Episodes Panel)

    private func loadSeriesContext() async {
        guard let season = currentItem.season, let episode = currentItem.episode else { return }
        let rawId = effectiveRawId

        // no `async let` (see MovieDetailsSheet.loadData)
        let title = currentItem.title
        let fetchedSeasons = Task { await SeriesResumeHelper.seasonsOf(rawId: rawId) }
        let fetchedNext = Task { await SeriesResumeHelper.adjacentEpisode(rawId: rawId, season: season, episode: episode, direction: +1) }
        let fetchedPrev = Task { await SeriesResumeHelper.adjacentEpisode(rawId: rawId, season: season, episode: episode, direction: -1) }
        let fetchedCur = Task { await SeriesResumeHelper.episodeInfo(rawId: rawId, season: season, episode: episode) }
        let fetchedProgress = Task { await Api.shared.fetchShowProgress(rawId: rawId, title: title) }

        let sList = await fetchedSeasons.value
        let nxt = await fetchedNext.value
        let prv = await fetchedPrev.value
        let curInfo = await fetchedCur.value
        let progList = await fetchedProgress.value

        self.seasons = sList
        self.nextEpisode = nxt
        self.prevEpisode = prv
        self.currentEpisodeName = curInfo?.name
        self.selectedEpisodeSeason = season

        var map: [String: WatchProgressRecord] = [:]
        for p in progList {
            if let ps = p.season, let pe = p.episode {
                map["\(ps):\(pe)"] = p
            }
        }
        self.showProgressMap = map
        self.seasonEpisodes = await SeriesResumeHelper.episodesOf(rawId: rawId, season: season)
    }

    public func loadDrawerSeason(_ season: Int) async {
        selectedEpisodeSeason = season
        seasonEpisodes = await SeriesResumeHelper.episodesOf(rawId: effectiveRawId, season: season)
    }

    public func dismissUpNextCard() {
        upNextDismissed = true
        showUpNextCard = false
        upNextCountdown = nil
        countdownTask?.cancel()
    }

    private func handleEpisodeEnded() {
        guard !hasEnded else { return }
        hasEnded = true

        if isSeriesEpisode {
            let item = currentItem
            let rawId = effectiveRawId
            Task {
                await Api.shared.markWatched(
                    mediaType: "tv",
                    rawId: rawId,
                    title: item.title,
                    posterUrl: item.posterUrl,
                    year: item.year,
                    season: item.season,
                    episode: item.episode
                )
            }
        }

        guard isSeriesEpisode, let next = nextEpisode else { return }
        showUpNextCard = true

        guard AppConfig.autoplayNextEpisode else {
            upNextCountdown = nil
            return
        }

        var remaining = 5
        upNextCountdown = remaining
        countdownTask?.cancel()
        countdownTask = Task { [weak self] in
            while remaining > 0 {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled, let self, !self.upNextDismissed else { return }
                remaining -= 1
                self.upNextCountdown = remaining
            }
            guard !Task.isCancelled, let self, !self.upNextDismissed else { return }
            // playEpisode cancels countdownTask, which is this task: let go of it first, or the next episode's
            // lookup (cancellation-aware URLSession) is cancelled with it
            self.countdownTask = nil
            await self.playEpisode(season: next.season, episode: next.episode)
        }
    }

    public func playEpisode(season: Int, episode: Int) async {
        countdownTask?.cancel()
        showUpNextCard = false
        showEpisodesDrawer = false
        isLoadingStream = true
        statusBanner = tr("Loading next episode…", "Chargement de l'épisode suivant…")

        // Save current progress before switching
        let prevItem = currentItem
        let prevRawId = effectiveRawId
        let prevPos = currentPosition
        let prevDur = currentDuration
        let prevDone = creditsDone || AppConfig.isWatchedAt(position: prevPos, duration: prevDur)
        if prevDur > 0 && prevPos > 1 {
            Task {
                if prevDone {
                    await Api.shared.markWatched(
                        mediaType: "tv",
                        rawId: prevRawId,
                        title: prevItem.title,
                        posterUrl: prevItem.posterUrl,
                        year: prevItem.year,
                        season: prevItem.season,
                        episode: prevItem.episode
                    )
                } else {
                    await Api.shared.recordProgress(
                        mediaType: "tv",
                        tmdbId: prevItem.tmdbId,
                        rawId: prevRawId,
                        title: prevItem.title,
                        position: prevPos,
                        duration: prevDur,
                        completed: false,
                        posterUrl: prevItem.posterUrl,
                        year: prevItem.year,
                        season: prevItem.season,
                        episode: prevItem.episode,
                        lastSource: prevItem.sourceStream
                    )
                }
            }
        }

        do {
            let outcome: ResolvedPlayOutcome
            if let preloaded = await NextEpisodePreloader.shared.takePreloaded(
                rawId: prevRawId,
                title: prevItem.title,
                season: season,
                episode: episode
            ) {
                outcome = preloaded
            } else {
                outcome = try await StreamResolver.shared.resolvePlayableStream(
                    mediaType: "tv",
                    tmdbId: prevItem.tmdbId,
                    rawId: prevRawId,
                    title: prevItem.title,
                    year: prevItem.year.flatMap(Int.init),
                    season: season,
                    episode: episode
                ) { [weak self] msg in
                    Task { @MainActor [weak self] in
                        self?.statusBanner = msg
                    }
                }
            }

            currentItem = StreamPlaybackItem(
                url: outcome.streamURL,
                title: prevItem.title,
                posterUrl: prevItem.posterUrl,
                year: prevItem.year,
                startPosition: outcome.startPosition,
                mediaType: "tv",
                tmdbId: prevItem.tmdbId,
                rawId: prevItem.rawId,
                season: season,
                episode: episode,
                sourceStream: outcome.stream,
                candidates: outcome.candidates
            )
            currentPosition = outcome.startPosition
            lastGoodPosition = outcome.startPosition
            selectedAudioIndex = nil
            loadCurrentItem(resumeAt: outcome.startPosition, audioIndex: nil, cacheBust: false)
        } catch {
            isLoadingStream = false
            statusBanner = nil
            errorMessage = error.localizedDescription
        }
    }

    private func showTransientBanner(_ message: String, seconds: Double = 2.5) {
        statusBanner = message
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if self?.statusBanner == message {
                self?.statusBanner = nil
            }
        }
    }

    // MARK: - Lock Screen / Remote Controls

    private func loadPosterArtworkOnce() {
        artworkTask?.cancel()
        cachedArtwork = nil
        guard let pStr = currentItem.posterUrl, let url = URL(string: pStr) else { return }
        artworkTask = Task { [weak self] in
            guard let (data, _) = try? await URLSession.shared.data(from: url),
                  let image = UIImage(data: data),
                  !Task.isCancelled else {
                return
            }
            self?.cachedArtwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
            self?.updateNowPlaying()
        }
    }

    private func setupRemoteControls() {
        let commandCenter = MPRemoteCommandCenter.shared()

        commandCenter.playCommand.isEnabled = true
        let playToken = commandCenter.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                if CastManager.shared.isCasting { CastManager.shared.setPaused(false) } else { self?.player?.play() }
            }
            return .success
        }

        commandCenter.pauseCommand.isEnabled = true
        let pauseToken = commandCenter.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in
                if CastManager.shared.isCasting { CastManager.shared.setPaused(true) } else { self?.player?.pause() }
            }
            return .success
        }

        commandCenter.togglePlayPauseCommand.isEnabled = true
        let toggleToken = commandCenter.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                let cast = CastManager.shared
                if cast.isCasting { return cast.setPaused(!cast.isRemotePaused) }
                guard let player = self?.player else { return }
                if player.timeControlStatus == .playing {
                    player.pause()
                } else {
                    player.play()
                }
            }
            return .success
        }

        commandCenter.skipForwardCommand.isEnabled = true
        commandCenter.skipForwardCommand.preferredIntervals = [10]
        let fwdToken = commandCenter.skipForwardCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                let cast = CastManager.shared
                if cast.isCasting { return cast.seek(to: cast.remotePosition + 10) }
                guard let player = self?.player else { return }
                let target = CMTimeAdd(player.currentTime(), CMTime(seconds: 10, preferredTimescale: 600))
                _ = await player.seek(to: target)
            }
            return .success
        }

        commandCenter.skipBackwardCommand.isEnabled = true
        commandCenter.skipBackwardCommand.preferredIntervals = [10]
        let bwdToken = commandCenter.skipBackwardCommand.addTarget { [weak self] _ in
            Task { @MainActor [weak self] in
                let cast = CastManager.shared
                if cast.isCasting { return cast.seek(to: cast.remotePosition - 10) }
                guard let player = self?.player else { return }
                let target = CMTimeSubtract(player.currentTime(), CMTime(seconds: 10, preferredTimescale: 600))
                _ = await player.seek(to: target)
            }
            return .success
        }

        commandCenter.changePlaybackPositionCommand.isEnabled = true
        let seekToken = commandCenter.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            Task { @MainActor [weak self] in
                if CastManager.shared.isCasting { return CastManager.shared.seek(to: posEvent.positionTime) }
                guard let player = self?.player else { return }
                _ = await player.seek(to: CMTime(seconds: posEvent.positionTime, preferredTimescale: 600))
            }
            return .success
        }

        remoteCommandCleanups = [
            { commandCenter.playCommand.removeTarget(playToken) },
            { commandCenter.pauseCommand.removeTarget(pauseToken) },
            { commandCenter.togglePlayPauseCommand.removeTarget(toggleToken) },
            { commandCenter.skipForwardCommand.removeTarget(fwdToken) },
            { commandCenter.skipBackwardCommand.removeTarget(bwdToken) },
            { commandCenter.changePlaybackPositionCommand.removeTarget(seekToken) }
        ]
    }

    private func updateNowPlaying() {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: currentItem.title,
            MPMediaItemPropertyPlaybackDuration: currentDuration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentPosition,
            MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? 1.0 : 0.0
        ]
        if let sub = currentItem.subtitleDisplay {
            info[MPMediaItemPropertyAlbumTitle] = sub
        }
        if let cachedArtwork {
            info[MPMediaItemPropertyArtwork] = cachedArtwork
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}

private extension Double {
    func rounded(toPlaces places: Int) -> Double {
        let divisor = pow(10.0, Double(places))
        return (self * divisor).rounded() / divisor
    }
}
