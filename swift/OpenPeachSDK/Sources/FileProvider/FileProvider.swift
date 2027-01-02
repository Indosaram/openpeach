// Clean-room FileProvider for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: files. Coverage rationale: document provider extensions for cloud storage apps
// Key surface: NSFileProviderManager -> unavailable.

import Foundation

/// Availability is honest: "NSFileProviderManager -> unavailable".
public enum FileProviderAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class FileProviderService: @unchecked Sendable {
    public static let shared = FileProviderService()
    private init() {}
    public var availability: FileProviderAvailability { .unavailable(reason: "files backing service not present in the runtime") }
}
