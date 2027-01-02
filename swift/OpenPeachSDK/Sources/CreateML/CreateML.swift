// Clean-room CreateML for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: ml. Coverage rationale: on-device model training for ML apps
// Key surface: MLTextClassifier training -> throws unsupported.

import Foundation

/// Availability is honest: "MLTextClassifier training -> throws unsupported".
public enum CreateMLAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CreateMLService: @unchecked Sendable {
    public static let shared = CreateMLService()
    private init() {}
    public var availability: CreateMLAvailability { .unavailable(reason: "ml backing service not present in the runtime") }
}
