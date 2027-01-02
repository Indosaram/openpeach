// Clean-room LinkSecurity for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: security. Coverage rationale: secure link handling
// Key surface: secure link evaluation -> unavailable.

import Foundation

/// Availability is honest: "secure link evaluation -> unavailable".
public enum LinkSecurityAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class LinkSecurityService: @unchecked Sendable {
    public static let shared = LinkSecurityService()
    private init() {}
    public var availability: LinkSecurityAvailability { .unavailable(reason: "security backing service not present in the runtime") }
}
