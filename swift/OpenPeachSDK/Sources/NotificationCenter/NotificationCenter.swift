// Clean-room NotificationCenter for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: widget. Coverage rationale: Today widget runtime
// Key surface: NCWidgetProviding protocol.

import Foundation

/// Availability is honest: "NCWidgetProviding protocol".
public enum NotificationCenterAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class NotificationCenterService: @unchecked Sendable {
    public static let shared = NotificationCenterService()
    private init() {}
    public var availability: NotificationCenterAvailability { .unavailable(reason: "widget backing service not present in the runtime") }
}
