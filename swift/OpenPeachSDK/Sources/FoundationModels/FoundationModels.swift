// Clean-room FoundationModels for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: appleintel. Coverage rationale: Apple Intelligence on-device LLM used by summarization/chat features
// Key surface: LanguageModelSession -> responds unavailable.

import Foundation

/// Availability is honest: "LanguageModelSession -> responds unavailable".
public enum FoundationModelsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class FoundationModelsService: @unchecked Sendable {
    public static let shared = FoundationModelsService()
    private init() {}
    public var availability: FoundationModelsAvailability { .unavailable(reason: "appleintel backing service not present in the runtime") }
}
