// Clean-room AccessoryLiveActivities for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: accessory. Coverage rationale: Live Activities for connected accessories (widgets wave)
// Key surface: accessory live activity -> unavailable.

import Foundation

/// Availability is honest: "accessory live activity -> unavailable".
public enum AccessoryLiveActivitiesAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AccessoryLiveActivitiesService: @unchecked Sendable {
    public static let shared = AccessoryLiveActivitiesService()
    private init() {}
    public var availability: AccessoryLiveActivitiesAvailability { .unavailable(reason: "accessory backing service not present in the runtime") }
}
