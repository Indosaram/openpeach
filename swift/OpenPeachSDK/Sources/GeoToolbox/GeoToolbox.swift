// Clean-room GeoToolbox for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: geo. Coverage rationale: geographic toolbox for Maps-adjacent features
// Key surface: geotoolbox helpers over CoreLocation.

import Foundation

/// Availability is honest: "geotoolbox helpers over CoreLocation".
public enum GeoToolboxAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class GeoToolboxService: @unchecked Sendable {
    public static let shared = GeoToolboxService()
    private init() {}
    public var availability: GeoToolboxAvailability { .unavailable(reason: "geo backing service not present in the runtime") }
}
