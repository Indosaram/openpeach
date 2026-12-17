import Foundation
import OSLog
import Testing
import UniformTypeIdentifiers

@Suite("Apple Shims (UniformTypeIdentifiers & OSLog)")
struct AppleShimTests {
    // MARK: - UniformTypeIdentifiers

    @Test("UTType standard constants and transitive conformance")
    func utTypeStandardConstantsAndConformance() {
        #expect(UTType.plainText.identifier == "public.plain-text")
        #expect(UTType.utf8PlainText.identifier == "public.utf8-plain-text")
        #expect(UTType.json.identifier == "public.json")
        #expect(UTType.png.identifier == "public.png")
        #expect(UTType.jpeg.identifier == "public.jpeg")
        #expect(UTType.pdf.identifier == "com.adobe.pdf")
        #expect(UTType.html.identifier == "public.html")
        #expect(UTType.commaSeparatedText.identifier == "public.comma-separated-values-text")
        #expect(UTType.fileURL.identifier == "public.file-url")

        #expect(UTType.png.conforms(to: .image))
        #expect(UTType.png.conforms(to: .data))
        #expect(UTType.png.conforms(to: .content))
        #expect(UTType.png.conforms(to: .item))
        #expect(!UTType.png.conforms(to: .plainText))

        #expect(UTType.utf8PlainText.conforms(to: .plainText))
        #expect(UTType.commaSeparatedText.conforms(to: .plainText))
        #expect(UTType.fileURL.conforms(to: .url))
        #expect(UTType.fileURL.conforms(to: .data))
    }

    @Test("UTType filename extension, MIME type lookups, and preferred tags")
    func utTypeLookupsAndPreferredTags() {
        #expect(UTType(filenameExtension: "png") == .png)
        #expect(UTType(filenameExtension: ".JPG") == .jpeg)
        #expect(UTType(filenameExtension: "json") == .json)
        #expect(UTType(filenameExtension: "csv") == .commaSeparatedText)
        #expect(UTType(filenameExtension: "pdf") == .pdf)
        #expect(UTType(filenameExtension: "html") == .html)
        #expect(UTType(filenameExtension: "png", conformingTo: .plainText) == nil)

        #expect(UTType(mimeType: "image/png") == .png)
        #expect(UTType(mimeType: "application/json") == .json)
        #expect(UTType(mimeType: "text/csv") == .commaSeparatedText)
        #expect(UTType(mimeType: "application/pdf") == .pdf)

        #expect(UTType.png.preferredFilenameExtension == "png")
        #expect(UTType.png.preferredMIMEType == "image/png")
        #expect(UTType.json.preferredFilenameExtension == "json")
        #expect(UTType.json.preferredMIMEType == "application/json")
    }

    @Test("UTType exportedAs, importedAs, Hashable, and Codable")
    func utTypeExportedImportedHashableAndCodable() throws {
        let donut = UTType(exportedAs: "com.example.apple-samplecode.donut", conformingTo: .data)
        #expect(donut.identifier == "com.example.apple-samplecode.donut")
        #expect(donut.conforms(to: .data))
        #expect(donut.conforms(to: .item))

        let imported = UTType(importedAs: "com.example.apple-samplecode.donut")
        #expect(donut == imported)

        let set: Set<UTType> = [donut, imported, .json]
        #expect(set.count == 2)

        let encoded = try JSONEncoder().encode(donut)
        let decoded = try JSONDecoder().decode(UTType.self, from: encoded)
        #expect(decoded == donut)
    }

    // MARK: - OSLog

    @Test("OSLog Logger levels, privacy redaction, and disabled log")
    func osLogLoggerLevelsAndPrivacyInterpolation() {
        OSLogStore.clear()
        let logger = Logger(subsystem: "com.openpeach.test", category: "Shims")
        let count = 42
        let secret = "token-123"

        logger.log("Default log \(count)")
        logger.trace("Trace \(count, privacy: .public)")
        logger.debug("Debug \(secret, privacy: .private)")
        logger.info("Info \(count, privacy: .auto)")
        logger.notice("Notice")
        logger.warning("Warning")
        logger.error("Error")
        logger.critical("Critical")
        logger.fault("Fault")

        let records = OSLogStore.recentRecords()
        #expect(records.count == 9)
        #expect(records[0].subsystem == "com.openpeach.test")
        #expect(records[0].category == "Shims")
        #expect(records[0].message == "Default log 42")
        #expect(records[1].message == "Trace 42")
        #expect(records[2].message == "Debug <private>")
        #expect(records[3].level == .info)
        #expect(records[3].message == "Info 42")
        #expect(records[8].level == .fault)

        let osLog = OSLog(subsystem: "sub", category: "cat")
        let fromOSLog = Logger(osLog)
        fromOSLog.info("From OSLog")
        #expect(OSLogStore.recentRecords().last?.subsystem == "sub")
        #expect(OSLogStore.recentRecords().last?.category == "cat")

        let disabled = Logger(OSLog.disabled)
        let beforeCount = OSLogStore.recentRecords().count
        disabled.error("Should not record")
        #expect(OSLogStore.recentRecords().count == beforeCount)
    }
}
