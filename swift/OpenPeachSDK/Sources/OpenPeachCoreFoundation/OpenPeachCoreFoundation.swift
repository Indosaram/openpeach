// Clean-room CoreFoundation implementation for OpenPeachSDK (host + wasm32).
// Named `OpenPeachCoreFoundation` (like `OpenPeachFoundation`/`OpenPeachSecurity`) because a Swift
// source target named `CoreFoundation` makes the Darwin SDK's Clang `CoreFoundation` module
// disappear package-wide on a macOS host: that module supplies `CGFloat` to the clean-room
// `CoreGraphics`, and it is what `Foundation` re-exports, so the named target both shadows it and
// cycles with `Foundation`. This target provides the CF surface on every platform; on wasm the
// `CoreFoundation` module re-exports it.

import Foundation

/// CF type-erased reference. On Darwin the toll-free-bridged NS types already satisfy any API
/// expecting a CF pointer; this named reference gives clean-room call sites a concrete handle
/// without re-declaring the Darwin `CGFloat`-providing Clang module.
public struct CFTypeRefBox: Sendable {
    public let value: (any Sendable)?
    public init(_ value: (any Sendable)? = nil) { self.value = value }
}

public typealias CFTypeRef = CFTypeRefBox
public typealias CFAllocatorRef = CFTypeRefBox

public func CFRelease(_ cf: CFTypeRef?) {}
public func CFRetain(_ cf: CFTypeRef?) -> CFTypeRef? { cf }
