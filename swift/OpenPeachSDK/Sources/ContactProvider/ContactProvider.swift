// Clean-room ContactProvider for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: contacts. Coverage rationale: contact provider extension data source
// Key surface: ContactProviderSession -> empty enumerate.

import Foundation

/// Availability is honest: "ContactProviderSession -> empty enumerate".
public enum ContactProviderAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ContactProviderService: @unchecked Sendable {
    public static let shared = ContactProviderService()
    private init() {}
    public var availability: ContactProviderAvailability { .unavailable(reason: "contacts backing service not present in the runtime") }
}
