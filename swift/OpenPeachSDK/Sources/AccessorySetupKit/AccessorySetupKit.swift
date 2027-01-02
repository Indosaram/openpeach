// Clean-room AccessorySetupKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: accessory. Coverage rationale: Wi-Fi/Bluetooth accessory pairing flow for smart-home apps
// Key surface: ASAccessorySession -> no accessories.

import Foundation

/// Availability is honest: "ASAccessorySession -> no accessories".
public enum AccessorySetupKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AccessorySetupKitService: @unchecked Sendable {
    public static let shared = AccessorySetupKitService()
    private init() {}
    public var availability: AccessorySetupKitAvailability { .unavailable(reason: "accessory backing service not present in the runtime") }
}
