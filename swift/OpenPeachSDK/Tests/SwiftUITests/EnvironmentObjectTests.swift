import Combine
import CoreGraphics
import Foundation
import QuartzCore
@testable import SwiftUI
import UIKit
import XCTest

// MARK: - Test Models & Views

private final class AppSessionModel: ObservableObject {
    @Published var title: String
    @Published var count: Int

    init(title: String = "Initial", count: Int = 1) {
        self.title = title
        self.count = count
    }
}

private final class UninjectedModel: ObservableObject {
    @Published var value: String = "missing"
}

private struct SessionItem: Identifiable {
    let id: String
    let label: String
}

private struct DeepChildView: View {
    @EnvironmentObject var session: AppSessionModel

    var body: some View {
        Text("Deep: \(session.title) #\(session.count)")
    }
}

private struct ForEachRowView: View {
    let item: SessionItem
    @EnvironmentObject var session: AppSessionModel

    var body: some View {
        Text("\(item.label): \(session.count)")
    }
}

private struct NestedAndForEachRootView: View {
    let items: [SessionItem]

    var body: some View {
        VStack(spacing: 4) {
            HStack {
                Group {
                    DeepChildView()
                }
            }
            ForEach(items) { item in
                ForEachRowView(item: item)
            }
        }
    }
}

private final class SheetPresentationModel: ObservableObject {
    @Published var isPresented: Bool = false
}

private struct SheetContentView: View {
    @EnvironmentObject var session: AppSessionModel

    var body: some View {
        VStack {
            Text("Sheet: \(session.title) (\(session.count))")
        }
    }
}

private struct SheetHostRootView: View {
    @ObservedObject var presentation: SheetPresentationModel

    var body: some View {
        let binding = Binding<Bool>(
            get: { presentation.isPresented },
            set: { presentation.isPresented = $0 }
        )
        return VStack {
            DeepChildView()
        }
        .sheet(isPresented: binding) {
            SheetContentView()
        }
    }
}

private struct PushedDetailView: View {
    @EnvironmentObject var session: AppSessionModel

    var body: some View {
        Text("Pushed: \(session.title) [\(session.count)]")
    }
}

private struct NavHostRootView: View {
    var body: some View {
        NavigationStack {
            NavigationLink("Go Detail") {
                PushedDetailView()
            }
        }
    }
}

private struct MissingEnvObjectSafeProbeView: View {
    @EnvironmentObject var missing: UninjectedModel
    let onError: (_EnvironmentObjectMissingError) -> Void

    var body: some View {
        do {
            let resolved = try _missing._resolveOrThrow()
            return Text("Unexpected: \(resolved.value)")
        } catch let err as _EnvironmentObjectMissingError {
            onError(err)
            return Text("DiagnosticCaptured")
        } catch {
            return Text("OtherError")
        }
    }
}

// MARK: - Helpers

@MainActor
private func collectLabels(in view: UIView) -> [UILabel] {
    var result: [UILabel] = []
    if let label = view as? UILabel {
        result.append(label)
    }
    for sub in view.subviews {
        result.append(contentsOf: collectLabels(in: sub))
    }
    return result
}

@MainActor
private func findFirstNavigationController(in view: UIView) -> UINavigationController? {
    for sub in view.subviews {
        if let nav = findFirstNavigationController(in: sub) {
            return nav
        }
    }
    return nil
}

@MainActor
private func findFirstInteractiveView(in view: UIView) -> _OpenPeachInteractiveView? {
    if let interactive = view as? _OpenPeachInteractiveView {
        return interactive
    }
    for sub in view.subviews {
        if let found = findFirstInteractiveView(in: sub) {
            return found
        }
    }
    return nil
}

// MARK: - EnvironmentObjectTests

@MainActor
final class EnvironmentObjectTests: XCTestCase {

    override func setUp() {
        super.setUp()
        _EnvironmentObjectDiagnostics.shared.reset()
        CATransaction.flush()
    }

    func testEnvironmentObjectPropagatesThroughNestedContainersAndForEach() {
        let session = AppSessionModel(title: "Alpha", count: 3)
        let items = [
            SessionItem(id: "r1", label: "Row1"),
            SessionItem(id: "r2", label: "Row2"),
        ]

        let host = _UIHostingView(
            rootView: NestedAndForEachRootView(items: items).environmentObject(session)
        )
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 320)
        host.renderNow(flush: true)

        XCTAssertEqual(
            collectLabels(in: host).compactMap(\.text),
            ["Deep: Alpha #3", "Row1: 3", "Row2: 3"]
        )

        // Mutate @Published properties and verify reactive propagation through nested containers and ForEach.
        session.title = "Beta"
        session.count = 9
        host.layoutIfNeeded()

        XCTAssertEqual(
            collectLabels(in: host).compactMap(\.text),
            ["Deep: Beta #9", "Row1: 9", "Row2: 9"]
        )
    }

    func testEnvironmentObjectPropagatesIntoModalSheetAndUpdatesReactively() {
        let session = AppSessionModel(title: "ModalInit", count: 1)
        let presentation = SheetPresentationModel()

        let host = _UIHostingView(
            rootView: SheetHostRootView(presentation: presentation).environmentObject(session)
        )
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        host.renderNow(flush: true)

        XCTAssertEqual(collectLabels(in: host).compactMap(\.text), ["Deep: ModalInit #1"])

        // Present modal sheet
        presentation.isPresented = true
        host.layoutIfNeeded()

        XCTAssertEqual(
            collectLabels(in: host).compactMap(\.text),
            ["Deep: ModalInit #1", "Sheet: ModalInit (1)"]
        )

        // Mutate @EnvironmentObject while sheet is presented -> both base and sheet update reactively.
        session.title = "LiveSheet"
        session.count = 42
        host.layoutIfNeeded()

        XCTAssertEqual(
            collectLabels(in: host).compactMap(\.text),
            ["Deep: LiveSheet #42", "Sheet: LiveSheet (42)"]
        )
    }

    func testEnvironmentObjectPropagatesIntoNavigationPush() {
        let session = AppSessionModel(title: "NavRoot", count: 5)
        let host = _UIHostingView(
            rootView: NavHostRootView().environmentObject(session)
        )
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        host.renderNow(flush: true)

        guard let interactive = findFirstInteractiveView(in: host) else {
            XCTFail("Expected NavigationLink interactive view to be rendered")
            return
        }

        // Trigger NavigationLink tap to push UIHostingController<PushedDetailView>
        interactive.triggerTap()

        // Locate the pushed UIHostingController<PushedDetailView> inside the hosted navigation container
        var pushedHostView: _UIHostingView<PushedDetailView>? = nil
        func locatePushedHost(in view: UIView) {
            if let hv = view as? _UIHostingView<PushedDetailView> {
                pushedHostView = hv
                return
            }
            for sub in view.subviews {
                locatePushedHost(in: sub)
                if pushedHostView != nil { return }
            }
        }
        locatePushedHost(in: host)

        guard let pushed = pushedHostView else {
            XCTFail("Expected pushed _UIHostingView<PushedDetailView> after NavigationLink tap")
            return
        }

        pushed.renderNow(flush: true)
        XCTAssertEqual(
            collectLabels(in: pushed).compactMap(\.text),
            ["Pushed: NavRoot [5]"]
        )

        // Mutate @EnvironmentObject after push -> pushed destination updates reactively.
        session.title = "NavUpdated"
        session.count = 77
        pushed.layoutIfNeeded()

        XCTAssertEqual(
            collectLabels(in: pushed).compactMap(\.text),
            ["Pushed: NavUpdated [77]"]
        )
    }

    func testMissingEnvironmentObjectReportsDiagnosticError() {
        var capturedError: _EnvironmentObjectMissingError? = nil

        let host = _UIHostingView(
            rootView: MissingEnvObjectSafeProbeView { err in
                capturedError = err
            }
        )
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 120)
        host.renderNow(flush: true)

        XCTAssertNotNil(capturedError, "Accessing a missing @EnvironmentObject must report a structured diagnostic error")
        XCTAssertEqual(capturedError?.typeName, "UninjectedModel")
        XCTAssertTrue(
            capturedError?.message.contains("UninjectedModel") == true,
            "Diagnostic message must identify the missing ObservableObject type"
        )
        XCTAssertTrue(
            capturedError?.message.contains("environmentObject(_:)") == true,
            "Diagnostic message must explain missing View.environmentObject(_:) ancestor"
        )
        XCTAssertEqual(_EnvironmentObjectDiagnostics.shared.lastError?.typeName, "UninjectedModel")

        // Also verify direct unbound EnvironmentObject._resolveOrThrow() fails diagnostically (no silent null corruption).
        let unbound = EnvironmentObject<UninjectedModel>()
        XCTAssertThrowsError(try unbound._resolveOrThrow()) { err in
            guard let missingErr = err as? _EnvironmentObjectMissingError else {
                XCTFail("Expected _EnvironmentObjectMissingError, got \(err)")
                return
            }
            XCTAssertEqual(missingErr.typeName, "UninjectedModel")
        }
    }
}
