// Clean-room CallKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: call. Coverage rationale: VoIP call UI integration for calling apps (Telegram/Signal class)
// Key surface: CXProvider/CXCallController -> calls not reported (no telephony).

import Foundation

/// Availability is honest: "CXProvider/CXCallController -> calls not reported (no telephony)".
public enum CallKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CallKitService: @unchecked Sendable {
    public static let shared = CallKitService()
    private init() {}
    public var availability: CallKitAvailability { .unavailable(reason: "call backing service not present in the runtime") }
}
