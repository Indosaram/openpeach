// Clean-room ImagePlayground for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: appleintel. Coverage rationale: Apple Intelligence image generation integration
// Key surface: ImagePlaygroundViewController -> generation unavailable.

import Foundation

/// Availability is honest: "ImagePlaygroundViewController -> generation unavailable".
public enum ImagePlaygroundAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ImagePlaygroundService: @unchecked Sendable {
    public static let shared = ImagePlaygroundService()
    private init() {}
    public var availability: ImagePlaygroundAvailability { .unavailable(reason: "appleintel backing service not present in the runtime") }
}
