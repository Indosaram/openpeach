// Clean-room Messages for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: messages. Coverage rationale: iMessage app extensions
// Key surface: MSMessagesAppViewController wrapper.

import Foundation

/// Availability is honest: "MSMessagesAppViewController wrapper".
public enum MessagesAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MessagesService: @unchecked Sendable {
    public static let shared = MessagesService()
    private init() {}
    public var availability: MessagesAvailability { .unavailable(reason: "messages backing service not present in the runtime") }
}
