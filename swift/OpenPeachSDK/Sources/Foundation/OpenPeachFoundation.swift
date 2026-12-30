@_exported import Foundation
#if canImport(Glibc)
@_exported import Glibc
#elseif canImport(Musl)
@_exported import Musl
#elseif canImport(CRT)
@_exported import CRT
#endif
