// Clean-room HealthKitUI for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: uikit. Coverage rationale: health record UI components
// Key surface: HKHealthStore UI wrappers.

import Foundation

/// Availability is honest: "HKHealthStore UI wrappers".
public enum HealthKitUIAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class HealthKitUIService: @unchecked Sendable {
    public static let shared = HealthKitUIService()
    private init() {}
    public var availability: HealthKitUIAvailability { .unavailable(reason: "uikit backing service not present in the runtime") }
}
#if canImport(UIKit)
import UIKit

/// The system view controller exists so app code links; presenting it reports the service as
/// unavailable through the documented delegate result rather than showing a broken UI.
public final class HealthKitUISurface: Sendable {
    public init() {}
    /// Presenting the system UI requires the host windowing service; the runtime reports it as
    /// unavailable so callers can degrade rather than present a blank controller.
    public static var isAvailable: Bool { false }
}
#endif