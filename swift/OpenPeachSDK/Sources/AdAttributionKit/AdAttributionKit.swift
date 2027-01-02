// Clean-room AdAttributionKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: privacy. Coverage rationale: ad attribution for apps running install campaigns
// Key surface: JWS/AppImpression registration -> unavailable.

import Foundation

/// Availability is honest: "JWS/AppImpression registration -> unavailable".
public enum AdAttributionKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AdAttributionKitService: @unchecked Sendable {
    public static let shared = AdAttributionKitService()
    private init() {}
    public var availability: AdAttributionKitAvailability { .unavailable(reason: "privacy backing service not present in the runtime") }
}
