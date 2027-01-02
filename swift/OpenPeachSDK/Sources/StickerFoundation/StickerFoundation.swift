// Clean-room StickerFoundation for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: sticker. Coverage rationale: sticker pack runtime
// Key surface: sticker pack model.

import Foundation

/// Availability is honest: "sticker pack model".
public enum StickerFoundationAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class StickerFoundationService: @unchecked Sendable {
    public static let shared = StickerFoundationService()
    private init() {}
    public var availability: StickerFoundationAvailability { .unavailable(reason: "sticker backing service not present in the runtime") }
}
