// Clean-room `os` module shim for OpenPeachSDK (wasm32 + macOS host bridge).
// On WASI, re-exports OSLog (`Logger`, `OSLog`, `OSLogType`, `OSLogPrivacy`,
// `OSLogMessage`, `OSAllocatedUnfairLock`, `os_log`) so app code using `import os`
// compiles cleanly. On macOS host, bridges Darwin's system `os` Clang module.

#if os(macOS)
@_exported import osHostBridge
#else
@_exported import OSLog

public typealias os_log_t = OSLog
public typealias os_log_type_t = OSLogType
#endif
