// Clean-room ExposureNotification for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: health. Coverage rationale: COVID exposure notification API still shipped by health apps
// Key surface: ENManager -> unavailable.

import Foundation

/// Availability is honest: "ENManager -> unavailable".
public enum ExposureNotificationAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ExposureNotificationService: @unchecked Sendable {
    public static let shared = ExposureNotificationService()
    private init() {}
    public var availability: ExposureNotificationAvailability { .unavailable(reason: "health backing service not present in the runtime") }
}
