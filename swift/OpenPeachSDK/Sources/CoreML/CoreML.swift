import CoreVideo
import Foundation
import OpenPeachFoundation

// The data types of Core ML work. Models do not: running one needs Apple's compiled-model runtime, which
// a browser does not have, so loading a model throws.

/// The codes are MLModelError.h's.
public struct MLModelError: Error, Sendable, CustomNSError {
    public enum Code: Int, Sendable {
        case generic = 0, featureType, io = 3, customLayer, customModel, update, parameters
        case modelDecryptionKeyFetch, modelDecryption, modelCollection
        case predictionCancelled
    }
    public let code: Code
    let reason: String
    init(_ code: Code, _ reason: String) { (self.code, self.reason) = (code, reason) }
    public static var errorDomain: String { "com.apple.CoreML" }
    public var errorCode: Int { code.rawValue }
    public var errorUserInfo: [String: Any] { [NSLocalizedDescriptionKey: reason] }
}

public enum MLComputeUnits: Int, Sendable { case cpuOnly = 0, cpuAndGPU, all, cpuAndNeuralEngine }

public struct MLOptimizationHints: Hashable, Sendable {
    public enum ReshapeFrequency: Sendable { case frequent, infrequent }
    public enum SpecializationStrategy: Sendable { case `default`, fastPrediction }
    public var reshapeFrequency = ReshapeFrequency.frequent
    public var specializationStrategy = SpecializationStrategy.default
    public init() {}
}

open class MLModelConfiguration: NSObject, NSCopying, @unchecked Sendable {
    open var modelDisplayName: String?
    open var computeUnits = MLComputeUnits.all
    open var allowLowPrecisionAccumulationOnGPU = false
    open var optimizationHints = MLOptimizationHints()
    open var functionName: String?
    public override init() { super.init() }
    open func copy(with zone: NSZone? = nil) -> Any {
        let copy = MLModelConfiguration()
        (copy.modelDisplayName, copy.computeUnits, copy.functionName) = (modelDisplayName, computeUnits, functionName)
        copy.allowLowPrecisionAccumulationOnGPU = allowLowPrecisionAccumulationOnGPU
        copy.optimizationHints = optimizationHints
        return copy
    }
}

// MARK: - Features

public enum MLFeatureType: Int, Sendable {
    case invalid = 0, int64, double, string, image, multiArray, dictionary, sequence, state
}

open class MLFeatureValue: NSObject, @unchecked Sendable {
    public let type: MLFeatureType
    private let value: Any?

    private init(_ type: MLFeatureType, _ value: Any?) {
        (self.type, self.value) = (type, value)
        super.init()
    }
    public convenience init(int64 value: Int64) { self.init(.int64, value) }
    public convenience init(double value: Double) { self.init(.double, value) }
    public convenience init(string value: String) { self.init(.string, value) }
    public convenience init(multiArray value: MLMultiArray) { self.init(.multiArray, value) }
    public convenience init(pixelBuffer value: CVPixelBuffer) { self.init(.image, value) }
    public convenience init(dictionary value: [AnyHashable: NSNumber]) throws { self.init(.dictionary, value) }
    public convenience init(undefined type: MLFeatureType) { self.init(type, nil) }

    open var isUndefined: Bool { value == nil }
    open var int64Value: Int64 { value as? Int64 ?? 0 }
    open var doubleValue: Double { value as? Double ?? 0 }
    open var stringValue: String { value as? String ?? "" }
    open var multiArrayValue: MLMultiArray? { value as? MLMultiArray }
    open var dictionaryValue: [AnyHashable: NSNumber] { value as? [AnyHashable: NSNumber] ?? [:] }
    open var imageBufferValue: CVPixelBuffer? { type == .image ? value.map { $0 as! CVPixelBuffer } : nil }
}

public protocol MLFeatureProvider: AnyObject {
    var featureNames: Set<String> { get }
    func featureValue(for featureName: String) -> MLFeatureValue?
}

open class MLDictionaryFeatureProvider: NSObject, MLFeatureProvider, @unchecked Sendable {
    public let dictionary: [String: MLFeatureValue]

    public init(dictionary: [String: Any]) throws {
        self.dictionary = try dictionary.mapValues { value in
            switch value {
            case let value as MLFeatureValue: value
            case let value as MLMultiArray: MLFeatureValue(multiArray: value)
            case let value as String: MLFeatureValue(string: value)
            case let value as Int: MLFeatureValue(int64: Int64(value))
            case let value as Int64: MLFeatureValue(int64: value)
            case let value as Double: MLFeatureValue(double: value)
            case let value as Float: MLFeatureValue(double: Double(value))
            case let value as [AnyHashable: NSNumber]: try MLFeatureValue(dictionary: value)
            default: throw MLModelError(.featureType, "\(Swift.type(of: value)) is not a type of feature")
            }
        }
        super.init()
    }
    open var featureNames: Set<String> { Set(dictionary.keys) }
    open func featureValue(for featureName: String) -> MLFeatureValue? { dictionary[featureName] }
    open subscript(featureName: String) -> MLFeatureValue? { dictionary[featureName] }
}

public protocol MLBatchProvider: AnyObject {
    var count: Int { get }
    func features(at index: Int) -> any MLFeatureProvider
}

open class MLArrayBatchProvider: NSObject, MLBatchProvider {
    public let array: [any MLFeatureProvider]
    public init(array: [any MLFeatureProvider]) {
        self.array = array
        super.init()
    }
    open var count: Int { array.count }
    open func features(at index: Int) -> any MLFeatureProvider { array[index] }
}

// MARK: - Models

public enum MLMultiArrayShapeConstraintType: Int, Sendable { case unspecified = 1, enumerated, range }

open class MLMultiArrayShapeConstraint: NSObject, @unchecked Sendable {
    public let type = MLMultiArrayShapeConstraintType.unspecified
    /// Ranges, one per dimension.
    public let sizeRangeForDimension: [NSValue] = []
    public let enumeratedShapes: [[NSNumber]] = []
}

open class MLMultiArrayConstraint: NSObject, @unchecked Sendable {
    public let shape: [NSNumber] = []
    public let dataType = MLMultiArrayDataType.float32
    public let shapeConstraint = MLMultiArrayShapeConstraint()
}

open class MLFeatureDescription: NSObject, @unchecked Sendable {
    public let name = ""
    public let type = MLFeatureType.invalid
    public let isOptional = false
    public let multiArrayConstraint: MLMultiArrayConstraint? = nil
}

public struct MLModelMetadataKey: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let description = MLModelMetadataKey(rawValue: "MLModelDescriptionKey")
    public static let versionString = MLModelMetadataKey(rawValue: "MLModelVersionStringKey")
    public static let author = MLModelMetadataKey(rawValue: "MLModelAuthorKey")
    public static let license = MLModelMetadataKey(rawValue: "MLModelLicenseKey")
    public static let creatorDefinedKey = MLModelMetadataKey(rawValue: "MLModelCreatorDefinedKey")
}

open class MLModelDescription: NSObject, @unchecked Sendable {
    public let inputDescriptionsByName: [String: MLFeatureDescription] = [:]
    public let outputDescriptionsByName: [String: MLFeatureDescription] = [:]
    public let stateDescriptionsByName: [String: MLFeatureDescription] = [:]
    public let metadata: [MLModelMetadataKey: Any] = [:]
}

open class MLPredictionOptions: NSObject, @unchecked Sendable {
    open var usesCPUOnly = false
    open var outputBackings: [String: Any] = [:]
    public override init() { super.init() }
}

open class MLState: NSObject, @unchecked Sendable {
    open func withMultiArray<R>(for stateName: String, _ body: (MLMultiArray) throws -> R) rethrows -> R {
        preconditionFailure("there is no state without a model")
    }
}

open class MLModelAsset: NSObject, @unchecked Sendable {
    let specification: Data
    public init(specification: Data) throws {
        self.specification = specification
        super.init()
    }
    /// Throws: a compiled model cannot be read here (see `MLModel`).
    public init(url compiledModelURL: URL) throws { throw MLModel.unavailable() }

    open var functionNames: [String] { get async throws { throw MLModel.unavailable() } }
    open var modelDescription: MLModelDescription { get async throws { throw MLModel.unavailable() } }
}

/// None can be made: every way to one throws.
open class MLModel: NSObject, @unchecked Sendable {
    static func unavailable() -> MLModelError { MLModelError(.generic, "Core ML models cannot run in OpenPeach's browser preview") }

    public let modelDescription = MLModelDescription()
    public let configuration: MLModelConfiguration

    public init(contentsOf url: URL, configuration: MLModelConfiguration = MLModelConfiguration()) throws {
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw MLModelError(.io, "\(url.lastPathComponent) does not exist")
        }
        throw Self.unavailable()
    }

    public class func load(
        contentsOf url: URL, configuration: MLModelConfiguration = MLModelConfiguration()
    ) async throws -> MLModel { try MLModel(contentsOf: url, configuration: configuration) }
    public class func load(asset: MLModelAsset, configuration: MLModelConfiguration = MLModelConfiguration()) async throws -> MLModel {
        throw unavailable()
    }
    public class func compileModel(at modelURL: URL) throws -> URL { throw unavailable() }
    public class func compileModel(at modelURL: URL) async throws -> URL { throw unavailable() }

    open func makeState() -> MLState { MLState() }
    open func prediction(from input: any MLFeatureProvider) throws -> any MLFeatureProvider { throw Self.unavailable() }
    open func prediction(from input: any MLFeatureProvider, options: MLPredictionOptions) throws -> any MLFeatureProvider {
        throw Self.unavailable()
    }
    open func prediction(
        from input: any MLFeatureProvider, options: MLPredictionOptions = MLPredictionOptions()
    ) async throws -> any MLFeatureProvider { throw Self.unavailable() }
    open func prediction(from input: any MLFeatureProvider, using state: MLState) throws -> any MLFeatureProvider {
        throw Self.unavailable()
    }
    open func prediction(
        from input: any MLFeatureProvider, using state: MLState, options: MLPredictionOptions
    ) throws -> any MLFeatureProvider { throw Self.unavailable() }
    open func prediction(
        from input: any MLFeatureProvider, using state: MLState, options: MLPredictionOptions = MLPredictionOptions()
    ) async throws -> any MLFeatureProvider { throw Self.unavailable() }
    open func predictions(from inputBatch: any MLBatchProvider, options: MLPredictionOptions) throws -> any MLBatchProvider {
        throw Self.unavailable()
    }
    open func predictions(fromBatch inputBatch: any MLBatchProvider) throws -> any MLBatchProvider { throw Self.unavailable() }
}
