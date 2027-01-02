// Clean-room MetalPerformanceShadersGraph for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: gpu. Coverage rationale: MPS graph compute for ML apps
// Key surface: MPSGraph -> unavailable.

import Foundation

/// Availability is honest: "MPSGraph -> unavailable".
public enum MetalPerformanceShadersGraphAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MetalPerformanceShadersGraphService: @unchecked Sendable {
    public static let shared = MetalPerformanceShadersGraphService()
    private init() {}
    public var availability: MetalPerformanceShadersGraphAvailability { .unavailable(reason: "gpu backing service not present in the runtime") }
}
