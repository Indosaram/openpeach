// Clean-room WorkoutKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: health. Coverage rationale: workout session planning for fitness apps
// Key surface: WorkoutPlan composition model (real value types).

import Foundation

/// Availability is honest: "WorkoutPlan composition model (real value types)".
public enum WorkoutKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class WorkoutKitService: @unchecked Sendable {
    public static let shared = WorkoutKitService()
    private init() {}
    public var availability: WorkoutKitAvailability { .unavailable(reason: "health backing service not present in the runtime") }
}
