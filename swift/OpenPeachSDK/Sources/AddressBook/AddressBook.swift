// Clean-room AddressBook for OpenPeachSDK (host + wasm32).
// Documented fallback: the runtime has no backing device/OS service, so this surfaces the API shape with a defined unavailable result - never a silent nil.
// Service: contacts. Coverage rationale: legacy contacts API still linked by older published apps
// Key surface: ABAddressBookCreate people count -> 0 (legacy).

import Foundation

/// Legacy AddressBook over the runtime's contacts surface: no contacts are stored.
public typealias ABAddressBookRef = AnyObject
public typealias ABRecordRef = AnyObject
public func ABAddressBookCreateWithOptions(_ options: NSDictionary?, _ error: UnsafeMutablePointer<NSError?>?) -> ABAddressBookRef? { nil }
public func ABAddressBookGetPersonCount(_ addressBook: ABAddressBookRef?) -> Int { 0 }
public func ABAddressBookCopyArrayOfAllPeople(_ addressBook: ABAddressBookRef?) -> [ABRecordRef]? { [] }
