// Clean-room TrustInsights for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: net. Coverage rationale: network trust evaluation
// Key surface: network trust evaluation -> unavailable.

import Foundation

/// Availability is honest: "network trust evaluation -> unavailable".
public enum TrustInsightsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class TrustInsightsService: @unchecked Sendable {
    public static let shared = TrustInsightsService()
    private init() {}
    public var availability: TrustInsightsAvailability { .unavailable(reason: "net backing service not present in the runtime") }
}
