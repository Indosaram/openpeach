// Clean-room LightweightCodeRequirements for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: security. Coverage rationale: code requirement checks for security apps
// Key surface: LWCR validation -> unavailable.

import Foundation

/// Availability is honest: "LWCR validation -> unavailable".
public enum LightweightCodeRequirementsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class LightweightCodeRequirementsService: @unchecked Sendable {
    public static let shared = LightweightCodeRequirementsService()
    private init() {}
    public var availability: LightweightCodeRequirementsAvailability { .unavailable(reason: "security backing service not present in the runtime") }
}
