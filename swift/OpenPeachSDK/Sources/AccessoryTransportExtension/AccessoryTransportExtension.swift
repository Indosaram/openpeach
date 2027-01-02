// Clean-room AccessoryTransportExtension for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: accessory. Coverage rationale: accessory transport integration used by hardware apps
// Key surface: accessory transport -> unavailable.

import Foundation

/// Availability is honest: "accessory transport -> unavailable".
public enum AccessoryTransportExtensionAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AccessoryTransportExtensionService: @unchecked Sendable {
    public static let shared = AccessoryTransportExtensionService()
    private init() {}
    public var availability: AccessoryTransportExtensionAvailability { .unavailable(reason: "accessory backing service not present in the runtime") }
}
