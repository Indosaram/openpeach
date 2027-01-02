// Clean-room FinanceKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: finance. Coverage rationale: Apple Card/order data for budgeting apps
// Key surface: FinanceStore -> unavailable.

import Foundation

/// Availability is honest: "FinanceStore -> unavailable".
public enum FinanceKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class FinanceKitService: @unchecked Sendable {
    public static let shared = FinanceKitService()
    private init() {}
    public var availability: FinanceKitAvailability { .unavailable(reason: "finance backing service not present in the runtime") }
}
