// Clean-room BusinessChat for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: messages. Coverage rationale: Messages for Business entry points used by commerce apps
// Key surface: BCChatButton/BCChatAction -> canOpenChat false.

import Foundation

/// Availability is honest: "BCChatButton/BCChatAction -> canOpenChat false".
public enum BusinessChatAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class BusinessChatService: @unchecked Sendable {
    public static let shared = BusinessChatService()
    private init() {}
    public var availability: BusinessChatAvailability { .unavailable(reason: "messages backing service not present in the runtime") }
}
