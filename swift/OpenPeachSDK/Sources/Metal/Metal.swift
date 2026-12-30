import Foundation

/// A GPU as Metal shows it. A browser gives a page WebGL and WebGPU but no Metal device.
public protocol MTLDevice: AnyObject, Sendable {
    var name: String { get }
}

/// Nil, as on hardware without Metal.
public func MTLCreateSystemDefaultDevice() -> (any MTLDevice)? { nil }
