// Clean-room AppMigrationKit for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: mdm. Coverage rationale: data migration assistant used by device-transfer flows
// Key surface: AppMigrationController -> no migration pending.

import Foundation

/// Availability is honest: "AppMigrationController -> no migration pending".
public enum AppMigrationKitAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AppMigrationKitService: @unchecked Sendable {
    public static let shared = AppMigrationKitService()
    private init() {}
    public var availability: AppMigrationKitAvailability { .unavailable(reason: "mdm backing service not present in the runtime") }
}
