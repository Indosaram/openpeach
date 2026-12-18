// swift-tools-version: 6.0
//
// OpenPeach Phase B Embedded Swift SDK (GAP-4 / Wave P5-A).
// Zero existentials, zero reflection, zero heavy Foundation/ICU runtime —
// communicates strictly across the C-ABI `op_commit.h` host-resident compositor boundary.
import PackageDescription

let package = Package(
    name: "OpenPeachEmbeddedSDK",
    products: [
        .library(name: "OpenPeachCommit", targets: ["OpenPeachCommit"]),
        .library(name: "SwiftUI", targets: ["SwiftUI"]),
        .library(name: "Foundation", targets: ["Foundation"]),
        .library(name: "UIKit", targets: ["UIKit"]),
        .library(name: "SwiftData", targets: ["SwiftData"]),
    ],
    targets: [
        .target(name: "OpenPeachCommit"),
        .target(
            name: "SwiftUI",
            dependencies: ["OpenPeachCommit"]
        ),
        .target(
            name: "Foundation"
        ),
        .target(
            name: "UIKit",
            dependencies: ["OpenPeachCommit", "SwiftUI"]
        ),
        .target(
            name: "SwiftData"
        ),
    ]
)
