// Clean-room PushToTalk for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: push. Coverage rationale: walkie-talkie style PTT for field apps
// Key surface: PTTChannelManager -> unavailable.

import Foundation

/// Availability is honest: "PTTChannelManager -> unavailable".
public enum PushToTalkAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class PushToTalkService: @unchecked Sendable {
    public static let shared = PushToTalkService()
    private init() {}
    public var availability: PushToTalkAvailability { .unavailable(reason: "push backing service not present in the runtime") }
}
