// Clean-room DeviceCheck for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: security. Coverage rationale: device integrity tokens for fraud prevention
// Key surface: DCDevice.generateToken -> unsupported.

import Foundation

/// Availability is honest: "DCDevice.generateToken -> unsupported".
public enum DeviceCheckAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class DeviceCheckService: @unchecked Sendable {
    public static let shared = DeviceCheckService()
    private init() {}
    public var availability: DeviceCheckAvailability { .unavailable(reason: "security backing service not present in the runtime") }
}
