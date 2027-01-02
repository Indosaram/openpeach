// Clean-room MetalFX for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: gpu. Coverage rationale: upscaling for games
// Key surface: MFXSpatialScaler -> unsupported.

import Foundation

/// Availability is honest: "MFXSpatialScaler -> unsupported".
public enum MetalFXAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MetalFXService: @unchecked Sendable {
    public static let shared = MetalFXService()
    private init() {}
    public var availability: MetalFXAvailability { .unavailable(reason: "gpu backing service not present in the runtime") }
}
