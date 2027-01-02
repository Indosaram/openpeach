// Clean-room SensitiveContentAnalysis for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: ml. Coverage rationale: nudity detection for messaging apps
// Key surface: SCSensitivityAnalyzer -> unavailable.

import Foundation

/// Availability is honest: "SCSensitivityAnalyzer -> unavailable".
public enum SensitiveContentAnalysisAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SensitiveContentAnalysisService: @unchecked Sendable {
    public static let shared = SensitiveContentAnalysisService()
    private init() {}
    public var availability: SensitiveContentAnalysisAvailability { .unavailable(reason: "ml backing service not present in the runtime") }
}
