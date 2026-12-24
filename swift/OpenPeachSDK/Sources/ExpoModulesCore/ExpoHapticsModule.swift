import Foundation
internal import OpenPeachCommit

/// Recorded haptic feedback invocation captured from `HapticsModule` on wasm32 or host tests.
public struct OpenPeachHapticEvent: Equatable, Sendable {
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

/// Main-actor recorder for wasm32-native haptic feedback invocations.
@MainActor
public final class OpenPeachHapticsRecorder {
    public static let shared = OpenPeachHapticsRecorder()

    private var events: [OpenPeachHapticEvent] = []

    public init() {}

    public func record(kind: String, style: String, prepared: Bool) {
        let hostSeconds = op_clock_now()
        let timestampMs = Int64(hostSeconds * 1000.0)
        events.append(OpenPeachHapticEvent(
            kind: kind,
            style: style,
            prepared: prepared,
            timestampMs: timestampMs
        ))
    }

    public func count() -> Int {
        events.count
    }

    public func snapshot() -> [OpenPeachHapticEvent] {
        events
    }

    public func eventsJSON() -> String {
        let parts = events.map { event -> String in
            let kind = _escapeJSONString(event.kind)
            let style = _escapeJSONString(event.style)
            let prepared = event.prepared ? "true" : "false"
            return "{\"kind\":\"\(kind)\",\"style\":\"\(style)\",\"prepared\":\(prepared),\"timestampMs\":\(event.timestampMs)}"
        }
        return "[\(parts.joined(separator: ","))]"
    }

    public func reset() {
        events.removeAll()
    }
}

private func _escapeJSONString(_ value: String) -> String {
    var out = ""
    out.reserveCapacity(value.count)
    for scalar in value.unicodeScalars {
        switch scalar {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\n": out += "\\n"
        case "\r": out += "\\r"
        case "\t": out += "\\t"
        default: out.unicodeScalars.append(scalar)
        }
    }
    return out
}

// MARK: - Wasm32-native HapticsModule

/// Clean-room wasm32-native `ExpoHaptics` module implementing `impactAsync`,
/// `notificationAsync`, and `selectionAsync`.
@MainActor
public final class HapticsModule: Module {
    public enum NotificationType: String, Enumerable, Sendable, CaseIterable {
        case success
        case warning
        case error
    }

    public enum ImpactStyle: String, Enumerable, Sendable, CaseIterable {
        case light
        case medium
        case heavy
        case soft
        case rigid
    }

    public let recorder: OpenPeachHapticsRecorder

    public required init() {
        self.recorder = .shared
        super.init()
    }

    public required init(appContext: AppContext) {
        self.recorder = .shared
        super.init(appContext: appContext)
    }

    public init(recorder: OpenPeachHapticsRecorder, appContext: AppContext? = nil) {
        self.recorder = recorder
        if let appContext {
            super.init(appContext: appContext)
        } else {
            super.init()
        }
    }

    public override func definition() -> ModuleDefinition {
        ModuleDefinition {
            Name("ExpoHaptics")

            Enum(NotificationType.self)
            Enum(ImpactStyle.self)

            AsyncFunction("notificationAsync") { (type: NotificationType) async in
                await self.notificationAsync(notificationType: type)
            }

            AsyncFunction("impactAsync") { (style: ImpactStyle) async in
                await self.impactAsync(style: style)
            }

            AsyncFunction("selectionAsync") { () async in
                await self.selectionAsync()
            }
        }
    }

    public func notificationAsync(notificationType: NotificationType) async {
        recorder.record(kind: "notification", style: notificationType.rawValue, prepared: true)
    }

    public func impactAsync(style: ImpactStyle) async {
        recorder.record(kind: "impact", style: style.rawValue, prepared: true)
    }

    public func selectionAsync() async {
        recorder.record(kind: "selection", style: "selection", prepared: true)
    }
}
