// Clean-room AudioAccessoryKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: accessory. Coverage rationale: audio accessory (headphone) integration
// Key surface: audio accessory registry -> empty.

import Foundation

/// Availability is honest: "audio accessory registry -> empty".
public enum AudioAccessoryKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AudioAccessoryKitService: @unchecked Sendable {
    public static let shared = AudioAccessoryKitService()
    private init() {}
    public var availability: AudioAccessoryKitAvailability { .unavailable(reason: "accessory backing service not present in the runtime") }
}
