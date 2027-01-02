// Clean-room MultipeerConnectivity for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: net. Coverage rationale: local peer networking for games/collab apps
// Key surface: MCSession peers -> [] (no local radios).

import Foundation

/// Availability is honest: "MCSession peers -> [] (no local radios)".
public enum MultipeerConnectivityAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class MultipeerConnectivityService: @unchecked Sendable {
    public static let shared = MultipeerConnectivityService()
    private init() {}
    public var availability: MultipeerConnectivityAvailability { .unavailable(reason: "net backing service not present in the runtime") }
}
