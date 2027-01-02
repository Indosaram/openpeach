// Clean-room CryptoTokenKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: security. Coverage rationale: smart-card/secure enclave token access for enterprise apps
// Key surface: TKSmartCardSlotManager slots -> empty.

import Foundation

/// Availability is honest: "TKSmartCardSlotManager slots -> empty".
public enum CryptoTokenKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CryptoTokenKitService: @unchecked Sendable {
    public static let shared = CryptoTokenKitService()
    private init() {}
    public var availability: CryptoTokenKitAvailability { .unavailable(reason: "security backing service not present in the runtime") }
}
