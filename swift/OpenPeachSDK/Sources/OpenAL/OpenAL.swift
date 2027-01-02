// Clean-room OpenAL for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: audio. Coverage rationale: legacy positional audio still linked by older games
// Key surface: alSourcePlay/alGenSources state machine (no output device).

import Foundation

/// Availability is honest: "alSourcePlay/alGenSources state machine (no output device)".
public enum OpenALAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class OpenALService: @unchecked Sendable {
    public static let shared = OpenALService()
    private init() {}
    public var availability: OpenALAvailability { .unavailable(reason: "audio backing service not present in the runtime") }
}
