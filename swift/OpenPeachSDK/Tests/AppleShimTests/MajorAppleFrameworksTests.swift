import XCTest
import CoreData
import CoreImage
import Contacts
import simd
import Vision
import MapKit
import CoreLocation

final class MajorAppleFrameworksTests: XCTestCase {
    func testCoreDataXmlModelAndCrudPersistence() throws {
        let xml = """
        <model type="com.apple.IDECoreDataModeler.DataModel">
          <entity name="Note" representedClassName="Note">
            <attribute name="title" optional="NO" attributeType="String"/>
            <attribute name="priority" optional="YES" attributeType="Integer 64"/>
          </entity>
        </model>
        """
        let model = NSManagedObjectModel.parseXCDataModelXML(xml)
        XCTAssertNotNil(model.entitiesByName["Note"])
        XCTAssertEqual(model.entitiesByName["Note"]?.attributesByName["title"]?.attributeType, .stringAttributeType)

        let storeURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("openpeach-cd-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: storeURL) }

        let container = NSPersistentContainer(name: "Notes", managedObjectModel: model)
        container.persistentStoreDescriptions = [NSPersistentStoreDescription(url: storeURL)]
        var loadError: Error?
        container.loadPersistentStores { _, err in loadError = err }
        XCTAssertNil(loadError)

        let ctx = container.viewContext
        let n1 = NSEntityDescription.insertNewObject(forEntityName: "Note", into: ctx)
        n1.setValue("Buy milk", forKey: "title")
        n1.setValue(2, forKey: "priority")
        let n2 = NSEntityDescription.insertNewObject(forEntityName: "Note", into: ctx)
        n2.setValue("Ship OpenPeach", forKey: "title")
        n2.setValue(1, forKey: "priority")
        try ctx.save()

        let req = NSFetchRequest<NSManagedObject>(entityName: "Note")
        req.sortDescriptors = [CoreDataSortDescriptor(key: "priority", ascending: true)]
        let fetched = try ctx.fetch(req)
        XCTAssertEqual(fetched.count, 2)
        XCTAssertEqual(fetched.first?.value(forKey: "title") as? String, "Ship OpenPeach")

        // Reload from disk in fresh container
        let reloaded = NSPersistentContainer(name: "Notes", managedObjectModel: model)
        reloaded.persistentStoreDescriptions = [NSPersistentStoreDescription(url: storeURL)]
        reloaded.loadPersistentStores { _, _ in }
        let reloadedFetch = try reloaded.viewContext.fetch(req)
        XCTAssertEqual(reloadedFetch.count, 2)
    }

    func testCoreImageFiltersAndQRCodeGenerator() {
        let solid = CIImage(color: CIColor(red: 0.2, green: 0.4, blue: 0.8, alpha: 1.0), extent: CGRect(x: 0, y: 0, width: 8, height: 8))
        let inverted = solid.applyingFilter("CIColorInvert")
        XCTAssertGreaterThan(inverted.rgbaPixels[0], 190)

        let blurred = solid.applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: 2.0])
        XCTAssertEqual(blurred.pixelWidth, 8)
        XCTAssertTrue(blurred.appliedFilters.contains("CIGaussianBlur"))

        let qrFilter = CIFilter(name: "CIQRCodeGenerator")
        qrFilter?.setValue(Data("https://openpeach.dev".utf8), forKey: kCIInputMessageKey)
        let qrImg = qrFilter?.outputImage
        XCTAssertNotNil(qrImg)
        // ISO 18004 byte-mode EC-M: 21-byte URL fits in Version 2 (25x25); 9-byte payload fits in Version 1 (21x21).
        XCTAssertEqual(qrImg?.pixelWidth, 25)
        XCTAssertEqual(qrImg?.pixelHeight, 25)
        // Top-left finder pixel (0,0) is black (0,0,0,255)
        XCTAssertEqual(qrImg?.rgbaPixels[0], 0)

        let qrV1 = CIFilter(name: "CIQRCodeGenerator")
        qrV1?.setValue(Data("openpeach".utf8), forKey: kCIInputMessageKey)
        XCTAssertEqual(qrV1?.outputImage?.pixelWidth, 21)
        XCTAssertEqual(qrV1?.outputImage?.pixelHeight, 21)

        let cgImg = CIContext().createCGImage(qrImg!, from: qrImg!.extent)
        XCTAssertNotNil(cgImg)
        XCTAssertEqual(cgImg?.width, 25)
        XCTAssertEqual(cgImg?.height, 25)
        XCTAssertEqual(Array(cgImg?._encoded?.prefix(4) ?? []), [137, 80, 78, 71])
    }

    func testContactsCrudAndAuthorization() throws {
        OpenPeachContactsRegistry.shared.reset()
        let store = CNContactStore()
        let contact = CNMutableContact(
            givenName: "Ada",
            familyName: "Lovelace",
            phoneNumbers: [CNLabeledValue(label: CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: "+1-555-0100"))]
        )
        let save = CNSaveRequest()
        save.add(contact, toContainerWithIdentifier: nil)
        try store.execute(save)

        let matches = try store.unifiedContacts(
            matching: .predicateForContacts(matchingName: "Ada"),
            keysToFetch: [CNContactGivenNameKey, CNContactFamilyNameKey]
        )
        XCTAssertEqual(matches.count, 1)
        XCTAssertEqual(matches.first?.familyName, "Lovelace")

        OpenPeachContactsRegistry.shared.setAuthorizationStatus(.denied)
        XCTAssertThrowsError(try store.unifiedContacts(matching: .predicateForContacts(matchingName: "Ada"), keysToFetch: []))
        OpenPeachContactsRegistry.shared.reset()
    }

    func testSimdVectorMatrixAndQuaternionAlgebra() {
        let a = simd_float3(1, 0, 0)
        let b = simd_float3(0, 1, 0)
        XCTAssertEqual(simd_cross(a, b), simd_float3(0, 0, 1))
        XCTAssertEqual(simd_dot(a, b), 0, accuracy: 1e-5)

        let q = simd_quatf(angle: .pi / 2, axis: simd_float3(0, 0, 1))
        let rotated = q.act(a)
        XCTAssertEqual(rotated.x, 0, accuracy: 1e-4)
        XCTAssertEqual(rotated.y, 1, accuracy: 1e-4)

        let m = q.rotationMatrix4x4
        let inv = m.inverse
        let prod = m * inv
        XCTAssertEqual(prod[0].x, 1, accuracy: 1e-4)
        XCTAssertEqual(prod[1].y, 1, accuracy: 1e-4)
    }

    func testVisionAndMapKitDeepenedAPIs() async throws {
        OpenPeachVisionMockBus.shared.setFixtures(
            barcodes: [VNBarcodeObservation(symbology: .qr, payloadStringValue: "OPENPEACH-QR")],
            texts: [VNRecognizedTextObservation(candidates: [VNRecognizedText(string: "Hello Vision")])],
            rectangles: [VNRectangleObservation(boundingBox: CGRect(x: 0.1, y: 0.2, width: 0.6, height: 0.4))]
        )
        let barcodeReq = VNDetectBarcodesRequest()
        let textReq = VNRecognizeTextRequest()
        let rectReq = VNDetectRectanglesRequest()
        let handler = VNImageRequestHandler(data: Data([0, 1, 2, 3]))
        try handler.perform([barcodeReq, textReq, rectReq])

        XCTAssertEqual((barcodeReq.results?.first as? VNBarcodeObservation)?.payloadStringValue, "OPENPEACH-QR")
        XCTAssertEqual((textReq.results?.first as? VNRecognizedTextObservation)?.topCandidates(1).first?.string, "Hello Vision")
        XCTAssertEqual(rectReq.results?.count, 1)

        let searchReq = MKLocalSearch.Request(naturalLanguageQuery: "Apple Park")
        let searchRes = try await MKLocalSearch(request: searchReq).start()
        XCTAssertEqual(searchRes.mapItems.first?.name, "Apple Park")
        let poly = MKPolyline(coordinates: [CLLocationCoordinate2D(latitude: 37.33, longitude: -122.01)])
        XCTAssertEqual(poly.coordinates.count, 1)
    }
}
