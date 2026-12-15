// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OpenPeachKit",
    products: [
        .library(name: "OpenPeachKit", targets: ["OpenPeachKit"]),
        .executable(name: "OpenPeachSwiftApp", targets: ["OpenPeachSwiftApp"]),
    ],
    targets: [
        .target(name: "OpenPeachKit"),
        .executableTarget(
            name: "OpenPeachSwiftApp",
            dependencies: ["OpenPeachKit"]
        ),
        .testTarget(name: "OpenPeachKitTests", dependencies: ["OpenPeachKit"]),
    ]
)
