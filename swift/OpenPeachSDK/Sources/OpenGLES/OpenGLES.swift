// Clean-room OpenGLES for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: gpu. Coverage rationale: legacy GL ES renderer still linked by older games and engines
// Key surface: EAGLContext -> unavailable (Metal only).

import Foundation

/// Availability is honest: "EAGLContext -> unavailable (Metal only)".
public enum OpenGLESAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class OpenGLESService: @unchecked Sendable {
    public static let shared = OpenGLESService()
    private init() {}
    public var availability: OpenGLESAvailability { .unavailable(reason: "gpu backing service not present in the runtime") }
}
