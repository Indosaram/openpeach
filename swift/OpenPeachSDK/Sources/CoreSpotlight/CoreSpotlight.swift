// Clean-room CoreSpotlight for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: spotlight. Coverage rationale: indexing app content for system search
// Key surface: CSSearchableIndex indexItems -> no-op (no index).

import Foundation

/// Availability is honest: "CSSearchableIndex indexItems -> no-op (no index)".
public enum CoreSpotlightAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CoreSpotlightService: @unchecked Sendable {
    public static let shared = CoreSpotlightService()
    private init() {}
    public var availability: CoreSpotlightAvailability { .unavailable(reason: "spotlight backing service not present in the runtime") }
}
