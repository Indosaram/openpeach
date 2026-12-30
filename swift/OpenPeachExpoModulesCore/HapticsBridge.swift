import Foundation
#if canImport(Dispatch)
import Dispatch
#endif
import ExpoModulesCore

private func duplicateCString(_ string: String) -> UnsafeMutablePointer<CChar> {
  let utf8 = Array(string.utf8CString)
  let ptr = UnsafeMutablePointer<CChar>.allocate(capacity: utf8.count)
  utf8.withUnsafeBufferPointer { buf in
    if let base = buf.baseAddress {
      ptr.initialize(from: base, count: utf8.count)
    }
  }
  return ptr
}

/// Singleton bridge wrapping the real compiled upstream `HapticsModule`
/// from `external-apps/expo-upstream/packages/expo-haptics/ios/HapticsModule.swift`.
private final class HapticsBridgeState: @unchecked Sendable {
  static let shared = HapticsBridgeState()

  let module = HapticsModule()
  private let lock = NSLock()
  private var cachedNamePtr: UnsafeMutablePointer<CChar>?
  private var cachedEventsPtr: UnsafeMutablePointer<CChar>?

  func moduleNameCString() -> UnsafePointer<CChar>? {
    lock.lock()
    defer { lock.unlock() }
    if let existing = cachedNamePtr {
      return UnsafePointer(existing)
    }
    let name = module.definition().name
    let duplicated = duplicateCString(name)
    cachedNamePtr = duplicated
    return UnsafePointer(duplicated)
  }

  func eventsJSONCString() -> UnsafePointer<CChar>? {
    lock.lock()
    defer { lock.unlock() }
    if let previous = cachedEventsPtr {
      previous.deallocate()
      cachedEventsPtr = nil
    }
    let json = OpenPeachHapticsRecorder.shared.eventsJSON()
    let duplicated = duplicateCString(json)
    cachedEventsPtr = duplicated
    return UnsafePointer(duplicated)
  }
}

private final class CompletionBox: @unchecked Sendable {
  private let lock = NSLock()
  private var finished = false

  var isFinished: Bool {
    lock.lock()
    defer { lock.unlock() }
    return finished
  }

  func markFinished() {
    lock.lock()
    finished = true
    lock.unlock()
  }
}

/// Runs an `@MainActor` async closure to completion synchronously without deadlocking
/// when called from either the main thread (Bun's JS thread) or a background thread.
private func runMainActorSync(_ operation: @escaping @MainActor @Sendable () async -> Void) {
  if Thread.isMainThread {
    let box = CompletionBox()
    Task { @MainActor in
      await operation()
      box.markFinished()
    }
    while !box.isFinished {
      RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.001))
    }
  } else {
    let semaphore = DispatchSemaphore(value: 0)
    Task { @MainActor in
      await operation()
      semaphore.signal()
    }
    semaphore.wait()
  }
}

@_cdecl("openpeach_expo_haptics_module_name")
public func openpeach_expo_haptics_module_name() -> UnsafePointer<CChar>? {
  HapticsBridgeState.shared.moduleNameCString()
}

@_cdecl("openpeach_expo_haptics_notification_async")
public func openpeach_expo_haptics_notification_async(
  _ typePtr: UnsafePointer<CChar>?
) -> Int32 {
  guard let typePtr = typePtr else { return -1 }
  let raw = String(cString: typePtr)
  guard let notificationType = HapticsModule.NotificationType(rawValue: raw) else {
    return -1
  }
  let mod = HapticsBridgeState.shared.module
  runMainActorSync {
    await mod.notificationAsync(notificationType: notificationType)
  }
  return 0
}

@_cdecl("openpeach_expo_haptics_impact_async")
public func openpeach_expo_haptics_impact_async(
  _ stylePtr: UnsafePointer<CChar>?
) -> Int32 {
  guard let stylePtr = stylePtr else { return -1 }
  let raw = String(cString: stylePtr)
  guard let style = HapticsModule.ImpactStyle(rawValue: raw) else {
    return -1
  }
  let mod = HapticsBridgeState.shared.module
  runMainActorSync {
    await mod.impactAsync(style: style)
  }
  return 0
}

@_cdecl("openpeach_expo_haptics_selection_async")
public func openpeach_expo_haptics_selection_async() -> Int32 {
  let mod = HapticsBridgeState.shared.module
  runMainActorSync {
    await mod.selectionAsync()
  }
  return 0
}

@_cdecl("openpeach_expo_haptics_event_count")
public func openpeach_expo_haptics_event_count() -> Int32 {
  Int32(OpenPeachHapticsRecorder.shared.count())
}

@_cdecl("openpeach_expo_haptics_events_json")
public func openpeach_expo_haptics_events_json() -> UnsafePointer<CChar>? {
  HapticsBridgeState.shared.eventsJSONCString()
}

@_cdecl("openpeach_expo_haptics_reset")
public func openpeach_expo_haptics_reset() -> Int32 {
  OpenPeachHapticsRecorder.shared.reset()
  return 0
}
