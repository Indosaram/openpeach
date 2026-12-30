import AVKit
import Charts
import CoreBluetooth
import CoreLocation
import CoreMotion
import Foundation
import LocalAuthentication
import MapKit
import OpenPeachCommit
import PhotosUI
import SwiftData
import XCTest
@testable import CoreGraphics
@testable import OpenPeachFoundation
@testable import QuartzCore
@testable import SwiftUI
@testable import UIKit

// MARK: - Host Import Mock Harness for Binary Commit Verification

private final class SwiftUITestHostState: @unchecked Sendable {
    static let shared = SwiftUITestHostState()
    var hostTable = op_host_imports_t()
    var commits: [[UInt8]] = []

    func reset() {
        commits.removeAll()
    }
}

private func swiftUIHostCommit(_ bytes: UnsafePointer<UInt8>?, _ length: UInt32) -> Int32 {
    if let bytes, length > 0 {
        SwiftUITestHostState.shared.commits.append(
            Array(UnsafeBufferPointer(start: bytes, count: Int(length)))
        )
    }
    return Int32(OP_STATUS_OK)
}

private func readU32LE(_ bytes: [UInt8], at offset: Int) -> UInt32 {
    UInt32(bytes[offset])
        | (UInt32(bytes[offset + 1]) << 8)
        | (UInt32(bytes[offset + 2]) << 16)
        | (UInt32(bytes[offset + 3]) << 24)
}

private func readU16LE(_ bytes: [UInt8], at offset: Int) -> UInt16 {
    UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
}

private struct BinaryCommitSummary {
    var magic: UInt32
    var opCount: UInt32
    var createdKinds: [UInt32] = []
    var hasTextContent: Bool = false
    var hasShapeContent: Bool = false
}

private func summarizeBinaryCommit(_ bytes: [UInt8]) -> BinaryCommitSummary {
    let magic = readU32LE(bytes, at: Int(OP_COMMIT_HEADER_OFFSET_MAGIC))
    let headerSize = Int(readU32LE(bytes, at: Int(OP_COMMIT_HEADER_OFFSET_HEADER_SIZE)))
    let opCount = readU32LE(bytes, at: Int(OP_COMMIT_HEADER_OFFSET_OP_COUNT))
    var summary = BinaryCommitSummary(magic: magic, opCount: opCount)

    var cursor = headerSize
    for _ in 0..<opCount {
        guard cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE) <= bytes.count else { break }
        let opcode = Int32(readU16LE(bytes, at: cursor + Int(OP_COMMIT_RECORD_OFFSET_OPCODE)))
        let recLen = Int(readU32LE(bytes, at: cursor + Int(OP_COMMIT_RECORD_OFFSET_LENGTH)))
        let payload = cursor + Int(OP_COMMIT_RECORD_HEADER_SIZE)

        if opcode == OP_CODE_CREATE, payload + 8 <= bytes.count {
            let kind = readU32LE(bytes, at: payload + 4)
            summary.createdKinds.append(kind)
        } else if opcode == OP_CODE_SET_CONTENT, payload + 8 <= bytes.count {
            let contentKind = readU32LE(bytes, at: payload + 4)
            if contentKind == UInt32(OP_CONTENT_TEXT) {
                summary.hasTextContent = true
            } else if contentKind == UInt32(OP_CONTENT_PATH) {
                summary.hasShapeContent = true
            }
        }
        cursor += recLen
    }
    return summary
}

// MARK: - Helpers to Walk UIView Trees

@MainActor
private func findAllSubviews<T: UIView>(ofType type: T.Type, in root: UIView) -> [T] {
    var found: [T] = []
    if let match = root as? T {
        found.append(match)
    }
    for sub in root.subviews {
        found.append(contentsOf: findAllSubviews(ofType: type, in: sub))
    }
    return found
}

// MARK: - SwiftUI + UIKit Phase 2 Test Suite

@MainActor
final class SwiftUITests: XCTestCase {
    override func setUp() {
        super.setUp()
        SwiftUITestHostState.shared.reset()
        SwiftUITestHostState.shared.hostTable = op_host_imports_t()
        SwiftUITestHostState.shared.hostTable.commit = swiftUIHostCommit
        withUnsafePointer(to: &SwiftUITestHostState.shared.hostTable) { op_host_set_imports($0) }
        CATransaction.flush()
        SwiftUITestHostState.shared.reset()
    }

    // MARK: 1. UINavigationController & UINavigationBar

    func testNavigationControllerPushPopAndBarItems() {
        let rootVC = UIViewController()
        rootVC.title = "Home"

        var addTapped = false
        rootVC.navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Add", style: .done) {
            addTapped = true
        }

        let nav = UINavigationController(rootViewController: rootVC)
        nav.navigationBar.prefersLargeTitles = true
        nav.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        nav.view.layoutIfNeeded()

        XCTAssertEqual(nav.viewControllers.count, 1)
        XCTAssertTrue(nav.topViewController === rootVC)
        XCTAssertEqual(nav.navigationBar.topItem?.title, "Home")
        XCTAssertTrue(nav.navigationBar.isDisplayingLargeTitle)
        XCTAssertEqual(nav.navigationBar.frame.height, UINavigationBar.largeTitleTotalHeight)
        XCTAssertTrue(nav.navigationBar.backButtonView.isHidden)
        XCTAssertEqual(nav.navigationBar.largeTitleLabel.text, "Home")

        // Trigger right bar button item
        rootVC.navigationItem.rightBarButtonItem?.performAction()
        XCTAssertTrue(addTapped)

        // Push detail controller with inline title
        let detailVC = UIViewController()
        detailVC.navigationItem.title = "Details"
        detailVC.navigationItem.largeTitleDisplayMode = .never
        nav.pushViewController(detailVC, animated: true)
        nav.view.layoutIfNeeded()

        XCTAssertEqual(nav.viewControllers.count, 2)
        XCTAssertTrue(nav.topViewController === detailVC)
        XCTAssertTrue(detailVC.navigationController === nav)
        XCTAssertFalse(nav.navigationBar.isDisplayingLargeTitle)
        XCTAssertEqual(nav.navigationBar.frame.height, UINavigationBar.standardHeight)
        XCTAssertEqual(nav.navigationBar.titleLabel.text, "Details")
        XCTAssertFalse(nav.navigationBar.backButtonView.isHidden)
        XCTAssertEqual(nav.navigationBar.backButtonLabel.text, "‹ Home")

        // Tap back button on navigation bar -> pops detailVC
        nav.navigationBar.triggerBackButton()
        nav.view.layoutIfNeeded()

        XCTAssertEqual(nav.viewControllers.count, 1)
        XCTAssertTrue(nav.topViewController === rootVC)
        XCTAssertTrue(nav.navigationBar.backButtonView.isHidden)
    }

    // MARK: 2. UITableView Layout, Sections & Selection

    private final class MockTableDataSource: UITableViewDataSource, UITableViewDelegate {
        let sections: [(header: String, rows: [String])]
        var selectedIndexPath: IndexPath?

        init(sections: [(header: String, rows: [String])]) {
            self.sections = sections
        }

        func numberOfSections(in tableView: UITableView) -> Int { sections.count }

        func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
            sections[section].rows.count
        }

        func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
            sections[section].header
        }

        func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
            let cell = tableView.dequeueReusableCell(withIdentifier: "Cell", for: indexPath)
            cell.textLabel?.text = sections[indexPath[0]].rows[indexPath.row]
            cell.accessoryType = .disclosureIndicator
            return cell
        }

        func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
            selectedIndexPath = indexPath
        }
    }

    func testTableViewSectionsInsetGroupedAndSelection() {
        let table = UITableView(frame: CGRect(x: 0, y: 0, width: 390, height: 600), style: .insetGrouped)
        table.register(UITableViewCell.self, forCellReuseIdentifier: "Cell")
        let ds = MockTableDataSource(sections: [
            (header: "General", rows: ["About", "Software Update"]),
            (header: "Display", rows: ["Brightness"]),
        ])
        table.dataSource = ds
        table.tableDelegate = ds
        table.reloadData()

        XCTAssertEqual(table.numberOfSections, 2)
        XCTAssertEqual(table.numberOfRows(inSection: 0), 2)
        XCTAssertEqual(table.numberOfRows(inSection: 1), 1)
        XCTAssertEqual(table.visibleCells.count, 3)

        let row00 = table.rectForRow(at: IndexPath(row: 0, section: 0))
        let row01 = table.rectForRow(at: IndexPath(row: 1, section: 0))
        let row10 = table.rectForRow(at: IndexPath(row: 0, section: 1))

        XCTAssertEqual(row00.origin.x, 16) // insetGrouped 16pt margin
        XCTAssertEqual(row00.width, 358)   // 390 - 32
        XCTAssertEqual(row01.origin.y, row00.maxY)
        XCTAssertGreaterThan(row10.origin.y, row01.maxY)
        XCTAssertGreaterThan(table.contentSize.height, row10.maxY - 1)

        table.triggerRowTap(at: IndexPath(row: 1, section: 0))
        XCTAssertEqual(ds.selectedIndexPath, IndexPath(row: 1, section: 0))
        XCTAssertEqual(table.indexPathForSelectedRow, IndexPath(row: 1, section: 0))
        XCTAssertEqual(table.cellForRow(at: IndexPath(row: 1, section: 0))?.isSelected, true)
    }

    // MARK: 3. UISwitch State & Layers

    func testSwitchStateAndLayers() {
        let sw = UISwitch()
        XCTAssertEqual(sw.frame.size, UISwitch.defaultSize)
        XCTAssertFalse(sw.isOn)
        XCTAssertEqual(sw.trackLayer.cornerRadius, UISwitch.defaultSize.height / 2)
        XCTAssertEqual(sw.thumbLayer.frame.origin.x, 2)

        var toggledValue: Bool?
        sw.onValueChanged = { control in
            toggledValue = control.isOn
        }
        sw.onTintColor = .systemBlue
        sw.toggle(animated: false)

        XCTAssertTrue(sw.isOn)
        XCTAssertEqual(toggledValue, true)
        XCTAssertGreaterThan(sw.thumbLayer.frame.origin.x, 18)
        XCTAssertEqual(sw.trackLayer.backgroundColor, UIColor.systemBlue.cgColor)
    }

    // MARK: 4. UIHostingController Binary CALayer Commits (Zero JSON)

    func testHostingControllerRendersStacksShapesListAndNavToBinaryCommits() {
        struct ShowcaseView: View {
            var body: some View {
                NavigationStack {
                    VStack(spacing: 12) {
                        HStack(spacing: 8) {
                            Text("OpenPeach")
                                .font(.headline)
                                .foregroundColor(.blue)
                            Spacer()
                            ZStack {
                                Circle()
                                    .fill(Color.green)
                                    .frame(width: 24, height: 24)
                                Text("✓")
                                    .foregroundColor(.white)
                            }
                        }
                        RoundedRectangle(cornerRadius: 10)
                            .stroke(Color.orange, lineWidth: 2)
                            .frame(width: 200, height: 40)
                        List {
                            Section("Items") {
                                Text("Row A")
                                Text("Row B")
                            }
                        }
                    }
                    .padding(16)
                    .navigationTitle("Showcase")
                }
            }
        }

        let hostVC = UIHostingController(rootView: ShowcaseView())
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = hostVC
        window.makeKeyAndVisible()
        hostVC.view.layoutIfNeeded()
        CATransaction.flush()

        // Verify UIKit views were created directly
        let labels = findAllSubviews(ofType: UILabel.self, in: hostVC.view)
        let texts = labels.compactMap(\.text)
        XCTAssertTrue(texts.contains("OpenPeach"))
        XCTAssertTrue(texts.contains("Row A"))
        XCTAssertTrue(texts.contains("Row B"))
        XCTAssertTrue(texts.contains("Showcase"))

        let tables = findAllSubviews(ofType: UITableView.self, in: hostVC.view)
        XCTAssertEqual(tables.count, 1)
        XCTAssertEqual(tables.first?.numberOfRows(inSection: 0), 2)

        let navBars = findAllSubviews(ofType: UINavigationBar.self, in: hostVC.view)
        XCTAssertEqual(navBars.count, 1)
        XCTAssertEqual(navBars.first?.topItem?.title, "Showcase")

        // Verify binary commit packet was flushed via OpenPeachCommit (NOT JSON!)
        XCTAssertFalse(SwiftUITestHostState.shared.commits.isEmpty)
        let combinedSummaries = SwiftUITestHostState.shared.commits.map(summarizeBinaryCommit)
        for s in combinedSummaries {
            XCTAssertEqual(s.magic, UInt32(OP_COMMIT_MAGIC))
            XCTAssertGreaterThan(s.opCount, 0)
        }
        XCTAssertTrue(combinedSummaries.contains { $0.hasTextContent })
        XCTAssertTrue(combinedSummaries.contains { $0.hasShapeContent })
        XCTAssertTrue(combinedSummaries.contains { $0.createdKinds.contains(UInt32(OP_KIND_SHAPE)) })
        XCTAssertTrue(combinedSummaries.contains { $0.createdKinds.contains(UInt32(OP_KIND_TEXT)) })

        // Confirm first byte is binary magic 'O','P','C','M', never JSON '{'
        XCTAssertNotEqual(SwiftUITestHostState.shared.commits.first?.first, UInt8(ascii: "{"))
    }

    // MARK: 5. @State Re-Render on Tap Mutation

    func testStateMutationInvalidatesLayoutAndRerendersOnTap() {
        struct CounterView: View {
            @State var count: Int = 0

            var body: some View {
                VStack(spacing: 10) {
                    Text("Count: \(count)")
                    Button("Increment") {
                        count += 1
                    }
                }
            }
        }

        let hostVC = UIHostingController(rootView: CounterView())
        hostVC.view.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        hostVC.view.layoutIfNeeded()
        CATransaction.flush()

        let initialLabels = findAllSubviews(ofType: UILabel.self, in: hostVC.view).compactMap(\.text)
        XCTAssertTrue(initialLabels.contains("Count: 0"))
        XCTAssertEqual(hostVC.hostingView.renderCount, 1)

        // Tap the Button -> mutates @State -> calls setNeedsLayout()
        let buttons = findAllSubviews(ofType: _OpenPeachInteractiveView.self, in: hostVC.view)
        XCTAssertEqual(buttons.count, 1)
        SwiftUITestHostState.shared.reset()

        buttons[0].triggerTap()
        XCTAssertTrue(hostVC.hostingView.layer.needsLayout())

        hostVC.view.layoutIfNeeded()
        CATransaction.flush()

        let updatedLabels = findAllSubviews(ofType: UILabel.self, in: hostVC.view).compactMap(\.text)
        XCTAssertTrue(updatedLabels.contains("Count: 1"))
        XCTAssertEqual(hostVC.hostingView.renderCount, 2)
        XCTAssertFalse(SwiftUITestHostState.shared.commits.isEmpty)
    }

    // MARK: 6. Ported 9 Apple Framework Shims Smoke Test

    func testPortedFrameworkShimsCompileAndRender() {
        // CoreLocation + MapKit
        let coord = CLLocationCoordinate2D(latitude: 37.7749, longitude: -122.4194)
        let region = MKCoordinateRegion(
            center: coord,
            span: MKCoordinateSpan(latitudeDelta: 0.05, longitudeDelta: 0.05)
        )
        let mapHost = UIHostingController(
            rootView: Map(initialPosition: .region(region)) {
                Annotation("SF", coordinate: coord) { Text("Pin") }
            }
        )
        mapHost.view.frame = CGRect(x: 0, y: 0, width: 300, height: 200)
        mapHost.view.layoutIfNeeded()
        XCTAssertTrue(findAllSubviews(ofType: UILabel.self, in: mapHost.view).compactMap(\.text).contains("SF"))

        // Charts
        let chartHost = UIHostingController(
            rootView: Chart {
                BarMark(x: .value("Day", "Mon"), y: .value("Sales", 42))
                    .foregroundStyle(.blue)
                BarMark(x: .value("Day", "Tue"), y: .value("Sales", 84))
                    .foregroundStyle(.green)
            }
            .frame(width: 240, height: 140)
        )
        chartHost.view.frame = CGRect(x: 0, y: 0, width: 240, height: 140)
        chartHost.view.layoutIfNeeded()
        let chartViews = findAllSubviews(ofType: _OpenPeachChartView.self, in: chartHost.view)
        XCTAssertEqual(chartViews.count, 1)
        XCTAssertEqual(chartViews.first?.marks.count, 2)

        // AVKit
        let player = AVPlayer(urlString: "https://example.com/video.mp4")
        XCTAssertEqual(player.status, .readyToPlay)
        player.play()
        XCTAssertTrue(player.isPlaying)
        player.pause()
        XCTAssertFalse(player.isPlaying)

        // PhotosUI
        PhotosPickerHostBridge.nativePickHandler = { _, _ in
            PhotosPickerHostResponse(
                canceled: false,
                items: [PhotosPickerItem(itemIdentifier: "p1", fileName: "cat.png")]
            )
        }
        let picked = PhotosPickerHostBridge.pick(matching: .images)
        XCTAssertFalse(picked.canceled)
        XCTAssertEqual(picked.items.first?.fileName, "cat.png")
        PhotosPickerHostBridge.nativePickHandler = nil

        // CoreMotion, CoreBluetooth, LocalAuthentication
        let motion = CMMotionManager()
        motion.startAccelerometerUpdates()
        XCTAssertNotNil(motion.accelerometerData)
        let uuid = CBUUID(string: "180D")
        XCTAssertEqual(uuid.uuidString, "180D")
        let la = LAContext()
        XCTAssertFalse(la.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil))

        // SwiftData
        final class Note: PersistentModel {
            var persistentModelID: PersistentIdentifier
            var modelContext: ModelContext?
            var title: String
            static var schemaMetadata: [SchemaPropertyMetadata] {
                [SchemaPropertyMetadata(name: "title", typeName: "String")]
            }
            init(title: String) {
                self.persistentModelID = PersistentIdentifier(entityName: "Note")
                self.title = title
            }
            required init(openPeachPersistentID: PersistentIdentifier, openPeachProperties dict: [String: Any]) {
                self.persistentModelID = openPeachPersistentID
                self.title = (dict["title"] as? String) ?? ""
            }
            func encodeModelProperties() -> [String: Any] { ["title": title] }
            func notifyModelPropertyChanged(_ propertyName: String) { _ = propertyName }
        }
        let container = ModelContainer(for: Note.self, configurations: ModelConfiguration(isStoredInMemoryOnly: true))
        container.mainContext.insert(Note(title: "Hello SwiftData"))
        let fetched = (try? container.mainContext.fetch(FetchDescriptor<Note>())) ?? []
        XCTAssertEqual(fetched.count, 1)
        XCTAssertEqual(fetched.first?.title, "Hello SwiftData")
    }

    @MainActor
    func testSwiftUIAppMainMountsWindowAndEmitsBinaryCommit() {
        struct SampleApp: App {
            var body: some Scene {
                WindowGroup {
                    VStack {
                        Text("OpenPeach SwiftUI Cutover")
                    }
                }
            }
        }

        SwiftUITestHostState.shared.reset()
        SampleApp.main()

        XCTAssertNotNil(_openPeachMountedSwiftUIWindow)
        XCTAssertFalse(SwiftUITestHostState.shared.commits.isEmpty)
        let summary = summarizeBinaryCommit(SwiftUITestHostState.shared.commits.last!)
        XCTAssertEqual(summary.magic, UInt32(OP_COMMIT_MAGIC))
        XCTAssertTrue(summary.hasTextContent)
    }

    // MARK: Sheet Presentation Detents

    func testSheetRestsAtSmallestDetentWithGrabberAndTapToDismiss() {
        struct SheetHost: View {
            @State var showing = true
            let detents: Set<PresentationDetent>?

            var body: some View {
                NavigationStack {
                    Text(showing ? "Presented" : "Dismissed")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .navigationTitle("Home")
                        .sheet(isPresented: $showing) {
                            if let detents {
                                Text("Sheet").presentationDetents(detents)
                            } else {
                                Text("Sheet")
                            }
                        }
                }
            }
        }

        func host(_ detents: Set<PresentationDetent>?) -> UIHostingController<SheetHost> {
            let hostVC = UIHostingController(rootView: SheetHost(detents: detents))
            hostVC.view.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
            hostVC.view.layoutIfNeeded()
            CATransaction.flush()
            return hostVC
        }

        func sheetFrame(in hostVC: UIHostingController<SheetHost>) -> CGRect? {
            let label = findAllSubviews(ofType: UILabel.self, in: hostVC.view).first { $0.text == "Sheet" }
            var view = label?.superview
            while let current = view, current.layer.cornerRadius != 34 && current.layer.cornerRadius != 38 { view = current.superview }
            return view?.frame
        }

        let medium = host([.medium, .large])
        XCTAssertEqual(sheetFrame(in: medium), CGRect(x: 8, y: 378, width: 374, height: 414))
        let grabbers = findAllSubviews(ofType: UIView.self, in: medium.view).filter { $0.bounds.size == CGSize(width: 57, height: 4) }
        XCTAssertEqual(grabbers.count, 1)

        let dimming = findAllSubviews(ofType: _OpenPeachInteractiveView.self, in: medium.view)
            .filter { $0.bounds.size == CGSize(width: 390, height: 800) }
        guard dimming.count == 1 else { return XCTFail("expected one dimming view, found \(dimming.count)") }
        XCTAssertTrue(medium.view.subviews.last === dimming[0].superview, "the sheet is drawn above the navigation stack")
        dimming[0].triggerTap()
        medium.view.layoutIfNeeded()
        CATransaction.flush()
        let texts = findAllSubviews(ofType: UILabel.self, in: medium.view).compactMap(\.text)
        XCTAssertTrue(texts.contains("Dismissed"))
        XCTAssertFalse(texts.contains("Sheet"))

        XCTAssertEqual(sheetFrame(in: host([.height(250)])), CGRect(x: 8, y: 528, width: 374, height: 264))

        let full = host(nil)
        // It starts at the top of the safe area, as in iOS 27.2 simulators (47 on an iPhone 12 Pro, 62 on an iPhone 17 Pro).
        let top = UIScreen.main.safeAreaInsets.top
        XCTAssertEqual(top, 62)
        XCTAssertEqual(sheetFrame(in: full), CGRect(x: 0, y: top, width: 390, height: 800 - top))
        XCTAssertTrue(findAllSubviews(ofType: UIView.self, in: full.view).allSatisfy { $0.bounds.size != CGSize(width: 57, height: 4) })
    }

    func testNestedSheetInsideDetentSheetIsPresentedOnce() {
        struct NestedSheetHost: View {
            @State var outer = true
            @State var inner = true

            var body: some View {
                Text("Root")
                    .sheet(isPresented: $outer) {
                        Text("Outer")
                            .presentationDetents([.medium, .large])
                            .sheet(isPresented: $inner) {
                                Text("Inner")
                                    .presentationDetents([.height(200)])
                            }
                    }
            }
        }

        let hostVC = UIHostingController(rootView: NestedSheetHost())
        hostVC.view.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        hostVC.view.layoutIfNeeded()
        CATransaction.flush()

        let innerLabels = findAllSubviews(ofType: UILabel.self, in: hostVC.view).filter { $0.text == "Inner" }
        XCTAssertEqual(innerLabels.count, 1, "nested sheet inside a detent sheet must not be duplicated by the detent probe pass")
    }
}
