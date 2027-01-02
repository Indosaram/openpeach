// Clean-room LinkPresentation for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: uikit. Coverage rationale: rich link previews used by chat apps
// Key surface: LPMetadataProvider + LPLinkMetadata value types.

import Foundation
#if canImport(UIKit)
import UIKit
#endif

public final class LPLinkMetadata: NSObject, @unchecked Sendable {
    public var title: String?
    public var url: URL?
    public var originalURL: URL?
    public override init() { super.init() }
}

public enum LPError: Error, Sendable, Equatable { case metadataFetchFailed }

/// Fetching rich previews needs network + server rendering the runtime does not do, so
/// startFetchingMetadata throws `LPError.metadataFetchFailed` rather than returning empty metadata.
public final class LPLinkMetadataProvider: Sendable {
    public init() {}
    public func startFetchingMetadata(for url: URL) async throws -> LPLinkMetadata {
        throw LPError.metadataFetchFailed
    }
}
