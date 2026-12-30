#if os(WASI)
import Foundation

/// Foundation's JSONSerialization, which also takes a CGFloat for a number. On Apple platforms a CGFloat bridges to
/// NSNumber; swift-corelibs-foundation lists the number types that it writes, and CGFloat isn't one of them.
open class JSONSerialization: Foundation.JSONSerialization {
    open override class func isValidJSONObject(_ obj: Any) -> Bool {
        super.isValidJSONObject(numbered(obj))
    }

    open override class func data(withJSONObject value: Any, options opt: WritingOptions = []) throws -> Data {
        try super.data(withJSONObject: numbered(value), options: opt)
    }

    private class func numbered(_ value: Any) -> Any {
        switch value {
        case let number as CGFloat: Double(number)
        case let object as [String: Any]: object.mapValues(numbered)
        case let array as [Any]: array.map(numbered)
        default: value
        }
    }
}
#endif
