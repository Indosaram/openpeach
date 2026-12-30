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
        get { _LayoutSolver.active.contains { $0 === self } }
        set {
            guard newValue != isActive else { return }
            if newValue { _LayoutSolver.active.append(self) } else { _LayoutSolver.active.removeAll { $0 === self } }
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
    static var active: [NSLayoutConstraint] = []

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

        func reduced(_ term: Term) -> Term {
            var result = Term(constant: term.constant)
            for (key, factor) in term.parts { result = result + (rows[key] ?? Term(parts: [key: 1])) * factor }
            result.parts = result.parts.filter { abs($0.value) > 1e-9 }
            return result
        }

        mutating func require(_ term: Term) {
            let left = reduced(term)
            // Nothing left to choose: it holds already or contradicts something more important.
            guard let pivot = left.parts.max(by: { (abs($0.value), $1.key) < (abs($1.value), $0.key) }) else { return }
            var row = left * (-1 / pivot.value)
            row.parts[pivot.key] = nil
            for (key, other) in rows {
                guard let factor = other.parts[pivot.key] else { continue }
                var next = other
                next.parts[pivot.key] = nil
                rows[key] = next + row * factor
            }
            rows[pivot.key] = row
        }

        /// What nothing determines is 0.
        func value(_ term: Term) -> Double { reduced(term).constant }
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
        active.removeAll { !$0.isAlive }
        guard !active.isEmpty, host.translatesAutoresizingMaskIntoConstraints || host is UIScrollView || host.superview == nil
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
        for constraint in active {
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
        for constraint in active {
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

        var taken = Set(rules.indices.filter { rules[$0].relation == .equal })
        var system = System()
        while true {
            system = System()
            for index in order where taken.contains(index) { system.require(rules[index].term) }
            let broken = order.first { index in
                guard !taken.contains(index) else { return false }
                let value = system.value(rules[index].term)
                return rules[index].relation == .lessThanOrEqual ? value > 1e-6 : value < -1e-6
            }
            guard let broken else { break }
            taken.insert(broken)
        }

        func solved(_ item: AnyObject) -> CGRect {
            let index = problem.indices[ObjectIdentifier(item)]!
            let values = (0..<4).map { CGFloat(system.value(Term(parts: [index + $0: 1]))) }
            return CGRect(x: values[0], y: values[1], width: values[2], height: values[3])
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
