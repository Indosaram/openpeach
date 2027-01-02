// Clean-room GroupActivities for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: shareplay. Coverage rationale: SharePlay shared sessions for media apps
// Key surface: GroupSession activity state -> inactive (no SharePlay).

import Foundation

/// Availability is honest: "GroupSession activity state -> inactive (no SharePlay)".
public enum GroupActivitiesAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class GroupActivitiesService: @unchecked Sendable {
    public static let shared = GroupActivitiesService()
    private init() {}
    public var availability: GroupActivitiesAvailability { .unavailable(reason: "shareplay backing service not present in the runtime") }
}
