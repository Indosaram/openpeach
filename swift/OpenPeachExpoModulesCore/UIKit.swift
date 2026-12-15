import Foundation
@_exported import Dispatch

/// Recorded haptic feedback invocation captured from real UIKit feedback generators.
public struct OpenPeachHapticEvent: Sendable {
  public let kind: String
  public let style: String
  public let prepared: Bool
  public let timestampMs: Int64

  public init(kind: String, style: String, prepared: Bool, timestampMs: Int64) {
    self.kind = kind
    self.style = style
    self.prepared = prepared
    self.timestampMs = timestampMs
  }
}

/// Thread-safe recorder for clean-room UIKit haptic feedback generator calls.
public final class OpenPeachHapticsRecorder: @unchecked Sendable {
  public static let shared = OpenPeachHapticsRecorder()

  private let lock = NSLock()
  private var events: [OpenPeachHapticEvent] = []

  private init() {}

  public func record(kind: String, style: String, prepared: Bool) {
    let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
    let event = OpenPeachHapticEvent(
      kind: kind,
      style: style,
      prepared: prepared,
      timestampMs: nowMs
    )
    lock.lock()
    events.append(event)
    lock.unlock()
  }

  public func count() -> Int {
    lock.lock()
    defer { lock.unlock() }
    return events.count
  }

  public func snapshot() -> [OpenPeachHapticEvent] {
    lock.lock()
    defer { lock.unlock() }
    return events
  }

  public func eventsJSON() -> String {
    let items = snapshot()
    let dictArray: [[String: Any]] = items.map { event in
      [
        "kind": event.kind,
        "style": event.style,
        "prepared": event.prepared,
        "timestampMs": event.timestampMs,
      ]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: dictArray, options: []),
          let str = String(data: data, encoding: .utf8) else {
      return "[]"
    }
    return str
  }

  public func reset() {
    lock.lock()
    events.removeAll()
    lock.unlock()
  }
}

// MARK: - Clean-room UIKit Feedback Generators

@MainActor
open class UIFeedbackGenerator {
  internal var isPrepared: Bool = false

  public init() {}

  open func prepare() {
    isPrepared = true
  }
}

@MainActor
open class UINotificationFeedbackGenerator: UIFeedbackGenerator {
  public enum FeedbackType: Int, Sendable {
    case success = 0
    case warning = 1
    case error = 2

    public var label: String {
      switch self {
      case .success: return "success"
      case .warning: return "warning"
      case .error: return "error"
      }
    }
  }

  public override init() {
    super.init()
  }

  open func notificationOccurred(_ notificationType: FeedbackType) {
    OpenPeachHapticsRecorder.shared.record(
      kind: "notification",
      style: notificationType.label,
      prepared: isPrepared
    )
  }
}

@MainActor
open class UIImpactFeedbackGenerator: UIFeedbackGenerator {
  public enum FeedbackStyle: Int, Sendable {
    case light = 0
    case medium = 1
    case heavy = 2
    case soft = 3
    case rigid = 4

    public var label: String {
      switch self {
      case .light: return "light"
      case .medium: return "medium"
      case .heavy: return "heavy"
      case .soft: return "soft"
      case .rigid: return "rigid"
      }
    }
  }

  public let style: FeedbackStyle

  public init(style: FeedbackStyle) {
    self.style = style
    super.init()
  }

  open func impactOccurred() {
    OpenPeachHapticsRecorder.shared.record(
      kind: "impact",
      style: style.label,
      prepared: isPrepared
    )
  }

  open func impactOccurred(intensity: Double) {
    OpenPeachHapticsRecorder.shared.record(
      kind: "impact",
      style: "\(style.label):\(intensity)",
      prepared: isPrepared
    )
  }
}

@MainActor
open class UISelectionFeedbackGenerator: UIFeedbackGenerator {
  public override init() {
    super.init()
  }

  open func selectionChanged() {
    OpenPeachHapticsRecorder.shared.record(
      kind: "selection",
      style: "selection",
      prepared: isPrepared
    )
  }
}
