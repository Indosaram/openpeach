import CoreGraphics
import Foundation
internal import OpenPeachCommit

// MARK: - Layer Supporting Types

public struct CALayerCornerCurve: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let circular = CALayerCornerCurve(rawValue: "circular")
    public static let continuous = CALayerCornerCurve(rawValue: "continuous")

    var openPeachRawValue: UInt32 {
        self == .continuous ? UInt32(OP_CORNER_CURVE_CONTINUOUS) : UInt32(OP_CORNER_CURVE_CIRCULAR)
    }
}

public struct CACornerMask: OptionSet, Equatable, Hashable, Sendable {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }

    public static let layerMinXMinYCorner = CACornerMask(rawValue: UInt(OP_CORNER_MIN_X_MIN_Y))
    public static let layerMaxXMinYCorner = CACornerMask(rawValue: UInt(OP_CORNER_MAX_X_MIN_Y))
    public static let layerMinXMaxYCorner = CACornerMask(rawValue: UInt(OP_CORNER_MIN_X_MAX_Y))
    public static let layerMaxXMaxYCorner = CACornerMask(rawValue: UInt(OP_CORNER_MAX_X_MAX_Y))
    public static let allCorners: CACornerMask = [
        .layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMinXMaxYCorner, .layerMaxXMaxYCorner,
    ]
}

public struct CALayerContentsGravity: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let center = CALayerContentsGravity(rawValue: "center")
    public static let top = CALayerContentsGravity(rawValue: "top")
    public static let bottom = CALayerContentsGravity(rawValue: "bottom")
    public static let left = CALayerContentsGravity(rawValue: "left")
    public static let right = CALayerContentsGravity(rawValue: "right")
    public static let topLeft = CALayerContentsGravity(rawValue: "topLeft")
    public static let topRight = CALayerContentsGravity(rawValue: "topRight")
    public static let bottomLeft = CALayerContentsGravity(rawValue: "bottomLeft")
    public static let bottomRight = CALayerContentsGravity(rawValue: "bottomRight")
    public static let resize = CALayerContentsGravity(rawValue: "resize")
    public static let resizeAspect = CALayerContentsGravity(rawValue: "resizeAspect")
    public static let resizeAspectFill = CALayerContentsGravity(rawValue: "resizeAspectFill")

    var openPeachRawValue: UInt32 {
        switch self {
        case .center: return UInt32(OP_GRAVITY_CENTER)
        case .top: return UInt32(OP_GRAVITY_TOP)
        case .bottom: return UInt32(OP_GRAVITY_BOTTOM)
        case .left: return UInt32(OP_GRAVITY_LEFT)
        case .right: return UInt32(OP_GRAVITY_RIGHT)
        case .topLeft: return UInt32(OP_GRAVITY_TOP_LEFT)
        case .topRight: return UInt32(OP_GRAVITY_TOP_RIGHT)
        case .bottomLeft: return UInt32(OP_GRAVITY_BOTTOM_LEFT)
        case .bottomRight: return UInt32(OP_GRAVITY_BOTTOM_RIGHT)
        case .resizeAspect: return UInt32(OP_GRAVITY_RESIZE_ASPECT)
        case .resizeAspectFill: return UInt32(OP_GRAVITY_RESIZE_ASPECT_FILL)
        default: return UInt32(OP_GRAVITY_RESIZE)
        }
    }
}

public protocol CALayerDelegate: AnyObject {
    func display(_ layer: CALayer)
    func draw(_ layer: CALayer, in ctx: CGContext)
    func layoutSublayers(of layer: CALayer)
    func action(for layer: CALayer, forKey event: String) -> (any CAAction)?
}

public extension CALayerDelegate {
    func display(_ layer: CALayer) {}
    func draw(_ layer: CALayer, in ctx: CGContext) {}
    func layoutSublayers(of layer: CALayer) {}
    func action(for layer: CALayer, forKey event: String) -> (any CAAction)? { nil }
}

public enum OPCommitRole {
    public static let none = UInt32(OP_ROLE_NONE)
    public static let navigationSplitView = UInt32(OP_ROLE_NAVIGATION_SPLIT_VIEW)
    public static let navigationStack = UInt32(OP_ROLE_NAVIGATION_STACK)
    public static let navigationView = UInt32(OP_ROLE_NAVIGATION_VIEW)
    public static let navigationBar = UInt32(OP_ROLE_NAVIGATION_BAR)
    public static let backButton = UInt32(OP_ROLE_BACK_BUTTON)
    public static let list = UInt32(OP_ROLE_LIST)
    public static let listRow = UInt32(OP_ROLE_LIST_ROW)
    public static let navigationLink = UInt32(OP_ROLE_NAVIGATION_LINK)
    public static let toggle = UInt32(OP_ROLE_TOGGLE)
    public static let switchControl = UInt32(OP_ROLE_SWITCH)
    public static let button = UInt32(OP_ROLE_BUTTON)
    public static let hStack = UInt32(OP_ROLE_HSTACK)
    public static let vStack = UInt32(OP_ROLE_VSTACK)
    public static let zStack = UInt32(OP_ROLE_ZSTACK)
    public static let scrollView = UInt32(OP_ROLE_SCROLL_VIEW)
    public static let text = UInt32(OP_ROLE_TEXT)
    public static let image = UInt32(OP_ROLE_IMAGE)
    public static let textField = UInt32(OP_ROLE_TEXT_FIELD)
    public static let slider = UInt32(OP_ROLE_SLIDER)
    public static let stepper = UInt32(OP_ROLE_STEPPER)
    public static let picker = UInt32(OP_ROLE_PICKER)
    public static let tabView = UInt32(OP_ROLE_TAB_VIEW)
    public static let section = UInt32(OP_ROLE_SECTION)
    public static let form = UInt32(OP_ROLE_FORM)
}

public struct OPCommitSemantics: Equatable, Sendable {
    public var role: UInt32
    public var boolValue: Bool?
    public var numberValue: Double?
    public var textValue: String?
    public var title: String?
    public var imageName: String?
    public var systemImage: String?
    public var actionTarget: String?
    public var disabled: Bool

    public init(
        role: UInt32,
        boolValue: Bool? = nil,
        numberValue: Double? = nil,
        textValue: String? = nil,
        title: String? = nil,
        imageName: String? = nil,
        systemImage: String? = nil,
        actionTarget: String? = nil,
        disabled: Bool = false
    ) {
        self.role = role
        self.boolValue = boolValue
        self.numberValue = numberValue
        self.textValue = textValue
        self.title = title
        self.imageName = imageName
        self.systemImage = systemImage
        self.actionTarget = actionTarget
        self.disabled = disabled
    }

    public func encodeBytes() -> [UInt8] {
        var out: [UInt8] = []
        func appendU32(_ v: UInt32) {
            var le = v.littleEndian
            withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
        }
        func appendF64(_ v: Double) {
            var bits = v.bitPattern.littleEndian
            withUnsafeBytes(of: &bits) { out.append(contentsOf: $0) }
        }
        func appendString(_ s: String) {
            let utf8 = Array(s.utf8)
            appendU32(UInt32(utf8.count))
            out.append(contentsOf: utf8)
            while (out.count % 4) != 0 { out.append(0) }
        }
        var flags: UInt32 = 0
        if boolValue != nil { flags |= UInt32(OP_SEM_FLAG_HAS_BOOL_VALUE) }
        if numberValue != nil { flags |= UInt32(OP_SEM_FLAG_HAS_NUMBER_VALUE) }
        if textValue != nil { flags |= UInt32(OP_SEM_FLAG_HAS_TEXT_VALUE) }
        if title != nil { flags |= UInt32(OP_SEM_FLAG_HAS_TITLE) }
        if imageName != nil { flags |= UInt32(OP_SEM_FLAG_HAS_IMAGE_NAME) }
        if systemImage != nil { flags |= UInt32(OP_SEM_FLAG_HAS_SYSTEM_IMAGE) }
        if actionTarget != nil { flags |= UInt32(OP_SEM_FLAG_HAS_ACTION_TARGET) }
        if disabled { flags |= UInt32(OP_SEM_FLAG_DISABLED) }

        appendU32(UInt32(OP_SEMANTICS_VERSION))
        appendU32(role)
        appendU32(flags)
        if let b = boolValue { appendU32(b ? 1 : 0) }
        if let n = numberValue { appendF64(n) }
        if let tv = textValue { appendString(tv) }
        if let t = title { appendString(t) }
        if let img = imageName { appendString(img) }
        if let sym = systemImage { appendString(sym) }
        if let act = actionTarget { appendString(act) }
        return out
    }
}

// MARK: - CALayer

open class CALayer {
    public let openPeachLayerId: UInt32
    public let openPeachLayerKind: UInt32
    let openPeachGeneration: UInt64

    private let isPresentationLayer: Bool
    private weak var _modelLayer: CALayer?
    private var suppressImplicitActionsUntilFlush: Bool = false

    private var dirtyFieldMask: UInt64 = 0
    private var dirtyFieldOrder: [UInt16] = []
    var contentDirty: Bool = false
    private var needsDisplayFlag: Bool = false
    private var needsLayoutFlag: Bool = false
    internal private(set) var isDestroyed: Bool = false

    private var animationsByKey: [String: CAAnimation] = [:]
    private var activeAnimationsByKey: [String: OPActiveAnimationRecord] = [:]
    private var animationKeyOrder: [String] = []
    private var anonymousAnimationCounter: UInt32 = 0

    /// Per-layer action dictionary checked by `action(forKey:)` before `defaultAction(forKey:)`.
    public var actions: [String: any CAAction]?

    // MARK: Geometry

    public var bounds: CGRect = .zero {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_BOUNDS))
            if oldValue != bounds {
                triggerImplicitActionIfNeeded(key: "bounds", fieldId: UInt16(OP_FIELD_BOUNDS), oldValue: oldValue, newValue: bounds)
            }
        }
    }

    public var position: CGPoint = .zero {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_POSITION))
            if oldValue != position {
                triggerImplicitActionIfNeeded(key: "position", fieldId: UInt16(OP_FIELD_POSITION), oldValue: oldValue, newValue: position)
            }
        }
    }

    public var anchorPoint: CGPoint = CGPoint(x: 0.5, y: 0.5) {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_ANCHOR_POINT))
            if oldValue != anchorPoint {
                triggerImplicitActionIfNeeded(key: "anchorPoint", fieldId: UInt16(OP_FIELD_ANCHOR_POINT), oldValue: oldValue, newValue: anchorPoint)
            }
        }
    }

    public var zPosition: CGFloat = 0 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_Z_POSITION))
            if oldValue != zPosition {
                triggerImplicitActionIfNeeded(key: "zPosition", fieldId: UInt16(OP_FIELD_Z_POSITION), oldValue: oldValue, newValue: zPosition)
            }
        }
    }

    public var transform: CATransform3D = .identity {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_TRANSFORM))
            if oldValue != transform {
                triggerImplicitActionIfNeeded(key: "transform", fieldId: UInt16(OP_FIELD_TRANSFORM), oldValue: oldValue, newValue: transform)
            }
        }
    }

    public var sublayerTransform: CATransform3D = .identity {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_SUBLAYER_TRANSFORM))
            if oldValue != sublayerTransform {
                triggerImplicitActionIfNeeded(key: "sublayerTransform", fieldId: UInt16(OP_FIELD_SUBLAYER_TRANSFORM), oldValue: oldValue, newValue: sublayerTransform)
            }
        }
    }

    /// Derived from `bounds`, `position`, `anchorPoint`, and `transform`.
    public var frame: CGRect {
        get {
            if transform == .identity {
                return CGRect(
                    x: position.x - anchorPoint.x * bounds.size.width,
                    y: position.y - anchorPoint.y * bounds.size.height,
                    width: bounds.size.width,
                    height: bounds.size.height
                )
            }
            let affine = affineTransform()
            let ax = bounds.origin.x + bounds.size.width * anchorPoint.x
            let ay = bounds.origin.y + bounds.size.height * anchorPoint.y
            let localRect = CGRect(
                x: bounds.origin.x - ax,
                y: bounds.origin.y - ay,
                width: bounds.size.width,
                height: bounds.size.height
            )
            let transformed = localRect.applying(affine)
            return CGRect(
                x: transformed.origin.x + position.x,
                y: transformed.origin.y + position.y,
                width: transformed.size.width,
                height: transformed.size.height
            )
        }
        set {
            let newSize = newValue.size
            bounds = CGRect(origin: bounds.origin, size: newSize)
            position = CGPoint(
                x: newValue.origin.x + anchorPoint.x * newSize.width,
                y: newValue.origin.y + anchorPoint.y * newSize.height
            )
        }
    }

    public func affineTransform() -> CGAffineTransform {
        CATransform3DGetAffineTransform(transform)
    }

    public func setAffineTransform(_ m: CGAffineTransform) {
        transform = CATransform3DMakeAffineTransform(m)
    }

    // MARK: Appearance

    public var opacity: Float = 1 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_OPACITY))
            if oldValue != opacity {
                triggerImplicitActionIfNeeded(key: "opacity", fieldId: UInt16(OP_FIELD_OPACITY), oldValue: Double(oldValue), newValue: Double(opacity))
            }
        }
    }

    public var isHidden: Bool = false {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_HIDDEN))
        }
    }

    public var backgroundColor: CGColor? = nil {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_BACKGROUND_COLOR))
            if oldValue != backgroundColor {
                triggerImplicitActionIfNeeded(
                    key: "backgroundColor",
                    fieldId: UInt16(OP_FIELD_BACKGROUND_COLOR),
                    oldValue: oldValue ?? CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0),
                    newValue: backgroundColor ?? CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0)
                )
            }
        }
    }

    public var cornerRadius: CGFloat = 0 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_CORNER_RADIUS))
            if oldValue != cornerRadius {
                triggerImplicitActionIfNeeded(key: "cornerRadius", fieldId: UInt16(OP_FIELD_CORNER_RADIUS), oldValue: Double(oldValue), newValue: Double(cornerRadius))
            }
        }
    }

    public var cornerCurve: CALayerCornerCurve = .circular {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_CORNER_CURVE))
        }
    }

    public var maskedCorners: CACornerMask = .allCorners {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_MASKED_CORNERS))
        }
    }

    public var borderWidth: CGFloat = 0 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_BORDER_WIDTH))
            if oldValue != borderWidth {
                triggerImplicitActionIfNeeded(key: "borderWidth", fieldId: UInt16(OP_FIELD_BORDER_WIDTH), oldValue: Double(oldValue), newValue: Double(borderWidth))
            }
        }
    }

    public var borderColor: CGColor? = nil {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_BORDER_COLOR))
            if oldValue != borderColor {
                triggerImplicitActionIfNeeded(
                    key: "borderColor",
                    fieldId: UInt16(OP_FIELD_BORDER_COLOR),
                    oldValue: oldValue ?? CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0),
                    newValue: borderColor ?? CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0)
                )
            }
        }
    }

    public var masksToBounds: Bool = false {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_MASKS_TO_BOUNDS))
        }
    }

    // MARK: Shadow

    public var shadowColor: CGColor? = .black {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_SHADOW_COLOR))
            if oldValue != shadowColor {
                triggerImplicitActionIfNeeded(
                    key: "shadowColor",
                    fieldId: UInt16(OP_FIELD_SHADOW_COLOR),
                    oldValue: oldValue ?? CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0),
                    newValue: shadowColor ?? CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0)
                )
            }
        }
    }

    public var shadowOpacity: Float = 0 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_SHADOW_OPACITY))
            if oldValue != shadowOpacity {
                triggerImplicitActionIfNeeded(key: "shadowOpacity", fieldId: UInt16(OP_FIELD_SHADOW_OPACITY), oldValue: Double(oldValue), newValue: Double(shadowOpacity))
            }
        }
    }

    public var shadowRadius: CGFloat = 3 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_SHADOW_RADIUS))
            if oldValue != shadowRadius {
                triggerImplicitActionIfNeeded(key: "shadowRadius", fieldId: UInt16(OP_FIELD_SHADOW_RADIUS), oldValue: Double(oldValue), newValue: Double(shadowRadius))
            }
        }
    }

    public var shadowOffset: CGSize = CGSize(width: 0, height: -3) {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_SHADOW_OFFSET))
            if oldValue != shadowOffset {
                triggerImplicitActionIfNeeded(key: "shadowOffset", fieldId: UInt16(OP_FIELD_SHADOW_OFFSET), oldValue: oldValue, newValue: shadowOffset)
            }
        }
    }

    public var shadowPath: CGPath? = nil {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_SHADOW_PATH))
        }
    }

    // MARK: Liquid Glass & Backdrop Effects (op_commit.h v1.2)

    public var backdropBlurSigma: CGFloat = 0 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_BACKDROP_BLUR_SIGMA))
        }
    }

    public var backdropTint: CGColor? = nil {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_BACKDROP_TINT))
        }
    }

    public var glassSpecularOpacity: CGFloat = 0 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_GLASS_SPECULAR_OPACITY))
        }
    }

    public struct LinearGradientPayload: Equatable, Sendable {
        public var startPoint: CGPoint
        public var endPoint: CGPoint
        public var colors: [CGColor]
        public var locations: [CGFloat]

        public init(startPoint: CGPoint, endPoint: CGPoint, colors: [CGColor], locations: [CGFloat] = []) {
            self.startPoint = startPoint
            self.endPoint = endPoint
            self.colors = colors
            self.locations = locations
        }
    }

    public var linearGradient: LinearGradientPayload? = nil {
        didSet {
            guard !isPresentationLayer else { return }
            if oldValue != linearGradient {
                markFieldDirty(UInt16(OP_FIELD_LINEAR_GRADIENT))
            }
        }
    }

    public var semantics: OPCommitSemantics? = nil {
        didSet {
            guard !isPresentationLayer else { return }
            if oldValue != semantics {
                markFieldDirty(UInt16(OP_FIELD_SEMANTICS))
            }
        }
    }

    public var symbolRenderingMode: UInt32 = 0 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_SYMBOL_RENDERING_MODE))
        }
    }

    public var foregroundPalette: [CGColor] = [] {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_FOREGROUND_PALETTE))
        }
    }

    // MARK: Mask & Contents

    public var mask: CALayer? = nil {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_MASK_LAYER))
        }
    }

    public var contentsRect: CGRect = CGRect(x: 0, y: 0, width: 1, height: 1) {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_CONTENTS_RECT))
            if oldValue != contentsRect {
                triggerImplicitActionIfNeeded(key: "contentsRect", fieldId: UInt16(OP_FIELD_CONTENTS_RECT), oldValue: oldValue, newValue: contentsRect)
            }
        }
    }

    public var contentsGravity: CALayerContentsGravity = .resize {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_CONTENTS_GRAVITY))
        }
    }

    public var contentsScale: CGFloat = 1 {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_CONTENTS_SCALE))
            if oldValue != contentsScale {
                triggerImplicitActionIfNeeded(key: "contentsScale", fieldId: UInt16(OP_FIELD_CONTENTS_SCALE), oldValue: Double(oldValue), newValue: Double(contentsScale))
            }
        }
    }

    public var isDoubleSided: Bool = true {
        didSet {
            guard !isPresentationLayer else { return }
            markFieldDirty(UInt16(OP_FIELD_IS_DOUBLE_SIDED))
        }
    }

    public var name: String?
    public weak var delegate: (any CALayerDelegate)?

    public var contents: Any? = nil {
        didSet {
            if let image = contents as? CGImage {
                openPeachContent = .image(
                    imageId: image.openPeachImageId,
                    renderingMode: UInt32(OP_IMAGE_RENDERING_ORIGINAL),
                    tint: (0, 0, 0, 0)
                )
            } else if contents == nil {
                openPeachContent = .none
            }
        }
    }

    /// Direct commit content payload used by `UIKit` (`UILabel`, `UIImageView`), `CAShapeLayer`, and `draw(in:)`.
    public var openPeachContent: OPCommitContent = .none {
        didSet {
            markContentDirty()
        }
    }

    // MARK: Hierarchy

    public private(set) weak var superlayer: CALayer?
    private var _sublayers: [CALayer] = []

    public var sublayers: [CALayer]? {
        get { _sublayers.isEmpty ? nil : _sublayers }
        set {
            let old = _sublayers
            for child in old {
                child.removeFromSuperlayer()
            }
            if let newLayers = newValue {
                for child in newLayers {
                    addSublayer(child)
                }
            }
        }
    }

    // MARK: Initialization & Destruction

    private nonisolated(unsafe) static var _pendingPresentationModel: CALayer?

    public init() {
        let registration = OPTransactionCoordinator.shared.registerNewLayer(kind: UInt32(OP_KIND_LAYER))
        (openPeachLayerId, openPeachLayerKind, openPeachGeneration) = (registration.id, UInt32(OP_KIND_LAYER), registration.generation)
        (isPresentationLayer, _modelLayer) = (false, nil)
        joinTransaction(registration.inActiveTransaction)
    }

    /// For a copy of a layer: a subclass overrides it to copy its own properties. The copy looks like the
    /// layer and has no sublayers. Presentation layers here are plain layers, so they do not come this way.
    public init(layer: Any) {
        let original = layer as? CALayer
        let kind = original.map(\.copyKind) ?? UInt32(OP_KIND_LAYER)
        let registration = OPTransactionCoordinator.shared.registerNewLayer(kind: kind)
        (openPeachLayerId, openPeachLayerKind, openPeachGeneration) = (registration.id, kind, registration.generation)
        (isPresentationLayer, _modelLayer) = (false, nil)
        joinTransaction(registration.inActiveTransaction)
        if let original { copyLook(of: original) }
    }

    private var copyKind: UInt32 { openPeachLayerKind == UInt32(OP_KIND_ROOT) ? UInt32(OP_KIND_LAYER) : openPeachLayerKind }

    private func joinTransaction(_ isActive: Bool) {
        guard isActive else { return }
        suppressImplicitActionsUntilFlush = true
        OPTransactionCoordinator.shared.registerInitialTransactionLayer(self)
    }

    public init(openPeachKind kind: UInt32) {
        if let model = CALayer._pendingPresentationModel {
            CALayer._pendingPresentationModel = nil
            self.openPeachLayerId = model.openPeachLayerId
            self.openPeachLayerKind = model.openPeachLayerKind
            self.openPeachGeneration = model.openPeachGeneration
            self.isPresentationLayer = true
            self._modelLayer = model
            self.suppressImplicitActionsUntilFlush = true
            self.bounds = model.bounds
            self.position = model.position
            self.anchorPoint = model.anchorPoint
            self.zPosition = model.zPosition
            self.transform = model.transform
            self.sublayerTransform = model.sublayerTransform
            self.opacity = model.opacity
            self.isHidden = model.isHidden
            self.backgroundColor = model.backgroundColor
            self.cornerRadius = model.cornerRadius
            self.cornerCurve = model.cornerCurve
            self.maskedCorners = model.maskedCorners
            self.borderWidth = model.borderWidth
            self.borderColor = model.borderColor
            self.masksToBounds = model.masksToBounds
            self.shadowColor = model.shadowColor
            self.shadowOpacity = model.shadowOpacity
            self.shadowRadius = model.shadowRadius
            self.shadowOffset = model.shadowOffset
            self.shadowPath = model.shadowPath
            self.backdropBlurSigma = model.backdropBlurSigma
            self.backdropTint = model.backdropTint
            self.glassSpecularOpacity = model.glassSpecularOpacity
            self.linearGradient = model.linearGradient
            self.symbolRenderingMode = model.symbolRenderingMode
            self.foregroundPalette = model.foregroundPalette
            self.mask = model.mask
            self.contentsRect = model.contentsRect
            self.contentsGravity = model.contentsGravity
            self.contentsScale = model.contentsScale
            self.isDoubleSided = model.isDoubleSided
            self.name = model.name
            self.delegate = model.delegate
            return
        }
        let registration = OPTransactionCoordinator.shared.registerNewLayer(kind: kind)
        self.openPeachLayerId = registration.id
        self.openPeachLayerKind = kind
        self.openPeachGeneration = registration.generation
        self.isPresentationLayer = false
        self._modelLayer = nil
        joinTransaction(registration.inActiveTransaction)
    }

    fileprivate func copyLook(of other: CALayer) {
        contents = other.contents
        openPeachContent = other.openPeachContent
        (bounds, position, anchorPoint, zPosition) = (other.bounds, other.position, other.anchorPoint, other.zPosition)
        (transform, sublayerTransform) = (other.transform, other.sublayerTransform)
        (opacity, isHidden, backgroundColor, masksToBounds) = (other.opacity, other.isHidden, other.backgroundColor, other.masksToBounds)
        (cornerRadius, cornerCurve, maskedCorners) = (other.cornerRadius, other.cornerCurve, other.maskedCorners)
        (borderWidth, borderColor) = (other.borderWidth, other.borderColor)
        (shadowColor, shadowOpacity, shadowRadius) = (other.shadowColor, other.shadowOpacity, other.shadowRadius)
        (shadowOffset, shadowPath) = (other.shadowOffset, other.shadowPath)
        (backdropBlurSigma, backdropTint, glassSpecularOpacity) = (other.backdropBlurSigma, other.backdropTint, other.glassSpecularOpacity)
        (linearGradient, symbolRenderingMode, foregroundPalette) = (other.linearGradient, other.symbolRenderingMode, other.foregroundPalette)
        (contentsRect, contentsGravity, contentsScale) = (other.contentsRect, other.contentsGravity, other.contentsScale)
        (isDoubleSided, name) = (other.isDoubleSided, other.name)
    }

    /// A new layer tree that shows what this one shows now and does not follow it.
    public func _openPeachStillCopy() -> CALayer {
        let copy = self is CAShapeLayer ? CAShapeLayer(layer: self) : CALayer(layer: self)
        copy.mask = mask?._openPeachStillCopy()
        for sublayer in _sublayers { copy.addSublayer(sublayer._openPeachStillCopy()) }
        return copy
    }

    /// Creates a non-committing presentation snapshot copy of `model`.
    private convenience init(openPeachPresentationOf model: CALayer) {
        CALayer._pendingPresentationModel = model
        self.init(openPeachKind: model.openPeachLayerKind)
    }

    deinit {
        if !isDestroyed && !isPresentationLayer {
            OPTransactionCoordinator.shared.recordDestroy(
                layerId: openPeachLayerId,
                generation: openPeachGeneration
            )
        }
    }

    func markInitialTransactionFlushed() {
        suppressImplicitActionsUntilFlush = false
    }

    /// Explicitly marks this layer destroyed in the next commit (useful when deterministic destroy timing is needed).
    public func openPeachDestroy() {
        guard !isDestroyed && !isPresentationLayer else { return }
        isDestroyed = true
        if superlayer != nil {
            removeFromSuperlayer()
        }
        OPTransactionCoordinator.shared.recordDestroy(
            layerId: openPeachLayerId,
            generation: openPeachGeneration
        )
    }

    // MARK: Sublayer Management

    public func addSublayer(_ layer: CALayer) {
        if layer.superlayer === self {
            removeChildLocally(layer)
        } else if layer.superlayer != nil {
            layer.removeFromSuperlayerLocally()
        }
        let index = UInt32(_sublayers.count)
        _sublayers.append(layer)
        layer.superlayer = self
        OPTransactionCoordinator.shared.recordInsert(parentId: openPeachLayerId, layerId: layer.openPeachLayerId, index: index)
    }

    public func insertSublayer(_ layer: CALayer, at idx: UInt32) {
        if layer.superlayer === self {
            removeChildLocally(layer)
        } else if layer.superlayer != nil {
            layer.removeFromSuperlayerLocally()
        }
        let clamped = min(Int(idx), _sublayers.count)
        _sublayers.insert(layer, at: clamped)
        layer.superlayer = self
        OPTransactionCoordinator.shared.recordInsert(parentId: openPeachLayerId, layerId: layer.openPeachLayerId, index: UInt32(clamped))
    }

    public func insertSublayer(_ layer: CALayer, below sibling: CALayer?) {
        guard let sibling, let idx = _sublayers.firstIndex(where: { $0 === sibling }) else {
            insertSublayer(layer, at: 0)
            return
        }
        insertSublayer(layer, at: UInt32(idx))
    }

    public func insertSublayer(_ layer: CALayer, above sibling: CALayer?) {
        guard let sibling, let idx = _sublayers.firstIndex(where: { $0 === sibling }) else {
            addSublayer(layer)
            return
        }
        insertSublayer(layer, at: UInt32(idx + 1))
    }

    public func replaceSublayer(_ oldLayer: CALayer, with newLayer: CALayer) {
        guard let idx = _sublayers.firstIndex(where: { $0 === oldLayer }) else { return }
        oldLayer.removeFromSuperlayer()
        insertSublayer(newLayer, at: UInt32(idx))
    }

    public func removeFromSuperlayer() {
        guard let parent = superlayer else { return }
        parent.removeChildLocally(self)
        superlayer = nil
        OPTransactionCoordinator.shared.recordRemove(layerId: openPeachLayerId)
    }

    private func removeFromSuperlayerLocally() {
        guard let parent = superlayer else { return }
        parent.removeChildLocally(self)
        superlayer = nil
    }

    private func removeChildLocally(_ child: CALayer) {
        if let idx = _sublayers.firstIndex(where: { $0 === child }) {
            _sublayers.remove(at: idx)
        }
    }

    // MARK: Coordinate Conversion

    private func originInRoot() -> CGPoint {
        var pt = frame.origin
        var current = superlayer
        while let parent = current {
            pt.x += parent.frame.origin.x - parent.bounds.origin.x
            pt.y += parent.frame.origin.y - parent.bounds.origin.y
            current = parent.superlayer
        }
        return pt
    }

    /// From this layer's coordinates to those around the topmost layer; nil when nothing on the way
    /// is transformed, so that plain offsets stay free of rounding.
    private func transformToRoot() -> CGAffineTransform? {
        var (matrix, isPlain, next) = (CGAffineTransform.identity, true, Optional(self))
        while let layer = next {
            if layer.transform != .identity { isPlain = false }
            let anchor = CGPoint(
                x: layer.bounds.origin.x + layer.anchorPoint.x * layer.bounds.width,
                y: layer.bounds.origin.y + layer.anchorPoint.y * layer.bounds.height)
            matrix = matrix.concatenating(CGAffineTransform(translationX: -anchor.x, y: -anchor.y))
                .concatenating(layer.affineTransform())
                .concatenating(CGAffineTransform(translationX: layer.position.x, y: layer.position.y))
            next = layer.superlayer
        }
        return isPlain ? nil : matrix
    }

    /// From the coordinates of `layer` to this layer's; nil when that is only an offset.
    private func transform(from layer: CALayer) -> CGAffineTransform? {
        let (source, target) = (layer.transformToRoot(), transformToRoot())
        guard source != nil || target != nil else { return nil }
        func offset(_ layer: CALayer) -> CGAffineTransform {
            let origin = layer.originInRoot()
            return CGAffineTransform(translationX: origin.x - layer.bounds.origin.x, y: origin.y - layer.bounds.origin.y)
        }
        return (source ?? offset(layer)).concatenating((target ?? offset(self)).inverted())
    }

    public func convert(_ p: CGPoint, from l: CALayer?) -> CGPoint {
        guard let l else { return p }
        if let transform = transform(from: l) { return p.applying(transform) }
        let srcOrigin = l.originInRoot()
        let dstOrigin = originInRoot()
        return CGPoint(
            x: p.x - l.bounds.origin.x + srcOrigin.x - dstOrigin.x + bounds.origin.x,
            y: p.y - l.bounds.origin.y + srcOrigin.y - dstOrigin.y + bounds.origin.y
        )
    }

    public func convert(_ p: CGPoint, to l: CALayer?) -> CGPoint {
        guard let l else { return p }
        return l.convert(p, from: self)
    }

    /// The smallest upright rectangle around the converted one.
    public func convert(_ r: CGRect, from l: CALayer?) -> CGRect {
        if let l, let transform = transform(from: l) { return r.applying(transform) }
        let origin = convert(r.origin, from: l)
        return CGRect(origin: origin, size: r.size)
    }

    public func convert(_ r: CGRect, to l: CALayer?) -> CGRect {
        l?.convert(r, from: self) ?? r
    }

    // MARK: Layout & Display

    public func setNeedsLayout() {
        needsLayoutFlag = true
    }

    public func needsLayout() -> Bool {
        needsLayoutFlag
    }

    public func layoutIfNeeded() {
        guard needsLayoutFlag else { return }
        needsLayoutFlag = false
        layoutSublayers()
    }

    open func layoutSublayers() {
        delegate?.layoutSublayers(of: self)
    }

    public func setNeedsDisplay() {
        needsDisplayFlag = true
        OPTransactionCoordinator.shared.markLayerDirty(self)
    }

    public func needsDisplay() -> Bool {
        needsDisplayFlag
    }

    public func displayIfNeeded() {
        guard needsDisplayFlag else { return }
        display()
    }

    open func display() {
        needsDisplayFlag = false
        let context = CGContext(openPeachRecordingWithBounds: bounds)
        draw(in: context)
        if !context.recordedShapes.isEmpty {
            openPeachContent = .vector(context.recordedShapes)
        }
    }

    open func draw(in ctx: CGContext) {
        delegate?.draw(self, in: ctx)
    }

    // MARK: Implicit Actions

    private static let animatableActionKeys: Set<String> = [
        "bounds", "position", "anchorPoint", "zPosition",
        "transform", "sublayerTransform",
        "opacity", "backgroundColor", "cornerRadius",
        "borderWidth", "borderColor",
        "shadowColor", "shadowOpacity", "shadowRadius", "shadowOffset",
        "contentsRect", "contentsScale",
    ]

    /// Returns the default implicit animation action for `event`, or `nil` if `event` is not animatable.
    open class func defaultAction(forKey event: String) -> (any CAAction)? {
        guard animatableActionKeys.contains(event) else { return nil }
        let anim = CABasicAnimation(keyPath: event)
        anim.duration = CATransaction.animationDuration()
        anim.timingFunction = CATransaction.animationTimingFunction()
        return anim
    }

    /// Returns the action object assigned to `event`, respecting `CATransaction.disableActions()`,
    /// layer delegate, `actions` dictionary, and `defaultAction(forKey:)`.
    open func action(forKey event: String) -> (any CAAction)? {
        if CATransaction.disableActions() { return nil }
        if openPeachLayerKind == UInt32(OP_KIND_ROOT) { return nil }
        if suppressImplicitActionsUntilFlush { return nil }

        if let delegateAction = delegate?.action(for: self, forKey: event) {
            if delegateAction is NSNull { return nil }
            return delegateAction
        }

        if let customAction = actions?[event] {
            if customAction is NSNull { return nil }
            return customAction
        }

        return type(of: self).defaultAction(forKey: event)
    }

    private func triggerImplicitActionIfNeeded(key: String, fieldId: UInt16, oldValue: Any, newValue: Any) {
        guard !isPresentationLayer,
              !suppressImplicitActionsUntilFlush,
              OPTransactionCoordinator.shared.hasActiveTransaction,
              !CATransaction.disableActions()
        else {
            return
        }
        guard let action = self.action(forKey: key), !(action is NSNull) else { return }

        if let basic = action as? CABasicAnimation {
            if basic.fromValue == nil {
                basic.fromValue = currentPresentationValue(forField: fieldId, fallbackModelValue: oldValue)
            }
            if basic.toValue == nil {
                basic.toValue = newValue
            }
            if basic.duration == 0 {
                basic.duration = CATransaction.animationDuration()
            }
            if basic.timingFunction == nil {
                basic.timingFunction = CATransaction.animationTimingFunction()
            }
        }
        action.run(forKey: key, object: self, arguments: nil)
    }

    // MARK: Animations

    public func add(_ anim: CAAnimation, forKey key: String?) {
        guard !isPresentationLayer else { return }
        let resolvedKey: String
        if let key, !key.isEmpty {
            resolvedKey = key
        } else if let prop = anim as? CAPropertyAnimation, let kp = prop.keyPath, !kp.isEmpty {
            resolvedKey = kp
        } else {
            anonymousAnimationCounter &+= 1
            resolvedKey = "anim_\(anonymousAnimationCounter)"
        }
        let copied = anim.copy()
        if animationsByKey[resolvedKey] == nil {
            animationKeyOrder.append(resolvedKey)
        }
        animationsByKey[resolvedKey] = copied
        let now = CACurrentMediaTime()
        activeAnimationsByKey[resolvedKey] = OPActiveAnimationRecord(
            key: resolvedKey,
            animation: copied,
            resolvedBeginTime: copied.beginTime == 0 ? now : copied.beginTime,
            defaultDuration: CATransaction.animationDuration(),
            defaultTimingFunction: CATransaction.animationTimingFunction(),
            isCommitted: false
        )
        OPTransactionCoordinator.shared.recordAddAnimation(layer: self, key: resolvedKey, animation: copied)
    }

    func markAnimationCommitted(key: String, commitTime: CFTimeInterval) {
        guard var record = activeAnimationsByKey[key] else { return }
        record.isCommitted = true
        if record.animation.beginTime == 0 {
            record.resolvedBeginTime = commitTime
        }
        activeAnimationsByKey[key] = record
    }

    public func removeAnimation(forKey key: String) {
        guard !isPresentationLayer else { return }
        animationsByKey.removeValue(forKey: key)
        activeAnimationsByKey.removeValue(forKey: key)
        animationKeyOrder.removeAll { $0 == key }
        OPTransactionCoordinator.shared.recordRemoveAnimation(layerId: openPeachLayerId, key: key)
    }

    public func removeAllAnimations() {
        guard !isPresentationLayer else { return }
        animationsByKey.removeAll()
        activeAnimationsByKey.removeAll()
        animationKeyOrder.removeAll()
        OPTransactionCoordinator.shared.recordRemoveAnimation(layerId: openPeachLayerId, key: "")
    }

    public func animationKeys() -> [String]? {
        animationKeyOrder.isEmpty ? nil : animationKeyOrder
    }

    public func animation(forKey key: String) -> CAAnimation? {
        animationsByKey[key]
    }

    public func model() -> CALayer {
        _modelLayer ?? self
    }

    /// Returns a presentation copy of this layer reflecting live compositor values (`op_presentation_value`)
    /// and/or active `CAAnimation` interpolation sampled at `CACurrentMediaTime()`.
    public func presentation() -> CALayer? {
        if isPresentationLayer {
            return self
        }
        let copy = CALayer(openPeachPresentationOf: self)
        let now = CACurrentMediaTime()

        // Fields with uncommitted local animations must use local evaluation so retargeting before
        // `CATransaction.commit()` immediately reflects the new animation without stale host values.
        var uncommittedFields: Set<UInt16> = []
        for key in animationKeyOrder {
            guard let record = activeAnimationsByKey[key], !record.isCommitted,
                  let prop = record.animation as? CAPropertyAnimation,
                  let kp = prop.keyPath,
                  let target = OPAnimationEncoder.resolve(keyPath: kp)
            else {
                continue
            }
            uncommittedFields.insert(target.field)
        }

        // 1. Query host compositor `op_presentation_value` for animatable fields when available.
        var hostResolvedFields: Set<UInt16> = []
        let presentationFields: [(UInt16, Int32)] = [
            (UInt16(OP_FIELD_BOUNDS), OP_VT_RECT),
            (UInt16(OP_FIELD_POSITION), OP_VT_VEC2),
            (UInt16(OP_FIELD_ANCHOR_POINT), OP_VT_VEC2),
            (UInt16(OP_FIELD_Z_POSITION), OP_VT_F64),
            (UInt16(OP_FIELD_TRANSFORM), OP_VT_TRANSFORM3D),
            (UInt16(OP_FIELD_SUBLAYER_TRANSFORM), OP_VT_TRANSFORM3D),
            (UInt16(OP_FIELD_OPACITY), OP_VT_F64),
            (UInt16(OP_FIELD_HIDDEN), OP_VT_U32),
            (UInt16(OP_FIELD_BACKGROUND_COLOR), OP_VT_COLOR),
            (UInt16(OP_FIELD_CORNER_RADIUS), OP_VT_F64),
            (UInt16(OP_FIELD_BORDER_WIDTH), OP_VT_F64),
            (UInt16(OP_FIELD_BORDER_COLOR), OP_VT_COLOR),
            (UInt16(OP_FIELD_SHADOW_COLOR), OP_VT_COLOR),
            (UInt16(OP_FIELD_SHADOW_OPACITY), OP_VT_F64),
            (UInt16(OP_FIELD_SHADOW_RADIUS), OP_VT_F64),
            (UInt16(OP_FIELD_SHADOW_OFFSET), OP_VT_VEC2),
            (UInt16(OP_FIELD_CONTENTS_RECT), OP_VT_RECT),
            (UInt16(OP_FIELD_CONTENTS_SCALE), OP_VT_F64),
        ]

        for (fieldId, valueType) in presentationFields where !uncommittedFields.contains(fieldId) {
            if let hostVec = OPAnimationEvaluator.readHostPresentation(
                layerId: openPeachLayerId,
                fieldId: fieldId,
                valueType: valueType
            ) {
                copy.applyFieldVector(hostVec, forField: fieldId)
                hostResolvedFields.insert(fieldId)
            }
        }

        // 2. Evaluate active local animations in attachment order for any field not resolved by host.
        for key in animationKeyOrder {
            guard let record = activeAnimationsByKey[key],
                  let prop = record.animation as? CAPropertyAnimation,
                  let kp = prop.keyPath,
                  let target = OPAnimationEncoder.resolve(keyPath: kp)
            else {
                continue
            }
            if record.isCommitted && hostResolvedFields.contains(target.field) {
                continue
            }
            guard let modelVec = self.fieldVector(forField: target.field),
                  let currentVec = copy.fieldVector(forField: target.field)
            else {
                continue
            }
            if let evaluated = OPAnimationEvaluator.apply(
                record: record,
                at: now,
                modelVector: modelVec,
                currentVector: currentVec
            ) {
                copy.applyFieldVector(evaluated, forField: target.field)
            }
        }

        return copy
    }

    /// Samples the current presentation value for `fieldId` using `fallbackModelValue` as the pre-mutation
    /// model value (used by implicit animations to guarantee zero-jump mid-flight retargeting).
    private func currentPresentationValue(forField fieldId: UInt16, fallbackModelValue: Any) -> Any {
        let now = CACurrentMediaTime()
        guard let fallbackVec = Self.vector(fromSwiftValue: fallbackModelValue, forField: fieldId) else {
            return fallbackModelValue
        }

        var hasUncommitted = false
        for key in animationKeyOrder {
            if let record = activeAnimationsByKey[key], !record.isCommitted,
               let prop = record.animation as? CAPropertyAnimation,
               let kp = prop.keyPath,
               let target = OPAnimationEncoder.resolve(keyPath: kp),
               target.field == fieldId
            {
                hasUncommitted = true
                break
            }
        }

        if !hasUncommitted, let valueType = Self.valueType(forField: fieldId),
           let hostVec = OPAnimationEvaluator.readHostPresentation(layerId: openPeachLayerId, fieldId: fieldId, valueType: valueType),
           let swiftVal = Self.swiftValue(fromVector: hostVec, forField: fieldId)
        {
            return swiftVal
        }

        var currentVec = fallbackVec
        var appliedAny = false
        for key in animationKeyOrder {
            guard let record = activeAnimationsByKey[key],
                  let prop = record.animation as? CAPropertyAnimation,
                  let kp = prop.keyPath,
                  let target = OPAnimationEncoder.resolve(keyPath: kp),
                  target.field == fieldId
            else {
                continue
            }
            if let evaluated = OPAnimationEvaluator.apply(
                record: record,
                at: now,
                modelVector: fallbackVec,
                currentVector: currentVec
            ) {
                currentVec = evaluated
                appliedAny = true
            }
        }

        if appliedAny, let swiftVal = Self.swiftValue(fromVector: currentVec, forField: fieldId) {
            return swiftVal
        }
        return fallbackModelValue
    }

    private static func valueType(forField fieldId: UInt16) -> Int32? {
        switch Int32(fieldId) {
        case OP_FIELD_BOUNDS, OP_FIELD_CONTENTS_RECT: return OP_VT_RECT
        case OP_FIELD_POSITION, OP_FIELD_ANCHOR_POINT, OP_FIELD_SHADOW_OFFSET: return OP_VT_VEC2
        case OP_FIELD_Z_POSITION, OP_FIELD_OPACITY, OP_FIELD_CORNER_RADIUS, OP_FIELD_BORDER_WIDTH,
             OP_FIELD_SHADOW_OPACITY, OP_FIELD_SHADOW_RADIUS, OP_FIELD_CONTENTS_SCALE,
             OP_FIELD_BACKDROP_BLUR_SIGMA, OP_FIELD_GLASS_SPECULAR_OPACITY: return OP_VT_F64
        case OP_FIELD_TRANSFORM, OP_FIELD_SUBLAYER_TRANSFORM: return OP_VT_TRANSFORM3D
        case OP_FIELD_HIDDEN: return OP_VT_U32
        case OP_FIELD_BACKGROUND_COLOR, OP_FIELD_BORDER_COLOR, OP_FIELD_SHADOW_COLOR,
             OP_FIELD_BACKDROP_TINT: return OP_VT_COLOR
        default: return nil
        }
    }

    private static func vector(fromSwiftValue value: Any, forField fieldId: UInt16) -> [Double]? {
        guard let vt = valueType(forField: fieldId),
              let commitVal = OPAnimationEncoder.convertValue(value, expectedType: UInt8(vt))
        else {
            return nil
        }
        return OPAnimationEvaluator.vector(from: commitVal)
    }

    private static func swiftValue(fromVector v: [Double], forField fieldId: UInt16) -> Any? {
        switch Int32(fieldId) {
        case OP_FIELD_BOUNDS, OP_FIELD_CONTENTS_RECT:
            guard v.count >= 4 else { return nil }
            return CGRect(x: v[0], y: v[1], width: v[2], height: v[3])
        case OP_FIELD_POSITION, OP_FIELD_ANCHOR_POINT:
            guard v.count >= 2 else { return nil }
            return CGPoint(x: v[0], y: v[1])
        case OP_FIELD_SHADOW_OFFSET:
            guard v.count >= 2 else { return nil }
            return CGSize(width: v[0], height: v[1])
        case OP_FIELD_Z_POSITION, OP_FIELD_OPACITY, OP_FIELD_CORNER_RADIUS, OP_FIELD_BORDER_WIDTH,
             OP_FIELD_SHADOW_OPACITY, OP_FIELD_SHADOW_RADIUS, OP_FIELD_CONTENTS_SCALE,
             OP_FIELD_BACKDROP_BLUR_SIGMA, OP_FIELD_GLASS_SPECULAR_OPACITY:
            guard let first = v.first else { return nil }
            return first
        case OP_FIELD_TRANSFORM, OP_FIELD_SUBLAYER_TRANSFORM:
            guard v.count == 16 else { return nil }
            return CATransform3D(
                m11: CGFloat(v[0]), m12: CGFloat(v[1]), m13: CGFloat(v[2]), m14: CGFloat(v[3]),
                m21: CGFloat(v[4]), m22: CGFloat(v[5]), m23: CGFloat(v[6]), m24: CGFloat(v[7]),
                m31: CGFloat(v[8]), m32: CGFloat(v[9]), m33: CGFloat(v[10]), m34: CGFloat(v[11]),
                m41: CGFloat(v[12]), m42: CGFloat(v[13]), m43: CGFloat(v[14]), m44: CGFloat(v[15])
            )
        case OP_FIELD_BACKGROUND_COLOR, OP_FIELD_BORDER_COLOR, OP_FIELD_SHADOW_COLOR,
             OP_FIELD_BACKDROP_TINT:
            guard v.count >= 4 else { return nil }
            return CGColor(srgbRed: CGFloat(v[0]), green: CGFloat(v[1]), blue: CGFloat(v[2]), alpha: CGFloat(v[3]))
        case OP_FIELD_HIDDEN:
            guard let first = v.first else { return nil }
            return first != 0
        default:
            return nil
        }
    }

    private func fieldVector(forField fieldId: UInt16) -> [Double]? {
        guard let commitVal = commitValue(forField: fieldId) else { return nil }
        return OPAnimationEvaluator.vector(from: commitVal)
    }

    private func applyFieldVector(_ v: [Double], forField fieldId: UInt16) {
        switch Int32(fieldId) {
        case OP_FIELD_BOUNDS where v.count >= 4:
            bounds = CGRect(x: v[0], y: v[1], width: v[2], height: v[3])
        case OP_FIELD_POSITION where v.count >= 2:
            position = CGPoint(x: v[0], y: v[1])
        case OP_FIELD_ANCHOR_POINT where v.count >= 2:
            anchorPoint = CGPoint(x: v[0], y: v[1])
        case OP_FIELD_Z_POSITION where !v.isEmpty:
            zPosition = CGFloat(v[0])
        case OP_FIELD_TRANSFORM where v.count == 16:
            transform = CATransform3D(
                m11: CGFloat(v[0]), m12: CGFloat(v[1]), m13: CGFloat(v[2]), m14: CGFloat(v[3]),
                m21: CGFloat(v[4]), m22: CGFloat(v[5]), m23: CGFloat(v[6]), m24: CGFloat(v[7]),
                m31: CGFloat(v[8]), m32: CGFloat(v[9]), m33: CGFloat(v[10]), m34: CGFloat(v[11]),
                m41: CGFloat(v[12]), m42: CGFloat(v[13]), m43: CGFloat(v[14]), m44: CGFloat(v[15])
            )
        case OP_FIELD_SUBLAYER_TRANSFORM where v.count == 16:
            sublayerTransform = CATransform3D(
                m11: CGFloat(v[0]), m12: CGFloat(v[1]), m13: CGFloat(v[2]), m14: CGFloat(v[3]),
                m21: CGFloat(v[4]), m22: CGFloat(v[5]), m23: CGFloat(v[6]), m24: CGFloat(v[7]),
                m31: CGFloat(v[8]), m32: CGFloat(v[9]), m33: CGFloat(v[10]), m34: CGFloat(v[11]),
                m41: CGFloat(v[12]), m42: CGFloat(v[13]), m43: CGFloat(v[14]), m44: CGFloat(v[15])
            )
        case OP_FIELD_OPACITY where !v.isEmpty:
            opacity = Float(v[0])
        case OP_FIELD_HIDDEN where !v.isEmpty:
            isHidden = v[0] != 0
        case OP_FIELD_BACKGROUND_COLOR where v.count >= 4:
            backgroundColor = CGColor(srgbRed: CGFloat(v[0]), green: CGFloat(v[1]), blue: CGFloat(v[2]), alpha: CGFloat(v[3]))
        case OP_FIELD_CORNER_RADIUS where !v.isEmpty:
            cornerRadius = CGFloat(v[0])
        case OP_FIELD_BORDER_WIDTH where !v.isEmpty:
            borderWidth = CGFloat(v[0])
        case OP_FIELD_BORDER_COLOR where v.count >= 4:
            borderColor = CGColor(srgbRed: CGFloat(v[0]), green: CGFloat(v[1]), blue: CGFloat(v[2]), alpha: CGFloat(v[3]))
        case OP_FIELD_SHADOW_COLOR where v.count >= 4:
            shadowColor = CGColor(srgbRed: CGFloat(v[0]), green: CGFloat(v[1]), blue: CGFloat(v[2]), alpha: CGFloat(v[3]))
        case OP_FIELD_SHADOW_OPACITY where !v.isEmpty:
            shadowOpacity = Float(v[0])
        case OP_FIELD_SHADOW_RADIUS where !v.isEmpty:
            shadowRadius = CGFloat(v[0])
        case OP_FIELD_SHADOW_OFFSET where v.count >= 2:
            shadowOffset = CGSize(width: v[0], height: v[1])
        case OP_FIELD_CONTENTS_RECT where v.count >= 4:
            contentsRect = CGRect(x: v[0], y: v[1], width: v[2], height: v[3])
        case OP_FIELD_CONTENTS_SCALE where !v.isEmpty:
            contentsScale = CGFloat(v[0])
        case OP_FIELD_BACKDROP_BLUR_SIGMA where !v.isEmpty:
            backdropBlurSigma = CGFloat(v[0])
        case OP_FIELD_BACKDROP_TINT where v.count >= 4:
            backdropTint = CGColor(srgbRed: CGFloat(v[0]), green: CGFloat(v[1]), blue: CGFloat(v[2]), alpha: CGFloat(v[3]))
        case OP_FIELD_GLASS_SPECULAR_OPACITY where !v.isEmpty:
            glassSpecularOpacity = CGFloat(v[0])
        default:
            break
        }
    }

    // MARK: Dirty Tracking & Commit Encoding

    func markFieldDirty(_ fieldId: UInt16) {
        guard !isPresentationLayer else { return }
        let bit = UInt64(1) << UInt64(fieldId - 1)
        if (dirtyFieldMask & bit) == 0 {
            dirtyFieldMask |= bit
            dirtyFieldOrder.append(fieldId)
        }
        OPTransactionCoordinator.shared.markLayerDirty(self)
    }

    func markContentDirty() {
        guard !isPresentationLayer else { return }
        contentDirty = true
        OPTransactionCoordinator.shared.markLayerDirty(self)
    }

    var hasDirtyFields: Bool { dirtyFieldMask != 0 }

    func takeDirtyFieldValues() -> [OPCommitFieldValue] {
        guard !dirtyFieldOrder.isEmpty else { return [] }
        let fields = dirtyFieldOrder.compactMap { fieldId -> OPCommitFieldValue? in
            guard let value = commitValue(forField: fieldId) else { return nil }
            return OPCommitFieldValue(field: fieldId, value: value)
        }
        dirtyFieldMask = 0
        dirtyFieldOrder.removeAll(keepingCapacity: true)
        return fields
    }

    func takeDirtyContent() -> OPCommitContent? {
        guard contentDirty else { return nil }
        contentDirty = false
        return resolveCommitContent()
    }

    open func resolveCommitContent() -> OPCommitContent {
        openPeachContent
    }

    private func commitValue(forField fieldId: UInt16) -> OPCommitValue? {
        switch Int32(fieldId) {
        case OP_FIELD_BOUNDS: return .fromRect(bounds)
        case OP_FIELD_POSITION: return .fromPoint(position)
        case OP_FIELD_ANCHOR_POINT: return .fromPoint(anchorPoint)
        case OP_FIELD_Z_POSITION: return .f64(Double(zPosition))
        case OP_FIELD_TRANSFORM: return .fromTransform3D(transform)
        case OP_FIELD_SUBLAYER_TRANSFORM: return .fromTransform3D(sublayerTransform)
        case OP_FIELD_OPACITY: return .f64(Double(opacity))
        case OP_FIELD_HIDDEN: return .u32(isHidden ? 1 : 0)
        case OP_FIELD_BACKGROUND_COLOR: return .fromColor(backgroundColor)
        case OP_FIELD_CORNER_RADIUS: return .f64(Double(cornerRadius))
        case OP_FIELD_CORNER_CURVE: return .u32(cornerCurve.openPeachRawValue)
        case OP_FIELD_MASKED_CORNERS: return .u32(UInt32(maskedCorners.rawValue))
        case OP_FIELD_BORDER_WIDTH: return .f64(Double(borderWidth))
        case OP_FIELD_BORDER_COLOR: return .fromColor(borderColor)
        case OP_FIELD_MASKS_TO_BOUNDS: return .u32(masksToBounds ? 1 : 0)
        case OP_FIELD_SHADOW_COLOR: return .fromColor(shadowColor)
        case OP_FIELD_SHADOW_OPACITY: return .f64(Double(shadowOpacity))
        case OP_FIELD_SHADOW_RADIUS: return .f64(Double(shadowRadius))
        case OP_FIELD_SHADOW_OFFSET: return .fromSize(shadowOffset)
        case OP_FIELD_SHADOW_PATH:
            if let shadowPath {
                return .bytes(OPCommitEncoder.encodePath(shadowPath))
            }
            return .bytes([])
        case OP_FIELD_MASK_LAYER: return .u32(mask?.openPeachLayerId ?? 0)
        case OP_FIELD_CONTENTS_RECT: return .fromRect(contentsRect)
        case OP_FIELD_CONTENTS_GRAVITY: return .u32(contentsGravity.openPeachRawValue)
        case OP_FIELD_CONTENTS_SCALE: return .f64(Double(contentsScale))
        case OP_FIELD_IS_DOUBLE_SIDED: return .u32(isDoubleSided ? 1 : 0)
        case OP_FIELD_BACKDROP_BLUR_SIGMA:
            let s = Double(backdropBlurSigma)
            return .f64((s.isFinite && s > 0) ? s : 0)
        case OP_FIELD_BACKDROP_TINT: return .fromColor(backdropTint)
        case OP_FIELD_GLASS_SPECULAR_OPACITY:
            let o = Double(glassSpecularOpacity)
            return .f64(o.isFinite ? min(1, max(0, o)) : 0)
        case OP_FIELD_SYMBOL_RENDERING_MODE:
            return .u32(symbolRenderingMode)
        case OP_FIELD_FOREGROUND_PALETTE:
            guard !foregroundPalette.isEmpty else { return .bytes([]) }
            var out: [UInt8] = []
            var countLE = UInt32(foregroundPalette.count).littleEndian
            withUnsafeBytes(of: &countLE) { out.append(contentsOf: $0) }
            for color in foregroundPalette {
                let rgba = color.extendedSRGBComponents
                for c in rgba {
                    var bits = Double(c).bitPattern.littleEndian
                    withUnsafeBytes(of: &bits) { out.append(contentsOf: $0) }
                }
            }
            return .bytes(out)
        case OP_FIELD_LINEAR_GRADIENT:
            guard let grad = linearGradient, grad.colors.count >= 2 else {
                return .bytes([])
            }
            var out: [UInt8] = []
            func appendF64(_ v: Double) {
                var bits = v.bitPattern.littleEndian
                withUnsafeBytes(of: &bits) { out.append(contentsOf: $0) }
            }
            func appendU32(_ v: UInt32) {
                var le = v.littleEndian
                withUnsafeBytes(of: &le) { out.append(contentsOf: $0) }
            }
            appendF64(Double(grad.startPoint.x))
            appendF64(Double(grad.startPoint.y))
            appendF64(Double(grad.endPoint.x))
            appendF64(Double(grad.endPoint.y))
            appendU32(UInt32(grad.colors.count))
            let hasLocs = grad.locations.count == grad.colors.count
            for (idx, color) in grad.colors.enumerated() {
                let loc: Double = hasLocs
                    ? Double(grad.locations[idx])
                    : Double(idx) / Double(max(1, grad.colors.count - 1))
                appendF64(loc)
                let rgba = color.extendedSRGBComponents
                appendF64(Double(rgba[0]))
                appendF64(Double(rgba[1]))
                appendF64(Double(rgba[2]))
                appendF64(Double(rgba[3]))
            }
            return .bytes(out)
        case OP_FIELD_SEMANTICS:
            guard let semantics else { return .bytes([]) }
            return .bytes(semantics.encodeBytes())
        default: return nil
        }
    }
}

// MARK: - CAShapeLayer

public struct CAShapeLayerFillRule: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let nonZero = CAShapeLayerFillRule(rawValue: "non-zero")
    public static let evenOdd = CAShapeLayerFillRule(rawValue: "even-odd")

    var cgFillRule: CGPathFillRule { self == .evenOdd ? .evenOdd : .winding }
}

public struct CAShapeLayerLineCap: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let butt = CAShapeLayerLineCap(rawValue: "butt")
    public static let round = CAShapeLayerLineCap(rawValue: "round")
    public static let square = CAShapeLayerLineCap(rawValue: "square")

    var cgLineCap: CGLineCap {
        switch self {
        case .round: return .round
        case .square: return .square
        default: return .butt
        }
    }
}

public struct CAShapeLayerLineJoin: RawRepresentable, Equatable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }

    public static let miter = CAShapeLayerLineJoin(rawValue: "miter")
    public static let round = CAShapeLayerLineJoin(rawValue: "round")
    public static let bevel = CAShapeLayerLineJoin(rawValue: "bevel")

    var cgLineJoin: CGLineJoin {
        switch self {
        case .round: return .round
        case .bevel: return .bevel
        default: return .miter
        }
    }
}

open class CAShapeLayer: CALayer {
    public var path: CGPath? = nil { didSet { markContentDirty() } }
    public var fillColor: CGColor? = .black { didSet { markContentDirty() } }
    public var strokeColor: CGColor? = nil { didSet { markContentDirty() } }
    public var lineWidth: CGFloat = 1 { didSet { markContentDirty() } }
    public var fillRule: CAShapeLayerFillRule = .nonZero { didSet { markContentDirty() } }
    public var lineCap: CAShapeLayerLineCap = .butt { didSet { markContentDirty() } }
    public var lineJoin: CAShapeLayerLineJoin = .miter { didSet { markContentDirty() } }
    public var miterLimit: CGFloat = 10 { didSet { markContentDirty() } }
    public var strokeStart: CGFloat = 0 { didSet { markContentDirty() } }
    public var strokeEnd: CGFloat = 1 { didSet { markContentDirty() } }
    public var lineDashPhase: CGFloat = 0 { didSet { markContentDirty() } }
    public var lineDashPattern: [CGFloat]? = nil { didSet { markContentDirty() } }

    public override init() { super.init(openPeachKind: UInt32(OP_KIND_SHAPE)) }

    public override init(layer: Any) {
        super.init(layer: layer)
        guard let other = layer as? CAShapeLayer else { return }
        (path, fillColor, strokeColor, lineWidth) = (other.path, other.fillColor, other.strokeColor, other.lineWidth)
        (fillRule, lineCap, lineJoin, miterLimit) = (other.fillRule, other.lineCap, other.lineJoin, other.miterLimit)
        (strokeStart, strokeEnd) = (other.strokeStart, other.strokeEnd)
        (lineDashPhase, lineDashPattern) = (other.lineDashPhase, other.lineDashPattern)
    }

    public override init(openPeachKind kind: UInt32) {
        super.init(openPeachKind: kind)
    }

    open override func resolveCommitContent() -> OPCommitContent {
        guard let path else { return .none }
        return .path(OPShape(
            path: path,
            fillColor: fillColor,
            strokeColor: strokeColor,
            lineWidth: lineWidth,
            fillRule: fillRule.cgFillRule,
            lineCap: lineCap.cgLineCap,
            lineJoin: lineJoin.cgLineJoin,
            miterLimit: miterLimit,
            strokeStart: strokeStart,
            strokeEnd: strokeEnd,
            lineDashPhase: lineDashPhase,
            lineDashPattern: lineDashPattern ?? []
        ))
    }
}
