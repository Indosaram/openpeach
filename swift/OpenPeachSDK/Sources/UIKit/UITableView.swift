import CoreGraphics
import Foundation
import QuartzCore

// MARK: - IndexPath UIKit Convenience

public extension IndexPath {
    init(row: Int, section: Int) {
        self.init(indexes: [section, row])
    }

    var section: Int {
        get { count > 0 ? self[0] : 0 }
        set {
            if count == 0 {
                self = IndexPath(indexes: [newValue, 0])
            } else {
                self[0] = newValue
            }
        }
    }

    var row: Int {
        get { count > 1 ? self[1] : 0 }
        set {
            if count < 2 {
                self = IndexPath(indexes: [section, newValue])
            } else {
                self[1] = newValue
            }
        }
    }
}

// MARK: - UITableViewCell

/// Clean-room `UITableViewCell` backed by `UIView` / `UILabel` / `UIImageView`.
@MainActor
open class UITableViewCell: UIView {
    public enum CellStyle: Int, Equatable, Hashable, Sendable {
        case `default` = 0
        case value1 = 1
        case value2 = 2
        case subtitle = 3
    }

    public enum SelectionStyle: Int, Equatable, Hashable, Sendable {
        case none = 0
        case blue = 1
        case gray = 2
        case `default` = 3
    }

    public enum AccessoryType: Int, Equatable, Hashable, Sendable {
        case none = 0
        case disclosureIndicator = 1
        case detailDisclosureButton = 2
        case checkmark = 3
        case detailButton = 4
    }

    public let style: CellStyle
    public let reuseIdentifier: String?
    public let contentView: UIView = UIView()
    public let textLabel: UILabel?
    public let detailTextLabel: UILabel?
    public let imageView: UIImageView?

    open var accessoryView: UIView? {
        didSet {
            oldValue?.removeFromSuperview()
            if let accessoryView {
                addSubview(accessoryView)
            }
            setNeedsLayout()
        }
    }

    open var accessoryType: AccessoryType = .none {
        didSet {
            _updateAccessoryIndicator()
            setNeedsLayout()
        }
    }

    open var selectionStyle: SelectionStyle = .default
    open var separatorInset: UIEdgeInsets? = nil

    open var isSelected: Bool = false {
        didSet { _updateSelectionAppearance() }
    }

    open var isHighlighted: Bool = false {
        didSet { _updateSelectionAppearance() }
    }

    private let _accessoryLabel = UILabel()
    private var _defaultBackgroundColor: UIColor?
    internal weak var _owningTableView: UITableView?
    internal var _tableRowTapRecognizer: UITapGestureRecognizer?
    internal var _tableRowIndexPath: IndexPath?

    public required init(style: CellStyle, reuseIdentifier: String?) {
        self.style = style
        self.reuseIdentifier = reuseIdentifier

        let title = UILabel()
        title.font = .systemFont(ofSize: 17, weight: .regular)
        title.textColor = .label
        title.numberOfLines = 1
        self.textLabel = title

        let detail: UILabel?
        switch style {
        case .default:
            detail = nil
        case .subtitle:
            let lbl = UILabel()
            lbl.font = .systemFont(ofSize: 12, weight: .regular)
            lbl.textColor = .secondaryLabel
            lbl.numberOfLines = 1
            detail = lbl
        case .value1:
            let lbl = UILabel()
            lbl.font = .systemFont(ofSize: 17, weight: .regular)
            lbl.textColor = .secondaryLabel
            lbl.textAlignment = .right
            lbl.numberOfLines = 1
            detail = lbl
        case .value2:
            let lbl = UILabel()
            lbl.font = .systemFont(ofSize: 15, weight: .regular)
            lbl.textColor = .label
            lbl.numberOfLines = 1
            detail = lbl
        }
        self.detailTextLabel = detail
        self.imageView = UIImageView(frame: .zero)

        super.init(frame: .zero)

        backgroundColor = .secondarySystemGroupedBackground
        _defaultBackgroundColor = backgroundColor
        contentView.backgroundColor = .clear
        addSubview(contentView)

        if let iv = imageView {
            contentView.addSubview(iv)
        }
        contentView.addSubview(title)
        if let detail {
            contentView.addSubview(detail)
        }

        _accessoryLabel.font = .systemFont(ofSize: 17, weight: .semibold)
        _accessoryLabel.textColor = .tertiaryLabel
        _accessoryLabel.textAlignment = .right
        _accessoryLabel.isHidden = true
        addSubview(_accessoryLabel)
    }

    public convenience override init(frame: CGRect) {
        self.init(style: .default, reuseIdentifier: nil)
        self.frame = frame
    }

    open func setSelected(_ selected: Bool, animated: Bool) {
        _ = animated
        isSelected = selected
    }

    open func setHighlighted(_ highlighted: Bool, animated: Bool) {
        _ = animated
        isHighlighted = highlighted
    }

    open func prepareForReuse() {
        isSelected = false
        isHighlighted = false
        textLabel?.text = nil
        detailTextLabel?.text = nil
        imageView?.image = nil
        accessoryType = .none
        accessoryView = nil
        separatorInset = nil
    }

    private func _updateAccessoryIndicator() {
        switch accessoryType {
        case .none:
            _accessoryLabel.text = nil
            _accessoryLabel.isHidden = true
        case .disclosureIndicator, .detailDisclosureButton:
            _accessoryLabel.text = "›"
            _accessoryLabel.textColor = .tertiaryLabel
            _accessoryLabel.isHidden = false
        case .checkmark:
            _accessoryLabel.text = "✓"
            _accessoryLabel.textColor = tintColor
            _accessoryLabel.isHidden = false
        case .detailButton:
            _accessoryLabel.text = "ⓘ"
            _accessoryLabel.textColor = tintColor
            _accessoryLabel.isHidden = false
        }
    }

    private func _updateSelectionAppearance() {
        guard selectionStyle != .none else { return }
        if isSelected || isHighlighted {
            super.backgroundColor = .systemGray5
        } else {
            super.backgroundColor = _defaultBackgroundColor ?? .secondarySystemGroupedBackground
        }
    }

    open override var backgroundColor: UIColor? {
        get { super.backgroundColor }
        set {
            _defaultBackgroundColor = newValue
            if !isSelected && !isHighlighted {
                super.backgroundColor = newValue
            }
        }
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        let w = bounds.width
        let h = bounds.height

        var rightInset: CGFloat = 16
        if let customAcc = accessoryView {
            let accSize = customAcc.frame.size == .zero ? CGSize(width: 28, height: 28) : customAcc.frame.size
            customAcc.frame = CGRect(
                x: w - 16 - accSize.width,
                y: (h - accSize.height) / 2,
                width: accSize.width,
                height: accSize.height
            )
            rightInset = 16 + accSize.width + 8
        } else if !_accessoryLabel.isHidden {
            _accessoryLabel.frame = CGRect(x: w - 32, y: 0, width: 16, height: h)
            rightInset = 36
        }

        contentView.frame = CGRect(x: 0, y: 0, width: max(0, w - (rightInset - 16)), height: h)

        var leadingX: CGFloat = 16
        if let iv = imageView, let img = iv.image {
            let side = min(max(20, img.size.height), max(20, h - 12))
            iv.frame = CGRect(x: leadingX, y: (h - side) / 2, width: side, height: side)
            leadingX += side + 12
        } else {
            imageView?.frame = .zero
        }

        let availW = max(0, contentView.bounds.width - leadingX - 16)
        guard let title = textLabel else { return }

        switch style {
        case .default:
            let fitted = title.sizeThatFits(CGSize(width: availW, height: h))
            title.frame = CGRect(x: leadingX, y: (h - fitted.height) / 2, width: availW, height: fitted.height)

        case .subtitle:
            let titleSize = title.sizeThatFits(CGSize(width: availW, height: h))
            let detailSize = detailTextLabel?.sizeThatFits(CGSize(width: availW, height: h)) ?? .zero
            let spacing: CGFloat = detailSize.height > 0 ? 2 : 0
            let totalH = titleSize.height + spacing + detailSize.height
            let startY = max(2, (h - totalH) / 2)
            title.frame = CGRect(x: leadingX, y: startY, width: availW, height: titleSize.height)
            detailTextLabel?.frame = CGRect(
                x: leadingX,
                y: startY + titleSize.height + spacing,
                width: availW,
                height: detailSize.height
            )

        case .value1:
            let detailSize = detailTextLabel?.sizeThatFits(CGSize(width: availW * 0.5, height: h)) ?? .zero
            let titleW = max(0, availW - detailSize.width - (detailSize.width > 0 ? 8 : 0))
            let titleSize = title.sizeThatFits(CGSize(width: titleW, height: h))
            title.frame = CGRect(x: leadingX, y: (h - titleSize.height) / 2, width: titleW, height: titleSize.height)
            detailTextLabel?.frame = CGRect(
                x: leadingX + availW - detailSize.width,
                y: (h - detailSize.height) / 2,
                width: detailSize.width,
                height: detailSize.height
            )

        case .value2:
            let titleW = min(90, availW * 0.35)
            let detailW = max(0, availW - titleW - 8)
            let titleSize = title.sizeThatFits(CGSize(width: titleW, height: h))
            let detailSize = detailTextLabel?.sizeThatFits(CGSize(width: detailW, height: h)) ?? .zero
            title.frame = CGRect(x: leadingX, y: (h - titleSize.height) / 2, width: titleW, height: titleSize.height)
            detailTextLabel?.frame = CGRect(
                x: leadingX + titleW + 8,
                y: (h - detailSize.height) / 2,
                width: detailW,
                height: detailSize.height
            )
        }
    }
}

// MARK: - UITableViewDataSource & UITableViewDelegate

@MainActor
public protocol UITableViewDataSource: AnyObject {
    func numberOfSections(in tableView: UITableView) -> Int
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int
    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell
    func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String?
    func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String?
}

@MainActor
public extension UITableViewDataSource {
    func numberOfSections(in tableView: UITableView) -> Int { 1 }
    func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? { nil }
    func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? { nil }
}

@MainActor
public protocol UITableViewDelegate: UIScrollViewDelegate {
    func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat
    func tableView(_ tableView: UITableView, heightForHeaderInSection section: Int) -> CGFloat
    func tableView(_ tableView: UITableView, heightForFooterInSection section: Int) -> CGFloat
    func tableView(_ tableView: UITableView, viewForHeaderInSection section: Int) -> UIView?
    func tableView(_ tableView: UITableView, viewForFooterInSection section: Int) -> UIView?
    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath)
    func tableView(_ tableView: UITableView, didDeselectRowAt indexPath: IndexPath)
}

@MainActor
public extension UITableViewDelegate {
    func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
        UITableView.automaticDimension
    }
    func tableView(_ tableView: UITableView, heightForHeaderInSection section: Int) -> CGFloat {
        UITableView.automaticDimension
    }
    func tableView(_ tableView: UITableView, heightForFooterInSection section: Int) -> CGFloat {
        UITableView.automaticDimension
    }
    func tableView(_ tableView: UITableView, viewForHeaderInSection section: Int) -> UIView? { nil }
    func tableView(_ tableView: UITableView, viewForFooterInSection section: Int) -> UIView? { nil }
    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {}
    func tableView(_ tableView: UITableView, didDeselectRowAt indexPath: IndexPath) {}
}

// MARK: - UITableView

/// Clean-room `UITableView` subclassing `UIScrollView` with `.plain`, `.grouped`, and `.insetGrouped` styles.
@MainActor
open class UITableView: UIScrollView {
    public enum Style: Int, Equatable, Hashable, Sendable {
        case plain = 0
        case grouped = 1
        case insetGrouped = 2
    }

    public enum ScrollPosition: Int, Equatable, Hashable, Sendable {
        case none = 0
        case top = 1
        case middle = 2
        case bottom = 3
    }

    public enum SeparatorStyle: Int, Equatable, Hashable, Sendable {
        case none = 0
        case singleLine = 1
    }

    public static let automaticDimension: CGFloat = -1

    public let style: Style

    open weak var dataSource: (any UITableViewDataSource)? {
        didSet { _needsReload = true; setNeedsLayout() }
    }

    /// Convenience accessor for `delegate as? UITableViewDelegate` (or explicitly assigned `tableDelegate`).
    open weak var tableDelegate: (any UITableViewDelegate)? {
        didSet {
            if let tableDelegate {
                self.delegate = tableDelegate
            }
        }
    }

    private var _activeTableDelegate: (any UITableViewDelegate)? {
        tableDelegate ?? (delegate as? any UITableViewDelegate)
    }

    open var rowHeight: CGFloat = 44 {
        didSet { setNeedsLayout() }
    }

    open var estimatedRowHeight: CGFloat = 44

    open var sectionHeaderHeight: CGFloat = 28 {
        didSet { setNeedsLayout() }
    }

    open var sectionFooterHeight: CGFloat = 22 {
        didSet { setNeedsLayout() }
    }

    /// Corner radius for `.insetGrouped` section cards (defaults to 10 for classic UIKit; SwiftUI iOS 27.2 uses 26).
    open var sectionCardCornerRadius: CGFloat = 10 {
        didSet { setNeedsLayout() }
    }

    /// Vertical gap between sections in `.grouped`/`.insetGrouped` styles.
    open var sectionSpacing: CGFloat = 18 {
        didSet { setNeedsLayout() }
    }

    open var headedSectionTopSpacing: CGFloat? = nil {
        didSet { setNeedsLayout() }
    }

    /// Top inset before the first section in `.grouped`/`.insetGrouped` styles.
    open var firstSectionTopInset: CGFloat = 12 {
        didSet { setNeedsLayout() }
    }

    /// Whether `.grouped`/`.insetGrouped` section header titles are uppercased (false for iOS 27.2 SwiftUI Form).
    open var uppercasesSectionHeaders: Bool = true {
        didSet { setNeedsLayout() }
    }

    /// Font used for `.grouped`/`.insetGrouped` section header titles when non-nil.
    open var sectionHeaderFont: UIFont? = nil {
        didSet { setNeedsLayout() }
    }

    open var sectionHeaderTitleBottomOffset: CGFloat = 30.33 {
        didSet { setNeedsLayout() }
    }

    open var separatorStyle: SeparatorStyle = .singleLine {
        didSet { setNeedsLayout() }
    }

    open var separatorColor: UIColor? = .separator {
        didSet { setNeedsLayout() }
    }

    open var separatorInset: UIEdgeInsets = UIEdgeInsets(top: 0, left: 16, bottom: 0, right: 0)

    /// Optional extra vertical flow height reserved for each inter-row separator (0 for standard UIKit hairline overlay).
    open var separatorFlowHeight: CGFloat = 0 {
        didSet { setNeedsLayout() }
    }

    open var allowsSelection: Bool = true
    open var allowsMultipleSelection: Bool = false

    open var tableHeaderView: UIView? {
        didSet {
            oldValue?.removeFromSuperview()
            if let tableHeaderView { addSubview(tableHeaderView) }
            setNeedsLayout()
        }
    }

    open var tableFooterView: UIView? {
        didSet {
            oldValue?.removeFromSuperview()
            if let tableFooterView { addSubview(tableFooterView) }
            setNeedsLayout()
        }
    }

    // MARK: - Internal State

    private struct _RowLayout {
        let section: Int
        let row: Int
        let minY: CGFloat
        let maxY: CGFloat
        let localY: CGFloat
        let x: CGFloat
        let width: CGFloat
        let height: CGFloat
        let hasSeparator: Bool
    }

    private var _registeredClasses: [String: UITableViewCell.Type] = [:]
    private var _reusePool: [String: [UITableViewCell]] = [:]

    private var _sectionRowCounts: [Int] = []
    private var _sectionRowStartIndex: [Int] = []
    private var _sectionRects: [CGRect] = []
    private var _sectionCardContainers: [UIView?] = []
    private var _rowLayouts: [_RowLayout] = []
    private var _mountedRowRange: Range<Int> = 0..<0
    private var _cellsByIndexPath: [IndexPath: UITableViewCell] = [:]
    private var _separatorsByIndexPath: [IndexPath: UIView] = [:]
    private var _separatorReusePool: [UIView] = []
    private var _orderedIndexPaths: [IndexPath] = []
    private var _decorationViews: [UIView] = []
    private var _selectedIndexPaths: [IndexPath] = []
    private var _needsReload: Bool = true
    private var _isSyncingVisibleCells: Bool = false

    // MARK: - Bounds & Frame Observation

    open override var bounds: CGRect {
        get { super.bounds }
        set {
            let oldBounds = super.bounds
            super.bounds = newValue
            guard !_needsReload, !_rowLayouts.isEmpty else { return }
            if newValue.size != oldBounds.size || newValue.origin.y != oldBounds.origin.y {
                _syncVisibleCells()
            }
        }
    }

    open override var frame: CGRect {
        get { super.frame }
        set {
            let oldSize = super.bounds.size
            super.frame = newValue
            let newSize = super.bounds.size
            guard !_needsReload, !_rowLayouts.isEmpty, newSize.height != oldSize.height else { return }
            _syncVisibleCells()
        }
    }

    // MARK: - Initialization

    public init(frame: CGRect, style: Style) {
        self.style = style
        super.init(frame: frame)
        switch style {
        case .plain:
            backgroundColor = .systemBackground
        case .grouped, .insetGrouped:
            backgroundColor = .systemGroupedBackground
        }
        alwaysBounceVertical = true
    }

    public convenience override init(frame: CGRect) {
        self.init(frame: frame, style: .plain)
    }

    // MARK: - Cell Registration & Reuse

    open func register(_ cellClass: UITableViewCell.Type?, forCellReuseIdentifier identifier: String) {
        if let cellClass {
            _registeredClasses[identifier] = cellClass
        } else {
            _registeredClasses.removeValue(forKey: identifier)
        }
    }

    open func dequeueReusableCell(withIdentifier identifier: String) -> UITableViewCell? {
        if var bucket = _reusePool[identifier], let cell = bucket.popLast() {
            _reusePool[identifier] = bucket
            cell.prepareForReuse()
            return cell
        }
        if let cellClass = _registeredClasses[identifier] {
            return cellClass.init(style: .default, reuseIdentifier: identifier)
        }
        return nil
    }

    open func dequeueReusableCell(withIdentifier identifier: String, for indexPath: IndexPath) -> UITableViewCell {
        _ = indexPath
        if let reused = dequeueReusableCell(withIdentifier: identifier) {
            return reused
        }
        return UITableViewCell(style: .default, reuseIdentifier: identifier)
    }

    // MARK: - Data & Inspection

    open var numberOfSections: Int {
        _sectionRowCounts.count
    }

    open func numberOfRows(inSection section: Int) -> Int {
        guard section >= 0 && section < _sectionRowCounts.count else { return 0 }
        return _sectionRowCounts[section]
    }

    open var visibleCells: [UITableViewCell] {
        _orderedIndexPaths.compactMap { _cellsByIndexPath[$0] }
    }

    open var indexPathsForVisibleRows: [IndexPath]? {
        _orderedIndexPaths
    }

    open var indexPathForSelectedRow: IndexPath? {
        _selectedIndexPaths.first
    }

    open var indexPathsForSelectedRows: [IndexPath]? {
        _selectedIndexPaths.isEmpty ? nil : _selectedIndexPaths
    }

    open func cellForRow(at indexPath: IndexPath) -> UITableViewCell? {
        _cellsByIndexPath[indexPath]
    }

    open func indexPath(for cell: UITableViewCell) -> IndexPath? {
        if cell._owningTableView === self, let ip = cell._tableRowIndexPath, _cellsByIndexPath[ip] === cell {
            return ip
        }
        for (ip, candidate) in _cellsByIndexPath where candidate === cell {
            return ip
        }
        return nil
    }

    open func rect(forSection section: Int) -> CGRect {
        guard section >= 0 && section < _sectionRects.count else { return .zero }
        return _sectionRects[section]
    }

    open func rectForRow(at indexPath: IndexPath) -> CGRect {
        guard let flatIndex = _flatIndex(for: indexPath) else { return .zero }
        let entry = _rowLayouts[flatIndex]
        return CGRect(x: entry.x, y: entry.minY, width: entry.width, height: entry.height)
    }

    open func scrollToRow(at indexPath: IndexPath, at scrollPosition: ScrollPosition, animated: Bool) {
        guard let flatIndex = _flatIndex(for: indexPath) else { return }
        let entry = _rowLayouts[flatIndex]
        let viewH = bounds.height
        let targetY: CGFloat
        switch scrollPosition {
        case .top:
            targetY = entry.minY
        case .middle:
            targetY = (entry.minY + entry.maxY) * 0.5 - viewH * 0.5
        case .bottom:
            targetY = entry.maxY - viewH
        case .none:
            if entry.minY < contentOffset.y {
                targetY = entry.minY
            } else if entry.maxY > contentOffset.y + viewH {
                targetY = entry.maxY - viewH
            } else {
                targetY = contentOffset.y
            }
        }
        let minY = minimumContentOffset.y
        let maxY = maximumContentOffset.y
        let clampedY = min(max(targetY, minY), maxY)
        setContentOffset(CGPoint(x: contentOffset.x, y: clampedY), animated: animated)
    }

    private func _flatIndex(for indexPath: IndexPath) -> Int? {
        let s = indexPath.section
        let r = indexPath.row
        guard s >= 0 && s < _sectionRowCounts.count && r >= 0 && r < _sectionRowCounts[s] else {
            return nil
        }
        return _sectionRowStartIndex[s] + r
    }

    // MARK: - Selection

    open func selectRow(at indexPath: IndexPath?, animated: Bool, scrollPosition: ScrollPosition) {
        guard allowsSelection, let indexPath else { return }
        if !allowsMultipleSelection {
            for prev in _selectedIndexPaths where prev != indexPath {
                _cellsByIndexPath[prev]?.setSelected(false, animated: animated)
            }
            _selectedIndexPaths.removeAll()
        }
        if !_selectedIndexPaths.contains(indexPath) {
            _selectedIndexPaths.append(indexPath)
        }
        _cellsByIndexPath[indexPath]?.setSelected(true, animated: animated)
        if scrollPosition != .none {
            scrollToRow(at: indexPath, at: scrollPosition, animated: animated)
        }
    }

    open func deselectRow(at indexPath: IndexPath, animated: Bool) {
        _selectedIndexPaths.removeAll { $0 == indexPath }
        _cellsByIndexPath[indexPath]?.setSelected(false, animated: animated)
    }

    /// Programmatically simulates tapping a row (selects it and notifies `tableView(_:didSelectRowAt:)`).
    public func triggerRowTap(at indexPath: IndexPath) {
        guard allowsSelection, _flatIndex(for: indexPath) != nil else { return }
        selectRow(at: indexPath, animated: false, scrollPosition: .none)
        _activeTableDelegate?.tableView(self, didSelectRowAt: indexPath)
    }

    // MARK: - Reload & Layout

    open func reloadData() {
        _needsReload = false
        _rebuildTable()
    }

    open override func layoutSubviews() {
        super.layoutSubviews()
        if _needsReload {
            _needsReload = false
            _rebuildTable()
        } else if bounds.width > 0 {
            _relayoutExistingTable()
        }
    }

    private func _clearRenderedViews() {
        for cell in _cellsByIndexPath.values {
            cell._tableRowIndexPath = nil
            cell.removeFromSuperview()
            if let id = cell.reuseIdentifier {
                _reusePool[id, default: []].append(cell)
            }
        }
        _cellsByIndexPath.removeAll(keepingCapacity: true)
        for sep in _separatorsByIndexPath.values {
            sep.removeFromSuperview()
            _separatorReusePool.append(sep)
        }
        _separatorsByIndexPath.removeAll(keepingCapacity: true)
        _orderedIndexPaths.removeAll(keepingCapacity: true)
        _rowLayouts.removeAll(keepingCapacity: true)
        _sectionRowStartIndex.removeAll(keepingCapacity: true)
        _sectionRects.removeAll(keepingCapacity: true)
        _sectionCardContainers.removeAll(keepingCapacity: true)
        _mountedRowRange = 0..<0
        for v in _decorationViews {
            v.removeFromSuperview()
        }
        _decorationViews.removeAll(keepingCapacity: true)
    }

    private func _rebuildTable() {
        _clearRenderedViews()

        guard let ds = dataSource else {
            _sectionRowCounts = []
            contentSize = CGSize(width: bounds.width, height: 0)
            return
        }

        let sections = max(0, ds.numberOfSections(in: self))
        _sectionRowCounts = (0..<sections).map { max(0, ds.tableView(self, numberOfRowsInSection: $0)) }

        var totalRows = 0
        _sectionRowStartIndex.reserveCapacity(sections)
        for count in _sectionRowCounts {
            _sectionRowStartIndex.append(totalRows)
            totalRows += count
        }
        _rowLayouts.reserveCapacity(totalRows)
        _sectionRects.reserveCapacity(sections)
        _sectionCardContainers.reserveCapacity(sections)

        let width = bounds.width > 0 ? bounds.width : UIScreen.main.bounds.width
        let horizontalMargin: CGFloat = (style == .insetGrouped) ? 16 : 0
        let contentWidth = max(0, width - horizontalMargin * 2)
        let sectionGap: CGFloat = (style == .plain) ? 0 : sectionSpacing
        let delegate = _activeTableDelegate
        let defaultRowH: CGFloat = (rowHeight != UITableView.automaticDimension && rowHeight > 0)
            ? rowHeight
            : estimatedRowHeight
        let singleLineSep = (separatorStyle == .singleLine)
        let isPlain = (style == .plain)
        let isInsetGrouped = (style == .insetGrouped)
        let sepFlowH = separatorFlowHeight

        var cursorY: CGFloat = 0

        if let header = tableHeaderView {
            let h = header.frame.height > 0 ? header.frame.height : header.sizeThatFits(CGSize(width: width, height: 1000)).height
            header.frame = CGRect(x: 0, y: cursorY, width: width, height: h)
            if header.superview !== self { addSubview(header) }
            cursorY += h
        }

        var prevSectionHadFooter = false
        for section in 0..<sections {
            let customHeader = delegate?.tableView(self, viewForHeaderInSection: section)
            let headerTitle = ds.tableView(self, titleForHeaderInSection: section)
            let hasHeader = (customHeader != nil) || (headerTitle != nil && !(headerTitle!.isEmpty))

            if !isPlain {
                if section == 0 && cursorY == 0 {
                    cursorY += firstSectionTopInset
                } else if section > 0 && !prevSectionHadFooter {
                    cursorY += hasHeader ? (headedSectionTopSpacing ?? sectionGap) : sectionGap
                }
            }
            let sectionStartY = cursorY

            // Section Header
            if let customHeader {
                let delegateH = delegate?.tableView(self, heightForHeaderInSection: section) ?? UITableView.automaticDimension
                let h = delegateH != UITableView.automaticDimension ? delegateH : max(sectionHeaderHeight, customHeader.frame.height)
                customHeader.frame = CGRect(x: horizontalMargin, y: cursorY, width: contentWidth, height: h)
                addSubview(customHeader)
                _decorationViews.append(customHeader)
                cursorY += h
            } else if let headerTitle, !headerTitle.isEmpty {
                let delegateH = delegate?.tableView(self, heightForHeaderInSection: section) ?? UITableView.automaticDimension
                let h = delegateH != UITableView.automaticDimension ? delegateH : max(28, sectionHeaderHeight)
                let headerView = UIView(frame: CGRect(x: horizontalMargin, y: cursorY, width: contentWidth, height: h))
                headerView.backgroundColor = isPlain ? .secondarySystemBackground : .clear
                let lblY: CGFloat = (!isPlain && !uppercasesSectionHeaders) ? max(0, h - sectionHeaderTitleBottomOffset) : 0
                let lblH: CGFloat = (!isPlain && !uppercasesSectionHeaders) ? min(20, h) : h
                let lbl = UILabel(frame: CGRect(x: 20, y: lblY, width: max(0, contentWidth - 40), height: lblH))
                lbl.text = (isPlain || !uppercasesSectionHeaders) ? headerTitle : headerTitle.uppercased()
                lbl.font = sectionHeaderFont ?? .systemFont(ofSize: 13, weight: isPlain ? .semibold : .regular)
                lbl.textColor = .secondaryLabel
                headerView.addSubview(lbl)
                addSubview(headerView)
                _decorationViews.append(headerView)
                cursorY += h
            }

            let rows = _sectionRowCounts[section]
            let cardStartY = cursorY
            var sectionCardContainer: UIView?
            if isInsetGrouped && rows > 0 {
                let card = UIView()
                card.backgroundColor = .secondarySystemGroupedBackground
                card.layer.cornerRadius = sectionCardCornerRadius
                card.clipsToBounds = true
                addSubview(card)
                _decorationViews.append(card)
                sectionCardContainer = card
            }
            _sectionCardContainers.append(sectionCardContainer)

            // Fast geometry pass: compute every row's exact frame without instantiating cells.
            var localY: CGFloat = 0
            for row in 0..<rows {
                let cellH: CGFloat
                if let delegate {
                    let delegateH = delegate.tableView(self, heightForRowAt: IndexPath(row: row, section: section))
                    cellH = (delegateH != UITableView.automaticDimension && delegateH > 0) ? delegateH : defaultRowH
                } else {
                    cellH = defaultRowH
                }

                let hasSep = singleLineSep && (isPlain || row < rows - 1)
                _rowLayouts.append(_RowLayout(
                    section: section,
                    row: row,
                    minY: cursorY,
                    maxY: cursorY + cellH,
                    localY: localY,
                    x: horizontalMargin,
                    width: contentWidth,
                    height: cellH,
                    hasSeparator: hasSep
                ))

                let extraSep: CGFloat = (hasSep && sepFlowH > 0) ? sepFlowH : 0
                let lastRowExtra: CGFloat = (!hasSep && isInsetGrouped && sepFlowH > 0 && (cellH <= 51.5 || cellH >= 65)) ? sepFlowH : 0
                cursorY += cellH + extraSep + lastRowExtra
                localY += cellH + extraSep + lastRowExtra
            }

            if let card = sectionCardContainer {
                card.frame = CGRect(x: horizontalMargin, y: cardStartY, width: contentWidth, height: localY)
            }

            // Section Footer
            let customFooter = delegate?.tableView(self, viewForFooterInSection: section)
            let footerTitle = ds.tableView(self, titleForFooterInSection: section)
            if let customFooter {
                let delegateH = delegate?.tableView(self, heightForFooterInSection: section) ?? UITableView.automaticDimension
                let h = delegateH != UITableView.automaticDimension ? delegateH : max(sectionFooterHeight, customFooter.frame.height)
                customFooter.frame = CGRect(x: horizontalMargin, y: cursorY, width: contentWidth, height: h)
                addSubview(customFooter)
                _decorationViews.append(customFooter)
                cursorY += h
            } else if let footerTitle, !footerTitle.isEmpty {
                let delegateH = delegate?.tableView(self, heightForFooterInSection: section) ?? UITableView.automaticDimension
                let labelW = max(0, contentWidth - 40)
                let lbl = UILabel(frame: CGRect(x: 20, y: 11, width: labelW, height: 18))
                lbl.text = footerTitle
                lbl.font = .systemFont(ofSize: 13, weight: .regular)
                lbl.textColor = .secondaryLabel
                lbl.numberOfLines = 0
                lbl._openPeachLineSpacing = 1.0
                let fitH = ceil(lbl.sizeThatFits(CGSize(width: labelW, height: 400)).height)
                lbl.frame = CGRect(x: 20, y: 7.34, width: labelW, height: max(16, fitH))
                let h = delegateH != UITableView.automaticDimension ? delegateH : max(22, max(sectionFooterHeight, fitH + 17.0))
                let footerView = UIView(frame: CGRect(x: horizontalMargin, y: cursorY, width: contentWidth, height: h))
                footerView.backgroundColor = .clear
                footerView.addSubview(lbl)
                addSubview(footerView)
                _decorationViews.append(footerView)
                cursorY += h
            }
            prevSectionHadFooter = (customFooter != nil) || (footerTitle != nil && !(footerTitle!.isEmpty))

            let sectionRect = CGRect(
                x: horizontalMargin,
                y: sectionStartY,
                width: contentWidth,
                height: max(0, cursorY - sectionStartY)
            )
            _sectionRects.append(sectionRect)
        }

        if let footer = tableFooterView {
            let h = footer.frame.height > 0 ? footer.frame.height : footer.sizeThatFits(CGSize(width: width, height: 1000)).height
            footer.frame = CGRect(x: 0, y: cursorY, width: width, height: h)
            if footer.superview !== self { addSubview(footer) }
            cursorY += h
        }

        contentSize = CGSize(width: width, height: cursorY)
        _syncVisibleCells()
    }

    private func _visibleRowRange() -> Range<Int> {
        let total = _rowLayouts.count
        guard total > 0 else { return 0..<0 }

        let visibleHeight = bounds.height
        // Unframed tables (e.g. `UITableView()` in unit tests) have no viewport height to clip against.
        guard visibleHeight > 0 else { return 0..<total }

        let baseRowH = (rowHeight != UITableView.automaticDimension && rowHeight > 0) ? rowHeight : estimatedRowHeight
        let overscan = max(baseRowH * 2, 120)
        let visMinY = bounds.origin.y - overscan
        let visMaxY = bounds.origin.y + visibleHeight + overscan

        // Binary search for the first row whose bottom edge exceeds visMinY.
        var lo = 0
        var hi = total
        while lo < hi {
            let mid = lo + ((hi - lo) >> 1)
            if _rowLayouts[mid].maxY <= visMinY {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        let firstIdx = lo

        // Binary search for the first row at or after firstIdx whose top edge reaches visMaxY.
        lo = firstIdx
        hi = total
        while lo < hi {
            let mid = lo + ((hi - lo) >> 1)
            if _rowLayouts[mid].minY < visMaxY {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        let endIdx = lo

        return firstIdx..<endIdx
    }

    private func _recycleRow(at flatIndex: Int) {
        let entry = _rowLayouts[flatIndex]
        let ip = IndexPath(row: entry.row, section: entry.section)
        if let cell = _cellsByIndexPath.removeValue(forKey: ip) {
            cell._tableRowIndexPath = nil
            cell.removeFromSuperview()
            if let id = cell.reuseIdentifier {
                _reusePool[id, default: []].append(cell)
            }
        }
        if let sep = _separatorsByIndexPath.removeValue(forKey: ip) {
            sep.removeFromSuperview()
            _separatorReusePool.append(sep)
        }
    }

    private func _mountRow(at flatIndex: Int, dataSource ds: any UITableViewDataSource) {
        let entry = _rowLayouts[flatIndex]
        let ip = IndexPath(row: entry.row, section: entry.section)
        guard _cellsByIndexPath[ip] == nil else { return }

        let cell = ds.tableView(self, cellForRowAt: ip)
        _cellsByIndexPath[ip] = cell

        let card = (entry.section < _sectionCardContainers.count) ? _sectionCardContainers[entry.section] : nil
        if let card {
            cell.frame = CGRect(x: 0, y: entry.localY, width: entry.width, height: entry.height)
            card.addSubview(cell)
        } else {
            cell.frame = CGRect(x: entry.x, y: entry.minY, width: entry.width, height: entry.height)
            addSubview(cell)
        }

        cell.setSelected(_selectedIndexPaths.contains(ip), animated: false)
        cell.layoutIfNeeded()

        cell._tableRowIndexPath = ip
        if cell._owningTableView !== self || cell._tableRowTapRecognizer == nil {
            if let oldTap = cell._tableRowTapRecognizer {
                cell.removeGestureRecognizer(oldTap)
            }
            let tap = UITapGestureRecognizer { [weak self, weak cell] _ in
                guard let self, let cell, let rowIP = cell._tableRowIndexPath else { return }
                self.triggerRowTap(at: rowIP)
            }
            cell._tableRowTapRecognizer = tap
            cell._owningTableView = self
            cell.addGestureRecognizer(tap)
        }

        if entry.hasSeparator {
            let effectiveSepInset = cell.separatorInset ?? separatorInset
            let sepH: CGFloat = separatorFlowHeight > 0 ? separatorFlowHeight : 0.5
            let sepY = (card != nil ? entry.localY : entry.minY) + entry.height - (separatorFlowHeight > 0 ? 0 : 0.5)
            let sepX = (card != nil ? 0 : entry.x) + effectiveSepInset.left
            let sepW = max(0, entry.width - effectiveSepInset.left - effectiveSepInset.right)
            let sep = _separatorReusePool.popLast() ?? UIView()
            sep.frame = CGRect(x: sepX, y: sepY, width: sepW, height: sepH)
            sep.backgroundColor = separatorColor ?? .separator
            sep.isUserInteractionEnabled = false
            if let card {
                card.addSubview(sep)
            } else {
                addSubview(sep)
            }
            _separatorsByIndexPath[ip] = sep
        }
    }

    private func _syncVisibleCells() {
        guard !_isSyncingVisibleCells else { return }
        guard let ds = dataSource, !_rowLayouts.isEmpty else { return }

        _isSyncingVisibleCells = true
        defer { _isSyncingVisibleCells = false }

        let desiredRange = _visibleRowRange()
        let oldRange = _mountedRowRange

        if desiredRange == oldRange && _cellsByIndexPath.count == desiredRange.count {
            return
        }

        // 1. Recycle rows leaving the visible+overscan window first so entering rows reuse them immediately.
        if !oldRange.isEmpty {
            if desiredRange.isEmpty {
                for i in oldRange {
                    _recycleRow(at: i)
                }
            } else {
                if oldRange.lowerBound < desiredRange.lowerBound {
                    let recycleEnd = min(oldRange.upperBound, desiredRange.lowerBound)
                    for i in oldRange.lowerBound..<recycleEnd {
                        _recycleRow(at: i)
                    }
                }
                if oldRange.upperBound > desiredRange.upperBound {
                    let recycleStart = max(oldRange.lowerBound, desiredRange.upperBound)
                    for i in recycleStart..<oldRange.upperBound {
                        _recycleRow(at: i)
                    }
                }
            }
        }

        // 2. Materialize newly entering rows.
        if !desiredRange.isEmpty {
            if oldRange.isEmpty {
                for i in desiredRange {
                    _mountRow(at: i, dataSource: ds)
                }
            } else {
                if desiredRange.lowerBound < oldRange.lowerBound {
                    let mountEnd = min(desiredRange.upperBound, oldRange.lowerBound)
                    for i in desiredRange.lowerBound..<mountEnd {
                        _mountRow(at: i, dataSource: ds)
                    }
                }
                if desiredRange.upperBound > oldRange.upperBound {
                    let mountStart = max(desiredRange.lowerBound, oldRange.upperBound)
                    for i in mountStart..<desiredRange.upperBound {
                        _mountRow(at: i, dataSource: ds)
                    }
                }
            }
        }

        _mountedRowRange = desiredRange
        _orderedIndexPaths.removeAll(keepingCapacity: true)
        if !desiredRange.isEmpty {
            _orderedIndexPaths.reserveCapacity(desiredRange.count)
            for i in desiredRange {
                let entry = _rowLayouts[i]
                _orderedIndexPaths.append(IndexPath(row: entry.row, section: entry.section))
            }
        }
    }

    private func _relayoutExistingTable() {
        _syncVisibleCells()
        for cell in _cellsByIndexPath.values {
            cell.layoutIfNeeded()
        }
    }
}
