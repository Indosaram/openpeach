// Clean-room IdentityDocumentServices for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: identity. Coverage rationale: ID document parsing for wallet/identity apps
// Key surface: ID document parser -> unavailable.

import Foundation

/// Availability is honest: "ID document parser -> unavailable".
public enum IdentityDocumentServicesAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class IdentityDocumentServicesService: @unchecked Sendable {
    public static let shared = IdentityDocumentServicesService()
    private init() {}
    public var availability: IdentityDocumentServicesAvailability { .unavailable(reason: "identity backing service not present in the runtime") }
}
