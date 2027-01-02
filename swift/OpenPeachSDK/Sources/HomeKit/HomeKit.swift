// Clean-room HomeKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: home. Coverage rationale: smart-home control for home apps
// Key surface: HMHomeManager homes -> [].

import Foundation

/// Availability is honest: "HMHomeManager homes -> []".
public enum HomeKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class HomeKitService: @unchecked Sendable {
    public static let shared = HomeKitService()
    private init() {}
    public var availability: HomeKitAvailability { .unavailable(reason: "home backing service not present in the runtime") }
}
