// SwiftUI Button geometry probe for the iOS simulator runtime. Prints each Button's
// UIHostingController.sizeThatFits per controlSize and style, and renders sample buttons, texts and
// SF Symbol images (ImageRenderer, @3x) to <out dir> for pixel checks. IOS_SWIFTUI_BUTTON_MEASUREMENT
// (packages/core/src/device-presets.ts) comes from its output on iOS 27.2.
//
//   xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios27.2-simulator swiftui-button-probe.swift -o /tmp/sbp
//   xcrun simctl spawn <udid> /tmp/sbp <out dir>
import SwiftUI
import UIKit

@MainActor
func measure<V: View>(_ name: String, _ view: V, outDir: String) {
  let host = UIHostingController(rootView: view)
  let fit = host.sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))
  let renderer = ImageRenderer(content: view.environment(\.colorScheme, .light))
  renderer.scale = 3
  var rendered = CGSize.zero
  if let img = renderer.uiImage {
    rendered = img.size
    try? img.pngData()?.write(to: URL(fileURLWithPath: "\(outDir)/\(name).png"))
  }
  print("\(name) fit=\(fit.width)x\(fit.height) rendered=\(rendered.width)x\(rendered.height)")
}

@MainActor
func run() {
  let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : NSTemporaryDirectory()
  let yellow = Color(red: 1, green: 0.8275, blue: 0.2392)
  let ink = Color(red: 0x25 / 255.0, green: 0x29 / 255.0, blue: 0x2e / 255.0)
  measure("prominent-large-icon", Button("Choose a photo", systemImage: "photo") {}
    .buttonStyle(.borderedProminent).controlSize(.large).tint(yellow).foregroundStyle(ink), outDir: out)
  measure("prominent-large-noicon", Button("Choose a photo") {}
    .buttonStyle(.borderedProminent).controlSize(.large).tint(yellow).foregroundStyle(ink), outDir: out)
  measure("prominent-large-short", Button("Go") {}
    .buttonStyle(.borderedProminent).controlSize(.large).tint(yellow).foregroundStyle(ink), outDir: out)
  measure("borderless-large", Button("Use this photo") {}
    .buttonStyle(.borderless).controlSize(.large).foregroundStyle(.white), outDir: out)
  measure("text-body-choose", Text("Choose a photo"), outDir: out)
  measure("text-body-use", Text("Use this photo"), outDir: out)
  measure("text-body-go", Text("Go"), outDir: out)
  measure("label-photo", Label("Choose a photo", systemImage: "photo"), outDir: out)
  measure("image-photo-body", Image(systemName: "photo"), outDir: out)
  for (w, n) in [(Font.Weight.regular, "regular"), (.medium, "medium"), (.semibold, "semibold")] {
    measure("text-choose-\(n)", Text("Choose a photo").fontWeight(w).foregroundStyle(ink), outDir: out)
  }
  measure("text-choose-default-ink", Text("Choose a photo").foregroundStyle(ink), outDir: out)
  for (cs, cn) in [(ControlSize.mini, "mini"), (.small, "small"), (.regular, "regular"), (.large, "large"), (.extraLarge, "extraLarge")] {
    for st in ["borderedProminent", "bordered", "borderless"] {
      func styled<V: View>(_ v: V) -> AnyView {
        switch st {
        case "borderedProminent": return AnyView(v.buttonStyle(.borderedProminent).controlSize(cs))
        case "bordered": return AnyView(v.buttonStyle(.bordered).controlSize(cs))
        default: return AnyView(v.buttonStyle(.borderless).controlSize(cs))
        }
      }
      let h1 = UIHostingController(rootView: styled(Button("Choose a photo") {}))
      let h2 = UIHostingController(rootView: styled(Button("Choose a photo", systemImage: "photo") {}))
      let big = CGSize(width: 10000, height: 10000)
      let a = h1.sizeThatFits(in: big), b = h2.sizeThatFits(in: big)
      print("BTN \(cn) \(st) text=\(a.width)x\(a.height) icon=\(b.width)x\(b.height)")
    }
  }
  measure("image-photo-subheadline", Image(systemName: "photo").font(.subheadline), outDir: out)
  measure("text-subheadline-choose", Text("Choose a photo").font(.subheadline), outDir: out)
  print("subheadFont pointSize=\(UIFont.preferredFont(forTextStyle: .subheadline).pointSize)")
  measure("prominent-regular", Button("Choose a photo") {}.buttonStyle(.borderedProminent).controlSize(.regular), outDir: out)
  measure("prominent-small", Button("Choose a photo") {}.buttonStyle(.borderedProminent).controlSize(.small), outDir: out)
  print("bodyFont pointSize=\(UIFont.preferredFont(forTextStyle: .body).pointSize) weight=\(String(describing: (UIFont.preferredFont(forTextStyle: .body).fontDescriptor.object(forKey: .traits) as? [UIFontDescriptor.TraitKey: Any])?[.weight]))")
}

MainActor.assumeIsolated { run() }
