import OpenPeachFoundation

// A page has no system that could launch it later. BGTaskScheduler answers as it does where
// background work is unsupported (extensions, Simulator): registering works, submitting throws.

open class BGTaskRequest: NSObject, @unchecked Sendable {
    public let identifier: String
    public var earliestBeginDate: Date?

    init(_ identifier: String) {
        self.identifier = identifier
        super.init()
    }
}

public final class BGAppRefreshTaskRequest: BGTaskRequest, @unchecked Sendable {
    public init(identifier: String) { super.init(identifier) }
}

public final class BGProcessingTaskRequest: BGTaskRequest, @unchecked Sendable {
    public var requiresNetworkConnectivity = false
    public var requiresExternalPower = false
    public init(identifier: String) { super.init(identifier) }
}

/// Only the system makes tasks, so none is ever made here.
open class BGTask: NSObject, @unchecked Sendable {
    public let identifier: String
    public var expirationHandler: (() -> Void)?

    init(_ identifier: String) {
        self.identifier = identifier
        super.init()
    }

    public func setTaskCompleted(success: Bool) {}
}

public final class BGAppRefreshTask: BGTask, @unchecked Sendable {}
public final class BGProcessingTask: BGTask, @unchecked Sendable {}

public final class BGTaskScheduler: NSObject, @unchecked Sendable {
    /// BGTaskScheduler.h
    public struct Error: Swift.Error, Equatable, Sendable {
        public enum Code: Int, Sendable {
            case unavailable = 1
            case tooManyPendingTaskRequests = 2
            case notPermitted = 3
        }
        public static let errorDomain = "BGTaskSchedulerErrorDomain"
        public let code: Code
        public init(_ code: Code) { self.code = code }
        public static let unavailable = Code.unavailable
    }

    public static let shared = BGTaskScheduler()
    private var registered: Set<String> = []

    private override init() { super.init() }

    /// False when the identifier is registered already.
    @discardableResult
    public func register(
        forTaskWithIdentifier identifier: String, using queue: DispatchQueue?,
        launchHandler: @escaping @Sendable (BGTask) -> Void
    ) -> Bool {
        registered.insert(identifier).inserted
    }

    public func submit(_ taskRequest: BGTaskRequest) throws { throw Error(.unavailable) }
    public func cancel(taskRequestWithIdentifier identifier: String) {}
    public func cancelAllTaskRequests() {}
    public func pendingTaskRequests() async -> [BGTaskRequest] { [] }
}
