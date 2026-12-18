// swift-tools-version: 6.0
//
// OpenPeach Phase B Embedded Swift SDK (GAP-4).
// Zero existentials, zero Foundation, zero reflection — communicates strictly
// across the C-ABI `op_commit.h` host-resident compositor boundary.
import PackageDescription

let package = Package(
    name: "OpenPeachEmbeddedSDK",
    products: [
        .library(name: "OpenPeachCommit", targets: ["OpenPeachCommit"]),
        .library(name: "SwiftUI", targets: ["SwiftUI"]),
    ],
    targets: [
        .target(name: "OpenPeachCommit"),
        .target(
            name: "SwiftUI",
            dependencies: ["OpenPeachCommit"]
        ),
    ]
)
