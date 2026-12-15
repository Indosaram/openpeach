import Foundation

/// Clean-room in-memory persistent key-value store modeled after `UserDefaults`.
/// Thread-safe and deterministic for headless QA and simulator runs.
public final class OPUserDefaults: @unchecked Sendable {
    public let suiteName: String
    private let lock = NSLock()
    private var storage: [String: Data] = [:]

    public init(suiteName: String = "standard") {
        self.suiteName = suiteName
    }

    public func set(_ value: String, forKey key: String) {
        store(Data(value.utf8), forKey: key)
    }

    public func set(_ value: Int, forKey key: String) {
        if let data = try? JSONEncoder().encode(value) {
            store(data, forKey: key)
        }
    }

    public func set(_ value: Double, forKey key: String) {
        if let data = try? JSONEncoder().encode(value) {
            store(data, forKey: key)
        }
    }

    public func set(_ value: Bool, forKey key: String) {
        if let data = try? JSONEncoder().encode(value) {
            store(data, forKey: key)
        }
    }

    public func set(_ value: Data, forKey key: String) {
        store(value, forKey: key)
    }

    public func setCodable<T: Encodable>(_ value: T, forKey key: String) throws {
        let data = try JSONEncoder().encode(value)
        store(data, forKey: key)
    }

    public func string(forKey key: String) -> String? {
        guard let data = load(forKey: key) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    public func integer(forKey key: String) -> Int? {
        guard let data = load(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Int.self, from: data)
    }

    public func double(forKey key: String) -> Double? {
        guard let data = load(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Double.self, from: data)
    }

    public func bool(forKey key: String) -> Bool? {
        guard let data = load(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Bool.self, from: data)
    }

    public func data(forKey key: String) -> Data? {
        load(forKey: key)
    }

    public func codable<T: Decodable>(_ type: T.Type, forKey key: String) -> T? {
        guard let data = load(forKey: key) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    public func removeObject(forKey key: String) {
        lock.lock()
        defer { lock.unlock() }
        storage.removeValue(forKey: key)
    }

    public func allKeys() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return Array(storage.keys).sorted()
    }

    public func reset() {
        lock.lock()
        defer { lock.unlock() }
        storage.removeAll()
    }

    /// Exports the store as a deterministic base64 JSON snapshot.
    public func exportSnapshot() throws -> Data {
        lock.lock()
        let copy = storage.mapValues { $0.base64EncodedString() }
        lock.unlock()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(copy)
    }

    /// Restores entries from a snapshot created by `exportSnapshot()`.
    public func importSnapshot(_ data: Data) throws {
        let decoded = try JSONDecoder().decode([String: String].self, from: data)
        var restored: [String: Data] = [:]
        for (key, b64) in decoded {
            if let raw = Data(base64Encoded: b64) {
                restored[key] = raw
            }
        }
        lock.lock()
        storage = restored
        lock.unlock()
    }

    private func store(_ data: Data, forKey key: String) {
        lock.lock()
        defer { lock.unlock() }
        storage[key] = data
    }

    private func load(forKey key: String) -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return storage[key]
    }
}

/// Recorded HTTP response returned by `OPURLSessionReplay`.
public struct OPHTTPResponse: Equatable, Sendable {
    public let statusCode: Int
    public let headers: [String: String]
    public let body: Data

    public var bodyString: String {
        String(decoding: body, as: UTF8.self)
    }

    public init(statusCode: Int = 200, headers: [String: String] = [:], body: Data = Data()) {
        self.statusCode = statusCode
        self.headers = headers
        self.body = body
    }

    public init(statusCode: Int = 200, headers: [String: String] = [:], bodyString: String) {
        self.statusCode = statusCode
        self.headers = headers
        self.body = Data(bodyString.utf8)
    }
}

/// Recorded request audit entry captured during replay.
public struct OPRecordedRequest: Equatable, Sendable {
    public let method: String
    public let url: String

    public init(method: String, url: String) {
        self.method = method.uppercased()
        self.url = url
    }
}

public enum OPURLSessionReplayError: Error, Equatable, Sendable {
    case noRecordedResponse(method: String, url: String)
}

/// Deterministic recorded HTTP playback session for offline/reproducible QA.
public final class OPURLSessionReplay: @unchecked Sendable {
    private struct RouteKey: Hashable {
        let method: String
        let url: String
    }

    private let lock = NSLock()
    private var queues: [RouteKey: [OPHTTPResponse]] = [:]
    private var stickyResponses: [RouteKey: OPHTTPResponse] = [:]
    private var history: [OPRecordedRequest] = []

    public init() {}

    /// Records a deterministic HTTP response for `(method, url)`.
    /// When `sticky` is true (default), repeated calls return the last recorded response
    /// after any queued responses are exhausted.
    public func record(
        method: String = "GET",
        url: String,
        response: OPHTTPResponse,
        sticky: Bool = true
    ) {
        let key = RouteKey(method: method.uppercased(), url: url)
        lock.lock()
        defer { lock.unlock() }
        queues[key, default: []].append(response)
        if sticky {
            stickyResponses[key] = response
        }
    }

    public func recordJSON<T: Encodable>(
        method: String = "GET",
        url: String,
        statusCode: Int = 200,
        headers: [String: String] = ["Content-Type": "application/json"],
        payload: T,
        sticky: Bool = true
    ) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(payload)
        record(
            method: method,
            url: url,
            response: OPHTTPResponse(statusCode: statusCode, headers: headers, body: data),
            sticky: sticky
        )
    }

    /// Plays back the recorded response for `(method, url)` deterministically.
    public func fetch(method: String = "GET", url: String) throws -> OPHTTPResponse {
        let normalizedMethod = method.uppercased()
        let key = RouteKey(method: normalizedMethod, url: url)
        lock.lock()
        defer { lock.unlock() }

        history.append(OPRecordedRequest(method: normalizedMethod, url: url))

        if var queue = queues[key], !queue.isEmpty {
            let next = queue.removeFirst()
            queues[key] = queue
            return next
        }

        if let sticky = stickyResponses[key] {
            return sticky
        }

        throw OPURLSessionReplayError.noRecordedResponse(method: normalizedMethod, url: url)
    }

    public var requestHistory: [OPRecordedRequest] {
        lock.lock()
        defer { lock.unlock() }
        return history
    }

    public func reset() {
        lock.lock()
        defer { lock.unlock() }
        queues.removeAll()
        stickyResponses.removeAll()
        history.removeAll()
    }
}
