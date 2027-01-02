// Clean-room LockedCameraCapture for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: locked-state camera capture extension
// Key surface: locked camera capture -> unavailable.

import Foundation

/// Availability is honest: "locked camera capture -> unavailable".
public enum LockedCameraCaptureAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class LockedCameraCaptureService: @unchecked Sendable {
    public static let shared = LockedCameraCaptureService()
    private init() {}
    public var availability: LockedCameraCaptureAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
