// Clean-room DeviceActivity for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: screentime. Coverage rationale: Screen Time activity monitoring extensions for wellbeing apps
// Key surface: DeviceActivityMonitor -> monitoring unavailable.

import Foundation

/// Availability is honest: "DeviceActivityMonitor -> monitoring unavailable".
public enum DeviceActivityAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class DeviceActivityService: @unchecked Sendable {
    public static let shared = DeviceActivityService()
    private init() {}
    public var availability: DeviceActivityAvailability { .unavailable(reason: "screentime backing service not present in the runtime") }
}
