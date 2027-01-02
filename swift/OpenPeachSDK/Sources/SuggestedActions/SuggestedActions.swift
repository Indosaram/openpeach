// Clean-room SuggestedActions for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: intents. Coverage rationale: call/message suggestions
// Key surface: suggested call/message actions -> empty.

import Foundation

/// Availability is honest: "suggested call/message actions -> empty".
public enum SuggestedActionsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SuggestedActionsService: @unchecked Sendable {
    public static let shared = SuggestedActionsService()
    private init() {}
    public var availability: SuggestedActionsAvailability { .unavailable(reason: "intents backing service not present in the runtime") }
}
