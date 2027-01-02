// Clean-room DeviceDiscoveryExtension for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: accessory. Coverage rationale: device discovery extension for companion apps
// Key surface: device discovery extension -> unavailable.

import Foundation

/// Availability is honest: "device discovery extension -> unavailable".
public enum DeviceDiscoveryExtensionAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class DeviceDiscoveryExtensionService: @unchecked Sendable {
    public static let shared = DeviceDiscoveryExtensionService()
    private init() {}
    public var availability: DeviceDiscoveryExtensionAvailability { .unavailable(reason: "accessory backing service not present in the runtime") }
}
