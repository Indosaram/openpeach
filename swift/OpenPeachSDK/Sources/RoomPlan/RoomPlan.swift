// Clean-room RoomPlan for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: ar. Coverage rationale: LiDAR room scanning for home-design apps
// Key surface: RoomCaptureSession -> LiDAR unavailable.

import Foundation

/// Availability is honest: "RoomCaptureSession -> LiDAR unavailable".
public enum RoomPlanAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class RoomPlanService: @unchecked Sendable {
    public static let shared = RoomPlanService()
    private init() {}
    public var availability: RoomPlanAvailability { .unavailable(reason: "ar backing service not present in the runtime") }
}
