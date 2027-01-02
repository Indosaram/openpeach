// Clean-room IdentityLookup for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: telephony. Coverage rationale: SMS/call filtering extension (CallDirectory) used by spam-blocker apps
// Key surface: ILClassificationResponse -> unavailable.

import Foundation

/// Availability is honest: "ILClassificationResponse -> unavailable".
public enum IdentityLookupAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class IdentityLookupService: @unchecked Sendable {
    public static let shared = IdentityLookupService()
    private init() {}
    public var availability: IdentityLookupAvailability { .unavailable(reason: "telephony backing service not present in the runtime") }
}
