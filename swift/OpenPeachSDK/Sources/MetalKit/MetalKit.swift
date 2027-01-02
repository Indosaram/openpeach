// Clean-room MetalKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: gpu. Coverage rationale: Metal view/texture utilities for games
// Key surface: MTKView wrapper.

import Foundation

/// Availability is honest: "MTKView wrapper".
public enum MetalKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MetalKitService: @unchecked Sendable {
    public static let shared = MetalKitService()
    private init() {}
    public var availability: MetalKitAvailability { .unavailable(reason: "gpu backing service not present in the runtime") }
}
