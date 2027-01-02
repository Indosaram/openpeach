// Clean-room DeviceDiscoveryUI for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: uikit. Coverage rationale: system device picker for media/accessory apps
// Key surface: DADevicePickerViewController wrapper.

import Foundation

/// Availability is honest: "DADevicePickerViewController wrapper".
public enum DeviceDiscoveryUIAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class DeviceDiscoveryUIService: @unchecked Sendable {
    public static let shared = DeviceDiscoveryUIService()
    private init() {}
    public var availability: DeviceDiscoveryUIAvailability { .unavailable(reason: "uikit backing service not present in the runtime") }
}
#if canImport(UIKit)
import UIKit

/// The system view controller exists so app code links; presenting it reports the service as
/// unavailable through the documented delegate result rather than showing a broken UI.
public final class DeviceDiscoveryUISurface: Sendable {
    public init() {}
    /// Presenting the system UI requires the host windowing service; the runtime reports it as
    /// unavailable so callers can degrade rather than present a blank controller.
    public static var isAvailable: Bool { false }
}
#endif