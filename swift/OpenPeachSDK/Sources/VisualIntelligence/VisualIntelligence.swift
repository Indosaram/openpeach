// Clean-room VisualIntelligence for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: camera visual intelligence
// Key surface: camera visual intelligence -> unavailable.

import Foundation

/// Availability is honest: "camera visual intelligence -> unavailable".
public enum VisualIntelligenceAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class VisualIntelligenceService: @unchecked Sendable {
    public static let shared = VisualIntelligenceService()
    private init() {}
    public var availability: VisualIntelligenceAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
