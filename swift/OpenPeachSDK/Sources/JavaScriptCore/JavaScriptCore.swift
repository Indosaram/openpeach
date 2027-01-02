// Clean-room JavaScriptCore for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: js. Coverage rationale: JS engine embedded by hybrid and scripting apps
// Key surface: JSContext evaluateScript via bridge -> fallback throws when no engine.

import Foundation

public enum JSContextError: Error, Sendable, Equatable { case noEngine }

public final class JSValue: Sendable {
    public let raw: String
    init(_ raw: String) { self.raw = raw }
    public func toString() -> String { raw }
}

/// The runtime ships no JS engine; evaluateScript throws `JSContextError.noEngine`
/// on the unsupported path instead of silently returning nil.
public final class JSContext: @unchecked Sendable {
    public init() {}
    public func evaluateScript(_ script: String) throws -> JSValue {
        throw JSContextError.noEngine
    }
    public var exception: JSValue?
}
