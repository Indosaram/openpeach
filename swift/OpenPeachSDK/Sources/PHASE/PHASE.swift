// Clean-room PHASE for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: audio. Coverage rationale: spatial audio engine for games
// Key surface: PHASEEngine -> unavailable.

import Foundation

/// Availability is honest: "PHASEEngine -> unavailable".
public enum PHASEAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class PHASEService: @unchecked Sendable {
    public static let shared = PHASEService()
    private init() {}
    public var availability: PHASEAvailability { .unavailable(reason: "audio backing service not present in the runtime") }
}
