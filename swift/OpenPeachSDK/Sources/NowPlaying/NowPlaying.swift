// Clean-room NowPlaying for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: media. Coverage rationale: system Now Playing surface driven by media apps
// Key surface: MPNowPlayingInfoCenter-backed Now Playing surface.

import Foundation

/// Availability is honest: "MPNowPlayingInfoCenter-backed Now Playing surface".
public enum NowPlayingAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class NowPlayingService: @unchecked Sendable {
    public static let shared = NowPlayingService()
    private init() {}
    public var availability: NowPlayingAvailability { .unavailable(reason: "media backing service not present in the runtime") }
}
