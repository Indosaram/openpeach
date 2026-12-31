import CoreData
import CoreGraphics
import CoreImage
import CoreLocation
import Foundation
import MapKit
import Metal
import QuartzCore
import RealityKit
import SceneKit
import SwiftUI
import UIKit
import XCTest

private final class RecordingFRCDelegate: NSFetchedResultsControllerDelegate {
    var willChangeCount = 0
    var didChangeCount = 0
    var objectChanges: [NSFetchedResultsChangeType] = []

    func controllerWillChangeContent(_ controller: AnyObject) { willChangeCount += 1 }
    func controller(
        _ controller: AnyObject,
        didChange anObject: Any,
        at indexPath: IndexPath?,
        for type: NSFetchedResultsChangeType,
        newIndexPath: IndexPath?
    ) {
        objectChanges.append(type)
    }
    func controllerDidChangeContent(_ controller: AnyObject) { didChangeCount += 1 }
}

final class Phase3AppleFrameworksTests: XCTestCase {
    @MainActor
    func testMapKitEmitsOpenPeachMapSemanticsForMKMapViewAndSwiftUIMap() {
        let mapView = MKMapView(frame: CGRect(x: 0, y: 0, width: 300, height: 200))
        mapView.setRegion(
            MKCoordinateRegion(
                center: CLLocationCoordinate2D(latitude: 37.3346, longitude: -122.0090),
                span: MKCoordinateSpan(latitudeDelta: 0.02, longitudeDelta: 0.02)
            ),
            animated: false
        )
        let pin = MKPointAnnotation(
            coordinate: CLLocationCoordinate2D(latitude: 37.3346, longitude: -122.0090),
            title: "Apple Park",
            subtitle: "Cupertino"
        )
        mapView.addAnnotation(pin)
        XCTAssertEqual(mapView.layer.semantics?.actionTarget, "openpeach:map")
        XCTAssertTrue(mapView.layer.semantics?.textValue?.contains("Apple Park") == true)
        XCTAssertTrue(mapView.layer.semantics?.textValue?.contains("37.3346") == true)

        let swiftUIMap = Map(
            initialPosition: .region(
                MKCoordinateRegion(
                    center: CLLocationCoordinate2D(latitude: 37.7749, longitude: -122.4194),
                    span: MKCoordinateSpan(latitudeDelta: 0.05, longitudeDelta: 0.05)
                )
            )
        ) {
            Annotation("San Francisco", coordinate: CLLocationCoordinate2D(latitude: 37.7749, longitude: -122.4194)) {
                Text("Pin")
            }
        }
        let host = _UIHostingView(rootView: swiftUIMap)
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 200)
        host.renderNow(flush: false)

        func collectMapSemantics(_ layer: CALayer) -> [OPCommitSemantics] {
            var res: [OPCommitSemantics] = []
            if let sem = layer.semantics, sem.actionTarget == "openpeach:map" { res.append(sem) }
            for sub in layer.sublayers ?? [] { res.append(contentsOf: collectMapSemantics(sub)) }
            return res
        }
        let found = collectMapSemantics(host.layer)
        XCTAssertFalse(found.isEmpty)
        XCTAssertTrue(found.first?.textValue?.contains("San Francisco") == true)
    }

    func testCoreDataFRCBridgeAndLightweightMigration() throws {
        // 1. Parse XML with relationships, deletionRule, defaultValueString, and .xcdatamodeld bundle
        let v1Xml = """
        <model type="com.apple.IDECoreDataModeler.DataModel">
          <entity name="Task" representedClassName="Task">
            <attribute name="title" optional="NO" attributeType="String"/>
            <attribute name="category" optional="YES" attributeType="String" defaultValueString="Inbox"/>
            <relationship name="project" optional="YES" maxCount="1" deletionRule="Nullify" destinationEntity="Project" inverseName="tasks"/>
          </entity>
          <entity name="Project" representedClassName="Project">
            <attribute name="name" optional="NO" attributeType="String"/>
            <relationship name="tasks" optional="YES" toMany="YES" deletionRule="Cascade" destinationEntity="Task" inverseName="project"/>
          </entity>
        </model>
        """
        let tmpBundle = FileManager.default.temporaryDirectory
            .appendingPathComponent("Tasks-\(UUID().uuidString).xcdatamodeld")
        let subModel = tmpBundle.appendingPathComponent("TasksV1.xcdatamodel")
        try FileManager.default.createDirectory(at: subModel, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpBundle) }
        try v1Xml.write(to: subModel.appendingPathComponent("contents"), atomically: true, encoding: .utf8)
        let currentVerPlist = """
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict><key>_XCCurrentVersionName</key><string>TasksV1.xcdatamodel</string></dict></plist>
        """
        try currentVerPlist.write(to: tmpBundle.appendingPathComponent(".xccurrentversion"), atomically: true, encoding: .utf8)

        let modelV1 = try XCTUnwrap(NSManagedObjectModel(contentsOf: tmpBundle))
        XCTAssertEqual(modelV1.entitiesByName["Task"]?.attributesByName["category"]?.defaultValue as? String, "Inbox")
        XCTAssertEqual(modelV1.entitiesByName["Project"]?.relationshipsByName["tasks"]?.deleteRule, .cascadeDeleteRule)
        XCTAssertEqual(modelV1.entitiesByName["Project"]?.relationshipsByName["tasks"]?.inverseName, "project")

        // 2. SQLite host bridge hooks
        var bridgeOps: [String] = []
        var bridgePayloads: [[String: Any]] = []
        CoreDataHostBridge.customTransport = { isQuery, payload in
            let op = (payload["op"] as? String) ?? (isQuery ? "query" : "exec")
            bridgeOps.append(op)
            bridgePayloads.append(payload)
            if isQuery {
                return (["ok": true, "rows": []], true)
            }
            return (["ok": true], true)
        }
        defer { CoreDataHostBridge.customTransport = nil }

        let container = NSPersistentContainer(name: "Tasks", managedObjectModel: modelV1)
        let sqliteDesc = NSPersistentStoreDescription(url: URL(fileURLWithPath: "/tmp/openpeach-test-tasks.sqlite"))
        sqliteDesc.type = NSSQLiteStoreType
        container.persistentStoreDescriptions = [sqliteDesc]
        container.loadPersistentStores { _, err in XCTAssertNil(err) }
        XCTAssertTrue(container.persistentStoreCoordinator.isUsingHostSQLiteBridge)
        XCTAssertTrue(bridgeOps.contains("init_schema"))

        // 3. NSFetchedResultsController sections + live delegate notifications
        let ctx = container.viewContext
        let req = NSFetchRequest<NSManagedObject>(entityName: "Task")
        req.sortDescriptors = [
            CoreDataSortDescriptor(key: "category", ascending: true),
            CoreDataSortDescriptor(key: "title", ascending: true),
        ]
        let frc = NSFetchedResultsController(fetchRequest: req, managedObjectContext: ctx, sectionNameKeyPath: "category")
        let frcDelegate = RecordingFRCDelegate()
        frc.delegate = frcDelegate
        try frc.performFetch()
        XCTAssertEqual(frc.fetchedObjects?.count, 0)

        let t1 = NSEntityDescription.insertNewObject(forEntityName: "Task", into: ctx)
        t1.setValue("Write tests", forKey: "title")
        // category defaults to "Inbox"
        let t2 = NSEntityDescription.insertNewObject(forEntityName: "Task", into: ctx)
        t2.setValue("Ship iOS", forKey: "title")
        t2.setValue("Work", forKey: "category")
        try ctx.save()

        XCTAssertTrue(bridgeOps.contains("upsert"))
        XCTAssertEqual(frcDelegate.willChangeCount, 1)
        XCTAssertEqual(frcDelegate.didChangeCount, 1)
        XCTAssertTrue(frcDelegate.objectChanges.contains(.insert))
        XCTAssertEqual(frc.sections?.count, 2)
        XCTAssertEqual(frc.fetchedObjects?.count, 2)
        let ip = try XCTUnwrap(frc.indexPath(forObject: t1))
        XCTAssertEqual(frc.object(at: ip).value(forKey: "title") as? String, "Write tests")

        // 4. Lightweight schema migration (v1 -> v2 adding priority default + removing Project)
        let v2Xml = """
        <model type="com.apple.IDECoreDataModeler.DataModel">
          <entity name="Task" representedClassName="Task">
            <attribute name="title" optional="NO" attributeType="String"/>
            <attribute name="category" optional="YES" attributeType="String" defaultValueString="Inbox"/>
            <attribute name="priority" optional="NO" attributeType="Integer 64" defaultValueString="10"/>
          </entity>
        </model>
        """
        let modelV2 = NSManagedObjectModel.parseXCDataModelXML(v2Xml)
        let opsBeforeMigration = bridgePayloads.count
        let migrator = NSMigrationManager(sourceModel: modelV1, destinationModel: modelV2)
        let report = try migrator.migrateCoordinator(container.persistentStoreCoordinator)
        XCTAssertEqual(report.removedEntities, ["Project"])
        XCTAssertEqual(report.addedAttributes["Task"], ["priority"])
        XCTAssertEqual(report.migratedRowCount, 2)

        // Migration must flush clears + migrated upserts to the host SQLite bridge
        let migrationPayloads = Array(bridgePayloads.dropFirst(opsBeforeMigration))
        let clearedEntities = migrationPayloads
            .filter { ($0["op"] as? String) == "clear" }
            .compactMap { $0["entity"] as? String }
        XCTAssertTrue(clearedEntities.contains("Project"))
        XCTAssertTrue(clearedEntities.contains("Task"))
        let migratedUpserts = migrationPayloads.filter {
            ($0["op"] as? String) == "upsert" && ($0["entity"] as? String) == "Task"
        }
        XCTAssertEqual(migratedUpserts.count, 2)
        XCTAssertTrue(migratedUpserts.allSatisfy {
            (($0["properties"] as? [String: Any])?["priority"] as? Int) == 10
        })

        let freshCtx = container.newBackgroundContext()
        let migratedTasks = try freshCtx.fetch(NSFetchRequest<NSManagedObject>(entityName: "Task"))
        XCTAssertEqual(migratedTasks.count, 2)
        XCTAssertTrue(migratedTasks.allSatisfy { ($0.value(forKey: "priority") as? Int) == 10 })
    }

    func testISO18004QRCodeVersions1Through4AndFilterDescriptor() {
        let payloads: [(String, String, Int)] = [
            ("Hello", "M", 21),                                                      // V1 (21x21)
            ("https://openpeach.dev", "M", 25),                                      // V2 (25x25)
            ("https://openpeach.dev/ios-engine/phase3-qr", "M", 29),                 // V3 (29x29)
            (String(repeating: "A", count: 55), "M", 33),                            // V4 (33x33)
        ]

        for (msg, ec, expectedDim) in payloads {
            let filter = CIFilter(name: "CIQRCodeGenerator")!
            filter.setValue(Data(msg.utf8), forKey: kCIInputMessageKey)
            filter.setValue(ec, forKey: kCIInputCorrectionLevelKey)
            let desc = filter.openpeachDescriptor()
            XCTAssertEqual(desc.name, "CIQRCodeGenerator")
            XCTAssertEqual(desc.stringParameters[kCIInputCorrectionLevelKey], ec)

            let img = filter.outputImage!
            XCTAssertEqual(img.pixelWidth, expectedDim)
            XCTAssertEqual(img.pixelHeight, expectedDim)

            func isDark(_ x: Int, _ y: Int) -> Bool {
                img.rgbaPixels[(y * expectedDim + x) * 4] == 0
            }

            // Verify 3 finder patterns (outer 7x7 corners + 3x3 centers + white separators)
            XCTAssertTrue(isDark(0, 0) && isDark(3, 3) && !isDark(7, 0))
            XCTAssertTrue(isDark(expectedDim - 1, 0) && isDark(expectedDim - 4, 3) && !isDark(expectedDim - 8, 0))
            XCTAssertTrue(isDark(0, expectedDim - 1) && isDark(3, expectedDim - 4) && !isDark(0, expectedDim - 8))

            // Verify alternating timing pattern on row 6 & col 6
            XCTAssertTrue(isDark(8, 6))
            XCTAssertFalse(isDark(9, 6))
            XCTAssertTrue(isDark(6, 8))
            XCTAssertFalse(isDark(6, 9))

            // Verify mandatory dark module at (8, dim - 8)
            XCTAssertTrue(isDark(8, expectedDim - 8))

            // Verify V2..V4 alignment pattern center at (dim - 7, dim - 7)
            if expectedDim >= 25 {
                let c = expectedDim - 7
                XCTAssertTrue(isDark(c, c))
                XCTAssertFalse(isDark(c - 1, c))
                XCTAssertTrue(isDark(c - 2, c))
            }
        }
    }

    @MainActor
    func testMetalRealityKitAndSceneKitEmitScene3DDescriptorSemantics() {
        // 1. Metal render descriptor
        let device = MTLCreateSystemDefaultDevice()!
        let queue = device.makeCommandQueue()!
        let cmd = queue.makeCommandBuffer()!
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0.8, green: 0.3, blue: 0.2, alpha: 1.0)
        let enc = cmd.makeRenderCommandEncoder(descriptor: pass)!
        enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        enc.endEncoding()
        cmd.commit()
        let metalJson = cmd.openpeachRenderDescriptor(width: 240, height: 180)
        XCTAssertTrue(metalJson.contains("\"framework\":\"Metal\""))
        XCTAssertTrue(metalJson.contains("\"width\":240"))

        // 2. RealityKit RealityView layer semantics
        let realityView = RealityView { content in
            let box = ModelEntity(mesh: .generateBox(size: 1.2), materials: [SimpleMaterial(color: [0.9, 0.2, 0.2])])
            box.name = "HeroBox"
            content.add(box)
        }
        let rkHost = _UIHostingView(rootView: realityView)
        rkHost.frame = CGRect(x: 0, y: 0, width: 200, height: 150)
        rkHost.renderNow(flush: false)

        func collect3DSemantics(_ layer: CALayer) -> [OPCommitSemantics] {
            var res: [OPCommitSemantics] = []
            if let sem = layer.semantics, sem.actionTarget == "openpeach:scene3d" { res.append(sem) }
            for sub in layer.sublayers ?? [] { res.append(contentsOf: collect3DSemantics(sub)) }
            return res
        }
        let rkSems = collect3DSemantics(rkHost.layer)
        XCTAssertFalse(rkSems.isEmpty)
        XCTAssertTrue(rkSems.first?.textValue?.contains("HeroBox") == true)

        // 3. SceneKit SCNView & SceneView layer semantics
        let scene = SCNScene()
        let sphereNode = SCNNode(geometry: SCNSphere(radius: 0.8))
        sphereNode.name = "Planet"
        scene.rootNode.addChildNode(sphereNode)

        let scnView = SCNView(frame: CGRect(x: 0, y: 0, width: 220, height: 160))
        scnView.scene = scene
        XCTAssertEqual(scnView.layer.semantics?.actionTarget, "openpeach:scene3d")
        XCTAssertTrue(scnView.layer.semantics?.textValue?.contains("Planet") == true)

        let scnHost = _UIHostingView(rootView: SceneView(scene: scene))
        scnHost.frame = CGRect(x: 0, y: 0, width: 220, height: 160)
        scnHost.renderNow(flush: false)
        let scnSems = collect3DSemantics(scnHost.layer)
        XCTAssertFalse(scnSems.isEmpty)
        XCTAssertTrue(scnSems.first?.textValue?.contains("Planet") == true)
    }

    func testCoreImageNonFiniteBoundsAndFiltersDoNotTrap() {
        let infImg = CIImage(color: .red, extent: .infinite)
        XCTAssertGreaterThan(infImg.pixelWidth, 0)
        XCTAssertGreaterThan(infImg.pixelHeight, 0)

        let nullInitImg = CIImage(color: .blue, extent: .null)
        XCTAssertGreaterThan(nullInitImg.pixelWidth, 0)

        let finiteImg = CIImage(color: .green, extent: CGRect(x: 0, y: 0, width: 8, height: 8))
        let nullCropped = finiteImg.cropped(to: .null)
        XCTAssertEqual(nullCropped.pixelWidth, 0)
        XCTAssertEqual(nullCropped.pixelHeight, 0)

        let nanCropped = finiteImg.cropped(to: CGRect(x: CGFloat.nan, y: 0, width: 4, height: 4))
        XCTAssertEqual(nanCropped.pixelWidth, 0)

        let infCropped = finiteImg.cropped(to: .infinite)
        XCTAssertEqual(infCropped.pixelWidth, 8)
        XCTAssertEqual(infCropped.pixelHeight, 8)

        let nanTx = finiteImg.transformed(by: CGAffineTransform(a: CGFloat.nan, b: 0, c: 0, d: CGFloat.infinity, tx: 0, ty: 0))
        XCTAssertEqual(nanTx.pixelWidth, 8)

        let blur = CIFilter(name: "CIGaussianBlur")!
        blur.setValue(finiteImg, forKey: kCIInputImageKey)
        blur.setValue(Double.nan, forKey: kCIInputRadiusKey)
        XCTAssertEqual(blur.outputImage?.pixelWidth, 8)
        blur.setValue(Double.infinity, forKey: kCIInputRadiusKey)
        XCTAssertEqual(blur.outputImage?.pixelWidth, 8)
    }
}
