// Clean-room PermissionKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: privacy. Coverage rationale: permission request flows
// Key surface: permission request coordinator -> defaults.

import Foundation

/// Availability is honest: "permission request coordinator -> defaults".
public enum PermissionKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class PermissionKitService: @unchecked Sendable {
    public static let shared = PermissionKitService()
    private init() {}
    public var availability: PermissionKitAvailability { .unavailable(reason: "privacy backing service not present in the runtime") }
}
