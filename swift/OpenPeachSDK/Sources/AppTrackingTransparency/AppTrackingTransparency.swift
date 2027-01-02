// Clean-room AppTrackingTransparency for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: privacy. Coverage rationale: ATT prompt required by any app doing cross-app tracking
// Key surface: ATTrackingManager.trackingAuthorizationStatus -> denied.

import Foundation

public enum ATTrackingManagerAuthorizationStatus: UInt, Sendable {
    case notDetermined = 0, restricted, denied, authorized
}

public enum ATTrackingManager {
    /// No IDFA exists in the runtime, so the honest answer is `denied`: tracking is not possible.
    public static var trackingAuthorizationStatus: ATTrackingManagerAuthorizationStatus { .denied }
    public static func requestTrackingAuthorization() async -> ATTrackingManagerAuthorizationStatus { .denied }
}
