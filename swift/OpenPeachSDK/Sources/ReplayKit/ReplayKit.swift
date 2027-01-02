// Clean-room ReplayKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: screen recording/broadcast for games
// Key surface: RPScreenRecorder.isAvailable -> false.

import Foundation

/// Availability is honest: "RPScreenRecorder.isAvailable -> false".
public enum ReplayKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ReplayKitService: @unchecked Sendable {
    public static let shared = ReplayKitService()
    private init() {}
    public var availability: ReplayKitAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
