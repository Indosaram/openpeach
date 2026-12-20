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

public enum ActivityState: String, Equatable, Hashable, Sendable {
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

// MARK: - Internal Activity Store

private final class OpenPeachActivityStore: @unchecked Sendable {
    static let shared = OpenPeachActivityStore()
    let lock = NSLock()
    var activitiesByType: [String: [AnyObject]] = [:]

    func remove<Attributes: ActivityAttributes>(typeKey: String, id: String, as _: Attributes.Type) {
        lock.lock()
        defer { lock.unlock() }
        activitiesByType[typeKey]?.removeAll { ($0 as? Activity<Attributes>)?.id == id }
    }
}

// MARK: - Activity

public final class Activity<Attributes: ActivityAttributes>: Identifiable, @unchecked Sendable {
    public let id: String
    public let attributes: Attributes
    public private(set) var content: ActivityContent<Attributes.ContentState>
    public private(set) var activityState: ActivityState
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

    public func update(
        _ content: ActivityContent<Attributes.ContentState>,
        alertConfiguration: AlertConfiguration? = nil
    ) async {
        self.content = content
    }

    public func update(
        using contentState: Attributes.ContentState,
        alertConfiguration: AlertConfiguration? = nil
    ) async {
        self.content = ActivityContent(
            state: contentState,
            staleDate: content.staleDate,
            relevanceScore: content.relevanceScore
        )
    }

    public func end(
        _ content: ActivityContent<Attributes.ContentState>? = nil,
        dismissalPolicy: ActivityUIDismissalPolicy = .default
    ) async {
        if let content {
            self.content = content
        }
        self.activityState = dismissalPolicy == .immediate ? .dismissed : .ended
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
