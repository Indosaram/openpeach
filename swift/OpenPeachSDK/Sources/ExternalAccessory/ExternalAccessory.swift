// Clean-room ExternalAccessory for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: accessory. Coverage rationale: MFi accessory IO for hardware companion apps
// Key surface: EAAccessoryManager.connectedAccessories -> [].

import Foundation

/// Availability is honest: "EAAccessoryManager.connectedAccessories -> []".
public enum ExternalAccessoryAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ExternalAccessoryService: @unchecked Sendable {
    public static let shared = ExternalAccessoryService()
    private init() {}
    public var availability: ExternalAccessoryAvailability { .unavailable(reason: "accessory backing service not present in the runtime") }
}
