import SwiftUI
import AVKit

/// Native full-screen AVPlayer experience with HLS streaming, audio track picker,
/// side-loaded WebVTT subtitles & AI transcript, stream switcher / dead-link reload,
/// Up Next card, and Episodes drawer.
public struct NativePlayerView: View {
    @StateObject private var vm: PlayerViewModel
    @ObservedObject private var lang = LanguageManager.shared
    @ObservedObject private var cast = CastManager.shared
    @State private var showControlsBar: Bool = true
    // the top bar fades out a few seconds after the last touch, as the player's own controls do; a tap brings it back
    // (operator, Wed 16 Dec 2026: "they should just fade out after a moment")
    @State private var barVisible: Bool = true
    @State private var hideBarTask: Task<Void, Never>? = nil
    @State private var showSubtitlePicker: Bool = false
    @State private var showSourcePicker: Bool = false
    /// Where the finger is on the TV's seek bar, nil when it is not being dragged
    @State private var castScrub: Double? = nil
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    public init(
        item: StreamPlaybackItem,
        serverURL: URL,
        onDismiss: @escaping (_ position: Double, _ duration: Double, _ completed: Bool) -> Void
    ) {
        _vm = StateObject(wrappedValue: PlayerViewModel(item: item, onFinish: onDismiss))
    }

    public var body: some View {
        GeometryReader { geo in
        ZStack {
            Color.black
                .ignoresSafeArea()

            PlayerControllerRepresentable(player: vm.player, showsControls: !cast.isCasting)
                .ignoresSafeArea()
                .simultaneousGesture(TapGesture().onEnded { showBarForAWhile() })

            // Subtitles Overlay (on the TV while casting)
            if !cast.isCasting, let subText = vm.activeSubtitleText, !subText.isEmpty {
                VStack {
                    Spacer()
                    Text(subText)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 7)
                        .background(Color.black.opacity(0.76))
                        .cornerRadius(8)
                        .padding(.horizontal, 24)
                        .padding(.bottom, 86)
                }
                .allowsHitTesting(false)
            }

            // The TV's controls, in place of the player's own
            if cast.isCasting {
                castControls(upright: geo.size.height > geo.size.width)
            }

            // Top Toolbar & Status Banners. Upright, the bar sits below the player's own top controls, not on them.
            VStack(spacing: 10) {
                topControlsRow
                    .opacity(barVisible || cast.isCasting ? 1 : 0)
                    .allowsHitTesting(barVisible || cast.isCasting)
                    .simultaneousGesture(TapGesture().onEnded { showBarForAWhile() })
                if let banner = vm.statusBanner {
                    statusPill(banner)
                }
                // Playing on a Cast device: this player waits paused
                if cast.isCasting {
                    castingCard
                }
                Spacer()
            }
            .padding(.top, geo.size.height > geo.size.width ? 104 : 52)
            .padding(.horizontal, 16)

            // Loading / Error States
            if cast.isCasting {
                EmptyView()
            } else if vm.isLoadingStream && vm.errorMessage == nil {
                VStack(spacing: 10) {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: Theme.accent))
                        .scaleEffect(1.3)
                    Text(vm.statusBanner ?? tr("Preparing stream…", "Préparation du flux…"))
                        .font(.caption.weight(.medium))
                        .foregroundColor(.white)
                }
                .padding(18)
                .background(Color.black.opacity(0.75))
                .cornerRadius(Theme.radiusMedium)
                .allowsHitTesting(false)
            } else if let error = vm.errorMessage {
                errorCard(error)
            }

            // Up Next Card (Bottom Leading)
            if vm.showUpNextCard, let next = vm.nextEpisode {
                VStack {
                    Spacer()
                    HStack {
                        upNextCard(next: next)
                        Spacer()
                    }
                }
                .padding(.leading, 18)
                .padding(.bottom, 92)
            }

            // Episodes Drawer (Trailing Slide-Over)
            if vm.showEpisodesDrawer && vm.isSeriesEpisode {
                HStack(spacing: 0) {
                    Color.black.opacity(0.45)
                        .ignoresSafeArea()
                        .onTapGesture {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                vm.showEpisodesDrawer = false
                            }
                        }

                    episodesDrawer
                }
                .transition(.move(edge: .trailing))
            }
        }
        }
        .onAppear {
            vm.start()
            showBarForAWhile()
        }
        .onDisappear {
            hideBarTask?.cancel()
            vm.cleanup()
        }
        .sheet(isPresented: $showSubtitlePicker) {
            SubtitlePickerSheet(
                vm: vm,
                tracks: vm.subtitleTracks,
                selectedId: vm.selectedSubtitleId,
                transcript: vm.transcriptStatus,
                aiStatus: vm.aiSubtitleStatus,
                syncOffset: vm.subtitleSyncOffset
            )
            .modifier(SubtitlePickerDetents())
        }
        .sheet(isPresented: $showSourcePicker) {
            SourcePickerSheet(vm: vm, candidates: vm.currentItem.candidates, currentId: vm.currentItem.sourceStream?.id)
                .modifier(SubtitlePickerDetents())
        }
    }

    /// Shows the top bar, then fades it out after 4 s without a touch (not while the episodes drawer is open).
    private func showBarForAWhile() {
        withAnimation(.easeInOut(duration: 0.2)) { barVisible = true }
        hideBarTask?.cancel()
        hideBarTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            guard !Task.isCancelled, !vm.showEpisodesDrawer else { return }
            withAnimation(.easeInOut(duration: 0.4)) { barVisible = false }
        }
    }

    // MARK: - Top Controls Strip

    private var topControlsRow: some View {
        // no close button of its own (operator, Sun 20 Dec 2026): the video controls' X closes the player, and leaving
        // the screen saves the position (onDisappear -> vm.cleanup)
        HStack(spacing: 8) {
            if showControlsBar {
                Text(vm.headerTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.black.opacity(0.6))
                    .cornerRadius(Theme.radiusPill)

                Spacer(minLength: 4)

                HStack(spacing: 6) {
                    if vm.isSeriesEpisode {
                        if let prev = vm.prevEpisode {
                            Button(action: {
                                Task { await vm.playEpisode(season: prev.season, episode: prev.episode) }
                            }) {
                                Image(systemName: "backward.end.fill")
                                    .font(.system(size: 14))
                                    .foregroundColor(.white)
                                    .padding(10)
                                    .background(Color.black.opacity(0.65))
                                    .clipShape(Circle())
                            }
                        }

                        if let next = vm.nextEpisode {
                            Button(action: {
                                Task { await vm.playEpisode(season: next.season, episode: next.episode) }
                            }) {
                                Image(systemName: "forward.end.fill")
                                    .font(.system(size: 14))
                                    .foregroundColor(.white)
                                    .padding(10)
                                    .background(Color.black.opacity(0.65))
                                    .clipShape(Circle())
                            }
                        }

                        Button(action: {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                vm.showEpisodesDrawer.toggle()
                            }
                        }) {
                            Image(systemName: "list.bullet.rectangle")
                                .font(.system(size: 15))
                                .foregroundColor(vm.showEpisodesDrawer ? Theme.accent : .white)
                                .padding(10)
                                .background(Color.black.opacity(0.65))
                                .clipShape(Circle())
                        }
                    }

                    if !vm.audioTracks.isEmpty {
                        audioMenu
                    }

                    subtitlesMenu

                    if vm.currentItem.candidates.count > 1 {
                        streamsMenu
                    }

                    // Google Cast (Chromecast, Google TV); the AirPlay button stays in the player's own controls. Always
                    // shown: hiding it until a device was found kept the SDK from ever searching.
                    CastButtonView()
                        .frame(width: 24, height: 24)
                        .padding(8)
                        .background(Color.black.opacity(0.65))
                        .clipShape(Circle())

                    Button(action: {
                        Task { await vm.reloadActiveStream(auto: false) }
                    }) {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 15))
                            .foregroundColor(.white)
                            .padding(10)
                            .background(Color.black.opacity(0.65))
                            .clipShape(Circle())
                    }
                }
            } else {
                Spacer()
            }

            Button(action: {
                withAnimation(.easeInOut(duration: 0.15)) {
                    showControlsBar.toggle()
                }
            }) {
                // in landscape the bar runs to its left: the arrow points at the buttons it folds away
                Image(systemName: showControlsBar ? (verticalSizeClass == .compact ? "chevron.left" : "chevron.up") : "ellipsis")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundColor(.white)
                    .padding(10)
                    .background(Color.black.opacity(0.65))
                    .clipShape(Circle())
            }
        }
    }

    private var audioMenu: some View {
        Menu {
            ForEach(vm.audioTracks) { track in
                Button(action: { vm.selectAudioTrack(track) }) {
                    let langPart = track.lang.uppercased()
                    let titlePart = track.title ?? track.codec?.uppercased() ?? ""
                    let label = titlePart.isEmpty ? langPart : "\(langPart) · \(titlePart)"
                    if vm.selectedAudioIndex == track.audioIndex {
                        Label(label, systemImage: "checkmark")
                    } else {
                        Text(label)
                    }
                }
            }
        } label: {
            Image(systemName: "waveform")
                .font(.system(size: 15))
                .foregroundColor(.white)
                .padding(10)
                .background(Color.black.opacity(0.65))
                .clipShape(Circle())
        }
    }

    // A sheet, not a Menu: the player republishes its position several times a second, which rebuilt the Menu and
    // threw its list back to the top (operator, Wed 16 Dec 2026: "the subtitles dropdown cant be scrolled").
    private var subtitlesMenu: some View {
        Button(action: { showSubtitlePicker = true }) {
            Image(systemName: vm.selectedSubtitleId == nil ? "captions.bubble" : "captions.bubble.fill")
                .font(.system(size: 15))
                .foregroundColor(vm.selectedSubtitleId == nil ? .white : Theme.accent)
                .padding(10)
                .background(Color.black.opacity(0.65))
                .clipShape(Circle())
        }
    }

    // A sheet, not a Menu, for the same reason as the subtitles: the player's position updates rebuilt the Menu, which
    // closed at once and could not be scrolled (operator, Sun 20 Dec 2026)
    private var streamsMenu: some View {
        Button(action: { showSourcePicker = true }) {
            Image(systemName: "slider.horizontal.3")
                .font(.system(size: 15))
                .foregroundColor(.white)
                .padding(10)
                .background(Color.black.opacity(0.65))
                .clipShape(Circle())
        }
    }

    // MARK: - Casting

    /// The player's own controls, driving the TV: the phone is the remote while casting (operator, Tue 22 Dec 2026).
    /// Laid out like them: close at the top left, play / pause and 10 s skips in the middle, the seek bar at the bottom.
    private func castControls(upright: Bool) -> some View {
        let length = max(vm.currentDuration, cast.remoteDuration)
        let position = castScrub ?? cast.remotePosition
        return ZStack {
            Color.black.opacity(0.55)
                .ignoresSafeArea()
                .allowsHitTesting(false)

            HStack(spacing: 44) {
                castButton("gobackward.10", size: 28, label: tr("Back 10 seconds", "Reculer de 10 secondes")) {
                    cast.seek(to: cast.remotePosition - 10)
                }
                castButton(cast.isRemotePaused ? "play.fill" : "pause.fill", size: 44,
                           label: cast.isRemotePaused ? tr("Play", "Lecture") : tr("Pause", "Pause")) {
                    cast.setPaused(!cast.isRemotePaused)
                }
                castButton("goforward.10", size: 28, label: tr("Forward 10 seconds", "Avancer de 10 secondes")) {
                    cast.seek(to: cast.remotePosition + 10)
                }
            }

            VStack {
                HStack {
                    // the TV keeps playing, as when any player is closed while casting
                    castButton("xmark", size: 17, label: L10n.close) { vm.cleanup() }
                    Spacer()
                }
                Spacer()
                HStack(spacing: 10) {
                    Text(clock(position))
                    Slider(
                        value: Binding(get: { min(position, max(length, 1)) }, set: { castScrub = $0 }),
                        in: 0...max(length, 1),
                        onEditingChanged: { editing in
                            guard !editing, let target = castScrub else { return }
                            cast.seek(to: target)
                            castScrub = nil
                        }
                    )
                    .tint(Theme.accent)
                    .disabled(length <= 0)
                    Text(length > 0 ? clock(length) : "--:--")
                }
                .font(.caption.monospacedDigit())
                .foregroundColor(.white)
            }
            .padding(.top, upright ? 56 : 8)
            .padding(.bottom, upright ? 44 : 24)
            .padding(.horizontal, 16)
        }
    }

    private func castButton(_ icon: String, size: CGFloat, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: size, weight: .semibold))
                .foregroundColor(.white)
                .frame(width: max(44, size + 20), height: max(44, size + 20))
                .contentShape(Rectangle())
        }
        .accessibilityLabel(label)
    }

    private func clock(_ seconds: Double) -> String {
        let s = Int(max(0, seconds))
        return s >= 3600
            ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
            : String(format: "%d:%02d", s / 60, s % 60)
    }

    /// One line under the top bar: in the middle it covered the player's own play button (operator, Tue 22 Dec 2026).
    private var castingCard: some View {
        HStack(spacing: 10) {
            Image(systemName: "tv")
                .font(.system(size: 15))
                .foregroundColor(Theme.accent)
            VStack(alignment: .leading, spacing: 1) {
                Text(cast.deviceName.map { tr("Playing on \($0)", "Lecture sur \($0)") } ?? tr("Playing on the TV", "Lecture sur la télé"))
                    .font(.caption.weight(.semibold))
                    .foregroundColor(.white)
                if let err = cast.lastError {
                    Text(err)
                        .font(.caption2)
                        .foregroundColor(Theme.textSecondary)
                }
            }
            .lineLimit(1)
            Button(tr("Play here instead", "Lire ici plutôt")) {
                cast.stopCasting()
            }
            .font(.caption.weight(.semibold))
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .tint(Theme.accent)
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
        .background(Color.black.opacity(0.82))
        .cornerRadius(Theme.radiusMedium)
    }

    private func statusPill(_ text: String) -> some View {
        Text(text)
            .font(.caption.weight(.medium))
            .foregroundColor(.white)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(Color.black.opacity(0.75))
            .cornerRadius(Theme.radiusPill)
    }

    private func errorCard(_ error: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 28))
                .foregroundColor(.orange)
            Text(tr("Stream Error", "Erreur de flux"))
                .font(.headline)
                .foregroundColor(.white)
            Text(error)
                .font(.caption)
                .foregroundColor(Theme.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)

            HStack(spacing: 12) {
                Button(tr("Reload Stream", "Recharger le flux")) {
                    Task { await vm.reloadActiveStream(auto: false) }
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
                .foregroundColor(.black)

                Button(L10n.close) {
                    vm.cleanup()
                }
                .buttonStyle(.bordered)
                .foregroundColor(.white)
            }
        }
        .padding(20)
        .background(Theme.cardBackground.opacity(0.95))
        .cornerRadius(Theme.radiusMedium)
        .overlay(
            RoundedRectangle(cornerRadius: Theme.radiusMedium)
                .stroke(Theme.cardBorder, lineWidth: 1)
        )
        .padding(.horizontal, 24)
    }

    // MARK: - Up Next Card

    private func upNextCard(next: (season: Int, episode: Int, info: EpisodeItem?)) -> some View {
        HStack(spacing: 12) {
            if let stillURL = next.info?.stillURL {
                VaultImage(url: stillURL) { phase in
                    if let img = phase.image {
                        img.resizable().scaledToFill()
                    } else {
                        Theme.secondaryBackground
                    }
                }
                .frame(width: 96, height: 58)
                .cornerRadius(6)
                .clipped()
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("\(tr("Up next", "À suivre")) · \(L10n.shortSeasonEpisode(next.season, next.episode))")
                    .font(.caption2.weight(.bold))
                    .foregroundColor(Theme.accent)

                Text(next.info?.name ?? L10n.seasonEpisode(next.season, next.episode))
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)

                HStack(spacing: 8) {
                    Button(action: {
                        Task { await vm.playEpisode(season: next.season, episode: next.episode) }
                    }) {
                        HStack(spacing: 4) {
                            Image(systemName: "play.fill")
                                .font(.caption2)
                            Text(vm.upNextCountdown.map { L10n.playingIn($0) } ?? L10n.playNow)
                                .font(.caption.weight(.bold))
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Theme.accentGradient)
                        .foregroundColor(.black)
                        .cornerRadius(6)
                    }

                    Button(action: { vm.dismissUpNextCard() }) {
                        Text(tr("Hide", "Masquer"))
                            .font(.caption)
                            .foregroundColor(Theme.textSecondary)
                    }
                }
            }
        }
        .padding(12)
        .background(Theme.cardBackground.opacity(0.95))
        .cornerRadius(Theme.radiusMedium)
        .overlay(
            RoundedRectangle(cornerRadius: Theme.radiusMedium)
                .stroke(Theme.accent.opacity(0.5), lineWidth: 1)
        )
        .frame(maxWidth: 340)
    }

    // MARK: - Episodes Panel Drawer

    private var episodesDrawer: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Menu {
                    ForEach(vm.seasons) { s in
                        Button(s.name ?? L10n.seasonTitle(s.season_number)) {
                            Task { await vm.loadDrawerSeason(s.season_number) }
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Text(vm.seasons.first(where: { $0.season_number == vm.selectedEpisodeSeason })?.name
                             ?? L10n.seasonTitle(vm.selectedEpisodeSeason))
                            .font(.headline)
                            .foregroundColor(.white)
                        Image(systemName: "chevron.down")
                            .font(.caption)
                            .foregroundColor(Theme.accent)
                    }
                }

                Spacer()

                Button(action: {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        vm.showEpisodesDrawer = false
                    }
                }) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.title3)
                        .foregroundColor(Theme.textSecondary)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 18)

            Divider()
                .background(Theme.cardBorder)

            ScrollView(.vertical, showsIndicators: true) {
                LazyVStack(spacing: 10) {
                    ForEach(vm.seasonEpisodes) { ep in
                        episodeDrawerRow(ep)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 24)
            }
        }
        .frame(width: min(340, UIScreen.main.bounds.width * 0.82))
        .background(Theme.background.opacity(0.97))
        .overlay(
            Rectangle()
                .fill(Theme.cardBorder)
                .frame(width: 1),
            alignment: .leading
        )
    }

    private func episodeDrawerRow(_ ep: EpisodeItem) -> some View {
        let isCurrent = vm.currentItem.season == vm.selectedEpisodeSeason && vm.currentItem.episode == ep.episode_number
        let prog = vm.showProgressMap["\(vm.selectedEpisodeSeason):\(ep.episode_number)"]

        return Button(action: {
            if !isCurrent {
                Task { await vm.playEpisode(season: vm.selectedEpisodeSeason, episode: ep.episode_number) }
            }
        }) {
            HStack(spacing: 10) {
                ZStack(alignment: .bottom) {
                    if let stillURL = ep.stillURL {
                        VaultImage(url: stillURL) { phase in
                            if let img = phase.image {
                                img.resizable().scaledToFill()
                            } else {
                                Theme.cardBackground
                            }
                        }
                    } else {
                        Theme.cardBackground
                    }

                    if let prog, prog.completed || prog.progressFraction > 0 {
                        GeometryReader { geo in
                            VStack {
                                Spacer()
                                ZStack(alignment: .leading) {
                                    Rectangle().fill(Color.black.opacity(0.6)).frame(height: 3)
                                    Rectangle()
                                        .fill(Theme.accent)
                                        .frame(width: geo.size.width * CGFloat(prog.completed ? 1.0 : prog.progressFraction), height: 3)
                                }
                            }
                        }
                    }
                }
                .frame(width: 90, height: 52)
                .cornerRadius(6)
                .clipped()

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(L10n.episodeShort(ep.episode_number))
                            .font(.caption.weight(.bold))
                            .foregroundColor(Theme.accent)

                        if prog?.completed == true {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.caption2)
                                .foregroundColor(Theme.successGreen)
                        }

                        if isCurrent {
                            Text(tr("Playing", "En cours"))
                                .font(.system(size: 10, weight: .bold))
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(Theme.accent.opacity(0.2))
                                .foregroundColor(Theme.accent)
                                .cornerRadius(4)
                        }
                    }

                    Text(ep.name ?? "\(tr("Episode", "Épisode")) \(ep.episode_number)")
                        .font(.caption.weight(.semibold))
                        .foregroundColor(.white)
                        .lineLimit(2)

                    if let runtime = ep.runtime, runtime > 0 {
                        Text("\(runtime) min")
                            .font(.caption2)
                            .foregroundColor(Theme.textTertiary)
                    }
                }

                Spacer(minLength: 0)
            }
            .padding(8)
            .background(isCurrent ? Theme.accent.opacity(0.12) : Theme.cardBackground)
            .cornerRadius(Theme.radiusSmall)
            .overlay(
                RoundedRectangle(cornerRadius: Theme.radiusSmall)
                    .stroke(isCurrent ? Theme.accent : Theme.cardBorder, lineWidth: 0.8)
            )
        }
        .buttonStyle(.plain)
    }
}

private struct PlayerControllerRepresentable: UIViewControllerRepresentable {
    let player: AVPlayer?
    /// Off while casting: these controls only drive this device's player (castControls stands in for them)
    let showsControls: Bool

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.showsPlaybackControls = showsControls
        controller.allowsPictureInPicturePlayback = true
        controller.canStartPictureInPictureAutomaticallyFromInline = true
        controller.player = player
        return controller
    }

    func updateUIViewController(_ uiViewController: AVPlayerViewController, context: Context) {
        if uiViewController.player !== player {
            uiViewController.player = player
        }
        if uiViewController.showsPlaybackControls != showsControls {
            uiViewController.showsPlaybackControls = showsControls
        }
    }
}

// MARK: - Subtitle Picker

/// Every subtitle track, grouped by language (the one set in Settings first), in a list that keeps its scroll position.
/// The sources found for this title, best first; the one playing is checked. Picking one closes the sheet and opens it.
private struct SourcePickerSheet: View {
    let vm: PlayerViewModel
    let candidates: [TorrentStream]
    let currentId: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(candidates.prefix(40)) { cand in
                    Button(action: {
                        dismiss()
                        Task { await vm.switchStreamCandidate(cand) }
                    }) {
                        HStack(alignment: .top, spacing: 10) {
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    if cand.isCached { Image(systemName: "bolt.fill").foregroundColor(.yellow) }
                                    Text(cand.displayQuality).font(.subheadline.weight(.semibold))
                                    if cand.isFrench {
                                        Text("FR").font(.caption2.weight(.bold))
                                            .padding(.horizontal, 5).padding(.vertical, 1)
                                            .background(Theme.accent.opacity(0.25)).clipShape(Capsule())
                                    }
                                    if let size = cand.size, !size.isEmpty {
                                        Text(size).font(.caption).foregroundColor(.secondary)
                                    }
                                }
                                Text(cand.cleanReleaseTitle)
                                    .font(.caption)
                                    .foregroundColor(.secondary)
                                    .lineLimit(2)
                            }
                            Spacer()
                            if cand.id == currentId {
                                Image(systemName: "checkmark").foregroundColor(Theme.accent)
                            }
                        }
                    }
                    .foregroundColor(.primary)
                }
            }
            .navigationTitle(tr("Sources", "Sources"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Done", "OK")) { dismiss() }
                }
            }
        }
    }
}

private struct SubtitlePickerSheet: View {
    let vm: PlayerViewModel
    let tracks: [SubtitleTrack]
    let selectedId: String?
    let transcript: TranscriptStatus?
    let aiStatus: AiSubtitleStatus?
    let syncOffset: Double
    @Environment(\.dismiss) private var dismiss

    private var languages: [String] {
        var seen: [String] = []
        for t in tracks {
            let l = t.language.lowercased().split(separator: "-").first.map(String.init) ?? t.language.lowercased()
            if !seen.contains(l) { seen.append(l) }
        }
        return seen
    }

    private func languageName(_ code: String) -> String {
        Locale.current.localizedString(forLanguageCode: code)?.capitalized ?? code.uppercased()
    }

    var body: some View {
        NavigationStack {
            List {
                // the delay first: at the bottom of a long list it was out of sight (operator, Sat 19 Dec 2026)
                if selectedId != nil {
                    Section(tr("Delay", "Décalage")) {
                        HStack {
                            Button(tr("-0.25 s", "-0,25 s")) { vm.shiftSubtitleSync(-0.25) }
                                .buttonStyle(.bordered)
                            Spacer()
                            Text(String(format: "%+.2f s", syncOffset))
                                .monospacedDigit()
                                .foregroundColor(.secondary)
                            Spacer()
                            Button(tr("+0.25 s", "+0,25 s")) { vm.shiftSubtitleSync(0.25) }
                                .buttonStyle(.bordered)
                        }
                        if syncOffset != 0 {
                            Button(tr("Reset delay", "Réinitialiser le décalage")) { vm.shiftSubtitleSync(-syncOffset) }
                        }
                    }
                }

                Section {
                    row(tr("Off", "Désactivés"), detail: nil, selected: selectedId == nil) {
                        vm.disableSubtitles()
                        dismiss()
                    }
                    if let transcript {
                        let ready = transcript.state == "ready"
                        row(tr("AI Transcript", "Transcription IA"),
                            detail: ready ? (transcript.lang?.uppercased()) : transcript.state,
                            selected: selectedId == "ai_transcript") {
                            Task { await vm.selectAiTranscript() }
                            dismiss()
                        }
                        .disabled(!ready)
                    }
                    // always offered: a catalog subtitle file translated on the server (no transcript needed)
                    row(tr("AI subtitles (\(languageName(vm.aiSubtitleLanguage)))",
                           "Sous-titres IA (\(languageName(vm.aiSubtitleLanguage)))"),
                        detail: aiDetail,
                        selected: selectedId == "ai_catalog") {
                        vm.requestAiSubtitles()
                        if aiStatus?.state == "ready" { dismiss() }
                    }
                }

                ForEach(languages, id: \.self) { code in
                    Section(languageName(code)) {
                        ForEach(tracks.filter { $0.language.lowercased().hasPrefix(code) }) { track in
                            row(track.release?.isEmpty == false ? track.release! : track.label,
                                detail: detail(for: track),
                                selected: selectedId == track.id) {
                                Task { await vm.selectSubtitleTrack(track) }
                                dismiss()
                            }
                        }
                    }
                }

                if tracks.isEmpty {
                    Text(tr("No subtitles found for this title.", "Aucun sous-titre trouvé pour ce titre."))
                        .foregroundColor(.secondary)
                }

            }
            .navigationTitle(tr("Subtitles", "Sous-titres"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Done", "OK")) { dismiss() }
                }
            }
        }
        .preferredColorScheme(.dark)
    }

    private var aiDetail: String? {
        guard let st = aiStatus else {
            return tr("Translated by AI from another language", "Traduits par IA depuis une autre langue")
        }
        switch st.state {
        case "ready":
            if st.translated == true, let from = st.from {
                return tr("Ready · from \(languageName(from))", "Prêts · depuis \(languageName(from))")
            }
            return tr("Ready", "Prêts")
        case "failed":
            return (st.error ?? tr("Failed", "Échec")) + " · " + tr("tap to try again", "touchez pour réessayer")
        default:
            if st.step == "translating", let total = st.total, total > 0 {
                let pct = Int((Double(st.done ?? 0) / Double(total) * 100).rounded())
                return tr("Translating… \(pct)%", "Traduction… \(pct) %")
            }
            return st.step == "downloading" ? tr("Downloading…", "Téléchargement…") : tr("Searching…", "Recherche…")
        }
    }

    private func detail(for track: SubtitleTrack) -> String? {
        var parts: [String] = []
        if track.remoteId != nil { parts.append(tr("Backup source", "Source de secours")) }
        if track.machineTranslated { parts.append(tr("Machine-translated", "Traduction automatique")) }
        if track.hearingImpaired { parts.append(tr("Hearing impaired", "Malentendants")) }
        if let dl = track.downloads, dl > 0 { parts.append("↓ \(dl)") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func row(_ title: String, detail: String?, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .foregroundColor(.primary)
                        .lineLimit(2)
                    if let detail {
                        Text(detail)
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                }
                Spacer()
                if selected {
                    Image(systemName: "checkmark")
                        .foregroundColor(Theme.accent)
                }
            }
        }
    }
}

/// Full height, and never closed by a drag: at half height a swipe down to scroll the list pulled the sheet down and
/// closed it (operator, Thu 17 Dec 2026: "it just closes as soon as we start sliding down"). Done closes it.
private struct SubtitlePickerDetents: ViewModifier {
    @ViewBuilder
    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .presentationDetents([.large])
                .presentationContentInteraction(.scrolls)
                .interactiveDismissDisabled()
        } else {
            content
                .presentationDetents([.large])
                .interactiveDismissDisabled()
        }
    }
}
