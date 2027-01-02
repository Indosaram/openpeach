// Clean-room SoundAnalysis for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: audio. Coverage rationale: sound classification for accessibility apps
// Key surface: SNAudioStreamAnalyzer -> no classifiers.

import Foundation

/// Availability is honest: "SNAudioStreamAnalyzer -> no classifiers".
public enum SoundAnalysisAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SoundAnalysisService: @unchecked Sendable {
    public static let shared = SoundAnalysisService()
    private init() {}
    public var availability: SoundAnalysisAvailability { .unavailable(reason: "audio backing service not present in the runtime") }
}
