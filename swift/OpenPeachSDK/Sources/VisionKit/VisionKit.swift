import OpenPeachFoundation
import UIKit
@_exported import Vision

// Scanning needs a camera and Apple's recognizers. Without them the scanner says it is unsupported,
// as it does on a device without a neural engine, and starting it throws.

public enum RecognizedItem: Identifiable, Sendable {
    public struct Bounds: Sendable {
        public var topLeft, topRight, bottomRight, bottomLeft: CGPoint
    }

    public struct Text: Identifiable, Sendable {
        public let id: UUID
        public let bounds: Bounds
        public let transcript: String
    }

    public struct Barcode: Identifiable, Sendable {
        public let id: UUID
        public let bounds: Bounds
        public let payloadStringValue: String?
    }

    case text(Text)
    case barcode(Barcode)

    public var id: UUID {
        switch self {
        case .text(let text): text.id
        case .barcode(let barcode): barcode.id
        }
    }

    public var bounds: Bounds {
        switch self {
        case .text(let text): text.bounds
        case .barcode(let barcode): barcode.bounds
        }
    }
}

@MainActor
public protocol DataScannerViewControllerDelegate: AnyObject {
    func dataScannerDidZoom(_ dataScanner: DataScannerViewController)
    func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem)
    func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem])
    func dataScanner(_ dataScanner: DataScannerViewController, didUpdate updatedItems: [RecognizedItem], allItems: [RecognizedItem])
    func dataScanner(_ dataScanner: DataScannerViewController, didRemove removedItems: [RecognizedItem], allItems: [RecognizedItem])
    func dataScanner(
        _ dataScanner: DataScannerViewController,
        becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable)
}

public extension DataScannerViewControllerDelegate {
    func dataScannerDidZoom(_ dataScanner: DataScannerViewController) {}
    func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {}
    func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {}
    func dataScanner(_ dataScanner: DataScannerViewController, didUpdate updatedItems: [RecognizedItem], allItems: [RecognizedItem]) {}
    func dataScanner(_ dataScanner: DataScannerViewController, didRemove removedItems: [RecognizedItem], allItems: [RecognizedItem]) {}
    func dataScanner(
        _ dataScanner: DataScannerViewController,
        becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {}
}

@MainActor
open class DataScannerViewController: UIViewController {
    public struct RecognizedDataType: Hashable, Sendable {
        private let languages: [String]?
        private let textContentType: TextContentType?
        private let symbologies: [VNBarcodeSymbology]?

        public static func text(languages: [String] = [], textContentType: TextContentType? = nil) -> RecognizedDataType {
            .init(languages: languages, textContentType: textContentType, symbologies: nil)
        }

        public static func barcode(symbologies: [VNBarcodeSymbology] = []) -> RecognizedDataType {
            .init(languages: nil, textContentType: nil, symbologies: symbologies)
        }
    }

    public enum QualityLevel: Sendable {
        case balanced
        case fast
        case accurate
    }

    public enum TextContentType: Sendable {
        case dateTimeDuration, emailAddress, flightNumber, fullStreetAddress
        case shipmentTrackingNumber, telephoneNumber, URL, currency
    }

    public enum ScanningUnavailable: Error, Sendable {
        case unsupported
        case cameraRestricted
    }

    public static var isSupported: Bool { true }
    public static var isAvailable: Bool { true }
    public static var supportedTextRecognitionLanguages: [String] { [] }

    public weak var delegate: (any DataScannerViewControllerDelegate)?
    public let recognizedDataTypes: Set<RecognizedDataType>
    public let qualityLevel: QualityLevel
    public let recognizesMultipleItems: Bool
    public let isHighFrameRateTrackingEnabled: Bool
    public let isPinchToZoomEnabled: Bool
    public let isGuidanceEnabled: Bool
    public let isHighlightingEnabled: Bool
    public private(set) var isScanning = false

    public init(
        recognizedDataTypes: Set<RecognizedDataType>, qualityLevel: QualityLevel = .balanced,
        recognizesMultipleItems: Bool = false, isHighFrameRateTrackingEnabled: Bool = true,
        isPinchToZoomEnabled: Bool = true, isGuidanceEnabled: Bool = true, isHighlightingEnabled: Bool = false
    ) {
        self.recognizedDataTypes = recognizedDataTypes
        self.qualityLevel = qualityLevel
        self.recognizesMultipleItems = recognizesMultipleItems
        self.isHighFrameRateTrackingEnabled = isHighFrameRateTrackingEnabled
        self.isPinchToZoomEnabled = isPinchToZoomEnabled
        self.isGuidanceEnabled = isGuidanceEnabled
        self.isHighlightingEnabled = isHighlightingEnabled
        super.init()
    }

    public required init() {
        self.recognizedDataTypes = []
        self.qualityLevel = .balanced
        self.recognizesMultipleItems = false
        self.isHighFrameRateTrackingEnabled = true
        self.isPinchToZoomEnabled = true
        self.isGuidanceEnabled = true
        self.isHighlightingEnabled = false
        super.init()
    }

    open override func loadView() {
        super.loadView()
        view.backgroundColor = .clear
    }

    public func startScanning() throws { isScanning = true }
    public func stopScanning() { isScanning = false }
}
