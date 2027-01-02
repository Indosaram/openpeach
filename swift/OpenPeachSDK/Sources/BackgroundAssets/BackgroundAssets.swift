// Clean-room BackgroundAssets for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: files. Coverage rationale: large asset downloads in background for games and media apps
// Key surface: BADownloadManager -> unavailable.

import Foundation

/// Availability is honest: "BADownloadManager -> unavailable".
public enum BackgroundAssetsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class BackgroundAssetsService: @unchecked Sendable {
    public static let shared = BackgroundAssetsService()
    private init() {}
    public var availability: BackgroundAssetsAvailability { .unavailable(reason: "files backing service not present in the runtime") }
}
