// Clean-room CreateMLComponents for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: ml. Coverage rationale: composed ML pipelines for training flows
// Key surface: composed estimators -> unsupported.

import Foundation

/// Availability is honest: "composed estimators -> unsupported".
public enum CreateMLComponentsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CreateMLComponentsService: @unchecked Sendable {
    public static let shared = CreateMLComponentsService()
    private init() {}
    public var availability: CreateMLComponentsAvailability { .unavailable(reason: "ml backing service not present in the runtime") }
}
