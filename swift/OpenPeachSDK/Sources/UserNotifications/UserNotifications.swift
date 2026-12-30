import Foundation
import OpenPeachFoundation

// MARK: - Authorization & Settings

public struct UNAuthorizationOptions: OptionSet, Hashable, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let badge = UNAuthorizationOptions(rawValue: 1 << 0)
    public static let sound = UNAuthorizationOptions(rawValue: 1 << 1)
    public static let alert = UNAuthorizationOptions(rawValue: 1 << 2)
    public static let carPlay = UNAuthorizationOptions(rawValue: 1 << 3)
    public static let criticalAlert = UNAuthorizationOptions(rawValue: 1 << 4)
    public static let providesAppNotificationSettings = UNAuthorizationOptions(rawValue: 1 << 5)
    public static let provisional = UNAuthorizationOptions(rawValue: 1 << 6)
}

public enum UNAuthorizationStatus: Int, Sendable { case notDetermined = 0, denied, authorized, provisional, ephemeral }
public enum UNNotificationSetting: Int, Sendable { case notSupported = 0, disabled, enabled }
public enum UNAlertStyle: Int, Sendable { case none = 0, banner, alert }
public enum UNNotificationInterruptionLevel: UInt, Sendable { case passive = 0, active, timeSensitive, critical }

public final class UNNotificationSettings: NSObject, @unchecked Sendable {
    public let authorizationStatus: UNAuthorizationStatus
    public let alertSetting: UNNotificationSetting
    public let badgeSetting: UNNotificationSetting
    public let soundSetting: UNNotificationSetting
    public let lockScreenSetting: UNNotificationSetting
    public let notificationCenterSetting: UNNotificationSetting
    public let alertStyle: UNAlertStyle

    public convenience init(authorizationStatus: UNAuthorizationStatus = .authorized) {
        self.init(authorizationStatus, [.alert, .badge, .sound])
    }

    init(_ status: UNAuthorizationStatus, _ options: UNAuthorizationOptions) {
        func setting(_ option: UNAuthorizationOptions) -> UNNotificationSetting {
            status == .notDetermined || !options.contains(option) ? .notSupported : status == .denied ? .disabled : .enabled
        }
        authorizationStatus = status
        (alertSetting, badgeSetting, soundSetting) = (setting(.alert), setting(.badge), setting(.sound))
        (lockScreenSetting, notificationCenterSetting) = (setting(.alert), setting(.alert))
        alertStyle = setting(.alert) == .enabled ? .banner : .none
        super.init()
    }
}

public struct UNNotificationPresentationOptions: OptionSet, Hashable, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let badge = UNNotificationPresentationOptions(rawValue: 1 << 0)
    public static let sound = UNNotificationPresentationOptions(rawValue: 1 << 1)
    public static let list = UNNotificationPresentationOptions(rawValue: 1 << 3)
    public static let banner = UNNotificationPresentationOptions(rawValue: 1 << 4)
}

// MARK: - Content

public final class UNNotificationSound: NSObject, @unchecked Sendable {
    public static let `default` = UNNotificationSound(name: nil)
    let name: String?
    init(name: String?) {
        self.name = name
        super.init()
    }
    public convenience init(named name: UNNotificationSoundName) { self.init(name: name.rawValue) }
}

public struct UNNotificationSoundName: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
}

public final class UNNotificationAttachment: NSObject, @unchecked Sendable {
    public let identifier: String
    public let url: URL
    public init(identifier: String, url URL: URL, options: [AnyHashable: Any]? = nil) throws {
        guard FileManager.default.fileExists(atPath: URL.path) else { throw UNError(code: .attachmentInvalidURL) }
        (self.identifier, url) = (identifier.isEmpty ? UUID().uuidString : identifier, URL)
        super.init()
    }
}

/// The codes are UNError.h's.
public struct UNError: Error, Hashable, Sendable, CustomNSError {
    public enum Code: Int, Sendable {
        case notificationsNotAllowed = 1
        case attachmentInvalidURL = 100
        case notificationInvalidNoDate = 1400
        case notificationInvalidNoContent = 1401
    }
    public let code: Code
    public init(code: Code) { self.code = code }
    public static var errorDomain: String { "UNErrorDomain" }
    public var errorCode: Int { code.rawValue }
}

open class UNNotificationContent: NSObject, NSCopying, NSMutableCopying, @unchecked Sendable {
    public internal(set) var title: String = ""
    public internal(set) var subtitle: String = ""
    public internal(set) var body: String = ""
    public internal(set) var badge: NSNumber? = nil
    public internal(set) var sound: UNNotificationSound? = nil
    public internal(set) var userInfo: [AnyHashable: Any] = [:]
    public internal(set) var threadIdentifier: String = ""
    public internal(set) var categoryIdentifier: String = ""
    public internal(set) var launchImageName: String = ""
    public internal(set) var targetContentIdentifier: String? = nil
    public internal(set) var interruptionLevel: UNNotificationInterruptionLevel = .active
    public internal(set) var relevanceScore: Double = 0
    public internal(set) var attachments: [UNNotificationAttachment] = []

    public override init() { super.init() }

    func take(_ other: UNNotificationContent) {
        title = other.title
        subtitle = other.subtitle
        body = other.body
        badge = other.badge
        sound = other.sound
        userInfo = other.userInfo
        threadIdentifier = other.threadIdentifier
        categoryIdentifier = other.categoryIdentifier
        launchImageName = other.launchImageName
        targetContentIdentifier = other.targetContentIdentifier
        interruptionLevel = other.interruptionLevel
        relevanceScore = other.relevanceScore
        attachments = other.attachments
    }

    /// An unchangeable copy, also of mutable content.
    open func copy(with zone: NSZone? = nil) -> Any {
        let copy = UNNotificationContent()
        copy.take(self)
        return copy
    }
    open func mutableCopy(with zone: NSZone? = nil) -> Any {
        let copy = UNMutableNotificationContent()
        copy.take(self)
        return copy
    }
}

public final class UNMutableNotificationContent: UNNotificationContent, @unchecked Sendable {
    public override var title: String {
        get { super.title }
        set { super.title = newValue }
    }
    public override var subtitle: String {
        get { super.subtitle }
        set { super.subtitle = newValue }
    }
    public override var body: String {
        get { super.body }
        set { super.body = newValue }
    }
    public override var badge: NSNumber? {
        get { super.badge }
        set { super.badge = newValue }
    }
    public override var sound: UNNotificationSound? {
        get { super.sound }
        set { super.sound = newValue }
    }
    public override var userInfo: [AnyHashable: Any] {
        get { super.userInfo }
        set { super.userInfo = newValue }
    }
    public override var threadIdentifier: String {
        get { super.threadIdentifier }
        set { super.threadIdentifier = newValue }
    }
    public override var categoryIdentifier: String {
        get { super.categoryIdentifier }
        set { super.categoryIdentifier = newValue }
    }
    public override var launchImageName: String {
        get { super.launchImageName }
        set { super.launchImageName = newValue }
    }
    public override var targetContentIdentifier: String? {
        get { super.targetContentIdentifier }
        set { super.targetContentIdentifier = newValue }
    }
    public override var interruptionLevel: UNNotificationInterruptionLevel {
        get { super.interruptionLevel }
        set { super.interruptionLevel = newValue }
    }
    public override var relevanceScore: Double {
        get { super.relevanceScore }
        set { super.relevanceScore = newValue }
    }
    public override var attachments: [UNNotificationAttachment] {
        get { super.attachments }
        set { super.attachments = newValue }
    }
}

// MARK: - Triggers and requests

open class UNNotificationTrigger: NSObject, @unchecked Sendable {
    public let repeats: Bool
    public init(repeats: Bool) {
        self.repeats = repeats
        super.init()
    }
    /// Seconds from `now` until it next fires.
    func delay(from now: Date) -> TimeInterval? { nil }
}

public final class UNTimeIntervalNotificationTrigger: UNNotificationTrigger, @unchecked Sendable {
    public let timeInterval: TimeInterval
    public init(timeInterval: TimeInterval, repeats: Bool) {
        precondition(timeInterval > 0, "time interval must be greater than 0")
        precondition(!repeats || timeInterval >= 60, "time interval must be at least 60 if repeating")
        self.timeInterval = timeInterval
        super.init(repeats: repeats)
    }
    public func nextTriggerDate() -> Date? { Date(timeIntervalSinceNow: timeInterval) }
    override func delay(from now: Date) -> TimeInterval? { timeInterval }
}

public final class UNCalendarNotificationTrigger: UNNotificationTrigger, @unchecked Sendable {
    public let dateComponents: DateComponents
    public init(dateMatching dateComponents: DateComponents, repeats: Bool) {
        self.dateComponents = dateComponents
        super.init(repeats: repeats)
    }
    public func nextTriggerDate() -> Date? { next(after: Date()) }
    private func next(after now: Date) -> Date? {
        (dateComponents.calendar ?? .current).nextDate(after: now, matching: dateComponents, matchingPolicy: .nextTime)
    }
    override func delay(from now: Date) -> TimeInterval? { next(after: now)?.timeIntervalSince(now) }
}

public final class UNNotificationRequest: NSObject, @unchecked Sendable {
    public let identifier: String
    public let content: UNNotificationContent
    public let trigger: UNNotificationTrigger?

    public init(identifier: String, content: UNNotificationContent, trigger: UNNotificationTrigger?) {
        self.identifier = identifier
        self.content = content.copy() as! UNNotificationContent
        self.trigger = trigger
        super.init()
    }
}

public final class UNNotification: NSObject, @unchecked Sendable {
    public let date: Date
    public let request: UNNotificationRequest

    public init(date: Date = Date(), request: UNNotificationRequest) {
        self.date = date
        self.request = request
        super.init()
    }
}

// MARK: - Actions and categories

public let UNNotificationDefaultActionIdentifier = "com.apple.UNNotificationDefaultActionIdentifier"
public let UNNotificationDismissActionIdentifier = "com.apple.UNNotificationDismissActionIdentifier"

public struct UNNotificationActionOptions: OptionSet, Hashable, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let authenticationRequired = UNNotificationActionOptions(rawValue: 1 << 0)
    public static let destructive = UNNotificationActionOptions(rawValue: 1 << 1)
    public static let foreground = UNNotificationActionOptions(rawValue: 1 << 2)
}

public final class UNNotificationActionIcon: NSObject, @unchecked Sendable {
    let systemImageName: String?
    let templateImageName: String?
    public init(systemImageName: String) {
        (self.systemImageName, templateImageName) = (systemImageName, nil)
        super.init()
    }
    public init(templateImageName: String) {
        (systemImageName, self.templateImageName) = (nil, templateImageName)
        super.init()
    }
}

open class UNNotificationAction: NSObject, @unchecked Sendable {
    public let identifier: String
    public let title: String
    public let options: UNNotificationActionOptions
    public let icon: UNNotificationActionIcon?

    public init(
        identifier: String, title: String, options: UNNotificationActionOptions = [], icon: UNNotificationActionIcon? = nil
    ) {
        (self.identifier, self.title, self.options, self.icon) = (identifier, title, options, icon)
        super.init()
    }
}

public final class UNTextInputNotificationAction: UNNotificationAction, @unchecked Sendable {
    public let textInputButtonTitle: String
    public let textInputPlaceholder: String

    public init(
        identifier: String, title: String, options: UNNotificationActionOptions = [], icon: UNNotificationActionIcon? = nil,
        textInputButtonTitle: String, textInputPlaceholder: String
    ) {
        (self.textInputButtonTitle, self.textInputPlaceholder) = (textInputButtonTitle, textInputPlaceholder)
        super.init(identifier: identifier, title: title, options: options, icon: icon)
    }
}

public struct UNNotificationCategoryOptions: OptionSet, Hashable, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let customDismissAction = UNNotificationCategoryOptions(rawValue: 1 << 0)
    public static let allowInCarPlay = UNNotificationCategoryOptions(rawValue: 1 << 1)
    public static let hiddenPreviewsShowTitle = UNNotificationCategoryOptions(rawValue: 1 << 2)
    public static let hiddenPreviewsShowSubtitle = UNNotificationCategoryOptions(rawValue: 1 << 3)
}

public final class UNNotificationCategory: NSObject, @unchecked Sendable {
    public let identifier: String
    public let actions: [UNNotificationAction]
    public let intentIdentifiers: [String]
    public let hiddenPreviewsBodyPlaceholder: String
    public let categorySummaryFormat: String
    public let options: UNNotificationCategoryOptions

    public init(
        identifier: String, actions: [UNNotificationAction], intentIdentifiers: [String], hiddenPreviewsBodyPlaceholder: String = "",
        categorySummaryFormat: String = "", options: UNNotificationCategoryOptions = []
    ) {
        (self.identifier, self.actions, self.intentIdentifiers) = (identifier, actions, intentIdentifiers)
        self.hiddenPreviewsBodyPlaceholder = hiddenPreviewsBodyPlaceholder
        (self.categorySummaryFormat, self.options) = (categorySummaryFormat, options)
        super.init()
    }

    // Categories are kept in a set, one per identifier and content.
    private var key: [AnyHashable] {
        [identifier, actions.map(\.identifier), actions.map(\.title), actions.map(\.options), intentIdentifiers,
         hiddenPreviewsBodyPlaceholder, categorySummaryFormat, options]
    }
    public override func isEqual(_ object: Any?) -> Bool { (object as? UNNotificationCategory)?.key == key }
    public override var hash: Int { identifier.hashValue }
}

open class UNNotificationResponse: NSObject, @unchecked Sendable {
    public let notification: UNNotification
    public let actionIdentifier: String

    public init(notification: UNNotification, actionIdentifier: String = UNNotificationDefaultActionIdentifier) {
        self.notification = notification
        self.actionIdentifier = actionIdentifier
        super.init()
    }
}

public final class UNTextInputNotificationResponse: UNNotificationResponse, @unchecked Sendable {
    public let userText: String
    init(notification: UNNotification, actionIdentifier: String, userText: String) {
        self.userText = userText
        super.init(notification: notification, actionIdentifier: actionIdentifier)
    }
}

/// Changes a push before it is shown. No push reaches a preview, so nothing calls it by itself.
open class UNNotificationServiceExtension: NSObject {
    public override init() { super.init() }
    open func didReceive(
        _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) { contentHandler(request.content) }
    open func serviceExtensionTimeWillExpire() {}
}

// MARK: - Delegate & Center

/// The methods are optional in Apple's; an app writes one with a completion handler or its async twin.
public protocol UNUserNotificationCenterDelegate: AnyObject {
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void)
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void)
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async
    func userNotificationCenter(_ center: UNUserNotificationCenter, openSettingsFor notification: UNNotification?)
}

private struct Unchecked<Value>: @unchecked Sendable { let value: Value }

public extension UNUserNotificationCenterDelegate {
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let me = Unchecked(value: (self, completionHandler))
        Task { me.value.1(await me.value.0.userNotificationCenter(center, willPresent: notification)) }
    }
    /// Without a delegate method the system shows nothing while the app is in front.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions { [] }
    func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let me = Unchecked(value: (self, completionHandler))
        Task {
            await me.value.0.userNotificationCenter(center, didReceive: response)
            me.value.1()
        }
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {}
    func userNotificationCenter(_ center: UNUserNotificationCenter, openSettingsFor notification: UNNotification?) {}
}

/// Schedules and delivers local notifications while the app runs. There is no Home Screen to show a
/// banner on, so what is delivered can be asked for but is not drawn; permission is given without asking.
public final class UNUserNotificationCenter: NSObject, @unchecked Sendable {
    private static let shared = UNUserNotificationCenter()

    public weak var delegate: (any UNUserNotificationCenterDelegate)?
    public private(set) var pendingRequests: [UNNotificationRequest] = []
    public private(set) var authorizationStatus: UNAuthorizationStatus = .authorized
    public private(set) var _badgeCount = 0
    private var options: UNAuthorizationOptions = [.alert, .badge, .sound]
    private var delivered: [UNNotification] = []
    private var categories: Set<UNNotificationCategory> = []
    private var timers: [String: OpenPeachRunLoop.Timer] = [:]
    private var isInFront = true
    private var observers: [any NSObjectProtocol] = []

    private override init() {
        super.init()
        // UIKit's names, so that an extension without UIKit can use this framework.
        for (name, front) in [("UIApplicationDidBecomeActiveNotification", true), ("UIApplicationWillResignActiveNotification", false)] {
            observers.append(NotificationCenter.default.addObserver(forName: Notification.Name(name), object: nil, queue: nil) { [weak self] _ in
                self?.isInFront = front
            })
        }
    }

    public static func current() -> UNUserNotificationCenter { shared }
    public var supportsContentExtensions: Bool { false }

    public func requestAuthorization(
        options: UNAuthorizationOptions = [], completionHandler: @escaping @Sendable (Bool, (any Error)?) -> Void
    ) {
        allow(options)
        OpenPeachRunLoop.main.perform { completionHandler(true, nil) }
    }
    public func requestAuthorization(options: UNAuthorizationOptions = []) async throws -> Bool {
        allow(options)
        return true
    }
    private func allow(_ options: UNAuthorizationOptions) {
        authorizationStatus = .authorized
        self.options = options
    }

    public func getNotificationSettings(completionHandler: @escaping @Sendable (UNNotificationSettings) -> Void) {
        let settings = UNNotificationSettings(authorizationStatus, options)
        OpenPeachRunLoop.main.perform { completionHandler(settings) }
    }
    public func notificationSettings(completionHandler: @escaping @Sendable (UNNotificationSettings) -> Void) {
        getNotificationSettings(completionHandler: completionHandler)
    }
    public func notificationSettings() async -> UNNotificationSettings { UNNotificationSettings(authorizationStatus, options) }

    // MARK: Scheduling

    public func add(_ request: UNNotificationRequest, withCompletionHandler completionHandler: (@Sendable ((any Error)?) -> Void)? = nil) {
        schedule(request)
        if let completionHandler { OpenPeachRunLoop.main.perform { completionHandler(nil) } }
    }
    public func add(_ request: UNNotificationRequest) async throws { schedule(request) }

    private func schedule(_ request: UNNotificationRequest) {
        forget([request.identifier])
        guard let trigger = request.trigger else {
            OpenPeachRunLoop.main.perform { self.deliver(request) }
            return
        }
        guard let delay = trigger.delay(from: Date()) else { return }
        pendingRequests.append(request)
        let timer = OpenPeachRunLoop.Timer(fireTime: OpenPeachRunLoop.main.currentTime + delay, interval: 0) { [weak self] _ in
            guard let self else { return }
            self.forget([request.identifier])
            self.deliver(request)
            if trigger.repeats { self.schedule(request) }
        }
        timers[request.identifier] = timer
        OpenPeachRunLoop.main.add(timer)
    }

    private func forget(_ identifiers: Set<String>) {
        pendingRequests.removeAll { identifiers.contains($0.identifier) }
        for one in identifiers { timers.removeValue(forKey: one)?.invalidate() }
    }

    private func deliver(_ request: UNNotificationRequest) {
        let notification = UNNotification(request: request)
        guard isInFront else { return keep(notification, showsBadge: true) }
        delegate?.userNotificationCenter(self, willPresent: notification) { [weak self] options in
            if options.contains(.list) { self?.keep(notification, showsBadge: options.contains(.badge)) }
        }
    }

    private func keep(_ notification: UNNotification, showsBadge: Bool) {
        delivered.removeAll { $0.request.identifier == notification.request.identifier }
        delivered.append(notification)
        if showsBadge, let badge = notification.request.content.badge { _badgeCount = badge.intValue }
    }

    /// The person choosing an action of a delivered notification.
    public func _respond(to identifier: String, action: String = UNNotificationDefaultActionIdentifier, text: String? = nil) {
        guard let at = delivered.firstIndex(where: { $0.request.identifier == identifier }) else { return }
        let notification = delivered.remove(at: at)
        let response = text.map { UNTextInputNotificationResponse(notification: notification, actionIdentifier: action, userText: $0) }
            ?? UNNotificationResponse(notification: notification, actionIdentifier: action)
        delegate?.userNotificationCenter(self, didReceive: response) {}
    }

    public func removePendingNotificationRequests(withIdentifiers identifiers: [String]) { forget(Set(identifiers)) }
    public func removeAllPendingNotificationRequests() { forget(Set(pendingRequests.map(\.identifier))) }
    public func pendingNotificationRequests() async -> [UNNotificationRequest] { pendingRequests }
    public func getPendingNotificationRequests(completionHandler: @escaping @Sendable ([UNNotificationRequest]) -> Void) {
        let all = pendingRequests
        OpenPeachRunLoop.main.perform { completionHandler(all) }
    }

    // MARK: Delivered

    public func deliveredNotifications() async -> [UNNotification] { delivered }
    public func getDeliveredNotifications(completionHandler: @escaping @Sendable ([UNNotification]) -> Void) {
        let all = delivered
        OpenPeachRunLoop.main.perform { completionHandler(all) }
    }
    public func removeDeliveredNotifications(withIdentifiers identifiers: [String]) {
        delivered.removeAll { identifiers.contains($0.request.identifier) }
    }
    public func removeAllDeliveredNotifications() { delivered = [] }

    public func setBadgeCount(_ newBadgeCount: Int, withCompletionHandler completionHandler: (@Sendable ((any Error)?) -> Void)? = nil) {
        _badgeCount = newBadgeCount
        if let completionHandler { OpenPeachRunLoop.main.perform { completionHandler(nil) } }
    }
    public func setBadgeCount(_ newBadgeCount: Int) async throws { _badgeCount = newBadgeCount }

    // MARK: Categories

    public func setNotificationCategories(_ categories: Set<UNNotificationCategory>) { self.categories = categories }
    public func notificationCategories() async -> Set<UNNotificationCategory> { categories }
    public func getNotificationCategories(completionHandler: @escaping @Sendable (Set<UNNotificationCategory>) -> Void) {
        let all = categories
        OpenPeachRunLoop.main.perform { completionHandler(all) }
    }
}
