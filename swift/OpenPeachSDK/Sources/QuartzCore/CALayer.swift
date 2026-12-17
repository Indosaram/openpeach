import CoreGraphics
import Foundation
import OpenPeachCommit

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
}

public extension CALayerDelegate {
    func display(_ layer: CALayer) {}
    func draw(_ layer: CALayer, in ctx: CGContext) {}
    func layoutSublayers(of layer: CALayer) {}
}

// MARK: - CALayer

open class CALayer {
    public let openPeachLayerId: UInt32
    public let openPeachLayerKind: UInt32
    let openPeachGeneration: UInt64

    private var dirtyFieldMask: UInt32 = 0
    private var dirtyFieldOrder: [UInt16] = []
    var contentDirty: Bool = false
    private var needsDisplayFlag: Bool = false
    private var needsLayoutFlag: Bool = false
    private var isDestroyed: Bool = false

    private var animationsByKey: [String: CAAnimation] = [:]
    private var animationKeyOrder: [String] = []
    private var anonymousAnimationCounter: UInt32 = 0

    // MARK: Geometry

    public var bounds: CGRect = .zero {
        didSet { markFieldDirty(UInt16(OP_FIELD_BOUNDS)) }
    }

    public var position: CGPoint = .zero {
        didSet { markFieldDirty(UInt16(OP_FIELD_POSITION)) }
    }

    public var anchorPoint: CGPoint = CGPoint(x: 0.5, y: 0.5) {
        didSet { markFieldDirty(UInt16(OP_FIELD_ANCHOR_POINT)) }
    }

    public var zPosition: CGFloat = 0 {
        didSet { markFieldDirty(UInt16(OP_FIELD_Z_POSITION)) }
    }

    public var transform: CATransform3D = .identity {
        didSet { markFieldDirty(UInt16(OP_FIELD_TRANSFORM)) }
    }

    public var sublayerTransform: CATransform3D = .identity {
        didSet { markFieldDirty(UInt16(OP_FIELD_SUBLAYER_TRANSFORM)) }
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
        didSet { markFieldDirty(UInt16(OP_FIELD_OPACITY)) }
    }

    public var isHidden: Bool = false {
        didSet { markFieldDirty(UInt16(OP_FIELD_HIDDEN)) }
    }

    public var backgroundColor: CGColor? = nil {
        didSet { markFieldDirty(UInt16(OP_FIELD_BACKGROUND_COLOR)) }
    }

    public var cornerRadius: CGFloat = 0 {
        didSet { markFieldDirty(UInt16(OP_FIELD_CORNER_RADIUS)) }
    }

    public var cornerCurve: CALayerCornerCurve = .circular {
        didSet { markFieldDirty(UInt16(OP_FIELD_CORNER_CURVE)) }
    }

    public var maskedCorners: CACornerMask = .allCorners {
        didSet { markFieldDirty(UInt16(OP_FIELD_MASKED_CORNERS)) }
    }

    public var borderWidth: CGFloat = 0 {
        didSet { markFieldDirty(UInt16(OP_FIELD_BORDER_WIDTH)) }
    }

    public var borderColor: CGColor? = nil {
        didSet { markFieldDirty(UInt16(OP_FIELD_BORDER_COLOR)) }
    }

    public var masksToBounds: Bool = false {
        didSet { markFieldDirty(UInt16(OP_FIELD_MASKS_TO_BOUNDS)) }
    }

    // MARK: Shadow

    public var shadowColor: CGColor? = .black {
        didSet { markFieldDirty(UInt16(OP_FIELD_SHADOW_COLOR)) }
    }

    public var shadowOpacity: Float = 0 {
        didSet { markFieldDirty(UInt16(OP_FIELD_SHADOW_OPACITY)) }
    }

    public var shadowRadius: CGFloat = 3 {
        didSet { markFieldDirty(UInt16(OP_FIELD_SHADOW_RADIUS)) }
    }

    public var shadowOffset: CGSize = CGSize(width: 0, height: -3) {
        didSet { markFieldDirty(UInt16(OP_FIELD_SHADOW_OFFSET)) }
    }

    public var shadowPath: CGPath? = nil {
        didSet { markFieldDirty(UInt16(OP_FIELD_SHADOW_PATH)) }
    }

    // MARK: Mask & Contents

    public var mask: CALayer? = nil {
        didSet { markFieldDirty(UInt16(OP_FIELD_MASK_LAYER)) }
    }

    public var contentsRect: CGRect = CGRect(x: 0, y: 0, width: 1, height: 1) {
        didSet { markFieldDirty(UInt16(OP_FIELD_CONTENTS_RECT)) }
    }

    public var contentsGravity: CALayerContentsGravity = .resize {
        didSet { markFieldDirty(UInt16(OP_FIELD_CONTENTS_GRAVITY)) }
    }

    public var contentsScale: CGFloat = 1 {
        didSet { markFieldDirty(UInt16(OP_FIELD_CONTENTS_SCALE)) }
    }

    public var isDoubleSided: Bool = true {
        didSet { markFieldDirty(UInt16(OP_FIELD_IS_DOUBLE_SIDED)) }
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

    public convenience init() {
        self.init(openPeachKind: UInt32(OP_KIND_LAYER))
    }

    public init(openPeachKind kind: UInt32) {
        let registration = OPTransactionCoordinator.shared.registerNewLayer(kind: kind)
        self.openPeachLayerId = registration.id
        self.openPeachLayerKind = kind
        self.openPeachGeneration = registration.generation
    }

    deinit {
        if !isDestroyed {
            OPTransactionCoordinator.shared.recordDestroy(
                layerId: openPeachLayerId,
                generation: openPeachGeneration
            )
        }
    }

    /// Explicitly marks this layer destroyed in the next commit (useful when deterministic destroy timing is needed).
    public func openPeachDestroy() {
        guard !isDestroyed else { return }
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

    public func convert(_ p: CGPoint, from l: CALayer?) -> CGPoint {
        guard let l else { return p }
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

    public func convert(_ r: CGRect, from l: CALayer?) -> CGRect {
        let origin = convert(r.origin, from: l)
        return CGRect(origin: origin, size: r.size)
    }

    public func convert(_ r: CGRect, to l: CALayer?) -> CGRect {
        let origin = convert(r.origin, to: l)
        return CGRect(origin: origin, size: r.size)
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

    // MARK: Animations

    public func add(_ anim: CAAnimation, forKey key: String?) {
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
        OPTransactionCoordinator.shared.recordAddAnimation(layerId: openPeachLayerId, key: resolvedKey, animation: copied)
    }

    public func removeAnimation(forKey key: String) {
        animationsByKey.removeValue(forKey: key)
        animationKeyOrder.removeAll { $0 == key }
        OPTransactionCoordinator.shared.recordRemoveAnimation(layerId: openPeachLayerId, key: key)
    }

    public func removeAllAnimations() {
        animationsByKey.removeAll()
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
        self
    }

    public func presentation() -> CALayer? {
        self
    }

    // MARK: Dirty Tracking & Commit Encoding

    func markFieldDirty(_ fieldId: UInt16) {
        let bit = UInt32(1) << UInt32(fieldId - 1)
        if (dirtyFieldMask & bit) == 0 {
            dirtyFieldMask |= bit
            dirtyFieldOrder.append(fieldId)
        }
        OPTransactionCoordinator.shared.markLayerDirty(self)
    }

    func markContentDirty() {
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

    public convenience init() {
        self.init(openPeachKind: UInt32(OP_KIND_SHAPE))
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
