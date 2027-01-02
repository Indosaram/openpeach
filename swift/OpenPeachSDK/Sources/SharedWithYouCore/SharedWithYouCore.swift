// Clean-room SharedWithYouCore for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: share. Coverage rationale: shared-with-you data model
// Key surface: SWCore -> unavailable.

import Foundation

/// Availability is honest: "SWCore -> unavailable".
public enum SharedWithYouCoreAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SharedWithYouCoreService: @unchecked Sendable {
    public static let shared = SharedWithYouCoreService()
    private init() {}
    public var availability: SharedWithYouCoreAvailability { .unavailable(reason: "share backing service not present in the runtime") }
}
