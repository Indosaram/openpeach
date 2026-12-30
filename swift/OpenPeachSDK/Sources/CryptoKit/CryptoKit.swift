// Clean-room Swift 6 implementation of Apple CryptoKit:
// - FIPS 180-4 SHA256, SHA384, SHA512
// - RFC 2104 HMAC<H>
// - SymmetricKey & SymmetricKeySize
// - FIPS 197 + NIST SP 800-38D AES.GCM (AES-128 / AES-192 / AES-256)
// - NIST P-256 (secp256r1) ECDSA Signing & ECDH Key Agreement + HKDF/X9.63 KDF
// - Simulated SecureEnclave (runtime opt-in, default off, app/simulator/keyType-bound
//   dataRepresentation, LAContext authentication enforcement)

import Foundation
import LocalAuthentication

// MARK: - Errors & Constant-Time Utilities

public enum CryptoKitError: Error, Equatable, Sendable {
    case incorrectKeySize
    case incorrectParameterSize
    case authenticationFailure
    case underlyingCoreCryptoError(error: Int32)
    case secureEnclaveUnavailable
    case authenticationRequired
    case invalidDataRepresentation
}

@inline(never)
internal func constantTimeEquals(_ a: [UInt8], _ b: [UInt8]) -> Bool {
    guard a.count == b.count else { return false }
    var diff: UInt8 = 0
    for i in 0..<a.count {
        diff |= a[i] ^ b[i]
    }
    return diff == 0
}

internal func generateRandomBytes(count: Int) -> [UInt8] {
    var rng = SystemRandomNumberGenerator()
    var out = [UInt8](repeating: 0, count: count)
    for i in 0..<count {
        out[i] = UInt8.random(in: 0...255, using: &rng)
    }
    return out
}

internal func hexString(from bytes: [UInt8]) -> String {
    let hexChars: [UInt8] = Array("0123456789abcdef".utf8)
    var out = [UInt8]()
    out.reserveCapacity(bytes.count * 2)
    for b in bytes {
        out.append(hexChars[Int(b >> 4)])
        out.append(hexChars[Int(b & 0x0f)])
    }
    return String(decoding: out, as: UTF8.self)
}

// MARK: - Digest & HashFunction Protocols

public protocol Digest: Hashable, ContiguousBytes, Sequence, CustomStringConvertible, Sendable
where Element == UInt8 {
    static var byteCount: Int { get }
}

public protocol HashFunction: Sendable {
    associatedtype Digest: CryptoKit.Digest
    static var blockByteCount: Int { get }
    static var byteCount: Int { get }
    init()
    mutating func update(bufferPointer: UnsafeRawBufferPointer)
    mutating func update<D: DataProtocol>(data: D)
    func finalize() -> Digest
    static func hash<D: DataProtocol>(data: D) -> Digest
}

extension HashFunction {
    public static var byteCount: Int { Digest.byteCount }

    public mutating func update<D: DataProtocol>(data: D) {
        for region in data.regions {
            region.withUnsafeBytes { ptr in
                self.update(bufferPointer: ptr)
            }
        }
    }

    public static func hash<D: DataProtocol>(data: D) -> Digest {
        var hasher = Self()
        hasher.update(data: data)
        return hasher.finalize()
    }
}

// MARK: - FIPS 180-4 SHA-256

public struct SHA256Digest: Digest, Sendable {
    public static let byteCount: Int = 32
    internal let bytes: [UInt8]

    internal init(bytes: [UInt8]) {
        self.bytes = bytes
    }

    public func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try bytes.withUnsafeBytes(body)
    }

    public func makeIterator() -> IndexingIterator<[UInt8]> {
        bytes.makeIterator()
    }

    public var description: String {
        hexString(from: bytes)
    }

    public static func == (lhs: SHA256Digest, rhs: SHA256Digest) -> Bool {
        constantTimeEquals(lhs.bytes, rhs.bytes)
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(bytes)
    }
}

public struct SHA256: HashFunction, Sendable {
    public typealias Digest = SHA256Digest
    public static let blockByteCount: Int = 64

    private static let k: [UInt32] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]

    private var state: [UInt32] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]
    private var buffer: [UInt8] = []
    private var totalBitLength: UInt64 = 0

    public init() {
        buffer.reserveCapacity(64)
    }

    @inline(__always)
    private static func rotr(_ x: UInt32, _ n: UInt32) -> UInt32 {
        (x >> n) | (x << (32 - n))
    }

    private mutating func compress(_ block: [UInt8], offset: Int) {
        var w = [UInt32](repeating: 0, count: 64)
        for i in 0..<16 {
            let j = offset + i * 4
            w[i] = (UInt32(block[j]) << 24)
                | (UInt32(block[j + 1]) << 16)
                | (UInt32(block[j + 2]) << 8)
                | UInt32(block[j + 3])
        }
        for i in 16..<64 {
            let s0 = Self.rotr(w[i - 15], 7) ^ Self.rotr(w[i - 15], 18) ^ (w[i - 15] >> 3)
            let s1 = Self.rotr(w[i - 2], 17) ^ Self.rotr(w[i - 2], 19) ^ (w[i - 2] >> 10)
            w[i] = w[i - 16] &+ s0 &+ w[i - 7] &+ s1
        }

        var a = state[0]
        var b = state[1]
        var c = state[2]
        var d = state[3]
        var e = state[4]
        var f = state[5]
        var g = state[6]
        var h = state[7]

        for i in 0..<64 {
            let S1 = Self.rotr(e, 6) ^ Self.rotr(e, 11) ^ Self.rotr(e, 25)
            let ch = (e & f) ^ ((~e) & g)
            let temp1 = h &+ S1 &+ ch &+ Self.k[i] &+ w[i]
            let S0 = Self.rotr(a, 2) ^ Self.rotr(a, 13) ^ Self.rotr(a, 22)
            let maj = (a & b) ^ (a & c) ^ (b & c)
            let temp2 = S0 &+ maj

            h = g
            g = f
            f = e
            e = d &+ temp1
            d = c
            c = b
            b = a
            a = temp1 &+ temp2
        }

        state[0] = state[0] &+ a
        state[1] = state[1] &+ b
        state[2] = state[2] &+ c
        state[3] = state[3] &+ d
        state[4] = state[4] &+ e
        state[5] = state[5] &+ f
        state[6] = state[6] &+ g
        state[7] = state[7] &+ h
    }

    public mutating func update(bufferPointer: UnsafeRawBufferPointer) {
        guard bufferPointer.count > 0 else { return }
        let input = Array(bufferPointer)
        totalBitLength &+= UInt64(input.count) &* 8
        buffer.append(contentsOf: input)
        var offset = 0
        while buffer.count - offset >= 64 {
            compress(buffer, offset: offset)
            offset += 64
        }
        if offset > 0 {
            buffer.removeFirst(offset)
        }
    }

    public func finalize() -> SHA256Digest {
        var copy = self
        copy.buffer.append(0x80)
        while (copy.buffer.count % 64) != 56 {
            copy.buffer.append(0x00)
        }
        let bitLen = copy.totalBitLength
        for shift in stride(from: 56, through: 0, by: -8) {
            copy.buffer.append(UInt8(truncatingIfNeeded: bitLen >> shift))
        }
        var offset = 0
        while offset < copy.buffer.count {
            copy.compress(copy.buffer, offset: offset)
            offset += 64
        }
        var out = [UInt8](repeating: 0, count: 32)
        for i in 0..<8 {
            let word = copy.state[i]
            out[i * 4] = UInt8(truncatingIfNeeded: word >> 24)
            out[i * 4 + 1] = UInt8(truncatingIfNeeded: word >> 16)
            out[i * 4 + 2] = UInt8(truncatingIfNeeded: word >> 8)
            out[i * 4 + 3] = UInt8(truncatingIfNeeded: word)
        }
        return SHA256Digest(bytes: out)
    }
}

// MARK: - FIPS 180-4 SHA-384 & SHA-512

public struct SHA384Digest: Digest, Sendable {
    public static let byteCount: Int = 48
    internal let bytes: [UInt8]

    internal init(bytes: [UInt8]) {
        self.bytes = bytes
    }

    public func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try bytes.withUnsafeBytes(body)
    }

    public func makeIterator() -> IndexingIterator<[UInt8]> {
        bytes.makeIterator()
    }

    public var description: String {
        hexString(from: bytes)
    }

    public static func == (lhs: SHA384Digest, rhs: SHA384Digest) -> Bool {
        constantTimeEquals(lhs.bytes, rhs.bytes)
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(bytes)
    }
}

public struct SHA512Digest: Digest, Sendable {
    public static let byteCount: Int = 64
    internal let bytes: [UInt8]

    internal init(bytes: [UInt8]) {
        self.bytes = bytes
    }

    public func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try bytes.withUnsafeBytes(body)
    }

    public func makeIterator() -> IndexingIterator<[UInt8]> {
        bytes.makeIterator()
    }

    public var description: String {
        hexString(from: bytes)
    }

    public static func == (lhs: SHA512Digest, rhs: SHA512Digest) -> Bool {
        constantTimeEquals(lhs.bytes, rhs.bytes)
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(bytes)
    }
}

private struct SHA512Core: Sendable {
    private static let k: [UInt64] = [
        0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc,
        0x3956c25bf348b538, 0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118,
        0xd807aa98a3030242, 0x12835b0145706fbe, 0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2,
        0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235, 0xc19bf174cf692694,
        0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65,
        0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5,
        0x983e5152ee66dfab, 0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4,
        0xc6e00bf33da88fc2, 0xd5a79147930aa725, 0x06ca6351e003826f, 0x142929670a0e6e70,
        0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed, 0x53380d139d95b3df,
        0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
        0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30,
        0xd192e819d6ef5218, 0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8,
        0x19a4c116b8d2d0c8, 0x1e376c085141ab53, 0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8,
        0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373, 0x682e6ff3d6b2b8a3,
        0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec,
        0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b,
        0xca273eceea26619c, 0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178,
        0x06f067aa72176fba, 0x0a637dc5a2c898a6, 0x113f9804bef90dae, 0x1b710b35131c471b,
        0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc, 0x431d67c49c100d4c,
        0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817,
    ]

    private var state: [UInt64]
    private var buffer: [UInt8] = []
    private var totalBitLengthLow: UInt64 = 0
    private var totalBitLengthHigh: UInt64 = 0

    init(initialState: [UInt64]) {
        self.state = initialState
        self.buffer.reserveCapacity(128)
    }

    @inline(__always)
    private static func rotr(_ x: UInt64, _ n: UInt64) -> UInt64 {
        (x >> n) | (x << (64 - n))
    }

    private mutating func compress(_ block: [UInt8], offset: Int) {
        var w = [UInt64](repeating: 0, count: 80)
        for i in 0..<16 {
            let j = offset + i * 8
            w[i] = (UInt64(block[j]) << 56)
                | (UInt64(block[j + 1]) << 48)
                | (UInt64(block[j + 2]) << 40)
                | (UInt64(block[j + 3]) << 32)
                | (UInt64(block[j + 4]) << 24)
                | (UInt64(block[j + 5]) << 16)
                | (UInt64(block[j + 6]) << 8)
                | UInt64(block[j + 7])
        }
        for i in 16..<80 {
            let s0 = Self.rotr(w[i - 15], 1) ^ Self.rotr(w[i - 15], 8) ^ (w[i - 15] >> 7)
            let s1 = Self.rotr(w[i - 2], 19) ^ Self.rotr(w[i - 2], 61) ^ (w[i - 2] >> 6)
            w[i] = w[i - 16] &+ s0 &+ w[i - 7] &+ s1
        }

        var a = state[0]
        var b = state[1]
        var c = state[2]
        var d = state[3]
        var e = state[4]
        var f = state[5]
        var g = state[6]
        var h = state[7]

        for i in 0..<80 {
            let S1 = Self.rotr(e, 14) ^ Self.rotr(e, 18) ^ Self.rotr(e, 41)
            let ch = (e & f) ^ ((~e) & g)
            let temp1 = h &+ S1 &+ ch &+ Self.k[i] &+ w[i]
            let S0 = Self.rotr(a, 28) ^ Self.rotr(a, 34) ^ Self.rotr(a, 39)
            let maj = (a & b) ^ (a & c) ^ (b & c)
            let temp2 = S0 &+ maj

            h = g
            g = f
            f = e
            e = d &+ temp1
            d = c
            c = b
            b = a
            a = temp1 &+ temp2
        }

        state[0] = state[0] &+ a
        state[1] = state[1] &+ b
        state[2] = state[2] &+ c
        state[3] = state[3] &+ d
        state[4] = state[4] &+ e
        state[5] = state[5] &+ f
        state[6] = state[6] &+ g
        state[7] = state[7] &+ h
    }

    mutating func update(bufferPointer: UnsafeRawBufferPointer) {
        guard bufferPointer.count > 0 else { return }
        let input = Array(bufferPointer)
        let addBits = UInt64(input.count) &* 8
        let (newLow, overflow) = totalBitLengthLow.addingReportingOverflow(addBits)
        totalBitLengthLow = newLow
        if overflow {
            totalBitLengthHigh &+= 1
        }
        totalBitLengthHigh &+= UInt64(input.count) >> 61

        buffer.append(contentsOf: input)
        var offset = 0
        while buffer.count - offset >= 128 {
            compress(buffer, offset: offset)
            offset += 128
        }
        if offset > 0 {
            buffer.removeFirst(offset)
        }
    }

    func finalizeBytes(wordCount: Int) -> [UInt8] {
        var copy = self
        copy.buffer.append(0x80)
        while (copy.buffer.count % 128) != 112 {
            copy.buffer.append(0x00)
        }
        for shift in stride(from: 56, through: 0, by: -8) {
            copy.buffer.append(UInt8(truncatingIfNeeded: copy.totalBitLengthHigh >> shift))
        }
        for shift in stride(from: 56, through: 0, by: -8) {
            copy.buffer.append(UInt8(truncatingIfNeeded: copy.totalBitLengthLow >> shift))
        }
        var offset = 0
        while offset < copy.buffer.count {
            copy.compress(copy.buffer, offset: offset)
            offset += 128
        }
        var out = [UInt8](repeating: 0, count: wordCount * 8)
        for i in 0..<wordCount {
            let word = copy.state[i]
            for j in 0..<8 {
                out[i * 8 + j] = UInt8(truncatingIfNeeded: word >> UInt64((7 - j) * 8))
            }
        }
        return out
    }
}

public struct SHA384: HashFunction, Sendable {
    public typealias Digest = SHA384Digest
    public static let blockByteCount: Int = 128

    private var core: SHA512Core

    public init() {
        core = SHA512Core(initialState: [
            0xcbbb9d5dc1059ed8, 0x629a292a367cd507, 0x9159015a3070dd17, 0x152fecd8f70e5939,
            0x67332667ffc00b31, 0x8eb44a8768581511, 0xdb0c2e0d64f98fa7, 0x47b5481dbefa4fa4,
        ])
    }

    public mutating func update(bufferPointer: UnsafeRawBufferPointer) {
        core.update(bufferPointer: bufferPointer)
    }

    public func finalize() -> SHA384Digest {
        SHA384Digest(bytes: core.finalizeBytes(wordCount: 6))
    }
}

public struct SHA512: HashFunction, Sendable {
    public typealias Digest = SHA512Digest
    public static let blockByteCount: Int = 128

    private var core: SHA512Core

    public init() {
        core = SHA512Core(initialState: [
            0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
            0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
        ])
    }

    public mutating func update(bufferPointer: UnsafeRawBufferPointer) {
        core.update(bufferPointer: bufferPointer)
    }

    public func finalize() -> SHA512Digest {
        SHA512Digest(bytes: core.finalizeBytes(wordCount: 8))
    }
}

// MARK: - SymmetricKey

public struct SymmetricKeySize: Equatable, Sendable {
    public let bitCount: Int

    public init(bitCount: Int) {
        self.bitCount = bitCount
    }

    public static var bits128: SymmetricKeySize { SymmetricKeySize(bitCount: 128) }
    public static var bits192: SymmetricKeySize { SymmetricKeySize(bitCount: 192) }
    public static var bits256: SymmetricKeySize { SymmetricKeySize(bitCount: 256) }
}

public struct SymmetricKey: ContiguousBytes, Equatable, Sendable {
    internal let bytes: [UInt8]

    public var bitCount: Int { bytes.count * 8 }

    public init(size: SymmetricKeySize) {
        let byteCount = max(0, (size.bitCount + 7) / 8)
        self.bytes = generateRandomBytes(count: byteCount)
    }

    public init<D: ContiguousBytes>(data: D) {
        self.bytes = data.withUnsafeBytes { Array($0) }
    }

    public func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try bytes.withUnsafeBytes(body)
    }

    public static func == (lhs: SymmetricKey, rhs: SymmetricKey) -> Bool {
        constantTimeEquals(lhs.bytes, rhs.bytes)
    }
}

// MARK: - RFC 2104 HMAC<H>

public struct HashedAuthenticationCode<H: HashFunction>: ContiguousBytes, Equatable, CustomStringConvertible, Sendable {
    internal let bytes: [UInt8]

    public static var byteCount: Int { H.Digest.byteCount }

    internal init(bytes: [UInt8]) {
        self.bytes = bytes
    }

    public func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try bytes.withUnsafeBytes(body)
    }

    public var description: String {
        hexString(from: bytes)
    }

    public static func == (lhs: HashedAuthenticationCode<H>, rhs: HashedAuthenticationCode<H>) -> Bool {
        constantTimeEquals(lhs.bytes, rhs.bytes)
    }

    public static func == <D: DataProtocol>(lhs: HashedAuthenticationCode<H>, rhs: D) -> Bool {
        constantTimeEquals(lhs.bytes, Array(rhs))
    }
}

public struct HMAC<H: HashFunction>: Sendable {
    public typealias MAC = HashedAuthenticationCode<H>

    private var innerHasher: H
    private let outerKeyPad: [UInt8]

    public init(key: SymmetricKey) {
        let blockSize = H.blockByteCount
        var keyBytes = key.bytes
        if keyBytes.count > blockSize {
            let hashed = H.hash(data: Data(keyBytes))
            keyBytes = hashed.withUnsafeBytes { Array($0) }
        }
        if keyBytes.count < blockSize {
            keyBytes.append(contentsOf: repeatElement(0, count: blockSize - keyBytes.count))
        }
        var innerPad = [UInt8](repeating: 0, count: blockSize)
        var outerPad = [UInt8](repeating: 0, count: blockSize)
        for i in 0..<blockSize {
            innerPad[i] = keyBytes[i] ^ 0x36
            outerPad[i] = keyBytes[i] ^ 0x5c
        }
        var inner = H()
        inner.update(data: Data(innerPad))
        self.innerHasher = inner
        self.outerKeyPad = outerPad
    }

    public mutating func update<D: DataProtocol>(data: D) {
        innerHasher.update(data: data)
    }

    public func finalize() -> HashedAuthenticationCode<H> {
        let innerDigest = innerHasher.finalize()
        let innerBytes = innerDigest.withUnsafeBytes { Array($0) }
        var outer = H()
        outer.update(data: Data(outerKeyPad))
        outer.update(data: Data(innerBytes))
        let outerDigest = outer.finalize()
        return HashedAuthenticationCode<H>(bytes: outerDigest.withUnsafeBytes { Array($0) })
    }

    public static func authenticationCode<D: DataProtocol>(
        for data: D,
        using key: SymmetricKey
    ) -> HashedAuthenticationCode<H> {
        var hmac = HMAC<H>(key: key)
        hmac.update(data: data)
        return hmac.finalize()
    }

    public static func isValidAuthenticationCode<D: DataProtocol>(
        _ authenticationCode: HashedAuthenticationCode<H>,
        authenticating authenticatedData: D,
        using key: SymmetricKey
    ) -> Bool {
        let expected = Self.authenticationCode(for: authenticatedData, using: key)
        return constantTimeEquals(expected.bytes, authenticationCode.bytes)
    }

    public static func isValidAuthenticationCode<C: ContiguousBytes, D: DataProtocol>(
        _ authenticationCode: C,
        authenticating authenticatedData: D,
        using key: SymmetricKey
    ) -> Bool {
        let expected = Self.authenticationCode(for: authenticatedData, using: key)
        let candidate = authenticationCode.withUnsafeBytes { Array($0) }
        return constantTimeEquals(expected.bytes, candidate)
    }
}

// MARK: - FIPS 197 AES & NIST SP 800-38D AES.GCM

public enum AES {
    private static let sbox: [UInt8] = [
        0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
        0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
        0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
        0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
        0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
        0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
        0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
        0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
        0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
        0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
        0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
        0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
        0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
        0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
        0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
        0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
    ]

    private static let rcon: [UInt8] = [
        0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36,
    ]

    private struct BlockCipher {
        let nr: Int
        let roundKeys: [UInt8]

        init(key: [UInt8]) throws {
            let nk: Int
            switch key.count {
            case 16: nk = 4; nr = 10
            case 24: nk = 6; nr = 12
            case 32: nk = 8; nr = 14
            default: throw CryptoKitError.incorrectKeySize
            }
            var w = [UInt8](repeating: 0, count: 16 * (nr + 1))
            for i in 0..<key.count {
                w[i] = key[i]
            }
            var i = nk
            while i < 4 * (nr + 1) {
                var t0 = w[(i - 1) * 4]
                var t1 = w[(i - 1) * 4 + 1]
                var t2 = w[(i - 1) * 4 + 2]
                var t3 = w[(i - 1) * 4 + 3]
                if i % nk == 0 {
                    let tmp = t0
                    t0 = AES.sbox[Int(t1)] ^ AES.rcon[i / nk]
                    t1 = AES.sbox[Int(t2)]
                    t2 = AES.sbox[Int(t3)]
                    t3 = AES.sbox[Int(tmp)]
                } else if nk > 6 && (i % nk == 4) {
                    t0 = AES.sbox[Int(t0)]
                    t1 = AES.sbox[Int(t1)]
                    t2 = AES.sbox[Int(t2)]
                    t3 = AES.sbox[Int(t3)]
                }
                w[i * 4] = w[(i - nk) * 4] ^ t0
                w[i * 4 + 1] = w[(i - nk) * 4 + 1] ^ t1
                w[i * 4 + 2] = w[(i - nk) * 4 + 2] ^ t2
                w[i * 4 + 3] = w[(i - nk) * 4 + 3] ^ t3
                i += 1
            }
            self.roundKeys = w
        }

        @inline(__always)
        private static func xtime(_ x: UInt8) -> UInt8 {
            ((x << 1) ^ ((x & 0x80) != 0 ? 0x1b : 0x00))
        }

        func encryptBlock(_ input: [UInt8]) -> [UInt8] {
            var s = input
            for i in 0..<16 { s[i] ^= roundKeys[i] }

            for round in 1...nr {
                // SubBytes
                for i in 0..<16 { s[i] = AES.sbox[Int(s[i])] }
                // ShiftRows (column-major layout)
                var t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t
                t = s[2]; s[2] = s[10]; s[10] = t
                t = s[6]; s[6] = s[14]; s[14] = t
                t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t

                // MixColumns (all rounds except last)
                if round < nr {
                    for c in 0..<4 {
                        let idx = c * 4
                        let a0 = s[idx], a1 = s[idx + 1], a2 = s[idx + 2], a3 = s[idx + 3]
                        let u = a0 ^ a1 ^ a2 ^ a3
                        s[idx] = a0 ^ u ^ Self.xtime(a0 ^ a1)
                        s[idx + 1] = a1 ^ u ^ Self.xtime(a1 ^ a2)
                        s[idx + 2] = a2 ^ u ^ Self.xtime(a2 ^ a3)
                        s[idx + 3] = a3 ^ u ^ Self.xtime(a3 ^ a0)
                    }
                }
                // AddRoundKey
                let base = round * 16
                for i in 0..<16 { s[i] ^= roundKeys[base + i] }
            }
            return s
        }
    }

    public enum GCM {
        public struct Nonce: ContiguousBytes, Equatable, Sendable {
            internal let bytes: [UInt8]

            public init() {
                self.bytes = generateRandomBytes(count: 12)
            }

            public init<D: DataProtocol>(data: D) throws {
                let raw = Array(data)
                guard raw.count >= 12 else {
                    throw CryptoKitError.incorrectParameterSize
                }
                self.bytes = raw
            }

            public func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
                try bytes.withUnsafeBytes(body)
            }
        }

        public struct SealedBox: Equatable, Sendable {
            public let nonce: Nonce
            public let ciphertext: Data
            public let tag: Data

            public var combined: Data? {
                guard nonce.bytes.count == 12 else { return nil }
                var out = Data(capacity: 12 + ciphertext.count + tag.count)
                out.append(contentsOf: nonce.bytes)
                out.append(ciphertext)
                out.append(tag)
                return out
            }

            public init<C: DataProtocol, T: DataProtocol>(nonce: Nonce, ciphertext: C, tag: T) throws {
                let t = Data(tag)
                guard t.count == 16 else {
                    throw CryptoKitError.incorrectParameterSize
                }
                self.nonce = nonce
                self.ciphertext = Data(ciphertext)
                self.tag = t
            }

            public init<D: DataProtocol>(combined: D) throws {
                let raw = Array(combined)
                guard raw.count >= 12 + 16 else {
                    throw CryptoKitError.incorrectParameterSize
                }
                self.nonce = try Nonce(data: Data(raw[0..<12]))
                self.ciphertext = Data(raw[12..<(raw.count - 16)])
                self.tag = Data(raw[(raw.count - 16)..<raw.count])
            }
        }

        private static func gf128Mul(_ x: [UInt8], _ y: [UInt8]) -> [UInt8] {
            var zHi: UInt64 = 0
            var zLo: UInt64 = 0
            var vHi = loadBE64(y, 0)
            var vLo = loadBE64(y, 8)
            let xHi = loadBE64(x, 0)
            let xLo = loadBE64(x, 8)

            for i in 0..<128 {
                let bit: Bool
                if i < 64 {
                    bit = ((xHi >> UInt64(63 - i)) & 1) != 0
                } else {
                    bit = ((xLo >> UInt64(127 - i)) & 1) != 0
                }
                if bit {
                    zHi ^= vHi
                    zLo ^= vLo
                }
                let lsb = (vLo & 1) != 0
                vLo = (vLo >> 1) | (vHi << 63)
                vHi = vHi >> 1
                if lsb {
                    vHi ^= 0xe100_0000_0000_0000
                }
            }
            var out = [UInt8](repeating: 0, count: 16)
            storeBE64(zHi, into: &out, offset: 0)
            storeBE64(zLo, into: &out, offset: 8)
            return out
        }

        private static func loadBE64(_ bytes: [UInt8], _ offset: Int) -> UInt64 {
            (UInt64(bytes[offset]) << 56)
                | (UInt64(bytes[offset + 1]) << 48)
                | (UInt64(bytes[offset + 2]) << 40)
                | (UInt64(bytes[offset + 3]) << 32)
                | (UInt64(bytes[offset + 4]) << 24)
                | (UInt64(bytes[offset + 5]) << 16)
                | (UInt64(bytes[offset + 6]) << 8)
                | UInt64(bytes[offset + 7])
        }

        private static func storeBE64(_ val: UInt64, into bytes: inout [UInt8], offset: Int) {
            for i in 0..<8 {
                bytes[offset + i] = UInt8(truncatingIfNeeded: val >> UInt64((7 - i) * 8))
            }
        }

        private static func ghash(h: [UInt8], aad: [UInt8], ciphertext: [UInt8]) -> [UInt8] {
            var y = [UInt8](repeating: 0, count: 16)

            func absorb(_ data: [UInt8]) {
                var offset = 0
                while offset < data.count {
                    let end = min(offset + 16, data.count)
                    for i in 0..<(end - offset) {
                        y[i] ^= data[offset + i]
                    }
                    y = gf128Mul(y, h)
                    offset += 16
                }
            }

            absorb(aad)
            absorb(ciphertext)

            var lenBlock = [UInt8](repeating: 0, count: 16)
            storeBE64(UInt64(aad.count) &* 8, into: &lenBlock, offset: 0)
            storeBE64(UInt64(ciphertext.count) &* 8, into: &lenBlock, offset: 8)
            for i in 0..<16 { y[i] ^= lenBlock[i] }
            y = gf128Mul(y, h)
            return y
        }

        private static func inc32(_ block: inout [UInt8]) {
            var ctr = (UInt32(block[12]) << 24)
                | (UInt32(block[13]) << 16)
                | (UInt32(block[14]) << 8)
                | UInt32(block[15])
            ctr &+= 1
            block[12] = UInt8(truncatingIfNeeded: ctr >> 24)
            block[13] = UInt8(truncatingIfNeeded: ctr >> 16)
            block[14] = UInt8(truncatingIfNeeded: ctr >> 8)
            block[15] = UInt8(truncatingIfNeeded: ctr)
        }

        private static func computeJ0(h: [UInt8], nonce: [UInt8]) -> [UInt8] {
            if nonce.count == 12 {
                var j0 = [UInt8](repeating: 0, count: 16)
                for i in 0..<12 { j0[i] = nonce[i] }
                j0[15] = 1
                return j0
            }
            return ghash(h: h, aad: [], ciphertext: nonce)
        }

        private static func gctr(cipher: BlockCipher, icb: [UInt8], input: [UInt8]) -> [UInt8] {
            guard !input.isEmpty else { return [] }
            var cb = icb
            var out = [UInt8](repeating: 0, count: input.count)
            var offset = 0
            while offset < input.count {
                let keystream = cipher.encryptBlock(cb)
                let chunk = min(16, input.count - offset)
                for i in 0..<chunk {
                    out[offset + i] = input[offset + i] ^ keystream[i]
                }
                offset += chunk
                inc32(&cb)
            }
            return out
        }

        public static func seal<Plaintext: DataProtocol>(
            _ message: Plaintext,
            using key: SymmetricKey,
            nonce: Nonce? = nil
        ) throws -> SealedBox {
            try seal(message, using: key, nonce: nonce, authenticating: Data())
        }

        public static func seal<Plaintext: DataProtocol, AuthenticatedData: DataProtocol>(
            _ message: Plaintext,
            using key: SymmetricKey,
            nonce: Nonce? = nil,
            authenticating authenticatedData: AuthenticatedData
        ) throws -> SealedBox {
            let cipher = try BlockCipher(key: key.bytes)
            let activeNonce = nonce ?? Nonce()
            let h = cipher.encryptBlock([UInt8](repeating: 0, count: 16))
            let j0 = computeJ0(h: h, nonce: activeNonce.bytes)
            var ctr1 = j0
            inc32(&ctr1)

            let plaintextBytes = Array(message)
            let aadBytes = Array(authenticatedData)
            let ciphertextBytes = gctr(cipher: cipher, icb: ctr1, input: plaintextBytes)
            let s = ghash(h: h, aad: aadBytes, ciphertext: ciphertextBytes)
            let tagMask = cipher.encryptBlock(j0)
            var tagBytes = [UInt8](repeating: 0, count: 16)
            for i in 0..<16 { tagBytes[i] = s[i] ^ tagMask[i] }

            return try SealedBox(nonce: activeNonce, ciphertext: Data(ciphertextBytes), tag: Data(tagBytes))
        }

        public static func open(
            _ sealedBox: SealedBox,
            using key: SymmetricKey
        ) throws -> Data {
            try open(sealedBox, using: key, authenticating: Data())
        }

        public static func open<AuthenticatedData: DataProtocol>(
            _ sealedBox: SealedBox,
            using key: SymmetricKey,
            authenticating authenticatedData: AuthenticatedData
        ) throws -> Data {
            let cipher = try BlockCipher(key: key.bytes)
            let h = cipher.encryptBlock([UInt8](repeating: 0, count: 16))
            let j0 = computeJ0(h: h, nonce: sealedBox.nonce.bytes)

            let ciphertextBytes = Array(sealedBox.ciphertext)
            let aadBytes = Array(authenticatedData)
            let s = ghash(h: h, aad: aadBytes, ciphertext: ciphertextBytes)
            let tagMask = cipher.encryptBlock(j0)
            var expectedTag = [UInt8](repeating: 0, count: 16)
            for i in 0..<16 { expectedTag[i] = s[i] ^ tagMask[i] }

            guard constantTimeEquals(expectedTag, Array(sealedBox.tag)) else {
                throw CryptoKitError.authenticationFailure
            }

            var ctr1 = j0
            inc32(&ctr1)
            let plaintextBytes = gctr(cipher: cipher, icb: ctr1, input: ciphertextBytes)
            return Data(plaintextBytes)
        }
    }
}

// MARK: - Pure Swift 256-bit Unsigned Arithmetic & NIST P-256 (secp256r1)

internal struct UInt256: Equatable, Comparable, Sendable {
    var w0: UInt64 // least significant
    var w1: UInt64
    var w2: UInt64
    var w3: UInt64 // most significant

    static let zero = UInt256(w0: 0, w1: 0, w2: 0, w3: 0)
    static let one = UInt256(w0: 1, w1: 0, w2: 0, w3: 0)

    init(w0: UInt64, w1: UInt64, w2: UInt64, w3: UInt64) {
        self.w0 = w0
        self.w1 = w1
        self.w2 = w2
        self.w3 = w3
    }

    init(bigEndianBytes bytes: [UInt8]) {
        var padded = [UInt8](repeating: 0, count: 32)
        let copyCount = min(32, bytes.count)
        for i in 0..<copyCount {
            padded[32 - copyCount + i] = bytes[bytes.count - copyCount + i]
        }
        func readWord(_ offset: Int) -> UInt64 {
            (UInt64(padded[offset]) << 56)
                | (UInt64(padded[offset + 1]) << 48)
                | (UInt64(padded[offset + 2]) << 40)
                | (UInt64(padded[offset + 3]) << 32)
                | (UInt64(padded[offset + 4]) << 24)
                | (UInt64(padded[offset + 5]) << 16)
                | (UInt64(padded[offset + 6]) << 8)
                | UInt64(padded[offset + 7])
        }
        self.w3 = readWord(0)
        self.w2 = readWord(8)
        self.w1 = readWord(16)
        self.w0 = readWord(24)
    }

    var bigEndianBytes: [UInt8] {
        var out = [UInt8](repeating: 0, count: 32)
        let words = [w3, w2, w1, w0]
        for wi in 0..<4 {
            let word = words[wi]
            for b in 0..<8 {
                out[wi * 8 + b] = UInt8(truncatingIfNeeded: word >> UInt64((7 - b) * 8))
            }
        }
        return out
    }

    var isZero: Bool {
        w0 == 0 && w1 == 0 && w2 == 0 && w3 == 0
    }

    func bit(at index: Int) -> Bool {
        let wordIdx = index >> 6
        let bitIdx = UInt64(index & 63)
        switch wordIdx {
        case 0: return ((w0 >> bitIdx) & 1) != 0
        case 1: return ((w1 >> bitIdx) & 1) != 0
        case 2: return ((w2 >> bitIdx) & 1) != 0
        case 3: return ((w3 >> bitIdx) & 1) != 0
        default: return false
        }
    }

    static func < (lhs: UInt256, rhs: UInt256) -> Bool {
        if lhs.w3 != rhs.w3 { return lhs.w3 < rhs.w3 }
        if lhs.w2 != rhs.w2 { return lhs.w2 < rhs.w2 }
        if lhs.w1 != rhs.w1 { return lhs.w1 < rhs.w1 }
        return lhs.w0 < rhs.w0
    }

    static func addWithCarry(_ a: UInt256, _ b: UInt256) -> (UInt256, Bool) {
        let (r0, c0) = a.w0.addingReportingOverflow(b.w0)
        let (t1, c1a) = a.w1.addingReportingOverflow(b.w1)
        let (r1, c1b) = t1.addingReportingOverflow(c0 ? 1 : 0)
        let c1 = c1a || c1b
        let (t2, c2a) = a.w2.addingReportingOverflow(b.w2)
        let (r2, c2b) = t2.addingReportingOverflow(c1 ? 1 : 0)
        let c2 = c2a || c2b
        let (t3, c3a) = a.w3.addingReportingOverflow(b.w3)
        let (r3, c3b) = t3.addingReportingOverflow(c2 ? 1 : 0)
        return (UInt256(w0: r0, w1: r1, w2: r2, w3: r3), c3a || c3b)
    }

    static func subWithBorrow(_ a: UInt256, _ b: UInt256) -> (UInt256, Bool) {
        let (r0, b0) = a.w0.subtractingReportingOverflow(b.w0)
        let (t1, b1a) = a.w1.subtractingReportingOverflow(b.w1)
        let (r1, b1b) = t1.subtractingReportingOverflow(b0 ? 1 : 0)
        let b1 = b1a || b1b
        let (t2, b2a) = a.w2.subtractingReportingOverflow(b.w2)
        let (r2, b2b) = t2.subtractingReportingOverflow(b1 ? 1 : 0)
        let b2 = b2a || b2b
        let (t3, b3a) = a.w3.subtractingReportingOverflow(b.w3)
        let (r3, b3b) = t3.subtractingReportingOverflow(b2 ? 1 : 0)
        return (UInt256(w0: r0, w1: r1, w2: r2, w3: r3), b3a || b3b)
    }

    static func addMod(_ a: UInt256, _ b: UInt256, mod m: UInt256) -> UInt256 {
        let (sum, carry) = addWithCarry(a, b)
        if carry || sum >= m {
            return subWithBorrow(sum, m).0
        }
        return sum
    }

    static func subMod(_ a: UInt256, _ b: UInt256, mod m: UInt256) -> UInt256 {
        let (diff, borrow) = subWithBorrow(a, b)
        if borrow {
            return addWithCarry(diff, m).0
        }
        return diff
    }

    static func reduce(_ x: UInt256, mod m: UInt256) -> UInt256 {
        var r = x
        while r >= m {
            r = subWithBorrow(r, m).0
        }
        return r
    }

    /// 512-bit product of two 256-bit integers returned as 8 little-endian UInt64 limbs.
    private static func mulFull(_ a: UInt256, _ b: UInt256) -> [UInt64] {
        let al = [a.w0, a.w1, a.w2, a.w3]
        let bl = [b.w0, b.w1, b.w2, b.w3]
        var res = [UInt64](repeating: 0, count: 8)
        for i in 0..<4 {
            var carry: UInt64 = 0
            for j in 0..<4 {
                let prod = al[i].multipliedFullWidth(by: bl[j])
                let (s1, c1) = res[i + j].addingReportingOverflow(prod.low)
                let (s2, c2) = s1.addingReportingOverflow(carry)
                res[i + j] = s2
                carry = prod.high &+ (c1 ? 1 : 0) &+ (c2 ? 1 : 0)
            }
            res[i + 4] &+= carry
        }
        return res
    }

    /// Fast FIPS 186-4 NIST P-256 Solinas reduction mod p.
    static func mulModP(_ a: UInt256, _ b: UInt256) -> UInt256 {
        let prod = mulFull(a, b)
        // Extract 16 32-bit little-endian words c0..c15
        var c = [UInt64](repeating: 0, count: 16)
        for i in 0..<8 {
            c[i * 2] = prod[i] & 0xffff_ffff
            c[i * 2 + 1] = prod[i] >> 32
        }

        // Using signed 64-bit accumulators per 32-bit lane (max magnitude < 2^35, never overflows Int64)
        var acc = [Int64](repeating: 0, count: 9)
        // s1 = (c7, c6, c5, c4, c3, c2, c1, c0)
        for i in 0..<8 { acc[i] += Int64(c[i]) }
        // + 2*s2 = 2*(c15, c14, c13, c12, c11, 0, 0, 0)
        acc[3] += 2 * Int64(c[11])
        acc[4] += 2 * Int64(c[12])
        acc[5] += 2 * Int64(c[13])
        acc[6] += 2 * Int64(c[14])
        acc[7] += 2 * Int64(c[15])
        // + 2*s3 = 2*(0, c15, c14, c13, c12, 0, 0, 0)
        acc[3] += 2 * Int64(c[12])
        acc[4] += 2 * Int64(c[13])
        acc[5] += 2 * Int64(c[14])
        acc[6] += 2 * Int64(c[15])
        // + s4 = (c15, c14, 0, 0, 0, c10, c9, c8)
        acc[0] += Int64(c[8])
        acc[1] += Int64(c[9])
        acc[2] += Int64(c[10])
        acc[6] += Int64(c[14])
        acc[7] += Int64(c[15])
        // + s5 = (c8, c13, c15, c14, c13, c11, c10, c9)
        acc[0] += Int64(c[9])
        acc[1] += Int64(c[10])
        acc[2] += Int64(c[11])
        acc[3] += Int64(c[13])
        acc[4] += Int64(c[14])
        acc[5] += Int64(c[15])
        acc[6] += Int64(c[13])
        acc[7] += Int64(c[8])
        // - s6 = (c10, c8, 0, 0, 0, c13, c12, c11)
        acc[0] -= Int64(c[11])
        acc[1] -= Int64(c[12])
        acc[2] -= Int64(c[13])
        acc[6] -= Int64(c[8])
        acc[7] -= Int64(c[10])
        // - s7 = (c11, c9, 0, 0, c15, c14, c13, c12)
        acc[0] -= Int64(c[12])
        acc[1] -= Int64(c[13])
        acc[2] -= Int64(c[14])
        acc[3] -= Int64(c[15])
        acc[6] -= Int64(c[9])
        acc[7] -= Int64(c[11])
        // - s8 = (c12, 0, c10, c9, c8, c15, c14, c13)
        acc[0] -= Int64(c[13])
        acc[1] -= Int64(c[14])
        acc[2] -= Int64(c[15])
        acc[3] -= Int64(c[8])
        acc[4] -= Int64(c[9])
        acc[5] -= Int64(c[10])
        acc[7] -= Int64(c[12])
        // - s9 = (c13, 0, c11, c10, c9, 0, c15, c14)
        acc[0] -= Int64(c[14])
        acc[1] -= Int64(c[15])
        acc[3] -= Int64(c[9])
        acc[4] -= Int64(c[10])
        acc[5] -= Int64(c[11])
        acc[7] -= Int64(c[13])

        // Propagate carries across 32-bit lanes
        var carry: Int64 = 0
        for i in 0..<8 {
            let v = acc[i] + carry
            acc[i] = v & 0xffff_ffff
            carry = v >> 32
        }
        // Fold top carry `k` using 2^256 ≡ 2^224 - 2^192 - 2^96 + 1 (mod p)
        // i.e. add k*(2^224 - 2^192 - 2^96 + 1) to lanes [0, 3, 6, 7]
        while carry != 0 {
            let k = carry
            carry = 0
            acc[0] += k
            acc[3] -= k
            acc[6] -= k
            acc[7] += k
            for i in 0..<8 {
                let v = acc[i] + carry
                acc[i] = v & 0xffff_ffff
                carry = v >> 32
            }
        }

        var result = UInt256(
            w0: UInt64(acc[0]) | (UInt64(acc[1]) << 32),
            w1: UInt64(acc[2]) | (UInt64(acc[3]) << 32),
            w2: UInt64(acc[4]) | (UInt64(acc[5]) << 32),
            w3: UInt64(acc[6]) | (UInt64(acc[7]) << 32)
        )
        if result >= P256Curve.p {
            result = subWithBorrow(result, P256Curve.p).0
        }
        return result
    }

    /// General modular multiplication mod m (used for scalar group order n).
    static func mulMod(_ a: UInt256, _ b: UInt256, mod m: UInt256) -> UInt256 {
        var result = UInt256.zero
        var addend = reduce(a, mod: m)
        for i in 0..<256 {
            if b.bit(at: i) {
                result = addMod(result, addend, mod: m)
            }
            addend = addMod(addend, addend, mod: m)
        }
        return result
    }

    static func powModP(_ base: UInt256, exp: UInt256) -> UInt256 {
        var result = UInt256.one
        var b = base
        for i in 0..<256 {
            if exp.bit(at: i) {
                result = mulModP(result, b)
            }
            b = mulModP(b, b)
        }
        return result
    }

    static func powMod(_ base: UInt256, exp: UInt256, mod m: UInt256) -> UInt256 {
        var result = UInt256.one
        var b = reduce(base, mod: m)
        for i in 0..<256 {
            if exp.bit(at: i) {
                result = mulMod(result, b, mod: m)
            }
            b = mulMod(b, b, mod: m)
        }
        return result
    }

    static func invModP(_ a: UInt256) -> UInt256 {
        // p - 2
        let pMinus2 = UInt256(
            w0: 0xfffffffffffffffd,
            w1: 0x00000000ffffffff,
            w2: 0x0000000000000000,
            w3: 0xffffffff00000001
        )
        return powModP(a, exp: pMinus2)
    }

    static func invModN(_ a: UInt256) -> UInt256 {
        // n - 2
        let nMinus2 = UInt256(
            w0: 0xf3b9cac2fc63254f,
            w1: 0xbce6faada7179e84,
            w2: 0xffffffffffffffff,
            w3: 0xffffffff00000000
        )
        return powMod(a, exp: nMinus2, mod: P256Curve.n)
    }
}

internal enum P256Curve {
    static let p = UInt256(
        w0: 0xffffffffffffffff,
        w1: 0x00000000ffffffff,
        w2: 0x0000000000000000,
        w3: 0xffffffff00000001
    )

    static let b = UInt256(
        w0: 0x3bce3c3e27d2604b,
        w1: 0x651d06b0cc53b0f6,
        w2: 0xb3ebbd55769886bc,
        w3: 0x5ac635d8aa3a93e7
    )

    static let n = UInt256(
        w0: 0xf3b9cac2fc632551,
        w1: 0xbce6faada7179e84,
        w2: 0xffffffffffffffff,
        w3: 0xffffffff00000000
    )

    static let gx = UInt256(
        w0: 0xf4a13945d898c296,
        w1: 0x77037d812deb33a0,
        w2: 0xf8bce6e563a440f2,
        w3: 0x6b17d1f2e12c4247
    )

    static let gy = UInt256(
        w0: 0xcbb6406837bf51f5,
        w1: 0x2bce33576b315ece,
        w2: 0x8ee7eb4a7c0f9e16,
        w3: 0x4fe342e2fe1a7f9b
    )

    // (p + 1) / 4 for square root mod p (since p ≡ 3 mod 4)
    static let sqrtExp = UInt256(
        w0: 0x0000000000000000,
        w1: 0x0000000040000000,
        w2: 0x4000000000000000,
        w3: 0x3fffffffc0000000
    )

    struct AffinePoint: Equatable, Sendable {
        let x: UInt256
        let y: UInt256
        let isInfinity: Bool

        static let infinity = AffinePoint(x: .zero, y: .zero, isInfinity: true)
        static let generator = AffinePoint(x: P256Curve.gx, y: P256Curve.gy, isInfinity: false)
    }

    struct JacobianPoint: Sendable {
        var x: UInt256
        var y: UInt256
        var z: UInt256

        static let infinity = JacobianPoint(x: .one, y: .one, z: .zero)

        init(x: UInt256, y: UInt256, z: UInt256) {
            self.x = x
            self.y = y
            self.z = z
        }

        init(affine: AffinePoint) {
            if affine.isInfinity {
                self = .infinity
            } else {
                self.x = affine.x
                self.y = affine.y
                self.z = .one
            }
        }

        func toAffine() -> AffinePoint {
            if z.isZero { return .infinity }
            let zInv = UInt256.invModP(z)
            let zInv2 = UInt256.mulModP(zInv, zInv)
            let zInv3 = UInt256.mulModP(zInv2, zInv)
            let ax = UInt256.mulModP(x, zInv2)
            let ay = UInt256.mulModP(y, zInv3)
            return AffinePoint(x: ax, y: ay, isInfinity: false)
        }
    }

    static func isOnCurve(_ pt: AffinePoint) -> Bool {
        if pt.isInfinity { return false }
        if pt.x >= p || pt.y >= p { return false }
        let y2 = UInt256.mulModP(pt.y, pt.y)
        let x2 = UInt256.mulModP(pt.x, pt.x)
        let x3 = UInt256.mulModP(x2, pt.x)
        let threeX = UInt256.addMod(UInt256.addMod(pt.x, pt.x, mod: p), pt.x, mod: p)
        let rhs = UInt256.addMod(UInt256.subMod(x3, threeX, mod: p), b, mod: p)
        return y2 == rhs
    }

    static func decompressY(x: UInt256, isOdd: Bool) -> UInt256? {
        guard x < p else { return nil }
        let x2 = UInt256.mulModP(x, x)
        let x3 = UInt256.mulModP(x2, x)
        let threeX = UInt256.addMod(UInt256.addMod(x, x, mod: p), x, mod: p)
        let rhs = UInt256.addMod(UInt256.subMod(x3, threeX, mod: p), b, mod: p)
        var y = UInt256.powModP(rhs, exp: sqrtExp)
        guard UInt256.mulModP(y, y) == rhs else { return nil }
        if y.bit(at: 0) != isOdd {
            y = UInt256.subMod(p, y, mod: p)
        }
        return y
    }

    /// Jacobian doubling for a = -3 curve (standard fast formula).
    static func doublePoint(_ pt: JacobianPoint) -> JacobianPoint {
        if pt.z.isZero || pt.y.isZero { return .infinity }
        let delta = UInt256.mulModP(pt.z, pt.z)
        let gamma = UInt256.mulModP(pt.y, pt.y)
        let beta = UInt256.mulModP(pt.x, gamma)

        let xMinusDelta = UInt256.subMod(pt.x, delta, mod: p)
        let xPlusDelta = UInt256.addMod(pt.x, delta, mod: p)
        let prod = UInt256.mulModP(xMinusDelta, xPlusDelta)
        let alpha = UInt256.addMod(UInt256.addMod(prod, prod, mod: p), prod, mod: p)

        let alpha2 = UInt256.mulModP(alpha, alpha)
        let beta2 = UInt256.addMod(beta, beta, mod: p)
        let beta4 = UInt256.addMod(beta2, beta2, mod: p)
        let beta8 = UInt256.addMod(beta4, beta4, mod: p)
        let x3 = UInt256.subMod(alpha2, beta8, mod: p)

        let yPlusZ = UInt256.addMod(pt.y, pt.z, mod: p)
        let yPlusZ2 = UInt256.mulModP(yPlusZ, yPlusZ)
        let z3 = UInt256.subMod(UInt256.subMod(yPlusZ2, gamma, mod: p), delta, mod: p)

        let gamma2 = UInt256.mulModP(gamma, gamma)
        let gamma2_2 = UInt256.addMod(gamma2, gamma2, mod: p)
        let gamma2_4 = UInt256.addMod(gamma2_2, gamma2_2, mod: p)
        let gamma2_8 = UInt256.addMod(gamma2_4, gamma2_4, mod: p)
        let y3 = UInt256.subMod(
            UInt256.mulModP(alpha, UInt256.subMod(beta4, x3, mod: p)),
            gamma2_8,
            mod: p
        )
        return JacobianPoint(x: x3, y: y3, z: z3)
    }

    static func addPoints(_ p1: JacobianPoint, _ p2: JacobianPoint) -> JacobianPoint {
        if p1.z.isZero { return p2 }
        if p2.z.isZero { return p1 }

        let z1z1 = UInt256.mulModP(p1.z, p1.z)
        let z2z2 = UInt256.mulModP(p2.z, p2.z)
        let u1 = UInt256.mulModP(p1.x, z2z2)
        let u2 = UInt256.mulModP(p2.x, z1z1)
        let s1 = UInt256.mulModP(p1.y, UInt256.mulModP(p2.z, z2z2))
        let s2 = UInt256.mulModP(p2.y, UInt256.mulModP(p1.z, z1z1))

        if u1 == u2 {
            if s1 == s2 {
                return doublePoint(p1)
            }
            return .infinity
        }

        let h = UInt256.subMod(u2, u1, mod: p)
        let h2 = UInt256.addMod(h, h, mod: p)
        let i = UInt256.mulModP(h2, h2)
        let j = UInt256.mulModP(h, i)
        let sDiff = UInt256.subMod(s2, s1, mod: p)
        let r = UInt256.addMod(sDiff, sDiff, mod: p)
        let v = UInt256.mulModP(u1, i)

        let r2 = UInt256.mulModP(r, r)
        let v2 = UInt256.addMod(v, v, mod: p)
        let x3 = UInt256.subMod(UInt256.subMod(r2, j, mod: p), v2, mod: p)

        let s1j = UInt256.mulModP(s1, j)
        let s1j2 = UInt256.addMod(s1j, s1j, mod: p)
        let y3 = UInt256.subMod(
            UInt256.mulModP(r, UInt256.subMod(v, x3, mod: p)),
            s1j2,
            mod: p
        )

        let z1PlusZ2 = UInt256.addMod(p1.z, p2.z, mod: p)
        let z1PlusZ2Sq = UInt256.mulModP(z1PlusZ2, z1PlusZ2)
        let z3 = UInt256.mulModP(
            UInt256.subMod(UInt256.subMod(z1PlusZ2Sq, z1z1, mod: p), z2z2, mod: p),
            h
        )
        return JacobianPoint(x: x3, y: y3, z: z3)
    }

    static func scalarMultiply(_ scalar: UInt256, point: AffinePoint) -> AffinePoint {
        if scalar.isZero || point.isInfinity { return .infinity }
        var result = JacobianPoint.infinity
        var addend = JacobianPoint(affine: point)
        for i in 0..<256 {
            if scalar.bit(at: i) {
                result = addPoints(result, addend)
            }
            addend = doublePoint(addend)
        }
        return result.toAffine()
    }

    static func generatePrivateScalar(compactRepresentable: Bool) -> UInt256 {
        while true {
            let candidate = UInt256(bigEndianBytes: generateRandomBytes(count: 32))
            if candidate.isZero || candidate >= n { continue }
            if compactRepresentable {
                let pub = scalarMultiply(candidate, point: .generator)
                if !pub.isInfinity && !pub.y.bit(at: 0) {
                    return candidate
                }
            } else {
                return candidate
            }
        }
    }

    /// RFC 6979-inspired deterministic-or-random ECDSA signing over digest z (FIPS 186-4 §4.1.3).
    static func ecdsaSign(privateScalar d: UInt256, digestBytes: [UInt8]) throws -> (r: UInt256, s: UInt256) {
        let truncated = digestBytes.count > 32 ? Array(digestBytes.prefix(32)) : digestBytes
        let z = UInt256.reduce(UInt256(bigEndianBytes: truncated), mod: n)
        for _ in 0..<64 {
            let k = generatePrivateScalar(compactRepresentable: false)
            let pt = scalarMultiply(k, point: .generator)
            let r = UInt256.reduce(pt.x, mod: n)
            if r.isZero { continue }
            let kInv = UInt256.invModN(k)
            let rd = UInt256.mulMod(r, d, mod: n)
            let zPlusRd = UInt256.addMod(z, rd, mod: n)
            let s = UInt256.mulMod(kInv, zPlusRd, mod: n)
            if s.isZero { continue }
            return (r, s)
        }
        throw CryptoKitError.underlyingCoreCryptoError(error: -1)
    }

    static func ecdsaVerify(publicPoint q: AffinePoint, digestBytes: [UInt8], r: UInt256, s: UInt256) -> Bool {
        if q.isInfinity || !isOnCurve(q) { return false }
        if r.isZero || r >= n || s.isZero || s >= n { return false }
        let truncated = digestBytes.count > 32 ? Array(digestBytes.prefix(32)) : digestBytes
        let z = UInt256.reduce(UInt256(bigEndianBytes: truncated), mod: n)
        let w = UInt256.invModN(s)
        let u1 = UInt256.mulMod(z, w, mod: n)
        let u2 = UInt256.mulMod(r, w, mod: n)

        let p1 = JacobianPoint(affine: scalarMultiply(u1, point: .generator))
        let p2 = JacobianPoint(affine: scalarMultiply(u2, point: q))
        let sum = addPoints(p1, p2).toAffine()
        if sum.isInfinity { return false }
        return UInt256.reduce(sum.x, mod: n) == r
    }
}

// MARK: - ASN.1 DER Helpers for ECDSA Signature

private func encodeDerInteger(_ bigEndian32: [UInt8]) -> [UInt8] {
    var trimmed = bigEndian32
    while trimmed.count > 1 && trimmed[0] == 0 {
        trimmed.removeFirst()
    }
    if (trimmed[0] & 0x80) != 0 {
        trimmed.insert(0x00, at: 0)
    }
    return [0x02, UInt8(trimmed.count)] + trimmed
}

private func decodeDerSignature(_ der: [UInt8]) throws -> (r: [UInt8], s: [UInt8]) {
    guard der.count >= 8, der[0] == 0x30, (der[1] & 0x80) == 0 else {
        throw CryptoKitError.incorrectParameterSize
    }
    let seqLen = Int(der[1])
    guard der.count == seqLen + 2 else {
        throw CryptoKitError.incorrectParameterSize
    }
    var idx = 2
    func readInt() throws -> [UInt8] {
        guard idx + 2 <= der.count, der[idx] == 0x02, (der[idx + 1] & 0x80) == 0 else {
            throw CryptoKitError.incorrectParameterSize
        }
        let len = Int(der[idx + 1])
        idx += 2
        guard len > 0, idx + len <= der.count else {
            throw CryptoKitError.incorrectParameterSize
        }
        var slice = Array(der[idx..<(idx + len)])
        idx += len
        // Reject negative ASN.1 INTEGERs
        if (slice[0] & 0x80) != 0 {
            throw CryptoKitError.incorrectParameterSize
        }
        // Reject non-minimal leading 0x00 padding
        if slice.count > 1 && slice[0] == 0x00 {
            guard (slice[1] & 0x80) != 0 else {
                throw CryptoKitError.incorrectParameterSize
            }
            slice.removeFirst()
        }
        guard !slice.isEmpty, slice.count <= 32 else {
            throw CryptoKitError.incorrectParameterSize
        }
        var out = [UInt8](repeating: 0, count: 32)
        for i in 0..<slice.count {
            out[32 - slice.count + i] = slice[i]
        }
        return out
    }
    let r = try readInt()
    let s = try readInt()
    guard idx == der.count else {
        throw CryptoKitError.incorrectParameterSize
    }
    return (r, s)
}

// MARK: - SharedSecret & Key Derivation (HKDF / X9.63)

public struct SharedSecret: ContiguousBytes, Equatable, Sendable {
    internal let bytes: [UInt8]

    internal init(bytes: [UInt8]) {
        self.bytes = bytes
    }

    public func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
        try bytes.withUnsafeBytes(body)
    }

    public static func == (lhs: SharedSecret, rhs: SharedSecret) -> Bool {
        constantTimeEquals(lhs.bytes, rhs.bytes)
    }

    public func hkdfDerivedSymmetricKey<H: HashFunction, Salt: DataProtocol, SI: DataProtocol>(
        using hashFunction: H.Type,
        salt: Salt,
        sharedInfo: SI,
        outputByteCount: Int
    ) -> SymmetricKey {
        let maxOutputByteCount = 255 * H.Digest.byteCount
        precondition(
            outputByteCount >= 0 && outputByteCount <= maxOutputByteCount,
            "HKDF outputByteCount must be in 0...\(maxOutputByteCount)."
        )
        let saltBytes = Array(salt)
        let prkKey = SymmetricKey(data: saltBytes.isEmpty ? [UInt8](repeating: 0, count: H.Digest.byteCount) : saltBytes)
        let prkMac = HMAC<H>.authenticationCode(for: Data(bytes), using: prkKey)
        let prk = SymmetricKey(data: prkMac)

        var okm = [UInt8]()
        okm.reserveCapacity(outputByteCount)
        var t = [UInt8]()
        var counter: UInt8 = 1
        let infoBytes = Array(sharedInfo)
        while okm.count < outputByteCount {
            var input = t
            input.append(contentsOf: infoBytes)
            input.append(counter)
            let nextMac = HMAC<H>.authenticationCode(for: Data(input), using: prk)
            t = nextMac.withUnsafeBytes { Array($0) }
            okm.append(contentsOf: t)
            counter &+= 1
        }
        return SymmetricKey(data: Array(okm.prefix(outputByteCount)))
    }

    public func x963DerivedSymmetricKey<H: HashFunction, SI: DataProtocol>(
        using hashFunction: H.Type,
        sharedInfo: SI,
        outputByteCount: Int
    ) -> SymmetricKey {
        precondition(outputByteCount >= 0, "X9.63 outputByteCount must be non-negative.")
        let infoBytes = Array(sharedInfo)
        var okm = [UInt8]()
        okm.reserveCapacity(outputByteCount)
        var counter: UInt32 = 1
        while okm.count < outputByteCount {
            var hasher = H()
            hasher.update(data: Data(bytes))
            let ctrBytes: [UInt8] = [
                UInt8(truncatingIfNeeded: counter >> 24),
                UInt8(truncatingIfNeeded: counter >> 16),
                UInt8(truncatingIfNeeded: counter >> 8),
                UInt8(truncatingIfNeeded: counter),
            ]
            hasher.update(data: Data(ctrBytes))
            hasher.update(data: Data(infoBytes))
            let digest = hasher.finalize()
            okm.append(contentsOf: digest.withUnsafeBytes { Array($0) })
            counter &+= 1
        }
        return SymmetricKey(data: Array(okm.prefix(outputByteCount)))
    }
}

// MARK: - P256 Signing & KeyAgreement

public enum P256 {
    public enum Signing {
        public struct ECDSASignature: ContiguousBytes, Equatable, Sendable {
            internal let rBytes: [UInt8]
            internal let sBytes: [UInt8]

            public var rawRepresentation: Data {
                Data(rBytes + sBytes)
            }

            public var derRepresentation: Data {
                let rDer = encodeDerInteger(rBytes)
                let sDer = encodeDerInteger(sBytes)
                let body = rDer + sDer
                return Data([0x30, UInt8(body.count)] + body)
            }

            internal init(r: UInt256, s: UInt256) {
                self.rBytes = r.bigEndianBytes
                self.sBytes = s.bigEndianBytes
            }

            public init<D: DataProtocol>(rawRepresentation: D) throws {
                let raw = Array(rawRepresentation)
                guard raw.count == 64 else {
                    throw CryptoKitError.incorrectParameterSize
                }
                self.rBytes = Array(raw[0..<32])
                self.sBytes = Array(raw[32..<64])
            }

            public init<D: DataProtocol>(derRepresentation: D) throws {
                let (r, s) = try decodeDerSignature(Array(derRepresentation))
                self.rBytes = r
                self.sBytes = s
            }

            public func withUnsafeBytes<R>(_ body: (UnsafeRawBufferPointer) throws -> R) rethrows -> R {
                try (rBytes + sBytes).withUnsafeBytes(body)
            }
        }

        public struct PublicKey: Equatable, Sendable {
            internal let point: P256Curve.AffinePoint

            internal init(point: P256Curve.AffinePoint) throws {
                guard P256Curve.isOnCurve(point) else {
                    throw CryptoKitError.incorrectParameterSize
                }
                self.point = point
            }

            public init<Bytes: ContiguousBytes>(rawRepresentation: Bytes) throws {
                let raw = rawRepresentation.withUnsafeBytes { Array($0) }
                guard raw.count == 64 else { throw CryptoKitError.incorrectParameterSize }
                let x = UInt256(bigEndianBytes: Array(raw[0..<32]))
                let y = UInt256(bigEndianBytes: Array(raw[32..<64]))
                try self.init(point: P256Curve.AffinePoint(x: x, y: y, isInfinity: false))
            }

            public init<Bytes: ContiguousBytes>(x963Representation: Bytes) throws {
                let raw = x963Representation.withUnsafeBytes { Array($0) }
                guard raw.count == 65, raw[0] == 0x04 else {
                    throw CryptoKitError.incorrectParameterSize
                }
                try self.init(rawRepresentation: Array(raw[1..<65]))
            }

            public init<Bytes: ContiguousBytes>(compactRepresentation: Bytes) throws {
                let raw = compactRepresentation.withUnsafeBytes { Array($0) }
                guard raw.count == 32 else { throw CryptoKitError.incorrectParameterSize }
                let x = UInt256(bigEndianBytes: raw)
                guard let y = P256Curve.decompressY(x: x, isOdd: false) else {
                    throw CryptoKitError.incorrectParameterSize
                }
                try self.init(point: P256Curve.AffinePoint(x: x, y: y, isInfinity: false))
            }

            public init<Bytes: ContiguousBytes>(compressedRepresentation: Bytes) throws {
                let raw = compressedRepresentation.withUnsafeBytes { Array($0) }
                guard raw.count == 33, raw[0] == 0x02 || raw[0] == 0x03 else {
                    throw CryptoKitError.incorrectParameterSize
                }
                let x = UInt256(bigEndianBytes: Array(raw[1..<33]))
                guard let y = P256Curve.decompressY(x: x, isOdd: raw[0] == 0x03) else {
                    throw CryptoKitError.incorrectParameterSize
                }
                try self.init(point: P256Curve.AffinePoint(x: x, y: y, isInfinity: false))
            }

            public var rawRepresentation: Data {
                Data(point.x.bigEndianBytes + point.y.bigEndianBytes)
            }

            public var x963Representation: Data {
                Data([0x04] + point.x.bigEndianBytes + point.y.bigEndianBytes)
            }

            public var compactRepresentation: Data? {
                guard !point.y.bit(at: 0) else { return nil }
                return Data(point.x.bigEndianBytes)
            }

            public var compressedRepresentation: Data {
                let prefix: UInt8 = point.y.bit(at: 0) ? 0x03 : 0x02
                return Data([prefix] + point.x.bigEndianBytes)
            }

            public func isValidSignature<D: Digest>(_ signature: ECDSASignature, for digest: D) -> Bool {
                let digestBytes = digest.withUnsafeBytes { Array($0) }
                let r = UInt256(bigEndianBytes: signature.rBytes)
                let s = UInt256(bigEndianBytes: signature.sBytes)
                return P256Curve.ecdsaVerify(publicPoint: point, digestBytes: digestBytes, r: r, s: s)
            }

            public func isValidSignature<D: DataProtocol>(_ signature: ECDSASignature, for data: D) -> Bool {
                let digest = SHA256.hash(data: data)
                return isValidSignature(signature, for: digest)
            }
        }

        public struct PrivateKey: Sendable {
            internal let scalar: UInt256
            public let publicKey: PublicKey

            public init(compactRepresentable: Bool = true) {
                let d = P256Curve.generatePrivateScalar(compactRepresentable: compactRepresentable)
                let pub = P256Curve.scalarMultiply(d, point: .generator)
                self.scalar = d
                self.publicKey = try! PublicKey(point: pub)
            }

            public init<Bytes: ContiguousBytes>(rawRepresentation: Bytes) throws {
                let raw = rawRepresentation.withUnsafeBytes { Array($0) }
                guard raw.count == 32 else { throw CryptoKitError.incorrectKeySize }
                let d = UInt256(bigEndianBytes: raw)
                guard !d.isZero && d < P256Curve.n else {
                    throw CryptoKitError.incorrectKeySize
                }
                let pub = P256Curve.scalarMultiply(d, point: .generator)
                self.scalar = d
                self.publicKey = try PublicKey(point: pub)
            }

            public init<Bytes: ContiguousBytes>(x963Representation: Bytes) throws {
                let raw = x963Representation.withUnsafeBytes { Array($0) }
                guard raw.count == 97, raw[0] == 0x04 else {
                    throw CryptoKitError.incorrectKeySize
                }
                let derived = try Self(rawRepresentation: Array(raw[65..<97]))
                guard constantTimeEquals(Array(raw[1..<65]), Array(derived.publicKey.rawRepresentation)) else {
                    throw CryptoKitError.incorrectParameterSize
                }
                self = derived
            }

            public var rawRepresentation: Data {
                Data(scalar.bigEndianBytes)
            }

            public var x963Representation: Data {
                Data([0x04] + publicKey.point.x.bigEndianBytes + publicKey.point.y.bigEndianBytes + scalar.bigEndianBytes)
            }

            public func signature<D: Digest>(for digest: D) throws -> ECDSASignature {
                let digestBytes = digest.withUnsafeBytes { Array($0) }
                let (r, s) = try P256Curve.ecdsaSign(privateScalar: scalar, digestBytes: digestBytes)
                return ECDSASignature(r: r, s: s)
            }

            public func signature<D: DataProtocol>(for data: D) throws -> ECDSASignature {
                let digest = SHA256.hash(data: data)
                return try signature(for: digest)
            }
        }
    }

    public enum KeyAgreement {
        public struct PublicKey: Equatable, Sendable {
            internal let point: P256Curve.AffinePoint

            internal init(point: P256Curve.AffinePoint) throws {
                guard P256Curve.isOnCurve(point) else {
                    throw CryptoKitError.incorrectParameterSize
                }
                self.point = point
            }

            public init<Bytes: ContiguousBytes>(rawRepresentation: Bytes) throws {
                let raw = rawRepresentation.withUnsafeBytes { Array($0) }
                guard raw.count == 64 else { throw CryptoKitError.incorrectParameterSize }
                let x = UInt256(bigEndianBytes: Array(raw[0..<32]))
                let y = UInt256(bigEndianBytes: Array(raw[32..<64]))
                try self.init(point: P256Curve.AffinePoint(x: x, y: y, isInfinity: false))
            }

            public init<Bytes: ContiguousBytes>(x963Representation: Bytes) throws {
                let raw = x963Representation.withUnsafeBytes { Array($0) }
                guard raw.count == 65, raw[0] == 0x04 else {
                    throw CryptoKitError.incorrectParameterSize
                }
                try self.init(rawRepresentation: Array(raw[1..<65]))
            }

            public init<Bytes: ContiguousBytes>(compactRepresentation: Bytes) throws {
                let raw = compactRepresentation.withUnsafeBytes { Array($0) }
                guard raw.count == 32 else { throw CryptoKitError.incorrectParameterSize }
                let x = UInt256(bigEndianBytes: raw)
                guard let y = P256Curve.decompressY(x: x, isOdd: false) else {
                    throw CryptoKitError.incorrectParameterSize
                }
                try self.init(point: P256Curve.AffinePoint(x: x, y: y, isInfinity: false))
            }

            public var rawRepresentation: Data {
                Data(point.x.bigEndianBytes + point.y.bigEndianBytes)
            }

            public var x963Representation: Data {
                Data([0x04] + point.x.bigEndianBytes + point.y.bigEndianBytes)
            }

            public var compactRepresentation: Data? {
                guard !point.y.bit(at: 0) else { return nil }
                return Data(point.x.bigEndianBytes)
            }
        }

        public struct PrivateKey: Sendable {
            internal let scalar: UInt256
            public let publicKey: PublicKey

            public init(compactRepresentable: Bool = true) {
                let d = P256Curve.generatePrivateScalar(compactRepresentable: compactRepresentable)
                let pub = P256Curve.scalarMultiply(d, point: .generator)
                self.scalar = d
                self.publicKey = try! PublicKey(point: pub)
            }

            public init<Bytes: ContiguousBytes>(rawRepresentation: Bytes) throws {
                let raw = rawRepresentation.withUnsafeBytes { Array($0) }
                guard raw.count == 32 else { throw CryptoKitError.incorrectKeySize }
                let d = UInt256(bigEndianBytes: raw)
                guard !d.isZero && d < P256Curve.n else {
                    throw CryptoKitError.incorrectKeySize
                }
                let pub = P256Curve.scalarMultiply(d, point: .generator)
                self.scalar = d
                self.publicKey = try PublicKey(point: pub)
            }

            public var rawRepresentation: Data {
                Data(scalar.bigEndianBytes)
            }

            public func sharedSecretFromKeyAgreement(with publicKeyShare: PublicKey) throws -> SharedSecret {
                guard P256Curve.isOnCurve(publicKeyShare.point) else {
                    throw CryptoKitError.incorrectParameterSize
                }
                let sharedPt = P256Curve.scalarMultiply(scalar, point: publicKeyShare.point)
                guard !sharedPt.isInfinity else {
                    throw CryptoKitError.underlyingCoreCryptoError(error: -1)
                }
                return SharedSecret(bytes: sharedPt.x.bigEndianBytes)
            }
        }
    }
}

// MARK: - Shared Access Control Representation (Used by CryptoKit & OpenPeachSecurity)

public struct OpenPeachAccessControlFlags: OptionSet, Sendable {
    public let rawValue: UInt

    public init(rawValue: UInt) {
        self.rawValue = rawValue
    }

    public static let userPresence = OpenPeachAccessControlFlags(rawValue: 1 << 0)
    public static let biometryAny = OpenPeachAccessControlFlags(rawValue: 1 << 1)
    public static let biometryCurrentSet = OpenPeachAccessControlFlags(rawValue: 1 << 3)
    public static let devicePasscode = OpenPeachAccessControlFlags(rawValue: 1 << 4)
    public static let or = OpenPeachAccessControlFlags(rawValue: 1 << 14)
    public static let and = OpenPeachAccessControlFlags(rawValue: 1 << 15)
    public static let privateKeyUsage = OpenPeachAccessControlFlags(rawValue: 1 << 30)
    public static let applicationPassword = OpenPeachAccessControlFlags(rawValue: 1 << 31)

    public var requiresUserAuthentication: Bool {
        contains(.userPresence)
            || contains(.biometryAny)
            || contains(.biometryCurrentSet)
            || contains(.devicePasscode)
    }
}

public final class OpenPeachAccessControl: @unchecked Sendable {
    public let protection: String
    public let flags: OpenPeachAccessControlFlags

    public var requiresAuthentication: Bool {
        flags.requiresUserAuthentication
    }

    public init(protection: String, flags: OpenPeachAccessControlFlags) {
        self.protection = protection
        self.flags = flags
    }

    public static let defaultPrivateKeyUsage = OpenPeachAccessControl(
        protection: "kSecAttrAccessibleWhenUnlockedThisDeviceOnly",
        flags: [.privateKeyUsage]
    )
}

// MARK: - Simulated Secure Enclave Runtime Configuration

private final class SecureEnclaveRuntimeBox: @unchecked Sendable {
    let lock = NSLock()
    var isAvailable: Bool = false
    var appId: String = "com.openpeach.app"
    var simulatorId: String = "openpeach-simulator-default"
    var masterKeysBySimulator: [String: SymmetricKey] = [:]

    func masterKeyLocked(for simulatorId: String) -> SymmetricKey {
        if let existing = masterKeysBySimulator[simulatorId] {
            return existing
        }
        let key = SymmetricKey(data: generateRandomBytes(count: 32))
        masterKeysBySimulator[simulatorId] = key
        return key
    }
}

public enum OpenPeachSecureEnclaveRuntime {
    private static let state = SecureEnclaveRuntimeBox()

    public typealias Snapshot = (
        isAvailable: Bool,
        appId: String,
        simulatorId: String,
        masterKey: SymmetricKey
    )

    /// Atomically reads `(isAvailable, appId, simulatorId, masterKey)` under a single lock.
    public static func snapshot() -> Snapshot {
        state.lock.lock()
        defer { state.lock.unlock() }
        let masterKey = state.masterKeyLocked(for: state.simulatorId)
        return (state.isAvailable, state.appId, state.simulatorId, masterKey)
    }

    /// Controls `SecureEnclave.isAvailable`. Defaults to `false`.
    public static var isAvailable: Bool {
        get {
            state.lock.lock()
            defer { state.lock.unlock() }
            return state.isAvailable
        }
        set {
            state.lock.lock()
            defer { state.lock.unlock() }
            state.isAvailable = newValue
        }
    }

    /// Active application bundle identifier used to isolate Secure Enclave keys & Keychain items.
    public static var appId: String {
        get {
            state.lock.lock()
            defer { state.lock.unlock() }
            return state.appId
        }
        set {
            state.lock.lock()
            defer { state.lock.unlock() }
            state.appId = newValue
        }
    }

    /// Active simulator instance identifier used to bind Secure Enclave `dataRepresentation`.
    public static var simulatorId: String {
        get {
            state.lock.lock()
            defer { state.lock.unlock() }
            return state.simulatorId
        }
        set {
            state.lock.lock()
            defer { state.lock.unlock() }
            state.simulatorId = newValue
        }
    }

    public static func configure(
        isAvailable: Bool,
        appId: String = "com.openpeach.app",
        simulatorId: String = "openpeach-simulator-default",
        rotateMasterKey: Bool = false
    ) {
        state.lock.lock()
        state.isAvailable = isAvailable
        state.appId = appId
        state.simulatorId = simulatorId
        if rotateMasterKey {
            state.masterKeysBySimulator.removeValue(forKey: simulatorId)
        }
        _ = state.masterKeyLocked(for: simulatorId)
        state.lock.unlock()
    }

    public static func reset(rotateMasterKeys: Bool = false) {
        state.lock.lock()
        state.isAvailable = false
        state.appId = "com.openpeach.app"
        state.simulatorId = "openpeach-simulator-default"
        if rotateMasterKeys {
            state.masterKeysBySimulator.removeAll()
        }
        state.lock.unlock()
    }
}

// MARK: - SecureEnclave

public enum SecureEnclave {
    /// Returns `true` only when the simulator runtime explicitly enables Secure Enclave simulation.
    /// Defaults to `false`.
    public static var isAvailable: Bool {
        OpenPeachSecureEnclaveRuntime.snapshot().isAvailable
    }

    private static let blobMagic: [UInt8] = Array("OPSE1".utf8)
    private static let keyTypeSigning: UInt8 = 0x01
    private static let keyTypeKeyAgreement: UInt8 = 0x02

    private static func appendLengthPrefixed(_ bytes: [UInt8], to out: inout [UInt8]) {
        let len = UInt32(bytes.count)
        out.append(UInt8((len >> 24) & 0xff))
        out.append(UInt8((len >> 16) & 0xff))
        out.append(UInt8((len >> 8) & 0xff))
        out.append(UInt8(len & 0xff))
        out.append(contentsOf: bytes)
    }

    private static func appendLengthPrefixed(_ string: String, to out: inout [UInt8]) {
        appendLengthPrefixed(Array(string.utf8), to: &out)
    }

    private static func deriveWrappingKey(
        appId: String,
        simulatorId: String,
        keyType: UInt8,
        masterKey: SymmetricKey
    ) -> SymmetricKey {
        var input: [UInt8] = []
        appendLengthPrefixed("OpenPeach.SecureEnclave.WrapKey.v2", to: &input)
        appendLengthPrefixed(appId, to: &input)
        appendLengthPrefixed(simulatorId, to: &input)
        appendLengthPrefixed([keyType], to: &input)
        let mac = HMAC<SHA256>.authenticationCode(for: Data(input), using: masterKey)
        return SymmetricKey(data: mac)
    }

    private static func buildAAD(appId: String, simulatorId: String, keyType: UInt8, requiresAuth: Bool) -> Data {
        var out: [UInt8] = []
        appendLengthPrefixed("OpenPeach.SE.AAD.v2", to: &out)
        appendLengthPrefixed(appId, to: &out)
        appendLengthPrefixed(simulatorId, to: &out)
        appendLengthPrefixed([keyType], to: &out)
        appendLengthPrefixed([requiresAuth ? 1 : 0], to: &out)
        return Data(out)
    }

    private static func sealKeyRepresentation(
        scalarBytes: [UInt8],
        keyType: UInt8,
        requiresAuth: Bool,
        snapshot: OpenPeachSecureEnclaveRuntime.Snapshot
    ) throws -> Data {
        let wrapKey = deriveWrappingKey(
            appId: snapshot.appId,
            simulatorId: snapshot.simulatorId,
            keyType: keyType,
            masterKey: snapshot.masterKey
        )
        let aad = buildAAD(
            appId: snapshot.appId,
            simulatorId: snapshot.simulatorId,
            keyType: keyType,
            requiresAuth: requiresAuth
        )
        let sealed = try AES.GCM.seal(Data(scalarBytes), using: wrapKey, authenticating: aad)
        guard let combined = sealed.combined else {
            throw CryptoKitError.invalidDataRepresentation
        }
        var out = Data()
        out.append(contentsOf: blobMagic)
        out.append(keyType)
        out.append(requiresAuth ? 1 : 0)
        out.append(combined)
        return out
    }

    private static func openKeyRepresentation(
        dataRepresentation: Data,
        expectedKeyType: UInt8,
        snapshot: OpenPeachSecureEnclaveRuntime.Snapshot
    ) throws -> (scalarBytes: [UInt8], requiresAuth: Bool) {
        let bytes = Array(dataRepresentation)
        // magic(5) + keyType(1) + requiresAuth(1) + nonce(12) + ciphertext(32) + tag(16) = 67 bytes
        guard bytes.count == 5 + 1 + 1 + 12 + 32 + 16 else {
            throw CryptoKitError.invalidDataRepresentation
        }
        guard Array(bytes[0..<5]) == blobMagic else {
            throw CryptoKitError.invalidDataRepresentation
        }
        let encodedKeyType = bytes[5]
        guard encodedKeyType == expectedKeyType else {
            throw CryptoKitError.invalidDataRepresentation
        }
        let requiresAuth = bytes[6] != 0
        let combined = Data(bytes[7..<bytes.count])
        let box = try AES.GCM.SealedBox(combined: combined)

        let wrapKey = deriveWrappingKey(
            appId: snapshot.appId,
            simulatorId: snapshot.simulatorId,
            keyType: expectedKeyType,
            masterKey: snapshot.masterKey
        )
        let aad = buildAAD(
            appId: snapshot.appId,
            simulatorId: snapshot.simulatorId,
            keyType: expectedKeyType,
            requiresAuth: requiresAuth
        )

        let plaintext: Data
        do {
            plaintext = try AES.GCM.open(box, using: wrapKey, authenticating: aad)
        } catch {
            throw CryptoKitError.invalidDataRepresentation
        }
        guard plaintext.count == 32 else {
            throw CryptoKitError.invalidDataRepresentation
        }
        return (Array(plaintext), requiresAuth)
    }

    private static func checkAuthentication(
        requiresAuth: Bool,
        authenticationContext: LAContext?
    ) throws {
        if let ctx = authenticationContext {
            guard ctx.openPeachAuthorize(requiresAuthentication: requiresAuth) else {
                throw CryptoKitError.authenticationRequired
            }
            return
        }
        if requiresAuth {
            // No explicit context provided; check default interactive simulated auth
            let defaultCtx = LAContext()
            guard defaultCtx.openPeachAuthorize(requiresAuthentication: true) else {
                throw CryptoKitError.authenticationRequired
            }
        }
    }

    public enum P256 {
        public enum Signing {
            public struct PrivateKey: Sendable {
                private let innerKey: CryptoKit.P256.Signing.PrivateKey
                private let requiresAuth: Bool
                private let authenticationContext: LAContext?
                public let boundAppId: String
                public let boundSimulatorId: String

                public let dataRepresentation: Data
                public var publicKey: CryptoKit.P256.Signing.PublicKey { innerKey.publicKey }

                public init(
                    compactRepresentable: Bool = true,
                    accessControl: OpenPeachAccessControl = .defaultPrivateKeyUsage,
                    authenticationContext: LAContext? = nil
                ) throws {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    let key = CryptoKit.P256.Signing.PrivateKey(compactRepresentable: compactRepresentable)
                    let reqAuth = accessControl.requiresAuthentication
                    let blob = try SecureEnclave.sealKeyRepresentation(
                        scalarBytes: key.scalar.bigEndianBytes,
                        keyType: SecureEnclave.keyTypeSigning,
                        requiresAuth: reqAuth,
                        snapshot: snap
                    )
                    self.innerKey = key
                    self.requiresAuth = reqAuth
                    self.authenticationContext = authenticationContext
                    self.boundAppId = snap.appId
                    self.boundSimulatorId = snap.simulatorId
                    self.dataRepresentation = blob
                }

                public init(
                    dataRepresentation: Data,
                    authenticationContext: LAContext? = nil
                ) throws {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    let (scalarBytes, reqAuth) = try SecureEnclave.openKeyRepresentation(
                        dataRepresentation: dataRepresentation,
                        expectedKeyType: SecureEnclave.keyTypeSigning,
                        snapshot: snap
                    )
                    let key = try CryptoKit.P256.Signing.PrivateKey(rawRepresentation: scalarBytes)
                    self.innerKey = key
                    self.requiresAuth = reqAuth
                    self.authenticationContext = authenticationContext
                    self.boundAppId = snap.appId
                    self.boundSimulatorId = snap.simulatorId
                    self.dataRepresentation = dataRepresentation
                }

                public func signature<D: Digest>(for digest: D) throws -> CryptoKit.P256.Signing.ECDSASignature {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    guard snap.appId == boundAppId && snap.simulatorId == boundSimulatorId else {
                        throw CryptoKitError.invalidDataRepresentation
                    }
                    try SecureEnclave.checkAuthentication(
                        requiresAuth: requiresAuth,
                        authenticationContext: authenticationContext
                    )
                    return try innerKey.signature(for: digest)
                }

                public func signature<D: DataProtocol>(for data: D) throws -> CryptoKit.P256.Signing.ECDSASignature {
                    let digest = SHA256.hash(data: data)
                    return try signature(for: digest)
                }
            }
        }

        public enum KeyAgreement {
            public struct PrivateKey: Sendable {
                private let innerKey: CryptoKit.P256.KeyAgreement.PrivateKey
                private let requiresAuth: Bool
                private let authenticationContext: LAContext?
                public let boundAppId: String
                public let boundSimulatorId: String

                public let dataRepresentation: Data
                public var publicKey: CryptoKit.P256.KeyAgreement.PublicKey { innerKey.publicKey }

                public init(
                    compactRepresentable: Bool = true,
                    accessControl: OpenPeachAccessControl = .defaultPrivateKeyUsage,
                    authenticationContext: LAContext? = nil
                ) throws {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    let key = CryptoKit.P256.KeyAgreement.PrivateKey(compactRepresentable: compactRepresentable)
                    let reqAuth = accessControl.requiresAuthentication
                    let blob = try SecureEnclave.sealKeyRepresentation(
                        scalarBytes: key.scalar.bigEndianBytes,
                        keyType: SecureEnclave.keyTypeKeyAgreement,
                        requiresAuth: reqAuth,
                        snapshot: snap
                    )
                    self.innerKey = key
                    self.requiresAuth = reqAuth
                    self.authenticationContext = authenticationContext
                    self.boundAppId = snap.appId
                    self.boundSimulatorId = snap.simulatorId
                    self.dataRepresentation = blob
                }

                public init(
                    dataRepresentation: Data,
                    authenticationContext: LAContext? = nil
                ) throws {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    let (scalarBytes, reqAuth) = try SecureEnclave.openKeyRepresentation(
                        dataRepresentation: dataRepresentation,
                        expectedKeyType: SecureEnclave.keyTypeKeyAgreement,
                        snapshot: snap
                    )
                    let key = try CryptoKit.P256.KeyAgreement.PrivateKey(rawRepresentation: scalarBytes)
                    self.innerKey = key
                    self.requiresAuth = reqAuth
                    self.authenticationContext = authenticationContext
                    self.boundAppId = snap.appId
                    self.boundSimulatorId = snap.simulatorId
                    self.dataRepresentation = dataRepresentation
                }

                public func sharedSecretFromKeyAgreement(
                    with publicKeyShare: CryptoKit.P256.KeyAgreement.PublicKey
                ) throws -> SharedSecret {
                    let snap = OpenPeachSecureEnclaveRuntime.snapshot()
                    guard snap.isAvailable else {
                        throw CryptoKitError.secureEnclaveUnavailable
                    }
                    guard snap.appId == boundAppId && snap.simulatorId == boundSimulatorId else {
                        throw CryptoKitError.invalidDataRepresentation
                    }
                    try SecureEnclave.checkAuthentication(
                        requiresAuth: requiresAuth,
                        authenticationContext: authenticationContext
                    )
                    return try innerKey.sharedSecretFromKeyAgreement(with: publicKeyShare)
                }
            }
        }
    }
}
