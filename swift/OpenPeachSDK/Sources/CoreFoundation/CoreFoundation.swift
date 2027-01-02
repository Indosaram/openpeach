// CoreFoundation re-export. This file compiles only on wasm (the target is conditionalized out on
// macOS, where a Swift target named `CoreFoundation` makes the Darwin SDK's Clang `CoreFoundation`
// module - the source of `CGFloat` for the clean-room `CoreGraphics` - disappear package-wide).
// On macOS the system `CoreFoundation` resolves directly, as it does for `Security`.
#if !os(macOS)
@_exported import OpenPeachCoreFoundation
#endif
