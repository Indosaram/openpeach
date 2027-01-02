// Clean-room MetalPerformancePrimitives for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: gpu. Coverage rationale: GPU primitives for imaging apps
// Key surface: MPP kernels -> unavailable.

import Foundation

/// Availability is honest: "MPP kernels -> unavailable".
public enum MetalPerformancePrimitivesAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MetalPerformancePrimitivesService: @unchecked Sendable {
    public static let shared = MetalPerformancePrimitivesService()
    private init() {}
    public var availability: MetalPerformancePrimitivesAvailability { .unavailable(reason: "gpu backing service not present in the runtime") }
}
