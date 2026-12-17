import Combine
import Foundation
import OSLog
import Testing
import UniformTypeIdentifiers

@Suite("Apple Shims (UniformTypeIdentifiers, OSLog & Combine)")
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

    // MARK: - Combine

    private enum SampleError: Error, Equatable {
        case boom
    }

    private final class CounterModel: ObservableObject {
        @Published var count: Int = 0
        var assignedLabel: String = ""
    }

    @Test("Combine subjects, cancellables, and ObservableObject/@Published")
    func combineSubjectsCancellablesAndPublished() {
        var bag = Set<AnyCancellable>()
        var listBag: [AnyCancellable] = []

        let passthrough = PassthroughSubject<Int, Never>()
        var seen: [Int] = []
        passthrough.sink { seen.append($0) }.store(in: &bag)
        passthrough.send(1)
        passthrough.send(2)
        bag.removeAll()
        passthrough.send(3)
        #expect(seen == [1, 2])

        let current = CurrentValueSubject<String, Never>("init")
        var values: [String] = []
        current.sink { values.append($0) }.store(in: &listBag)
        current.value = "next"
        #expect(values == ["init", "next"])

        let model = CounterModel()
        var willChangeCount = 0
        var publishedValues: [Int] = []
        model.objectWillChange.sink { willChangeCount += 1 }.store(in: &bag)
        model.$count.sink { publishedValues.append($0) }.store(in: &bag)
        model.count = 10
        model.count = 20
        #expect(willChangeCount == 2)
        #expect(publishedValues == [0, 10, 20])

        Just("assigned").assign(to: \.assignedLabel, on: model).store(in: &bag)
        #expect(model.assignedLabel == "assigned")

        Just(99).assign(to: &model.$count)
        #expect(model.count == 99)
    }

    @Test("Combine publishers (Just, Empty, Fail, Future, Deferred) and operators")
    func combinePublishersAndOperators() {
        var bag = Set<AnyCancellable>()

        // Empty & Fail
        var emptyFinished = false
        Empty<Int, Never>().sink(
            receiveCompletion: { if case .finished = $0 { emptyFinished = true } },
            receiveValue: { _ in }
        ).store(in: &bag)
        #expect(emptyFinished)

        var failedError: SampleError?
        Fail<Int, SampleError>(error: .boom).sink(
            receiveCompletion: { if case .failure(let e) = $0 { failedError = e } },
            receiveValue: { _ in }
        ).store(in: &bag)
        #expect(failedError == .boom)

        // Future & Deferred
        var futureValue: Int?
        Future<Int, Never> { promise in promise(.success(42)) }
            .sink { futureValue = $0 }
            .store(in: &bag)
        #expect(futureValue == 42)

        var deferredCalls = 0
        let deferred = Deferred { () -> Just<Int> in
            deferredCalls += 1
            return Just(7)
        }
        #expect(deferredCalls == 0)
        var deferredOut: Int?
        deferred.sink { deferredOut = $0 }.store(in: &bag)
        #expect(deferredCalls == 1)
        #expect(deferredOut == 7)

        // map, compactMap, filter, removeDuplicates, dropFirst, prefix, eraseToAnyPublisher
        let input = PassthroughSubject<String, Never>()
        var transformed: [Int] = []
        let erased: AnyPublisher<Int, Never> = input
            .compactMap { Int($0) }
            .filter { $0 > 0 }
            .removeDuplicates()
            .dropFirst(1)
            .prefix(2)
            .map { $0 * 10 }
            .receive(on: ImmediateScheduler.shared)
            .subscribe(on: ImmediateScheduler.shared)
            .eraseToAnyPublisher()
        erased.sink { transformed.append($0) }.store(in: &bag)
        for item in ["bad", "-1", "1", "1", "2", "2", "3", "4"] {
            input.send(item)
        }
        #expect(transformed == [20, 30])

        // flatMap, combineLatest, merge, zip, debounce, delay
        let flatIn = PassthroughSubject<Int, Never>()
        var flatOut: [Int] = []
        flatIn.flatMap { Just($0 + 1) }.sink { flatOut.append($0) }.store(in: &bag)
        flatIn.send(5)
        flatIn.send(6)
        #expect(flatOut == [6, 7])

        let a = PassthroughSubject<Int, Never>()
        let b = PassthroughSubject<String, Never>()
        var combined: [String] = []
        a.combineLatest(b).sink { combined.append("\($0.0)-\($0.1)") }.store(in: &bag)
        a.send(1)
        b.send("x")
        a.send(2)
        #expect(combined == ["1-x", "2-x"])

        let m1 = PassthroughSubject<Int, Never>()
        let m2 = PassthroughSubject<Int, Never>()
        var merged: [Int] = []
        m1.merge(with: m2).sink { merged.append($0) }.store(in: &bag)
        m1.send(10)
        m2.send(20)
        #expect(merged == [10, 20])

        let z1 = PassthroughSubject<Int, Never>()
        let z2 = PassthroughSubject<String, Never>()
        var zipped: [String] = []
        z1.zip(z2).sink { zipped.append("\($0.0):\($0.1)") }.store(in: &bag)
        z1.send(1)
        z1.send(2)
        z2.send("a")
        z2.send("b")
        #expect(zipped == ["1:a", "2:b"])

        var debounced: [Int] = []
        Just(123)
            .debounce(for: .milliseconds(10), scheduler: ImmediateScheduler.shared)
            .delay(for: .milliseconds(5), scheduler: ImmediateScheduler.shared)
            .sink { debounced.append($0) }
            .store(in: &bag)
        #expect(debounced == [123])
    }
}
