// Clean-room Assignables for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: edu. Coverage rationale: education assignments API replacing ClassKit for school apps
// Key surface: Schoolwork assignment store -> empty.

import Foundation

/// Availability is honest: "Schoolwork assignment store -> empty".
public enum AssignablesAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AssignablesService: @unchecked Sendable {
    public static let shared = AssignablesService()
    private init() {}
    public var availability: AssignablesAvailability { .unavailable(reason: "edu backing service not present in the runtime") }
}
