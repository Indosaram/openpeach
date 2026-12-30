import Foundation
import OpenPeachFoundation

public typealias vImagePixelCount = UInt
public typealias vImage_Error = Int
public typealias vImage_Flags = UInt32

// vImage_Types.h
public let kvImageNoError: vImage_Error = 0
public let kvImageRoiLargerThanInputBuffer: vImage_Error = -21766
public let kvImageNoFlags: Int = 0

public struct vImage_Buffer {
    public var data: UnsafeMutableRawPointer!
    public var height: vImagePixelCount
    public var width: vImagePixelCount
    public var rowBytes: Int

    public init() { (data, height, width, rowBytes) = (nil, 0, 0, 0) }
    public init(data: UnsafeMutableRawPointer!, height: vImagePixelCount, width: vImagePixelCount, rowBytes: Int) {
        (self.data, self.height, self.width, self.rowBytes) = (data, height, width, rowBytes)
    }
}

private func convert<From, To>(
    _ source: vImage_Buffer, _ target: vImage_Buffer, _ change: (From) -> To
) -> vImage_Error {
    guard source.height >= target.height, source.width >= target.width else { return kvImageRoiLargerThanInputBuffer }
    for row in 0..<Int(target.height) {
        let from = source.data + row * source.rowBytes
        let to = target.data + row * target.rowBytes
        for column in 0..<Int(target.width) {
            let value = change(from.loadUnaligned(fromByteOffset: column * MemoryLayout<From>.stride, as: From.self))
            to.storeBytes(of: value, toByteOffset: column * MemoryLayout<To>.stride, as: To.self)
        }
    }
    return kvImageNoError
}

/// Single to half precision, to the nearest, ties to even.
@discardableResult
public func vImageConvert_PlanarFtoPlanar16F(
    _ src: UnsafePointer<vImage_Buffer>, _ dest: UnsafePointer<vImage_Buffer>, _ flags: vImage_Flags
) -> vImage_Error {
    convert(src.pointee, dest.pointee) { (value: Float) -> UInt16 in _openPeachHalf(value) }
}

@discardableResult
public func vImageConvert_Planar16FtoPlanarF(
    _ src: UnsafePointer<vImage_Buffer>, _ dest: UnsafePointer<vImage_Buffer>, _ flags: vImage_Flags
) -> vImage_Error {
    convert(src.pointee, dest.pointee) { (bits: UInt16) -> Float in _openPeachHalf(bits) }
}
