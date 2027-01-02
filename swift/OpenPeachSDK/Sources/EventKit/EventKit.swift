// Clean-room EventKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: eventkit. Coverage rationale: calendar read/write for productivity apps
// Key surface: EKEventStore authorizationStatus -> denied; calendars -> [].

import Foundation

/// Availability is honest: "EKEventStore authorizationStatus -> denied; calendars -> []".
public enum EventKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class EventKitService: @unchecked Sendable {
    public static let shared = EventKitService()
    private init() {}
    public var availability: EventKitAvailability { .unavailable(reason: "eventkit backing service not present in the runtime") }
}
