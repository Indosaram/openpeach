// Clean-room PassKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: pay. Coverage rationale: Apple Pay and Wallet passes for commerce apps
// Key surface: PKPaymentAuthorizationController.canMakePayments -> false.

import Foundation

/// Availability is honest: "PKPaymentAuthorizationController.canMakePayments -> false".
public enum PassKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class PassKitService: @unchecked Sendable {
    public static let shared = PassKitService()
    private init() {}
    public var availability: PassKitAvailability { .unavailable(reason: "pay backing service not present in the runtime") }
}
