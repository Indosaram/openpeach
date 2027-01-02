// Clean-room Social for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: social. Coverage rationale: legacy social compose still linked by older apps
// Key surface: SLComposeViewController.isAvailable -> false (legacy).

import Foundation

/// Availability is honest: "SLComposeViewController.isAvailable -> false (legacy)".
public enum SocialAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SocialService: @unchecked Sendable {
    public static let shared = SocialService()
    private init() {}
    public var availability: SocialAvailability { .unavailable(reason: "social backing service not present in the runtime") }
}
