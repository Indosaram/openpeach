// Clean-room FamilyControls for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: screentime. Coverage rationale: parental control authorization for kids apps
// Key surface: AuthorizationCenter -> notDetermined.

import Foundation

/// Availability is honest: "AuthorizationCenter -> notDetermined".
public enum FamilyControlsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class FamilyControlsService: @unchecked Sendable {
    public static let shared = FamilyControlsService()
    private init() {}
    public var availability: FamilyControlsAvailability { .unavailable(reason: "screentime backing service not present in the runtime") }
}
