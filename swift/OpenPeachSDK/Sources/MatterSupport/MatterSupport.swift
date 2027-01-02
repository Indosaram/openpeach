// Clean-room MatterSupport for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: home. Coverage rationale: Matter commissioning support
// Key surface: Matter commissioning -> unavailable.

import Foundation

/// Availability is honest: "Matter commissioning -> unavailable".
public enum MatterSupportAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MatterSupportService: @unchecked Sendable {
    public static let shared = MatterSupportService()
    private init() {}
    public var availability: MatterSupportAvailability { .unavailable(reason: "home backing service not present in the runtime") }
}
