// Clean-room SwiftUICore for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: uikit. Coverage rationale: SwiftUI core runtime split
// Key surface: SwiftUI core re-export surface.

// SwiftUICore is SwiftUI's core runtime split. The runtime implements SwiftUI directly,
// so this module re-exports it under Apple's split name.
@_exported import SwiftUI
