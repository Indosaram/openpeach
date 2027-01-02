// Clean-room MusicUnderstanding for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: media. Coverage rationale: music recognition/analysis
// Key surface: music analysis -> unavailable.

import Foundation

/// Availability is honest: "music analysis -> unavailable".
public enum MusicUnderstandingAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MusicUnderstandingService: @unchecked Sendable {
    public static let shared = MusicUnderstandingService()
    private init() {}
    public var availability: MusicUnderstandingAvailability { .unavailable(reason: "media backing service not present in the runtime") }
}
