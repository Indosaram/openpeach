// Clean-room FoundationModelsCore for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: appleintel. Coverage rationale: core runtime behind FoundationModels
// Key surface: FoundationModelsCore runtime -> unavailable.

import Foundation

/// Availability is honest: "FoundationModelsCore runtime -> unavailable".
public enum FoundationModelsCoreAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class FoundationModelsCoreService: @unchecked Sendable {
    public static let shared = FoundationModelsCoreService()
    private init() {}
    public var availability: FoundationModelsCoreAvailability { .unavailable(reason: "appleintel backing service not present in the runtime") }
}
