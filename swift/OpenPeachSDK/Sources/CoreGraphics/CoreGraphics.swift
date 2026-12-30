// OpenPeach clean-room CoreGraphics (plan: .omo/plans/architecture-switch.md, track T2).
//
// CGFloat, CGPoint, CGSize and CGRect come from Foundation: swift-corelibs-foundation defines them
// with their full API on wasm, and on a Darwin host Foundation brings Apple's C structs, whose Swift
// API this module (which shadows Apple's CoreGraphics overlay) restores in CGGeometryHost.swift.
// Everything Foundation does not provide on either platform is declared here once.
@_exported import OpenPeachFoundation
#if canImport(Glibc)
@_exported import Glibc
#elseif canImport(Musl)
@_exported import Musl
#elseif canImport(CRT)
@_exported import CRT
#endif
