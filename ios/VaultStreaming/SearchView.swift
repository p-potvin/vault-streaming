import SwiftUI

/// Native Search view supporting debounced live catalog queries across TMDB and RAGGAE,
/// media type filters (`all` / `movie` / `tv`), live localization, and responsive iPad/iPhone grids.
public struct SearchView: View {
    public let onSelectMedia: (MediaItem) -> Void
    public let onPlayMedia: (MediaItem) -> Void
    public let watchlistIds: Set<Int>
    public let onToggleWatchlist: (MediaItem) -> Void

    @ObservedObject private var lang = LanguageManager.shared

    @State private var query: String = ""
    @State private var selectedFilter: String = "all"
    @State private var results: [MediaItem] = []
    @State private var isSearching: Bool = false
    @State private var errorMessage: String? = nil
    @State private var searchTask: Task<Void, Never>? = nil
    @State private var page: Int = 1
    @State private var hasMore: Bool = false
    @State private var isLoadingMore: Bool = false
    // shown before anything is typed: the last searches and what is popular in the catalog
    @State private var recentQueries: [String] = UserDefaults.standard.stringArray(forKey: SearchView.recentKey) ?? []
    @State private var trending: [MediaItem] = []

    private static let recentKey = "vw_ios_recent_searches"

    private var filteredResults: [MediaItem] {
        switch selectedFilter {
        case "movie":
            return results.filter { $0.effectiveMediaType == "movie" }
        case "tv":
            return results.filter { $0.effectiveMediaType == "tv" }
        default:
            return results
        }
    }

    public init(
        onSelectMedia: @escaping (MediaItem) -> Void,
        onPlayMedia: @escaping (MediaItem) -> Void,
        watchlistIds: Set<Int>,
        onToggleWatchlist: @escaping (MediaItem) -> Void
    ) {
        self.onSelectMedia = onSelectMedia
        self.onPlayMedia = onPlayMedia
        self.watchlistIds = watchlistIds
        self.onToggleWatchlist = onToggleWatchlist
    }

    public var body: some View {
        NavigationStack {
            ZStack {
                Theme.background.ignoresSafeArea()

                VStack(spacing: 0) {
                    if !results.isEmpty {
                        filterChipsRow
                    }

                    if isSearching && results.isEmpty {
                        searchingIndicator
                    } else if let errorMessage, results.isEmpty {
                        searchErrorView(message: errorMessage)
                    } else if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && results.isEmpty {
                        initialPromptView
                    } else if filteredResults.isEmpty && !isSearching {
                        emptyResultsView
                    } else {
                        resultsGrid
                    }
                }
                // a tap outside the search field closes the keyboard (the results grid closes it as it scrolls)
                .contentShape(Rectangle())
                .simultaneousGesture(TapGesture().onEnded { hideKeyboard() })
            }
            .navigationTitle(L10n.tabSearch)
            .navigationBarTitleDisplayMode(.inline)
            .vaultSearchable(text: $query, prompt: Text(tr("Movies, series…", "Films, séries…")))
            .autocorrectionDisabled(true)
            .textInputAutocapitalization(.never)
            .environment(\.locale, lang.locale)
            .onChange(of: query) { newValue in
                scheduleSearch(for: newValue)
            }
            .onSubmit(of: .search) {
                scheduleSearch(for: query, immediate: true)
                rememberQuery(query)
            }
            .task {
                if trending.isEmpty { await loadTrending() }
            }
            .onReceive(NotificationCenter.default.publisher(for: .vaultStreamingLanguageChanged)) { _ in
                if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    scheduleSearch(for: query, immediate: true)
                }
            }
        }
    }

    // MARK: - Subviews

    private var filterChipsRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                filterChip(id: "all", label: L10n.all)
                filterChip(id: "movie", label: L10n.movies)
                filterChip(id: "tv", label: L10n.series)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
        }
    }

    private func filterChip(id: String, label: String) -> some View {
        let isSelected = selectedFilter == id
        return Button {
            withAnimation(.easeInOut(duration: 0.2)) {
                selectedFilter = id
            }
        } label: {
            Text(label)
                .font(.caption.bold())
                .foregroundColor(isSelected ? .white : Theme.textSecondary)
                .padding(.horizontal, 16)
                .padding(.vertical, 7)
                .background(isSelected ? Theme.accent : Theme.cardBackground)
                .overlay(
                    RoundedRectangle(cornerRadius: Theme.radiusPill)
                        .stroke(isSelected ? Theme.accent : Theme.cardBorder, lineWidth: 1)
                )
                .cornerRadius(Theme.radiusPill)
        }
    }

    private var resultsGrid: some View {
        GeometryReader { geo in
            let columns = AdaptiveGrid.posterColumns(for: max(geo.size.width - 32, 300), spacing: 14)
            ScrollView {
                VStack(spacing: 0) {
                LazyVGrid(columns: columns, spacing: 18) {
                    ForEach(filteredResults) { item in
                        MediaCardView(
                            item: item,
                            isWatchlisted: watchlistIds.contains(item.id),
                            onTap: { rememberQuery(query); onSelectMedia(item) },
                            onPlay: { rememberQuery(query); onPlayMedia(item) },
                            onToggleWatchlist: { onToggleWatchlist(item) }
                        )
                        .onAppear {
                            // the next page loads as the last rows come into view
                            if filteredResults.suffix(6).contains(where: { $0.id == item.id }) { loadNextPage() }
                        }
                    }
                }
                if isLoadingMore {
                    ProgressView().tint(Theme.accent).padding(.top, 16)
                }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 32)
            }
            .scrollDismissesKeyboard(.immediately)
        }
    }

    private var searchingIndicator: some View {
        VStack(spacing: 16) {
            Spacer()
            ProgressView()
                .tint(Theme.accent)
                .scaleEffect(1.3)
            Text(tr("Searching catalog...", "Recherche dans le catalogue…"))
                .font(.subheadline)
                .foregroundColor(Theme.textSecondary)
            Spacer()
        }
    }

    /// Before anything is typed: the last searches, then what is popular in the catalog (movies and series together).
    private var initialPromptView: some View {
        GeometryReader { geo in
            let columns = AdaptiveGrid.posterColumns(for: max(geo.size.width - 32, 300), spacing: 14)
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if !recentQueries.isEmpty {
                        HStack {
                            Text(tr("Recent Searches", "Recherches récentes"))
                                .font(.headline)
                                .foregroundColor(Theme.textPrimary)
                            Spacer()
                            Button(tr("Clear", "Effacer")) {
                                recentQueries = []
                                UserDefaults.standard.removeObject(forKey: Self.recentKey)
                            }
                            .font(.subheadline)
                            .foregroundColor(Theme.accent)
                        }
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(recentQueries, id: \.self) { q in
                                Button {
                                    query = q
                                    scheduleSearch(for: q, immediate: true)
                                } label: {
                                    HStack(spacing: 10) {
                                        Image(systemName: "clock.arrow.circlepath")
                                            .foregroundColor(Theme.textTertiary)
                                        Text(q)
                                            .foregroundColor(Theme.textPrimary)
                                        Spacer()
                                    }
                                    .padding(.vertical, 10)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                Divider().overlay(Theme.cardBorder)
                            }
                        }
                    }

                    if !trending.isEmpty {
                        Text(tr("Popular in the Catalog", "Populaire dans le catalogue"))
                            .font(.headline)
                            .foregroundColor(Theme.textPrimary)
                        LazyVGrid(columns: columns, spacing: 18) {
                            ForEach(trending) { item in
                                MediaCardView(
                                    item: item,
                                    isWatchlisted: watchlistIds.contains(item.id),
                                    onTap: { onSelectMedia(item) },
                                    onPlay: { onPlayMedia(item) },
                                    onToggleWatchlist: { onToggleWatchlist(item) }
                                )
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 32)
            }
            .scrollDismissesKeyboard(.immediately)
        }
    }

    private func loadTrending() async {
        // no `async let` (see MovieDetailsSheet.loadData)
        let movies = Task { (try? await Api.shared.fetchDiscover(mediaType: "movie", page: 1)) ?? [] }
        let series = Task { (try? await Api.shared.fetchDiscover(mediaType: "tv", page: 1)) ?? [] }
        let m = await movies.value
        let t = await series.value
        // the best known first (a new title with a handful of votes is not "popular" yet), one of each in turn
        let byVotes: ([MediaItem]) -> [MediaItem] = { $0.sorted { ($0.votes ?? 0) > ($1.votes ?? 0) } }
        let a = byVotes(m), b = byVotes(t)
        var mixed: [MediaItem] = []
        for i in 0..<max(a.count, b.count) {
            if i < a.count { mixed.append(a[i]) }
            if i < b.count { mixed.append(b[i]) }
        }
        trending = Array(mixed.prefix(24))
    }

    private func rememberQuery(_ text: String) {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        recentQueries = Array(([q] + recentQueries.filter { $0.caseInsensitiveCompare(q) != .orderedSame }).prefix(8))
        UserDefaults.standard.set(recentQueries, forKey: Self.recentKey)
    }

    private var emptyResultsView: some View {
        VStack(spacing: 12) {
            Spacer()
            Image(systemName: "film.stack")
                .font(.system(size: 44))
                .foregroundColor(Theme.textTertiary)
            Text(tr("No Results Found", "Aucun résultat trouvé"))
                .font(.headline)
                .foregroundColor(Theme.textPrimary)
            Text(tr("Try another keyword or adjust the category filter.", "Essayez un autre mot-clé ou changez le filtre."))
                .font(.caption)
                .foregroundColor(Theme.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 40)
            Spacer()
        }
    }

    private func searchErrorView(message: String) -> some View {
        VStack(spacing: 12) {
            Spacer()
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 40))
                .foregroundColor(.orange)
            Text(message)
                .font(.caption)
                .foregroundColor(Theme.textSecondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            Spacer()
        }
    }

    private func loadNextPage() {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard hasMore, !isLoadingMore, !isSearching, !trimmed.isEmpty else { return }
        isLoadingMore = true
        let next = page + 1
        Task {
            let fetched = (try? await Api.shared.searchMedia(query: trimmed, page: next)) ?? []
            await MainActor.run {
                isLoadingMore = false
                // the query changed meanwhile: this page belongs to the old one
                guard trimmed == query.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
                let known = Set(results.map(\.id))
                let fresh = fetched.filter { !known.contains($0.id) }
                results.append(contentsOf: fresh)
                page = next
                hasMore = !fresh.isEmpty
            }
        }
    }

    private func hideKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    // MARK: - Search Debounce

    private func scheduleSearch(for text: String, immediate: Bool = false) {
        searchTask?.cancel()
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)

        guard !trimmed.isEmpty else {
            results = []
            isSearching = false
            errorMessage = nil
            return
        }

        searchTask = Task {
            if !immediate {
                try? await Task.sleep(nanoseconds: 300_000_000)
            }
            if Task.isCancelled { return }

            await MainActor.run {
                isSearching = true
                errorMessage = nil
            }

            do {
                let fetched = try await Api.shared.searchMedia(query: trimmed, page: 1)
                if Task.isCancelled { return }
                await MainActor.run {
                    results = fetched
                    page = 1
                    hasMore = !fetched.isEmpty
                    isSearching = false
                }
            } catch {
                if Task.isCancelled { return }
                await MainActor.run {
                    errorMessage = error.localizedDescription
                    isSearching = false
                }
            }
        }
    }
}

extension View {
    /// The search field: on iOS 26, where the Search tab carries it, at the bottom of the screen as in Apple Music;
    /// before, under the title.
    @ViewBuilder
    func vaultSearchable(text: Binding<String>, prompt: Text) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            self.searchable(text: text, prompt: prompt)
        } else {
            self.searchable(text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt)
        }
        #else
        self.searchable(text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt)
        #endif
    }
}
