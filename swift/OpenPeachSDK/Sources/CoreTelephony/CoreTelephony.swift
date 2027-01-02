// Clean-room CoreTelephony for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: telephony. Coverage rationale: carrier info used by messaging apps for SMS fallback
// Key surface: CTTelephonyNetworkInfo providers -> empty (no carrier).

import Foundation

/// Availability is honest: "CTTelephonyNetworkInfo providers -> empty (no carrier)".
public enum CoreTelephonyAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CoreTelephonyService: @unchecked Sendable {
    public static let shared = CoreTelephonyService()
    private init() {}
    public var availability: CoreTelephonyAvailability { .unavailable(reason: "telephony backing service not present in the runtime") }
}
