// CFNetwork re-export. This file compiles only on wasm (the target is conditionalized out on
// macOS, where a Swift target named `CFNetwork` shadows the Darwin SDK module `Foundation`
// re-exports via `CoreServices`). On macOS the system `CFNetwork` resolves directly.
#if !os(macOS)
@_exported import OpenPeachCFNetwork
#endif
