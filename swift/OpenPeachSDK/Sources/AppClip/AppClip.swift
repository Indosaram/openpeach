// Clean-room AppClip for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: app. Coverage rationale: App Clip invocation handling for clip-enabled apps
// Key surface: AppClip invocation URL handling -> nil.

import Foundation

/// Availability is honest: "AppClip invocation URL handling -> nil".
public enum AppClipAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AppClipService: @unchecked Sendable {
    public static let shared = AppClipService()
    private init() {}
    public var availability: AppClipAvailability { .unavailable(reason: "app backing service not present in the runtime") }
}
