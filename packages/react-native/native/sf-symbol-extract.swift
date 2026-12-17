// Extracts SF Symbol outlines exactly as UIKit draws them, from the iOS Simulator runtime itself.
//
// A symbol image is UIImage(systemName:) with a UIImage.SymbolConfiguration(pointSize:weight:scale:).
// The renderer uses two configurations:
//   - `symbol-view`: expo-symbols' iOS SymbolView (ios/SymbolView.swift, type monochrome) -
//     pointSize UIFont.systemFontSize (14.0000, read inside a running app on the iOS 27.2
//     Simulator), weight from the `weight` prop (default regular), scale .default,
//     .preferringMonochrome(), shown in a UIImageView.
//   - `tab-bar`: the iOS 26+ floating UITabBar's `_UITabButton` image view, whose
//     preferredSymbolConfiguration is pointSize 18, weight .medium, scale .large, and whose frame is
//     the configured image's size. Read from a live UITabBarController on the iPhone 17 Pro /
//     iOS 27.2 Simulator (`pref=pointSize=18, weight=Medium, scale=Large`; view size == applied image
//     size for all 126 sampled symbols, and this outline matches the tab button's own raster).
// Both configurations are rendered monochrome (.preferringMonochrome()).
//
// Each symbol is printed as the image size in points and the outline in that image's point space
// (y down), so a renderer fits the image box like UIImageView does.
//
// Build and run:
//   xcrun --sdk iphonesimulator swiftc -O -target arm64-apple-ios27.2-simulator \
//     packages/react-native/native/sf-symbol-extract.swift -o /tmp/sf-symbol-extract
//   xcrun simctl spawn <udid> /tmp/sf-symbol-extract <weight> --point-size <pt> \
//     [--scale default|small|medium|large] (--all | <name> ...) > out.json
//   xcrun simctl spawn <udid> /tmp/sf-symbol-extract aliases > aliases.json
// The point size is explicit because a bare `simctl spawn` process has no app font traits.
// `--all` takes every name the runtime ships
// (CoreGlyphs.bundle name_availability.plist). `aliases` prints the runtime's legacy-name table
// (name_aliases.strings) as {alias: canonical}.
//
// Outline. The glyph (CUINamedVectorGlyph) keeps monochrome layers in draw order; eraser layers
// knock out what was drawn before them. The visible shape is therefore built with CoreGraphics
// boolean ops (union for drawn layers, subtraction for erasers, strokes expanded first). The
// glyph's flattened `CGPath` is kept as the other candidate because a few symbols carry layers that
// monochrome rendering does not show.
// Placement. Both candidates start at the glyph's alignment rect inside the image
// (alignmentRectInsets.left + alignmentRect.x; bottom on the alignment rect's bottom edge). Each is
// then rasterised at the screen scale next to UIKit's own rendering of the same UIImage and moved
// by the difference of the two coverage centroids, which is how far UIKit actually drew it.
// The candidate with the smaller mean coverage difference against UIKit's raster is written.
// Output: {"runtime", "configuration", "missing", "residual": {name: mean |coverage diff|} for
// symbols above 0.001, "glyphs": {name: {width, height, d}}}.
import UIKit

let simulatorRoot = ProcessInfo.processInfo.environment["IPHONE_SIMULATOR_ROOT"] ?? ""
let coreGlyphs = simulatorRoot + "/System/Library/CoreServices/CoreGlyphs.bundle"
let weights: [String: UIImage.SymbolWeight] = [
  "ultraLight": .ultraLight, "thin": .thin, "light": .light, "regular": .regular,
  "medium": .medium, "semibold": .semibold, "bold": .bold, "heavy": .heavy, "black": .black,
]
let scales: [String: UIImage.SymbolScale] = [
  "default": .default, "small": .small, "medium": .medium, "large": .large,
]

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

func jsonString(_ s: String) -> String {
  let data = try! JSONSerialization.data(withJSONObject: [s], options: [])
  return String(String(data: data, encoding: .utf8)!.dropFirst().dropLast())
}

func num(_ v: CGFloat) -> String {
  var s = String(format: "%.4f", Double(v))
  while s.contains(".") && (s.hasSuffix("0") || s.hasSuffix(".")) { s.removeLast() }
  return s == "-0" ? "0" : s
}

var rest = Array(CommandLine.arguments.dropFirst())

if rest.first == "aliases" {
  guard let aliases = NSDictionary(contentsOfFile: coreGlyphs + "/name_aliases.strings") as? [String: String] else {
    fail("cannot read \(coreGlyphs)/name_aliases.strings")
  }
  print("{\n" + aliases.keys.sorted().map { "  \(jsonString($0)): \(jsonString(aliases[$0]!))" }.joined(separator: ",\n") + "\n}")
  exit(0)
}

guard let weightName = rest.first, let weight = weights[weightName] else { fail("unknown weight \(rest.first ?? "")") }
rest.removeFirst()
var pointSize: CGFloat? = nil
var scaleName = "default"
var all = false
var names: [String] = []
while !rest.isEmpty {
  let arg = rest.removeFirst()
  switch arg {
  case "--point-size":
    guard let v = rest.first.flatMap(Double.init) else { fail("--point-size needs a number") }
    pointSize = CGFloat(v); rest.removeFirst()
  case "--scale":
    guard let v = rest.first, scales[v] != nil else { fail("--scale needs default|small|medium|large") }
    scaleName = v; rest.removeFirst()
  case "--all": all = true
  default: names.append(arg)
  }
}
guard let pointSize else { fail("--point-size is required") }
if all {
  guard let availability = NSDictionary(contentsOfFile: coreGlyphs + "/name_availability.plist"),
        let symbols = availability["symbols"] as? [String: Any] else {
    fail("cannot read \(coreGlyphs)/name_availability.plist")
  }
  names = symbols.keys.sorted()
}

/// Coverage (alpha) of `draw` in a bitmap of `size` points at `scale`, y down.
func coverage(_ size: CGSize, _ scale: CGFloat, _ draw: (CGContext) -> Void) -> [UInt8] {
  let w = Int((size.width * scale).rounded()), h = Int((size.height * scale).rounded())
  var rgba = [UInt8](repeating: 0, count: w * h * 4)
  rgba.withUnsafeMutableBytes { p in
    let c = CGContext(data: p.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.translateBy(x: 0, y: CGFloat(h))
    c.scaleBy(x: scale, y: -scale)
    draw(c)
  }
  return stride(from: 3, to: rgba.count, by: 4).map { rgba[$0] }
}

func meanDifference(_ a: [UInt8], _ b: [UInt8]) -> Double {
  var s = 0
  for i in 0..<a.count { s += abs(Int(a[i]) - Int(b[i])) }
  return Double(s) / Double(max(a.count, 1)) / 255
}

func centroid(_ a: [UInt8], width: Int) -> CGPoint? {
  var sx = 0.0, sy = 0.0, s = 0.0
  for i in 0..<a.count where a[i] > 0 {
    let v = Double(a[i])
    sx += v * Double(i % width); sy += v * Double(i / width); s += v
  }
  return s > 0 ? CGPoint(x: sx / s, y: sy / s) : nil
}

/// The monochrome layers in draw order: drawn layers are unioned, eraser layers subtracted.
func composedPath(_ glyph: NSObject) -> CGPath? {
  guard let layers = glyph.value(forKey: "monochromeLayers") as? [NSObject], !layers.isEmpty else { return nil }
  var result: CGPath = CGMutablePath()
  for layer in layers {
    guard let shape = layer.perform(NSSelectorFromString("shape")) else { return nil }
    var path = shape.takeUnretainedValue() as! CGPath
    let strokeWidth = layer.value(forKey: "strokeWidth") as! Double
    if strokeWidth > 0 {
      path = path.copy(strokingWithWidth: strokeWidth,
                       lineCap: CGLineCap(rawValue: layer.value(forKey: "lineCap") as! Int32)!,
                       lineJoin: CGLineJoin(rawValue: layer.value(forKey: "lineJoin") as! Int32)!,
                       miterLimit: 10)
    }
    result = (layer.value(forKey: "isEraserLayer") as! Bool) ? result.subtracting(path) : result.union(path)
  }
  return result
}

let cfg = UIImage.SymbolConfiguration(pointSize: pointSize, weight: weight, scale: scales[scaleName]!)
  .applying(UIImage.SymbolConfiguration.preferringMonochrome())
var entries: [String] = []
var missing: [String] = []
var residual: [(String, Double)] = []
for name in names {
  guard let img = UIImage(systemName: name, withConfiguration: cfg),
        let content = img.value(forKey: "content") as? NSObject,
        let glyph = content.value(forKey: "vectorGlyph") as? NSObject,
        let pathRef = glyph.perform(NSSelectorFromString("CGPath")) else {
    if all { missing.append(name); continue }
    fail("missing symbol \(name)")
  }
  let flattened = pathRef.takeUnretainedValue() as! CGPath
  let align = (glyph.value(forKey: "alignmentRect") as! NSValue).cgRectValue
  let px = img.scale
  let bbox = flattened.boundingBoxOfPath
  let start = CGAffineTransform(scaleX: 1 / px, y: 1 / px).translatedBy(
    x: (img.alignmentRectInsets.left + align.minX) * px,
    y: (img.size.height - align.minY) * px - bbox.maxY)
  let width = Int((img.size.width * px).rounded())
  let uikit = coverage(img.size, px) { c in
    UIGraphicsPushContext(c)
    img.withTintColor(.black, renderingMode: .alwaysOriginal).draw(at: .zero)
    UIGraphicsPopContext()
  }
  let target = centroid(uikit, width: width)
  var best: (path: CGPath, error: Double)? = nil
  // The flattened path goes first and is only replaced by a measurably better candidate, so
  // symbols without overlapping or eraser layers keep UIKit's own outline unchanged.
  for candidate in [flattened, composedPath(glyph)].compactMap({ $0 }) {
    var t = start
    let first = coverage(img.size, px) { c in c.addPath(candidate.copy(using: &t)!); c.fillPath() }
    if let target, let at = centroid(first, width: width) {
      // Centroid offsets are in image pixels; `t` maps glyph pixels, so translate before scaling.
      let dx = ((target.x - at.x) * 1000).rounded() / 1000, dy = ((target.y - at.y) * 1000).rounded() / 1000
      t = t.translatedBy(x: dx, y: dy)
    }
    var placed = candidate.copy(using: &t)!
    var error = meanDifference(uikit, coverage(img.size, px) { c in c.addPath(placed); c.fillPath() })
    if error > 0.005 {
      // The centroid is pulled off when the candidate's coverage differs from UIKit's; search the
      // neighbourhood on a quarter-pixel grid for the offset with the smallest difference.
      let base = t
      for iy in -12...12 {
        for ix in -12...12 where ix != 0 || iy != 0 {
          var tt = base.translatedBy(x: CGFloat(ix) / 4, y: CGFloat(iy) / 4)
          let p = candidate.copy(using: &tt)!
          let e = meanDifference(uikit, coverage(img.size, px) { c in c.addPath(p); c.fillPath() })
          if e < error { error = e; placed = p }
        }
      }
    }
    if best == nil || error < best!.error - 0.0005 { best = (placed, error) }
  }
  guard let (path, error) = best else { fail("no outline for \(name)") }
  if error > 0.001 { residual.append((name, error)) }
  var d = ""
  path.applyWithBlock { el in
    let p = el.pointee.points
    func pt(_ q: CGPoint) -> String { "\(num(q.x)) \(num(q.y))" }
    switch el.pointee.type {
    case .moveToPoint: d += "M" + pt(p[0])
    case .addLineToPoint: d += "L" + pt(p[0])
    case .addQuadCurveToPoint: d += "Q" + pt(p[0]) + " " + pt(p[1])
    case .addCurveToPoint: d += "C" + pt(p[0]) + " " + pt(p[1]) + " " + pt(p[2])
    case .closeSubpath: d += "Z"
    @unknown default: break
    }
  }
  entries.append("\(jsonString(name)): {\"width\": \(num(img.size.width)), \"height\": \(num(img.size.height)), \"d\": \"\(d)\"}")
}
let device = UIDevice.current
let configuration = "{\"pointSize\": \(num(pointSize)), \"weight\": \(jsonString(weightName)), \"scale\": \(jsonString(scaleName)), \"rendering\": \"monochrome\"}"
print("{\"runtime\": \(jsonString("\(device.systemName) \(device.systemVersion)")),")
print("\"configuration\": \(configuration),")
print("\"missing\": [" + missing.map(jsonString).joined(separator: ", ") + "],")
print("\"residual\": {" + residual.map { "\(jsonString($0.0)): \(String(format: "%.4f", $0.1))" }.joined(separator: ", ") + "},")
print("\"glyphs\": {\n" + entries.joined(separator: ",\n") + "\n}}")
