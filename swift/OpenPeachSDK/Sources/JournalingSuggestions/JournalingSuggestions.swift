// Clean-room JournalingSuggestions for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: journal. Coverage rationale: journal suggestion data for journaling apps
// Key surface: JournalingSuggestionsPicker -> unavailable.

import Foundation

/// Availability is honest: "JournalingSuggestionsPicker -> unavailable".
public enum JournalingSuggestionsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class JournalingSuggestionsService: @unchecked Sendable {
    public static let shared = JournalingSuggestionsService()
    private init() {}
    public var availability: JournalingSuggestionsAvailability { .unavailable(reason: "journal backing service not present in the runtime") }
}
