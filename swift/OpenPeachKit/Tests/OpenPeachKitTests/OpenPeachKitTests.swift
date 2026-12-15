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

        XCTAssertEqual(layer.modelRect, SceneRect(x: 16, y: 80, width: 320, height: 140))
        XCTAssertEqual(layer.presentationTransform.translateY, 120, accuracy: 0.001)
        XCTAssertEqual(layer.animationKeys(), ["slideIn"])

        let stillRunning = layer.stepAnimations(dt: 1.0 / 60.0)
        XCTAssertTrue(stillRunning)
        XCTAssertLessThan(layer.presentationTransform.translateY, 120)
        XCTAssertEqual(layer.modelRect.y, 80)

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

        let second = try replay.fetch(method: "GET", url: "/api/v1/user")
        XCTAssertEqual(second, first)
        XCTAssertEqual(replay.requestHistory.count, 2)

        XCTAssertThrowsError(try replay.fetch(method: "POST", url: "/api/v1/missing")) { error in
            XCTAssertEqual(
                error as? OPURLSessionReplayError,
                .noRecordedResponse(method: "POST", url: "/api/v1/missing")
            )
        }
    }

    // MARK: - Graphics & Media Frameworks

    func testCoreGraphicsCoreTextImageIOPDFSpriteAndSceneKit() throws {
        // CoreGraphics
        let rect = OpenPeachKit.CGRect(x: 10, y: 20, width: 100, height: 50)
        XCTAssertTrue(rect.contains(OpenPeachKit.CGPoint(x: 50, y: 40)))
        XCTAssertFalse(rect.contains(OpenPeachKit.CGPoint(x: 150, y: 40)))
        XCTAssertEqual(OpenPeachKit.CGColor.systemBlue.hexString, "#007AFF")

        // CoreText
        let framesetter = CTFramesetter(text: "OpenPeach clean-room CoreText line measurement engine", fontSize: 16)
        let lines = framesetter.suggestLines(constrainedToWidth: 160)
        XCTAssertGreaterThan(lines.count, 1)
        let suggested = framesetter.suggestFrameSize(constrainedTo: OpenPeachKit.CGSize(width: 160, height: 400))
        XCTAssertLessThanOrEqual(suggested.width, 160)
        XCTAssertGreaterThan(suggested.height, 20)

        // ImageIO (synthetic 320x240 PNG header)
        var pngHeader = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        pngHeader.append(contentsOf: [0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52])
        pngHeader.append(contentsOf: [0x00, 0x00, 0x01, 0x40]) // 320
        pngHeader.append(contentsOf: [0x00, 0x00, 0x00, 0xF0]) // 240
        pngHeader.append(0x08) // 8-bit
        let imgSource = CGImageSource(data: pngHeader)
        let props = imgSource.copyProperties()
        XCTAssertEqual(props?.format, .png)
        XCTAssertEqual(props?.pixelWidth, 320)
        XCTAssertEqual(props?.pixelHeight, 240)
        XCTAssertEqual(props?.bitDepth, 8)

        // PDFKit
        let pdf = PDFDocument(title: "Spec", author: "OpenPeach")
        pdf.insert(PDFPage(label: "1", text: "Page One"), at: 0)
        pdf.insert(PDFPage(label: "2", text: "Page Two"), at: 1)
        XCTAssertEqual(pdf.pageCount, 2)
        XCTAssertEqual(pdf.fullText, "Page One\nPage Two")

        // SpriteKit
        let skScene = SKScene(size: OpenPeachKit.CGSize(width: 390, height: 844), name: "game-scene")
        let player = SKNode(name: "hero", position: OpenPeachKit.CGPoint(x: 10, y: 20), velocity: OpenPeachKit.CGPoint(x: 60, y: 0))
        skScene.addChild(player)
        skScene.step(dt: 0.5)
        XCTAssertEqual(player.position.x, 40, accuracy: 0.001)
        XCTAssertEqual(skScene.toSceneNode().type, "SKScene")

        // SceneKit
        let scnScene = SCNScene()
        let parentNode = SCNNode(name: "rig", position: SCNVector3(x: 1, y: 2, z: 3))
        let childNode = SCNNode(name: "camera", position: SCNVector3(x: 4, y: 5, z: 6), geometryName: "Box")
        parentNode.addChildNode(childNode)
        scnScene.rootNode.addChildNode(parentNode)
        XCTAssertEqual(childNode.worldPosition, SCNVector3(x: 5, y: 7, z: 9))
    }

    func testAVFoundationAndCoreMediaPlaybackStateMachine() throws {
        let duration = CMTime(seconds: 10.0, preferredTimescale: 600)
        let item = AVPlayerItem(url: "/media/demo.mp4", duration: duration, title: "Demo")
        let player = AVPlayer(item: item)

        XCTAssertEqual(player.state, .readyToPlay)
        player.play(rate: 2.0)
        XCTAssertEqual(player.state, .playing)
        player.advance(by: 3.0)
        XCTAssertEqual(player.currentTime.seconds, 6.0, accuracy: 0.01)

        player.pause()
        XCTAssertEqual(player.state, .paused)
        player.advance(by: 2.0)
        XCTAssertEqual(player.currentTime.seconds, 6.0, accuracy: 0.01)

        player.seek(to: CMTime(seconds: 9.0, preferredTimescale: 600))
        player.play(rate: 1.0)
        player.advance(by: 2.0)
        XCTAssertEqual(player.state, .ended)
        XCTAssertEqual(player.currentTime.seconds, 10.0, accuracy: 0.01)
    }

    func testChartsSceneIR() throws {
        let chart = Chart(
            title: "Weekly Downloads",
            marks: [
                Charts.BarMark(x: "Mon", y: 120),
                Charts.BarMark(x: "Tue", y: 240, color: "#34C759"),
            ],
            testID: "downloads-chart"
        )
        let json = try SceneSerializer.encodeJSON(chart)
        let decoded = try SceneSerializer.decodeJSON(json)
        XCTAssertEqual(decoded.type, "Chart")
        XCTAssertEqual(decoded.testID, "downloads-chart")
        XCTAssertTrue(json.contains("Weekly Downloads"))
        XCTAssertTrue(json.contains("downloads-chart-bar-1"))
    }

    // MARK: - System Frameworks

    func testCombineSubjectsAndCancellation() throws {
        final class Box: @unchecked Sendable {
            var values: [Int] = []
        }
        let box = Box()

        let current = OPCurrentValueSubject<Int>(10)
        let sub1 = current.sink { box.values.append($0) }
        current.send(20)
        sub1.cancel()
        current.send(30)
        XCTAssertEqual(box.values, [10, 20])
        XCTAssertEqual(current.value, 30)

        let passthrough = OPPassthroughSubject<String>()
        final class StringBox: @unchecked Sendable {
            var events: [String] = []
        }
        let strBox = StringBox()
        let sub2 = passthrough.sink { strBox.events.append($0) }
        passthrough.send("ping")
        passthrough.send("pong")
        sub2.cancel()
        passthrough.send("ignored")
        XCTAssertEqual(strBox.events, ["ping", "pong"])
    }

    func testNetworkSecurityAccelerateAndUserNotifications() throws {
        // Network
        final class PathBox: @unchecked Sendable {
            var statuses: [OPNWPathStatus] = []
        }
        let pathBox = PathBox()
        let monitor = OPNWPathMonitor(initialPath: OPNWPath(status: .satisfied, availableInterfaces: [.wifi]))
        monitor.pathUpdateHandler = { pathBox.statuses.append($0.status) }
        monitor.start()
        monitor.simulatePathChange(OPNWPath(status: .unsatisfied, availableInterfaces: []))
        XCTAssertEqual(pathBox.statuses, [.satisfied, .unsatisfied])
        monitor.cancel()

        // Security
        let keychain = OPKeychain()
        keychain.set(string: "secret-token-123", service: "openpeach.auth", account: "user-1")
        XCTAssertEqual(try keychain.getString(service: "openpeach.auth", account: "user-1"), "secret-token-123")
        XCTAssertEqual(keychain.accounts(forService: "openpeach.auth"), ["user-1"])
        try keychain.delete(service: "openpeach.auth", account: "user-1")
        XCTAssertThrowsError(try keychain.getString(service: "openpeach.auth", account: "user-1"))

        // Accelerate vDSP
        XCTAssertEqual(vDSP.add([1, 2, 3], [4, 5, 6]), [5, 7, 9])
        XCTAssertEqual(vDSP.dot([1, 2, 3], [4, 5, 6]), 32, accuracy: 0.0001)
        XCTAssertEqual(vDSP.mean([10, 20, 30, 40]), 25, accuracy: 0.0001)
        XCTAssertEqual(vDSP.rootMeanSquare([3, 4]), (12.5).squareRoot(), accuracy: 0.0001)

        // UserNotifications
        let center = OPUNUserNotificationCenter()
        XCTAssertEqual(center.requestAuthorization(granted: true), .authorized)
        center.add(OPUNNotificationRequest(
            identifier: "n1",
            content: OPUNNotificationContent(title: "Build Ready", body: "v0.3.0 passed"),
            timeInterval: 5
        ))
        XCTAssertEqual(center.pendingNotificationRequests().count, 1)
        let delivered = center.deliverDueNotifications(elapsedSeconds: 10)
        XCTAssertEqual(delivered.count, 1)
        XCTAssertTrue(center.pendingNotificationRequests().isEmpty)
        XCTAssertEqual(center.deliveredNotifications().count, 1)
    }

    // MARK: - Services & Data Frameworks

    func testCoreDataSwiftDataStoreKitMapKitWebKitContactsAndHealthKit() throws {
        // CoreData
        let ctx = OPManagedObjectContext()
        let inserted = ctx.insert(entityName: "Task", objectID: "t1", attributes: ["title": "Ship v0.3.0"])
        XCTAssertTrue(ctx.hasChanges)
        ctx.save()
        XCTAssertFalse(ctx.hasChanges)
        XCTAssertEqual(ctx.fetch(entityName: "Task").count, 1)

        ctx.delete(objectID: inserted.objectID)
        XCTAssertTrue(ctx.fetch(entityName: "Task").isEmpty)
        ctx.rollback()
        XCTAssertEqual(ctx.fetch(entityName: "Task").count, 1)

        // SwiftData
        struct NoteModel: OPPersistentModel {
            let persistentID: String
            let body: String
        }
        let container = OPModelContainer(schemaNames: ["NoteModel"])
        try container.insert(NoteModel(persistentID: "note-1", body: "Hello SwiftData"))
        let notes = try container.fetch(NoteModel.self)
        XCTAssertEqual(notes, [NoteModel(persistentID: "note-1", body: "Hello SwiftData")])

        // StoreKit
        let store = OPStoreKitSandbox(products: [
            OPStoreProduct(id: "pro.monthly", displayName: "OpenPeach Pro", priceUSD: 9.99),
        ])
        let tx = try store.purchase(productID: "pro.monthly")
        XCTAssertEqual(tx.state, .purchased)
        XCTAssertFalse(tx.isFinished)
        let finished = try store.finish(transactionID: tx.transactionID)
        XCTAssertTrue(finished.isFinished)
        XCTAssertEqual(store.currentEntitlements().count, 1)

        // MapKit -> Scene IR
        let mapView = OPMapView(
            region: OPMKCoordinateRegion(
                center: OPCLLocationCoordinate2D(latitude: 37.7749, longitude: -122.4194),
                span: OPMKCoordinateSpan(latitudeDelta: 0.05, longitudeDelta: 0.05)
            ),
            annotations: [
                OPMKPointAnnotation(title: "SF HQ", coordinate: OPCLLocationCoordinate2D(latitude: 37.7749, longitude: -122.4194)),
            ],
            testID: "hq-map"
        )
        let mapJSON = try SceneSerializer.encodeJSON(mapView)
        XCTAssertTrue(mapJSON.contains("\"type\" : \"MapView\""))
        XCTAssertTrue(mapJSON.contains("SF HQ"))

        // WebKit -> Scene IR
        let webView = OPWKWebView(testID: "docs-web")
        webView.loadURL("/docs/getting-started", title: "Docs")
        webView.loadURL("/docs/api", title: "API")
        XCTAssertTrue(webView.canGoBack)
        webView.goBack()
        XCTAssertEqual(webView.url, "/docs/getting-started")
        XCTAssertEqual(webView.toSceneNode().type, "WebView")

        // Contacts
        let contactStore = OPCNContactStore()
        contactStore.add(OPCNContact(identifier: "c1", givenName: "Grace", familyName: "Hopper", emailAddresses: ["grace@local.test"]))
        XCTAssertEqual(contactStore.unifiedContacts(matchingName: "hopper").count, 1)

        // HealthKit
        let health = OPHKHealthStore()
        health.save(OPHKQuantitySample(type: .stepCount, value: 3200, unit: "count", timestampSeconds: 100))
        health.save(OPHKQuantitySample(type: .stepCount, value: 4800, unit: "count", timestampSeconds: 200))
        XCTAssertEqual(health.sumQuantity(for: .stepCount), 8000, accuracy: 0.001)
        XCTAssertEqual(health.averageQuantity(for: .stepCount), 4000, accuracy: 0.001)
    }

    func testFrameworkCatalogMetadata() throws {
        XCTAssertGreaterThanOrEqual(FrameworkCatalog.all.count, 24)
        XCTAssertEqual(FrameworkCatalog.all.count, FrameworkCatalog.modules.count)
        XCTAssertTrue(FrameworkCatalog.all.allSatisfy { $0.coverage == .implemented && $0.symbolCount == $0.symbols.count && $0.symbolCount > 0 })

        for requiredName in [
            "UIKit", "SwiftUI", "CoreAnimation", "Foundation",
            "CoreGraphics", "CoreText", "AVFoundation", "CoreMedia",
            "ImageIO", "PDFKit", "SpriteKit", "SceneKit", "Charts",
            "Combine", "Network", "Security", "Accelerate", "UserNotifications",
            "CoreData", "SwiftData", "StoreKit", "MapKit", "WebKit", "Contacts", "HealthKit",
        ] {
            XCTAssertEqual(FrameworkCatalog.module(named: requiredName)?.coverage, .implemented, "Missing \(requiredName)")
        }

        let json = try FrameworkCatalog.summaryJSON()
        XCTAssertTrue(json.contains("glassEffect(material:blurRadius:)"))
        XCTAssertTrue(json.contains("OPURLSessionReplay"))
        XCTAssertTrue(json.contains("OPCurrentValueSubject"))
        XCTAssertTrue(json.contains("OPStoreTransaction"))
    }
}
