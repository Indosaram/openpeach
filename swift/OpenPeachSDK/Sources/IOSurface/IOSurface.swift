// Clean-room IOSurface for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: gpu. Coverage rationale: zero-copy GPU surface sharing used by video and capture pipelines
// Key surface: IOSurface byte buffer with properties (CPU-backed).

import Foundation
import CoreGraphics

/// CPU-backed IOSurface: a real byte buffer with the documented property model.
public final class IOSurface: @unchecked Sendable {
    public enum PropertyKey: String, Sendable { case width, height, bytesPerElement, pixelFormat }
    public let width: Int
    public let height: Int
    public let bytesPerElement: Int
    private var storage: [UInt8]
    public init(width: Int, height: Int, bytesPerElement: Int) {
        self.width = width
        self.height = height
        self.bytesPerElement = bytesPerElement
        self.storage = [UInt8](repeating: 0, count: width * height * bytesPerElement)
    }
    public var allocationSize: Int { storage.count }
    public func withUnsafeMutableBytes<R>(_ body: (UnsafeMutableRawBufferPointer) throws -> R) rethrows -> R {
        try storage.withUnsafeMutableBytes(body)
    }
}
