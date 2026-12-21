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
    }

    @Published private(set) var castState: GCKCastState = .noDevicesAvailable
    @Published private(set) var deviceName: String? = nil
    /// Where the TV is in the title (seconds), read every second while casting.
    @Published private(set) var remotePosition: Double = 0
    @Published var lastError: String? = nil

    var isCasting: Bool { castState == .connected }

    /// Set by the player while it is open: the title to send when a session starts, and what to do around it.
    var mediaProvider: (@MainActor () -> Media?)? = nil
    var onCastStarted: (@MainActor () -> Void)? = nil
    var onCastEnded: (@MainActor (Double) -> Void)? = nil

    private var positionTimer: Timer? = nil
    private var loadedSource: String? = nil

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
            loadedSource = nil
            onCastEnded?(pos)
        }
    }

    /// Sends what the player has to the TV (a session that starts, or a new title / audio track while casting).
    func sendCurrent() async {
        guard isCasting, let media = mediaProvider?(),
              let client = sessionManager.currentCastSession?.remoteMediaClient else { return }
        let key = "\(media.sourceURL)|\(media.audioIndex.map(String.init) ?? "-")"
        if key == loadedSource { return }
        guard let url = await castURL(for: media) else {
            lastError = tr("The server did not give a cast ticket.", "Le serveur n'a pas donné de jeton de diffusion.")
            return
        }
        loadedSource = key

        let meta = GCKMediaMetadata(metadataType: .movie)
        meta.setString(media.title, forKey: kGCKMetadataKeyTitle)
        if let sub = media.subtitle { meta.setString(sub, forKey: kGCKMetadataKeySubtitle) }
        if let poster = media.posterURL { meta.addImage(GCKImage(url: poster, width: 500, height: 750)) }

        let info = GCKMediaInformationBuilder(contentURL: url)
        info.streamType = .buffered
        info.contentType = "application/x-mpegurl"
        info.metadata = meta

        let request = GCKMediaLoadRequestDataBuilder()
        request.mediaInformation = info.build()
        request.startTime = media.position > 5 ? media.position : 0
        client.loadMedia(with: request.build())
        remotePosition = media.position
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
    }

    private func castURL(for media: Media) async -> URL? {
        guard let json = try? await Api.shared.invokeRaw(channel: "cast:ticket", args: []),
              let result = json["result"] as? [String: Any],
              let ticket = result["ticket"] as? String, !ticket.isEmpty else { return nil }
        var items = [URLQueryItem(name: "src", value: media.sourceURL), URLQueryItem(name: "h", value: "1080")]
        if let a = media.audioIndex { items.append(URLQueryItem(name: "audio", value: String(a))) }
        return Api.shared.authenticatedURL(path: "/cast/\(ticket)/api/hls/index.m3u8", queryItems: items)
    }

    private func startPositionTimer() {
        positionTimer?.invalidate()
        positionTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
            Task { @MainActor in
                let manager = CastManager.shared
                guard let client = manager.sessionManager.currentCastSession?.remoteMediaClient,
                      client.mediaStatus != nil else { return }
                let p = client.approximateStreamPosition()
                if p.isFinite && p > 0 { manager.remotePosition = p }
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
