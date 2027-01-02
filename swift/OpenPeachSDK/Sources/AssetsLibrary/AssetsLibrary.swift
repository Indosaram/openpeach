// Clean-room AssetsLibrary for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: photos. Coverage rationale: legacy photo library access still linked by older apps
// Key surface: ALAssetsLibrary -> empty (legacy).

import Foundation

/// Availability is honest: "ALAssetsLibrary -> empty (legacy)".
public enum AssetsLibraryAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AssetsLibraryService: @unchecked Sendable {
    public static let shared = AssetsLibraryService()
    private init() {}
    public var availability: AssetsLibraryAvailability { .unavailable(reason: "photos backing service not present in the runtime") }
}
