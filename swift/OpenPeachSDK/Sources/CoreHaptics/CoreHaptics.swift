// Clean-room CoreHaptics for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: haptics. Coverage rationale: custom haptic playback for games and hardware apps
// Key surface: CHHapticEngine -> device lacks haptics.

import Foundation

/// Availability is honest: "CHHapticEngine -> device lacks haptics".
public enum CoreHapticsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CoreHapticsService: @unchecked Sendable {
    public static let shared = CoreHapticsService()
    private init() {}
    public var availability: CoreHapticsAvailability { .unavailable(reason: "haptics backing service not present in the runtime") }
}
