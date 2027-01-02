// Clean-room ManagedAppDistribution for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: mdm. Coverage rationale: managed app installation for enterprise
// Key surface: ManagedAppDistribution install -> unavailable.

import Foundation

/// Availability is honest: "ManagedAppDistribution install -> unavailable".
public enum ManagedAppDistributionAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ManagedAppDistributionService: @unchecked Sendable {
    public static let shared = ManagedAppDistributionService()
    private init() {}
    public var availability: ManagedAppDistributionAvailability { .unavailable(reason: "mdm backing service not present in the runtime") }
}
