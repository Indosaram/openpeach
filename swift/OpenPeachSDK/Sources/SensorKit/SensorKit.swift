// Clean-room SensorKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: sensor. Coverage rationale: research sensor data with entitlement
// Key surface: SRSensorReader -> unauthorized.

import Foundation

/// Availability is honest: "SRSensorReader -> unauthorized".
public enum SensorKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SensorKitService: @unchecked Sendable {
    public static let shared = SensorKitService()
    private init() {}
    public var availability: SensorKitAvailability { .unavailable(reason: "sensor backing service not present in the runtime") }
}
