import Foundation
import XCTest
@testable import CoreGraphics
@testable import UIKit

@MainActor
final class TableViewVirtualizationTests: XCTestCase {
    private final class TrackingDataSource: NSObject, UITableViewDataSource, UITableViewDelegate {
        let sectionRowCounts: [Int]
        let headers: [String?]
        let footers: [String?]
        let rowHeightOverride: CGFloat?

        var cellForRowCalls: Int = 0
        var uniqueCellIDs: Set<ObjectIdentifier> = []
        var selectedIndexPaths: [IndexPath] = []

        init(
            sectionRowCounts: [Int],
            headers: [String?] = [],
            footers: [String?] = [],
            rowHeightOverride: CGFloat? = nil
        ) {
            self.sectionRowCounts = sectionRowCounts
            self.headers = headers
            self.footers = footers
            self.rowHeightOverride = rowHeightOverride
        }

        func numberOfSections(in tableView: UITableView) -> Int {
            sectionRowCounts.count
        }

        func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
            sectionRowCounts[section]
        }

        func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
            section < headers.count ? headers[section] : nil
        }

        func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
            section < footers.count ? footers[section] : nil
        }

        func tableView(_ tableView: UITableView, heightForRowAt indexPath: IndexPath) -> CGFloat {
            rowHeightOverride ?? UITableView.automaticDimension
        }

        func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
            cellForRowCalls += 1
            let cell = tableView.dequeueReusableCell(withIdentifier: "Cell", for: indexPath)
            uniqueCellIDs.insert(ObjectIdentifier(cell))
            let s = indexPath[0]
            let r = indexPath[1]
            cell.textLabel?.text = "S\(s)-R\(r)"
            return cell
        }

        func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
            selectedIndexPaths.append(indexPath)
        }
    }

    func testLargeTableVirtualizesVisibleRowsAndRecyclesOnScroll() {
        let table = UITableView(frame: CGRect(x: 0, y: 0, width: 393, height: 852), style: .plain)
        table.rowHeight = 44
        table.register(UITableViewCell.self, forCellReuseIdentifier: "Cell")

        let ds = TrackingDataSource(sectionRowCounts: [5_000])
        table.dataSource = ds
        table.tableDelegate = ds
        table.reloadData()

        // Only visible + overscan rows should be instantiated on initial reload.
        XCTAssertGreaterThan(ds.cellForRowCalls, 0)
        XCTAssertLessThan(ds.cellForRowCalls, 40)
        XCTAssertLessThan(table.visibleCells.count, 40)
        XCTAssertLessThan(table.subviews.count, 100)

        // Geometry pass must compute exact contentSize and rectForRow for ALL rows, including row 4,999.
        XCTAssertEqual(table.contentSize.width, 393, accuracy: 0.01)
        XCTAssertEqual(table.contentSize.height, 5_000 * 44, accuracy: 0.01)
        let lastRect = table.rectForRow(at: IndexPath(row: 4_999, section: 0))
        XCTAssertEqual(lastRect, CGRect(x: 0, y: 4_999 * 44, width: 393, height: 44))

        // Offscreen row 4,999 is not mounted at offset 0; row 0 is mounted.
        XCTAssertNotNil(table.cellForRow(at: IndexPath(row: 0, section: 0)))
        XCTAssertNil(table.cellForRow(at: IndexPath(row: 4_999, section: 0)))

        // Scroll far down so previous cells exit the viewport and get recycled into the reuse pool.
        let initialUniqueCount = ds.uniqueCellIDs.count
        table.contentOffset = CGPoint(x: 0, y: 4_400) // row 100 at top
        XCTAssertNil(table.cellForRow(at: IndexPath(row: 0, section: 0)))
        let row100Cell = table.cellForRow(at: IndexPath(row: 100, section: 0))
        XCTAssertNotNil(row100Cell)
        XCTAssertEqual(row100Cell?.textLabel?.text, "S0-R100")
        XCTAssertEqual(row100Cell?.frame, CGRect(x: 0, y: 4_400, width: 393, height: 44))
        XCTAssertEqual(table.indexPath(for: row100Cell!), IndexPath(row: 100, section: 0))

        // Scroll multiple full viewports to confirm reuse pool keeps unique allocations bounded.
        for page in 2...8 {
            table.contentOffset = CGPoint(x: 0, y: CGFloat(page) * 2_200)
        }
        XCTAssertLessThanOrEqual(
            ds.uniqueCellIDs.count,
            initialUniqueCount + 8,
            "Scrolling across pages must reuse cells from _reusePool rather than allocating new cells"
        )
        XCTAssertLessThan(table.subviews.count, 100)

        // scrollToRow to the very end materializes row 4,999 and supports triggerRowTap.
        let lastIP = IndexPath(row: 4_999, section: 0)
        table.scrollToRow(at: lastIP, at: .bottom, animated: false)
        let lastCell = table.cellForRow(at: lastIP)
        XCTAssertNotNil(lastCell)
        XCTAssertEqual(lastCell?.textLabel?.text, "S0-R4999")

        table.triggerRowTap(at: lastIP)
        XCTAssertEqual(ds.selectedIndexPaths, [lastIP])
        XCTAssertEqual(table.indexPathForSelectedRow, lastIP)
        XCTAssertEqual(lastCell?.isSelected, true)

        // Recycled cell must not accumulate duplicate tap recognizers.
        XCTAssertEqual(lastCell?.gestureRecognizers?.count, 1)
    }

    func testStylesHeadersFootersAndInsetGroupedCardVirtualization() {
        for style in [UITableView.Style.plain, .grouped, .insetGrouped] {
            let table = UITableView(frame: CGRect(x: 0, y: 0, width: 393, height: 400), style: style)
            table.rowHeight = 44
            table.register(UITableViewCell.self, forCellReuseIdentifier: "Cell")

            let ds = TrackingDataSource(
                sectionRowCounts: [40, 40],
                headers: ["Section A", "Section B"],
                footers: ["Footer A", "Footer B"]
            )
            table.dataSource = ds
            table.tableDelegate = ds
            table.reloadData()

            XCTAssertEqual(table.numberOfSections, 2)
            XCTAssertEqual(table.numberOfRows(inSection: 0), 40)
            XCTAssertEqual(table.numberOfRows(inSection: 1), 40)
            XCTAssertLessThan(ds.cellForRowCalls, 30, "Style \(style) should virtualize rows")

            let sec0Rect = table.rect(forSection: 0)
            let sec1Rect = table.rect(forSection: 1)
            XCTAssertGreaterThan(sec0Rect.height, 40 * 44)
            XCTAssertGreaterThanOrEqual(sec1Rect.minY, sec0Rect.maxY)

            let expectedX: CGFloat = (style == .insetGrouped) ? 16 : 0
            let expectedW: CGFloat = (style == .insetGrouped) ? (393 - 32) : 393
            let s1r0Rect = table.rectForRow(at: IndexPath(row: 0, section: 1))
            XCTAssertEqual(s1r0Rect.origin.x, expectedX, accuracy: 0.01)
            XCTAssertEqual(s1r0Rect.width, expectedW, accuracy: 0.01)

            // Scroll into Section 1 and verify cell mounting, geometry, and tap selection.
            table.scrollToRow(at: IndexPath(row: 10, section: 1), at: .top, animated: false)
            let targetIP = IndexPath(row: 10, section: 1)
            let cell = table.cellForRow(at: targetIP)
            XCTAssertNotNil(cell, "Style \(style) must mount row after scrollToRow")
            XCTAssertEqual(cell?.textLabel?.text, "S1-R10")
            XCTAssertNil(table.cellForRow(at: IndexPath(row: 0, section: 0)))

            if style == .insetGrouped {
                // Cell should be parented inside the section card container with x == 0.
                XCTAssertTrue(cell?.superview !== table)
                XCTAssertEqual(cell?.frame.origin.x ?? -1, 0, accuracy: 0.01)
            } else {
                XCTAssertTrue(cell?.superview === table)
            }

            table.triggerRowTap(at: targetIP)
            XCTAssertEqual(ds.selectedIndexPaths.last, targetIP)
        }
    }

    func testUnframedZeroHeightTableMaterializesAllRowsForParity() {
        let table = UITableView()
        table.rowHeight = 44
        table.register(UITableViewCell.self, forCellReuseIdentifier: "Cell")

        let ds = TrackingDataSource(sectionRowCounts: [25])
        table.dataSource = ds
        table.reloadData()

        XCTAssertEqual(ds.cellForRowCalls, 25)
        XCTAssertEqual(table.visibleCells.count, 25)
        XCTAssertNotNil(table.cellForRow(at: IndexPath(row: 24, section: 0)))
    }
}
