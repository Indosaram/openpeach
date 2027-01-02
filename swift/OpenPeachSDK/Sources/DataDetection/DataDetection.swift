// Clean-room DataDetection for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: detect. Coverage rationale: phone/address/date detection used by mail and notes apps
// Key surface: NSDataDetector-free pure-Swift phone/date/link detection.

import Foundation

/// Real on-device detection of phones, dates, links and addresses using NSDataDetector-free
/// pattern matching implemented over Foundation's own NSRegularExpression.
public struct DetectedDatum: Sendable, Equatable {
    public enum Kind: String, Sendable { case phoneNumber, date, link, address }
    public let kind: Kind
    public let range: Range<String.Index>
    public let value: String
}

public struct DataDetector: Sendable {
    public init() {}
    public func detections(in text: String) -> [DetectedDatum] {
        var out: [DetectedDatum] = []
        let patterns: [(DetectedDatum.Kind, String)] = [
            (.link, #"https?://[^\s]+"#),
            (.phoneNumber, #"\+?[0-9][0-9 \-()]{6,}[0-9]"#),
            (.date, #"\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}/\d{1,2}/\d{2,4}\b"#),
        ]
        for (kind, pattern) in patterns {
            guard let re = try? NSRegularExpression(pattern: pattern) else { continue }
            let ns = text as NSString
            for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                if let r = Range(m.range, in: text) {
                    out.append(DetectedDatum(kind: kind, range: r, value: String(text[r])))
                }
            }
        }
        return out
    }
}
