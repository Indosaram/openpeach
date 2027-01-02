// Clean-room Photos for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: photos. Coverage rationale: photo library access for photo apps
// Key surface: PHAsset fetchAssets -> empty (no photo library).

import Foundation

/// Availability is honest: "PHAsset fetchAssets -> empty (no photo library)".
public enum PhotosAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class PhotosService: @unchecked Sendable {
    public static let shared = PhotosService()
    private init() {}
    public var availability: PhotosAvailability { .unavailable(reason: "photos backing service not present in the runtime") }
}
