import XCTest
@testable import CoreGraphics
@testable import SwiftUI
@testable import UIKit

@MainActor
final class BadgeTests: XCTestCase {
    override func setUp() async throws { HostText.install() }
    override func tearDown() async throws { HostText.remove() }

    func testAListRowShowsItsBadgeAtTheEnd() throws {
        let host = hosted(List { Text("Inbox").badge(5); Text("Empty").badge(0); Text("Beta").badge(Text("new")) })
        let (name, badge) = (try XCTUnwrap(label("Inbox", in: host)), try XCTUnwrap(label("5", in: host)))
        let cell = try XCTUnwrap(sequence(first: badge as UIView, next: \.superview).first { $0 is UITableViewCell })
        XCTAssertGreaterThan(badge.convert(badge.bounds, to: cell).minX, name.convert(name.bounds, to: cell).maxX)
        XCTAssertGreaterThan(badge.convert(badge.bounds, to: cell).maxX, cell.bounds.width * 0.9 - 5)
        XCTAssertNil(label("0", in: host))
        let rows = (host.accessibilityElements as? [UIAccessibilityElement] ?? []).map { [$0.accessibilityLabel, $0.accessibilityValue] }
        XCTAssertEqual(rows, [["Inbox", "5"], ["Empty", nil], ["Beta", "new"]])
    }

    func testATabShowsItsBadgeOnTheBar() throws {
        let host = hosted(TabView {
            Text("One").badge(3).tabItem { Label("T1", systemImage: "star") }
            Text("Two").tabItem { Label("T2", systemImage: "trash") }
        })
        let badge = try XCTUnwrap(views(_TabBadgeView.self, in: host).first)
        XCTAssertEqual(views(_TabBadgeView.self, in: host).count, 1)
        XCTAssertGreaterThanOrEqual(badge.bounds.width, badge.bounds.height)
        let tabs = (host.accessibilityElements as? [UIAccessibilityElement] ?? []).filter { $0.accessibilityTraits.contains(._tabItem) }
        XCTAssertEqual(tabs.map(\.accessibilityLabel), ["T1", "T2"])
        XCTAssertEqual(tabs.map(\.accessibilityValue), ["3 items", nil])
    }

    func testABadgeShowsNowhereElse() {
        XCTAssertNil(label("5", in: hosted(VStack { Text("Inbox").badge(5) })))
    }
}
