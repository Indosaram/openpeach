import CryptoKit
import Foundation
import Testing

/// Published test vectors; each case names its source.
@Suite struct CryptoKitTests {
    private func bytes(_ hex: String) -> Data {
        let digits = Array(hex.utf8).map { UInt8(Character(UnicodeScalar($0)).hexDigitValue!) }
        return Data(stride(from: 0, to: digits.count, by: 2).map { digits[$0] << 4 | digits[$0 + 1] })
    }
    private func hex(_ data: some Sequence<UInt8>) -> String { data.map { String(format: "%02x", $0) }.joined() }

    /// FIPS 180-4 examples for "abc", RFC 1321 and RFC 3174.
    @Test func hashes() {
        let abc = Data("abc".utf8)
        #expect(hex(SHA256.hash(data: abc)) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        #expect(
            hex(SHA384.hash(data: abc))
                == "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7")
        #expect(
            hex(SHA512.hash(data: abc))
                == "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f")
        #expect(hex(Insecure.MD5.hash(data: abc)) == "900150983cd24fb0d6963f7d28e17f72")
        #expect(hex(Insecure.SHA1.hash(data: abc)) == "a9993e364706816aba3e25717850c26c9cd0d89d")
    }

    /// FIPS 202 examples for "abc".
    @Test func spongeHash() {
        #expect(hex(SHA3_256.hash(data: Data("abc".utf8))) == "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532")
    }

    /// The million times "a" of FIPS 180-4, fed in uneven pieces.
    @Test func hashInPieces() {
        var hash = SHA256()
        var left = 1_000_000
        while left > 0 {
            let size = min(left, 977)
            hash.update(data: Data(repeating: UInt8(ascii: "a"), count: size))
            left -= size
        }
        #expect(hex(hash.finalize()) == "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0")
    }

    /// RFC 4231, case 2.
    @Test func authenticationCode() {
        let key = SymmetricKey(data: Data("Jefe".utf8))
        let message = Data("what do ya want for nothing?".utf8)
        let code = HMAC<SHA256>.authenticationCode(for: message, using: key)
        #expect(hex(code) == "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843")
        #expect(HMAC<SHA256>.isValidAuthenticationCode(code, authenticating: message, using: key))
        #expect(!HMAC<SHA256>.isValidAuthenticationCode(code, authenticating: message + [0], using: key))
    }

    /// RFC 5869, A.1.
    @Test func keyDerivation() {
        let key = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: Data(repeating: 0x0B, count: 22)), salt: bytes("000102030405060708090a0b0c"),
            info: bytes("f0f1f2f3f4f5f6f7f8f9"), outputByteCount: 42)
        #expect(
            key.withUnsafeBytes { hex($0) }
                == "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865")
    }

    /// RFC 7748, 6.1.
    @Test func keyAgreement() throws {
        let alice = try Curve25519.KeyAgreement.PrivateKey(
            rawRepresentation: bytes("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a"))
        let bob = try Curve25519.KeyAgreement.PrivateKey(
            rawRepresentation: bytes("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb"))
        #expect(hex(alice.publicKey.rawRepresentation) == "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
        #expect(hex(bob.publicKey.rawRepresentation) == "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
        let shared = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"
        #expect(try alice.sharedSecretFromKeyAgreement(with: bob.publicKey).withUnsafeBytes { hex($0) } == shared)
        #expect(try bob.sharedSecretFromKeyAgreement(with: alice.publicKey).withUnsafeBytes { hex($0) } == shared)
    }

    /// RFC 8032, 7.1, tests 1 and 2.
    @Test(arguments: [
        (
            "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
        ),
        (
            "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
            "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"
        ),
    ])
    func signature(seed: String, publicKey: String, message: String, signature: String) throws {
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: bytes(seed))
        #expect(hex(key.publicKey.rawRepresentation) == publicKey)
        #expect(hex(try key.signature(for: bytes(message))) == signature)
        #expect(key.publicKey.isValidSignature(bytes(signature), for: bytes(message)))
        #expect(!key.publicKey.isValidSignature(bytes(signature), for: bytes(message + "00")))
        var forged = bytes(signature)
        forged[0] ^= 1
        #expect(!key.publicKey.isValidSignature(forged, for: bytes(message)))
    }

    /// RFC 8439, 2.8.2.
    @Test func chaChaPoly() throws {
        let key = SymmetricKey(data: Data(0x80...0x9F))
        let text = Data(
            "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.".utf8)
        let more = bytes("50515253c0c1c2c3c4c5c6c7")
        let box = try ChaChaPoly.seal(text, using: key, nonce: .init(data: bytes("070000004041424344454647")), authenticating: more)
        #expect(hex(box.tag) == "1ae10b594f09e26a7e902ecbd0600691")
        #expect(hex(box.ciphertext.prefix(16)) == "d31a8d34648e60db7b86afbc53ef7ec2")
        #expect(try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: box.combined), using: key, authenticating: more) == text)
        var broken = box.combined
        broken[20] ^= 1
        #expect(throws: (any Error).self) {
            try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: broken), using: key, authenticating: more)
        }
        #expect(throws: (any Error).self) { try ChaChaPoly.open(box, using: key) }
    }

    /// McGrew and Viega, "The Galois/Counter Mode of Operation", test cases 2 and 14 (128 and 256 bits).
    @Test func advancedEncryptionStandard() throws {
        for (size, text, tag) in [
            (16, "0388dace60b6a392f328c2b971b2fe78", "ab6e47d42cec13bdf53a67b21257bddf"),
            (32, "cea7403d4d606b6e074ec5d3baf39d18", "d0d1c8a799996bf0265b98b5d48ab919"),
        ] {
            let key = SymmetricKey(data: Data(count: size))
            let box = try AES.GCM.seal(Data(count: 16), using: key, nonce: .init(data: Data(count: 12)))
            #expect(hex(box.ciphertext) == text)
            #expect(hex(box.tag) == tag)
            #expect(try AES.GCM.open(box, using: key) == Data(count: 16))
            #expect(throws: (any Error).self) { try AES.GCM.open(box, using: SymmetricKey(data: Data(repeating: 1, count: size))) }
        }
    }

    /// RFC 6979, A.2.5: "sample" with SHA-256.
    @Test func curveP256() throws {
        let key = try P256.Signing.PrivateKey(
            rawRepresentation: bytes("c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721"))
        #expect(
            hex(key.publicKey.rawRepresentation)
                == "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb67903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299")
        let published = try P256.Signing.ECDSASignature(
            rawRepresentation: bytes(
                "efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"))
        #expect(key.publicKey.isValidSignature(published, for: Data("sample".utf8)))
        #expect(!key.publicKey.isValidSignature(published, for: Data("Sample".utf8)))
        // Signing uses a random number, so its result is checked by verifying it.
        #expect(key.publicKey.isValidSignature(try key.signature(for: Data("test".utf8)), for: Data("test".utf8)))
    }

    @Test func freshKeysDiffer() {
        #expect(Curve25519.Signing.PrivateKey().rawRepresentation != Curve25519.Signing.PrivateKey().rawRepresentation)
        #expect(SymmetricKey(size: .bits256) != SymmetricKey(size: .bits256))
    }
}
