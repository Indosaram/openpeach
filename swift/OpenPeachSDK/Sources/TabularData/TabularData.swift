// Clean-room TabularData for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: data. Coverage rationale: data-frame API for analysis apps
// Key surface: DataFrame real in-memory columnar store.

import Foundation

public enum ColumnValue: Sendable, Hashable {
    case int(Int)
    case double(Double)
    case string(String)
    case bool(Bool)
    case date(Date)
    case null

    public var intValue: Int? { if case .int(let v) = self { return v }; return nil }
    public var doubleValue: Double? { if case .double(let v) = self { return v }; return nil }
    public var stringValue: String? { if case .string(let v) = self { return v }; return nil }
    public var boolValue: Bool? { if case .bool(let v) = self { return v }; return nil }
}

public struct AnyColumn: Sendable {
    public let name: String
    public let values: [ColumnValue]
    public init(name: String, values: [ColumnValue]) { (self.name, self.values) = (name, values) }
    public var count: Int { values.count }
}

public struct DataFrame: Sendable {
    public private(set) var columns: [AnyColumn] = []
    public init() {}
    public init(columns: [AnyColumn]) { self.columns = columns }
    public var isEmpty: Bool { columns.allSatisfy { $0.count == 0 } }
    public var rows: Int { columns.first?.count ?? 0 }
    public mutating func append(column: AnyColumn) { columns.append(column) }
    public func column(named name: String) -> AnyColumn? { columns.first { $0.name == name } }
    public func row(_ index: Int) -> [String: ColumnValue] {
        var out: [String: ColumnValue] = [:]
        for c in columns where index < c.count { out[c.name] = c.values[index] }
        return out
    }
}
