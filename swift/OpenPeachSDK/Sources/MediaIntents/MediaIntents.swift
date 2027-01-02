// Clean-room MediaIntents for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: intents. Coverage rationale: media playback intents for Siri
// Key surface: media playback intents.

import Foundation

/// Availability is honest: "media playback intents".
public enum MediaIntentsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MediaIntentsService: @unchecked Sendable {
    public static let shared = MediaIntentsService()
    private init() {}
    public var availability: MediaIntentsAvailability { .unavailable(reason: "intents backing service not present in the runtime") }
}
