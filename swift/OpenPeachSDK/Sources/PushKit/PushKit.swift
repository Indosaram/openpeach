// Clean-room PushKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: push. Coverage rationale: VoIP pushes for calling apps
// Key surface: PKPushRegistry -> unavailable.

import Foundation

/// Availability is honest: "PKPushRegistry -> unavailable".
public enum PushKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class PushKitService: @unchecked Sendable {
    public static let shared = PushKitService()
    private init() {}
    public var availability: PushKitAvailability { .unavailable(reason: "push backing service not present in the runtime") }
}
