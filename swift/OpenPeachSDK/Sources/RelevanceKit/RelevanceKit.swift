// Clean-room RelevanceKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: ml. Coverage rationale: on-device content relevance
// Key surface: relevance ranking -> unavailable.

import Foundation

/// Availability is honest: "relevance ranking -> unavailable".
public enum RelevanceKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class RelevanceKitService: @unchecked Sendable {
    public static let shared = RelevanceKitService()
    private init() {}
    public var availability: RelevanceKitAvailability { .unavailable(reason: "ml backing service not present in the runtime") }
}
