// Clean-room ManagedSettings for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: screentime. Coverage rationale: managed settings enforcement for parental apps
// Key surface: ManagedSettingsStore -> no shields.

import Foundation

/// Availability is honest: "ManagedSettingsStore -> no shields".
public enum ManagedSettingsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class ManagedSettingsService: @unchecked Sendable {
    public static let shared = ManagedSettingsService()
    private init() {}
    public var availability: ManagedSettingsAvailability { .unavailable(reason: "screentime backing service not present in the runtime") }
}
