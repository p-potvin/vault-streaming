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
                            Image(systemName: "bookmark.fill")
                                .font(.system(size: 11))
                                .foregroundColor(Theme.accent)
                        }
                    }
                }
                .padding(8)
                }
            .overlay(alignment: .topTrailing) {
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
                    .padding(6)
                }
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
                        ? tr("Remove from Library", "Retirer de la bibliothèque")
                        : tr("Add to Library", "Ajouter à la bibliothèque"),
                    systemImage: isWatchlisted ? "bookmark.slash.fill" : "bookmark.fill"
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
