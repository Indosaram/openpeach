// Clean-room NetworkExtension for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: net. Coverage rationale: VPN/filter extensions for security apps
// Key surface: NEVPNManager -> unavailable.

import Foundation

/// Availability is honest: "NEVPNManager -> unavailable".
public enum NetworkExtensionAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class NetworkExtensionService: @unchecked Sendable {
    public static let shared = NetworkExtensionService()
    private init() {}
    public var availability: NetworkExtensionAvailability { .unavailable(reason: "net backing service not present in the runtime") }
}
