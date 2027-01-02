// Clean-room Translation for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: ml. Coverage rationale: on-device translation for apps
// Key surface: TranslationSession -> unavailable.

import Foundation

/// Availability is honest: "TranslationSession -> unavailable".
public enum TranslationAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class TranslationService: @unchecked Sendable {
    public static let shared = TranslationService()
    private init() {}
    public var availability: TranslationAvailability { .unavailable(reason: "ml backing service not present in the runtime") }
}
