// Clean-room AVSystemRouting for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: system audio route detection for AV apps
// Key surface: system audio route -> built-in speaker only.

import Foundation

/// Availability is honest: "system audio route -> built-in speaker only".
public enum AVSystemRoutingAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AVSystemRoutingService: @unchecked Sendable {
    public static let shared = AVSystemRoutingService()
    private init() {}
    public var availability: AVSystemRoutingAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
