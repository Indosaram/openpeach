// Clean-room Accounts for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: store. Coverage rationale: system account store used by social/login integrations
// Key surface: ACAccountStore accounts -> empty (no system accounts).

import Foundation

/// Availability is honest: "ACAccountStore accounts -> empty (no system accounts)".
public enum AccountsAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class AccountsService: @unchecked Sendable {
    public static let shared = AccountsService()
    private init() {}
    public var availability: AccountsAvailability { .unavailable(reason: "store backing service not present in the runtime") }
}
public final class ACAccount: NSObject, Sendable { public override init() { super.init() } }
public extension AccountsService {
    /// No system account store exists, so there are no accounts to enumerate.
    var accounts: [ACAccount] { [] }
}