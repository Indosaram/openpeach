// Clean-room CoreNFC for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: nfc. Coverage rationale: NFC tag reading for transit and retail apps
// Key surface: NFCReaderSession.readingAvailable -> false.

import Foundation

/// Availability is honest: "NFCReaderSession.readingAvailable -> false".
public enum CoreNFCAvailability: Sendable, Equatable {
    case available, unavailable(reason: String)
    public var isAvailable: Bool { if case .available = self { return true }; return false }
}

public final class CoreNFCService: @unchecked Sendable {
    public static let shared = CoreNFCService()
    private init() {}
    public var availability: CoreNFCAvailability { .unavailable(reason: "nfc backing service not present in the runtime") }
}
