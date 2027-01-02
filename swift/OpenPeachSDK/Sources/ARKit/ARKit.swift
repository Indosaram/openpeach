// Clean-room ARKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: ar. Coverage rationale: AR session, plane/world tracking used by games, shopping and measurement apps
// Key surface: ARSession/ARWorldTrackingConfiguration -> unsupported.

import Foundation

/// Availability is honest: "ARSession/ARWorldTrackingConfiguration -> unsupported".
public enum ARKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ARKitService: @unchecked Sendable {
    public static let shared = ARKitService()
    private init() {}
    public var availability: ARKitAvailability { .unavailable(reason: "ar backing service not present in the runtime") }
}
