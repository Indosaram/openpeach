// Clean-room NearbyInteraction for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: uwb. Coverage rationale: UWB ranging for accessory apps
// Key surface: NISession.isSupported -> false.

import Foundation

/// Availability is honest: "NISession.isSupported -> false".
public enum NearbyInteractionAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class NearbyInteractionService: @unchecked Sendable {
    public static let shared = NearbyInteractionService()
    private init() {}
    public var availability: NearbyInteractionAvailability { .unavailable(reason: "uwb backing service not present in the runtime") }
}
