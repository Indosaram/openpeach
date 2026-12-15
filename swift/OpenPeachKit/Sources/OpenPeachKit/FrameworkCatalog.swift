import Foundation

/// Coverage classification for clean-room framework modules in `OpenPeachKit`.
public enum FrameworkCoverageStatus: String, Codable, Equatable, Sendable {
    case implemented
    case partial
    case planned
}

/// Metadata entry describing a clean-room framework module in `OpenPeachKit`.
public struct FrameworkModuleEntry: Codable, Equatable, Sendable {
    public let name: String
    public let category: String
    public let coverage: FrameworkCoverageStatus
    public let symbolCount: Int
    public let symbols: [String]
    public let notes: String

    public init(
        name: String,
        category: String,
        coverage: FrameworkCoverageStatus,
        symbols: [String],
        notes: String
    ) {
        self.name = name
        self.category = category
        self.coverage = coverage
        self.symbolCount = symbols.count
        self.symbols = symbols
        self.notes = notes
    }
}

/// Registry listing clean-room Apple framework modules and coverage status.
public enum FrameworkCatalog {
    public static let modules: [FrameworkModuleEntry] = [
        // MARK: UI & Animation & Core Runtime (4)
        FrameworkModuleEntry(
            name: "UIKit",
            category: "UI",
            coverage: .implemented,
            symbols: [
                "UIView",
                "UILabel",
                "UIButton",
                "UITextField",
                "UIScrollView",
                "UITableView",
                "UIViewController",
                "UINavigationController",
            ],
            notes: "Clean-room imperative UI hierarchy and navigation stack emitting OpenPeach Scene IR."
        ),
        FrameworkModuleEntry(
            name: "SwiftUI",
            category: "UI",
            coverage: .implemented,
            symbols: [
                "OpenPeachView",
                "VStack",
                "HStack",
                "ZStack",
                "Text",
                "Button",
                "List",
                "ScrollView",
                "NavigationStack",
                "glassEffect(material:blurRadius:)",
            ],
            notes: "Declarative clean-room SwiftUI DSL with Liquid Glass surface modifier support."
        ),
        FrameworkModuleEntry(
            name: "CoreAnimation",
            category: "Animation",
            coverage: .implemented,
            symbols: [
                "CALayer",
                "CASpringAnimation",
                "SpringState",
            ],
            notes: "Model/Presentation layer separation and deterministic damped harmonic oscillator spring physics."
        ),
        FrameworkModuleEntry(
            name: "Foundation",
            category: "Runtime",
            coverage: .implemented,
            symbols: [
                "OPUserDefaults",
                "OPURLSessionReplay",
                "OPHTTPResponse",
            ],
            notes: "Deterministic in-memory persistence and recorded HTTP response playback."
        ),

        // MARK: Graphics & Media (9)
        FrameworkModuleEntry(
            name: "CoreGraphics",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "CGPoint",
                "CGSize",
                "CGRect",
                "CGColor",
            ],
            notes: "Clean-room 2D geometry primitives and sRGBA color conversion."
        ),
        FrameworkModuleEntry(
            name: "CoreText",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "CTFramesetter",
                "CTLineMetrics",
            ],
            notes: "Deterministic word-wrapping and typographic line metric estimator."
        ),
        FrameworkModuleEntry(
            name: "AVFoundation",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "AVPlayer",
                "AVPlayerItem",
                "AVPlayerPlaybackState",
            ],
            notes: "Deterministic media playback state machine supporting play, pause, seek, and time advancement."
        ),
        FrameworkModuleEntry(
            name: "CoreMedia",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "CMTime",
            ],
            notes: "Rational media timestamp arithmetic and comparison."
        ),
        FrameworkModuleEntry(
            name: "ImageIO",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "CGImageSource",
                "CGImageProperties",
                "OPImageFormat",
            ],
            notes: "Binary header parser for PNG, JPEG, GIF, and BMP image dimensions and bit depth."
        ),
        FrameworkModuleEntry(
            name: "PDFKit",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "PDFDocument",
                "PDFPage",
            ],
            notes: "In-memory multi-page PDF document model with bounds and text extraction."
        ),
        FrameworkModuleEntry(
            name: "SpriteKit",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "SKScene",
                "SKNode",
            ],
            notes: "2D sprite scene graph with velocity stepping and Scene IR emission."
        ),
        FrameworkModuleEntry(
            name: "SceneKit",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "SCNScene",
                "SCNNode",
                "SCNVector3",
            ],
            notes: "3D scene graph with hierarchical world-position transforms."
        ),
        FrameworkModuleEntry(
            name: "Charts",
            category: "Graphics & Media",
            coverage: .implemented,
            symbols: [
                "Chart",
                "BarMark",
                "Charts",
            ],
            notes: "Declarative Swift Charts bar visualization emitting OpenPeach Scene IR."
        ),

        // MARK: System (5)
        FrameworkModuleEntry(
            name: "Combine",
            category: "System",
            coverage: .implemented,
            symbols: [
                "OPCurrentValueSubject",
                "OPPassthroughSubject",
                "OPAnyCancellable",
            ],
            notes: "Thread-safe reactive publisher/subscriber subjects with deterministic cancellation."
        ),
        FrameworkModuleEntry(
            name: "Network",
            category: "System",
            coverage: .implemented,
            symbols: [
                "OPNWPathMonitor",
                "OPNWPath",
                "OPNWPathStatus",
                "OPNWInterfaceType",
            ],
            notes: "Deterministic network reachability and interface monitoring."
        ),
        FrameworkModuleEntry(
            name: "Security",
            category: "System",
            coverage: .implemented,
            symbols: [
                "OPKeychain",
                "OPKeychainError",
            ],
            notes: "Thread-safe in-memory Keychain credential store scoped by service and account."
        ),
        FrameworkModuleEntry(
            name: "Accelerate",
            category: "System",
            coverage: .implemented,
            symbols: [
                "vDSP",
            ],
            notes: "Vectorized numeric primitives for vector add, subtract, multiply, dot product, mean, and RMS."
        ),
        FrameworkModuleEntry(
            name: "UserNotifications",
            category: "System",
            coverage: .implemented,
            symbols: [
                "OPUNUserNotificationCenter",
                "OPUNNotificationRequest",
                "OPUNNotificationContent",
                "OPUNAuthorizationStatus",
            ],
            notes: "Local notification authorization and deterministic time-interval delivery queue."
        ),

        // MARK: Services & Data (7)
        FrameworkModuleEntry(
            name: "CoreData",
            category: "Services & Data",
            coverage: .implemented,
            symbols: [
                "OPManagedObjectContext",
                "OPManagedObject",
            ],
            notes: "In-memory transactional entity store with insert, fetch, delete, save, and rollback."
        ),
        FrameworkModuleEntry(
            name: "SwiftData",
            category: "Services & Data",
            coverage: .implemented,
            symbols: [
                "OPModelContainer",
                "OPPersistentModel",
            ],
            notes: "Typed Codable persistent model container."
        ),
        FrameworkModuleEntry(
            name: "StoreKit",
            category: "Services & Data",
            coverage: .implemented,
            symbols: [
                "OPStoreTransaction",
                "OPStoreProduct",
                "OPStoreKitSandbox",
                "OPStoreTransactionState",
            ],
            notes: "Deterministic sandbox in-app purchase and entitlement verification flow."
        ),
        FrameworkModuleEntry(
            name: "MapKit",
            category: "Services & Data",
            coverage: .implemented,
            symbols: [
                "OPMapView",
                "OPMKCoordinateRegion",
                "OPMKCoordinateSpan",
                "OPCLLocationCoordinate2D",
                "OPMKPointAnnotation",
            ],
            notes: "Coordinate region and point annotation map view emitting OpenPeach Scene IR."
        ),
        FrameworkModuleEntry(
            name: "WebKit",
            category: "Services & Data",
            coverage: .implemented,
            symbols: [
                "OPWKWebView",
            ],
            notes: "URL/HTML document model with navigation history emitting OpenPeach Scene IR."
        ),
        FrameworkModuleEntry(
            name: "Contacts",
            category: "Services & Data",
            coverage: .implemented,
            symbols: [
                "OPCNContactStore",
                "OPCNContact",
            ],
            notes: "In-memory contact directory with name search."
        ),
        FrameworkModuleEntry(
            name: "HealthKit",
            category: "Services & Data",
            coverage: .implemented,
            symbols: [
                "OPHKHealthStore",
                "OPHKQuantitySample",
                "OPHKQuantityType",
            ],
            notes: "Health quantity sample storage with sum and average aggregation."
        ),
    ]

    /// Alias for all registered clean-room framework modules.
    public static var all: [FrameworkModuleEntry] { modules }

    /// Total number of registered clean-room symbols across all framework modules.
    public static var totalSymbolCount: Int {
        modules.reduce(0) { $0 + $1.symbolCount }
    }

    public static func module(named name: String) -> FrameworkModuleEntry? {
        modules.first { $0.name.caseInsensitiveCompare(name) == .orderedSame }
    }

    public static func summaryJSON() throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        let data = try encoder.encode(modules)
        return String(decoding: data, as: UTF8.self)
    }
}
