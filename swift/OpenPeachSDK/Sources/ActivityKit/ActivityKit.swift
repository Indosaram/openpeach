// Clean-room ActivityKit shim for OpenPeachSDK (host + wasm32).
// Provides ActivityAttributes, ActivityContent, Activity, ActivityAuthorizationInfo,
// ActivityState, ActivityUIDismissalPolicy, PushType, and AlertConfiguration.

import Foundation
@_exported import UserNotifications

// MARK: - ActivityAttributes

public protocol ActivityAttributes: Codable, Sendable {
    associatedtype ContentState: Codable, Hashable, Sendable
}

// MARK: - ActivityContent

public struct ActivityContent<State: Codable & Hashable & Sendable>: Equatable, Hashable, Sendable {
    public let state: State
    public let staleDate: Date?
    public let relevanceScore: Double

    public init(state: State, staleDate: Date? = nil, relevanceScore: Double = 0.0) {
        self.state = state
        self.staleDate = staleDate
        self.relevanceScore = relevanceScore
    }
}

// MARK: - ActivityState, DismissalPolicy, PushType, AlertConfiguration, Error

public enum ActivityState: String, Codable, Equatable, Hashable, Sendable {
    case active
    case ended
    case dismissed
    case stale
    case pending
}

public struct ActivityUIDismissalPolicy: Equatable, Hashable, Sendable {
    internal enum Kind: Equatable, Hashable, Sendable {
        case `default`
        case immediate
        case after(Date)
    }

    internal let kind: Kind

    private init(kind: Kind) {
        self.kind = kind
    }

    public static let `default` = ActivityUIDismissalPolicy(kind: .default)
    public static let immediate = ActivityUIDismissalPolicy(kind: .immediate)

    public static func after(_ date: Date) -> ActivityUIDismissalPolicy {
        ActivityUIDismissalPolicy(kind: .after(date))
    }
}

public struct PushType: Equatable, Hashable, Sendable {
    internal let rawValue: String

    private init(_ rawValue: String) {
        self.rawValue = rawValue
    }

    public static let token = PushType("token")
}

public struct AlertConfiguration: Equatable, Hashable, Sendable {
    public struct AlertSound: Equatable, Hashable, Sendable {
        public let name: String?
        public static let `default` = AlertSound(name: nil)
        public static func named(_ name: String) -> AlertSound { AlertSound(name: name) }
    }

    public let title: String
    public let body: String
    public let sound: AlertSound

    public init(title: String, body: String, sound: AlertSound = .default) {
        self.title = title
        self.body = body
        self.sound = sound
    }
}

public enum ActivityAuthorizationError: Error, Equatable, Sendable {
    case denied
    case unsupported
    case visibility
    case persistenceFailure
}

// MARK: - ActivityAuthorizationInfo

public final class ActivityAuthorizationInfo: @unchecked Sendable {
    public var areActivitiesEnabled: Bool
    public var frequentPushesEnabled: Bool

    public init(areActivitiesEnabled: Bool = true, frequentPushesEnabled: Bool = false) {
        self.areActivitiesEnabled = areActivitiesEnabled
        self.frequentPushesEnabled = frequentPushesEnabled
    }

    public var activityEnablementUpdates: AsyncStream<Bool> {
        let enabled = areActivitiesEnabled
        return AsyncStream { continuation in
            continuation.yield(enabled)
            continuation.finish()
        }
    }
}

// MARK: - Live Activity Dynamic Island Presentation & Host Registry

public enum OpenPeachLiveActivityPresentation: String, Codable, Equatable, Hashable, Sendable {
    case minimal
    case compact
    case expanded
}

public struct OpenPeachLiveActivitySnapshot: Codable, Equatable, Hashable, Sendable {
    public let id: String
    public let typeKey: String
    public let state: ActivityState
    public let presentation: OpenPeachLiveActivityPresentation
    public let title: String
    public let subtitle: String?
    public let leadingIcon: String?
    public let leadingText: String?
    public let trailingText: String?
    public let accentColor: String?
    public let progress: Double?

    public init(
        id: String,
        typeKey: String,
        state: ActivityState,
        presentation: OpenPeachLiveActivityPresentation = .compact,
        title: String,
        subtitle: String? = nil,
        leadingIcon: String? = nil,
        leadingText: String? = nil,
        trailingText: String? = nil,
        accentColor: String? = nil,
        progress: Double? = nil
    ) {
        self.id = id
        self.typeKey = typeKey
        self.state = state
        self.presentation = presentation
        self.title = title
        self.subtitle = subtitle
        self.leadingIcon = leadingIcon
        self.leadingText = leadingText
        self.trailingText = trailingText
        self.accentColor = accentColor
        self.progress = progress
    }
}

public enum OpenPeachLiveActivityRegistry {
    public typealias ChangeHandler = @Sendable ([OpenPeachLiveActivitySnapshot]) -> Void

    private static let store = OpenPeachActivityStore.shared

    public static func activeSnapshots() -> [OpenPeachLiveActivitySnapshot] {
        store.lock.lock()
        defer { store.lock.unlock() }
        return store.snapshotOrder.compactMap { store.snapshotsById[$0] }
    }

    @discardableResult
    public static func observe(_ handler: @escaping ChangeHandler) -> UUID {
        let token = UUID()
        store.lock.lock()
        store.observers[token] = handler
        store.lock.unlock()
        return token
    }

    public static func removeObserver(_ token: UUID) {
        store.lock.lock()
        store.observers.removeValue(forKey: token)
        store.lock.unlock()
    }

    public static func setPresentation(_ presentation: OpenPeachLiveActivityPresentation, for id: String) {
        store.updatePresentation(id: id, presentation: presentation)
    }

    public static func reset() {
        store.lock.lock()
        store.activitiesByType.removeAll()
        store.snapshotsById.removeAll()
        store.snapshotOrder.removeAll()
        let handlers = Array(store.observers.values)
        store.lock.unlock()
        for h in handlers { h([]) }
    }
}

// MARK: - Internal Activity Store

private final class OpenPeachActivityStore: @unchecked Sendable {
    static let shared = OpenPeachActivityStore()
    let lock = NSLock()
    var activitiesByType: [String: [AnyObject]] = [:]
    var snapshotsById: [String: OpenPeachLiveActivitySnapshot] = [:]
    var snapshotOrder: [String] = []
    var observers: [UUID: OpenPeachLiveActivityRegistry.ChangeHandler] = [:]

    func publishSnapshot(_ snapshot: OpenPeachLiveActivitySnapshot) {
        lock.lock()
        if snapshotsById[snapshot.id] == nil {
            snapshotOrder.append(snapshot.id)
        }
        snapshotsById[snapshot.id] = snapshot
        let list = snapshotOrder.compactMap { snapshotsById[$0] }
        let handlers = Array(observers.values)
        lock.unlock()
        for h in handlers { h(list) }
    }

    func updatePresentation(id: String, presentation: OpenPeachLiveActivityPresentation) {
        lock.lock()
        guard let existing = snapshotsById[id] else {
            lock.unlock()
            return
        }
        snapshotsById[id] = OpenPeachLiveActivitySnapshot(
            id: existing.id,
            typeKey: existing.typeKey,
            state: existing.state,
            presentation: presentation,
            title: existing.title,
            subtitle: existing.subtitle,
            leadingIcon: existing.leadingIcon,
            leadingText: existing.leadingText,
            trailingText: existing.trailingText,
            accentColor: existing.accentColor,
            progress: existing.progress
        )
        let list = snapshotOrder.compactMap { snapshotsById[$0] }
        let handlers = Array(observers.values)
        lock.unlock()
        for h in handlers { h(list) }
    }

    func remove<Attributes: ActivityAttributes>(typeKey: String, id: String, as _: Attributes.Type) {
        lock.lock()
        activitiesByType[typeKey]?.removeAll { ($0 as? Activity<Attributes>)?.id == id }
        snapshotsById.removeValue(forKey: id)
        snapshotOrder.removeAll { $0 == id }
        let list = snapshotOrder.compactMap { snapshotsById[$0] }
        let handlers = Array(observers.values)
        lock.unlock()
        for h in handlers { h(list) }
    }
}

private func summarizeStateFields<T>(_ value: T) -> (title: String, subtitle: String?, trailing: String?, progress: Double?) {
    let mirror = Mirror(reflecting: value)
    var title: String?
    var subtitle: String?
    var trailing: String?
    var progress: Double?
    for child in mirror.children {
        guard let label = child.label?.lowercased() else { continue }
        if title == nil && (label.contains("title") || label.contains("name") || label.contains("status")) {
            title = String(describing: child.value)
        } else if subtitle == nil && (label.contains("subtitle") || label.contains("detail") || label.contains("message")) {
            subtitle = String(describing: child.value)
        } else if trailing == nil && (label.contains("eta") || label.contains("time") || label.contains("remaining") || label.contains("count")) {
            trailing = String(describing: child.value)
        } else if progress == nil && label.contains("progress") {
            if let d = child.value as? Double { progress = d }
            else if let f = child.value as? Float { progress = Double(f) }
        }
    }
    return (title ?? String(describing: type(of: value)), subtitle, trailing, progress)
}

// MARK: - Activity

public final class Activity<Attributes: ActivityAttributes>: Identifiable, @unchecked Sendable {
    public let id: String
    public let attributes: Attributes
    public private(set) var content: ActivityContent<Attributes.ContentState>
    public private(set) var activityState: ActivityState
    public private(set) var islandPresentation: OpenPeachLiveActivityPresentation = .compact
    public let pushToken: Data?

    public var contentState: Attributes.ContentState {
        content.state
    }

    private init(
        id: String = UUID().uuidString,
        attributes: Attributes,
        content: ActivityContent<Attributes.ContentState>,
        pushToken: Data? = nil
    ) {
        self.id = id
        self.attributes = attributes
        self.content = content
        self.activityState = .active
        self.pushToken = pushToken
    }

    private static var typeKey: String {
        String(reflecting: Attributes.self)
    }

    private func makeSnapshot() -> OpenPeachLiveActivitySnapshot {
        let attrInfo = summarizeStateFields(attributes)
        let stateInfo = summarizeStateFields(content.state)
        return OpenPeachLiveActivitySnapshot(
            id: id,
            typeKey: Self.typeKey,
            state: activityState,
            presentation: islandPresentation,
            title: stateInfo.title != String(describing: Attributes.ContentState.self) ? stateInfo.title : attrInfo.title,
            subtitle: stateInfo.subtitle ?? attrInfo.subtitle,
            leadingIcon: "bell.fill",
            leadingText: nil,
            trailingText: stateInfo.trailing ?? attrInfo.trailing,
            accentColor: "#FF9473",
            progress: stateInfo.progress ?? attrInfo.progress
        )
    }

    public static var activities: [Activity<Attributes>] {
        let store = OpenPeachActivityStore.shared
        store.lock.lock()
        defer { store.lock.unlock() }
        return (store.activitiesByType[typeKey] ?? []).compactMap { $0 as? Activity<Attributes> }
    }

    @discardableResult
    public static func request(
        attributes: Attributes,
        content: ActivityContent<Attributes.ContentState>,
        pushType: PushType? = nil
    ) throws -> Activity<Attributes> {
        let token = pushType == .token ? Data("openpeach-push-token".utf8) : nil
        let activity = Activity(attributes: attributes, content: content, pushToken: token)
        let store = OpenPeachActivityStore.shared
        store.lock.lock()
        store.activitiesByType[typeKey, default: []].append(activity)
        store.lock.unlock()
        store.publishSnapshot(activity.makeSnapshot())
        return activity
    }

    @discardableResult
    public static func request(
        attributes: Attributes,
        contentState: Attributes.ContentState,
        pushType: PushType? = nil
    ) throws -> Activity<Attributes> {
        try request(
            attributes: attributes,
            content: ActivityContent(state: contentState),
            pushType: pushType
        )
    }

    public func setIslandPresentation(_ presentation: OpenPeachLiveActivityPresentation) {
        let store = OpenPeachActivityStore.shared
        let snap: OpenPeachLiveActivitySnapshot? = store.lock.withLock {
            guard activityState == .active else { return nil }
            self.islandPresentation = presentation
            return makeSnapshot()
        }
        if let snap {
            store.publishSnapshot(snap)
        }
    }

    private func applyUpdateSync(_ nextContent: ActivityContent<Attributes.ContentState>) -> OpenPeachLiveActivitySnapshot? {
        let store = OpenPeachActivityStore.shared
        return store.lock.withLock {
            guard activityState == .active else { return nil }
            if let currentSnap = store.snapshotsById[id] {
                self.islandPresentation = currentSnap.presentation
            }
            self.content = nextContent
            return makeSnapshot()
        }
    }

    private func applyEndSync(
        _ nextContent: ActivityContent<Attributes.ContentState>?,
        dismissalPolicy: ActivityUIDismissalPolicy
    ) {
        let store = OpenPeachActivityStore.shared
        store.lock.withLock {
            if let nextContent {
                self.content = nextContent
            }
            self.activityState = dismissalPolicy == .immediate ? .dismissed : .ended
        }
    }

    public func update(
        _ content: ActivityContent<Attributes.ContentState>,
        alertConfiguration: AlertConfiguration? = nil
    ) async {
        _ = alertConfiguration
        if let snap = applyUpdateSync(content) {
            OpenPeachActivityStore.shared.publishSnapshot(snap)
        }
    }

    public func update(
        using contentState: Attributes.ContentState,
        alertConfiguration: AlertConfiguration? = nil
    ) async {
        _ = alertConfiguration
        let next = OpenPeachActivityStore.shared.lock.withLock {
            ActivityContent(
                state: contentState,
                staleDate: content.staleDate,
                relevanceScore: content.relevanceScore
            )
        }
        if let snap = applyUpdateSync(next) {
            OpenPeachActivityStore.shared.publishSnapshot(snap)
        }
    }

    public func end(
        _ content: ActivityContent<Attributes.ContentState>? = nil,
        dismissalPolicy: ActivityUIDismissalPolicy = .default
    ) async {
        applyEndSync(content, dismissalPolicy: dismissalPolicy)
        OpenPeachActivityStore.shared.remove(typeKey: Self.typeKey, id: self.id, as: Attributes.self)
    }

    public func end(
        using contentState: Attributes.ContentState? = nil,
        dismissalPolicy: ActivityUIDismissalPolicy = .default
    ) async {
        let wrapped = contentState.map { ActivityContent(state: $0) }
        await end(wrapped, dismissalPolicy: dismissalPolicy)
    }
}
