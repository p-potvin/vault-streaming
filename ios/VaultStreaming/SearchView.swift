import SwiftUI
import PhotosUI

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
    // "Describe it": the sentence is searched by meaning (the desktop's Ask bar), on Return only (operator,
    // Wed 16 Dec 2026: "we need a separate box or toggle so the feature remains accessible")
    @AppStorage("vw_ios_search_describe") private var describeMode: Bool = false
    @State private var readAs: [String] = []
    @State private var hasAsked: Bool = false
    @State private var lastAsked: String = ""
    // Smart: the words searched by meaning and by keyword together (the catalog's hybrid search), kept apart from
    // the title search so a plain search stays as it was (operator, Thu 17 Dec 2026)
    @AppStorage("vw_ios_search_smart") private var smartMode: Bool = false
    @State private var showFaceSearch: Bool = false

    private var modeSelection: Binding<String> {
        Binding(
            get: { describeMode ? "describe" : (smartMode ? "smart" : "titles") },
            set: { v in
                smartMode = (v == "smart")
                describeMode = (v == "describe")
            }
        )
    }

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
                    modePicker

                    if describeMode && !readAs.isEmpty && !results.isEmpty {
                        readAsRow
                    }

                    if !results.isEmpty {
                        filterChipsRow
                    }

                    if isSearching && results.isEmpty {
                        searchingIndicator
                    } else if let errorMessage, results.isEmpty {
                        searchErrorView(message: errorMessage)
                    } else if describeMode && results.isEmpty && !isSearching && !hasAsked {
                        describeHintView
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
            .vaultSearchable(text: $query, prompt: Text(describeMode
                ? tr("Describe it: a 90s heist in Paris…", "Décrivez : un casse à Paris, années 90…")
                : smartMode
                    ? tr("Words or ideas: time loop, revenge…", "Mots ou idées : boucle temporelle, vengeance…")
                    : tr("Movies, series…", "Films, séries…")))
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button {
                        showFaceSearch = true
                    } label: {
                        Image(systemName: "camera.viewfinder")
                    }
                    .accessibilityLabel(tr("Search by face", "Rechercher par visage"))
                }
            }
            .sheet(isPresented: $showFaceSearch) {
                FaceSearchSheet(
                    onSelectMedia: { item in
                        showFaceSearch = false
                        onSelectMedia(item)
                    },
                    watchlistIds: watchlistIds,
                    onToggleWatchlist: onToggleWatchlist
                )
            }
            .autocorrectionDisabled(true)
            .textInputAutocapitalization(.never)
            .environment(\.locale, lang.locale)
            .onChange(of: query) { newValue in
                if describeMode {
                    // searched on Return only; a cleared field goes back to the hint
                    if newValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { resetResults() }
                    if newValue != lastAsked { hasAsked = false }
                } else {
                    scheduleSearch(for: newValue)
                }
            }
            .onChange(of: describeMode) { _ in
                resetResults()
                if !describeMode { scheduleSearch(for: query, immediate: true) }
            }
            .onChange(of: smartMode) { _ in
                resetResults()
                if !describeMode { scheduleSearch(for: query, immediate: true) }
            }
            .onSubmit(of: .search) {
                if describeMode { runAsk(query) } else { scheduleSearch(for: query, immediate: true) }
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

    /// Titles (the name, as typed), Smart (words and meaning together) or Describe it (a sentence, by meaning).
    private var modePicker: some View {
        Picker("", selection: modeSelection) {
            Text(tr("Titles", "Titres")).tag("titles")
            Text(tr("Smart", "Intelligente")).tag("smart")
            Text(tr("Describe it", "Décrire")).tag("describe")
        }
        .pickerStyle(.segmented)
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }

    /// How the sentence was read: kind, years, genres, then the words searched by meaning.
    private var readAsRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Text(tr("Read as", "Compris"))
                    .font(.caption2)
                    .foregroundColor(Theme.textTertiary)
                ForEach(readAs, id: \.self) { part in
                    Text(part)
                        .font(.caption2.weight(.semibold))
                        .foregroundColor(Theme.textPrimary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Theme.cardBackground)
                        .cornerRadius(Theme.radiusPill)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
        }
    }

    private var describeHintView: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(tr("Describe what you feel like watching, then press Search.",
                    "Décrivez ce que vous avez envie de regarder, puis appuyez sur Rechercher."))
                .font(.subheadline)
                .foregroundColor(Theme.textSecondary)
            ForEach([tr("a 90s heist in Paris", "un casse à Paris, années 90"),
                     tr("cozy family comedy series", "série comédie familiale réconfortante"),
                     tr("space survival after 2010", "survie dans l'espace depuis 2010")], id: \.self) { example in
                Button {
                    query = example
                    runAsk(example)
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "sparkle.magnifyingglass")
                            .foregroundColor(Theme.accent)
                        Text(example)
                            .foregroundColor(Theme.textPrimary)
                        Spacer()
                    }
                    .padding(.vertical, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            Spacer()
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
    }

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
        guard !describeMode, !smartMode, hasMore, !isLoadingMore, !isSearching, !trimmed.isEmpty else { return }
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

    private func resetResults() {
        searchTask?.cancel()
        results = []
        readAs = []
        hasMore = false
        isSearching = false
        errorMessage = nil
    }

    /// One search by meaning for the sentence (no paging: the catalog sends its best 60 per kind at once).
    private func runAsk(_ text: String) {
        searchTask?.cancel()
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { resetResults(); return }
        hideKeyboard()
        hasAsked = true
        lastAsked = text
        isSearching = true
        errorMessage = nil
        results = []
        readAs = []
        hasMore = false
        searchTask = Task {
            do {
                let answer = try await Api.shared.askCatalog(sentence: trimmed)
                if Task.isCancelled { return }
                await MainActor.run {
                    results = answer.items
                    readAs = answer.readAs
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

        let smart = smartMode
        searchTask = Task {
            if !immediate {
                // a search by meaning is heavier: it waits for a longer pause in the typing
                try? await Task.sleep(nanoseconds: smart ? 650_000_000 : 300_000_000)
            }
            if Task.isCancelled { return }

            await MainActor.run {
                isSearching = true
                errorMessage = nil
            }

            do {
                let fetched: [MediaItem]
                if smart {
                    fetched = try await Api.shared.searchSmart(query: trimmed)
                } else {
                    fetched = try await Api.shared.searchMedia(query: trimmed, page: 1)
                }
                if Task.isCancelled { return }
                await MainActor.run {
                    results = fetched
                    page = 1
                    hasMore = !smart && !fetched.isEmpty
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


// MARK: - Search by face

/// A photo (taken, or picked from the library) sent to the catalog's face search, as the desktop app's "Who is
/// this": the people found, then the titles of the one tapped.
struct FaceSearchSheet: View {
    let onSelectMedia: (MediaItem) -> Void
    let watchlistIds: Set<Int>
    let onToggleWatchlist: (MediaItem) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var pickerItem: PhotosPickerItem? = nil
    @State private var showCamera: Bool = false
    @State private var photo: UIImage? = nil
    @State private var faces: [FaceMatch] = []
    @State private var isLooking: Bool = false
    @State private var lookedUp: Bool = false
    @State private var errorMessage: String? = nil
    @State private var chosen: FaceMatch? = nil
    @State private var titles: [MediaItem] = []
    @State private var isLoadingTitles: Bool = false

    private var cameraAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }

    var body: some View {
        NavigationStack {
            GeometryReader { geo in
                let columns = AdaptiveGrid.posterColumns(for: max(geo.size.width - 32, 300), spacing: 14)
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        sourceButtons

                        if let photo {
                            Image(uiImage: photo)
                                .resizable()
                                .scaledToFit()
                                .frame(maxHeight: AdaptiveGrid.isPad ? 360 : 240)
                                .cornerRadius(Theme.radiusMedium)
                                .frame(maxWidth: .infinity)
                        }

                        if isLooking {
                            HStack(spacing: 10) {
                                ProgressView().tint(Theme.accent)
                                Text(tr("Looking for faces…", "Recherche des visages…"))
                                    .foregroundColor(Theme.textSecondary)
                            }
                        } else if let errorMessage {
                            Text(errorMessage)
                                .font(.subheadline)
                                .foregroundColor(.orange)
                        } else if lookedUp && faces.isEmpty {
                            Text(tr("No one known was found in this photo.", "Personne de connu dans cette photo."))
                                .font(.subheadline)
                                .foregroundColor(Theme.textSecondary)
                        }

                        if !faces.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                ForEach(faces) { face in
                                    faceRow(face)
                                }
                            }
                        }

                        if let chosen {
                            Text(tr("With \(chosen.name)", "Avec \(chosen.name)"))
                                .font(.headline)
                                .foregroundColor(Theme.textPrimary)
                            if isLoadingTitles {
                                ProgressView().tint(Theme.accent)
                            } else if titles.isEmpty {
                                Text(tr("No titles found for this person.", "Aucun titre trouvé pour cette personne."))
                                    .font(.subheadline)
                                    .foregroundColor(Theme.textSecondary)
                            } else {
                                LazyVGrid(columns: columns, spacing: 18) {
                                    ForEach(titles) { item in
                                        MediaCardView(
                                            item: item,
                                            isWatchlisted: watchlistIds.contains(item.id),
                                            onTap: { onSelectMedia(item) },
                                            onPlay: { onSelectMedia(item) },
                                            onToggleWatchlist: { onToggleWatchlist(item) }
                                        )
                                    }
                                }
                            }
                        }
                    }
                    .padding(16)
                }
            }
            .background(Theme.background.ignoresSafeArea())
            .navigationTitle(tr("Search by face", "Recherche par visage"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.close) { dismiss() }
                }
            }
            .onChange(of: pickerItem) { newItem in
                guard let newItem else { return }
                Task {
                    if let data = try? await newItem.loadTransferable(type: Data.self), let img = UIImage(data: data) {
                        await lookUp(img)
                    }
                }
            }
            .fullScreenCover(isPresented: $showCamera) {
                CameraPicker { img in
                    showCamera = false
                    if let img { Task { await lookUp(img) } }
                }
                .ignoresSafeArea()
            }
        }
        .preferredColorScheme(.dark)
    }

    private var sourceButtons: some View {
        HStack(spacing: 12) {
            if cameraAvailable {
                Button {
                    showCamera = true
                } label: {
                    Label(tr("Take a photo", "Prendre une photo"), systemImage: "camera.fill")
                        .font(.subheadline.bold())
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .foregroundColor(.white)
                        .background(Theme.accentGradient)
                        .cornerRadius(Theme.radiusMedium)
                }
            }
            PhotosPicker(selection: $pickerItem, matching: .images) {
                Label(tr("Choose a photo", "Choisir une photo"), systemImage: "photo.on.rectangle")
                    .font(.subheadline.bold())
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .foregroundColor(Theme.textPrimary)
                    .background(Theme.cardBackground)
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusMedium).stroke(Theme.cardBorder, lineWidth: 1))
                    .cornerRadius(Theme.radiusMedium)
            }
        }
    }

    private func faceRow(_ face: FaceMatch) -> some View {
        Button {
            Task { await loadTitles(for: face) }
        } label: {
            HStack(spacing: 12) {
                VaultImage(url: face.pictureURL) { phase in
                    switch phase {
                    case .success(let img):
                        img.resizable().aspectRatio(contentMode: .fill)
                    default:
                        Theme.secondaryBackground
                            .overlay(Image(systemName: "person.fill").foregroundColor(Theme.textTertiary))
                    }
                }
                .frame(width: 48, height: 48)
                .clipShape(Circle())

                VStack(alignment: .leading, spacing: 2) {
                    Text(face.name)
                        .font(.subheadline.bold())
                        .foregroundColor(Theme.textPrimary)
                    if !face.likely {
                        Text(tr("Maybe", "Peut-être"))
                            .font(.caption)
                            .foregroundColor(Theme.textTertiary)
                    }
                }
                Spacer()
                Image(systemName: chosen?.id == face.id ? "checkmark.circle.fill" : "chevron.right")
                    .foregroundColor(Theme.accent)
            }
            .padding(10)
            .background(Theme.cardBackground)
            .cornerRadius(Theme.radiusMedium)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// The photo at most 1280 px on its long side, as JPEG: enough to find a face, light to send.
    private static func jpeg(_ image: UIImage) -> Data? {
        let maxSide: CGFloat = 1280
        let size = image.size
        let scale = min(1, maxSide / max(size.width, size.height, 1))
        let target = CGSize(width: max(1, size.width * scale), height: max(1, size.height * scale))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let resized = UIGraphicsImageRenderer(size: target, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
        return resized.jpegData(compressionQuality: 0.85)
    }

    @MainActor
    private func lookUp(_ image: UIImage) async {
        photo = image
        faces = []
        chosen = nil
        titles = []
        errorMessage = nil
        lookedUp = false
        guard let data = Self.jpeg(image) else {
            errorMessage = tr("The photo couldn't be read.", "La photo n'a pas pu être lue.")
            return
        }
        isLooking = true
        do {
            faces = try await Api.shared.whoIsThis(jpeg: data)
            if faces.count == 1, let only = faces.first {
                await loadTitles(for: only)
            }
        } catch {
            errorMessage = error.localizedDescription
        }
        isLooking = false
        lookedUp = true
    }

    @MainActor
    private func loadTitles(for face: FaceMatch) async {
        chosen = face
        isLoadingTitles = true
        titles = (try? await Api.shared.personTitles(name: face.name)) ?? []
        isLoadingTitles = false
    }
}

/// The camera (UIImagePickerController): the photo taken, or nil when cancelled.
struct CameraPicker: UIViewControllerRepresentable {
    let onDone: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraDevice = .rear
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onDone: (UIImage?) -> Void
        init(onDone: @escaping (UIImage?) -> Void) { self.onDone = onDone }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            onDone(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onDone(nil)
        }
    }
}
