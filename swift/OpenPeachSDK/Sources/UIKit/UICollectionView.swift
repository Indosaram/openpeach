import CoreGraphics
import Foundation
import QuartzCore

// MARK: - NSDirectionalEdgeInsets & IndexPath.item

public struct NSDirectionalEdgeInsets: Equatable, Hashable, Sendable {
    public var top: CGFloat
    public var leading: CGFloat
    public var bottom: CGFloat
    public var trailing: CGFloat

    public static let zero = NSDirectionalEdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0)

    public init(top: CGFloat = 0, leading: CGFloat = 0, bottom: CGFloat = 0, trailing: CGFloat = 0) {
        self.top = top
        self.leading = leading
        self.bottom = bottom
        self.trailing = trailing
    }
}

public extension IndexPath {
    init(item: Int, section: Int) {
        self.init(indexes: [section, item])
    }

    var item: Int {
        get { row }
        set { row = newValue }
    }
}

// MARK: - UICollectionReusableView & UICollectionViewCell

@MainActor
open class UICollectionReusableView: UIView {
    public internal(set) var reuseIdentifier: String?

    open func prepareForReuse() {}
}

@MainActor
open class UICollectionViewCell: UICollectionReusableView {
    public let contentView: UIView = UIView()
    open var isSelected: Bool = false
    open var isHighlighted: Bool = false

    public required override init(frame: CGRect) {
        super.init(frame: frame)
        addSubview(contentView)
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        contentView.frame = bounds
    }
}

// MARK: - Compositional Layout Primitives

public final class NSCollectionLayoutDimension: @unchecked Sendable {
    public enum Kind: Sendable {
        case fractionalWidth(CGFloat)
        case fractionalHeight(CGFloat)
        case absolute(CGFloat)
        case estimated(CGFloat)
    }

    public let kind: Kind

    private init(kind: Kind) {
        self.kind = kind
    }

    public static func fractionalWidth(_ fractionalWidth: CGFloat) -> NSCollectionLayoutDimension {
        NSCollectionLayoutDimension(kind: .fractionalWidth(fractionalWidth))
    }

    public static func fractionalHeight(_ fractionalHeight: CGFloat) -> NSCollectionLayoutDimension {
        NSCollectionLayoutDimension(kind: .fractionalHeight(fractionalHeight))
    }

    public static func absolute(_ absoluteDimension: CGFloat) -> NSCollectionLayoutDimension {
        NSCollectionLayoutDimension(kind: .absolute(absoluteDimension))
    }

    public static func estimated(_ estimatedDimension: CGFloat) -> NSCollectionLayoutDimension {
        NSCollectionLayoutDimension(kind: .estimated(estimatedDimension))
    }

    public var isFractionalWidth: Bool {
        if case .fractionalWidth = kind { return true }
        return false
    }

    public var isFractionalHeight: Bool {
        if case .fractionalHeight = kind { return true }
        return false
    }

    public var isAbsolute: Bool {
        if case .absolute = kind { return true }
        return false
    }

    public var isEstimated: Bool {
        if case .estimated = kind { return true }
        return false
    }

    public var dimension: CGFloat {
        switch kind {
        case .fractionalWidth(let v), .fractionalHeight(let v), .absolute(let v), .estimated(let v):
            return v
        }
    }

    internal func resolve(containerSize: CGSize) -> CGFloat {
        switch kind {
        case .fractionalWidth(let f): return max(0, containerSize.width * f)
        case .fractionalHeight(let f): return max(0, containerSize.height * f)
        case .absolute(let a): return max(0, a)
        case .estimated(let e): return max(1, e)
        }
    }
}

public final class NSCollectionLayoutSize: @unchecked Sendable {
    public let widthDimension: NSCollectionLayoutDimension
    public let heightDimension: NSCollectionLayoutDimension

    public init(
        widthDimension: NSCollectionLayoutDimension,
        heightDimension: NSCollectionLayoutDimension
    ) {
        self.widthDimension = widthDimension
        self.heightDimension = heightDimension
    }

    internal func resolve(containerSize: CGSize) -> CGSize {
        CGSize(
            width: widthDimension.resolve(containerSize: containerSize),
            height: heightDimension.resolve(containerSize: containerSize)
        )
    }
}

public final class NSCollectionLayoutSpacing: @unchecked Sendable {
    public let spacing: CGFloat
    public let isFixed: Bool
    public let isFlexible: Bool

    private init(spacing: CGFloat, isFixed: Bool, isFlexible: Bool) {
        self.spacing = spacing
        self.isFixed = isFixed
        self.isFlexible = isFlexible
    }

    public static func fixed(_ fixedSpacing: CGFloat) -> NSCollectionLayoutSpacing {
        NSCollectionLayoutSpacing(spacing: fixedSpacing, isFixed: true, isFlexible: false)
    }

    public static func flexible(_ flexibleSpacing: CGFloat) -> NSCollectionLayoutSpacing {
        NSCollectionLayoutSpacing(spacing: flexibleSpacing, isFixed: false, isFlexible: true)
    }
}

open class NSCollectionLayoutItem: @unchecked Sendable {
    public let layoutSize: NSCollectionLayoutSize
    public var contentInsets: NSDirectionalEdgeInsets = .zero

    public init(layoutSize: NSCollectionLayoutSize) {
        self.layoutSize = layoutSize
    }
}

public final class NSCollectionLayoutGroup: NSCollectionLayoutItem, @unchecked Sendable {
    public enum Axis: Sendable {
        case horizontal
        case vertical
    }

    public let axis: Axis
    public let subitems: [NSCollectionLayoutItem]
    public let repeatingCount: Int?
    public var interItemSpacing: NSCollectionLayoutSpacing?

    private init(
        axis: Axis,
        layoutSize: NSCollectionLayoutSize,
        subitems: [NSCollectionLayoutItem],
        repeatingCount: Int? = nil
    ) {
        self.axis = axis
        self.subitems = subitems
        self.repeatingCount = repeatingCount
        super.init(layoutSize: layoutSize)
    }

    public static func horizontal(
        layoutSize: NSCollectionLayoutSize,
        subitems: [NSCollectionLayoutItem]
    ) -> NSCollectionLayoutGroup {
        NSCollectionLayoutGroup(axis: .horizontal, layoutSize: layoutSize, subitems: subitems)
    }

    public static func horizontal(
        layoutSize: NSCollectionLayoutSize,
        subitem: NSCollectionLayoutItem,
        count: Int
    ) -> NSCollectionLayoutGroup {
        NSCollectionLayoutGroup(axis: .horizontal, layoutSize: layoutSize, subitems: [subitem], repeatingCount: max(1, count))
    }

    public static func vertical(
        layoutSize: NSCollectionLayoutSize,
        subitems: [NSCollectionLayoutItem]
    ) -> NSCollectionLayoutGroup {
        NSCollectionLayoutGroup(axis: .vertical, layoutSize: layoutSize, subitems: subitems)
    }

    public static func vertical(
        layoutSize: NSCollectionLayoutSize,
        subitem: NSCollectionLayoutItem,
        count: Int
    ) -> NSCollectionLayoutGroup {
        NSCollectionLayoutGroup(axis: .vertical, layoutSize: layoutSize, subitems: [subitem], repeatingCount: max(1, count))
    }
}

public struct UICollectionLayoutListConfiguration: Sendable {
    public enum Appearance: Int, Equatable, Hashable, Sendable {
        case plain = 0
        case grouped = 1
        case insetGrouped = 2
        case sidebar = 3
        case sidebarPlain = 4
    }

    public var appearance: Appearance
    public var showsSeparators: Bool = true
    public var backgroundColor: UIColor?

    public init(appearance: Appearance) {
        self.appearance = appearance
    }
}

public final class NSCollectionLayoutSection: @unchecked Sendable {
    public let group: NSCollectionLayoutGroup
    public var contentInsets: NSDirectionalEdgeInsets = .zero
    public var interGroupSpacing: CGFloat = 0

    public init(group: NSCollectionLayoutGroup) {
        self.group = group
    }

    public static func list(
        using configuration: UICollectionLayoutListConfiguration,
        layoutEnvironment: any NSCollectionLayoutEnvironment
    ) -> NSCollectionLayoutSection {
        _ = layoutEnvironment
        let itemSize = NSCollectionLayoutSize(
            widthDimension: .fractionalWidth(1.0),
            heightDimension: .estimated(48)
        )
        let item = NSCollectionLayoutItem(layoutSize: itemSize)
        let group = NSCollectionLayoutGroup.horizontal(layoutSize: itemSize, subitems: [item])
        let section = NSCollectionLayoutSection(group: group)
        switch configuration.appearance {
        case .insetGrouped, .sidebar:
            section.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16)
        case .grouped:
            section.contentInsets = NSDirectionalEdgeInsets(top: 16, leading: 0, bottom: 16, trailing: 0)
        case .plain, .sidebarPlain:
            section.contentInsets = .zero
        }
        return section
    }
}

public struct NSCollectionLayoutContainer: Sendable {
    public let contentSize: CGSize
    public let effectiveContentSize: CGSize
    public let contentInsets: NSDirectionalEdgeInsets

    public init(
        contentSize: CGSize,
        contentInsets: NSDirectionalEdgeInsets = .zero
    ) {
        self.contentSize = contentSize
        self.contentInsets = contentInsets
        self.effectiveContentSize = CGSize(
            width: max(0, contentSize.width - contentInsets.leading - contentInsets.trailing),
            height: max(0, contentSize.height - contentInsets.top - contentInsets.bottom)
        )
    }
}

public protocol NSCollectionLayoutEnvironment: Sendable {
    var container: NSCollectionLayoutContainer { get }
    var traitCollection: UITraitCollection { get }
}

public struct _OpenPeachCollectionLayoutEnvironment: NSCollectionLayoutEnvironment, Sendable {
    public let container: NSCollectionLayoutContainer
    public let traitCollection: UITraitCollection

    public init(container: NSCollectionLayoutContainer, traitCollection: UITraitCollection) {
        self.container = container
        self.traitCollection = traitCollection
    }
}

// MARK: - UICollectionViewLayout & UICollectionViewCompositionalLayout

@MainActor
public final class UICollectionViewLayoutAttributes {
    public var indexPath: IndexPath
    public var frame: CGRect = .zero

    public init(forCellWith indexPath: IndexPath) {
        self.indexPath = indexPath
    }
}

@MainActor
open class UICollectionViewLayout: NSObject {
    public internal(set) weak var collectionView: UICollectionView?
    internal var cachedAttributes: [IndexPath: UICollectionViewLayoutAttributes] = [:]
    internal var cachedContentSize: CGSize = .zero

    open func prepare() {}

    open var collectionViewContentSize: CGSize { cachedContentSize }

    open func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        cachedAttributes.values
            .filter { $0.frame.intersects(rect) || rect.isEmpty }
            .sorted { ($0.indexPath.section, $0.indexPath.item) < ($1.indexPath.section, $1.indexPath.item) }
    }

    open func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        cachedAttributes[indexPath]
    }

    open func invalidateLayout() {
        cachedAttributes.removeAll()
        cachedContentSize = .zero
    }
}

@MainActor
open class UICollectionViewFlowLayout: UICollectionViewLayout {
    open var itemSize: CGSize = CGSize(width: 50, height: 50)
    open var minimumLineSpacing: CGFloat = 10
    open var minimumInteritemSpacing: CGFloat = 10
    open var sectionInset: UIEdgeInsets = .zero

    open override func prepare() {
        super.prepare()
        cachedAttributes.removeAll()
        guard let cv = collectionView else { return }
        let width = max(1, cv.bounds.width)
        var y: CGFloat = 0
        let sections = cv.numberOfSections
        for sec in 0..<sections {
            y += sectionInset.top
            let availW = max(itemSize.width, width - sectionInset.left - sectionInset.right)
            let cols = max(1, Int((availW + minimumInteritemSpacing) / max(1, itemSize.width + minimumInteritemSpacing)))
            let items = cv.numberOfItems(inSection: sec)
            for idx in 0..<items {
                let col = idx % cols
                let row = idx / cols
                let x = sectionInset.left + CGFloat(col) * (itemSize.width + minimumInteritemSpacing)
                let itemY = y + CGFloat(row) * (itemSize.height + minimumLineSpacing)
                let ip = IndexPath(item: idx, section: sec)
                let attrs = UICollectionViewLayoutAttributes(forCellWith: ip)
                attrs.frame = CGRect(x: x, y: itemY, width: itemSize.width, height: itemSize.height)
                cachedAttributes[ip] = attrs
            }
            let rowCount = items == 0 ? 0 : ((items + cols - 1) / cols)
            if rowCount > 0 {
                y += CGFloat(rowCount) * itemSize.height + CGFloat(max(0, rowCount - 1)) * minimumLineSpacing
            }
            y += sectionInset.bottom
        }
        cachedContentSize = CGSize(width: width, height: max(cv.bounds.height, y))
    }
}

public typealias UICollectionViewCompositionalLayoutSectionProvider =
    @Sendable (Int, any NSCollectionLayoutEnvironment) -> NSCollectionLayoutSection?

@MainActor
open class UICollectionViewCompositionalLayout: UICollectionViewLayout {
    private let sectionProvider: UICollectionViewCompositionalLayoutSectionProvider

    public init(section: NSCollectionLayoutSection) {
        self.sectionProvider = { _, _ in section }
        super.init()
    }

    public init(sectionProvider: @escaping UICollectionViewCompositionalLayoutSectionProvider) {
        self.sectionProvider = sectionProvider
        super.init()
    }

    public static func list(using configuration: UICollectionLayoutListConfiguration) -> UICollectionViewCompositionalLayout {
        UICollectionViewCompositionalLayout { _, env in
            NSCollectionLayoutSection.list(using: configuration, layoutEnvironment: env)
        }
    }

    open override func prepare() {
        super.prepare()
        cachedAttributes.removeAll()
        guard let cv = collectionView else { return }
        let width = max(1, cv.bounds.width > 0 ? cv.bounds.width : UIScreen.main.bounds.width)
        let height = max(1, cv.bounds.height > 0 ? cv.bounds.height : UIScreen.main.bounds.height)
        let env = _OpenPeachCollectionLayoutEnvironment(
            container: NSCollectionLayoutContainer(contentSize: CGSize(width: width, height: height)),
            traitCollection: cv.traitCollection
        )
        var y: CGFloat = 0
        let sectionCount = cv.numberOfSections
        for secIdx in 0..<sectionCount {
            guard let section = sectionProvider(secIdx, env) else { continue }
            y += section.contentInsets.top
            let sectionContentW = max(1, width - section.contentInsets.leading - section.contentInsets.trailing)
            let sectionContainer = CGSize(width: sectionContentW, height: height)
            let group = section.group
            let groupSize = group.layoutSize.resolve(containerSize: sectionContainer)
            let itemsCount = cv.numberOfItems(inSection: secIdx)

            let itemsPerGroup: Int
            if let rep = group.repeatingCount {
                itemsPerGroup = max(1, rep)
            } else {
                itemsPerGroup = max(1, group.subitems.count)
            }
            let interSpacing = group.interItemSpacing?.spacing ?? 0

            var itemIdx = 0
            while itemIdx < itemsCount {
                let groupStartY = y
                let countInThisGroup = min(itemsPerGroup, itemsCount - itemIdx)
                if group.axis == .horizontal {
                    let slotW: CGFloat
                    if group.repeatingCount != nil {
                        let totalGap = CGFloat(max(0, itemsPerGroup - 1)) * interSpacing
                        slotW = max(1, (groupSize.width - totalGap) / CGFloat(itemsPerGroup))
                    } else {
                        slotW = 0
                    }
                    var x = section.contentInsets.leading
                    var maxItemH: CGFloat = groupSize.height
                    for local in 0..<countInThisGroup {
                        let subitem = group.subitems[min(local, max(0, group.subitems.count - 1))]
                        let resolved = subitem.layoutSize.resolve(containerSize: groupSize)
                        let w = group.repeatingCount != nil ? slotW : resolved.width
                        let h = resolved.height
                        let ip = IndexPath(item: itemIdx + local, section: secIdx)
                        let attrs = UICollectionViewLayoutAttributes(forCellWith: ip)
                        attrs.frame = CGRect(
                            x: x + subitem.contentInsets.leading,
                            y: groupStartY + subitem.contentInsets.top,
                            width: max(0, w - subitem.contentInsets.leading - subitem.contentInsets.trailing),
                            height: max(0, h - subitem.contentInsets.top - subitem.contentInsets.bottom)
                        )
                        cachedAttributes[ip] = attrs
                        x += w + interSpacing
                        maxItemH = max(maxItemH, h)
                    }
                    y = groupStartY + maxItemH
                } else {
                    var curY = groupStartY
                    for local in 0..<countInThisGroup {
                        let subitem = group.subitems[min(local, max(0, group.subitems.count - 1))]
                        let resolved = subitem.layoutSize.resolve(containerSize: groupSize)
                        let ip = IndexPath(item: itemIdx + local, section: secIdx)
                        let attrs = UICollectionViewLayoutAttributes(forCellWith: ip)
                        attrs.frame = CGRect(
                            x: section.contentInsets.leading + subitem.contentInsets.leading,
                            y: curY + subitem.contentInsets.top,
                            width: max(0, resolved.width - subitem.contentInsets.leading - subitem.contentInsets.trailing),
                            height: max(0, resolved.height - subitem.contentInsets.top - subitem.contentInsets.bottom)
                        )
                        cachedAttributes[ip] = attrs
                        curY += resolved.height + interSpacing
                    }
                    y = curY
                }
                itemIdx += countInThisGroup
                if itemIdx < itemsCount {
                    y += section.interGroupSpacing
                }
            }
            y += section.contentInsets.bottom
        }
        cachedContentSize = CGSize(width: width, height: max(cv.bounds.height, y))
    }
}

// MARK: - DataSource & Delegate Protocols

@MainActor
public protocol UICollectionViewDataSource: AnyObject {
    func numberOfSections(in collectionView: UICollectionView) -> Int
    func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int
    func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell
}

@MainActor
public extension UICollectionViewDataSource {
    func numberOfSections(in collectionView: UICollectionView) -> Int { 1 }
}

@MainActor
public protocol UICollectionViewDelegate: AnyObject {
    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath)
}

@MainActor
public extension UICollectionViewDelegate {
    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {}
}

// MARK: - UICollectionView

@MainActor
open class UICollectionView: UIScrollView {
    open var collectionViewLayout: UICollectionViewLayout {
        didSet {
            collectionViewLayout.collectionView = self
            reloadData()
        }
    }

    open weak var dataSource: (any UICollectionViewDataSource)?
    open weak var collectionDelegate: (any UICollectionViewDelegate)?

    private var cellClasses: [String: UICollectionViewCell.Type] = [:]
    private var mountedCells: [IndexPath: UICollectionViewCell] = [:]

    public init(frame: CGRect, collectionViewLayout layout: UICollectionViewLayout) {
        self.collectionViewLayout = layout
        super.init(frame: frame)
        layout.collectionView = self
        backgroundColor = .systemBackground
    }

    open var numberOfSections: Int {
        dataSource?.numberOfSections(in: self) ?? 0
    }

    open func numberOfItems(inSection section: Int) -> Int {
        dataSource?.collectionView(self, numberOfItemsInSection: section) ?? 0
    }

    open func register(_ cellClass: UICollectionViewCell.Type?, forCellWithReuseIdentifier identifier: String) {
        if let cellClass {
            cellClasses[identifier] = cellClass
        } else {
            cellClasses.removeValue(forKey: identifier)
        }
    }

    open func dequeueReusableCell(withReuseIdentifier identifier: String, for indexPath: IndexPath) -> UICollectionViewCell {
        let cellType = cellClasses[identifier] ?? UICollectionViewCell.self
        let frame = collectionViewLayout.layoutAttributesForItem(at: indexPath)?.frame ?? .zero
        let cell = cellType.init(frame: frame)
        cell.reuseIdentifier = identifier
        return cell
    }

    open func cellForItem(at indexPath: IndexPath) -> UICollectionViewCell? {
        mountedCells[indexPath]
    }

    open var visibleCells: [UICollectionViewCell] {
        mountedCells.keys
            .sorted { ($0.section, $0.item) < ($1.section, $1.item) }
            .compactMap { mountedCells[$0] }
    }

    open func reloadData() {
        for cell in mountedCells.values {
            cell.removeFromSuperview()
        }
        mountedCells.removeAll()

        collectionViewLayout.collectionView = self
        collectionViewLayout.invalidateLayout()
        collectionViewLayout.prepare()
        contentSize = collectionViewLayout.collectionViewContentSize

        guard let ds = dataSource else { return }
        let secCount = ds.numberOfSections(in: self)
        for sec in 0..<secCount {
            let itemCount = ds.collectionView(self, numberOfItemsInSection: sec)
            for item in 0..<itemCount {
                let ip = IndexPath(item: item, section: sec)
                let cell = ds.collectionView(self, cellForItemAt: ip)
                if let attrs = collectionViewLayout.layoutAttributesForItem(at: ip) {
                    cell.frame = attrs.frame
                }
                addSubview(cell)
                cell.layoutIfNeeded()
                mountedCells[ip] = cell
            }
        }
        setNeedsLayout()
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        if mountedCells.isEmpty && dataSource != nil {
            reloadData()
        }
    }
}

// MARK: - NSDiffableDataSourceSnapshot & UICollectionViewDiffableDataSource

public struct NSDiffableDataSourceSnapshot<SectionIdentifierType: Hashable & Sendable, ItemIdentifierType: Hashable & Sendable>: Sendable {
    private var _sections: [SectionIdentifierType] = []
    private var _itemsBySection: [SectionIdentifierType: [ItemIdentifierType]] = [:]

    public init() {}

    public var numberOfSections: Int { _sections.count }
    public var numberOfItems: Int { _sections.reduce(0) { $0 + (_itemsBySection[$1]?.count ?? 0) } }
    public var sectionIdentifiers: [SectionIdentifierType] { _sections }
    public var itemIdentifiers: [ItemIdentifierType] {
        _sections.flatMap { _itemsBySection[$0] ?? [] }
    }

    public func numberOfItems(inSection identifier: SectionIdentifierType) -> Int {
        _itemsBySection[identifier]?.count ?? 0
    }

    public func itemIdentifiers(inSection identifier: SectionIdentifierType) -> [ItemIdentifierType] {
        _itemsBySection[identifier] ?? []
    }

    public func sectionIdentifier(containingItem identifier: ItemIdentifierType) -> SectionIdentifierType? {
        for sec in _sections {
            if _itemsBySection[sec]?.contains(identifier) == true {
                return sec
            }
        }
        return nil
    }

    public func indexOfSection(_ identifier: SectionIdentifierType) -> Int? {
        _sections.firstIndex(of: identifier)
    }

    public func indexOfItem(_ identifier: ItemIdentifierType) -> Int? {
        itemIdentifiers.firstIndex(of: identifier)
    }

    public mutating func appendSections(_ identifiers: [SectionIdentifierType]) {
        for id in identifiers where !_sections.contains(id) {
            _sections.append(id)
            _itemsBySection[id] = []
        }
    }

    public mutating func appendItems(_ identifiers: [ItemIdentifierType], toSection sectionIdentifier: SectionIdentifierType? = nil) {
        guard let target = sectionIdentifier ?? _sections.last else { return }
        if !_sections.contains(target) {
            _sections.append(target)
            _itemsBySection[target] = []
        }
        var existing = _itemsBySection[target] ?? []
        for item in identifiers where !existing.contains(item) {
            existing.append(item)
        }
        _itemsBySection[target] = existing
    }

    public mutating func deleteItems(_ identifiers: [ItemIdentifierType]) {
        let toRemove = Set(identifiers)
        for sec in _sections {
            _itemsBySection[sec]?.removeAll { toRemove.contains($0) }
        }
    }

    public mutating func deleteSections(_ identifiers: [SectionIdentifierType]) {
        let toRemove = Set(identifiers)
        _sections.removeAll { toRemove.contains($0) }
        for sec in toRemove {
            _itemsBySection.removeValue(forKey: sec)
        }
    }

    public mutating func deleteAllItems() {
        _sections.removeAll()
        _itemsBySection.removeAll()
    }
}

@MainActor
open class UICollectionViewDiffableDataSource<SectionIdentifierType: Hashable & Sendable, ItemIdentifierType: Hashable & Sendable>: NSObject, UICollectionViewDataSource {
    public typealias CellProvider = @MainActor (UICollectionView, IndexPath, ItemIdentifierType) -> UICollectionViewCell?

    private weak var collectionView: UICollectionView?
    private let cellProvider: CellProvider
    private var currentSnapshot = NSDiffableDataSourceSnapshot<SectionIdentifierType, ItemIdentifierType>()

    public init(collectionView: UICollectionView, cellProvider: @escaping CellProvider) {
        self.collectionView = collectionView
        self.cellProvider = cellProvider
        super.init()
        collectionView.dataSource = self
    }

    open func apply(
        _ snapshot: NSDiffableDataSourceSnapshot<SectionIdentifierType, ItemIdentifierType>,
        animatingDifferences: Bool = true,
        completion: (() -> Void)? = nil
    ) {
        _ = animatingDifferences
        currentSnapshot = snapshot
        collectionView?.reloadData()
        completion?()
    }

    open func snapshot() -> NSDiffableDataSourceSnapshot<SectionIdentifierType, ItemIdentifierType> {
        currentSnapshot
    }

    open func itemIdentifier(for indexPath: IndexPath) -> ItemIdentifierType? {
        guard indexPath.section >= 0, indexPath.section < currentSnapshot.sectionIdentifiers.count else { return nil }
        let sec = currentSnapshot.sectionIdentifiers[indexPath.section]
        let items = currentSnapshot.itemIdentifiers(inSection: sec)
        guard indexPath.item >= 0, indexPath.item < items.count else { return nil }
        return items[indexPath.item]
    }

    open func indexPath(for itemIdentifier: ItemIdentifierType) -> IndexPath? {
        for (secIdx, sec) in currentSnapshot.sectionIdentifiers.enumerated() {
            if let itemIdx = currentSnapshot.itemIdentifiers(inSection: sec).firstIndex(of: itemIdentifier) {
                return IndexPath(item: itemIdx, section: secIdx)
            }
        }
        return nil
    }

    open func numberOfSections(in collectionView: UICollectionView) -> Int {
        _ = collectionView
        return currentSnapshot.numberOfSections
    }

    open func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
        _ = collectionView
        guard section >= 0, section < currentSnapshot.sectionIdentifiers.count else { return 0 }
        return currentSnapshot.numberOfItems(inSection: currentSnapshot.sectionIdentifiers[section])
    }

    open func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
        guard let item = itemIdentifier(for: indexPath),
              let cell = cellProvider(collectionView, indexPath, item)
        else {
            return UICollectionViewCell()
        }
        return cell
    }
}
