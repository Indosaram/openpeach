// Clean-room ThreadNetwork for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: home. Coverage rationale: Thread mesh credentials for smart-home apps
// Key surface: THClient -> unavailable.

import Foundation

/// Availability is honest: "THClient -> unavailable".
public enum ThreadNetworkAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ThreadNetworkService: @unchecked Sendable {
    public static let shared = ThreadNetworkService()
    private init() {}
    public var availability: ThreadNetworkAvailability { .unavailable(reason: "home backing service not present in the runtime") }
}
