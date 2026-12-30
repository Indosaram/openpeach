#if os(WASI)
#if canImport(OpenPeachMach)
@_exported import OpenPeachMach
#endif
@_exported import WASILibc
import Foundation

public let IFF_UP: UInt32 = 0x1
public let NI_MAXHOST: Int32 = 1025
public let NI_NUMERICHOST: Int32 = 2

public extension sockaddr {
    var sa_len: UInt8 { 16 }
}

/// There is no kernel with settings to ask, so every name is unknown (ENOENT).
public func sysctlbyname(
    _ name: UnsafePointer<CChar>?, _ oldp: UnsafeMutableRawPointer?, _ oldlenp: UnsafeMutablePointer<Int>?,
    _ newp: UnsafeMutableRawPointer?, _ newlen: Int
) -> Int32 {
    errno = ENOENT
    return -1
}

public func getifaddrs(_ ifap: UnsafeMutablePointer<UnsafeMutablePointer<ifaddrs>?>?) -> Int32 {
    ifap?.pointee = nil
    return -1
}

public func freeifaddrs(_ ifp: UnsafeMutablePointer<ifaddrs>?) {
    _ = ifp
}

public func getnameinfo(
    _ sa: UnsafePointer<sockaddr>?,
    _ salen: socklen_t,
    _ host: UnsafeMutablePointer<CChar>?,
    _ hostlen: socklen_t,
    _ serv: UnsafeMutablePointer<CChar>?,
    _ servlen: socklen_t,
    _ flags: Int32
) -> Int32 {
    _ = (sa, salen, host, hostlen, serv, servlen, flags)
    return -1
}
#endif
