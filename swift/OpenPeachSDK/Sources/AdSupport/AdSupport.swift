// Clean-room AdSupport for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: privacy. Coverage rationale: IDFA identifier gated by AppTrackingTransparency in ad-supported apps
// Key surface: ASIdentifierManager.advertisingIdentifier -> zero UUID (ATT denied).

import Foundation

public final class ASIdentifierManager: Sendable {
    public static let shared = ASIdentifierManager()
    private init() {}
    /// ATT is denied in the runtime, so this is the all-zero UUID Apple documents for that state.
    public var advertisingIdentifier: UUID { UUID(uuidString: "00000000-0000-0000-0000-000000000000")! }
    public var isAdvertisingTrackingEnabled: Bool { false }
}
