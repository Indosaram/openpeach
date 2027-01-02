// Clean-room SharedWithYou for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: share. Coverage rationale: shared-with-you content surfacing
// Key surface: SWCollaborationView -> unavailable.

import Foundation

/// Availability is honest: "SWCollaborationView -> unavailable".
public enum SharedWithYouAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SharedWithYouService: @unchecked Sendable {
    public static let shared = SharedWithYouService()
    private init() {}
    public var availability: SharedWithYouAvailability { .unavailable(reason: "share backing service not present in the runtime") }
}
