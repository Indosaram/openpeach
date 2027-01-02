// Clean-room AccessoryNotifications for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: accessory. Coverage rationale: accessory attach/detach notifications for hardware companion apps
// Key surface: accessory attach notifications -> none.

import Foundation

/// Availability is honest: "accessory attach notifications -> none".
public enum AccessoryNotificationsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AccessoryNotificationsService: @unchecked Sendable {
    public static let shared = AccessoryNotificationsService()
    private init() {}
    public var availability: AccessoryNotificationsAvailability { .unavailable(reason: "accessory backing service not present in the runtime") }
}
