// Clean-room MediaAccessibility for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: caption styling for video apps
// Key surface: MACaptionAppearance settings -> defaults.

import Foundation

/// Availability is honest: "MACaptionAppearance settings -> defaults".
public enum MediaAccessibilityAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MediaAccessibilityService: @unchecked Sendable {
    public static let shared = MediaAccessibilityService()
    private init() {}
    public var availability: MediaAccessibilityAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
