// Clean-room AppManagedFeatures for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: mdm. Coverage rationale: managed-app configuration for enterprise/MDM-distributed apps
// Key surface: managed config lookup -> empty.

import Foundation

/// Availability is honest: "managed config lookup -> empty".
public enum AppManagedFeaturesAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AppManagedFeaturesService: @unchecked Sendable {
    public static let shared = AppManagedFeaturesService()
    private init() {}
    public var availability: AppManagedFeaturesAvailability { .unavailable(reason: "mdm backing service not present in the runtime") }
}
