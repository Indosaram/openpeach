import Foundation
import OpenPeachSecurity
import Testing

/// The clean-room keychain; on a Mac the Security module is
/// Apple's and Foundation brings it along, hence the full names.
@Suite(.serialized) struct KeychainTests {
    private func query(_ more: [CFString: Any] = [:]) -> CFDictionary {
        var all: [String: Any] = [
            OpenPeachSecurity.kSecClass as String: OpenPeachSecurity.kSecClassGenericPassword, OpenPeachSecurity.kSecAttrService as String: "tests", OpenPeachSecurity.kSecAttrAccount as String: "me",
        ]
        for (key, value) in more { all[key as String] = value }
        return all as CFDictionary
    }

    @Test func addFindUpdateDelete() {
        _ = OpenPeachSecurity.SecItemDelete(query())
        #expect(OpenPeachSecurity.SecItemCopyMatching(query(), nil) == OpenPeachSecurity.errSecItemNotFound)
        #expect(OpenPeachSecurity.SecItemAdd(query([OpenPeachSecurity.kSecValueData: Data([1, 2])]), nil) == OpenPeachSecurity.errSecSuccess)
        #expect(OpenPeachSecurity.SecItemAdd(query([OpenPeachSecurity.kSecValueData: Data([3])]), nil) == OpenPeachSecurity.errSecDuplicateItem)
        #expect(OpenPeachSecurity.SecItemUpdate(query(), [OpenPeachSecurity.kSecValueData as String: Data([9])] as CFDictionary) == OpenPeachSecurity.errSecSuccess)
        var found: CFTypeRef?
        #expect(OpenPeachSecurity.SecItemCopyMatching(query([OpenPeachSecurity.kSecReturnData: true]), &found) == OpenPeachSecurity.errSecSuccess)
        #expect(found as? Data == Data([9]))
        #expect(OpenPeachSecurity.SecItemDelete(query()) == OpenPeachSecurity.errSecSuccess)
        #expect(OpenPeachSecurity.SecItemDelete(query()) == OpenPeachSecurity.errSecItemNotFound)
    }

    @Test func randomBytes() {
        var bytes = [UInt8](repeating: 0, count: 64)
        #expect(OpenPeachSecurity.SecRandomCopyBytes(OpenPeachSecurity.kSecRandomDefault, bytes.count, &bytes) == OpenPeachSecurity.errSecSuccess)
        #expect(Set(bytes).count > 16)
    }
}
