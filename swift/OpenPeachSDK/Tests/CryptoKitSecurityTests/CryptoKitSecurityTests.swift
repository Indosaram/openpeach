import CryptoKit
import Foundation
import LocalAuthentication
import OpenPeachSecurity
import XCTest

final class CryptoKitSecurityTests: XCTestCase {
    override func setUp() {
        super.setUp()
        OpenPeachSecureEnclaveRuntime.reset()
        LAContext.openPeachResetSimulation()
        OpenPeachKeychainStore.setPersistenceDirectory(nil)
        OpenPeachKeychainStore.reset()
    }

    override func tearDown() {
        OpenPeachSecureEnclaveRuntime.reset()
        LAContext.openPeachResetSimulation()
        OpenPeachKeychainStore.setPersistenceDirectory(nil)
        OpenPeachKeychainStore.reset()
        super.tearDown()
    }

    // MARK: - FIPS 180-4 SHA-256 / SHA-384 / SHA-512 NIST Test Vectors

    func testSHA256NistTestVectors() {
        // NIST FIPS 180-4 empty string
        let empty = SHA256.hash(data: Data())
        XCTAssertEqual(
            empty.description,
            "SHA256 digest: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        )

        // NIST FIPS 180-4 "abc"
        let abc = SHA256.hash(data: Data("abc".utf8))
        XCTAssertEqual(
            abc.description,
            "SHA256 digest: ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        )

        // NIST FIPS 180-4 two-block message
        let twoBlock = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
        let twoBlockDigest = SHA256.hash(data: Data(twoBlock.utf8))
        XCTAssertEqual(
            twoBlockDigest.description,
            "SHA256 digest: 248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        )

        // Streaming update matches one-shot
        var hasher = SHA256()
        hasher.update(data: Data("abcdbcdecdefdefgefghfghi".utf8))
        hasher.update(data: Data("ghijhijkijkljklmklmnlmnomnopnopq".utf8))
        XCTAssertEqual(hasher.finalize(), twoBlockDigest)
    }

    func testSHA384AndSHA512NistTestVectors() {
        let sha384Abc = SHA384.hash(data: Data("abc".utf8))
        XCTAssertEqual(
            sha384Abc.description,
            "SHA384 digest: cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7"
        )

        let sha512Abc = SHA512.hash(data: Data("abc".utf8))
        XCTAssertEqual(
            sha512Abc.description,
            "SHA512 digest: ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
        )

        let sha512Empty = SHA512.hash(data: Data())
        XCTAssertEqual(
            sha512Empty.description,
            "SHA512 digest: cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e"
        )
    }

    // MARK: - RFC 4231 HMAC-SHA256

    func testHMACSHA256Rfc4231TestVector() {
        // RFC 4231 Test Case 2: Key = "Jefe", Data = "what do ya want for nothing?"
        let key = SymmetricKey(data: Data("Jefe".utf8))
        let data = Data("what do ya want for nothing?".utf8)
        let mac = HMAC<SHA256>.authenticationCode(for: data, using: key)
        XCTAssertEqual(
            mac.description,
            "HMAC with SHA256: 5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        )
        XCTAssertTrue(HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: data, using: key))
        XCTAssertFalse(HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: Data("tampered".utf8), using: key))
    }

    // MARK: - AES.GCM Roundtrip, NIST Vector, and Tamper Detection

    func testAESGCMRoundtripAndTamperDetection() throws {
        // NIST SP 800-38D Test Case 1 (AES-128, zero key, zero IV, empty plaintext/AAD)
        let zeroKey = SymmetricKey(data: Data(repeating: 0, count: 16))
        let zeroNonce = try AES.GCM.Nonce(data: Data(repeating: 0, count: 12))
        let nistBox = try AES.GCM.seal(Data(), using: zeroKey, nonce: zeroNonce)
        XCTAssertEqual(
            nistBox.tag.map { String(format: "%02x", $0) }.joined(),
            "58e2fccefa7e3061367f1d57a4e7455a"
        )

        // AES-256-GCM roundtrip with AAD
        let key = SymmetricKey(size: .bits256)
        let plaintext = Data("OpenPeach confidential payload 🍑".utf8)
        let aad = Data("header:v1".utf8)
        let sealed = try AES.GCM.seal(plaintext, using: key, authenticating: aad)
        XCTAssertNotEqual(sealed.ciphertext, plaintext)
        let combined = try XCTUnwrap(sealed.combined)
        let reopenedBox = try AES.GCM.SealedBox(combined: combined)
        let decrypted = try AES.GCM.open(reopenedBox, using: key, authenticating: aad)
        XCTAssertEqual(decrypted, plaintext)

        // Tampered ciphertext must fail authentication
        var badCipher = Array(sealed.ciphertext)
        badCipher[0] ^= 0x01
        let badCipherBox = try AES.GCM.SealedBox(nonce: sealed.nonce, ciphertext: Data(badCipher), tag: sealed.tag)
        XCTAssertThrowsError(try AES.GCM.open(badCipherBox, using: key, authenticating: aad)) { err in
            XCTAssertEqual(err as? CryptoKitError, .authenticationFailure)
        }

        // Tampered tag must fail authentication
        var badTag = Array(sealed.tag)
        badTag[15] ^= 0x80
        let badTagBox = try AES.GCM.SealedBox(nonce: sealed.nonce, ciphertext: sealed.ciphertext, tag: Data(badTag))
        XCTAssertThrowsError(try AES.GCM.open(badTagBox, using: key, authenticating: aad)) { err in
            XCTAssertEqual(err as? CryptoKitError, .authenticationFailure)
        }

        // Wrong AAD must fail authentication
        XCTAssertThrowsError(try AES.GCM.open(sealed, using: key, authenticating: Data("header:v2".utf8))) { err in
            XCTAssertEqual(err as? CryptoKitError, .authenticationFailure)
        }

        // Wrong key must fail authentication
        let otherKey = SymmetricKey(size: .bits256)
        XCTAssertThrowsError(try AES.GCM.open(sealed, using: otherKey, authenticating: aad)) { err in
            XCTAssertEqual(err as? CryptoKitError, .authenticationFailure)
        }
    }

    // MARK: - P256 Signing & ECDH Key Agreement

    func testP256SigningAndKeyAgreement() throws {
        // Signing + Verification (raw & DER signatures)
        let signingKey = P256.Signing.PrivateKey()
        let msg = Data("Verify this P-256 ECDSA message".utf8)
        let sig = try signingKey.signature(for: msg)
        XCTAssertEqual(sig.rawRepresentation.count, 64)
        XCTAssertTrue(signingKey.publicKey.isValidSignature(sig, for: msg))
        XCTAssertFalse(signingKey.publicKey.isValidSignature(sig, for: Data("tampered".utf8)))

        let fromDer = try P256.Signing.ECDSASignature(derRepresentation: sig.derRepresentation)
        XCTAssertEqual(fromDer.rawRepresentation, sig.rawRepresentation)
        XCTAssertTrue(signingKey.publicKey.isValidSignature(fromDer, for: msg))

        // PublicKey serialization roundtrips
        let pubFromX963 = try P256.Signing.PublicKey(x963Representation: signingKey.publicKey.x963Representation)
        XCTAssertEqual(pubFromX963, signingKey.publicKey)
        let compact = try XCTUnwrap(signingKey.publicKey.compactRepresentation)
        let pubFromCompact = try P256.Signing.PublicKey(compactRepresentation: compact)
        XCTAssertEqual(pubFromCompact, signingKey.publicKey)

        // ECDH KeyAgreement
        let alice = P256.KeyAgreement.PrivateKey()
        let bob = P256.KeyAgreement.PrivateKey()
        let aliceSecret = try alice.sharedSecretFromKeyAgreement(with: bob.publicKey)
        let bobSecret = try bob.sharedSecretFromKeyAgreement(with: alice.publicKey)
        XCTAssertEqual(aliceSecret, bobSecret)

        let aliceDerived = aliceSecret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: Data("salt".utf8),
            sharedInfo: Data("info".utf8),
            outputByteCount: 32
        )
        let bobDerived = bobSecret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: Data("salt".utf8),
            sharedInfo: Data("info".utf8),
            outputByteCount: 32
        )
        XCTAssertEqual(aliceDerived, bobDerived)
    }

    // MARK: - Simulated Secure Enclave (Default Off, Binding, Isolation, LAContext)

    func testSecureEnclaveDefaultOffAndEnabledOperations() throws {
        // Default state MUST be unavailable
        XCTAssertFalse(SecureEnclave.isAvailable)
        XCTAssertThrowsError(try SecureEnclave.P256.Signing.PrivateKey()) { err in
            XCTAssertEqual(err as? CryptoKitError, .secureEnclaveUnavailable)
        }
        XCTAssertThrowsError(try SecureEnclave.P256.KeyAgreement.PrivateKey()) { err in
            XCTAssertEqual(err as? CryptoKitError, .secureEnclaveUnavailable)
        }

        // Enable Secure Enclave for App A on Simulator 1
        OpenPeachSecureEnclaveRuntime.configure(
            isAvailable: true,
            appId: "com.openpeach.appA",
            simulatorId: "sim-001"
        )
        XCTAssertTrue(SecureEnclave.isAvailable)

        // Signing & restore within same (appId, simulatorId, keyType)
        let seSignKey = try SecureEnclave.P256.Signing.PrivateKey()
        let payload = Data("Secure Enclave signed payload".utf8)
        let sig = try seSignKey.signature(for: payload)
        XCTAssertTrue(seSignKey.publicKey.isValidSignature(sig, for: payload))

        let restoredSignKey = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: seSignKey.dataRepresentation)
        XCTAssertEqual(restoredSignKey.publicKey, seSignKey.publicKey)
        let sig2 = try restoredSignKey.signature(for: payload)
        XCTAssertTrue(seSignKey.publicKey.isValidSignature(sig2, for: payload))

        // KeyAgreement key
        let seAgreeKey = try SecureEnclave.P256.KeyAgreement.PrivateKey()
        let peer = P256.KeyAgreement.PrivateKey()
        let seShared = try seAgreeKey.sharedSecretFromKeyAgreement(with: peer.publicKey)
        let peerShared = try peer.sharedSecretFromKeyAgreement(with: seAgreeKey.publicKey)
        XCTAssertEqual(seShared, peerShared)

        // Tampered dataRepresentation MUST fail
        var tampered = Array(seSignKey.dataRepresentation)
        tampered[tampered.count - 1] ^= 0xff
        XCTAssertThrowsError(try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: Data(tampered))) { err in
            XCTAssertEqual(err as? CryptoKitError, .invalidDataRepresentation)
        }

        // Restoring a Signing key blob as a KeyAgreement key MUST fail (keyType binding)
        XCTAssertThrowsError(try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: seSignKey.dataRepresentation)) { err in
            XCTAssertEqual(err as? CryptoKitError, .invalidDataRepresentation)
        }

        // Restoring under a different appId MUST fail
        OpenPeachSecureEnclaveRuntime.appId = "com.openpeach.appB"
        XCTAssertThrowsError(try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: seSignKey.dataRepresentation)) { err in
            XCTAssertEqual(err as? CryptoKitError, .invalidDataRepresentation)
        }

        // Restoring under a different simulatorId MUST fail
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "com.openpeach.appA", simulatorId: "sim-002")
        XCTAssertThrowsError(try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: seSignKey.dataRepresentation)) { err in
            XCTAssertEqual(err as? CryptoKitError, .invalidDataRepresentation)
        }
    }

    func testSecureEnclaveLAContextAuthenticationEnforcement() throws {
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "com.openpeach.auth", simulatorId: "sim-auth")

        let ac = try XCTUnwrap(
            OpenPeachSecurity.SecAccessControlCreateWithFlags(
                nil,
                OpenPeachSecurity.kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                [.privateKeyUsage, .userPresence],
                nil
            )
        )

        // Context with interactionNotAllowed & unauthenticated MUST reject signing
        let blockedCtx = LAContext()
        blockedCtx.interactionNotAllowed = true
        let protectedKey = try SecureEnclave.P256.Signing.PrivateKey(
            accessControl: ac,
            authenticationContext: blockedCtx
        )
        XCTAssertThrowsError(try protectedKey.signature(for: Data("secret".utf8))) { err in
            XCTAssertEqual(err as? CryptoKitError, .authenticationRequired)
        }

        // Authenticated LAContext succeeds
        let authedCtx = LAContext()
        LAContext.openPeachSimulatedBiometryAvailable = true
        LAContext.openPeachSimulatedAuthOutcome = true
        let exp = expectation(description: "evaluatePolicy")
        authedCtx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: "Sign transaction") { ok, err in
            XCTAssertTrue(ok)
            XCTAssertNil(err)
            exp.fulfill()
        }
        wait(for: [exp], timeout: 2.0)

        let restoredAuthed = try SecureEnclave.P256.Signing.PrivateKey(
            dataRepresentation: protectedKey.dataRepresentation,
            authenticationContext: authedCtx
        )
        let sig = try restoredAuthed.signature(for: Data("secret".utf8))
        XCTAssertTrue(protectedKey.publicKey.isValidSignature(sig, for: Data("secret".utf8)))

        // Invalidated context fails again
        authedCtx.invalidate()
        XCTAssertThrowsError(try restoredAuthed.signature(for: Data("secret".utf8))) { err in
            XCTAssertEqual(err as? CryptoKitError, .authenticationRequired)
        }
    }

    // MARK: - Keychain CRUD, Per-App Persistence & SecKey Rules

    func testKeychainCrudPerAppIsolationAndDiskPersistence() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("openpeach-kc-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        OpenPeachKeychainStore.setPersistenceDirectory(tempDir)
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "com.openpeach.wallet", simulatorId: "sim-kc")

        let secretV1 = Data("token-v1".utf8)
        let addQuery: [CFString: Any] = [
            OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
            OpenPeachSecurity.kSecAttrService: "auth",
            OpenPeachSecurity.kSecAttrAccount: "alice",
            OpenPeachSecurity.kSecValueData: secretV1,
        ]
        XCTAssertEqual(OpenPeachSecurity.SecItemAdd(addQuery, nil), OpenPeachSecurity.errSecSuccess)
        // Duplicate insert must return errSecDuplicateItem
        XCTAssertEqual(OpenPeachSecurity.SecItemAdd(addQuery, nil), OpenPeachSecurity.errSecDuplicateItem)

        // Read back
        let fetchQuery: [CFString: Any] = [
            OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
            OpenPeachSecurity.kSecAttrService: "auth",
            OpenPeachSecurity.kSecAttrAccount: "alice",
            OpenPeachSecurity.kSecReturnData: true,
        ]
        var result: Any? = nil
        XCTAssertEqual(OpenPeachSecurity.SecItemCopyMatching(fetchQuery, &result), OpenPeachSecurity.errSecSuccess)
        XCTAssertEqual(result as? Data, secretV1)

        // Update
        let secretV2 = Data("token-v2".utf8)
        let matchQuery: [CFString: Any] = [
            OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
            OpenPeachSecurity.kSecAttrService: "auth",
            OpenPeachSecurity.kSecAttrAccount: "alice",
        ]
        XCTAssertEqual(
            OpenPeachSecurity.SecItemUpdate(matchQuery, [OpenPeachSecurity.kSecValueData: secretV2]),
            OpenPeachSecurity.errSecSuccess
        )

        // Reload from disk to verify persistence across restarts
        OpenPeachKeychainStore.reloadFromDisk(appId: "com.openpeach.wallet")
        result = nil
        XCTAssertEqual(OpenPeachSecurity.SecItemCopyMatching(fetchQuery, &result), OpenPeachSecurity.errSecSuccess)
        XCTAssertEqual(result as? Data, secretV2)

        // Switching appId isolates Keychain completely
        OpenPeachSecureEnclaveRuntime.appId = "com.openpeach.other"
        result = nil
        XCTAssertEqual(OpenPeachSecurity.SecItemCopyMatching(fetchQuery, &result), OpenPeachSecurity.errSecItemNotFound)

        // Switch back and delete
        OpenPeachSecureEnclaveRuntime.appId = "com.openpeach.wallet"
        XCTAssertEqual(OpenPeachSecurity.SecItemDelete(matchQuery), OpenPeachSecurity.errSecSuccess)
        XCTAssertEqual(OpenPeachSecurity.SecItemCopyMatching(fetchQuery, &result), OpenPeachSecurity.errSecItemNotFound)
    }

    func testSecKeySecureEnclaveRulesRejectRSAAndExportAndSignVerify() throws {
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "com.openpeach.keys", simulatorId: "sim-keys")

        // Reject RSA on Secure Enclave
        var err: NSError? = nil
        let rsaKey = OpenPeachSecurity.SecKeyCreateRandomKey([
            OpenPeachSecurity.kSecAttrTokenID: OpenPeachSecurity.kSecAttrTokenIDSecureEnclave,
            OpenPeachSecurity.kSecAttrKeyType: OpenPeachSecurity.kSecAttrKeyTypeRSA,
            OpenPeachSecurity.kSecAttrKeySizeInBits: 2048,
        ], &err)
        XCTAssertNil(rsaKey)
        XCTAssertEqual(err?.code, Int(OpenPeachSecurity.errSecParam))

        // Reject non-256-bit EC on Secure Enclave
        err = nil
        let p384Key = OpenPeachSecurity.SecKeyCreateRandomKey([
            OpenPeachSecurity.kSecAttrTokenID: OpenPeachSecurity.kSecAttrTokenIDSecureEnclave,
            OpenPeachSecurity.kSecAttrKeyType: OpenPeachSecurity.kSecAttrKeyTypeECSECPrimeRandom,
            OpenPeachSecurity.kSecAttrKeySizeInBits: 384,
        ], &err)
        XCTAssertNil(p384Key)
        XCTAssertEqual(err?.code, Int(OpenPeachSecurity.errSecParam))

        // Valid Secure Enclave P-256 keypair via SecKeyGeneratePair
        var pubKey: OpenPeachSecurity.SecKey? = nil
        var privKey: OpenPeachSecurity.SecKey? = nil
        let ac = try XCTUnwrap(
            OpenPeachSecurity.SecAccessControlCreateWithFlags(
                nil,
                OpenPeachSecurity.kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                [.privateKeyUsage],
                nil
            )
        )
        let status = OpenPeachSecurity.SecKeyGeneratePair([
            OpenPeachSecurity.kSecAttrTokenID: OpenPeachSecurity.kSecAttrTokenIDSecureEnclave,
            OpenPeachSecurity.kSecAttrKeyType: OpenPeachSecurity.kSecAttrKeyTypeECSECPrimeRandom,
            OpenPeachSecurity.kSecAttrKeySizeInBits: 256,
            OpenPeachSecurity.kSecPrivateKeyAttrs: [
                OpenPeachSecurity.kSecAttrIsPermanent: true,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("com.openpeach.signkey".utf8),
                OpenPeachSecurity.kSecAttrAccessControl: ac,
            ],
        ], &pubKey, &privKey)
        XCTAssertEqual(status, OpenPeachSecurity.errSecSuccess)
        let privateKey = try XCTUnwrap(privKey)
        let publicKey = try XCTUnwrap(pubKey)

        // Private key export MUST be rejected for Secure Enclave key
        err = nil
        XCTAssertNil(OpenPeachSecurity.SecKeyCopyExternalRepresentation(privateKey, &err))
        XCTAssertNotNil(err)

        // Public key export succeeds (65-byte x963 uncompressed point)
        let pubExport = try XCTUnwrap(OpenPeachSecurity.SecKeyCopyExternalRepresentation(publicKey, nil))
        XCTAssertEqual(pubExport.count, 65)
        XCTAssertEqual(pubExport[0], 0x04)

        // Sign & verify roundtrip
        let message = Data("SecKey Secure Enclave sign test".utf8)
        let signature = try XCTUnwrap(
            OpenPeachSecurity.SecKeyCreateSignature(privateKey, .ecdsaSignatureMessageX962SHA256, message, &err)
        )
        XCTAssertTrue(
            OpenPeachSecurity.SecKeyVerifySignature(publicKey, .ecdsaSignatureMessageX962SHA256, message, signature, nil)
        )
        XCTAssertFalse(
            OpenPeachSecurity.SecKeyVerifySignature(publicKey, .ecdsaSignatureMessageX962SHA256, Data("other".utf8), signature, nil)
        )

        // Permanent key can be retrieved via SecItemCopyMatching
        var refResult: Any? = nil
        let queryStatus = OpenPeachSecurity.SecItemCopyMatching([
            OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
            OpenPeachSecurity.kSecAttrApplicationTag: Data("com.openpeach.signkey".utf8),
            OpenPeachSecurity.kSecReturnRef: true,
        ], &refResult)
        XCTAssertEqual(queryStatus, OpenPeachSecurity.errSecSuccess)
        XCTAssertNotNil(refResult as? OpenPeachSecurity.SecKey)

        // Auth-protected Keychain item honors LAContext
        let authAc = try XCTUnwrap(
            OpenPeachSecurity.SecAccessControlCreateWithFlags(
                nil,
                OpenPeachSecurity.kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                [.userPresence],
                nil
            )
        )
        XCTAssertEqual(
            OpenPeachSecurity.SecItemAdd([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
                OpenPeachSecurity.kSecAttrService: "biometric",
                OpenPeachSecurity.kSecAttrAccount: "vault",
                OpenPeachSecurity.kSecValueData: Data("top-secret".utf8),
                OpenPeachSecurity.kSecAttrAccessControl: authAc,
            ], nil),
            OpenPeachSecurity.errSecSuccess
        )

        let deniedCtx = LAContext()
        deniedCtx.interactionNotAllowed = true
        var secretOut: Any? = nil
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
                OpenPeachSecurity.kSecAttrService: "biometric",
                OpenPeachSecurity.kSecAttrAccount: "vault",
                OpenPeachSecurity.kSecReturnData: true,
                OpenPeachSecurity.kSecUseAuthenticationContext: deniedCtx,
            ], &secretOut),
            OpenPeachSecurity.errSecInteractionNotAllowed
        )

        let okCtx = LAContext()
        okCtx.openPeachSetAuthenticated(true)
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
                OpenPeachSecurity.kSecAttrService: "biometric",
                OpenPeachSecurity.kSecAttrAccount: "vault",
                OpenPeachSecurity.kSecReturnData: true,
                OpenPeachSecurity.kSecUseAuthenticationContext: okCtx,
            ], &secretOut),
            OpenPeachSecurity.errSecSuccess
        )
        XCTAssertEqual(secretOut as? Data, Data("top-secret".utf8))
    }

    // MARK: - Slice 3A Regression Tests (P0-1, P0-2, P0-3, P0-4, P1-11, P2-1..P2-3)

    func testECDSASHA384AndSHA512UseLeftmost32BytesPerFIPS186_4() throws {
        let priv = P256.Signing.PrivateKey()
        let msg = Data("FIPS 186-4 §4.1.3 leftmost truncation test message".utf8)

        // SHA-384 (48-byte digest): signature over SHA384(msg) MUST match raw 32-byte leftmost prefix, NOT rightmost suffix
        let sha384Digest = SHA384.hash(data: msg)
        let sha384Bytes = sha384Digest.withUnsafeBytes { Array($0) }
        XCTAssertEqual(sha384Bytes.count, 48)
        let sha384Left32 = Data(sha384Bytes.prefix(32))
        let sha384Right32 = Data(sha384Bytes.suffix(32))
        XCTAssertNotEqual(sha384Left32, sha384Right32)

        let sig384 = try priv.signature(for: sha384Digest)
        XCTAssertTrue(priv.publicKey.isValidSignature(sig384, for: sha384Digest))

        // Cross-check via OpenPeachSecurity using software key
        var err: NSError? = nil
        let secPriv = try XCTUnwrap(OpenPeachSecurity.SecKeyCreateRandomKey([
            OpenPeachSecurity.kSecAttrKeyType: OpenPeachSecurity.kSecAttrKeyTypeECSECPrimeRandom,
            OpenPeachSecurity.kSecAttrKeySizeInBits: 256,
        ], &err))
        let secPub = try XCTUnwrap(OpenPeachSecurity.SecKeyCopyPublicKey(secPriv))

        let secSig384 = try XCTUnwrap(
            OpenPeachSecurity.SecKeyCreateSignature(secPriv, .ecdsaSignatureMessageX962SHA384, msg, &err)
        )
        // Must verify with SHA384 message, SHA384 raw 48-byte digest, AND SHA256 digest of leftmost 32 bytes
        XCTAssertTrue(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureMessageX962SHA384, msg, secSig384, nil))
        XCTAssertTrue(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureDigestX962SHA384, Data(sha384Bytes), secSig384, nil))
        XCTAssertTrue(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureDigestX962SHA256, sha384Left32, secSig384, nil))
        XCTAssertFalse(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureDigestX962SHA256, sha384Right32, secSig384, nil))

        // SHA-512 (64-byte digest): same leftmost-32-byte check
        let sha512Digest = SHA512.hash(data: msg)
        let sha512Bytes = sha512Digest.withUnsafeBytes { Array($0) }
        XCTAssertEqual(sha512Bytes.count, 64)
        let sha512Left32 = Data(sha512Bytes.prefix(32))
        let sha512Right32 = Data(sha512Bytes.suffix(32))

        let secSig512 = try XCTUnwrap(
            OpenPeachSecurity.SecKeyCreateSignature(secPriv, .ecdsaSignatureMessageX962SHA512, msg, &err)
        )
        XCTAssertTrue(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureMessageX962SHA512, msg, secSig512, nil))
        XCTAssertTrue(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureDigestX962SHA512, Data(sha512Bytes), secSig512, nil))
        XCTAssertTrue(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureDigestX962SHA256, sha512Left32, secSig512, nil))
        XCTAssertFalse(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureDigestX962SHA256, sha512Right32, secSig512, nil))

        // Raw SHA-512 digest signing verifies against message SHA-512
        let rawDigestSig512 = try XCTUnwrap(
            OpenPeachSecurity.SecKeyCreateSignature(secPriv, .ecdsaSignatureDigestX962SHA512, Data(sha512Bytes), &err)
        )
        XCTAssertTrue(OpenPeachSecurity.SecKeyVerifySignature(secPub, .ecdsaSignatureMessageX962SHA512, msg, rawDigestSig512, nil))
    }

    func testSecureEnclaveDelimiterCollisionRejectedAndCachedHandlesCheckRuntimeBinding() throws {
        // 1. Delimiter collision test: ("a|b", "c") vs ("a", "b|c")
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "a|b", simulatorId: "c")
        let snap1 = OpenPeachSecureEnclaveRuntime.snapshot()
        let seKey = try SecureEnclave.P256.Signing.PrivateKey()
        let seAgree = try SecureEnclave.P256.KeyAgreement.PrivateKey()

        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "a", simulatorId: "b|c")
        let snap2 = OpenPeachSecureEnclaveRuntime.snapshot()
        XCTAssertNotEqual(snap1.masterKey, snap2.masterKey)
        XCTAssertThrowsError(try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: seKey.dataRepresentation)) { err in
            XCTAssertEqual(err as? CryptoKitError, .invalidDataRepresentation)
        }

        // 2. Cached handle binding check across appId and simulatorId changes
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "a|b", simulatorId: "c")
        var secErr: NSError? = nil
        let seSecKey = try XCTUnwrap(OpenPeachSecurity.SecKeyCreateRandomKey([
            OpenPeachSecurity.kSecAttrTokenID: OpenPeachSecurity.kSecAttrTokenIDSecureEnclave,
            OpenPeachSecurity.kSecAttrKeyType: OpenPeachSecurity.kSecAttrKeyTypeECSECPrimeRandom,
            OpenPeachSecurity.kSecAttrKeySizeInBits: 256,
        ], &secErr))
        let peer = P256.KeyAgreement.PrivateKey()

        // Valid under original (appId, simulatorId)
        _ = try seKey.signature(for: Data("ok".utf8))
        _ = try seAgree.sharedSecretFromKeyAgreement(with: peer.publicKey)
        XCTAssertNotNil(OpenPeachSecurity.SecKeyCreateSignature(seSecKey, .ecdsaSignatureMessageX962SHA256, Data("ok".utf8), &secErr))

        // Switch appId: cached handles MUST fail
        OpenPeachSecureEnclaveRuntime.appId = "com.other.app"
        XCTAssertThrowsError(try seKey.signature(for: Data("ok".utf8))) { err in
            XCTAssertEqual(err as? CryptoKitError, .invalidDataRepresentation)
        }
        XCTAssertThrowsError(try seAgree.sharedSecretFromKeyAgreement(with: peer.publicKey)) { err in
            XCTAssertEqual(err as? CryptoKitError, .invalidDataRepresentation)
        }
        secErr = nil
        XCTAssertNil(OpenPeachSecurity.SecKeyCreateSignature(seSecKey, .ecdsaSignatureMessageX962SHA256, Data("ok".utf8), &secErr))
        XCTAssertNotNil(secErr)

        // Switch simulatorId: cached handles MUST fail
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "a|b", simulatorId: "sim-other")
        XCTAssertThrowsError(try seKey.signature(for: Data("ok".utf8))) { err in
            XCTAssertEqual(err as? CryptoKitError, .invalidDataRepresentation)
        }
        secErr = nil
        XCTAssertNil(OpenPeachSecurity.SecKeyCreateSignature(seSecKey, .ecdsaSignatureMessageX962SHA256, Data("ok".utf8), &secErr))
        XCTAssertNotNil(secErr)
    }

    func testKeychainPreservesSEAndPublicKeysWhenSEDisabledAndAvoidsAppIdFilenameCollision() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("openpeach-kc-se-persist-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        OpenPeachKeychainStore.setPersistenceDirectory(tempDir)
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "com.a/b", simulatorId: "sim-persist")

        var pubKey: OpenPeachSecurity.SecKey? = nil
        var privKey: OpenPeachSecurity.SecKey? = nil
        let genStatus = OpenPeachSecurity.SecKeyGeneratePair([
            OpenPeachSecurity.kSecAttrTokenID: OpenPeachSecurity.kSecAttrTokenIDSecureEnclave,
            OpenPeachSecurity.kSecAttrKeyType: OpenPeachSecurity.kSecAttrKeyTypeECSECPrimeRandom,
            OpenPeachSecurity.kSecAttrKeySizeInBits: 256,
            OpenPeachSecurity.kSecPrivateKeyAttrs: [
                OpenPeachSecurity.kSecAttrIsPermanent: true,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("se-persist-tag".utf8),
                OpenPeachSecurity.kSecAttrAccessGroup: "group.openpeach.shared",
                OpenPeachSecurity.kSecAttrAccessible: OpenPeachSecurity.kSecAttrAccessibleAfterFirstUnlock,
            ],
        ], &pubKey, &privKey)
        XCTAssertEqual(genStatus, OpenPeachSecurity.errSecSuccess)
        let unwrappedPub = try XCTUnwrap(pubKey)

        // Also persist the public key in Keychain
        XCTAssertEqual(
            OpenPeachSecurity.SecItemAdd([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
                OpenPeachSecurity.kSecAttrKeyClass: OpenPeachSecurity.kSecAttrKeyClassPublic,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("se-persist-pub".utf8),
                OpenPeachSecurity.kSecValueRef: unwrappedPub,
            ], nil),
            OpenPeachSecurity.errSecSuccess
        )

        // Verify accessGroup and accessible attributes were preserved
        var attrOut: Any? = nil
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("se-persist-tag".utf8),
                OpenPeachSecurity.kSecReturnAttributes: true,
            ], &attrOut),
            OpenPeachSecurity.errSecSuccess
        )
        let attrDict = try XCTUnwrap(attrOut as? [String: Any])
        XCTAssertEqual(attrDict[OpenPeachSecurity.kSecAttrAccessGroup as String] as? String, "group.openpeach.shared")
        XCTAssertEqual(attrDict[OpenPeachSecurity.kSecAttrAccessible as String] as? String, OpenPeachSecurity.kSecAttrAccessibleAfterFirstUnlock as String)

        // Disable SE, reload from disk, and write an unrelated Keychain item (forcing persistRecordsLocked)
        OpenPeachSecureEnclaveRuntime.isAvailable = false
        OpenPeachKeychainStore.reloadFromDisk(appId: "com.a/b")
        XCTAssertEqual(
            OpenPeachSecurity.SecItemAdd([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
                OpenPeachSecurity.kSecAttrService: "other",
                OpenPeachSecurity.kSecAttrAccount: "item",
                OpenPeachSecurity.kSecValueData: Data("val".utf8),
            ], nil),
            OpenPeachSecurity.errSecSuccess
        )

        // Accessing SE key ref while SE disabled fails cleanly with errSecNotAvailable
        var refOut: Any? = nil
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("se-persist-tag".utf8),
                OpenPeachSecurity.kSecReturnRef: true,
            ], &refOut),
            OpenPeachSecurity.errSecNotAvailable
        )

        // Re-enable SE on the same simulator and reload from disk -> BOTH SE key and public key MUST survive!
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "com.a/b", simulatorId: "sim-persist")
        OpenPeachKeychainStore.reloadFromDisk(appId: "com.a/b")

        refOut = nil
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("se-persist-tag".utf8),
                OpenPeachSecurity.kSecReturnRef: true,
            ], &refOut),
            OpenPeachSecurity.errSecSuccess
        )
        let reloadedPriv = try XCTUnwrap(refOut as? OpenPeachSecurity.SecKey)

        var pubOut: Any? = nil
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
                OpenPeachSecurity.kSecAttrKeyClass: OpenPeachSecurity.kSecAttrKeyClassPublic,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("se-persist-pub".utf8),
                OpenPeachSecurity.kSecReturnRef: true,
            ], &pubOut),
            OpenPeachSecurity.errSecSuccess
        )
        let reloadedPub = try XCTUnwrap(pubOut as? OpenPeachSecurity.SecKey)

        let msg = Data("survived reload while SE disabled".utf8)
        let sig = try XCTUnwrap(OpenPeachSecurity.SecKeyCreateSignature(reloadedPriv, .ecdsaSignatureMessageX962SHA256, msg, nil))
        XCTAssertTrue(OpenPeachSecurity.SecKeyVerifySignature(reloadedPub, .ecdsaSignatureMessageX962SHA256, msg, sig, nil))

        // AppId filename collision check: "com.a/b" vs "com.a:b" vs "com.a_b" vs "com.A/b"
        for variant in ["com.a:b", "com.a_b", "com.A/b"] {
            OpenPeachSecureEnclaveRuntime.appId = variant
            var out: Any? = nil
            XCTAssertEqual(
                OpenPeachSecurity.SecItemCopyMatching([
                    OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
                    OpenPeachSecurity.kSecAttrService: "other",
                    OpenPeachSecurity.kSecAttrAccount: "item",
                    OpenPeachSecurity.kSecReturnData: true,
                ], &out),
                OpenPeachSecurity.errSecItemNotFound,
                "AppId \(variant) must not collide with com.a/b"
            )
        }
    }

    func testSecKeyAuthContextStripRebindUnsupportedAlgorithmAndUpdateCollision() throws {
        OpenPeachSecureEnclaveRuntime.configure(isAvailable: true, appId: "com.openpeach.authrebind", simulatorId: "sim-rebind")
        let ac = try XCTUnwrap(
            OpenPeachSecurity.SecAccessControlCreateWithFlags(
                nil,
                OpenPeachSecurity.kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                [.privateKeyUsage, .userPresence],
                nil
            )
        )

        let creatorCtx = LAContext()
        creatorCtx.openPeachSetAuthenticated(true)

        // Create permanent software key AND permanent SE key using creator's authenticated LAContext
        let swKey = try XCTUnwrap(OpenPeachSecurity.SecKeyCreateRandomKey([
            OpenPeachSecurity.kSecAttrKeyType: OpenPeachSecurity.kSecAttrKeyTypeECSECPrimeRandom,
            OpenPeachSecurity.kSecAttrKeySizeInBits: 256,
            OpenPeachSecurity.kSecPrivateKeyAttrs: [
                OpenPeachSecurity.kSecAttrIsPermanent: true,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("sw-auth-key".utf8),
                OpenPeachSecurity.kSecAttrAccessControl: ac,
                OpenPeachSecurity.kSecUseAuthenticationContext: creatorCtx,
            ],
        ], nil))

        let seKey = try XCTUnwrap(OpenPeachSecurity.SecKeyCreateRandomKey([
            OpenPeachSecurity.kSecAttrTokenID: OpenPeachSecurity.kSecAttrTokenIDSecureEnclave,
            OpenPeachSecurity.kSecAttrKeyType: OpenPeachSecurity.kSecAttrKeyTypeECSECPrimeRandom,
            OpenPeachSecurity.kSecAttrKeySizeInBits: 256,
            OpenPeachSecurity.kSecPrivateKeyAttrs: [
                OpenPeachSecurity.kSecAttrIsPermanent: true,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("se-auth-key".utf8),
                OpenPeachSecurity.kSecAttrAccessControl: ac,
                OpenPeachSecurity.kSecUseAuthenticationContext: creatorCtx,
            ],
        ], nil))

        // Fetch both WITHOUT kSecUseAuthenticationContext (while default interactive auth is enabled)
        LAContext.openPeachSimulatedBiometryAvailable = true
        LAContext.openPeachSimulatedAuthOutcome = true
        var swFetched: Any? = nil
        var seFetched: Any? = nil
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("sw-auth-key".utf8),
                OpenPeachSecurity.kSecReturnRef: true,
            ], &swFetched),
            OpenPeachSecurity.errSecSuccess
        )
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("se-auth-key".utf8),
                OpenPeachSecurity.kSecReturnRef: true,
            ], &seFetched),
            OpenPeachSecurity.errSecSuccess
        )
        let swNoCtx = try XCTUnwrap(swFetched as? OpenPeachSecurity.SecKey)
        let seNoCtx = try XCTUnwrap(seFetched as? OpenPeachSecurity.SecKey)

        // Now turn off simulated interactive auth: creator's authenticated context MUST NOT have leaked!
        LAContext.openPeachSimulatedAuthOutcome = false
        var err: NSError? = nil
        XCTAssertNil(OpenPeachSecurity.SecKeyCreateSignature(swNoCtx, .ecdsaSignatureMessageX962SHA256, Data("msg".utf8), &err))
        XCTAssertEqual(err?.code, Int(OpenPeachSecurity.errSecAuthFailed))

        err = nil
        XCTAssertNil(OpenPeachSecurity.SecKeyCreateSignature(seNoCtx, .ecdsaSignatureMessageX962SHA256, Data("msg".utf8), &err))
        XCTAssertEqual(err?.code, Int(OpenPeachSecurity.errSecAuthFailed))

        // Fetch with a fresh authenticated context -> succeeds, then fails after invalidation
        let readerCtx = LAContext()
        readerCtx.openPeachSetAuthenticated(true)
        swFetched = nil
        XCTAssertEqual(
            OpenPeachSecurity.SecItemCopyMatching([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassKey,
                OpenPeachSecurity.kSecAttrApplicationTag: Data("sw-auth-key".utf8),
                OpenPeachSecurity.kSecUseAuthenticationContext: readerCtx,
                OpenPeachSecurity.kSecReturnRef: true,
            ], &swFetched),
            OpenPeachSecurity.errSecSuccess
        )
        let swRebound = try XCTUnwrap(swFetched as? OpenPeachSecurity.SecKey)
        XCTAssertNotNil(OpenPeachSecurity.SecKeyCreateSignature(swRebound, .ecdsaSignatureMessageX962SHA256, Data("msg".utf8), &err))
        readerCtx.invalidate()
        err = nil
        XCTAssertNil(OpenPeachSecurity.SecKeyCreateSignature(swRebound, .ecdsaSignatureMessageX962SHA256, Data("msg".utf8), &err))
        XCTAssertEqual(err?.code, Int(OpenPeachSecurity.errSecAuthFailed))

        // Unsupported SecKeyAlgorithm MUST return errSecUnimplemented (for both SW & SE keys and verify)
        err = nil
        XCTAssertNil(OpenPeachSecurity.SecKeyCreateSignature(swKey, .ecdhKeyExchangeStandard, Data(repeating: 1, count: 32), &err))
        XCTAssertEqual(err?.code, Int(OpenPeachSecurity.errSecUnimplemented))

        err = nil
        XCTAssertNil(OpenPeachSecurity.SecKeyCreateSignature(seKey, .ecdhKeyExchangeStandard, Data(repeating: 1, count: 32), &err))
        XCTAssertEqual(err?.code, Int(OpenPeachSecurity.errSecUnimplemented))

        err = nil
        let swPub = try XCTUnwrap(OpenPeachSecurity.SecKeyCopyPublicKey(swKey))
        XCTAssertFalse(OpenPeachSecurity.SecKeyVerifySignature(swPub, .ecdhKeyExchangeStandard, Data(repeating: 1, count: 32), Data(repeating: 0, count: 64), &err))
        XCTAssertEqual(err?.code, Int(OpenPeachSecurity.errSecUnimplemented))

        // SecItemUpdate unique-key collision MUST return errSecDuplicateItem
        XCTAssertEqual(
            OpenPeachSecurity.SecItemAdd([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
                OpenPeachSecurity.kSecAttrService: "svc",
                OpenPeachSecurity.kSecAttrAccount: "a1",
                OpenPeachSecurity.kSecValueData: Data("1".utf8),
            ], nil),
            OpenPeachSecurity.errSecSuccess
        )
        XCTAssertEqual(
            OpenPeachSecurity.SecItemAdd([
                OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
                OpenPeachSecurity.kSecAttrService: "svc",
                OpenPeachSecurity.kSecAttrAccount: "a2",
                OpenPeachSecurity.kSecValueData: Data("2".utf8),
            ], nil),
            OpenPeachSecurity.errSecSuccess
        )
        XCTAssertEqual(
            OpenPeachSecurity.SecItemUpdate(
                [
                    OpenPeachSecurity.kSecClass: OpenPeachSecurity.kSecClassGenericPassword,
                    OpenPeachSecurity.kSecAttrService: "svc",
                    OpenPeachSecurity.kSecAttrAccount: "a2",
                ],
                [OpenPeachSecurity.kSecAttrAccount: "a1"]
            ),
            OpenPeachSecurity.errSecDuplicateItem
        )
    }

    func testNonCanonicalDerRejectionAndX963PublicKeyConsistencyCheck() throws {
        // 1. Negative ASN.1 INTEGER (MSB set without leading 0x00): r = [0x80, 0x01], s = [0x01]
        let negativeRDer = Data([0x30, 0x07, 0x02, 0x02, 0x80, 0x01, 0x02, 0x01, 0x01])
        XCTAssertThrowsError(try P256.Signing.ECDSASignature(derRepresentation: negativeRDer))

        // 2. Non-minimal leading 0x00 padding: r = [0x00, 0x7f], s = [0x01]
        let nonMinimalPadDer = Data([0x30, 0x07, 0x02, 0x02, 0x00, 0x7f, 0x02, 0x01, 0x01])
        XCTAssertThrowsError(try P256.Signing.ECDSASignature(derRepresentation: nonMinimalPadDer))

        // 3. Double leading zero: r = [0x00, 0x00, 0x80], s = [0x01]
        let doubleZeroDer = Data([0x30, 0x08, 0x02, 0x03, 0x00, 0x00, 0x80, 0x02, 0x01, 0x01])
        XCTAssertThrowsError(try P256.Signing.ECDSASignature(derRepresentation: doubleZeroDer))

        // 4. Empty integer (len == 0): r = [], s = [0x01]
        let emptyIntDer = Data([0x30, 0x05, 0x02, 0x00, 0x02, 0x01, 0x01])
        XCTAssertThrowsError(try P256.Signing.ECDSASignature(derRepresentation: emptyIntDer))

        // 5. Valid canonical DER with minimal sign-padding 0x00 before 0x80 succeeds
        let canonicalDer = Data([0x30, 0x07, 0x02, 0x02, 0x00, 0x80, 0x02, 0x01, 0x01])
        let parsed = try P256.Signing.ECDSASignature(derRepresentation: canonicalDer)
        XCTAssertEqual(parsed.rawRepresentation[31], 0x80)
        XCTAssertEqual(parsed.rawRepresentation[63], 0x01)

        // 6. P256.Signing.PrivateKey(x963Representation:) rejects mismatched public key bytes
        let validKey = P256.Signing.PrivateKey()
        var badX963 = Array(validKey.x963Representation)
        badX963[1] ^= 0x01
        XCTAssertThrowsError(try P256.Signing.PrivateKey(x963Representation: Data(badX963)))
    }
}
