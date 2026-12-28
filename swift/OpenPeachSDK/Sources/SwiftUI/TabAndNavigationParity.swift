import CoreGraphics
import Foundation
import QuartzCore
import UIKit

// MARK: - Supporting Configuration Types

internal enum _TabViewStyleKind: Equatable {
    case automatic
    case page(PageTabViewStyle.IndexDisplayMode)
}

internal struct _SearchableConfig {
    let text: Binding<String>
    let placement: SearchFieldPlacement
    let prompt: String
}

// MARK: - Liquid Glass Chrome View (iOS 27.2)

/// Backing `UIView` for iOS 27.2 Liquid Glass surfaces (floating tab bar platter,
/// navigation bar chrome pills, scroll-edge backdrop, and searchable bar).
/// Stores the Wave 1 `op_commit.h` Liquid Glass wire-contract parameters
/// (`OP_FIELD_BACKDROP_BLUR_SIGMA = 26`, `OP_FIELD_BACKDROP_TINT = 27`,
/// `OP_FIELD_GLASS_SPECULAR_OPACITY = 28`) alongside calibrated `CALayer` styling.
@MainActor
public final class _OpenPeachLiquidGlassView: UIView {
    public static let wireBackdropBlurSigmaFieldId: UInt16 = 26
    public static let wireBackdropTintFieldId: UInt16 = 27
    public static let wireGlassSpecularOpacityFieldId: UInt16 = 28

    public private(set) var glassStyle: Glass = .regular
    public private(set) var backdropBlurSigma: CGFloat = 18.0
    public private(set) var backdropTintColor: UIColor = UIColor(white: 1.0, alpha: 0.82)
    public private(set) var glassSpecularOpacity: CGFloat = 0.35

    public override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        layer.cornerCurve = .continuous
    }

    public func applyGlass(
        _ glass: Glass,
        colorScheme: ColorScheme,
        cornerRadius: CGFloat,
        elevationShadow: Bool = true
    ) {
        self.glassStyle = glass
        let isDark = (colorScheme == .dark)

        let sigma: CGFloat
        let specular: CGFloat
        let baseTint: UIColor
        switch glass.variant {
        case .regular:
            sigma = 18.0
            specular = isDark ? 0.28 : 0.35
            baseTint = isDark
                ? UIColor(red: 44.0 / 255.0, green: 44.0 / 255.0, blue: 46.0 / 255.0, alpha: 0.82)
                : UIColor(white: 1.0, alpha: 0.82)
        case .clear:
            sigma = 10.0
            specular = isDark ? 0.18 : 0.22
            baseTint = isDark
                ? UIColor(red: 44.0 / 255.0, green: 44.0 / 255.0, blue: 46.0 / 255.0, alpha: 0.45)
                : UIColor(white: 1.0, alpha: 0.48)
        case .identity:
            sigma = 0.0
            specular = 0.0
            baseTint = .clear
        }

        let resolvedTint: UIColor
        if let customTint = glass.tintColor {
            resolvedTint = customTint.uiColor.withAlphaComponent(isDark ? 0.32 : 0.22)
        } else {
            resolvedTint = baseTint
        }

        self.backdropBlurSigma = sigma
        self.backdropTintColor = resolvedTint
        self.glassSpecularOpacity = specular

        layer.cornerRadius = cornerRadius
        layer.cornerCurve = .continuous
        if isDark && glass.variant != .identity && glass.tintColor == nil {
            backgroundColor = .clear
            layer.backdropBlurSigma = sigma
            layer.backdropTint = UIColor(white: 1.0, alpha: glass.variant == .regular ? 0.08 : 0.04).cgColor
            layer.glassSpecularOpacity = 0.0
        } else {
            backgroundColor = resolvedTint
        }

        if glass.variant != .identity {
            layer.borderWidth = 0.75
            layer.borderColor = (isDark
                ? UIColor(white: 1.0, alpha: 0.12)
                : UIColor(white: 0.0, alpha: 0.08)).cgColor
        } else {
            layer.borderWidth = 0
            layer.borderColor = nil
        }

        if elevationShadow && glass.variant != .identity {
            layer.shadowColor = UIColor.black.cgColor
            layer.shadowOpacity = isDark ? 0.05 : 0.04
            layer.shadowRadius = 6
            layer.shadowOffset = CGSize(width: 0, height: 2)
        } else {
            layer.shadowOpacity = 0
            layer.shadowRadius = 0
            layer.shadowOffset = .zero
        }
    }
}

// MARK: - iOS 27.2 Floating Liquid Glass Tab Bar

/// Measured iOS 27.2 floating `TabView` Liquid Glass pill container
/// (calibrated against `IOS_FLOATING_TAB_BAR_MEASUREMENTS` in `device-presets.ts`).
@MainActor
public final class _OpenPeachFloatingTabBarView: UIView {
    /// Total bottom safe-area + floating bar height (pt).
    public static let barHeightPt: CGFloat = 83
    /// Distance from the platter's bottom edge to the bottom of the viewport (pt).
    public static let platterBottomGapPt: CGFloat = 21
    /// Height of the floating Liquid Glass capsule platter (pt).
    public static let platterHeightPt: CGFloat = 62
    /// Inset of the active selection capsule and tab buttons from platter edges (pt).
    public static let buttonInsetPt: CGFloat = 4
    /// Height of each tab button / active selection capsule (pt).
    public static let buttonHeightPt: CGFloat = 54
    /// Vertical center of the SF Symbol icon within each tab button (pt).
    public static let iconCenterYPt: CGFloat = 19.5
    /// Top offset of the tab title label within each tab button (pt).
    public static let labelTopPt: CGFloat = 35.0
    /// Tab title font size (pt).
    public static let labelFontSizePt: CGFloat = 10

    public let platterView = _OpenPeachLiquidGlassView()
    public let selectionCapsuleView = UIView()
    public private(set) var tabButtons: [_OpenPeachInteractiveView] = []
    public private(set) var activeIndex: Int = 0
    public private(set) var tabTitles: [String] = []
    public private(set) var tabSystemImages: [String?] = []

    public override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        backgroundColor = .clear
        accessibilityIdentifier = "openpeach.tabview.floatingBar"
        platterView.accessibilityIdentifier = "openpeach.tabview.platter"
        selectionCapsuleView.accessibilityIdentifier = "openpeach.tabview.selectionCapsule"
        selectionCapsuleView.layer.cornerCurve = .continuous
        addSubview(platterView)
        platterView.addSubview(selectionCapsuleView)
    }

    internal func configure(
        entries: [_OpenPeachTabEntry],
        activeIndex: Int,
        viewportSize: CGSize,
        tintColor: UIColor,
        colorScheme: ColorScheme,
        onSelect: @escaping @MainActor (Int) -> Void
    ) {
        let count = entries.count
        guard count > 0 else {
            isHidden = true
            tabButtons.forEach { $0.removeFromSuperview() }
            tabButtons = []
            tabTitles = []
            tabSystemImages = []
            return
        }
        isHidden = false
        let clampedActive = max(0, min(activeIndex, count - 1))
        self.activeIndex = clampedActive
        self.tabTitles = entries.map { $0.title ?? "" }
        self.tabSystemImages = entries.map { $0.systemImage }

        let isDark = (colorScheme == .dark)
        let platterBottomGap: CGFloat = isDark ? 21 : 20.33
        let platterHeight: CGFloat = isDark ? 62 : 63.33
        let buttonHeight: CGFloat = isDark ? 54 : 55.33
        let iconCenterY: CGFloat = isDark ? 19.5 : 20.33
        let labelTop: CGFloat = isDark ? 35.0 : 35.33

        let maxPlatterW = max(88, viewportSize.width - 40)
        let platterWidth: CGFloat
        if count == 1 {
            platterWidth = min(maxPlatterW, 112)
        } else if count == 2 {
            // Exact measured iOS 27.2 platter width for 2 items
            platterWidth = min(maxPlatterW, 188)
        } else {
            platterWidth = isDark
                ? min(maxPlatterW, max(188, CGFloat(count) * 89 + 7))
                : min(maxPlatterW, max(188, CGFloat(count) * 90 + 8))
        }
        let platterX = max(0, (viewportSize.width - platterWidth) / 2)
        let platterY = max(0, viewportSize.height - platterBottomGap - platterHeight)

        _setFrameIfChanged(self, to: CGRect(x: 0, y: platterY, width: viewportSize.width, height: platterHeight + platterBottomGap))
        _setFrameIfChanged(platterView, to: CGRect(x: platterX, y: 0, width: platterWidth, height: platterHeight))
        platterView.applyGlass(.regular, colorScheme: colorScheme, cornerRadius: platterHeight / 2, elevationShadow: true)
        if isDark {
            platterView.layer.backdropTint = UIColor(white: 1.0, alpha: 0.20).cgColor
            platterView.layer.borderWidth = 0
            platterView.layer.borderColor = nil
        }

        let inset = Self.buttonInsetPt
        let horizontalInset: CGFloat = (count == 3) ? 8.33 : (count >= 4 ? 12 : inset)
        let innerWidth = max(0, platterWidth - 2 * horizontalInset)
        let slotWidth = innerWidth / CGFloat(count)

        let capsuleWidth = count == 3
            ? min(platterWidth - 2 * inset, slotWidth + 9)
            : (count >= 4 ? min(platterWidth - 2 * inset, slotWidth + (horizontalInset - inset) * 2) : slotWidth)
        let capsuleX: CGFloat
        if clampedActive == 0 {
            capsuleX = inset
        } else if clampedActive == count - 1 {
            capsuleX = platterWidth - inset - capsuleWidth
        } else {
            let activeCenterX = horizontalInset + (CGFloat(clampedActive) + 0.5) * slotWidth
            capsuleX = max(inset, min(platterWidth - inset - capsuleWidth, activeCenterX - capsuleWidth / 2))
        }
        let capsuleFrame = CGRect(
            x: capsuleX,
            y: inset,
            width: capsuleWidth,
            height: buttonHeight
        )
        _setFrameIfChanged(selectionCapsuleView, to: capsuleFrame)
        selectionCapsuleView.layer.cornerRadius = buttonHeight / 2
        selectionCapsuleView.layer.cornerCurve = .continuous
        selectionCapsuleView.backgroundColor = isDark
            ? UIColor(red: 0.0, green: 0.14, blue: 0.30, alpha: 0.48)
            : UIColor(white: 0.0, alpha: 0.07)

        // Reuse or rebuild tab buttons
        while tabButtons.count > count {
            tabButtons.removeLast().removeFromSuperview()
        }
        while tabButtons.count < count {
            let btn = _OpenPeachInteractiveView()
            btn.backgroundColor = .clear
            let tap = UITapGestureRecognizer { [weak btn] _ in
                btn?.triggerTap()
            }
            btn.addGestureRecognizer(tap)
            platterView.addSubview(btn)
            tabButtons.append(btn)
        }

        let normalColor: UIColor = isDark ? .white : UIColor(white: 14.0 / 255.0, alpha: 1.0)
        let activeColor: UIColor = isDark
            ? (tintColor == .systemBlue
                ? UIColor(red: 54.0 / 255.0, green: 199.0 / 255.0, blue: 1.0, alpha: 1.0)
                : tintColor.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark)))
            : tintColor
        for idx in 0..<count {
            let entry = entries[idx]
            let isSelected = (idx == clampedActive)
            let btn = tabButtons[idx]
            btn.accessibilityIdentifier = "openpeach.tabview.tab.\(idx)"
            _setFrameIfChanged(btn, to: CGRect(
                x: horizontalInset + CGFloat(idx) * slotWidth,
                y: inset,
                width: slotWidth,
                height: buttonHeight
            ))
            btn.onTapAction = {
                MainActor.assumeIsolated {
                    onSelect(idx)
                }
            }

            let itemColor = isSelected ? activeColor : normalColor
            var desiredChildren: [UIView] = []

            if let sysName = entry.systemImage, !sysName.isEmpty {
                let iv = (btn.subviews.first { $0 is UIImageView } as? UIImageView) ?? UIImageView()
                let symImg = UIImage(systemName: sysName)
                iv.image = symImg
                iv.contentMode = .scaleAspectFit
                iv.tintColor = itemColor
                let iconW: CGFloat
                let iconH: CGFloat
                if let s = symImg?.size, s.width > 0 && s.height > 0 {
                    let sf: CGFloat = 23.2 / 17.0
                    iconW = s.width * sf
                    iconH = s.height * sf
                } else {
                    iconW = 24
                    iconH = 24
                }
                let iconY: CGFloat = (entry.title?.isEmpty == false)
                    ? (iconCenterY - iconH / 2)
                    : ((buttonHeight - iconH) / 2)
                _setFrameIfChanged(iv, to: CGRect(
                    x: ((slotWidth - iconW) / 2 * 3).rounded() / 3,
                    y: iconY,
                    width: iconW,
                    height: iconH
                ))
                desiredChildren.append(iv)
            }

            if let title = entry.title, !title.isEmpty {
                let lbl = (btn.subviews.first { $0 is UILabel } as? UILabel) ?? UILabel()
                lbl.text = title
                lbl.font = .systemFont(
                    ofSize: Self.labelFontSizePt,
                    weight: isSelected ? .semibold : .medium
                )
                lbl.textColor = itemColor
                lbl.textAlignment = .center
                lbl.numberOfLines = 1
                let lblY: CGFloat = (entry.systemImage?.isEmpty == false)
                    ? labelTop
                    : ((buttonHeight - 13) / 2)
                _setFrameIfChanged(lbl, to: CGRect(
                    x: 2,
                    y: lblY,
                    width: max(0, slotWidth - 4),
                    height: 13
                ))
                desiredChildren.append(lbl)
            }

            _reconcileSubviews(of: btn, desired: desiredChildren)
        }
    }
}

// MARK: - Page TabView Indicator

@MainActor
public final class _OpenPeachPageIndicatorView: UIView {
    public private(set) var dots: [_OpenPeachInteractiveView] = []
    public private(set) var activeIndex: Int = 0

    public override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        backgroundColor = .clear
        accessibilityIdentifier = "openpeach.tabview.pageIndicator"
    }

    internal func configure(
        count: Int,
        activeIndex: Int,
        viewportSize: CGSize,
        tintColor: UIColor,
        colorScheme: ColorScheme,
        onSelect: @escaping @MainActor (Int) -> Void
    ) {
        guard count > 0 else {
            isHidden = true
            return
        }
        isHidden = false
        self.activeIndex = max(0, min(activeIndex, count - 1))
        let dotSize: CGFloat = 7
        let spacing: CGFloat = 8
        let totalW = CGFloat(count) * dotSize + CGFloat(max(0, count - 1)) * spacing
        let bottomSafe = max(21, UIScreen.main.safeAreaInsets.bottom)
        let frame = CGRect(
            x: (viewportSize.width - totalW) / 2,
            y: max(0, viewportSize.height - bottomSafe - 16),
            width: totalW,
            height: 16
        )
        _setFrameIfChanged(self, to: frame)

        while dots.count > count {
            dots.removeLast().removeFromSuperview()
        }
        while dots.count < count {
            let dot = _OpenPeachInteractiveView()
            let tap = UITapGestureRecognizer { [weak dot] _ in dot?.triggerTap() }
            dot.addGestureRecognizer(tap)
            addSubview(dot)
            dots.append(dot)
        }

        let isDark = (colorScheme == .dark)
        let inactiveColor = isDark ? UIColor(white: 1.0, alpha: 0.3) : UIColor(white: 0.0, alpha: 0.25)
        for idx in 0..<count {
            let dot = dots[idx]
            dot.accessibilityIdentifier = "openpeach.tabview.pageDot.\(idx)"
            _setFrameIfChanged(dot, to: CGRect(
                x: CGFloat(idx) * (dotSize + spacing),
                y: (16 - dotSize) / 2,
                width: dotSize,
                height: dotSize
            ))
            dot.layer.cornerRadius = dotSize / 2
            dot.backgroundColor = (idx == self.activeIndex) ? tintColor : inactiveColor
            dot.onTapAction = {
                MainActor.assumeIsolated {
                    onSelect(idx)
                }
            }
        }
    }
}

// MARK: - iOS 27.2 Liquid Glass Searchable Bar

@MainActor
public final class _OpenPeachSearchBarView: UIView {
    public let pillView = _OpenPeachLiquidGlassView()
    public let leadingIconView = UIImageView()
    public let textLabel = UILabel()
    public let textField = UITextField()
    public let trailingIconView = UIImageView()
    public let clearButton = _OpenPeachInteractiveView()

    public private(set) var prompt: String = "Search"
    public private(set) var currentText: String = ""
    private var onTextChange: (@MainActor (String) -> Void)?

    public override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        backgroundColor = .clear
        accessibilityIdentifier = "openpeach.searchable.bar"
        pillView.accessibilityIdentifier = "openpeach.searchable.pill"

        leadingIconView.image = UIImage(systemName: "magnifyingglass")
        leadingIconView.contentMode = .scaleAspectFit

        textLabel.font = .systemFont(ofSize: 17, weight: .medium)
        textLabel.numberOfLines = 1
        textLabel.accessibilityIdentifier = "openpeach.searchable.label"

        textField.accessibilityIdentifier = "openpeach.searchable.field"
        textField.backgroundColor = .clear

        trailingIconView.contentMode = .scaleAspectFit

        clearButton.backgroundColor = .clear
        clearButton.accessibilityIdentifier = "openpeach.searchable.clear"
        let clearTap = UITapGestureRecognizer { [weak self] _ in
            self?.clearButton.triggerTap()
        }
        clearButton.addGestureRecognizer(clearTap)

        addSubview(pillView)
        pillView.addSubview(leadingIconView)
        pillView.addSubview(textField)
        pillView.addSubview(textLabel)
        pillView.addSubview(trailingIconView)
        pillView.addSubview(clearButton)
    }

    /// Programmatically updates the search query, writing back through the bound SwiftUI `Binding<String>`.
    public func setSearchText(_ newText: String) {
        currentText = newText
        textField.text = newText
        textLabel.text = newText.isEmpty ? prompt : newText
        onTextChange?(newText)
    }

    internal func configure(
        config: _SearchableConfig,
        frame: CGRect,
        colorScheme: ColorScheme,
        onInvalidate: @escaping @MainActor () -> Void
    ) {
        _setFrameIfChanged(self, to: frame)
        _setFrameIfChanged(pillView, to: CGRect(origin: .zero, size: frame.size))
        pillView.applyGlass(.regular, colorScheme: colorScheme, cornerRadius: frame.height / 2, elevationShadow: true)
        if colorScheme != .dark {
            pillView.backgroundColor = UIColor(red: 247.0 / 255.0, green: 247.0 / 255.0, blue: 252.0 / 255.0, alpha: 0.96)
            pillView.layer.borderColor = UIColor(white: 1.0, alpha: 0.95).cgColor
            pillView.layer.borderWidth = 1.0
            pillView.layer.shadowOpacity = 0.16
            pillView.layer.shadowRadius = 1.0
            pillView.layer.shadowOffset = CGSize(width: 0, height: 0.15)
        }

        let isDark = (colorScheme == .dark)
        let text = config.text.wrappedValue
        self.prompt = config.prompt
        self.currentText = text
        self.onTextChange = { updated in
            config.text.wrappedValue = updated
            onInvalidate()
        }

        let iconColor: UIColor = isDark
            ? UIColor(white: 1.0, alpha: 0.65)
            : UIColor(red: 60.0 / 255.0, green: 60.0 / 255.0, blue: 67.0 / 255.0, alpha: 0.52)
        leadingIconView.tintColor = isDark ? .white : .label
        _setFrameIfChanged(leadingIconView, to: CGRect(x: 15, y: (frame.height - 17) / 2, width: 17, height: 17))

        let fieldX: CGFloat = 41.67
        let fieldW = max(0, frame.width - fieldX - 38)
        _setFrameIfChanged(textField, to: CGRect(x: fieldX, y: 0, width: fieldW, height: frame.height))
        textField.text = text
        textField.placeholder = nil
        textField.isHidden = true

        _setFrameIfChanged(textLabel, to: CGRect(x: fieldX, y: 0.33, width: fieldW, height: frame.height))
        textLabel.text = text.isEmpty ? config.prompt : text
        textLabel.textColor = text.isEmpty ? iconColor : (isDark ? .white : .label)

        let trailingName = text.isEmpty ? "mic.fill" : "xmark.circle.fill"
        trailingIconView.image = UIImage(systemName: trailingName)
        trailingIconView.tintColor = iconColor
        trailingIconView.isHidden = text.isEmpty
        _setFrameIfChanged(trailingIconView, to: CGRect(x: max(fieldX, frame.width - 30), y: (frame.height - 17) / 2, width: 17, height: 17))

        _setFrameIfChanged(clearButton, to: CGRect(x: max(fieldX, frame.width - 36), y: 0, width: 36, height: frame.height))
        clearButton.isHidden = text.isEmpty
        clearButton.onTapAction = { [weak self] in
            MainActor.assumeIsolated {
                self?.setSearchText("")
            }
        }
    }
}

// MARK: - Tab Entry Extraction

internal struct _OpenPeachTabEntry {
    var content: AnyView
    var title: String?
    var systemImage: String?
    var tag: AnyHashable?
    var role: TabRole?
}

internal protocol _OpenPeachTabContainerFlattenable {
    @MainActor func _flattenTabEntries() -> [_OpenPeachTabEntry]
}

internal protocol _OpenPeachTabMetadataUnwrappable {
    @MainActor func _extractTabEntry() -> _OpenPeachTabEntry
}

@MainActor
private func _extractLabelInfo(from view: Any) -> (title: String?, systemImage: String?) {
    if let extractable = view as? _LabelExtractable {
        return (extractable._labelTitle, extractable._labelSystemImage)
    }
    if let text = view as? Text {
        return (text.content, nil)
    }
    if let image = view as? Image {
        if case .system(let name) = image.source {
            return (nil, name)
        }
        return (nil, nil)
    }
    var foundTitle: String? = nil
    var foundImage: String? = nil
    let mirror = Mirror(reflecting: view)
    for child in mirror.children {
        let info = _extractLabelInfo(from: child.value)
        if foundTitle == nil, let t = info.title { foundTitle = t }
        if foundImage == nil, let img = info.systemImage { foundImage = img }
    }
    return (foundTitle, foundImage)
}

@MainActor
internal func _extractTabEntries(from view: Any) -> [_OpenPeachTabEntry] {
    if view is EmptyView {
        return []
    }
    if let flattenable = view as? _OpenPeachTabContainerFlattenable {
        return flattenable._flattenTabEntries()
    }
    if let unwrappable = view as? _OpenPeachTabMetadataUnwrappable {
        return [unwrappable._extractTabEntry()]
    }
    if let anyView = view as? AnyView {
        return [_OpenPeachTabEntry(content: anyView, title: nil, systemImage: nil, tag: nil, role: nil)]
    }
    if let v = view as? any View {
        return [_OpenPeachTabEntry(content: AnyView(v), title: nil, systemImage: nil, tag: nil, role: nil)]
    }
    return []
}

extension TupleView: _OpenPeachTabContainerFlattenable {
    @MainActor func _flattenTabEntries() -> [_OpenPeachTabEntry] {
        var result: [_OpenPeachTabEntry] = []
        let mirror = Mirror(reflecting: value)
        for child in mirror.children {
            result.append(contentsOf: _extractTabEntries(from: child.value))
        }
        return result
    }
}

extension Group: _OpenPeachTabContainerFlattenable {
    @MainActor func _flattenTabEntries() -> [_OpenPeachTabEntry] {
        _extractTabEntries(from: content)
    }
}

extension _ConditionalContent: _OpenPeachTabContainerFlattenable {
    @MainActor func _flattenTabEntries() -> [_OpenPeachTabEntry] {
        switch storage {
        case .trueContent(let first): return _extractTabEntries(from: first)
        case .falseContent(let second): return _extractTabEntries(from: second)
        }
    }
}

extension _ViewArray: _OpenPeachTabContainerFlattenable {
    @MainActor func _flattenTabEntries() -> [_OpenPeachTabEntry] {
        views.flatMap { _extractTabEntries(from: $0) }
    }
}

extension ForEach: _OpenPeachTabContainerFlattenable where Content: View {
    @MainActor func _flattenTabEntries() -> [_OpenPeachTabEntry] {
        var result: [_OpenPeachTabEntry] = []
        for element in data {
            result.append(contentsOf: _extractTabEntries(from: content(element)))
        }
        return result
    }
}

extension Tab: _OpenPeachTabMetadataUnwrappable {
    @MainActor func _extractTabEntry() -> _OpenPeachTabEntry {
        let labelInfo = _extractLabelInfo(from: label)
        let tagValue: AnyHashable? = value.map { AnyHashable($0) }
        return _OpenPeachTabEntry(
            content: AnyView(content),
            title: labelInfo.title,
            systemImage: labelInfo.systemImage,
            tag: tagValue,
            role: role
        )
    }
}

extension _TabItemModifierView: _OpenPeachTabMetadataUnwrappable {
    @MainActor func _extractTabEntry() -> _OpenPeachTabEntry {
        let labelInfo = _extractLabelInfo(from: label)
        if let inner = content as? _OpenPeachTabMetadataUnwrappable {
            var entry = inner._extractTabEntry()
            if entry.title == nil { entry.title = labelInfo.title }
            if entry.systemImage == nil { entry.systemImage = labelInfo.systemImage }
            return entry
        }
        return _OpenPeachTabEntry(
            content: AnyView(content),
            title: labelInfo.title,
            systemImage: labelInfo.systemImage,
            tag: nil,
            role: nil
        )
    }
}

extension _TagModifierView: _OpenPeachTabMetadataUnwrappable {
    @MainActor func _extractTabEntry() -> _OpenPeachTabEntry {
        if let inner = content as? _OpenPeachTabMetadataUnwrappable {
            var entry = inner._extractTabEntry()
            entry.tag = AnyHashable(tag)
            return entry
        }
        return _OpenPeachTabEntry(
            content: AnyView(content),
            title: nil,
            systemImage: nil,
            tag: AnyHashable(tag),
            role: nil
        )
    }
}

// MARK: - Primitive Renderers for TabView & Modifiers

@MainActor
public final class _HostedTabContainerView: UIView {
    public private(set) var tabBarView: _OpenPeachFloatingTabBarView?
    public private(set) var pageIndicatorView: _OpenPeachPageIndicatorView?
    public private(set) var activeTabIndex: Int = 0
    public private(set) var tabCount: Int = 0

    internal func updateChrome(
        contentView: UIView?,
        tabBar: _OpenPeachFloatingTabBarView?,
        pageIndicator: _OpenPeachPageIndicatorView?,
        activeIndex: Int,
        tabCount: Int
    ) {
        self.tabBarView = tabBar
        self.pageIndicatorView = pageIndicator
        self.activeTabIndex = activeIndex
        self.tabCount = tabCount

        var desired: [UIView] = []
        if let contentView { desired.append(contentView) }
        if let tabBar { desired.append(tabBar) }
        if let pageIndicator { desired.append(pageIndicator) }
        _reconcileSubviews(of: self, desired: desired)
    }
}

extension TabView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let viewport = CGSize(
            width: context.proposedSize.width > 0 ? context.proposedSize.width : UIScreen.main.bounds.width,
            height: context.proposedSize.height > 0 ? context.proposedSize.height : UIScreen.main.bounds.height
        )

        let entries = _extractTabEntries(from: content)
        let (container, reused) = context.reuseOrCreateView(as: _HostedTabContainerView.self) {
            let v = _HostedTabContainerView(frame: CGRect(origin: .zero, size: viewport))
            v.backgroundColor = .clear
            return v
        }
        if reused && (abs(container.bounds.size.width - viewport.width) > 1e-4 || abs(container.bounds.size.height - viewport.height) > 1e-4) {
            container.frame = CGRect(origin: container.frame.origin, size: viewport)
        }

        // Graceful fallback when TabView has empty content
        guard !entries.isEmpty else {
            container.updateChrome(contentView: nil, tabBar: nil, pageIndicator: nil, activeIndex: 0, tabCount: 0)
            return _RenderedNode(view: container, size: viewport, expandsWidth: true, expandsHeight: true)
        }

        let selectedIndexBox = context.stateStore.stateBox(
            forKey: "\(context.structuralID.pathKey)/TabView.selectedIndex",
            initialValue: 0,
            onInvalidate: context.onInvalidate
        )

        // Resolve active tab index from selection binding or internal state (with missing-tag fallback)
        let activeIndex: Int
        if let selectionBinding = selection {
            let targetTag = AnyHashable(selectionBinding.wrappedValue)
            if let matchedIndex = entries.firstIndex(where: { $0.tag == targetTag }) {
                activeIndex = matchedIndex
                selectedIndexBox.value = matchedIndex
            } else if let intSelection = selectionBinding.wrappedValue as? Int,
                      intSelection >= 0 && intSelection < entries.count {
                activeIndex = intSelection
                selectedIndexBox.value = intSelection
            } else {
                activeIndex = max(0, min(selectedIndexBox.value, entries.count - 1))
            }
        } else {
            activeIndex = max(0, min(selectedIndexBox.value, entries.count - 1))
        }

        let activeEntry = entries[activeIndex]
        let isPageStyle: Bool
        let pageDisplayMode: PageTabViewStyle.IndexDisplayMode
        switch context.tabViewStyleKind {
        case .automatic:
            isPageStyle = false
            pageDisplayMode = .never
        case .page(let mode):
            isPageStyle = true
            pageDisplayMode = mode
        }

        let contentHeight = viewport.height
        var tabCtx = context.child(
            "Tab_\(activeIndex)",
            proposedSize: CGSize(width: viewport.width, height: contentHeight)
        )
        tabCtx.tabBarBottomInset = isPageStyle ? 0 : _OpenPeachFloatingTabBarView.barHeightPt
        let renderedContent = _renderAnyView(activeEntry.content, context: tabCtx)

        let contentSize = CGSize(
            width: renderedContent.expandsWidth ? viewport.width : renderedContent.size.width,
            height: renderedContent.expandsHeight ? contentHeight : renderedContent.size.height
        )
        let contentOrigin = CGPoint(
            x: renderedContent.expandsWidth ? 0 : (viewport.width - contentSize.width) / 2,
            y: renderedContent.expandsHeight ? 0 : (contentHeight - contentSize.height) / 2
        )
        _setFrameIfChanged(renderedContent.view, to: CGRect(origin: contentOrigin, size: contentSize))

        // Ensure scroll views inside the active tab have bottom clearance for the floating pill
        if !isPageStyle {
            _applyBottomInsetIfScrollView(renderedContent.view, bottomInset: _OpenPeachFloatingTabBarView.barHeightPt)
        }

        let selectionBinding = selection
        let onInvalidate = context.onInvalidate
        let handleSelect: @MainActor (Int) -> Void = { newIdx in
            guard newIdx >= 0 && newIdx < entries.count else { return }
            selectedIndexBox.value = newIdx
            if let binding = selectionBinding {
                if let tag = entries[newIdx].tag, let typed = tag.base as? SelectionValue {
                    binding.wrappedValue = typed
                } else if let typedIndex = newIdx as? SelectionValue {
                    binding.wrappedValue = typedIndex
                }
            }
            onInvalidate()
        }

        let colorScheme = context.environment.colorScheme
        if isPageStyle {
            let showDots = (pageDisplayMode == .always) || (pageDisplayMode == .automatic && entries.count > 1)
            let indicator: _OpenPeachPageIndicatorView?
            if showDots {
                let (view, _) = context.reuseOrCreateView(
                    for: context.structuralID.child("TabPageIndicator"),
                    as: _OpenPeachPageIndicatorView.self
                ) {
                    _OpenPeachPageIndicatorView()
                }
                view.configure(
                    count: entries.count,
                    activeIndex: activeIndex,
                    viewportSize: viewport,
                    tintColor: context.tintColor,
                    colorScheme: colorScheme,
                    onSelect: handleSelect
                )
                indicator = view
            } else {
                indicator = nil
            }
            container.updateChrome(
                contentView: renderedContent.view,
                tabBar: nil,
                pageIndicator: indicator,
                activeIndex: activeIndex,
                tabCount: entries.count
            )
        } else {
            let (tabBar, _) = context.reuseOrCreateView(
                for: context.structuralID.child("TabFloatingBar"),
                as: _OpenPeachFloatingTabBarView.self
            ) {
                _OpenPeachFloatingTabBarView()
            }
            tabBar.configure(
                entries: entries,
                activeIndex: activeIndex,
                viewportSize: viewport,
                tintColor: context.tintColor,
                colorScheme: colorScheme,
                onSelect: handleSelect
            )
            container.updateChrome(
                contentView: renderedContent.view,
                tabBar: tabBar,
                pageIndicator: nil,
                activeIndex: activeIndex,
                tabCount: entries.count
            )
        }

        return _RenderedNode(view: container, size: viewport, expandsWidth: true, expandsHeight: true)
    }
}

@MainActor
private func _applyBottomInsetIfScrollView(_ view: UIView, bottomInset: CGFloat) {
    if let scroll = view as? UIScrollView {
        if scroll.contentInset.bottom < bottomInset {
            var inset = scroll.contentInset
            inset.bottom = bottomInset
            scroll.contentInset = inset
        }
        return
    }
    if let navContainer = view as? _HostedNavContainerView,
       let topVC = navContainer.navController.topViewController,
       let first = topVC.view.subviews.first {
        _applyBottomInsetIfScrollView(first, bottomInset: bottomInset)
    }
}

extension Tab: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderAnyView(content, context: context)
    }
}

extension _TabItemModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        _renderAnyView(content, context: context)
    }
}

extension _TabViewStyleModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var childCtx = context
        if let page = style as? PageTabViewStyle {
            childCtx.tabViewStyleKind = .page(page.indexDisplayMode)
        } else {
            childCtx.tabViewStyleKind = .automatic
        }
        return _renderAnyView(content, context: childCtx)
    }
}

extension _TagModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        var node = _renderAnyView(content, context: context.child("tag"))
        node.tagValue = AnyHashable(tag)
        return node
    }
}

extension _TaggedView: _OpenPeachTabMetadataUnwrappable {
    @MainActor func _extractTabEntry() -> _OpenPeachTabEntry {
        if let inner = content as? _OpenPeachTabMetadataUnwrappable {
            var entry = inner._extractTabEntry()
            entry.tag = AnyHashable(tagValue)
            return entry
        }
        return _OpenPeachTabEntry(
            content: AnyView(content),
            title: nil,
            systemImage: nil,
            tag: AnyHashable(tagValue),
            role: nil
        )
    }
}

extension _NavigationDestinationForModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let destBuilder = destination
        context.navigationSink?.destinationFactories[ObjectIdentifier(Data.self)] = { anyValue in
            guard let typed = anyValue.base as? Data else {
                return AnyView(EmptyView())
            }
            return AnyView(destBuilder(typed))
        }
        return _renderAnyView(content, context: context)
    }
}

extension _NavigationDestinationPresentedModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let destBuilder = destination
        context.navigationSink?.presentedDestinations.append((
            isPresented: isPresented,
            destination: { AnyView(destBuilder()) }
        ))
        return _renderAnyView(content, context: context)
    }
}

extension _NavigationDestinationItemModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        let destBuilder = destination
        let binding = item
        if let value = binding.wrappedValue {
            context.navigationSink?.itemDestinations.append((
                id: AnyHashable(value),
                clear: { binding.wrappedValue = nil },
                destination: { AnyView(destBuilder(value)) }
            ))
        }
        return _renderAnyView(content, context: context)
    }
}

extension _SearchableModifierView: _OpenPeachPrimitiveRenderable {
    @MainActor func _renderNode(context: _OpenPeachRenderContext) -> _RenderedNode {
        context.navigationSink?.searchable = _SearchableConfig(
            text: text,
            placement: placement,
            prompt: prompt
        )
        return _renderAnyView(content, context: context)
    }
}
