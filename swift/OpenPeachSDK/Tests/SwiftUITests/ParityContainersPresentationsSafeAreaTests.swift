import XCTest
@testable import CoreGraphics
@testable import QuartzCore
@testable import UIKit
@testable import SwiftUI

@MainActor
final class ParityContainersPresentationsSafeAreaTests: XCTestCase {
    private func findAllSubviews<T: UIView>(ofType type: T.Type, in root: UIView) -> [T] {
        var result: [T] = []
        if let match = root as? T {
            result.append(match)
        }
        for sub in root.subviews {
            result.append(contentsOf: findAllSubviews(ofType: type, in: sub))
        }
        return result
    }

    // MARK: - List / Form Styles & listRowInsets

    func testListStylesAlterTableStyleCornerRadiusSeparatorsAndBackground() {
        func renderList<S: ListStyle>(_ style: S) -> UITableView {
            let view = List {
                Section("General") {
                    Text("Wi-Fi")
                    Text("Bluetooth")
                }
            }
            .listStyle(style)
            let host = UIHostingController(rootView: view)
            host.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
            host.view.layoutIfNeeded()
            guard let tv = findAllSubviews(ofType: UITableView.self, in: host.view).first else {
                XCTFail("Expected UITableView for style \(style)")
                return UITableView(frame: .zero, style: .plain)
            }
            return tv
        }

        let insetGrouped = renderList(.insetGrouped)
        XCTAssertEqual(insetGrouped.style, .insetGrouped)
        XCTAssertEqual(insetGrouped.sectionCardCornerRadius, 26)
        XCTAssertEqual(insetGrouped.backgroundColor, .systemGroupedBackground)
        XCTAssertEqual(insetGrouped.separatorStyle, .singleLine)
        XCTAssertEqual(insetGrouped.separatorInset.left, 20)

        let plain = renderList(.plain)
        XCTAssertEqual(plain.style, .plain)
        XCTAssertEqual(plain.sectionCardCornerRadius, 0)
        XCTAssertEqual(plain.backgroundColor, .systemBackground)
        XCTAssertEqual(plain.separatorStyle, .singleLine)
        XCTAssertEqual(plain.separatorInset.left, 16)

        let grouped = renderList(.grouped)
        XCTAssertEqual(grouped.style, .grouped)
        XCTAssertEqual(grouped.sectionCardCornerRadius, 0)
        XCTAssertEqual(grouped.backgroundColor, .systemGroupedBackground)
        XCTAssertEqual(grouped.separatorStyle, .singleLine)

        let sidebar = renderList(.sidebar)
        XCTAssertEqual(sidebar.style, .insetGrouped)
        XCTAssertEqual(sidebar.sectionCardCornerRadius, 12)
        XCTAssertEqual(sidebar.backgroundColor, .secondarySystemBackground)
        XCTAssertEqual(sidebar.separatorStyle, .none)
    }

    func testListRowInsetsAltersCellHeightAndHorizontalOrigin() {
        let view = List {
            Section("Custom Insets") {
                Text("Compact")
                    .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
                Text("Spacious")
                    .listRowInsets(EdgeInsets(top: 18, leading: 28, bottom: 18, trailing: 28))
            }
        }
        .listStyle(.insetGrouped)

        let host = UIHostingController(rootView: view)
        host.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.view.layoutIfNeeded()

        let cells = findAllSubviews(ofType: UITableViewCell.self, in: host.view)
        XCTAssertEqual(cells.count, 2)
        let compactCell = cells[0]
        let spaciousCell = cells[1]
        XCTAssertGreaterThan(spaciousCell.frame.height, compactCell.frame.height + 5)

        let compactLabel = findAllSubviews(ofType: UILabel.self, in: compactCell).first { $0.text == "Compact" }
        let spaciousLabel = findAllSubviews(ofType: UILabel.self, in: spaciousCell).first { $0.text == "Spacious" }
        XCTAssertNotNil(compactLabel)
        XCTAssertNotNil(spaciousLabel)
        XCTAssertEqual(compactLabel!.frame.origin.x, 16, accuracy: 0.5)
        XCTAssertEqual(spaciousLabel!.frame.origin.x, 28, accuracy: 0.5)
    }

    // MARK: - Sheet (isPresented & item) + FullScreenCover

    func testSheetUsesIOS272ContinuousSquircleAndItemPresentationDismisses() {
        struct SheetItem: Identifiable {
            let id: String
            let title: String
        }

        final class Box {
            var item: SheetItem? = SheetItem(id: "a", title: "Inspector Item")
            var dismissCount: Int = 0
        }
        let box = Box()

        struct HostView: View {
            let box: Box
            var body: some View {
                Text("Base")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .sheet(
                        item: Binding(get: { box.item }, set: { box.item = $0 }),
                        onDismiss: { box.dismissCount += 1 }
                    ) { item in
                        Text(item.title)
                            .presentationDetents([.medium])
                            .presentationDragIndicator(.visible)
                    }
            }
        }

        let host = UIHostingController(rootView: HostView(box: box))
        host.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.view.layoutIfNeeded()

        let labels = findAllSubviews(ofType: UILabel.self, in: host.view).compactMap(\.text)
        XCTAssertTrue(labels.contains("Inspector Item"))

        let itemLabel = findAllSubviews(ofType: UILabel.self, in: host.view).first { $0.text == "Inspector Item" }!
        var wrapper: UIView? = itemLabel.superview
        while let current = wrapper, current.layer.cornerRadius != 34 && current.layer.cornerRadius != 28 {
            wrapper = current.superview
        }
        XCTAssertNotNil(wrapper, "Expected iOS 27.2 continuous cornerRadius sheet top clip wrapper")
        XCTAssertEqual(wrapper?.layer.cornerCurve, .continuous)
        XCTAssertEqual(wrapper?.layer.maskedCorners, [.layerMinXMinYCorner, .layerMaxXMinYCorner])

        let dimming = findAllSubviews(ofType: _OpenPeachInteractiveView.self, in: host.view)
            .first { $0.bounds.size == CGSize(width: 402, height: 874) }
        XCTAssertNotNil(dimming)
        dimming?.triggerTap()
        XCTAssertNil(box.item)
        XCTAssertEqual(box.dismissCount, 1)

        host.hostingView.renderNow()
        let labelsAfter = findAllSubviews(ofType: UILabel.self, in: host.view).compactMap(\.text)
        XCTAssertFalse(labelsAfter.contains("Inspector Item"))
    }

    func testFullScreenCoverPresentsFullBoundsAndDismisses() {
        final class Box {
            var presented = true
            var dismissed = false
        }
        let box = Box()

        struct CoverContent: View {
            let onClose: @MainActor @Sendable () -> Void
            var body: some View {
                Button("Close Cover", action: onClose)
            }
        }

        struct HostView: View {
            let box: Box
            var body: some View {
                Text("Underlying")
                    .fullScreenCover(
                        isPresented: Binding(get: { box.presented }, set: { box.presented = $0 }),
                        onDismiss: { box.dismissed = true }
                    ) {
                        CoverContent {
                            box.presented = false
                        }
                    }
            }
        }

        let host = UIHostingController(rootView: HostView(box: box))
        host.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.view.layoutIfNeeded()

        let coverWrapper = host.view.subviews.last
        XCTAssertEqual(coverWrapper?.frame, CGRect(x: 0, y: 0, width: 402, height: 874))
        XCTAssertEqual(coverWrapper?.layer.cornerRadius, 0)

        let closeLabel = findAllSubviews(ofType: UILabel.self, in: host.view).first { $0.text == "Close Cover" }
        XCTAssertNotNil(closeLabel)
        var btnView: UIView? = closeLabel?.superview
        while let current = btnView, !(current is _OpenPeachInteractiveView) {
            btnView = current.superview
        }
        guard let closeBtn = btnView as? _OpenPeachInteractiveView else {
            return XCTFail("Expected _OpenPeachInteractiveView for Close Cover button")
        }
        closeBtn.triggerTap()
        XCTAssertFalse(box.presented)
        host.hostingView.renderNow()
        let labelsAfter = findAllSubviews(ofType: UILabel.self, in: host.view).compactMap(\.text)
        XCTAssertFalse(labelsAfter.contains("Close Cover"))
    }

    // MARK: - Alert & ConfirmationDialog

    func testAlertRendersTitleMessageButtonsAndDismissesOnTap() {
        final class Box {
            var isPresented = true
            var deleted = false
        }
        let box = Box()

        struct AlertHost: View {
            let box: Box
            var body: some View {
                Text("Main Screen")
                    .alert(
                        "Delete Item?",
                        isPresented: Binding(get: { box.isPresented }, set: { box.isPresented = $0 })
                    ) {
                        Button("Cancel", role: .cancel) {}
                        Button("Delete", role: .destructive) {
                            box.deleted = true
                        }
                    } message: {
                        Text("This action cannot be undone.")
                    }
            }
        }

        let host = UIHostingController(rootView: AlertHost(box: box))
        host.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.view.layoutIfNeeded()

        let labels = findAllSubviews(ofType: UILabel.self, in: host.view)
        let texts = labels.compactMap(\.text)
        XCTAssertTrue(texts.contains("Delete Item?"))
        XCTAssertTrue(texts.contains("This action cannot be undone."))
        XCTAssertTrue(texts.contains("Cancel"))
        XCTAssertTrue(texts.contains("Delete"))

        let titleLabel = labels.first { $0.text == "Delete Item?" }!
        let card = titleLabel.superview!
        XCTAssertEqual(card.frame.width, 270, accuracy: 0.5)
        XCTAssertEqual(card.layer.cornerRadius, 14)
        XCTAssertEqual(card.layer.cornerCurve, .continuous)

        let deleteLabel = labels.first { $0.text == "Delete" }!
        XCTAssertEqual(deleteLabel.textColor, .systemRed)
        guard let deleteButton = deleteLabel.superview as? _OpenPeachInteractiveView else {
            return XCTFail("Expected _OpenPeachInteractiveView for Delete alert button")
        }
        deleteButton.triggerTap()
        XCTAssertTrue(box.deleted)
        XCTAssertFalse(box.isPresented)

        host.hostingView.renderNow()
        let textsAfter = findAllSubviews(ofType: UILabel.self, in: host.view).compactMap(\.text)
        XCTAssertFalse(textsAfter.contains("Delete Item?"))
    }

    func testConfirmationDialogRendersAndDismissesOnActionTap() {
        final class Box {
            var isPresented = true
            var archived = false
        }
        let box = Box()

        struct DialogHost: View {
            let box: Box
            var body: some View {
                Text("Main")
                    .confirmationDialog(
                        "Manage Thread",
                        isPresented: Binding(get: { box.isPresented }, set: { box.isPresented = $0 }),
                        titleVisibility: .visible
                    ) {
                        Button("Archive") { box.archived = true }
                        Button("Cancel", role: .cancel) {}
                    }
            }
        }

        let host = UIHostingController(rootView: DialogHost(box: box))
        host.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.view.layoutIfNeeded()

        let labels = findAllSubviews(ofType: UILabel.self, in: host.view)
        let archiveLabel = labels.first { $0.text == "Archive" }
        XCTAssertNotNil(archiveLabel)
        guard let archiveBtn = archiveLabel?.superview as? _OpenPeachInteractiveView else {
            return XCTFail("Expected _OpenPeachInteractiveView for Archive dialog button")
        }
        archiveBtn.triggerTap()
        XCTAssertTrue(box.archived)
        XCTAssertFalse(box.isPresented)
    }

    // MARK: - GeometryProxy.safeAreaInsets, ignoresSafeArea, safeAreaInset

    func testGeometryProxyReportsIPhone17ProSafeAreaInsetsAndIgnoresSafeAreaZerosThem() {
        final class Capture {
            var standardTop: CGFloat = -1
            var standardBottom: CGFloat = -1
            var standardLeading: CGFloat = -1
            var standardTrailing: CGFloat = -1
            var ignoredTop: CGFloat = -1
            var ignoredBottom: CGFloat = -1
            var ignoredLeading: CGFloat = -1
            var ignoredTrailing: CGFloat = -1
        }
        let capture = Capture()

        let standardView = GeometryReader { proxy -> Text in
            capture.standardTop = proxy.safeAreaInsets.top
            capture.standardBottom = proxy.safeAreaInsets.bottom
            capture.standardLeading = proxy.safeAreaInsets.leading
            capture.standardTrailing = proxy.safeAreaInsets.trailing
            return Text("top:\(Int(proxy.safeAreaInsets.top)) bottom:\(Int(proxy.safeAreaInsets.bottom))")
        }
        let hostStandard = UIHostingController(rootView: standardView)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = hostStandard
        window.makeKeyAndVisible()
        hostStandard.view.frame = window.bounds
        hostStandard.view.layoutIfNeeded()

        XCTAssertEqual(capture.standardTop, 62, accuracy: 0.5)
        XCTAssertEqual(capture.standardBottom, 34, accuracy: 0.5)
        XCTAssertEqual(capture.standardLeading, 0, accuracy: 0.5)
        XCTAssertEqual(capture.standardTrailing, 0, accuracy: 0.5)

        let ignoredView = GeometryReader { proxy -> Text in
            capture.ignoredTop = proxy.safeAreaInsets.top
            capture.ignoredBottom = proxy.safeAreaInsets.bottom
            capture.ignoredLeading = proxy.safeAreaInsets.leading
            capture.ignoredTrailing = proxy.safeAreaInsets.trailing
            return Text("FullBleed")
        }
        .ignoresSafeArea(.all)

        let hostIgnored = UIHostingController(rootView: ignoredView)
        hostIgnored.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        hostIgnored.view.layoutIfNeeded()

        XCTAssertEqual(capture.ignoredTop, 0, accuracy: 0.5)
        XCTAssertEqual(capture.ignoredBottom, 0, accuracy: 0.5)
        XCTAssertEqual(capture.ignoredLeading, 0, accuracy: 0.5)
        XCTAssertEqual(capture.ignoredTrailing, 0, accuracy: 0.5)
        let rootChild = hostIgnored.view.subviews.first!
        XCTAssertEqual(rootChild.frame.origin, .zero)
        XCTAssertLessThanOrEqual(rootChild.frame.maxX, 402 + 0.5)
        XCTAssertLessThanOrEqual(rootChild.frame.maxY, 874 + 0.5)
    }

    func testSafeAreaInsetPinsBarsAndOffsetsScrollViewContent() {
        let view = ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Row 1")
                Text("Row 2")
            }
        }
        .safeAreaInset(edge: .top) {
            Text("Pinned Top Bar")
                .padding(.vertical, 10)
        }
        .safeAreaInset(edge: .bottom) {
            Text("Pinned Bottom Bar")
                .padding(.vertical, 12)
        }

        let host = UIHostingController(rootView: view)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()

        let labels = findAllSubviews(ofType: UILabel.self, in: host.view)
        XCTAssertTrue(labels.contains { $0.text == "Pinned Top Bar" })
        XCTAssertTrue(labels.contains { $0.text == "Pinned Bottom Bar" })

        guard let scrollView = findAllSubviews(ofType: UIScrollView.self, in: host.view).first else {
            return XCTFail("Expected UIScrollView")
        }
        let scrollContent = scrollView.subviews.first!
        XCTAssertGreaterThan(scrollContent.frame.origin.y, 62, "ScrollView content should begin below safe top + pinned top bar")
        XCTAssertGreaterThan(scrollView.contentSize.height, scrollContent.frame.height + 62 + 34)
    }
}
