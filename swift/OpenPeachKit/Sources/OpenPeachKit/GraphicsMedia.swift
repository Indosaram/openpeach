import Foundation

// MARK: - CoreGraphics (Clean-Room Geometry & Color)

/// Clean-room 2D point modeled after `CoreGraphics.CGPoint`.
public struct CGPoint: Codable, Equatable, Hashable, Sendable {
    public var x: Double
    public var y: Double

    public static let zero = CGPoint(x: 0, y: 0)

    public init(x: Double = 0, y: Double = 0) {
        self.x = x
        self.y = y
    }

    public func distance(to other: CGPoint) -> Double {
        let dx = other.x - x
        let dy = other.y - y
        return (dx * dx + dy * dy).squareRoot()
    }
}

/// Clean-room 2D size modeled after `CoreGraphics.CGSize`.
public struct CGSize: Codable, Equatable, Hashable, Sendable {
    public var width: Double
    public var height: Double

    public static let zero = CGSize(width: 0, height: 0)

    public init(width: Double = 0, height: Double = 0) {
        self.width = width
        self.height = height
    }

    public var area: Double { width * height }
}

/// Clean-room 2D rectangle modeled after `CoreGraphics.CGRect`.
public struct CGRect: Codable, Equatable, Hashable, Sendable {
    public var origin: CGPoint
    public var size: CGSize

    public static let zero = CGRect(origin: .zero, size: .zero)

    public init(origin: CGPoint = .zero, size: CGSize = .zero) {
        self.origin = origin
        self.size = size
    }

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.origin = CGPoint(x: x, y: y)
        self.size = CGSize(width: width, height: height)
    }

    public var minX: Double { origin.x }
    public var minY: Double { origin.y }
    public var maxX: Double { origin.x + size.width }
    public var maxY: Double { origin.y + size.height }
    public var midX: Double { origin.x + size.width / 2.0 }
    public var midY: Double { origin.y + size.height / 2.0 }
    public var width: Double { size.width }
    public var height: Double { size.height }

    public func contains(_ point: CGPoint) -> Bool {
        point.x >= minX && point.x <= maxX && point.y >= minY && point.y <= maxY
    }

    public func intersects(_ other: CGRect) -> Bool {
        !(maxX <= other.minX || other.maxX <= minX || maxY <= other.minY || other.maxY <= minY)
    }

    public func insetBy(dx: Double, dy: Double) -> CGRect {
        CGRect(
            x: origin.x + dx,
            y: origin.y + dy,
            width: max(0, size.width - 2 * dx),
            height: max(0, size.height - 2 * dy)
        )
    }

    public func toSceneRect() -> SceneRect {
        SceneRect(x: origin.x, y: origin.y, width: size.width, height: size.height)
    }
}

/// Clean-room sRGBA color modeled after `CoreGraphics.CGColor`.
public struct CGColor: Codable, Equatable, Hashable, Sendable {
    public var red: Double
    public var green: Double
    public var blue: Double
    public var alpha: Double

    public static let black = CGColor(red: 0, green: 0, blue: 0, alpha: 1)
    public static let white = CGColor(red: 1, green: 1, blue: 1, alpha: 1)
    public static let clear = CGColor(red: 0, green: 0, blue: 0, alpha: 0)
    public static let systemBlue = CGColor(red: 0, green: 122.0 / 255.0, blue: 1.0, alpha: 1)

    public init(red: Double, green: Double, blue: Double, alpha: Double = 1.0) {
        self.red = min(max(red, 0), 1)
        self.green = min(max(green, 0), 1)
        self.blue = min(max(blue, 0), 1)
        self.alpha = min(max(alpha, 0), 1)
    }

    public var hexString: String {
        let r = Int((red * 255.0).rounded())
        let g = Int((green * 255.0).rounded())
        let b = Int((blue * 255.0).rounded())
        return String(format: "#%02X%02X%02X", r, g, b)
    }
}

// MARK: - CoreText (Clean-Room Line Metric Estimator)

/// Estimated typographic metrics for a single laid-out text line.
public struct CTLineMetrics: Codable, Equatable, Sendable {
    public let text: String
    public let width: Double
    public let ascent: Double
    public let descent: Double
    public let leading: Double

    public var lineHeight: Double { ascent + descent + leading }
}

/// Clean-room `CoreText.CTFramesetter` deterministic line-breaking and metric estimator.
public struct CTFramesetter: Sendable {
    public let text: String
    public let fontSize: Double
    public let averageGlyphWidthRatio: Double

    public init(text: String, fontSize: Double = 16.0, averageGlyphWidthRatio: Double = 0.56) {
        self.text = text
        self.fontSize = max(1, fontSize)
        self.averageGlyphWidthRatio = averageGlyphWidthRatio
    }

    public func suggestLines(constrainedToWidth maxWidth: Double) -> [CTLineMetrics] {
        let ascent = fontSize * 0.82
        let descent = fontSize * 0.22
        let leading = fontSize * 0.16
        let glyphWidth = fontSize * averageGlyphWidthRatio
        let effectiveMaxWidth = max(glyphWidth, maxWidth)

        var lines: [CTLineMetrics] = []
        let paragraphs = text.split(separator: "\n", omittingEmptySubsequences: false)
        for paragraph in paragraphs {
            let words = paragraph.split(separator: " ")
            if words.isEmpty {
                lines.append(CTLineMetrics(text: "", width: 0, ascent: ascent, descent: descent, leading: leading))
                continue
            }
            var current = ""
            for word in words {
                let candidate = current.isEmpty ? String(word) : "\(current) \(word)"
                let candidateWidth = Double(candidate.count) * glyphWidth
                if !current.isEmpty && candidateWidth > effectiveMaxWidth {
                    lines.append(
                        CTLineMetrics(
                            text: current,
                            width: Double(current.count) * glyphWidth,
                            ascent: ascent,
                            descent: descent,
                            leading: leading
                        )
                    )
                    current = String(word)
                } else {
                    current = candidate
                }
            }
            if !current.isEmpty {
                lines.append(
                    CTLineMetrics(
                        text: current,
                        width: Double(current.count) * glyphWidth,
                        ascent: ascent,
                        descent: descent,
                        leading: leading
                    )
                )
            }
        }
        return lines
    }

    public func suggestFrameSize(constrainedTo size: CGSize) -> CGSize {
        let lines = suggestLines(constrainedToWidth: size.width)
        let maxLineWidth = lines.map(\.width).max() ?? 0
        let totalHeight = lines.reduce(0.0) { $0 + $1.lineHeight }
        return CGSize(
            width: min(size.width, maxLineWidth),
            height: min(size.height, totalHeight)
        )
    }
}

// MARK: - CoreMedia (Clean-Room CMTime)

/// Clean-room rational media timestamp modeled after `CoreMedia.CMTime`.
public struct CMTime: Codable, Equatable, Comparable, Hashable, Sendable {
    public let value: Int64
    public let timescale: Int32
    public let isValid: Bool

    public static let zero = CMTime(value: 0, timescale: 600)
    public static let invalid = CMTime(value: 0, timescale: 0, isValid: false)

    public init(value: Int64, timescale: Int32, isValid: Bool = true) {
        self.value = value
        self.timescale = timescale
        self.isValid = isValid && timescale > 0
    }

    public init(seconds: Double, preferredTimescale: Int32 = 600) {
        let scale = max(1, preferredTimescale)
        self.value = Int64((seconds * Double(scale)).rounded())
        self.timescale = scale
        self.isValid = seconds.isFinite
    }

    public var seconds: Double {
        guard isValid, timescale > 0 else { return .nan }
        return Double(value) / Double(timescale)
    }

    public static func + (lhs: CMTime, rhs: CMTime) -> CMTime {
        guard lhs.isValid, rhs.isValid else { return .invalid }
        let scale = max(lhs.timescale, rhs.timescale)
        return CMTime(seconds: lhs.seconds + rhs.seconds, preferredTimescale: scale)
    }

    public static func - (lhs: CMTime, rhs: CMTime) -> CMTime {
        guard lhs.isValid, rhs.isValid else { return .invalid }
        let scale = max(lhs.timescale, rhs.timescale)
        return CMTime(seconds: lhs.seconds - rhs.seconds, preferredTimescale: scale)
    }

    public static func < (lhs: CMTime, rhs: CMTime) -> Bool {
        lhs.seconds < rhs.seconds
    }
}

// MARK: - AVFoundation (Clean-Room AVPlayer Playback State Machine)

public enum AVPlayerPlaybackState: String, Codable, Equatable, Sendable {
    case idle
    case readyToPlay
    case playing
    case paused
    case ended
    case failed
}

public struct AVPlayerItem: Codable, Equatable, Sendable {
    public let url: String
    public let duration: CMTime
    public let title: String?

    public init(url: String, duration: CMTime, title: String? = nil) {
        self.url = url
        self.duration = duration
        self.title = title
    }
}

/// Clean-room deterministic media playback state machine modeled after `AVFoundation.AVPlayer`.
public final class AVPlayer: @unchecked Sendable {
    private let lock = NSLock()
    private var _currentItem: AVPlayerItem?
    private var _state: AVPlayerPlaybackState = .idle
    private var _currentTime: CMTime = .zero
    private var _rate: Double = 0.0
    private var _isMuted: Bool = false
    private var _volume: Double = 1.0

    public init(item: AVPlayerItem? = nil) {
        if let item {
            self._currentItem = item
            self._state = .readyToPlay
        }
    }

    public var currentItem: AVPlayerItem? {
        lock.lock(); defer { lock.unlock() }
        return _currentItem
    }

    public var state: AVPlayerPlaybackState {
        lock.lock(); defer { lock.unlock() }
        return _state
    }

    public var currentTime: CMTime {
        lock.lock(); defer { lock.unlock() }
        return _currentTime
    }

    public var rate: Double {
        lock.lock(); defer { lock.unlock() }
        return _rate
    }

    public var isMuted: Bool {
        get { lock.lock(); defer { lock.unlock() }; return _isMuted }
        set { lock.lock(); defer { lock.unlock() }; _isMuted = newValue }
    }

    public var volume: Double {
        get { lock.lock(); defer { lock.unlock() }; return _volume }
        set { lock.lock(); defer { lock.unlock() }; _volume = min(max(newValue, 0), 1) }
    }

    public func replaceCurrentItem(with item: AVPlayerItem?) {
        lock.lock(); defer { lock.unlock() }
        _currentItem = item
        _currentTime = .zero
        _rate = 0.0
        _state = item == nil ? .idle : .readyToPlay
    }

    public func play(rate: Double = 1.0) {
        lock.lock(); defer { lock.unlock() }
        guard _currentItem != nil else {
            _state = .failed
            return
        }
        if _state == .ended {
            _currentTime = .zero
        }
        _rate = max(0.1, rate)
        _state = .playing
    }

    public func pause() {
        lock.lock(); defer { lock.unlock() }
        guard _currentItem != nil else { return }
        _rate = 0.0
        if _state == .playing {
            _state = .paused
        }
    }

    public func seek(to time: CMTime) {
        lock.lock(); defer { lock.unlock() }
        guard let item = _currentItem, time.isValid else { return }
        let clamped = min(max(0, time.seconds), max(0, item.duration.seconds))
        _currentTime = CMTime(seconds: clamped, preferredTimescale: item.duration.timescale)
        if _state == .ended && clamped < item.duration.seconds {
            _state = .paused
        }
    }

    /// Advances playback deterministically by `deltaSeconds` when in `.playing` state.
    public func advance(by deltaSeconds: Double) {
        lock.lock(); defer { lock.unlock() }
        guard _state == .playing, let item = _currentItem, deltaSeconds > 0 else { return }
        let nextSeconds = _currentTime.seconds + deltaSeconds * _rate
        if nextSeconds >= item.duration.seconds {
            _currentTime = item.duration
            _rate = 0.0
            _state = .ended
        } else {
            _currentTime = CMTime(seconds: nextSeconds, preferredTimescale: item.duration.timescale)
        }
    }
}

// MARK: - ImageIO (Clean-Room CGImageSource Header Parser)

public enum OPImageFormat: String, Codable, Equatable, Sendable {
    case png
    case gif
    case jpeg
    case bmp
    case unknown
}

public struct CGImageProperties: Codable, Equatable, Sendable {
    public let format: OPImageFormat
    public let pixelWidth: Int
    public let pixelHeight: Int
    public let bitDepth: Int?
}

/// Clean-room binary header inspector modeled after `ImageIO.CGImageSource`.
public struct CGImageSource: Sendable {
    public let data: Data

    public init(data: Data) {
        self.data = data
    }

    public func copyProperties() -> CGImageProperties? {
        let bytes = [UInt8](data)
        // PNG signature: 89 50 4E 47 0D 0A 1A 0A + IHDR (width at 16..19, height at 20..23, bitDepth at 24)
        if bytes.count >= 25,
           bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47,
           bytes[4] == 0x0D, bytes[5] == 0x0A, bytes[6] == 0x1A, bytes[7] == 0x0A {
            let width = (Int(bytes[16]) << 24) | (Int(bytes[17]) << 16) | (Int(bytes[18]) << 8) | Int(bytes[19])
            let height = (Int(bytes[20]) << 24) | (Int(bytes[21]) << 16) | (Int(bytes[22]) << 8) | Int(bytes[23])
            return CGImageProperties(format: .png, pixelWidth: width, pixelHeight: height, bitDepth: Int(bytes[24]))
        }
        // GIF signature: "GIF87a" or "GIF89a"
        if bytes.count >= 10,
           bytes[0] == 0x47, bytes[1] == 0x49, bytes[2] == 0x46 {
            let width = Int(bytes[6]) | (Int(bytes[7]) << 8)
            let height = Int(bytes[8]) | (Int(bytes[9]) << 8)
            return CGImageProperties(format: .gif, pixelWidth: width, pixelHeight: height, bitDepth: 8)
        }
        // BMP signature: "BM"
        if bytes.count >= 26, bytes[0] == 0x42, bytes[1] == 0x4D {
            let width = Int(bytes[18]) | (Int(bytes[19]) << 8) | (Int(bytes[20]) << 16) | (Int(bytes[21]) << 24)
            let height = Int(bytes[22]) | (Int(bytes[23]) << 8) | (Int(bytes[24]) << 16) | (Int(bytes[25]) << 24)
            return CGImageProperties(format: .bmp, pixelWidth: abs(width), pixelHeight: abs(height), bitDepth: 24)
        }
        // JPEG signature: FF D8 ... SOF0/SOF2 (FF C0 / FF C2)
        if bytes.count >= 4, bytes[0] == 0xFF, bytes[1] == 0xD8 {
            var i = 2
            while i + 8 < bytes.count {
                if bytes[i] == 0xFF {
                    let marker = bytes[i + 1]
                    if marker == 0xC0 || marker == 0xC2 {
                        let bitDepth = Int(bytes[i + 4])
                        let height = (Int(bytes[i + 5]) << 8) | Int(bytes[i + 6])
                        let width = (Int(bytes[i + 7]) << 8) | Int(bytes[i + 8])
                        return CGImageProperties(format: .jpeg, pixelWidth: width, pixelHeight: height, bitDepth: bitDepth)
                    }
                    let segmentLen = (Int(bytes[i + 2]) << 8) | Int(bytes[i + 3])
                    if segmentLen < 2 { break }
                    i += 2 + segmentLen
                } else {
                    i += 1
                }
            }
        }
        return nil
    }
}

// MARK: - PDFKit (Clean-Room PDFDocument Page Model)

public struct PDFPage: Codable, Equatable, Sendable {
    public let label: String
    public let bounds: CGRect
    public var text: String

    public init(label: String, bounds: CGRect = CGRect(x: 0, y: 0, width: 612, height: 792), text: String = "") {
        self.label = label
        self.bounds = bounds
        self.text = text
    }
}

/// Clean-room page-based document model modeled after `PDFKit.PDFDocument`.
public final class PDFDocument: @unchecked Sendable {
    private let lock = NSLock()
    public let title: String
    public let author: String?
    private var pages: [PDFPage]

    public init(title: String = "Untitled", author: String? = nil, pages: [PDFPage] = []) {
        self.title = title
        self.author = author
        self.pages = pages
    }

    public var pageCount: Int {
        lock.lock(); defer { lock.unlock() }
        return pages.count
    }

    public func page(at index: Int) -> PDFPage? {
        lock.lock(); defer { lock.unlock() }
        guard pages.indices.contains(index) else { return nil }
        return pages[index]
    }

    public func insert(_ page: PDFPage, at index: Int) {
        lock.lock(); defer { lock.unlock() }
        let clamped = min(max(0, index), pages.count)
        pages.insert(page, at: clamped)
    }

    public func removePage(at index: Int) {
        lock.lock(); defer { lock.unlock() }
        guard pages.indices.contains(index) else { return }
        pages.remove(at: index)
    }

    public var fullText: String {
        lock.lock(); defer { lock.unlock() }
        return pages.map(\.text).joined(separator: "\n")
    }
}

// MARK: - SpriteKit (Clean-Room 2D Scene Graph)

/// Clean-room 2D sprite node modeled after `SpriteKit.SKNode`.
public class SKNode: @unchecked Sendable {
    public var name: String?
    public var position: CGPoint
    public var zPosition: Double
    public var xScale: Double
    public var yScale: Double
    public var alpha: Double
    public var velocity: CGPoint
    public private(set) var children: [SKNode] = []

    public init(
        name: String? = nil,
        position: CGPoint = .zero,
        zPosition: Double = 0,
        xScale: Double = 1,
        yScale: Double = 1,
        alpha: Double = 1,
        velocity: CGPoint = .zero
    ) {
        self.name = name
        self.position = position
        self.zPosition = zPosition
        self.xScale = xScale
        self.yScale = yScale
        self.alpha = alpha
        self.velocity = velocity
    }

    public func addChild(_ node: SKNode) {
        children.append(node)
    }

    public func childNode(withName name: String) -> SKNode? {
        children.first { $0.name == name }
    }

    public func step(dt: Double) {
        position.x += velocity.x * dt
        position.y += velocity.y * dt
        for child in children {
            child.step(dt: dt)
        }
    }

    public func toSceneNode() -> SceneNode {
        SceneNode(
            type: "SpriteNode",
            testID: name,
            style: SceneStyle(
                zIndex: Int(zPosition),
                translateX: position.x,
                translateY: position.y,
                scale: (xScale + yScale) / 2.0,
                opacity: alpha
            ),
            children: children.map { $0.toSceneNode() }
        )
    }
}

/// Clean-room 2D game scene modeled after `SpriteKit.SKScene`.
public final class SKScene: SKNode, @unchecked Sendable {
    public var size: CGSize
    public var backgroundColor: CGColor

    public init(size: CGSize, backgroundColor: CGColor = .black, name: String? = "sk-scene") {
        self.size = size
        self.backgroundColor = backgroundColor
        super.init(name: name)
    }

    public override func toSceneNode() -> SceneNode {
        SceneNode(
            type: "SKScene",
            testID: name,
            style: SceneStyle(
                width: size.width,
                height: size.height,
                backgroundColor: backgroundColor.hexString
            ),
            children: children.map { $0.toSceneNode() }
        )
    }
}

// MARK: - SceneKit (Clean-Room 3D Scene Graph)

public struct SCNVector3: Codable, Equatable, Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var z: Double

    public static let zero = SCNVector3(x: 0, y: 0, z: 0)
    public static let one = SCNVector3(x: 1, y: 1, z: 1)

    public init(x: Double = 0, y: Double = 0, z: Double = 0) {
        self.x = x
        self.y = y
        self.z = z
    }

    public static func + (lhs: SCNVector3, rhs: SCNVector3) -> SCNVector3 {
        SCNVector3(x: lhs.x + rhs.x, y: lhs.y + rhs.y, z: lhs.z + rhs.z)
    }
}

/// Clean-room 3D node modeled after `SceneKit.SCNNode`.
public final class SCNNode: @unchecked Sendable {
    public var name: String?
    public var position: SCNVector3
    public var eulerAngles: SCNVector3
    public var scale: SCNVector3
    public var geometryName: String?
    public private(set) var childNodes: [SCNNode] = []
    public weak var parent: SCNNode?

    public init(
        name: String? = nil,
        position: SCNVector3 = .zero,
        eulerAngles: SCNVector3 = .zero,
        scale: SCNVector3 = .one,
        geometryName: String? = nil
    ) {
        self.name = name
        self.position = position
        self.eulerAngles = eulerAngles
        self.scale = scale
        self.geometryName = geometryName
    }

    public func addChildNode(_ child: SCNNode) {
        child.parent = self
        childNodes.append(child)
    }

    public var worldPosition: SCNVector3 {
        guard let parent else { return position }
        return parent.worldPosition + position
    }
}

/// Clean-room 3D scene container modeled after `SceneKit.SCNScene`.
public final class SCNScene: @unchecked Sendable {
    public let rootNode: SCNNode

    public init(name: String = "scn-root") {
        self.rootNode = SCNNode(name: name)
    }
}

// MARK: - Charts (Clean-Room Swift Charts -> Scene IR)

/// Clean-room bar chart data mark modeled after `Charts.BarMark`.
public struct BarMark: Codable, Equatable, Sendable {
    public let label: String
    public let value: Double
    public let color: String

    public init(x label: String, y value: Double, color: String = "#007AFF") {
        self.label = label
        self.value = value
        self.color = color
    }
}

/// Namespace alias enabling `Charts.BarMark(...)` and `Charts.Chart(...)` syntax.
public enum Charts {
    public typealias BarMark = OpenPeachKit.BarMark
    public typealias Chart = OpenPeachKit.Chart
}

/// Clean-room declarative chart view modeled after `Charts.Chart` that emits OpenPeach Scene IR.
public struct Chart: OpenPeachView, Sendable {
    public let title: String?
    public let marks: [BarMark]
    public let height: Double
    public let testID: String?

    public init(
        title: String? = nil,
        marks: [BarMark],
        height: Double = 160,
        testID: String? = "chart"
    ) {
        self.title = title
        self.marks = marks
        self.height = height
        self.testID = testID
    }

    public func toSceneNode() -> SceneNode {
        let maxValue = max(marks.map(\.value).max() ?? 1.0, 1.0)
        let barHeightBudget = max(24.0, height - 44.0)

        let barNodes: [SceneNode] = marks.enumerated().map { idx, mark in
            let normalizedHeight = max(4.0, (mark.value / maxValue) * barHeightBudget)
            return SceneNode(
                type: "View",
                testID: "\(testID ?? "chart")-bar-\(idx)",
                accessibilityRole: "chart-bar",
                accessibilityLabel: "\(mark.label): \(mark.value)",
                style: SceneStyle(
                    flexDirection: "column",
                    gap: 4,
                    flex: 1,
                    alignItems: "center",
                    justifyContent: "flex-end"
                ),
                children: [
                    SceneNode(
                        type: "View",
                        testID: "\(testID ?? "chart")-rect-\(idx)",
                        style: SceneStyle(
                            width: 24,
                            height: (normalizedHeight * 100).rounded() / 100,
                            backgroundColor: mark.color,
                            borderRadius: 6
                        )
                    ),
                    SceneNode(
                        type: "Text",
                        text: mark.label,
                        style: SceneStyle(fontSize: 11, color: "#6E6E73")
                    ),
                ]
            )
        }

        var children: [SceneNode] = []
        if let title {
            children.append(
                SceneNode(
                    type: "Text",
                    testID: "\(testID ?? "chart")-title",
                    text: title,
                    accessibilityRole: "header",
                    accessibilityLabel: title,
                    style: SceneStyle(fontSize: 15, fontWeight: "600", color: "#1C1C1E")
                )
            )
        }
        children.append(
            SceneNode(
                type: "View",
                testID: "\(testID ?? "chart")-bars",
                style: SceneStyle(
                    flexDirection: "row",
                    gap: 8,
                    height: height,
                    alignItems: "flex-end"
                ),
                children: barNodes
            )
        )

        return SceneNode(
            type: "Chart",
            testID: testID,
            accessibilityRole: "chart",
            accessibilityLabel: title ?? "Bar Chart",
            style: SceneStyle(
                flexDirection: "column",
                padding: 12,
                gap: 8,
                backgroundColor: "#F2F2F7",
                borderRadius: 14
            ),
            children: children
        )
    }
}
