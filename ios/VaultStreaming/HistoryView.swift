import SwiftUI

/// Resume (History until Thu 17 Dec 2026): the films and series started and not done with, from the last 9 months,
/// one card per series. A tap opens the title's details (cast, trailer…); the play button resumes it.
public struct HistoryView: View {
    public let onResumeProgress: (WatchProgressRecord) -> Void
    public let onSelectMedia: ((MediaItem) -> Void)?

    @ObservedObject private var lang = LanguageManager.shared

    @State private var groupedEntries: [GroupedHistoryEntry] = []
    @State private var isLoading: Bool = false
    @State private var errorMessage: String? = nil

    public init(
        onResumeProgress: @escaping (WatchProgressRecord) -> Void,
        onSelectMedia: ((MediaItem) -> Void)? = nil
    ) {
        self.onResumeProgress = onResumeProgress
        self.onSelectMedia = onSelectMedia
    }

    public var body: some View {
        NavigationStack {
            ZStack {
                Theme.background.ignoresSafeArea()

                if isLoading && groupedEntries.isEmpty {
                    ProgressView()
                        .tint(Theme.accent)
                        .scaleEffect(1.3)
                } else if let errorMessage, groupedEntries.isEmpty {
                    errorState(message: errorMessage)
                } else if groupedEntries.isEmpty {
                    emptyState
                } else {
                    ScrollView {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: AdaptiveGrid.isPad ? 360 : 300), spacing: 14)], spacing: 14) {
                            ForEach(groupedEntries) { entry in
                                historyRow(entry)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                    }
                    .refreshable {
                        await loadHistory()
                    }
                }
            }
            .navigationTitle(L10n.tabHistory)
            .navigationBarTitleDisplayMode(.inline)
            .environment(\.locale, lang.locale)
            .task {
                await loadHistory()
            }
            .onReceive(NotificationCenter.default.publisher(for: .vaultStreamingCredentialsChanged)) { _ in
                Task { await loadHistory() }
            }
            .onReceive(NotificationCenter.default.publisher(for: .vaultStreamingLanguageChanged)) { _ in
                Task { await loadHistory() }
            }
        }
    }

    private func historyRow(_ entry: GroupedHistoryEntry) -> some View {
        ResumeCard(
            entry: entry,
            onOpen: { handleTap(entry) },
            onResume: { onResumeProgress(entry.primary) },
            onRemove: { Task { await deleteEntry(entry) } },
            item: mediaItem(from: entry.primary)
        )
    }

    /// The usual details sheet (its Play button resumes); without one, resume.
    private func handleTap(_ entry: GroupedHistoryEntry) {
        if let onSelectMedia {
            onSelectMedia(mediaItem(from: entry.primary))
        } else {
            onResumeProgress(entry.primary)
        }
    }

    private func mediaItem(from record: WatchProgressRecord) -> MediaItem {
        MediaItem(
            id: record.tmdbId ?? abs(record.title.hashValue),
            rawId: record.rawTmdbId.isEmpty ? record.title : record.rawTmdbId,
            tmdbId: record.tmdbId,
            title: record.mediaType == "movie" ? record.title : nil,
            name: record.mediaType == "tv" ? record.title : nil,
            poster: record.posterUrl,
            year: record.year,
            media_type: record.mediaType
        )
    }

    /// Started and not done with (a series: any, its next episode is offered), watched in the last 9 months.
    static func isResumable(_ entry: GroupedHistoryEntry) -> Bool {
        let rec = entry.primary
        guard rec.mediaType == "tv" || !rec.completed else { return false }
        guard let at = ResumeCard.date(rec.lastWatched) else { return true }
        return at > Date().addingTimeInterval(-270 * 86400)
    }

    private var emptyState: some View {
        VStack(spacing: 14) {
            Image(systemName: "clock.arrow.circlepath")
                .font(.system(size: 52))
                .foregroundColor(Theme.textTertiary)
            Text(tr("Nothing to resume", "Rien à continuer"))
                .font(.headline)
                .foregroundColor(Theme.textPrimary)
            Text(tr("Films and series you start appear here for 9 months.", "Les films et séries commencés apparaissent ici pendant 9 mois."))
                .font(.subheadline)
                .foregroundColor(Theme.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 40)
        }
    }

    private func errorState(message: String) -> some View {
        VStack(spacing: 14) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 40))
                .foregroundColor(.orange)
            Text(message)
                .font(.caption)
                .foregroundColor(Theme.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            Button {
                Task { await loadHistory() }
            } label: {
                Text(L10n.retry)
                    .font(.subheadline.bold())
                    .foregroundColor(.white)
                    .padding(.horizontal, 24)
                    .padding(.vertical, 10)
                    .background(Theme.accentGradient)
                    .cornerRadius(Theme.radiusMedium)
            }
        }
    }

    private func loadHistory() async {
        isLoading = true
        errorMessage = nil
        do {
            let items = try await Api.shared.fetchWatchHistory(limit: 500)
            groupedEntries = SeriesResumeHelper.groupedHistory(items).filter { Self.isResumable($0) }
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    private func deleteEntry(_ entry: GroupedHistoryEntry) async {
        withAnimation(.easeInOut(duration: 0.2)) {
            groupedEntries.removeAll { $0.id == entry.id }
        }
        for ep in entry.episodes {
            await Api.shared.removeWatchHistory(
                mediaType: ep.mediaType,
                rawId: ep.rawTmdbId,
                title: ep.title,
                season: ep.season,
                episode: ep.episode
            )
        }
    }
}


/// A Resume card: poster, title, year, kind, episode, progress, time left, when it was last watched, and, read once
/// per title, its genres, rating and synopsis. My rating beside the catalog's.
struct ResumeCard: View {
    let entry: GroupedHistoryEntry
    let onOpen: () -> Void
    let onResume: () -> Void
    let onRemove: () -> Void
    let item: MediaItem

    @ObservedObject private var ratings = RatingsStore.shared
    @State private var details: MediaDetails? = nil

    private static var detailsCache: [String: MediaDetails] = [:]

    static func date(_ text: String?) -> Date? {
        guard let text, !text.isEmpty else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    private var record: WatchProgressRecord { entry.primary }

    private var lastWatchedText: String? {
        guard let d = Self.date(record.lastWatched) else { return nil }
        let f = RelativeDateTimeFormatter()
        f.locale = LanguageManager.shared.locale
        f.unitsStyle = .full
        return f.localizedString(for: d, relativeTo: Date())
    }

    var body: some View {
        let progressPercent = Int((record.progressFraction * 100).rounded())
        HStack(alignment: .top, spacing: 14) {
            Color.clear
                .frame(width: AdaptiveGrid.isPad ? 96 : 80, height: AdaptiveGrid.isPad ? 144 : 120)
                .overlay {
                    VaultImage(url: record.posterUrl.flatMap(URL.init(string:)) ?? details?.posterURL) { phase in
                        switch phase {
                        case .success(let img):
                            img.resizable().aspectRatio(contentMode: .fill)
                        default:
                            Theme.secondaryBackground
                                .overlay(Image(systemName: "film").foregroundColor(Theme.textTertiary))
                        }
                    }
                }
                .clipped()
                .cornerRadius(Theme.radiusSmall)

            VStack(alignment: .leading, spacing: 6) {
                Text(record.title)
                    .font(.subheadline.bold())
                    .foregroundColor(Theme.textPrimary)
                    .lineLimit(2)

                HStack(spacing: 6) {
                    if let y = record.year, !y.isEmpty {
                        Text(String(y.prefix(4)))
                            .font(.caption2.weight(.semibold))
                            .foregroundColor(Theme.textSecondary)
                    }
                    Text(record.mediaType == "tv" ? tr("SERIES", "SÉRIE") : tr("FILM", "FILM"))
                        .font(.system(size: 9, weight: .bold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 4)
                        .padding(.vertical, 1)
                        .background(Theme.accentSecondary.opacity(0.85))
                        .cornerRadius(3)
                    if let s = record.season, let e = record.episode {
                        Text(L10n.shortSeasonEpisode(s, e))
                            .font(.caption2.bold())
                            .foregroundColor(Theme.accentSecondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Theme.accent.opacity(0.18))
                            .cornerRadius(4)
                    }
                    if record.mediaType == "tv", entry.episodeCount > 1 {
                        Text(L10n.episodeCount(entry.episodeCount))
                            .font(.caption2)
                            .foregroundColor(Theme.textTertiary)
                    }
                }

                HStack(spacing: 6) {
                    if let avg = details?.vote_average ?? item.vote_average, avg > 0 {
                        HStack(spacing: 3) {
                            Image(systemName: "star.fill")
                                .font(.system(size: 9))
                                .foregroundColor(Theme.ratingGold)
                            Text(String(format: "%.1f", avg))
                                .font(.caption2.bold())
                                .foregroundColor(Theme.textPrimary)
                        }
                    }
                    MyRatingBadge(score: ratings.score(for: item))
                    if let genres = details?.genres, !genres.isEmpty {
                        Text(genres.prefix(2).map(\.name).joined(separator: " · "))
                            .font(.caption2)
                            .foregroundColor(Theme.textSecondary)
                            .lineLimit(1)
                    }
                }

                if let overview = details?.overview, !overview.isEmpty {
                    Text(overview)
                        .font(.caption2)
                        .foregroundColor(Theme.textSecondary)
                        .lineLimit(AdaptiveGrid.isPad ? 3 : 2)
                }

                Spacer(minLength: 0)

                ProgressView(value: record.completed ? 1.0 : record.progressFraction)
                    .tint(record.completed ? Theme.successGreen : Theme.accent)

                HStack {
                    if record.completed {
                        Text(tr("Next episode", "Épisode suivant"))
                            .font(.caption2.bold())
                            .foregroundColor(Theme.successGreen)
                    } else {
                        Text(L10n.percentCompleted(progressPercent))
                            .font(.caption2)
                            .foregroundColor(Theme.textTertiary)
                    }
                    if !record.completed, record.duration > 0, record.duration > record.position {
                        Text("· " + L10n.minutesLeft(max(1, Int((record.duration - record.position) / 60))))
                            .font(.caption2)
                            .foregroundColor(Theme.textTertiary)
                    }
                    Spacer()
                    if let when = lastWatchedText {
                        Text(when)
                            .font(.caption2)
                            .foregroundColor(Theme.textTertiary)
                            .lineLimit(1)
                    }
                }
            }

            Button(action: onResume) {
                Image(systemName: "play.circle.fill")
                    .font(.system(size: 34))
                    .foregroundColor(Theme.accent)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(record.completed ? tr("Play the next episode", "Lire l'épisode suivant") : tr("Resume", "Reprendre"))
        }
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: AdaptiveGrid.isPad ? 168 : 144, alignment: .topLeading)
        .background(Theme.cardBackground)
        .overlay(
            RoundedRectangle(cornerRadius: Theme.radiusMedium)
                .stroke(Theme.cardBorder, lineWidth: 1)
        )
        .cornerRadius(Theme.radiusMedium)
        .contentShape(RoundedRectangle(cornerRadius: Theme.radiusMedium))
        .onTapGesture(perform: onOpen)
        .contextMenu {
            Button(action: onResume) {
                Label(record.completed ? tr("Next episode", "Épisode suivant") : tr("Resume", "Reprendre"), systemImage: "play.fill")
            }
            Button(action: onOpen) {
                Label(L10n.details, systemImage: "info.circle")
            }
            Divider()
            Button(role: .destructive, action: onRemove) {
                Label(tr("Remove from Resume", "Retirer de Continuer"), systemImage: "trash")
            }
        }
        .task(id: record.rawTmdbId) { await loadDetails() }
    }

    private func loadDetails() async {
        let id = record.rawTmdbId
        guard !id.isEmpty else { return }
        let key = "\(record.mediaType):\(id):\(AppConfig.serverLanguage)"
        if let hit = Self.detailsCache[key] {
            details = hit
            return
        }
        if let d = try? await Api.shared.fetchDetails(mediaType: record.mediaType, id: id) {
            Self.detailsCache[key] = d
            details = d
        }
    }
}
