// Clean-room Cinematic for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: cinematic mode video capture/edit for camera apps
// Key surface: CinematicCaptureSession -> unsupported.

import Foundation

/// Availability is honest: "CinematicCaptureSession -> unsupported".
public enum CinematicAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CinematicService: @unchecked Sendable {
    public static let shared = CinematicService()
    private init() {}
    public var availability: CinematicAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
