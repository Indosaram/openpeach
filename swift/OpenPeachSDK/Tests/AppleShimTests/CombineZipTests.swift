import Combine
import Testing

@Suite("Combine Publishers.Zip")
struct CombineZipTests {
    private final class Token {
        let id: Int
        init(_ id: Int) { self.id = id }
    }

    private enum TestError: Error, Equatable {
        case boom
    }

    @Test("Exact FIFO ordering across asymmetric bursts, compaction threshold, and optional outputs")
    func fifoOrderingAndCompaction() {
        let a = PassthroughSubject<Int?, Never>()
        let b = PassthroughSubject<Int, Never>()
        var received: [(Int?, Int)] = []
        var completed = false

        let cancellable = a.zip(b).sink(
            receiveCompletion: { completion in
                if case .finished = completion { completed = true }
            },
            receiveValue: { received.append($0) }
        )

        // Push 2,500 items to A (crossing the 1,024 compaction threshold multiple times)
        // including nil values to verify nested Optional<Element> handling.
        for i in 0..<2500 {
            a.send(i % 3 == 0 ? nil : i)
        }
        // Drain 1,500 (triggers head >= 1024 && head * 2 >= storage.count compaction)
        for i in 0..<1500 {
            b.send(i)
        }
        #expect(received.count == 1500)

        // Interleave more bursts in reverse direction
        for i in 1500..<3000 {
            b.send(i)
        }
        #expect(received.count == 2500)

        for i in 2500..<3000 {
            a.send(i % 3 == 0 ? nil : i)
        }
        #expect(received.count == 3000)

        for i in 0..<3000 {
            let expectedA: Int? = (i % 3 == 0) ? nil : i
            #expect(received[i].0 == expectedA)
            #expect(received[i].1 == i)
        }
        #expect(!completed)

        a.send(completion: .finished)
        #expect(completed)
        cancellable.cancel()
    }

    @Test("Completion semantics when shorter upstream finishes with buffered items vs empty")
    func completionSemantics() {
        // Case 1: A finishes while it still has buffered items; must drain them before finishing.
        do {
            let a = PassthroughSubject<Int, Never>()
            let b = PassthroughSubject<String, Never>()
            var pairs: [String] = []
            var finished = false

            let c = a.zip(b).sink(
                receiveCompletion: { if case .finished = $0 { finished = true } },
                receiveValue: { pairs.append("\($0.0):\($0.1)") }
            )

            a.send(1)
            a.send(2)
            a.send(completion: .finished)
            #expect(!finished)
            #expect(pairs.isEmpty)

            b.send("x")
            #expect(pairs == ["1:x"])
            #expect(!finished)

            b.send("y")
            #expect(pairs == ["1:x", "2:y"])
            #expect(finished)

            // Subsequent sends after finish are ignored.
            b.send("z")
            #expect(pairs == ["1:x", "2:y"])
            c.cancel()
        }

        // Case 2: B finishes while empty and A has buffered items; finishes immediately and drops A's buffer.
        do {
            let a = PassthroughSubject<Token, Never>()
            let b = PassthroughSubject<Int, Never>()
            var finished = false
            weak var weakBuffered: Token?

            let c = a.zip(b).sink(
                receiveCompletion: { if case .finished = $0 { finished = true } },
                receiveValue: { _ in }
            )

            do {
                let tok = Token(42)
                weakBuffered = tok
                a.send(tok)
            }
            #expect(weakBuffered != nil)

            b.send(completion: .finished)
            #expect(finished)
            #expect(weakBuffered == nil)
            c.cancel()
        }
    }

    @Test("Reference-type elements deallocate immediately after pop, cancel, and failure")
    func referenceDeallocation() {
        // 1. Immediate deallocation after pop (before compaction threshold is reached).
        do {
            let a = PassthroughSubject<Token, Never>()
            let b = PassthroughSubject<Int, Never>()
            var seenIds: [Int] = []
            weak var firstWeak: Token?
            weak var secondWeak: Token?

            let c = a.zip(b).sink { pair in
                seenIds.append(pair.0.id)
            }

            do {
                let t1 = Token(1)
                let t2 = Token(2)
                firstWeak = t1
                secondWeak = t2
                a.send(t1)
                a.send(t2)
            }
            #expect(firstWeak != nil)
            #expect(secondWeak != nil)

            // Pop only the first item; t1 must be released immediately while t2 stays buffered.
            b.send(10)
            #expect(seenIds == [1])
            #expect(firstWeak == nil)
            #expect(secondWeak != nil)

            // Cancel must immediately release remaining buffered item t2.
            c.cancel()
            #expect(secondWeak == nil)

            // Sends after cancel are ignored.
            b.send(20)
            #expect(seenIds == [1])
        }

        // 2. Immediate deallocation on upstream failure.
        do {
            let a = PassthroughSubject<Token, TestError>()
            let b = PassthroughSubject<Int, TestError>()
            var receivedError: TestError?
            weak var bufferedWeak: Token?

            let c = a.zip(b).sink(
                receiveCompletion: { completion in
                    if case .failure(let err) = completion { receivedError = err }
                },
                receiveValue: { _ in }
            )

            do {
                let t = Token(99)
                bufferedWeak = t
                a.send(t)
            }
            #expect(bufferedWeak != nil)

            b.send(completion: .failure(.boom))
            #expect(receivedError == .boom)
            #expect(bufferedWeak == nil)
            c.cancel()
        }
    }

    @Test("Bursty asymmetric 20,000 and 50,000 item zip throughput and integrity")
    func burstyAsymmetricLargeZip() {
        for count in [20_000, 50_000] {
            let a = PassthroughSubject<Int, Never>()
            let b = PassthroughSubject<Int, Never>()
            var checksum = 0
            var receivedCount = 0

            let c = a.zip(b).sink { pair in
                receivedCount += 1
                checksum &+= pair.0 ^ (pair.1 &* 31)
            }

            for i in 0..<count {
                a.send(i)
            }
            for i in 0..<count {
                b.send(i)
            }

            #expect(receivedCount == count)
            var expectedChecksum = 0
            for i in 0..<count {
                expectedChecksum &+= i ^ (i &* 31)
            }
            #expect(checksum == expectedChecksum)
            c.cancel()
        }
    }
}
