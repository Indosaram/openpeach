import Foundation

#if os(WASI)

extension Bundle {
    /// Fallback `Bundle.module` for WASI builds when a target does not synthesize a resource bundle.
    public static var module: Bundle { .main }
}

extension String {
    /// Clean-room WASI implementation of Foundation's `String.LocalizationValue`.
    public struct LocalizationValue: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, Equatable, Hashable, Sendable {
        public let key: String

        public init(_ value: String) {
            self.key = value
        }

        public init(stringLiteral value: String) {
            self.key = value
        }

        public init(stringInterpolation: StringInterpolation) {
            self.key = stringInterpolation.output
        }

        public struct StringInterpolation: StringInterpolationProtocol, Sendable {
            fileprivate var output: String = ""

            public init(literalCapacity: Int, interpolationCount: Int) {
                self.output.reserveCapacity(literalCapacity + interpolationCount * 8)
            }

            public mutating func appendLiteral(_ literal: String) {
                output.append(literal)
            }

            public mutating func appendInterpolation(_ value: String) {
                output.append(value)
            }

            public mutating func appendInterpolation(_ value: Substring) {
                output.append(contentsOf: value)
            }

            public mutating func appendInterpolation(_ value: Int) {
                output.append(String(value))
            }

            public mutating func appendInterpolation(_ value: Double) {
                output.append(String(value))
            }

            public mutating func appendInterpolation(_ value: Float) {
                output.append(String(value))
            }

            public mutating func appendInterpolation<T: CustomStringConvertible>(_ value: T) {
                output.append(value.description)
            }

            public mutating func appendInterpolation<T>(_ value: T) {
                output.append(String(describing: value))
            }

            public mutating func appendInterpolation<T: CVarArg>(_ value: T, specifier: String) {
                output.append(String(format: specifier, value))
            }

            public mutating func appendInterpolation(_ value: Int, specifier: String) {
                output.append(String(format: specifier, value))
            }

            public mutating func appendInterpolation(_ value: Double, specifier: String) {
                output.append(String(format: specifier, value))
            }

            public mutating func appendInterpolation(_ value: Float, specifier: String) {
                output.append(String(format: specifier, Double(value)))
            }
        }
    }

    public init(
        localized keyAndValue: String.LocalizationValue,
        table: String? = nil,
        bundle: Bundle? = nil,
        locale: Locale = .current,
        comment: StaticString? = nil
    ) {
        _ = table
        _ = bundle
        _ = locale
        _ = comment
        self = keyAndValue.key
    }

    public init(
        localized key: StaticString,
        defaultValue: String.LocalizationValue,
        table: String? = nil,
        bundle: Bundle? = nil,
        locale: Locale = .current,
        comment: StaticString? = nil
    ) {
        _ = key
        _ = table
        _ = bundle
        _ = locale
        _ = comment
        self = defaultValue.key
    }

    public init(localized resource: LocalizedStringResource) {
        self = resource.defaultValue.key
    }
}

public struct LocalizedStringResource: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, Equatable, Hashable, Sendable {
    public enum BundleDescription: Equatable, Hashable, @unchecked Sendable {
        case main
        case atURL(URL)
        case forClass(AnyClass)

        public static func == (lhs: BundleDescription, rhs: BundleDescription) -> Bool {
            switch (lhs, rhs) {
            case (.main, .main): return true
            case let (.atURL(a), .atURL(b)): return a == b
            case let (.forClass(a), .forClass(b)): return ObjectIdentifier(a) == ObjectIdentifier(b)
            default: return false
            }
        }

        public func hash(into hasher: inout Hasher) {
            switch self {
            case .main:
                hasher.combine(0)
            case let .atURL(url):
                hasher.combine(1)
                hasher.combine(url)
            case let .forClass(cls):
                hasher.combine(2)
                hasher.combine(ObjectIdentifier(cls))
            }
        }
    }

    public let key: String
    public let defaultValue: String.LocalizationValue
    public let table: String?
    public var locale: Locale
    public let bundle: BundleDescription

    public init(
        _ key: StaticString,
        defaultValue: String.LocalizationValue? = nil,
        table: String? = nil,
        locale: Locale = .current,
        bundle: BundleDescription = .main,
        comment: StaticString? = nil
    ) {
        _ = comment
        let keyString = String(describing: key)
        self.key = keyString
        self.defaultValue = defaultValue ?? String.LocalizationValue(keyString)
        self.table = table
        self.locale = locale
        self.bundle = bundle
    }

    public init(stringLiteral value: String) {
        self.key = value
        self.defaultValue = String.LocalizationValue(value)
        self.table = nil
        self.locale = .current
        self.bundle = .main
    }

    public init(stringInterpolation: String.LocalizationValue.StringInterpolation) {
        let val = String.LocalizationValue(stringInterpolation: stringInterpolation)
        self.key = val.key
        self.defaultValue = val
        self.table = nil
        self.locale = .current
        self.bundle = .main
    }
}

public extension Measurement {
    func formatted() -> String {
        "\(value) \(unit.symbol)"
    }
}

#endif

public extension AttributeScopes {
    struct OpenPeachTextAttributes: AttributeScope {
        public let kern: KernAttribute
    }
}

public enum KernAttribute: CodableAttributedStringKey {
    public typealias Value = Double
    public static let name = "OpenPeachKern"
}

public extension AttributeDynamicLookup {
    subscript<T: AttributedStringKey>(dynamicMember keyPath: KeyPath<AttributeScopes.OpenPeachTextAttributes, T>) -> T {
        self[T.self]
    }
}
