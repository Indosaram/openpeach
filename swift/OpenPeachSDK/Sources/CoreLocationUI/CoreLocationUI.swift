// Clean-room CoreLocationUI for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: uikit. Coverage rationale: location one-shot button UI for maps apps
// Key surface: CLLocationButton requests one-shot location.

import Foundation

public struct CoreLocationUISurface: Sendable {
    public static let summary = "CLLocationButton requests one-shot location"
}
