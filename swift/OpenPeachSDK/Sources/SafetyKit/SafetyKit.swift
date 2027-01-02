// Clean-room SafetyKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: health. Coverage rationale: crash detection APIs
// Key surface: SACrashDetectionEvent -> unavailable.

import Foundation

/// Availability is honest: "SACrashDetectionEvent -> unavailable".
public enum SafetyKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class SafetyKitService: @unchecked Sendable {
    public static let shared = SafetyKitService()
    private init() {}
    public var availability: SafetyKitAvailability { .unavailable(reason: "health backing service not present in the runtime") }
}
