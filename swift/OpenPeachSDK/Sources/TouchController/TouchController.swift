// Clean-room TouchController for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: game. Coverage rationale: game controller touch surfaces
// Key surface: GCTouchController -> unavailable.

import Foundation

/// Availability is honest: "GCTouchController -> unavailable".
public enum TouchControllerAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class TouchControllerService: @unchecked Sendable {
    public static let shared = TouchControllerService()
    private init() {}
    public var availability: TouchControllerAvailability { .unavailable(reason: "game backing service not present in the runtime") }
}
