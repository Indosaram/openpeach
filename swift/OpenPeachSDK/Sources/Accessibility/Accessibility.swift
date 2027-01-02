// Clean-room Accessibility for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: uikit. Coverage rationale: accessibility feature queries (VoiceOver, AssistiveTouch) apps adapt to
// Key surface: AccessibilityVoiceOverStatus -> false (runtime has no VoiceOver).

import Foundation

/// Availability is honest: "AccessibilityVoiceOverStatus -> false (runtime has no VoiceOver)".
public enum AccessibilityAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AccessibilityService: @unchecked Sendable {
    public static let shared = AccessibilityService()
    private init() {}
    public var availability: AccessibilityAvailability { .unavailable(reason: "uikit backing service not present in the runtime") }
}
#if canImport(UIKit)
import UIKit

/// The system view controller exists so app code links; presenting it reports the service as
/// unavailable through the documented delegate result rather than showing a broken UI.
public final class AccessibilitySurface: Sendable {
    public init() {}
    /// Presenting the system UI requires the host windowing service; the runtime reports it as
    /// unavailable so callers can degrade rather than present a blank controller.
    public static var isAvailable: Bool { false }
}
#endif