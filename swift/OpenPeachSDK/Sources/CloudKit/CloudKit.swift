// Clean-room CloudKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: cloudkit. Coverage rationale: iCloud sync used by notes, tasks and database-backed apps
// Key surface: CKContainer.accountStatus -> noAccount (no iCloud).

import Foundation

/// Availability is honest: "CKContainer.accountStatus -> noAccount (no iCloud)".
public enum CloudKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CloudKitService: @unchecked Sendable {
    public static let shared = CloudKitService()
    private init() {}
    public var availability: CloudKitAvailability { .unavailable(reason: "cloudkit backing service not present in the runtime") }
}
