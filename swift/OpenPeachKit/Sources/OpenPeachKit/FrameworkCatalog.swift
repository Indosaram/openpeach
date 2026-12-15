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
        self.symbols = symbols
        self.notes = notes
    }
}

/// Registry listing clean-room framework modules and coverage status.
public enum FrameworkCatalog {
    public static let modules: [FrameworkModuleEntry] = [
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
    ]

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
