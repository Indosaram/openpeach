// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OpenPeachKit",
    products: [
        .library(name: "OpenPeachKit", targets: ["OpenPeachKit"]),
    ],
    targets: [
        .target(name: "OpenPeachKit"),
        .testTarget(name: "OpenPeachKitTests", dependencies: ["OpenPeachKit"]),
    ]
)
