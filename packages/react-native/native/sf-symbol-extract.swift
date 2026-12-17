// Extracts SF Symbol outlines exactly as UIKit draws them for expo-symbols' iOS SymbolView.
//
// expo-symbols (ios/SymbolView.swift) builds the image with
//   UIImage(systemName:) + UIImage.SymbolConfiguration(pointSize: UIFont.systemFontSize,
//                                                       weight: <weight prop>, scale: .default)
// and shows it in a UIImageView (contentMode from `resizeMode`, default scaleAspectFit).
// This tool reproduces that configuration inside the iOS Simulator and prints, per symbol, the
// image size in points and the glyph outline in that image's point space, so a renderer can
// aspect-fit the image box exactly like UIImageView.
//
// Build and run (the output is the JSON consumed by src/bridges/sf-symbol-glyphs.ts):
//   xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios27.2-simulator \
//     packages/react-native/native/sf-symbol-extract.swift -o /tmp/sf-symbol-extract
//   xcrun simctl spawn <udid> /tmp/sf-symbol-extract regular house.fill paperplane.fill ...
//
// The outline comes from the image's CUINamedVectorGlyph (`CGPath`, in pixels at the screen
// scale, y-down, normalised to its bounding box). UIKit places it at the glyph's alignment-rect
// x origin and with its bottom on the alignment rect's bottom edge (alignment-rect y is measured
// from the image's bottom). That placement was checked against UIKit's own raster of each symbol
// (`check` mode writes it as <name>.png into the given directory).
import UIKit

let args = CommandLine.arguments
let weights: [String: UIImage.SymbolWeight] = [
  "ultraLight": .ultraLight, "thin": .thin, "light": .light, "regular": .regular,
  "medium": .medium, "semibold": .semibold, "bold": .bold, "heavy": .heavy, "black": .black,
]
var checkDir: String? = nil
var rest = Array(args.dropFirst())
if rest.first == "check" { checkDir = rest[1]; rest = Array(rest.dropFirst(2)) }
let weight = weights[rest[0]] ?? .regular
let names = rest.dropFirst()

func num(_ v: CGFloat) -> String {
  var s = String(format: "%.4f", Double(v))
  while s.contains(".") && (s.hasSuffix("0") || s.hasSuffix(".")) { s.removeLast() }
  return s == "-0" ? "0" : s
}

var entries: [String] = []
for name in names {
  let cfg = UIImage.SymbolConfiguration(pointSize: UIFont.systemFontSize, weight: weight, scale: .default)
  guard let img = UIImage(systemName: name, withConfiguration: cfg) else {
    FileHandle.standardError.write("missing symbol \(name)\n".data(using: .utf8)!)
    exit(1)
  }
  let content = img.value(forKey: "content") as! NSObject
  let glyph = content.value(forKey: "vectorGlyph") as! NSObject
  let path = glyph.perform(NSSelectorFromString("CGPath"))!.takeUnretainedValue() as! CGPath
  let align = (glyph.value(forKey: "alignmentRect") as! NSValue).cgRectValue
  let px = img.scale
  let bbox = path.boundingBoxOfPath
  // Pixel-space placement inside the image, then converted to points.
  let dx = align.minX * px
  let dy = img.size.height * px - align.minY * px - bbox.maxY
  var d = ""
  path.applyWithBlock { el in
    let p = el.pointee.points
    func pt(_ q: CGPoint) -> String { "\(num((q.x + dx) / px)) \(num((q.y + dy) / px))" }
    switch el.pointee.type {
    case .moveToPoint: d += "M" + pt(p[0])
    case .addLineToPoint: d += "L" + pt(p[0])
    case .addQuadCurveToPoint: d += "Q" + pt(p[0]) + " " + pt(p[1])
    case .addCurveToPoint: d += "C" + pt(p[0]) + " " + pt(p[1]) + " " + pt(p[2])
    case .closeSubpath: d += "Z"
    @unknown default: break
    }
  }
  entries.append("  \"\(name)\": { \"width\": \(num(img.size.width)), \"height\": \(num(img.size.height)), \"d\": \"\(d)\" }")
  if let dir = checkDir {
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = px
    fmt.opaque = true
    let png = UIGraphicsImageRenderer(size: img.size, format: fmt).pngData { ctx in
      UIColor.white.setFill()
      ctx.fill(CGRect(origin: .zero, size: img.size))
      img.withTintColor(.black, renderingMode: .alwaysOriginal).draw(at: .zero)
    }
    try! png.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
  }
}
print("{\n" + entries.joined(separator: ",\n") + "\n}")
