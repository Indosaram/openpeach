import CoreVideo
import Foundation
import OpenPeachFoundation

public enum MLMultiArrayDataType: Int, Sendable {
    // MLMultiArray.h
    case double = 65600
    case float32 = 65568
    case float16 = 65552
    case int32 = 131104
    case int8 = 131080
    public static var float: MLMultiArrayDataType { .float32 }
    public static var float64: MLMultiArrayDataType { .double }

    var size: Int {
        switch self {
        case .double: 8
        case .float32, .int32: 4
        case .float16: 2
        case .int8: 1
        }
    }
}

public protocol MLShapedArrayScalar {
    static var multiArrayDataType: MLMultiArrayDataType { get }
}
extension Double: MLShapedArrayScalar { public static var multiArrayDataType: MLMultiArrayDataType { .double } }
extension Float: MLShapedArrayScalar { public static var multiArrayDataType: MLMultiArrayDataType { .float32 } }
extension Int32: MLShapedArrayScalar { public static var multiArrayDataType: MLMultiArrayDataType { .int32 } }
extension Int8: MLShapedArrayScalar { public static var multiArrayDataType: MLMultiArrayDataType { .int8 } }
#if !(os(macOS) && arch(x86_64))
extension Float16: MLShapedArrayScalar { public static var multiArrayDataType: MLMultiArrayDataType { .float16 } }
#endif

/// Numbers in memory with a shape and strides, row by row unless told otherwise.
open class MLMultiArray: NSObject, NSCopying, @unchecked Sendable {
    public let dataType: MLMultiArrayDataType
    private let dimensions: [Int]
    private let steps: [Int]
    public let dataPointer: UnsafeMutableRawPointer
    public let pixelBuffer: CVPixelBuffer?
    private let release: () -> Void

    open var shape: [NSNumber] { dimensions.map { NSNumber(value: $0) } }
    open var strides: [NSNumber] { steps.map { NSNumber(value: $0) } }
    open var count: Int { dimensions.reduce(1, *) }

    private init(
        _ shape: [Int], _ type: MLMultiArrayDataType, _ strides: [Int], _ pointer: UnsafeMutableRawPointer,
        _ pixelBuffer: CVPixelBuffer? = nil, release: @escaping () -> Void
    ) {
        (dimensions, dataType, steps, dataPointer) = (shape, type, strides, pointer)
        (self.pixelBuffer, self.release) = (pixelBuffer, release)
        super.init()
    }

    deinit { release() }

    private static func rowMajor(_ shape: [Int]) -> [Int] {
        var strides = shape
        var next = 1
        for axis in shape.indices.reversed() { (strides[axis], next) = (next, next * shape[axis]) }
        return strides
    }

    public convenience init(shape: [NSNumber], dataType: MLMultiArrayDataType) throws {
        let shape = shape.map(\.intValue)
        guard !shape.isEmpty, shape.allSatisfy({ $0 >= 0 }) else {
            throw MLModelError(.featureType, "The shape of a multi-array needs dimensions that are not negative")
        }
        self.init(shape: shape, dataType: dataType, strides: Self.rowMajor(shape))
    }

    public convenience init(shape: [NSNumber], dataType: MLMultiArrayDataType, strides: [NSNumber]) {
        self.init(shape: shape.map(\.intValue), dataType: dataType, strides: strides.map(\.intValue))
    }

    public convenience init(shape: [Int], dataType: MLMultiArrayDataType, strides: [Int]) {
        precondition(shape.count == strides.count, "a stride for each dimension")
        let last = shape.contains(0) ? 0 : zip(shape, strides).reduce(1) { $0 + ($1.0 - 1) * $1.1 }
        let bytes = max(1, last * dataType.size)
        let memory = UnsafeMutableRawPointer.allocate(byteCount: bytes, alignment: 64)
        memory.initializeMemory(as: UInt8.self, repeating: 0, count: bytes)
        self.init(shape, dataType, strides, memory) { memory.deallocate() }
    }

    public convenience init(
        dataPointer: UnsafeMutableRawPointer, shape: [NSNumber], dataType: MLMultiArrayDataType, strides: [NSNumber],
        deallocator: ((UnsafeMutableRawPointer) -> Void)? = nil
    ) throws {
        guard shape.count == strides.count else { throw MLModelError(.featureType, "a stride for each dimension") }
        self.init(shape.map(\.intValue), dataType, strides.map(\.intValue), dataPointer) { deallocator?(dataPointer) }
    }

    /// Shares the memory of a buffer of one half-precision component.
    public convenience init(pixelBuffer: CVPixelBuffer, shape: [NSNumber]) {
        CVPixelBufferLockBaseAddress(pixelBuffer, [])
        let shape = shape.map(\.intValue)
        var strides = Self.rowMajor(shape)
        let row = CVPixelBufferGetBytesPerRow(pixelBuffer) / 2
        if let width = shape.last, shape.count > 1, width > 0 {
            for axis in 0..<(shape.count - 1) { strides[axis] = strides[axis] / width * row }
        }
        self.init(shape, .float16, strides, CVPixelBufferGetBaseAddress(pixelBuffer)!, pixelBuffer) {
            CVPixelBufferUnlockBaseAddress(pixelBuffer, [])
        }
    }

    private convenience init<S: MLShapedArrayScalar>(scalars: [S]) throws {
        try self.init(shape: [NSNumber(value: scalars.count)], dataType: S.multiArrayDataType)
        scalars.withUnsafeBytes { source in
            if let base = source.baseAddress { dataPointer.copyMemory(from: base, byteCount: source.count) }
        }
    }
    public convenience init<C: Collection>(_ data: C) throws where C.Element: FixedWidthInteger {
        try self.init(scalars: data.map { Int32($0) })
    }
    public convenience init<C: Collection>(_ data: C) throws where C.Element == Float { try self.init(scalars: Array(data)) }
    public convenience init<C: Collection>(_ data: C) throws where C.Element == Double { try self.init(scalars: Array(data)) }

    /// Joins arrays along one dimension; the others have to agree.
    public convenience init(concatenating multiArrays: [MLMultiArray], axis: Int, dataType: MLMultiArrayDataType) {
        precondition(!multiArrays.isEmpty, "nothing to join")
        var shape = multiArrays[0].dimensions
        precondition(shape.indices.contains(axis), "axis \(axis) is out of \(shape.count) dimensions")
        for array in multiArrays {
            var other = array.dimensions
            if other.count == shape.count { other[axis] = shape[axis] }
            precondition(other == shape, "the dimensions besides \(axis) differ")
        }
        shape[axis] = multiArrays.reduce(0) { $0 + $1.dimensions[axis] }
        self.init(shape: shape, dataType: dataType, strides: Self.rowMajor(shape))
        // Rows of the dimensions from the axis on lie one array after another.
        let rows = shape[..<axis].reduce(1, *)
        var target = 0
        for row in 0..<rows {
            for array in multiArrays {
                let size = array.count / max(1, rows)
                for index in 0..<size {
                    store(array.value(at: array.offset(of: row * size + index)), at: target)
                    target += 1
                }
            }
        }
    }

    // MARK: - Numbers

    private func value(at offset: Int) -> NSNumber {
        switch dataType {
        case .double: NSNumber(value: dataPointer.load(fromByteOffset: offset * 8, as: Double.self))
        case .float32: NSNumber(value: dataPointer.load(fromByteOffset: offset * 4, as: Float.self))
        case .float16: NSNumber(value: _openPeachHalf(dataPointer.load(fromByteOffset: offset * 2, as: UInt16.self)))
        case .int32: NSNumber(value: dataPointer.load(fromByteOffset: offset * 4, as: Int32.self))
        case .int8: NSNumber(value: dataPointer.load(fromByteOffset: offset, as: Int8.self))
        }
    }

    private func store(_ value: NSNumber, at offset: Int) {
        switch dataType {
        case .double: dataPointer.storeBytes(of: value.doubleValue, toByteOffset: offset * 8, as: Double.self)
        case .float32: dataPointer.storeBytes(of: value.floatValue, toByteOffset: offset * 4, as: Float.self)
        case .float16: dataPointer.storeBytes(of: _openPeachHalf(value.floatValue), toByteOffset: offset * 2, as: UInt16.self)
        case .int32: dataPointer.storeBytes(of: value.int32Value, toByteOffset: offset * 4, as: Int32.self)
        case .int8: dataPointer.storeBytes(of: value.int8Value, toByteOffset: offset, as: Int8.self)
        }
    }

    /// The place in memory of the element with this number, counting the last dimension fastest.
    private func offset(of index: Int) -> Int {
        precondition(index >= 0 && index < count, "index \(index) is out of \(count) elements")
        var (rest, offset) = (index, 0)
        for axis in dimensions.indices.reversed() {
            offset += rest % dimensions[axis] * steps[axis]
            rest /= dimensions[axis]
        }
        return offset
    }

    open subscript(index: Int) -> NSNumber {
        get { value(at: offset(of: index)) }
        set { store(newValue, at: offset(of: index)) }
    }

    open subscript(key: [NSNumber]) -> NSNumber {
        get { value(at: offset(of: key)) }
        set { store(newValue, at: offset(of: key)) }
    }

    private func offset(of key: [NSNumber]) -> Int {
        precondition(key.count == dimensions.count, "an index for each dimension")
        var offset = 0
        for (axis, number) in key.enumerated() {
            precondition(number.intValue >= 0 && number.intValue < dimensions[axis], "index out of bounds")
            offset += number.intValue * steps[axis]
        }
        return offset
    }

    private var byteCount: Int {
        dimensions.contains(0) ? 0 : (zip(dimensions, steps).reduce(1) { $0 + ($1.0 - 1) * $1.1 }) * dataType.size
    }

    open func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try body(UnsafeRawBufferPointer(start: dataPointer, count: byteCount))
    }
    open func withUnsafeMutableBytes<R>(_ body: (UnsafeMutableRawBufferPointer, [Int]) throws -> R) rethrows -> R {
        try body(UnsafeMutableRawBufferPointer(start: dataPointer, count: byteCount), steps)
    }
    public func withUnsafeBufferPointer<S: MLShapedArrayScalar, R>(
        ofType type: S.Type, _ body: (UnsafeBufferPointer<S>) throws -> R
    ) rethrows -> R {
        precondition(S.multiArrayDataType == dataType, "the array holds another type")
        return try body(UnsafeBufferPointer(start: dataPointer.assumingMemoryBound(to: S.self), count: byteCount / dataType.size))
    }
    public func withUnsafeMutableBufferPointer<S: MLShapedArrayScalar, R>(
        ofType type: S.Type, _ body: (UnsafeMutableBufferPointer<S>, [Int]) throws -> R
    ) rethrows -> R {
        precondition(S.multiArrayDataType == dataType, "the array holds another type")
        let all = UnsafeMutableBufferPointer(start: dataPointer.assumingMemoryBound(to: S.self), count: byteCount / dataType.size)
        return try body(all, steps)
    }

    open func copy(with zone: NSZone? = nil) -> Any {
        let copy = MLMultiArray(shape: dimensions, dataType: dataType, strides: steps)
        copy.dataPointer.copyMemory(from: dataPointer, byteCount: byteCount)
        return copy
    }
}
