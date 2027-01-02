// Clean-room MusicKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: media. Coverage rationale: Apple Music catalog/playback for music apps
// Key surface: MusicCatalogRequest -> unavailable.

import Foundation

/// Availability is honest: "MusicCatalogRequest -> unavailable".
public enum MusicKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MusicKitService: @unchecked Sendable {
    public static let shared = MusicKitService()
    private init() {}
    public var availability: MusicKitAvailability { .unavailable(reason: "media backing service not present in the runtime") }
}
