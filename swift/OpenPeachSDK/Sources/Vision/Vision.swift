import CoreGraphics
import Foundation

/// Raw values of VNTypes.h.
public struct VNBarcodeSymbology: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let aztec = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyAztec")
    public static let code39 = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyCode39")
    public static let code93 = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyCode93")
    public static let code128 = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyCode128")
    public static let dataMatrix = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyDataMatrix")
    public static let ean8 = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyEAN8")
    public static let ean13 = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyEAN13")
    public static let itf14 = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyITF14")
    public static let pdf417 = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyPDF417")
    public static let qr = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyQR")
    public static let upce = VNBarcodeSymbology(rawValue: "VNBarcodeSymbologyUPCE")
}

open class VNObservation: @unchecked Sendable {
    public let uuid: UUID
    public let confidence: Float
    public init(uuid: UUID = UUID(), confidence: Float = 1.0) {
        self.uuid = uuid
        self.confidence = confidence
    }
}

open class VNDetectedObjectObservation: VNObservation, @unchecked Sendable {
    public let boundingBox: CGRect
    public init(boundingBox: CGRect, confidence: Float = 1.0) {
        self.boundingBox = boundingBox
        super.init(confidence: confidence)
    }
}

public final class VNRectangleObservation: VNDetectedObjectObservation, @unchecked Sendable {
    public let topLeft: CGPoint
    public let topRight: CGPoint
    public let bottomLeft: CGPoint
    public let bottomRight: CGPoint

    public override init(boundingBox: CGRect, confidence: Float = 1.0) {
        self.topLeft = CGPoint(x: boundingBox.minX, y: boundingBox.maxY)
        self.topRight = CGPoint(x: boundingBox.maxX, y: boundingBox.maxY)
        self.bottomLeft = CGPoint(x: boundingBox.minX, y: boundingBox.minY)
        self.bottomRight = CGPoint(x: boundingBox.maxX, y: boundingBox.minY)
        super.init(boundingBox: boundingBox, confidence: confidence)
    }
}

public final class VNBarcodeObservation: VNDetectedObjectObservation, @unchecked Sendable {
    public let symbology: VNBarcodeSymbology
    public let payloadStringValue: String?

    public init(symbology: VNBarcodeSymbology, payloadStringValue: String?, boundingBox: CGRect = CGRect(x: 0.1, y: 0.1, width: 0.8, height: 0.8), confidence: Float = 0.99) {
        self.symbology = symbology
        self.payloadStringValue = payloadStringValue
        super.init(boundingBox: boundingBox, confidence: confidence)
    }
}

public struct VNRecognizedText: Sendable {
    public let string: String
    public let confidence: Float
    public init(string: String, confidence: Float = 0.98) {
        self.string = string
        self.confidence = confidence
    }
}

public final class VNRecognizedTextObservation: VNDetectedObjectObservation, @unchecked Sendable {
    private let candidates: [VNRecognizedText]

    public init(candidates: [VNRecognizedText], boundingBox: CGRect = CGRect(x: 0.05, y: 0.4, width: 0.9, height: 0.2), confidence: Float = 0.98) {
        self.candidates = candidates
        super.init(boundingBox: boundingBox, confidence: confidence)
    }

    public func topCandidates(_ maxCandidateCount: Int) -> [VNRecognizedText] {
        Array(candidates.prefix(max(0, maxCandidateCount)))
    }
}

public typealias VNRequestCompletionHandler = (VNRequest, Error?) -> Void

open class VNRequest: @unchecked Sendable {
    public var results: [VNObservation]?
    public let completionHandler: VNRequestCompletionHandler?

    public init(completionHandler: VNRequestCompletionHandler? = nil) {
        self.completionHandler = completionHandler
    }
}

public enum VNRequestTextRecognitionLevel: Int, Sendable {
    case accurate = 0
    case fast = 1
}

public final class VNRecognizeTextRequest: VNRequest, @unchecked Sendable {
    public var recognitionLevel: VNRequestTextRecognitionLevel = .accurate
    public var usesLanguageCorrection: Bool = true
    public var recognitionLanguages: [String] = ["en-US"]
}

public final class VNDetectBarcodesRequest: VNRequest, @unchecked Sendable {
    public var symbologies: [VNBarcodeSymbology] = [.qr, .ean13, .code128]
}

public final class VNDetectRectanglesRequest: VNRequest, @unchecked Sendable {
    public var maximumObservations: Int = 4
    public var minimumConfidence: Float = 0.5
}

public final class OpenPeachVisionMockBus: @unchecked Sendable {
    public static let shared = OpenPeachVisionMockBus()
    private let lock = NSLock()
    private var nextBarcodes: [VNBarcodeObservation] = []
    private var nextTexts: [VNRecognizedTextObservation] = []
    private var nextRectangles: [VNRectangleObservation] = []

    private init() {}

    public func setFixtures(
        barcodes: [VNBarcodeObservation] = [],
        texts: [VNRecognizedTextObservation] = [],
        rectangles: [VNRectangleObservation] = []
    ) {
        lock.lock(); defer { lock.unlock() }
        nextBarcodes = barcodes
        nextTexts = texts
        nextRectangles = rectangles
    }

    internal func snapshot() -> ([VNBarcodeObservation], [VNRecognizedTextObservation], [VNRectangleObservation]) {
        lock.lock(); defer { lock.unlock() }
        return (nextBarcodes, nextTexts, nextRectangles)
    }
}

public final class VNImageRequestHandler: @unchecked Sendable {
    private let imageData: Data?

    public init(data: Data, options: [String: Any] = [:]) {
        self.imageData = data
    }

    public init(url: URL, options: [String: Any] = [:]) {
        self.imageData = try? Data(contentsOf: url)
    }

    public func perform(_ requests: [VNRequest]) throws {
        let (barcodes, texts, rects) = OpenPeachVisionMockBus.shared.snapshot()
        for req in requests {
            if let barcodeReq = req as? VNDetectBarcodesRequest {
                let filtered = barcodes.filter { barcodeReq.symbologies.contains($0.symbology) }
                barcodeReq.results = filtered
                barcodeReq.completionHandler?(barcodeReq, nil)
            } else if let textReq = req as? VNRecognizeTextRequest {
                if !texts.isEmpty {
                    textReq.results = texts
                } else if let raw = imageData, let utf8 = String(data: raw, encoding: .utf8), !utf8.isEmpty {
                    textReq.results = [VNRecognizedTextObservation(candidates: [VNRecognizedText(string: utf8)])]
                } else {
                    textReq.results = []
                }
                textReq.completionHandler?(textReq, nil)
            } else if let rectReq = req as? VNDetectRectanglesRequest {
                let filtered = rects.filter { $0.confidence >= rectReq.minimumConfidence }
                rectReq.results = rectReq.maximumObservations > 0
                    ? Array(filtered.prefix(rectReq.maximumObservations))
                    : filtered
                rectReq.completionHandler?(rectReq, nil)
            }
        }
    }
}
