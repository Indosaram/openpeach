import Foundation
import XCTest
@testable import OpenPeachKit

final class OpenPeachKitTests: XCTestCase {
    func testUIKitNavigationPushPopAndSceneIR() throws {
        let homeVC = UIViewController(title: "Home", testID: "home-screen")
        let label = UILabel(text: "Welcome to OpenPeach", fontSize: 22, testID: "home-title")
        let field = UITextField(placeholder: "Search items", testID: "search-input")
        var typedValue = ""
        field.onChangeText = { typedValue = $0 }
        field.setText("peaches")
        XCTAssertEqual(typedValue, "peaches")

        let table = UITableView(testID: "items-table")
        table.reloadData(items: ["Alpha", "Beta"]) { idx, item in
            UILabel(text: item, testID: "row-\(idx)")
        }

        var tapped = false
        let button = UIButton(title: "Open Details", testID: "open-details") {
            tapped = true
        }
        button.tap()
        XCTAssertTrue(tapped)

        homeVC.view.addSubview(label)
        homeVC.view.addSubview(field)
        homeVC.view.addSubview(table)
        homeVC.view.addSubview(button)

        let nav = UINavigationController(rootViewController: homeVC)
        XCTAssertEqual(nav.viewControllers.count, 1)
        XCTAssertEqual(nav.topViewController?.title, "Home")

        let detailVC = UIViewController(title: "Details", testID: "detail-screen")
        detailVC.view.addSubview(UILabel(text: "Item Detail", testID: "detail-label"))
        nav.pushViewController(detailVC, animated: true)

        XCTAssertEqual(nav.viewControllers.count, 2)
        XCTAssertEqual(nav.topViewController?.title, "Details")
        XCTAssertTrue(homeVC.lifecycleLog.contains("viewWillDisappear"))
        XCTAssertTrue(detailVC.lifecycleLog.contains("viewDidAppear"))

        let pushedJSON = try SceneSerializer.encodeJSON(nav)
        XCTAssertTrue(pushedJSON.contains("\"testID\" : \"nav-back-button\""))
        XCTAssertTrue(pushedJSON.contains("\"text\" : \"Details\""))
        XCTAssertTrue(pushedJSON.contains("\"testID\" : \"detail-screen\""))

        let popped = nav.popViewController(animated: true)
        XCTAssertTrue(popped === detailVC)
        XCTAssertEqual(nav.viewControllers.count, 1)
        XCTAssertEqual(nav.topViewController?.title, "Home")

        let poppedJSON = try SceneSerializer.encodeJSON(nav)
        XCTAssertFalse(poppedJSON.contains("\"testID\" : \"nav-back-button\""))
        XCTAssertTrue(poppedJSON.contains("\"testID\" : \"items-table\""))
        XCTAssertTrue(poppedJSON.contains("\"text\" : \"peaches\""))
    }

    func testSwiftUIAndLiquidGlassSerialization() throws {
        var actionCount = 0
        let screen = NavigationStack(title: "Discover", path: ["detail"], testID: "swiftui-nav") {
            ZStack(testID: "hero-stack") {
                VStack(spacing: 12, testID: "glass-card") {
                    Text("Liquid Glass Card", testID: "card-title", fontSize: 20)
                    HStack(spacing: 8, testID: "card-actions") {
                        Button("Confirm", testID: "btn-confirm") {
                            actionCount += 1
                        }
                    }
                }
                .padding(16)
                .cornerRadius(20)
                .glassEffect(material: .liquid, blurRadius: 28)
            }
            ScrollView(scrollOffset: 24, testID: "main-scroll") {
                List(["One", "Two", "Three"], testID: "feature-list") { item in
                    Text(item, testID: "item-\(item)")
                }
            }
        }

        let json = try SceneSerializer.encodeJSON(screen)
        let decoded = try SceneSerializer.decodeJSON(json)

        XCTAssertEqual(decoded.testID, "swiftui-nav")
        XCTAssertEqual(decoded.accessibilityRole, "navigation")
        XCTAssertTrue(json.contains("\"material\" : \"liquid\""))
        XCTAssertTrue(json.contains("\"blurRadius\" : 28"))
        XCTAssertTrue(json.contains("\"testID\" : \"feature-list\""))
        XCTAssertTrue(json.contains("\"accessibilityRole\" : \"list\""))
        XCTAssertTrue(json.contains("\"scrollOffset\" : 24"))

        // Verify button action works independently
        let btn = Button("Tap Me") { actionCount += 1 }
        btn.tap()
        XCTAssertEqual(actionCount, 1)
    }

    func testCoreAnimationLayerModelPresentationAndSpring() throws {
        let layer = CALayer(
            name: "animated-card",
            modelRect: SceneRect(x: 16, y: 80, width: 320, height: 140),
            backgroundColor: "#FFFFFF",
            cornerRadius: 16
        )

        let spring = CASpringAnimation(
            keyPath: "transform.translation.y",
            fromValue: 120,
            toValue: 0,
            mass: 1.0,
            stiffness: 260,
            damping: 26
        )
        layer.add(spring, forKey: "slideIn")

        // Model layer stays at layout target while presentation layer animates
        XCTAssertEqual(layer.modelRect, SceneRect(x: 16, y: 80, width: 320, height: 140))
        XCTAssertEqual(layer.presentationTransform.translateY, 120, accuracy: 0.001)
        XCTAssertEqual(layer.animationKeys(), ["slideIn"])

        // Step one 60fps frame: presentation moves toward target, modelRect unchanged
        let stillRunning = layer.stepAnimations(dt: 1.0 / 60.0)
        XCTAssertTrue(stillRunning)
        XCTAssertLessThan(layer.presentationTransform.translateY, 120)
        XCTAssertEqual(layer.modelRect.y, 80)

        // Step until settled
        for _ in 0..<180 {
            if !layer.stepAnimations(dt: 1.0 / 60.0) { break }
        }
        XCTAssertEqual(layer.presentationTransform.translateY, 0, accuracy: 0.01)
        XCTAssertTrue(layer.animationKeys().isEmpty)

        let node = layer.toSceneNode()
        XCTAssertEqual(node.modelRect, SceneRect(x: 16, y: 80, width: 320, height: 140))
        XCTAssertEqual(node.presentationTransform?.translateY, 0)
    }

    func testFoundationUserDefaultsAndURLSessionReplay() throws {
        // OPUserDefaults persistence & snapshot round-trip
        let defaults = OPUserDefaults(suiteName: "test-suite")
        defaults.set("indo", forKey: "username")
        defaults.set(42, forKey: "launchCount")
        defaults.set(true, forKey: "onboardingComplete")
        defaults.set(3.14, forKey: "rating")

        XCTAssertEqual(defaults.string(forKey: "username"), "indo")
        XCTAssertEqual(defaults.integer(forKey: "launchCount"), 42)
        XCTAssertEqual(defaults.bool(forKey: "onboardingComplete"), true)
        XCTAssertEqual(defaults.double(forKey: "rating") ?? 0, 3.14, accuracy: 0.0001)

        let snapshot = try defaults.exportSnapshot()
        let restored = OPUserDefaults(suiteName: "restored-suite")
        try restored.importSnapshot(snapshot)
        XCTAssertEqual(restored.string(forKey: "username"), "indo")
        XCTAssertEqual(restored.integer(forKey: "launchCount"), 42)

        defaults.reset()
        XCTAssertTrue(defaults.allKeys().isEmpty)

        // OPURLSessionReplay deterministic playback
        struct UserPayload: Codable, Equatable {
            let id: Int
            let name: String
        }

        let replay = OPURLSessionReplay()
        try replay.recordJSON(
            method: "GET",
            url: "/api/v1/user",
            payload: UserPayload(id: 7, name: "Peach")
        )

        let first = try replay.fetch(method: "GET", url: "/api/v1/user")
        XCTAssertEqual(first.statusCode, 200)
        let decodedUser = try JSONDecoder().decode(UserPayload.self, from: first.body)
        XCTAssertEqual(decodedUser, UserPayload(id: 7, name: "Peach"))

        // Sticky playback returns identical deterministic payload
        let second = try replay.fetch(method: "GET", url: "/api/v1/user")
        XCTAssertEqual(second, first)
        XCTAssertEqual(replay.requestHistory.count, 2)

        // Unrecorded route throws deterministic error
        XCTAssertThrowsError(try replay.fetch(method: "POST", url: "/api/v1/missing")) { error in
            XCTAssertEqual(
                error as? OPURLSessionReplayError,
                .noRecordedResponse(method: "POST", url: "/api/v1/missing")
            )
        }
    }

    func testFrameworkCatalogMetadata() throws {
        XCTAssertEqual(FrameworkCatalog.modules.count, 4)
        XCTAssertEqual(FrameworkCatalog.module(named: "UIKit")?.coverage, .implemented)
        XCTAssertEqual(FrameworkCatalog.module(named: "SwiftUI")?.coverage, .implemented)
        XCTAssertEqual(FrameworkCatalog.module(named: "CoreAnimation")?.coverage, .implemented)
        XCTAssertEqual(FrameworkCatalog.module(named: "Foundation")?.coverage, .implemented)

        let json = try FrameworkCatalog.summaryJSON()
        XCTAssertTrue(json.contains("glassEffect(material:blurRadius:)"))
        XCTAssertTrue(json.contains("OPURLSessionReplay"))
    }
}
