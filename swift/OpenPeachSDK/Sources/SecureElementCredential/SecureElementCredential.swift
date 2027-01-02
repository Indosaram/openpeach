// Clean-room SecureElementCredential for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: security. Coverage rationale: secure element credentials for identity apps
// Key surface: secure element credentials -> unavailable.

import Foundation

/// Availability is honest: "secure element credentials -> unavailable".
public enum SecureElementCredentialAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SecureElementCredentialService: @unchecked Sendable {
    public static let shared = SecureElementCredentialService()
    private init() {}
    public var availability: SecureElementCredentialAvailability { .unavailable(reason: "security backing service not present in the runtime") }
}
