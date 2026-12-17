// UISwitch geometry probe for the iOS simulator runtime. React Native's iOS Switch is an RCTSwitch
// (a UISwitch) that Yoga sizes to { width: 51, height: 31 } (Libraries/Components/Switch/Switch.js).
// This prints the UISwitch's intrinsic size, what it keeps when given that frame, and the frames of
// its track and thumb subviews, for IOS_SWITCH_MEASUREMENT (packages/core/src/device-presets.ts).
//
//   xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios27.2-simulator uiswitch-probe.swift -o /tmp/usp
//   xcrun simctl spawn <udid> /tmp/usp

import UIKit

func describe(_ view: UIView, depth: Int, in root: UIView) {
  let f = view.convert(view.bounds, to: root)
  let pad = String(repeating: "  ", count: depth)
  var extra = ""
  if let c = view.backgroundColor {
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
    c.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light)).getRed(&r, green: &g, blue: &b, alpha: &a)
    extra += String(format: " bg(light)=rgba(%.0f, %.0f, %.0f, %.4f)", r * 255, g * 255, b * 255, a)
  }
  if view.layer.cornerRadius > 0 { extra += " r=\(view.layer.cornerRadius)" }
  if let img = view as? UIImageView, let i = img.image { extra += " image=\(i.size)" }
  print("\(pad)\(type(of: view)) {\(f.origin.x), \(f.origin.y), \(f.size.width), \(f.size.height)} alpha=\(view.alpha)\(extra)")
  for sub in view.subviews { describe(sub, depth: depth + 1, in: root) }
}

let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
let host = UIView(frame: window.bounds)
window.addSubview(host)

for (isOn, offTint, thumbTint, defaultOnTint) in [(true, false, false, false), (false, false, false, false), (false, true, false, false), (true, false, true, false), (true, false, false, true)] {
  let s = UISwitch()
  if offTint { s.tintColor = UIColor(red: 1, green: 0, blue: 0, alpha: 1) }
  if thumbTint { s.thumbTintColor = UIColor(red: 0, green: 1, blue: 0, alpha: 1) }
  print("isOn=\(isOn) tintColor=\(offTint) thumbTintColor=\(thumbTint) defaultOnTint=\(defaultOnTint) intrinsic=\(s.intrinsicContentSize) sizeThatFits=\(s.sizeThatFits(.zero))")
  if !(isOn && !offTint && !thumbTint && defaultOnTint) {
    s.onTintColor = UIColor(red: 0x34 / 255.0, green: 0x98 / 255.0, blue: 0xdb / 255.0, alpha: 1)
  }
  s.isOn = isOn
  host.addSubview(s)
  s.frame = CGRect(x: 100, y: 200, width: 51, height: 31)
  host.layoutIfNeeded()
  s.layoutIfNeeded()
  print("frame after RN frame {100,200,51,31}: \(s.frame) bounds=\(s.bounds) alignmentRect=\(s.alignmentRect(forFrame: s.frame))")
  describe(s, depth: 1, in: host)
  s.removeFromSuperview()
}
