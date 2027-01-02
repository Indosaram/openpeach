// Clean-room ImageCaptureCore for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: av. Coverage rationale: scanner/camera import for photo apps
// Key surface: ICDeviceBrowser devices -> [].

import Foundation

/// Availability is honest: "ICDeviceBrowser devices -> []".
public enum ImageCaptureCoreAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ImageCaptureCoreService: @unchecked Sendable {
    public static let shared = ImageCaptureCoreService()
    private init() {}
    public var availability: ImageCaptureCoreAvailability { .unavailable(reason: "av backing service not present in the runtime") }
}
