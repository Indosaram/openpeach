// Clean-room RealityFoundation for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: ar. Coverage rationale: RealityKit base runtime
// Key surface: Entity/Component base types aliasing RealityKit.

import Foundation

/// Availability is honest: "Entity/Component base types aliasing RealityKit".
public enum RealityFoundationAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class RealityFoundationService: @unchecked Sendable {
    public static let shared = RealityFoundationService()
    private init() {}
    public var availability: RealityFoundationAvailability { .unavailable(reason: "ar backing service not present in the runtime") }
}
