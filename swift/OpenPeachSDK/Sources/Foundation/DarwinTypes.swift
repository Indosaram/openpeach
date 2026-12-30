import Foundation

// Names that Apple's Foundation brings in from CoreFoundation, MacTypes and Cocoa, and that
// swift-corelibs-foundation lacks on wasm. The host build uses Apple's own.
#if os(WASI)

// MARK: - CoreFoundation

/// Toll-free bridging as plain Swift types: `value as CFData` is then the identity.
public typealias CFTypeRef = AnyObject
public typealias CFString = String
public typealias CFData = Data
public typealias CFURL = URL
public typealias CFDictionary = [String: Any]
public typealias CFError = NSError
public typealias OSStatus = Int32
public typealias OSType = UInt32

public typealias CFAbsoluteTime = Double
/// Seconds since 1 January 2001.
public func CFAbsoluteTimeGetCurrent() -> CFAbsoluteTime { Date().timeIntervalSinceReferenceDate }

/// Swift manages the memory, so there are no allocators but the default one, which is nil.
public final class CFAllocator: @unchecked Sendable { private init() {} }
public let kCFAllocatorDefault: CFAllocator? = nil

/// There is no pool to drain without Objective-C: objects go with their last reference.
public func autoreleasepool<Result, Failure: Error>(invoking body: () throws(Failure) -> Result) throws(Failure) -> Result {
    try body()
}

/// With Darwin's optional pointers; the C library here declares them nonnull.
@discardableResult @_disfavoredOverload
public func memcpy(_ target: UnsafeMutableRawPointer?, _ source: UnsafeRawPointer?, _ count: Int) -> UnsafeMutableRawPointer? {
    if count > 0 { target!.copyMemory(from: source!, byteCount: count) }
    return target
}

/// MacErrors.h
public let noErr: OSStatus = 0

// MARK: - NSMapTable

/// A map with strong or weak values and strong keys.
public final class NSMapTable<KeyType: AnyObject, ObjectType: AnyObject>: NSObject {
    private struct Entry {
        let key: KeyType
        weak var weakValue: ObjectType?
        var strongValue: ObjectType?
        var value: ObjectType? { strongValue ?? weakValue }
    }

    private var entries: [AnyHashable: Entry] = [:]
    private let holdsValues: Bool

    private init(holdsValues: Bool) {
        self.holdsValues = holdsValues
        super.init()
    }

    public class func strongToWeakObjects() -> NSMapTable<KeyType, ObjectType> { .init(holdsValues: false) }
    public class func strongToStrongObjects() -> NSMapTable<KeyType, ObjectType> { .init(holdsValues: true) }

    private func hashed(_ key: KeyType) -> AnyHashable {
        (key as? NSObject).map(AnyHashable.init) ?? AnyHashable(ObjectIdentifier(key))
    }

    public func object(forKey key: KeyType?) -> ObjectType? {
        key.flatMap { entries[hashed($0)]?.value }
    }

    public func setObject(_ object: ObjectType?, forKey key: KeyType?) {
        guard let key else { return }
        guard let object else { return removeObject(forKey: key) }
        entries[hashed(key)] = Entry(key: key, weakValue: object, strongValue: holdsValues ? object : nil)
    }

    public func removeObject(forKey key: KeyType?) {
        guard let key else { return }
        entries[hashed(key)] = nil
    }

    public func removeAllObjects() { entries.removeAll() }

    public var count: Int {
        entries = entries.filter { $0.value.value != nil }
        return entries.count
    }

    public func dictionaryRepresentation() -> [AnyHashable: ObjectType] {
        entries.compactMapValues(\.value)
    }

    public func objectEnumerator() -> NSEnumerator? {
        (entries.values.compactMap(\.value) as NSArray).objectEnumerator()
    }

    public func keyEnumerator() -> NSEnumerator {
        (entries.values.filter { $0.value != nil }.map(\.key) as NSArray).objectEnumerator()
    }
}

// MARK: - Progress

/// The counting part of Foundation's Progress. It has no key-value observing here.
open class Progress: NSObject, @unchecked Sendable {
    open var totalUnitCount: Int64
    open var completedUnitCount: Int64 = 0
    open var localizedDescription: String! = ""
    open private(set) var isCancelled = false
    open var cancellationHandler: (@Sendable () -> Void)?
    private var children: [(progress: Progress, units: Int64)] = []

    public init(totalUnitCount unitCount: Int64) {
        totalUnitCount = unitCount
        super.init()
    }

    open func addChild(_ child: Progress, withPendingUnitCount inUnitCount: Int64) {
        children.append((child, inUnitCount))
    }

    open var isIndeterminate: Bool { totalUnitCount < 0 || completedUnitCount < 0 || (totalUnitCount == 0 && completedUnitCount == 0) }
    open var isFinished: Bool { !isIndeterminate && completedUnitCount >= totalUnitCount }

    open var fractionCompleted: Double {
        guard !isIndeterminate, totalUnitCount > 0 else { return isIndeterminate ? 0 : 1 }
        let pending = children.reduce(0.0) { $0 + $1.progress.fractionCompleted * Double($1.units) }
        return (Double(completedUnitCount) + pending) / Double(totalUnitCount)
    }

    open func cancel() {
        guard !isCancelled else { return }
        isCancelled = true
        cancellationHandler?()
        for child in children { child.progress.cancel() }
    }
}

public protocol ProgressReporting: NSObjectProtocol {
    var progress: Progress { get }
}

// MARK: - Files

public extension Data.WritingOptions {
    /// The wasm file system is private to this single-threaded process, so no reader can see a
    /// half-written file and a plain write already is what `.atomic` promises.
    static var atomic: Data.WritingOptions { [] }
}

public extension URL {
    /// Files reach the app inside its own file system; none is security scoped. Foundation returns
    /// false for such a URL.
    func startAccessingSecurityScopedResource() -> Bool { false }
    func stopAccessingSecurityScopedResource() {}
}
#endif
