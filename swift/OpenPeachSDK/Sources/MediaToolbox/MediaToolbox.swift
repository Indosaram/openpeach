// Clean-room MediaToolbox for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: low-level media pipeline for video editors
// Key surface: MTAudioProcessingTap -> unavailable.

import Foundation

/// Availability is honest: "MTAudioProcessingTap -> unavailable".
public enum MediaToolboxAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MediaToolboxService: @unchecked Sendable {
    public static let shared = MediaToolboxService()
    private init() {}
    public var availability: MediaToolboxAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
