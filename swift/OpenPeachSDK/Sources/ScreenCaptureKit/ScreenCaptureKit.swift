// Clean-room ScreenCaptureKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: screen capture for streaming apps
// Key surface: SCShareableContent -> unavailable.

import Foundation

/// Availability is honest: "SCShareableContent -> unavailable".
public enum ScreenCaptureKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ScreenCaptureKitService: @unchecked Sendable {
    public static let shared = ScreenCaptureKitService()
    private init() {}
    public var availability: ScreenCaptureKitAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
