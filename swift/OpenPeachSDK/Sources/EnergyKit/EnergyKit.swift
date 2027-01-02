// Clean-room EnergyKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: power. Coverage rationale: energy data access for utility apps
// Key surface: energy telemetry -> unavailable.

import Foundation

/// Availability is honest: "energy telemetry -> unavailable".
public enum EnergyKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class EnergyKitService: @unchecked Sendable {
    public static let shared = EnergyKitService()
    private init() {}
    public var availability: EnergyKitAvailability { .unavailable(reason: "power backing service not present in the runtime") }
}
