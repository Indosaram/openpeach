// Clean-room CoreMIDI for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: midi. Coverage rationale: MIDI device IO for music apps
// Key surface: MIDIGetNumberOfSources -> 0.

import Foundation

/// Availability is honest: "MIDIGetNumberOfSources -> 0".
public enum CoreMIDIAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CoreMIDIService: @unchecked Sendable {
    public static let shared = CoreMIDIService()
    private init() {}
    public var availability: CoreMIDIAvailability { .unavailable(reason: "midi backing service not present in the runtime") }
}
