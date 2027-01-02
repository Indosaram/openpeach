// Clean-room VideoSubscriberAccount for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: media. Coverage rationale: TV provider SSO for streaming apps
// Key surface: VSAccountManager -> unavailable.

import Foundation

/// Availability is honest: "VSAccountManager -> unavailable".
public enum VideoSubscriberAccountAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class VideoSubscriberAccountService: @unchecked Sendable {
    public static let shared = VideoSubscriberAccountService()
    private init() {}
    public var availability: VideoSubscriberAccountAvailability { .unavailable(reason: "media backing service not present in the runtime") }
}
