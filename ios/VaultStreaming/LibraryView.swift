import SwiftUI

/// My Feed (the Library until Thu 17 Dec 2026): two sections, the watchlist and the titles watched and/or rated
/// (films finished, series followed, anything given a rating), in responsive iPhone / iPad grids.
public struct LibraryView: View {
    public let watchlistedItems: [MediaItem]
    public let onSelectMedia: (MediaItem) -> Void
    public let onPlayMedia: (MediaItem) -> Void
    public let onToggleWatchlist: (MediaItem) -> Void

    @ObservedObject private var lang = LanguageManager.shared
    @ObservedObject private var ratings = RatingsStore.shared
    @State private var history: [WatchProgressRecord] = []

    public init(
        watchlistedItems: [MediaItem],
        onSelectMedia: @escaping (MediaItem) -> Void,
        onPlayMedia: @escaping (MediaItem) -> Void,
        onToggleWatchlist: @escaping (MediaItem) -> Void
    ) {
        self.watchlistedItems = watchlistedItems
        self.onSelectMedia = onSelectMedia
        self.onPlayMedia = onPlayMedia
        self.onToggleWatchlist = onToggleWatchlist
    }

    /// Watched (a finished film, a series with an episode seen) and rated titles, the most recent first.
    private var watchedOrRated: [MediaItem] {
        var out: [(item: MediaItem, at: Date)] = []
        var seen = Set<String>()
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let isoPlain = ISO8601DateFormatter()
        for rec in SeriesResumeHelper.latestPerTitle(history) where rec.mediaType == "tv" || rec.completed {
            let item = MediaItem(
                id: rec.tmdbId ?? abs(rec.title.hashValue),
                rawId: rec.rawTmdbId.isEmpty ? rec.title : rec.rawTmdbId,
                tmdbId: rec.tmdbId,
                title: rec.mediaType == "movie" ? rec.title : nil,
                name: rec.mediaType == "tv" ? rec.title : nil,
                poster: rec.posterUrl,
                year: rec.year,
                media_type: rec.mediaType
            )
            let key = RatingsStore.key(for: item)
            guard !seen.contains(key) else { continue }
            seen.insert(key)
            let at = rec.lastWatched.flatMap { iso.date(from: $0) ?? isoPlain.date(from: $0) } ?? .distantPast
            out.append((item, at))
        }
        for entry in ratings.ratedItems {
            let key = RatingsStore.key(for: entry.item)
            if seen.contains(key) {
                // rated after it was watched: it moves up to its rating's date
                if let i = out.firstIndex(where: { RatingsStore.key(for: $0.item) == key }), out[i].at < entry.ratedAt {
                    out[i].at = entry.ratedAt
                }
                continue
            }
            seen.insert(key)
            out.append((entry.item, entry.ratedAt))
        }
        return out.sorted { $0.at > $1.at }.map(\.item)
    }

    public var body: some View {
        NavigationStack {
            ZStack {
                Theme.background.ignoresSafeArea()

                GeometryReader { geo in
                    let columns = AdaptiveGrid.posterColumns(for: max(geo.size.width - 32, 300), spacing: 14)
                    let watched = watchedOrRated
                    ScrollView {
                        VStack(alignment: .leading, spacing: 28) {
                            section(title: L10n.watchlist, icon: "plus.circle", count: watchlistedItems.count) {
                                if watchlistedItems.isEmpty {
                                    emptyNote(tr("Tap + Watchlist on a title, or long-press a poster, to add it here.",
                                                 "Touchez + Ma liste sur un titre, ou maintenez une affiche, pour l'ajouter ici."))
                                } else {
                                    grid(watchlistedItems, columns: columns)
                                }
                            }

                            section(title: tr("Watched & rated", "Vus et notés"), icon: "checkmark.circle", count: watched.count) {
                                if watched.isEmpty {
                                    emptyNote(tr("Titles you finish or rate appear here.",
                                                 "Les titres que vous terminez ou notez apparaissent ici."))
                                } else {
                                    grid(watched, columns: columns)
                                }
                            }
                        }
                        .padding(.top, 12)
                        .padding(.bottom, 32)
                    }
                    .refreshable { await loadHistory() }
                }
            }
            .navigationTitle(L10n.tabLibrary)
            .navigationBarTitleDisplayMode(.inline)
            .environment(\.locale, lang.locale)
            .task { await loadHistory() }
            .onReceive(NotificationCenter.default.publisher(for: .vaultStreamingCredentialsChanged)) { _ in
                Task { await loadHistory() }
            }
        }
    }

    private func section<Content: View>(title: String, icon: String, count: Int, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .foregroundColor(Theme.accent)
                Text(title)
                    .font(AdaptiveGrid.isPad ? .title2.bold() : .title3.bold())
                    .foregroundColor(Theme.textPrimary)
                if count > 0 {
                    Text("\(count)")
                        .font(.caption.bold())
                        .foregroundColor(Theme.textSecondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Theme.cardBackground)
                        .cornerRadius(Theme.radiusPill)
                }
                Spacer()
            }
            .padding(.horizontal, 16)
            content()
        }
    }

    private func grid(_ items: [MediaItem], columns: [GridItem]) -> some View {
        let ids = Set(watchlistedItems.map(\.id))
        return LazyVGrid(columns: columns, spacing: 18) {
            ForEach(items) { item in
                MediaCardView(
                    item: item,
                    isWatchlisted: ids.contains(item.id),
                    onTap: { onSelectMedia(item) },
                    onPlay: { onPlayMedia(item) },
                    onToggleWatchlist: { onToggleWatchlist(item) }
                )
            }
        }
        .padding(.horizontal, 16)
    }

    private func emptyNote(_ text: String) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundColor(Theme.textSecondary)
            .padding(.horizontal, 16)
    }

    private func loadHistory() async {
        if let items = try? await Api.shared.fetchWatchHistory(limit: 500) {
            history = items
        }
    }
}
