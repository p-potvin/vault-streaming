import SwiftUI
import GoogleCast

/// Google Cast (Chromecast, Google TV) for the player (Sun, 20 Dec 2026; operator: the AirPlay button listed only the
/// iPad's own speakers, while other apps cast to the Google TV). AirPlay and Google Cast are different protocols: the
/// player keeps the AirPlay button and gains this one.
///
/// The TV's Default Media Receiver fetches the stream itself and cannot send the app's token header, so the app asks
/// the server for a cast ticket (`cast:ticket`, web/cast-tickets.js) and sends the TV
/// `/cast/<ticket>/api/hls/index.m3u8?src=…`: the encoded H.264 / AAC playlist (MPEG-TS segments), which every Cast
/// device plays. The TV reaches the server over the tailnet, like the app.
///
/// State is read from the cast state notification rather than the session listener's optional methods, whose Swift
/// names cannot be checked without a compiler here (a wrong one is never called, silently).
@MainActor
final class CastManager: ObservableObject {
    static let shared = CastManager()

    /// What the player has on screen, to send to the TV.
    struct Media {
        let sourceURL: String
        let audioIndex: Int?
        let title: String
        let subtitle: String?
        let posterURL: URL?
        let position: Double
        let duration: Double
        let subtitles: Subtitles?

        /// What makes it another stream for the TV.
        var key: String { "\(sourceURL)|\(audioIndex.map(String.init) ?? "-")" }
    }

    /// The subtitles the player shows. The TV gets its own copy as a WebVTT track (web/cast-tickets.js): the captions
    /// drawn over the player here never reach it.
    struct Subtitles {
        let trackId: String
        let cues: [SubtitleCue]
        let offset: Double
        let language: String?
        let name: String
        /// false while the server still adds lines (an AI transcript in progress)
        let isComplete: Bool

        var key: String { "\(trackId)|\(offset)" }
    }

    /// What the TV was last given.
    private struct Loaded {
        let mediaKey: String
        let ticket: String
        let subtitleKey: String?
        let subtitleEnd: Double
    }

    private static let subtitleTrackID = 1

    @Published private(set) var castState: GCKCastState = .noDevicesAvailable
    @Published private(set) var deviceName: String? = nil
    /// Where the TV is in the title (seconds), read every second while casting.
    @Published private(set) var remotePosition: Double = 0
    /// The TV is paused (or has stopped): the player's button shows "play".
    @Published private(set) var isRemotePaused: Bool = false
    /// The title's length as the TV reports it, 0 until it does.
    @Published private(set) var remoteDuration: Double = 0
    @Published var lastError: String? = nil

    var isCasting: Bool { castState == .connected }

    /// Set by the player while it is open: the title to send when a session starts, and what to do around it.
    var mediaProvider: (@MainActor () -> Media?)? = nil
    var onCastStarted: (@MainActor () -> Void)? = nil
    var onCastEnded: (@MainActor (Double) -> Void)? = nil

    private var positionTimer: Timer? = nil
    private var loaded: Loaded? = nil
    private var loadGeneration = 0
    /// After a command, the TV reports its old state for a moment: what was asked for stands until then.
    private var holdStatusUntil: Date = .distantPast
    private var lastLinesCheck: Date = .distantPast
    private var subtitleTask: Task<Void, Never>? = nil

    private init() {}

    /// Once, at launch.
    static func setUp() {
        let criteria = GCKDiscoveryCriteria(applicationID: kGCKDefaultMediaReceiverApplicationID)
        let options = GCKCastOptions(discoveryCriteria: criteria)
        options.physicalVolumeButtonsWillControlDeviceVolume = true
        // The SDK's default waits for a first tap on a cast button before it looks for devices; the player only showed
        // its button once a device was found, so the search never began (operator, Sun 20 Dec 2026: "got nothing").
        // Search from launch instead (this is when iOS asks for local network access).
        options.startDiscoveryAfterFirstTapOnCastButton = false
        GCKCastContext.setSharedInstanceWith(options)
        NotificationCenter.default.addObserver(forName: .gckCastStateDidChange, object: nil, queue: .main) { _ in
            Task { @MainActor in shared.castStateChanged() }
        }
        Task { @MainActor in shared.castStateChanged() }
    }

    private var sessionManager: GCKSessionManager { GCKCastContext.sharedInstance().sessionManager }

    private func castStateChanged() {
        let was = castState
        castState = GCKCastContext.sharedInstance().castState
        deviceName = sessionManager.currentCastSession?.device.friendlyName
        if castState == .connected && was != .connected {
            startPositionTimer()
            onCastStarted?()
            Task { await sendCurrent() }
        } else if castState != .connected && was == .connected {
            stopPositionTimer()
            let pos = remotePosition
            loaded = nil
            isRemotePaused = false
            remoteDuration = 0
            subtitleTask?.cancel()
            onCastEnded?(pos)
        }
    }

    /// Sends what the player has to the TV (a session that starts, or a new title / audio track while casting).
    func sendCurrent() async {
        guard isCasting, let media = mediaProvider?() else { return }
        if media.key == loaded?.mediaKey { return }
        await load(media, position: media.position > 5 ? media.position : 0, autoplay: true, reusing: nil)
        // subtitles picked while the ticket was being asked for
        if let now = mediaProvider?(), now.key == media.key, now.subtitles?.key != media.subtitles?.key {
            await syncSubtitles()
        }
    }

    // MARK: - Playback on the TV

    func setPaused(_ paused: Bool) {
        guard isCasting, let client = sessionManager.currentCastSession?.remoteMediaClient else { return }
        if paused {
            client.pause()
        } else if let status = client.mediaStatus, status.playerState != .idle {
            client.play()
        } else {
            // finished or stopped there: nothing left to resume, so the title is sent again
            guard let media = mediaProvider?() else { return }
            let length = max(media.duration, remoteDuration)
            let finished = length > 0 && remotePosition > length - 30
            Task { await load(media, position: finished ? 0 : remotePosition, autoplay: true, reusing: loaded) }
        }
        isRemotePaused = paused
        holdStatusUntil = Date().addingTimeInterval(2)
    }

    func seek(to seconds: Double) {
        guard isCasting, let client = sessionManager.currentCastSession?.remoteMediaClient else { return }
        let options = GCKMediaSeekOptions()
        options.interval = max(0, seconds)
        client.seek(with: options)
        remotePosition = max(0, seconds)
        holdStatusUntil = Date().addingTimeInterval(2)
    }

    // MARK: - Subtitles

    /// The player's subtitles changed (track, off, delay, more transcript lines). Waits a moment first, so several taps
    /// on the delay make one change on the TV.
    func subtitlesChanged() {
        subtitleTask?.cancel()
        guard isCasting else { return }
        subtitleTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard !Task.isCancelled else { return }
            await self?.syncSubtitles()
        }
    }

    /// Makes the TV show the player's subtitles. A track can only be given to the TV with the media, so a new one means
    /// loading the same stream again where the TV is; off, and on again, only switch the track it already has.
    private func syncSubtitles() async {
        // another title or audio track is on its way: its own load takes the subtitles along
        guard isCasting, let media = mediaProvider?(), let current = loaded, current.mediaKey == media.key,
              let client = sessionManager.currentCastSession?.remoteMediaClient else { return }

        guard let subs = media.subtitles else {
            if current.subtitleKey != nil { client.setActiveTrackIDs([]) }
            return
        }
        if subs.key == current.subtitleKey {
            client.setActiveTrackIDs([NSNumber(value: Self.subtitleTrackID)])
            guard needsMoreLines(subs, current) else { return }
        }
        await load(media, position: remotePosition, autoplay: !isRemotePaused, reusing: current)
    }

    /// A transcript grows while the film plays. Each reload interrupts the TV, so only when it nears the last line it
    /// has, and there is a good stretch more (or the end) to give it.
    private func needsMoreLines(_ subs: Subtitles, _ current: Loaded) -> Bool {
        guard let end = subs.cues.last?.endTime, end > current.subtitleEnd else { return false }
        return remotePosition > current.subtitleEnd - 20 && (subs.isComplete || end > current.subtitleEnd + 120)
    }

    /// The TV can reach the end of the lines it has well after the player got the last new ones.
    private func checkForMoreLines() {
        guard let current = loaded, current.subtitleKey != nil, remotePosition > current.subtitleEnd - 20,
              Date().timeIntervalSince(lastLinesCheck) >= 15 else { return }
        lastLinesCheck = Date()
        guard let subs = mediaProvider?()?.subtitles, subs.key == current.subtitleKey,
              needsMoreLines(subs, current) else { return }
        Task { await syncSubtitles() }
    }

    // MARK: - Loading

    private func load(_ media: Media, position: Double, autoplay: Bool, reusing current: Loaded?) async {
        loadGeneration += 1
        let generation = loadGeneration

        var ticket = current?.ticket
        var subtitleURL: URL? = nil
        if let ticket, let subs = media.subtitles {
            subtitleURL = await uploadSubtitles(subs, ticket: ticket)
        }
        if ticket == nil || (media.subtitles != nil && subtitleURL == nil) {
            // a first load, or a ticket the server no longer knows (it restarted)
            let fresh = await newTicket()
            ticket = fresh
            if let fresh, let subs = media.subtitles {
                subtitleURL = await uploadSubtitles(subs, ticket: fresh)
            }
        }
        // a newer load started meanwhile, or the session ended
        guard generation == loadGeneration, isCasting,
              let client = sessionManager.currentCastSession?.remoteMediaClient else { return }
        guard let ticket, let url = castURL(for: media, ticket: ticket) else {
            lastError = tr("The server did not give a cast ticket.", "Le serveur n'a pas donné de jeton de diffusion.")
            return
        }
        lastError = nil
        if media.subtitles != nil && subtitleURL == nil {
            lastError = tr("The subtitles could not be sent to the TV.", "Les sous-titres n'ont pas pu être envoyés à la télé.")
            if current != nil { return }   // the TV plays on as it was
        }

        let meta = GCKMediaMetadata(metadataType: .movie)
        meta.setString(media.title, forKey: kGCKMetadataKeyTitle)
        if let sub = media.subtitle { meta.setString(sub, forKey: kGCKMetadataKeySubtitle) }
        if let poster = media.posterURL { meta.addImage(GCKImage(url: poster, width: 500, height: 750)) }

        let info = GCKMediaInformationBuilder(contentURL: url)
        info.streamType = .buffered
        info.contentType = "application/x-mpegurl"
        info.metadata = meta

        let request = GCKMediaLoadRequestDataBuilder()
        if let subs = media.subtitles, let subtitleURL {
            // typed as optional: the SDK's initialiser has been both failable and not
            let track: GCKMediaTrack? = GCKMediaTrack(
                identifier: Self.subtitleTrackID,
                contentIdentifier: subtitleURL.absoluteString,
                contentType: "text/vtt",
                type: .text,
                textSubtype: .captions,
                name: subs.name,
                languageCode: subs.language,
                customData: nil
            )
            if let track {
                info.mediaTracks = [track]
                request.activeTrackIDs = [NSNumber(value: Self.subtitleTrackID)]
            }
        }
        request.mediaInformation = info.build()
        request.startTime = position
        request.autoplay = NSNumber(value: autoplay)

        loaded = Loaded(
            mediaKey: media.key,
            ticket: ticket,
            subtitleKey: subtitleURL == nil ? nil : media.subtitles?.key,
            subtitleEnd: media.subtitles?.cues.last?.endTime ?? 0
        )
        client.loadMedia(with: request.build())
        remotePosition = position
        isRemotePaused = !autoplay
        holdStatusUntil = Date().addingTimeInterval(4)
    }

    /// Stops the TV and ends the session (the player then takes over where the TV was).
    func stopCasting() {
        sessionManager.endSessionAndStopCasting(true)
    }

    /// The player closed: nothing more to send. The TV keeps playing until stopped from the cast button.
    func detachPlayer() {
        mediaProvider = nil
        onCastStarted = nil
        onCastEnded = nil
        subtitleTask?.cancel()
    }

    private func newTicket() async -> String? {
        guard let json = try? await Api.shared.invokeRaw(channel: "cast:ticket", args: []),
              let result = json["result"] as? [String: Any],
              let ticket = result["ticket"] as? String, !ticket.isEmpty else { return nil }
        return ticket
    }

    private func castURL(for media: Media, ticket: String) -> URL? {
        var items = [URLQueryItem(name: "src", value: media.sourceURL), URLQueryItem(name: "h", value: "1080")]
        if let a = media.audioIndex { items.append(URLQueryItem(name: "audio", value: String(a))) }
        return Api.shared.authenticatedURL(path: "/cast/\(ticket)/api/hls/index.m3u8", queryItems: items)
    }

    /// Gives the server the subtitles as WebVTT, delay applied; the address the TV reads them at.
    private func uploadSubtitles(_ subs: Subtitles, ticket: String) async -> URL? {
        guard let vtt = WebVTTParser.write(subs.cues, offset: subs.offset),
              let json = try? await Api.shared.invokeRaw(channel: "cast:subtitles", args: [["ticket": ticket, "vtt": vtt]]),
              let result = json["result"] as? [String: Any],
              let path = result["path"] as? String else { return nil }
        return Api.shared.authenticatedURL(path: path)
    }

    private func startPositionTimer() {
        positionTimer?.invalidate()
        positionTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
            Task { @MainActor in
                let manager = CastManager.shared
                guard let client = manager.sessionManager.currentCastSession?.remoteMediaClient,
                      let status = client.mediaStatus else { return }
                // the TV still reports the stream before this one: its position is not ours
                if let ticket = manager.loaded?.ticket, let url = status.mediaInformation?.contentURL?.absoluteString,
                   url.contains("/cast/"), !url.contains(ticket) { return }
                if let d = status.mediaInformation?.streamDuration, d.isFinite, d > 0, d != manager.remoteDuration {
                    manager.remoteDuration = d
                }
                guard Date() >= manager.holdStatusUntil else { return }
                let paused = status.playerState == .paused || status.playerState == .idle
                if paused != manager.isRemotePaused { manager.isRemotePaused = paused }
                let p = client.approximateStreamPosition()
                if p.isFinite && p > 0 { manager.remotePosition = p }
                manager.checkForMoreLines()
            }
        }
    }

    private func stopPositionTimer() {
        positionTimer?.invalidate()
        positionTimer = nil
    }
}

/// Google's cast button: it finds the Cast devices on the network and opens the device list. Hidden by the SDK when
/// no device is found.
struct CastButtonView: UIViewRepresentable {
    func makeUIView(context: Context) -> GCKUICastButton {
        let button = GCKUICastButton(frame: CGRect(x: 0, y: 0, width: 24, height: 24))
        button.tintColor = .white
        return button
    }

    func updateUIView(_ uiView: GCKUICastButton, context: Context) {}
}
