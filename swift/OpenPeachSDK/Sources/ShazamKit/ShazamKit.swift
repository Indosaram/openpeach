// Clean-room ShazamKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: audio. Coverage rationale: audio recognition for music apps
// Key surface: SHSession -> no match (no mic).

import Foundation

/// Availability is honest: "SHSession -> no match (no mic)".
public enum ShazamKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ShazamKitService: @unchecked Sendable {
    public static let shared = ShazamKitService()
    private init() {}
    public var availability: ShazamKitAvailability { .unavailable(reason: "audio backing service not present in the runtime") }
}
