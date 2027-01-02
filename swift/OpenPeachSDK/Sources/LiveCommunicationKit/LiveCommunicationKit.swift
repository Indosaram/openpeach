// Clean-room LiveCommunicationKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: call. Coverage rationale: lightweight calling integration for voice apps
// Key surface: LCKConversationManager -> no active.

import Foundation

/// Availability is honest: "LCKConversationManager -> no active".
public enum LiveCommunicationKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class LiveCommunicationKitService: @unchecked Sendable {
    public static let shared = LiveCommunicationKitService()
    private init() {}
    public var availability: LiveCommunicationKitAvailability { .unavailable(reason: "call backing service not present in the runtime") }
}
