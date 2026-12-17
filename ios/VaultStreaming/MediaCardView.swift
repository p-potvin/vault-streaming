import SwiftUI

/// Native SwiftUI poster card for movies and TV series.
/// Features high-performance async loading, floating metadata badges,
/// single-tap sheet invocation (no overlapping hover popups), and a native
/// iOS Context Menu (touch-and-hold long-press) with haptic feedback.
public struct MediaCardView: View {
    let item: MediaItem
    var isWatchlisted: Bool = false
    let onTap: () -> Void
    let onPlay: () -> Void
    let onWatchlistToggle: () -> Void

    @ObservedObject private var lang = LanguageManager.shared
    @ObservedObject private var ratings = RatingsStore.shared

    public init(
        item: MediaItem,
        isWatchlisted: Bool = false,
        onTap: @escaping () -> Void,
        onPlay: @escaping () -> Void,
        onWatchlistToggle: @escaping () -> Void
    ) {
        self.item = item
        self.isWatchlisted = isWatchlisted
        self.onTap = onTap
        self.onPlay = onPlay
        self.onWatchlistToggle = onWatchlistToggle
    }

    public init(
        item: MediaItem,
        isWatchlisted: Bool = false,
        onTap: @escaping () -> Void,
        onPlay: @escaping () -> Void,
        onToggleWatchlist: @escaping () -> Void
    ) {
        self.init(
            item: item,
            isWatchlisted: isWatchlisted,
            onTap: onTap,
            onPlay: onPlay,
            onWatchlistToggle: onToggleWatchlist
        )
    }
    
    public var body: some View {
        Button(action: {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            onTap()
        }) {
            // the poster with its details laid over it, as the desktop app's cards: the poster sets the card's size
            Color.clear
                .aspectRatio(2.0 / 3.0, contentMode: .fit)
                .overlay(posterImage)
                .clipped()
                // a filled poster overflows its frame: without this its hidden part took the taps around the card
                .contentShape(Rectangle())
                .overlay(
                    LinearGradient(
                        colors: [.clear, Color.black.opacity(0.55), Color.black.opacity(0.92)],
                        startPoint: .center,
                        endPoint: .bottom
                    )
                    .allowsHitTesting(false)
                )
                .overlay(alignment: .bottomLeading) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.displayTitle)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.white)
                        .lineLimit(2)
                        .shadow(color: .black.opacity(0.6), radius: 2)

                    HStack(spacing: 6) {
                        if !item.releaseYear.isEmpty {
                            Text(item.releaseYear)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundColor(Color.white.opacity(0.8))
                        }
                        Text(item.effectiveMediaType == "tv" ? tr("SERIES", "SÉRIE") : tr("FILM", "FILM"))
                            .font(.system(size: 9, weight: .bold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .background(Theme.accentSecondary.opacity(0.85))
                            .cornerRadius(3)
                        Spacer(minLength: 0)
                        if isWatchlisted {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.system(size: 11))
                                .foregroundColor(Theme.accent)
                        }
                    }
                }
                .padding(8)
                }
            .overlay(alignment: .topTrailing) {
                HStack(spacing: 4) {
                MyRatingBadge(score: ratings.score(for: item))
                if let rating = item.vote_average, rating > 0 {
                    HStack(spacing: 3) {
                        Image(systemName: "star.fill")
                            .font(.system(size: 9))
                            .foregroundColor(Theme.ratingGold)
                        Text(String(format: "%.1f", rating))
                            .font(.system(size: 11, weight: .bold))
                            .foregroundColor(.white)
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background(Color.black.opacity(0.75))
                    .cornerRadius(Theme.radiusSmall)
                }
                }
                .padding(6)
            }
            .cornerRadius(Theme.radiusMedium)
            .overlay(
                RoundedRectangle(cornerRadius: Theme.radiusMedium)
                    .stroke(Theme.cardBorder, lineWidth: 0.8)
            )
        }
        .buttonStyle(PlainButtonStyle())
        // MARK: - Native iOS Long-Press Context Menu
        .contextMenu {
            Button(action: {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                onPlay()
            }) {
                Label(L10n.playNow, systemImage: "play.fill")
            }
            
            Button(action: {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                onWatchlistToggle()
            }) {
                Label(
                    isWatchlisted
                        ? tr("Remove from Watchlist", "Retirer de ma liste")
                        : tr("Add to Watchlist", "Ajouter à ma liste"),
                    systemImage: isWatchlisted ? "minus.circle" : "plus.circle"
                )
            }
            
            Button(action: {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                onTap()
            }) {
                Label(tr("View Details", "Voir les détails"), systemImage: "info.circle")
            }
        }
    }
    
    @ViewBuilder
    private var posterImage: some View {
        if let url = item.posterURL {
            VaultImage(url: url) { phase in
                switch phase {
                case .empty:
                    ZStack {
                        Theme.cardBackground
                        ProgressView()
                            .progressViewStyle(CircularProgressViewStyle(tint: Theme.accent))
                            .scaleEffect(0.8)
                    }
                case .success(let image):
                    image
                        .resizable()
                        .scaledToFill()
                case .failure:
                    posterFallback
                @unknown default:
                    posterFallback
                }
            }
        } else {
            posterFallback
        }
    }
    
    private var posterFallback: some View {
        ZStack {
            Theme.cardBackground
            VStack(spacing: 6) {
                Image(systemName: "film")
                    .font(.system(size: 28))
                    .foregroundColor(Theme.textTertiary)
                Text(item.displayTitle)
                    .font(.caption2)
                    .foregroundColor(Theme.textSecondary)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .padding(.horizontal, 4)
            }
        }
    }
}

// MARK: - My rating

/// The user's own score beside the catalog's (as the desktop app's cards): a star and the number, nothing when the
/// title is not rated.
public struct MyRatingBadge: View {
    let score: Int?
    var compact: Bool = true

    public var body: some View {
        if let score {
            HStack(spacing: 3) {
                Image(systemName: "person.crop.circle.badge.checkmark")
                    .font(.system(size: compact ? 9 : 11))
                    .foregroundColor(Theme.accent)
                Text("\(score)")
                    .font(.system(size: compact ? 11 : 13, weight: .bold))
                    .foregroundColor(.white)
            }
            .padding(.horizontal, compact ? 6 : 8)
            .padding(.vertical, compact ? 3 : 4)
            .background(Color.black.opacity(0.75))
            .cornerRadius(Theme.radiusSmall)
        }
    }
}

/// 0 to 10, and Remove when the title is rated. Closes on a choice.
public struct RatingPickerSheet: View {
    let item: MediaItem
    @ObservedObject private var ratings = RatingsStore.shared
    @Environment(\.dismiss) private var dismiss

    public init(item: MediaItem) { self.item = item }

    public var body: some View {
        let current = ratings.score(for: item)
        VStack(spacing: 16) {
            Text(tr("Your rating", "Votre note"))
                .font(.headline)
                .foregroundColor(Theme.textPrimary)
            Text(item.displayTitle)
                .font(.subheadline)
                .foregroundColor(Theme.textSecondary)
                .lineLimit(1)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 6), spacing: 8) {
                ForEach(0...10, id: \.self) { n in
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        ratings.set(n, for: item)
                        dismiss()
                    } label: {
                        Text("\(n)")
                            .font(.headline)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundColor(current == n ? .white : Theme.textPrimary)
                            .background(current == n ? Theme.accent : Theme.cardBackground)
                            .overlay(RoundedRectangle(cornerRadius: Theme.radiusSmall).stroke(Theme.cardBorder, lineWidth: 1))
                            .cornerRadius(Theme.radiusSmall)
                    }
                    .buttonStyle(.plain)
                }
            }
            if current != nil {
                Button(role: .destructive) {
                    ratings.set(nil, for: item)
                    dismiss()
                } label: {
                    Text(tr("Remove my rating", "Retirer ma note"))
                        .font(.subheadline.weight(.semibold))
                }
            }
        }
        .padding(20)
        .frame(maxWidth: 520)
        .presentationDetents([.height(current != nil ? 300 : 260)])
        .preferredColorScheme(.dark)
    }
}

// MARK: - Rows

/// A horizontally scrolled row of posters that settles on a poster's edge (iOS 17+): a slow scroll stops on the
/// next poster, a fling still runs freely.
public struct SnapRow<Content: View>: View {
    let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        if #available(iOS 17.0, *) {
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 12) { content }
                    .scrollTargetLayout()
            }
            .contentMargins(.horizontal, 16, for: .scrollContent)
            .scrollTargetBehavior(.viewAligned)
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 12) { content }
                    .padding(.horizontal, 16)
            }
        }
    }
}

/// A row's poster card: wider on iPad.
public enum RowMetrics {
    public static var posterWidth: CGFloat { AdaptiveGrid.isPad ? 168 : 122 }
}
