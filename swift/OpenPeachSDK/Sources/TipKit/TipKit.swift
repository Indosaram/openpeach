// Clean-room TipKit for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: uikit. Coverage rationale: feature tips UI
// Key surface: Tip model + TipUIView (display state logic real).

import Foundation

public protocol Tip: Sendable {
    var title: String { get }
    var message: String? { get }
    var id: String { get }
}

/// Display-state logic is real: a tip shows until invalidated, and invalidation persists
/// for the process lifetime (no system store exists to persist across launches).
public actor TipStore {
    public static let shared = TipStore()
    private var invalidated: Set<String> = []
    public func shouldDisplay(_ tip: any Tip) -> Bool { !invalidated.contains(tip.id) }
    public func invalidate(_ tip: any Tip) { invalidated.insert(tip.id) }
}
