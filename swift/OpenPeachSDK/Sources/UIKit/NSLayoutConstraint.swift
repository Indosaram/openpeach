import CoreGraphics
import OpenPeachFoundation

public struct UILayoutPriority: RawRepresentable, Hashable, Comparable, ExpressibleByFloatLiteral, Sendable {
    public let rawValue: Float
    public init(rawValue: Float) { self.rawValue = rawValue }
    public init(_ rawValue: Float) { self.rawValue = rawValue }
    public init(floatLiteral value: Float) { rawValue = value }

    /// UILayoutConstraint.h
    public static let required = UILayoutPriority(1000)
    public static let defaultHigh = UILayoutPriority(750)
    public static let dragThatCanResizeScene = UILayoutPriority(510)
    public static let sceneSizeStayPut = UILayoutPriority(500)
    public static let dragThatCannotResizeScene = UILayoutPriority(490)
    public static let defaultLow = UILayoutPriority(250)
    public static let fittingSizeLevel = UILayoutPriority(50)

    public static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }
    public static func + (lhs: Self, rhs: Float) -> Self { .init(lhs.rawValue + rhs) }
    public static func - (lhs: Self, rhs: Float) -> Self { .init(lhs.rawValue - rhs) }
}

@MainActor
open class UILayoutGuide: NSObject {
    enum Kind {
        /// A region with a size and place of its own.
        case free
        /// The owner inset by what the closure says.
        case inset((UIView) -> UIEdgeInsets)
        case scrollContent
        case scrollFrame
    }

    nonisolated(unsafe) let kind: Kind
    public internal(set) weak var owningView: UIView?
    open var identifier = ""
    var solved = CGRect.zero

    public nonisolated override init() {
        kind = .free
        super.init()
    }

    init(_ kind: Kind, of owner: UIView) {
        self.kind = kind
        owningView = owner
        super.init()
    }

    /// In the owner's coordinates.
    open var layoutFrame: CGRect {
        guard let owner = owningView else { return .zero }
        switch kind {
        case .free: return solved
        case .inset(let insets): return owner.bounds.inset(by: insets(owner))
        case .scrollContent: return CGRect(origin: .zero, size: (owner as? UIScrollView)?.contentSize ?? .zero)
        case .scrollFrame: return owner.bounds
        }
    }
}

@MainActor
open class NSLayoutConstraint: NSObject {
    public enum Relation: Int, Sendable {
        case lessThanOrEqual = -1
        case equal = 0
        case greaterThanOrEqual = 1
    }

    /// NSLayoutConstraint.h
    public enum Attribute: Int, Sendable {
        case left = 1, right, top, bottom, leading, trailing, width, height, centerX, centerY, lastBaseline, firstBaseline
        case notAnAttribute = 0
    }

    public private(set) weak var firstItem: AnyObject?
    public private(set) weak var secondItem: AnyObject?
    private let hasSecond: Bool
    public let firstAttribute: Attribute
    public let secondAttribute: Attribute
    public let relation: Relation
    public let multiplier: CGFloat
    open var constant: CGFloat { didSet { if constant != oldValue { changed() } } }
    open var priority: UILayoutPriority = .required { didSet { if priority != oldValue { changed() } } }
    open var identifier: String?
    fileprivate var _isActive = false
    fileprivate var _activeToken: UInt64 = 0

    public init(
        item view1: Any, attribute attr1: Attribute, relatedBy relation: Relation, toItem view2: Any?,
        attribute attr2: Attribute, multiplier: CGFloat, constant c: CGFloat
    ) {
        firstItem = view1 as AnyObject
        secondItem = view2.map { $0 as AnyObject }
        hasSecond = view2 != nil
        (firstAttribute, secondAttribute) = (attr1, attr2)
        self.relation = relation
        self.multiplier = multiplier
        constant = c
        super.init()
    }

    open var isActive: Bool {
        get { _isActive }
        set {
            guard newValue != _isActive else { return }
            if newValue {
                _isActive = true
                _LayoutSolver.activateConstraint(self)
            } else {
                _isActive = false
                _LayoutSolver.deactivateConstraint(self)
            }
            changed()
        }
    }

    open class func activate(_ constraints: [NSLayoutConstraint]) { constraints.forEach { $0.isActive = true } }
    open class func deactivate(_ constraints: [NSLayoutConstraint]) { constraints.forEach { $0.isActive = false } }

    var isAlive: Bool { firstItem != nil && (!hasSecond || secondItem != nil) }

    private func changed() {
        for item in [firstItem, secondItem] {
            ((item as? UIView) ?? (item as? UILayoutGuide)?.owningView)?._constraintsChanged()
        }
    }
}

// MARK: - Anchors

@MainActor
open class NSLayoutAnchor<AnchorType: AnyObject>: NSObject {
    let item: AnyObject
    let attribute: NSLayoutConstraint.Attribute

    init(_ item: AnyObject, _ attribute: NSLayoutConstraint.Attribute) {
        self.item = item
        self.attribute = attribute
        super.init()
    }

    func make(
        _ relation: NSLayoutConstraint.Relation, _ other: NSLayoutAnchor?, _ multiplier: CGFloat = 1, _ constant: CGFloat = 0
    ) -> NSLayoutConstraint {
        NSLayoutConstraint(
            item: item, attribute: attribute, relatedBy: relation, toItem: other?.item,
            attribute: other?.attribute ?? .notAnAttribute, multiplier: multiplier, constant: constant)
    }

    public func constraint(equalTo anchor: NSLayoutAnchor<AnchorType>) -> NSLayoutConstraint { make(.equal, anchor) }
    public func constraint(greaterThanOrEqualTo anchor: NSLayoutAnchor<AnchorType>) -> NSLayoutConstraint {
        make(.greaterThanOrEqual, anchor)
    }
    public func constraint(lessThanOrEqualTo anchor: NSLayoutAnchor<AnchorType>) -> NSLayoutConstraint {
        make(.lessThanOrEqual, anchor)
    }
    public func constraint(equalTo anchor: NSLayoutAnchor<AnchorType>, constant c: CGFloat) -> NSLayoutConstraint {
        make(.equal, anchor, 1, c)
    }
    public func constraint(greaterThanOrEqualTo anchor: NSLayoutAnchor<AnchorType>, constant c: CGFloat) -> NSLayoutConstraint {
        make(.greaterThanOrEqual, anchor, 1, c)
    }
    public func constraint(lessThanOrEqualTo anchor: NSLayoutAnchor<AnchorType>, constant c: CGFloat) -> NSLayoutConstraint {
        make(.lessThanOrEqual, anchor, 1, c)
    }
}

public final class NSLayoutXAxisAnchor: NSLayoutAnchor<NSLayoutXAxisAnchor> {}
public final class NSLayoutYAxisAnchor: NSLayoutAnchor<NSLayoutYAxisAnchor> {}

public final class NSLayoutDimension: NSLayoutAnchor<NSLayoutDimension> {
    public func constraint(equalToConstant c: CGFloat) -> NSLayoutConstraint { make(.equal, nil, 1, c) }
    public func constraint(greaterThanOrEqualToConstant c: CGFloat) -> NSLayoutConstraint { make(.greaterThanOrEqual, nil, 1, c) }
    public func constraint(lessThanOrEqualToConstant c: CGFloat) -> NSLayoutConstraint { make(.lessThanOrEqual, nil, 1, c) }
    public func constraint(equalTo anchor: NSLayoutDimension, multiplier m: CGFloat, constant c: CGFloat = 0) -> NSLayoutConstraint {
        make(.equal, anchor, m, c)
    }
    public func constraint(greaterThanOrEqualTo anchor: NSLayoutDimension, multiplier m: CGFloat, constant c: CGFloat = 0) -> NSLayoutConstraint {
        make(.greaterThanOrEqual, anchor, m, c)
    }
    public func constraint(lessThanOrEqualTo anchor: NSLayoutDimension, multiplier m: CGFloat, constant c: CGFloat = 0) -> NSLayoutConstraint {
        make(.lessThanOrEqual, anchor, m, c)
    }
}

@MainActor
public protocol _LayoutItem: AnyObject {}

public extension _LayoutItem {
    var leadingAnchor: NSLayoutXAxisAnchor { .init(self, .leading) }
    var trailingAnchor: NSLayoutXAxisAnchor { .init(self, .trailing) }
    var leftAnchor: NSLayoutXAxisAnchor { .init(self, .left) }
    var rightAnchor: NSLayoutXAxisAnchor { .init(self, .right) }
    var centerXAnchor: NSLayoutXAxisAnchor { .init(self, .centerX) }
    var topAnchor: NSLayoutYAxisAnchor { .init(self, .top) }
    var bottomAnchor: NSLayoutYAxisAnchor { .init(self, .bottom) }
    var centerYAnchor: NSLayoutYAxisAnchor { .init(self, .centerY) }
    var widthAnchor: NSLayoutDimension { .init(self, .width) }
    var heightAnchor: NSLayoutDimension { .init(self, .height) }
}

extension UIView: _LayoutItem {}
extension UILayoutGuide: _LayoutItem {}

public extension UIView {
    func addLayoutGuide(_ layoutGuide: UILayoutGuide) { layoutGuide.owningView = self }
    var safeAreaLayoutGuide: UILayoutGuide { UILayoutGuide(.inset { $0.safeAreaInsets }, of: self) }
    var layoutMarginsGuide: UILayoutGuide { layoutGuide(for: .margins()) }

    /// A part of a view that content or a bar is laid out in.
    struct LayoutRegion: Hashable {
        public enum AdaptivityAxis: Hashable, Sendable { case horizontal, vertical }

        enum Kind: Hashable {
            case safeArea
            case margins
            case bar(edge: UInt, extent: CGFloat)
        }
        let kind: Kind

        /// The corners a region adapts to belong to resizable windows, which a phone does not have.
        public static func safeArea(cornerAdaptation: AdaptivityAxis? = nil) -> LayoutRegion { .init(kind: .safeArea) }
        public static func margins(cornerAdaptation: AdaptivityAxis? = nil) -> LayoutRegion { .init(kind: .margins) }
        public static func bar(onEdge edge: UIRectEdge, extent: CGFloat) -> LayoutRegion {
            .init(kind: .bar(edge: edge.rawValue, extent: extent))
        }
        /// The two edge types share their raw values in a left-to-right layout.
        public static func bar(onEdge edge: NSDirectionalRectEdge, extent: CGFloat) -> LayoutRegion {
            .init(kind: .bar(edge: edge.rawValue, extent: extent))
        }

        @MainActor
        func insets(in view: UIView) -> UIEdgeInsets {
            var insets = view.safeAreaInsets
            switch kind {
            case .safeArea: break
            case .margins:
                let margins = view.layoutMargins
                insets = UIEdgeInsets(
                    top: insets.top + margins.top, left: insets.left + margins.left, bottom: insets.bottom + margins.bottom,
                    right: insets.right + margins.right)
            case .bar(let edge, let extent):
                // The safe area's strip along one edge. UIKit's header names only the edge and the
                // extent; how a bar region meets the corners of a folding phone was not measured.
                let room = view.bounds.inset(by: insets)
                switch UIRectEdge(rawValue: edge) {
                case .top: insets.bottom += max(0, room.height - extent)
                case .bottom: insets.top += max(0, room.height - extent)
                case .left: insets.right += max(0, room.width - extent)
                default: insets.left += max(0, room.width - extent)
                }
            }
            return insets
        }
    }

    func edgeInsets(for region: LayoutRegion) -> UIEdgeInsets { region.insets(in: self) }
    func layoutGuide(for region: LayoutRegion) -> UILayoutGuide { UILayoutGuide(.inset { region.insets(in: $0) }, of: self) }
}

// MARK: - Solver

/// Places the views that opted out of autoresizing. Every such view and guide has an x, y, width and
/// height; constraints are linear in them. Higher priorities are eliminated first, so a lower one
/// that contradicts them has no effect, and an inequality only takes part once it is violated.
@MainActor
enum _LayoutSolver {
    private static var activeEntries: [(constraint: NSLayoutConstraint, token: UInt64)] = []
    private static var activeCount = 0
    private static var nextToken: UInt64 = 0
    private static var needsCompaction = false

    static var active: [NSLayoutConstraint] {
        compactActive(pruneDead: false)
        return activeEntries.map(\.constraint)
    }

    static func activateConstraint(_ constraint: NSLayoutConstraint) {
        nextToken &+= 1
        if nextToken == 0 { nextToken = 1 }
        constraint._activeToken = nextToken
        activeEntries.append((constraint, nextToken))
        activeCount += 1
    }

    static func deactivateConstraint(_ constraint: NSLayoutConstraint) {
        constraint._activeToken = 0
        activeCount -= 1
        if activeCount == 0 {
            activeEntries.removeAll(keepingCapacity: true)
            needsCompaction = false
        } else {
            needsCompaction = true
            if activeEntries.count > max(64, activeCount * 2) {
                compactActive(pruneDead: false)
            }
        }
    }

    private static func compactActive(pruneDead: Bool) {
        guard needsCompaction || pruneDead else { return }
        activeEntries.removeAll { entry in
            let constraint = entry.constraint
            guard constraint._isActive && constraint._activeToken == entry.token else { return true }
            if pruneDead && !constraint.isAlive {
                constraint._isActive = false
                constraint._activeToken = 0
                activeCount -= 1
                return true
            }
            return false
        }
        needsCompaction = false
    }

    private struct Term {
        var parts: [Int: Double] = [:]
        var constant = 0.0

        static func + (lhs: Term, rhs: Term) -> Term {
            Term(parts: lhs.parts.merging(rhs.parts, uniquingKeysWith: +), constant: lhs.constant + rhs.constant)
        }
        static func * (lhs: Term, rhs: Double) -> Term {
            Term(parts: lhs.parts.mapValues { $0 * rhs }, constant: lhs.constant * rhs)
        }
    }

    /// `term` (<=, =, >=) 0
    private struct Rule {
        let term: Term
        let relation: NSLayoutConstraint.Relation
        let priority: Float
    }

    private struct System {
        /// pivot variable = the other variables and a constant
        var rows: [Int: Term] = [:]
        /// inverted index: variable -> set of pivot row keys whose `parts` reference that variable
        var varToRows: [Int: Set<Int>] = [:]

        func reduced(_ term: Term) -> Term {
            var parts: [Int: Double] = [:]
            var constant = term.constant
            for (key, factor) in term.parts {
                if let row = rows[key] {
                    constant += row.constant * factor
                    for (varKey, coeff) in row.parts {
                        parts[varKey, default: 0.0] += coeff * factor
                    }
                } else {
                    parts[key, default: 0.0] += factor
                }
            }
            parts = parts.filter { abs($0.value) > 1e-9 }
            return Term(parts: parts, constant: constant)
        }

        private static func substitute(
            into other: inout Term,
            pivotKey: Int,
            row: Term,
            rowKey: Int,
            varToRows: inout [Int: Set<Int>]
        ) {
            guard let factor = other.parts.removeValue(forKey: pivotKey) else { return }
            other.constant += row.constant * factor
            for (varKey, coeff) in row.parts {
                let updated = (other.parts[varKey] ?? 0.0) + coeff * factor
                if abs(updated) > 1e-9 {
                    other.parts[varKey] = updated
                    varToRows[varKey, default: []].insert(rowKey)
                } else if other.parts.removeValue(forKey: varKey) != nil {
                    varToRows[varKey]?.remove(rowKey)
                }
            }
        }

        mutating func require(_ term: Term) {
            let left = reduced(term)
            // Nothing left to choose: it holds already or contradicts something more important.
            guard let pivot = left.parts.max(by: { (abs($0.value), $1.key) < (abs($1.value), $0.key) }) else { return }
            let pivotKey = pivot.key
            let invNegPivot = -1.0 / pivot.value
            var row = Term(constant: left.constant * invNegPivot)
            row.parts.reserveCapacity(left.parts.count - 1)
            for (varKey, coeff) in left.parts where varKey != pivotKey {
                let scaled = coeff * invNegPivot
                if abs(scaled) > 1e-9 {
                    row.parts[varKey] = scaled
                }
            }
            if let dependentRows = varToRows.removeValue(forKey: pivotKey) {
                for rowKey in dependentRows where rows[rowKey] != nil {
                    Self.substitute(
                        into: &rows[rowKey]!,
                        pivotKey: pivotKey,
                        row: row,
                        rowKey: rowKey,
                        varToRows: &varToRows)
                }
            }
            for varKey in row.parts.keys {
                varToRows[varKey, default: []].insert(pivotKey)
            }
            rows[pivotKey] = row
        }

        /// What nothing determines is 0.
        func value(_ term: Term) -> Double {
            var constant = term.constant
            for (key, factor) in term.parts {
                if let row = rows[key] { constant += row.constant * factor }
            }
            return constant
        }

        func value(of variable: Int) -> Double { rows[variable]?.constant ?? 0.0 }
    }

    @MainActor private struct Problem {
        let host: UIView
        var indices: [ObjectIdentifier: Int] = [:]
        var views: [UIView] = []
        var guides: [UILayoutGuide] = []

        mutating func add(_ item: AnyObject) { indices[ObjectIdentifier(item)] = indices.count * 4 }

        /// x, y, width and height of an item in the host's coordinates, or nil if it is not below it.
        func frame(of item: AnyObject) -> [Term]? {
            if let index = indices[ObjectIdentifier(item)] { return (0..<4).map { Term(parts: [index + $0: 1]) } }
            if let guide = item as? UILayoutGuide, let owner = guide.owningView {
                switch guide.kind {
                case .inset(let insets):
                    guard var frame = frame(of: owner) else { return nil }
                    let inset = insets(owner)
                    frame[0].constant += inset.left
                    frame[1].constant += inset.top
                    frame[2].constant -= inset.left + inset.right
                    frame[3].constant -= inset.top + inset.bottom
                    return frame
                case .scrollFrame: return frame(of: owner)
                case .free, .scrollContent: return nil
                }
            }
            guard let view = item as? UIView, view === host || view.isDescendant(of: host) else { return nil }
            let rect = view === host ? host.bounds : view.convert(view.bounds, to: host)
            return [rect.minX, rect.minY, rect.width, rect.height].map { Term(constant: Double($0)) }
        }

        func value(_ item: AnyObject, _ attribute: NSLayoutConstraint.Attribute) -> Term? {
            guard let frame = frame(of: item) else { return nil }
            switch attribute {
            case .left, .leading: return frame[0]
            case .right, .trailing: return frame[0] + frame[2]
            case .top: return frame[1]
            case .bottom, .lastBaseline, .firstBaseline: return frame[1] + frame[3]
            case .width: return frame[2]
            case .height: return frame[3]
            case .centerX: return frame[0] + frame[2] * 0.5
            case .centerY: return frame[1] + frame[3] * 0.5
            case .notAnAttribute: return Term()
            }
        }
    }

    /// Lays out what `host` is responsible for: the constrained views below it, down to the next scroll view.
    static func layOut(_ host: UIView) {
        guard activeCount > 0 else { return }
        compactActive(pruneDead: true)
        guard !activeEntries.isEmpty, host.translatesAutoresizingMaskIntoConstraints || host is UIScrollView || host.superview == nil
        else { return }
        var problem = Problem(host: host)
        func collect(_ view: UIView) {
            for child in view.subviews where !child.translatesAutoresizingMaskIntoConstraints {
                problem.add(child)
                problem.views.append(child)
                if !(child is UIScrollView) { collect(child) }
            }
        }
        collect(host)
        for entry in activeEntries {
            let constraint = entry.constraint
            for case let guide as UILayoutGuide in [constraint.firstItem, constraint.secondItem].compactMap(\.self)
            where problem.indices[ObjectIdentifier(guide)] == nil {
                guard let owner = guide.owningView else { continue }
                switch guide.kind {
                case .free where owner === host || (owner.isDescendant(of: host) && problem.indices[ObjectIdentifier(owner)] != nil):
                    problem.add(guide)
                    problem.guides.append(guide)
                case .scrollContent where owner === host:
                    problem.add(guide)
                    problem.guides.append(guide)
                default: break
                }
            }
        }
        guard !problem.views.isEmpty || !problem.guides.isEmpty else { return }

        var rules: [Rule] = []
        for entry in activeEntries {
            let constraint = entry.constraint
            guard let first = constraint.firstItem, let left = problem.value(first, constraint.firstAttribute) else { continue }
            var right = Term()
            if let second = constraint.secondItem {
                guard let value = problem.value(second, constraint.secondAttribute) else { continue }
                right = value * Double(constraint.multiplier)
            }
            right.constant += Double(constraint.constant)
            let term = left + right * -1
            guard !term.parts.isEmpty else { continue }
            rules.append(Rule(term: term, relation: constraint.relation, priority: constraint.priority.rawValue))
        }
        for view in problem.views {
            let index = problem.indices[ObjectIdentifier(view)]!
            let own = view.intrinsicContentSize
            for (offset, size, axis) in [(2, own.width, NSLayoutConstraint.Axis.horizontal), (3, own.height, .vertical)] {
                rules.append(Rule(term: Term(parts: [index + offset: 1]), relation: .greaterThanOrEqual, priority: 1000))
                guard size != UIView.noIntrinsicMetric else { continue }
                let term = Term(parts: [index + offset: 1], constant: -Double(size))
                rules.append(Rule(term: term, relation: .lessThanOrEqual, priority: view.contentHuggingPriority(for: axis).rawValue))
                rules.append(Rule(
                    term: term, relation: .greaterThanOrEqual,
                    priority: view.contentCompressionResistancePriority(for: axis).rawValue))
            }
        }
        for guide in problem.guides {
            guard case .scrollContent = guide.kind else { continue }
            let index = problem.indices[ObjectIdentifier(guide)]!
            for offset in 0..<2 { rules.append(Rule(term: Term(parts: [index + offset: 1]), relation: .equal, priority: 1000)) }
        }
        let order = rules.indices.sorted { (-rules[$0].priority, $0) < (-rules[$1].priority, $1) }

        var taken = [Bool](repeating: false, count: rules.count)
        var system = System()
        var maxOrderPos = -1
        for (pos, index) in order.enumerated() where rules[index].relation == .equal {
            taken[index] = true
            system.require(rules[index].term)
            maxOrderPos = pos
        }
        while true {
            var brokenPos: Int?
            for (pos, index) in order.enumerated() where !taken[index] {
                let value = system.value(rules[index].term)
                if rules[index].relation == .lessThanOrEqual ? value > 1e-6 : value < -1e-6 {
                    brokenPos = pos
                    break
                }
            }
            guard let brokenPos else { break }
            let broken = order[brokenPos]
            taken[broken] = true
            if brokenPos > maxOrderPos {
                system.require(rules[broken].term)
                maxOrderPos = brokenPos
            } else {
                system = System()
                for index in order where taken[index] { system.require(rules[index].term) }
            }
        }

        func solved(_ item: AnyObject) -> CGRect {
            let index = problem.indices[ObjectIdentifier(item)]!
            return CGRect(
                x: CGFloat(system.value(of: index)),
                y: CGFloat(system.value(of: index + 1)),
                width: CGFloat(system.value(of: index + 2)),
                height: CGFloat(system.value(of: index + 3)))
        }
        for view in problem.views {
            var frame = solved(view)
            if let parent = view.superview, parent !== host, problem.indices[ObjectIdentifier(parent)] != nil {
                let around = solved(parent)
                frame.origin.x += parent.bounds.minX - around.minX
                frame.origin.y += parent.bounds.minY - around.minY
            }
            // A transform (zooming) applies on top of the solved place.
            let size = frame.size
            if view.bounds.size != size { view.bounds.size = size }
            if view.transform.isIdentity {
                let center = CGPoint(x: frame.midX, y: frame.midY)
                if view.center != center { view.center = center }
            }
        }
        for guide in problem.guides {
            let frame = solved(guide)
            if case .scrollContent = guide.kind, let scroll = host as? UIScrollView {
                let size = CGSize(width: frame.width * scroll.zoomScale, height: frame.height * scroll.zoomScale)
                if scroll.contentSize != size { scroll.contentSize = size }
            } else if let owner = guide.owningView {
                guide.solved = owner === host ? frame : {
                    let around = solved(owner)
                    return frame.offsetBy(dx: owner.bounds.minX - around.minX, dy: owner.bounds.minY - around.minY)
                }()
            }
        }
    }
}

public extension NSLayoutConstraint {
    enum Axis: Int, Sendable {
        case horizontal = 0
        case vertical = 1
    }
}
