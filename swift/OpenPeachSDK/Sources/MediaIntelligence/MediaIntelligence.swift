// Clean-room MediaIntelligence for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: media analysis for photo apps
// Key surface: media analysis -> unavailable.

import Foundation

/// Availability is honest: "media analysis -> unavailable".
public enum MediaIntelligenceAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MediaIntelligenceService: @unchecked Sendable {
    public static let shared = MediaIntelligenceService()
    private init() {}
    public var availability: MediaIntelligenceAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
