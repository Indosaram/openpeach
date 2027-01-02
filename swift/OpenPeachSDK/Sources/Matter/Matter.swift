// Clean-room Matter for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: home. Coverage rationale: Matter smart-home device framework
// Key surface: MTRDeviceController -> unavailable.

import Foundation

/// Availability is honest: "MTRDeviceController -> unavailable".
public enum MatterAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MatterService: @unchecked Sendable {
    public static let shared = MatterService()
    private init() {}
    public var availability: MatterAvailability { .unavailable(reason: "home backing service not present in the runtime") }
}
