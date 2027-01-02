// Clean-room ManagedApp for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: mdm. Coverage rationale: managed app feedback channel for enterprise apps
// Key surface: ManagedApp feedback -> unavailable.

import Foundation

/// Availability is honest: "ManagedApp feedback -> unavailable".
public enum ManagedAppAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ManagedAppService: @unchecked Sendable {
    public static let shared = ManagedAppService()
    private init() {}
    public var availability: ManagedAppAvailability { .unavailable(reason: "mdm backing service not present in the runtime") }
}
