import Foundation

#if os(WASI)

/// Pure-Swift Gregorian calendar helper that avoids ICU data tables in WASI builds
/// where `icudt76_dat` is stubbed to keep `.wasm` binaries compact.
internal enum _OpenPeachGregorian {
    static let abbreviatedMonths = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    static let fullMonths = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
    ]

    /// Howard Hinnant's civil-from-days algorithm (days since 1970-01-01 -> (year, month, day)).
    static func civilFromDays(_ zInput: Int64) -> (year: Int, month: Int, day: Int) {
        let z = zInput + 719468
        let era = (z >= 0 ? z : z - 146096) / 146097
        let doe = UInt64(z - era * 146097)
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
        let y = Int64(yoe) + era * 400
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let d = doy - (153 * mp + 2) / 5 + 1
        let m = mp < 10 ? mp + 3 : mp - 9
        let year = Int(y + (m <= 2 ? 1 : 0))
        return (year, Int(m), Int(d))
    }

    /// Howard Hinnant's days-from-civil algorithm ((year, month, day) -> days since 1970-01-01).
    static func daysFromCivil(year yInput: Int, month mInput: Int, day dInput: Int) -> Int64 {
        let y = Int64(mInput <= 2 ? yInput - 1 : yInput)
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = UInt64(y - era * 400)
        let m = UInt64(mInput)
        let d = UInt64(dInput)
        let doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097 + Int64(doe) - 719468
    }

    static func components(from date: Date, timeZoneOffsetSeconds: Int = 0) -> (year: Int, month: Int, day: Int, hour: Int, minute: Int, second: Int) {
        let totalSecs = Int64(floor(date.timeIntervalSince1970)) + Int64(timeZoneOffsetSeconds)
        let days = totalSecs >= 0 ? (totalSecs / 86400) : ((totalSecs - 86399) / 86400)
        let secOfDay = Int(totalSecs - days * 86400)
        let (y, m, d) = civilFromDays(days)
        let hour = secOfDay / 3600
        let minute = (secOfDay % 3600) / 60
        let second = secOfDay % 60
        return (y, m, d, hour, minute, second)
    }

    static func date(year: Int, month: Int, day: Int, hour: Int = 0, minute: Int = 0, second: Int = 0) -> Date? {
        guard month >= 1, month <= 12, day >= 1, day <= 31 else { return nil }
        let days = daysFromCivil(year: year, month: month, day: day)
        let secs = Double(days) * 86400.0 + Double(hour * 3600 + minute * 60 + second)
        return Date(timeIntervalSince1970: secs)
    }

    static func pad2(_ value: Int) -> String {
        value < 10 ? "0\(value)" : "\(value)"
    }

    static func pad4(_ value: Int) -> String {
        if value < 10 { return "000\(value)" }
        if value < 100 { return "00\(value)" }
        if value < 1000 { return "0\(value)" }
        return "\(value)"
    }

    static func formatAbbreviatedDate(_ date: Date) -> String {
        let c = components(from: date)
        let monthStr = abbreviatedMonths[max(0, min(11, c.month - 1))]
        return "\(c.day) \(monthStr) \(c.year)"
    }

    static func formatLongDate(_ date: Date) -> String {
        let c = components(from: date)
        let monthStr = fullMonths[max(0, min(11, c.month - 1))]
        return "\(monthStr) \(c.day), \(c.year)"
    }

    static func formatNumericDate(_ date: Date) -> String {
        let c = components(from: date)
        return "\(c.month)/\(c.day)/\(c.year)"
    }

    static func formatShortTime(_ date: Date) -> String {
        let c = components(from: date)
        let isPM = c.hour >= 12
        let hour12 = c.hour % 12 == 0 ? 12 : c.hour % 12
        return "\(hour12):\(pad2(c.minute)) \(isPM ? "PM" : "AM")"
    }
}

/// WASI-safe `DateFormatter` subclass that parses and formats common ISO/Gregorian date
/// formats without relying on ICU data tables (which are stubbed in wasm32 builds).
open class DateFormatter: Foundation.DateFormatter, @unchecked Sendable {
    private var _customDateFormat: String?
    private var _customDateStyle: Foundation.DateFormatter.Style = .none
    private var _customTimeStyle: Foundation.DateFormatter.Style = .none

    open override var dateFormat: String! {
        get { _customDateFormat ?? "yyyy-MM-dd" }
        set { _customDateFormat = newValue }
    }

    open override var dateStyle: Foundation.DateFormatter.Style {
        get { _customDateStyle }
        set { _customDateStyle = newValue }
    }

    open override var timeStyle: Foundation.DateFormatter.Style {
        get { _customTimeStyle }
        set { _customTimeStyle = newValue }
    }

    /// The fields of a template in the order and with the 12-hour clock of the English texts above.
    open override class func dateFormat(fromTemplate template: String, options: Int, locale: Locale?) -> String? {
        func field(_ letters: String) -> String? {
            let run = template.filter { letters.contains($0) }
            return run.isEmpty ? nil : run
        }
        let weekday = field("Eec").map { $0.count > 3 ? "EEEE" : "EEE" }
        let month = field("ML").map { String(repeating: "M", count: $0.count) }
        let (day, year) = (field("d"), field("y"))
        let date: String
        if let month, month.count < 3 {
            date = [month, day, year].compactMap { $0 }.joined(separator: "/")
        } else {
            let monthAndDay = [month, day].compactMap { $0 }.joined(separator: " ")
            date = [monthAndDay, year ?? ""].filter { !$0.isEmpty }.joined(separator: day == nil ? " " : ", ")
        }
        let is24Hour = template.contains(where: { "Hk".contains($0) })
        let hour = field("hHkKjJC").map { String(repeating: is24Hour ? "H" : "h", count: is24Hour ? 2 : min($0.count, 2)) }
        var time = [hour, field("m").map { hour == nil ? $0 : "mm" }, field("s").map { _ in "ss" }].compactMap { $0 }.joined(separator: ":")
        if hour != nil, !is24Hour, !template.contains("J") { time += " a" }
        let all = [weekday, date.isEmpty ? nil : date, time.isEmpty ? nil : time].compactMap { $0 }
        return all.isEmpty ? template : all.joined(separator: ", ")
    }

    open override func date(from string: String) -> Date? {
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        // Split on '-', '/', 'T', ' ', ':', 'Z' to handle y-MM-dd, yyyy-MM-dd, ISO-8601, MM/dd/yyyy.
        let datePart: String
        let timePart: String?
        if let tIdx = trimmed.firstIndex(where: { $0 == "T" || $0 == " " }) {
            datePart = String(trimmed[..<tIdx])
            timePart = String(trimmed[trimmed.index(after: tIdx)...])
        } else {
            datePart = trimmed
            timePart = nil
        }

        let sep: Character = datePart.contains("-") ? "-" : (datePart.contains("/") ? "/" : "-")
        let parts = datePart.split(separator: sep).compactMap { Int($0) }
        guard parts.count >= 3 else { return nil }

        let year: Int
        let month: Int
        let day: Int
        if sep == "/" && parts[0] <= 12 && parts[2] >= 100 {
            month = parts[0]
            day = parts[1]
            year = parts[2]
        } else {
            year = parts[0]
            month = parts[1]
            day = parts[2]
        }

        var hour = 0
        var minute = 0
        var second = 0
        if let timePart {
            let cleanTime = timePart.trimmingCharacters(in: CharacterSet(charactersIn: "Zz"))
            let tParts = cleanTime.split(separator: ":").compactMap { Int($0.prefix(2)) }
            if tParts.count >= 1 { hour = tParts[0] }
            if tParts.count >= 2 { minute = tParts[1] }
            if tParts.count >= 3 { second = tParts[2] }
        }
        return _OpenPeachGregorian.date(year: year, month: month, day: day, hour: hour, minute: minute, second: second)
    }

    open override func string(from date: Date) -> String {
        let c = _OpenPeachGregorian.components(from: date)
        if let fmt = _customDateFormat, !fmt.isEmpty {
            var out = fmt
            out = out.replacingOccurrences(of: "yyyy", with: _OpenPeachGregorian.pad4(c.year))
            out = out.replacingOccurrences(of: "MMMM", with: _OpenPeachGregorian.fullMonths[max(0, min(11, c.month - 1))])
            out = out.replacingOccurrences(of: "MMM", with: _OpenPeachGregorian.abbreviatedMonths[max(0, min(11, c.month - 1))])
            out = out.replacingOccurrences(of: "MM", with: _OpenPeachGregorian.pad2(c.month))
            out = out.replacingOccurrences(of: "dd", with: _OpenPeachGregorian.pad2(c.day))
            out = out.replacingOccurrences(of: "HH", with: _OpenPeachGregorian.pad2(c.hour))
            out = out.replacingOccurrences(of: "mm", with: _OpenPeachGregorian.pad2(c.minute))
            out = out.replacingOccurrences(of: "ss", with: _OpenPeachGregorian.pad2(c.second))
            if out.contains("y") && !fmt.contains("yyyy") {
                out = out.replacingOccurrences(of: "y", with: "\(c.year)")
            }
            return out
        }

        var parts: [String] = []
        switch _customDateStyle {
        case .none:
            break
        case .short:
            parts.append(_OpenPeachGregorian.formatNumericDate(date))
        case .medium:
            parts.append(_OpenPeachGregorian.formatAbbreviatedDate(date))
        case .long, .full:
            parts.append(_OpenPeachGregorian.formatLongDate(date))
        @unknown default:
            parts.append(_OpenPeachGregorian.formatAbbreviatedDate(date))
        }
        if _customTimeStyle != .none {
            parts.append(_OpenPeachGregorian.formatShortTime(date))
        }
        return parts.isEmpty ? _OpenPeachGregorian.formatAbbreviatedDate(date) : parts.joined(separator: ", ")
    }
}

public extension Date {
    /// WASI-safe formatter used by `OpenPeachFoundation` when ICU data is stubbed.
    func _openPeachFormatted(date: Date.FormatStyle.DateStyle, time: Date.FormatStyle.TimeStyle) -> String {
        var parts: [String] = []
        if date == .abbreviated {
            parts.append(_OpenPeachGregorian.formatAbbreviatedDate(self))
        } else if date == .numeric {
            parts.append(_OpenPeachGregorian.formatNumericDate(self))
        } else if date == .long || date == .complete {
            parts.append(_OpenPeachGregorian.formatLongDate(self))
        }
        if time != .omitted {
            parts.append(_OpenPeachGregorian.formatShortTime(self))
        }
        return parts.joined(separator: ", ")
    }
}

#endif
