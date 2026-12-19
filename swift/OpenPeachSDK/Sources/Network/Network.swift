@_exported import OpenPeachFoundation
#if os(WASI)
@_exported import WASILibc

public let AI_DEFAULT: Int32 = 0

public struct addrinfo {
    public var ai_flags: Int32 = 0
    public var ai_family: Int32 = 0
    public var ai_socktype: Int32 = 0
    public var ai_protocol: Int32 = 0
    public var ai_addrlen: socklen_t = 0
    public var ai_canonname: UnsafeMutablePointer<CChar>? = nil
    public var ai_addr: UnsafeMutablePointer<sockaddr>? = nil
    public var ai_next: UnsafeMutablePointer<addrinfo>? = nil
    public init() {}
}

public func getaddrinfo(
    _ node: UnsafePointer<CChar>?,
    _ service: UnsafePointer<CChar>?,
    _ hints: UnsafePointer<addrinfo>?,
    _ res: UnsafeMutablePointer<UnsafeMutablePointer<addrinfo>?>?
) -> Int32 {
    _ = (node, service, hints)
    res?.pointee = nil
    return -1
}

public func freeaddrinfo(_ res: UnsafeMutablePointer<addrinfo>?) {
    _ = res
}
#endif
#if canImport(Dispatch)
import Dispatch
#elseif os(WASI)
public struct DispatchQoS: Equatable, Sendable {
    public static let background = DispatchQoS()
    public static let utility = DispatchQoS()
    public static let `default` = DispatchQoS()
    public static let userInitiated = DispatchQoS()
    public static let userInteractive = DispatchQoS()
    public static let unspecified = DispatchQoS()
    public init() {}
}

public enum DispatchTimeInterval: Equatable, Sendable {
    case seconds(Int)
    case milliseconds(Int)
    case microseconds(Int)
    case nanoseconds(Int)
    case never
}

public struct DispatchTime: Equatable, Sendable {
    public let uptimeNanoseconds: UInt64
    public init(uptimeNanoseconds: UInt64) { self.uptimeNanoseconds = uptimeNanoseconds }
    public static func now() -> DispatchTime { DispatchTime(uptimeNanoseconds: 0) }
    public static func + (lhs: DispatchTime, rhs: Double) -> DispatchTime {
        DispatchTime(uptimeNanoseconds: lhs.uptimeNanoseconds + UInt64(max(0, rhs) * 1_000_000_000))
    }
    public static func + (lhs: DispatchTime, rhs: DispatchTimeInterval) -> DispatchTime {
        lhs
    }
}

public final class DispatchQueue: @unchecked Sendable {
    public static let main = DispatchQueue(label: "com.openpeach.main")
    public let label: String
    public init(label: String = "com.openpeach.queue", qos: DispatchQoS = .default) {
        self.label = label
        _ = qos
    }
    public func async(execute work: @escaping () -> Void) {
        work()
    }
    public func asyncAfter(deadline: DispatchTime, execute work: @escaping () -> Void) {
        _ = deadline
        _ = work
    }
}

public final class DispatchSourceTimer: @unchecked Sendable {
    private var handler: (() -> Void)?
    public func schedule(deadline: DispatchTime, repeating: Double = 0, leeway: DispatchTimeInterval = .nanoseconds(0)) {
        _ = (deadline, repeating, leeway)
    }
    public func setEventHandler(handler: (() -> Void)?) {
        self.handler = handler
    }
    public func resume() {}
    public func cancel() { handler = nil }
}

public enum DispatchSource {
    public static func makeTimerSource(queue: DispatchQueue? = nil) -> DispatchSourceTimer {
        _ = queue
        return DispatchSourceTimer()
    }
}
#endif

// MARK: - NWError

public enum NWError: Error, Equatable, Sendable {
    case posix(Int32)
    case dns(Int32)
    case tls(Int32)
    case custom(String)
}

// MARK: - IP Addresses

public struct IPv4Address: Equatable, Hashable, Sendable {
    public let rawValue: Data

    public init?(_ rawValue: Data) {
        guard rawValue.count == 4 else { return nil }
        self.rawValue = rawValue
    }

    public init?(_ string: String) {
        let parts = string.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var bytes: [UInt8] = []
        bytes.reserveCapacity(4)
        for p in parts {
            guard let b = UInt8(p) else { return nil }
            bytes.append(b)
        }
        self.rawValue = Data(bytes)
    }

    public var debugDescription: String {
        rawValue.map(String.init).joined(separator: ".")
    }
}

public struct IPv6Address: Equatable, Hashable, Sendable {
    public let rawValue: Data

    public init?(_ rawValue: Data) {
        guard rawValue.count == 16 else { return nil }
        self.rawValue = rawValue
    }

    public init?(_ string: String) {
        let stripped = string.split(separator: "%", maxSplits: 1).first.map(String.init) ?? string
        guard stripped.contains(":") else { return nil }
        let halves = stripped.components(separatedBy: "::")
        guard halves.count <= 2 else { return nil }
        func parseGroups(_ s: String) -> [UInt16]? {
            if s.isEmpty { return [] }
            let parts = s.split(separator: ":", omittingEmptySubsequences: false)
            var out: [UInt16] = []
            for p in parts {
                guard let v = UInt16(p, radix: 16) else { return nil }
                out.append(v)
            }
            return out
        }
        guard let left = parseGroups(halves[0]) else { return nil }
        let groups: [UInt16]
        if halves.count == 2 {
            guard let right = parseGroups(halves[1]), left.count + right.count <= 8 else { return nil }
            groups = left + Array(repeating: 0, count: 8 - left.count - right.count) + right
        } else {
            guard left.count == 8 else { return nil }
            groups = left
        }
        var bytes: [UInt8] = []
        bytes.reserveCapacity(16)
        for g in groups {
            bytes.append(UInt8((g >> 8) & 0xFF))
            bytes.append(UInt8(g & 0xFF))
        }
        self.rawValue = Data(bytes)
    }
}

// MARK: - NWInterface & NWEndpoint

public struct NWInterface: Equatable, Hashable, Sendable {
    public enum InterfaceType: Equatable, Hashable, Sendable {
        case other
        case wifi
        case cellular
        case wiredEthernet
        case loopback
    }

    public let name: String
    public let index: Int
    public let type: InterfaceType

    public init(name: String, index: Int = 0, type: InterfaceType = .wifi) {
        self.name = name
        self.index = index
        self.type = type
    }
}

public enum NWEndpoint: Equatable, Hashable, Sendable {
    public enum Host: Equatable, Hashable, Sendable {
        case name(String, NWInterface?)
        case ipv4(IPv4Address)
        case ipv6(IPv6Address)

        public init(_ string: String) {
            if let v4 = IPv4Address(string) {
                self = .ipv4(v4)
            } else if let v6 = IPv6Address(string) {
                self = .ipv6(v6)
            } else {
                self = .name(string, nil)
            }
        }
    }

    public struct Port: RawRepresentable, ExpressibleByIntegerLiteral, Equatable, Hashable, Sendable {
        public let rawValue: UInt16

        public static let any = Port(rawValue: 0)!
        public static let http = Port(rawValue: 80)!
        public static let https = Port(rawValue: 443)!

        public init?(rawValue: UInt16) {
            self.rawValue = rawValue
        }

        public init?(_ string: String) {
            guard let v = UInt16(string) else { return nil }
            self.rawValue = v
        }

        public init(integerLiteral value: UInt16) {
            self.rawValue = value
        }
    }

    case hostPort(host: Host, port: Port)
    case service(name: String, type: String, domain: String, interface: NWInterface?)
    case unix(path: String)
    case url(URL)
}

// MARK: - NWPath & NWPathMonitor

public struct NWPath: Equatable, Sendable {
    public enum Status: Equatable, Sendable {
        case satisfied
        case unsatisfied
        case requiresConnection
    }

    public var status: Status
    public var availableInterfaces: [NWInterface]
    public var isExpensive: Bool
    public var isConstrained: Bool
    public var localEndpoint: NWEndpoint?
    public var remoteEndpoint: NWEndpoint?

    public init(
        status: Status = .satisfied,
        availableInterfaces: [NWInterface] = [NWInterface(name: "en0", index: 1, type: .wifi)],
        isExpensive: Bool = false,
        isConstrained: Bool = false,
        localEndpoint: NWEndpoint? = nil,
        remoteEndpoint: NWEndpoint? = nil
    ) {
        self.status = status
        self.availableInterfaces = availableInterfaces
        self.isExpensive = isExpensive
        self.isConstrained = isConstrained
        self.localEndpoint = localEndpoint
        self.remoteEndpoint = remoteEndpoint
    }

    public func usesInterfaceType(_ type: NWInterface.InterfaceType) -> Bool {
        availableInterfaces.contains { $0.type == type }
    }
}

public final class NWPathMonitor: @unchecked Sendable {
    public var pathUpdateHandler: ((NWPath) -> Void)?
    public private(set) var currentPath: NWPath = NWPath()
    public private(set) var queue: DispatchQueue?

    public init() {}

    public init(requiredInterfaceType: NWInterface.InterfaceType) {
        self.currentPath = NWPath(availableInterfaces: [NWInterface(name: "en0", index: 1, type: requiredInterfaceType)])
    }

    public func start(queue: DispatchQueue) {
        self.queue = queue
        let path = currentPath
        pathUpdateHandler?(path)
    }

    public func cancel() {
        pathUpdateHandler = nil
    }
}

// MARK: - NWParameters & Protocol Options

public enum NWProtocolTCP {
    public final class Options: @unchecked Sendable {
        public var noDelay: Bool = false
        public var enableKeepalive: Bool = false
        public var keepaliveCount: Int = 0
        public var keepaliveIdle: Int = 0
        public var keepaliveInterval: Int = 0
        public var connectionTimeout: Int = 0
        public init() {}
    }
}

public enum NWProtocolTLS {
    public final class Options: @unchecked Sendable {
        public init() {}
    }
}

public enum NWProtocolUDP {
    public final class Options: @unchecked Sendable {
        public init() {}
    }
}

public final class NWParameters: @unchecked Sendable {
    public static var tcp: NWParameters { NWParameters(tls: nil, tcp: .init()) }
    public static var tls: NWParameters { NWParameters(tls: .init(), tcp: .init()) }
    public static var udp: NWParameters { NWParameters() }

    public var requiredLocalEndpoint: NWEndpoint?
    public var allowLocalEndpointReuse: Bool = false
    public var acceptLocalOnly: Bool = false
    public var includePeerToPeer: Bool = false

    public init() {}

    public init(tls: NWProtocolTLS.Options?, tcp: NWProtocolTCP.Options = .init()) {
        _ = tls
        _ = tcp
    }
}

// MARK: - NWConnection

public final class NWConnection: @unchecked Sendable {
    public enum State: Equatable, Sendable {
        case setup
        case waiting(NWError)
        case preparing
        case ready
        case failed(NWError)
        case cancelled
    }

    public final class ContentContext: @unchecked Sendable {
        public static let defaultMessage = ContentContext(identifier: "defaultMessage")
        public static let finalMessage = ContentContext(identifier: "finalMessage", isFinal: true)

        public let identifier: String
        public let isFinal: Bool

        public init(identifier: String, isFinal: Bool = false) {
            self.identifier = identifier
            self.isFinal = isFinal
        }
    }

    public enum SendCompletion: @unchecked Sendable {
        case contentProcessed((NWError?) -> Void)
        case idempotent
    }

    public let endpoint: NWEndpoint
    public let parameters: NWParameters
    public private(set) var state: State = .setup
    public private(set) var currentPath: NWPath? = NWPath()
    public var stateUpdateHandler: ((State) -> Void)?

    public init(to endpoint: NWEndpoint, using parameters: NWParameters) {
        self.endpoint = endpoint
        self.parameters = parameters
    }

    public convenience init(host: NWEndpoint.Host, port: NWEndpoint.Port, using parameters: NWParameters) {
        self.init(to: .hostPort(host: host, port: port), using: parameters)
    }

    public func start(queue: DispatchQueue) {
        _ = queue
        state = .ready
        stateUpdateHandler?(.ready)
    }

    public func cancel() {
        state = .cancelled
        stateUpdateHandler?(.cancelled)
    }

    public func receive(
        minimumIncompleteLength: Int,
        maximumLength: Int,
        completion: @escaping (Data?, ContentContext?, Bool, NWError?) -> Void
    ) {
        _ = (minimumIncompleteLength, maximumLength, completion)
    }

    public func receiveMessage(
        completion: @escaping (Data?, ContentContext?, Bool, NWError?) -> Void
    ) {
        _ = completion
    }

    public func send(
        content: Data?,
        contentContext: ContentContext = .defaultMessage,
        isComplete: Bool = true,
        completion: SendCompletion
    ) {
        _ = (content, contentContext, isComplete)
        if case .contentProcessed(let handler) = completion {
            handler(nil)
        }
    }
}

// MARK: - NWListener

public final class NWListener: @unchecked Sendable {
    public enum State: Equatable, Sendable {
        case setup
        case waiting(NWError)
        case ready
        case failed(NWError)
        case cancelled
    }

    public let parameters: NWParameters
    public private(set) var port: NWEndpoint.Port?
    public private(set) var state: State = .setup
    public var stateUpdateHandler: ((State) -> Void)?
    public var newConnectionHandler: ((NWConnection) -> Void)?

    public init(using parameters: NWParameters, on port: NWEndpoint.Port = .any) throws {
        self.parameters = parameters
        self.port = port.rawValue == 0 ? NWEndpoint.Port(rawValue: 8080) : port
    }

    public func start(queue: DispatchQueue) {
        _ = queue
        state = .ready
        stateUpdateHandler?(.ready)
    }

    public func cancel() {
        state = .cancelled
        stateUpdateHandler?(.cancelled)
    }
}
