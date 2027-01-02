// Clean-room HealthKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: health. Coverage rationale: health data for fitness apps
// Key surface: HKHealthStore.isHealthDataAvailable -> false.

import Foundation

/// Availability is honest: "HKHealthStore.isHealthDataAvailable -> false".
public enum HealthKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class HealthKitService: @unchecked Sendable {
    public static let shared = HealthKitService()
    private init() {}
    public var availability: HealthKitAvailability { .unavailable(reason: "health backing service not present in the runtime") }
}
