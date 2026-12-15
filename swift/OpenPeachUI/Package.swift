// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OpenPeachUI",
    products: [
        .library(name: "OpenPeachUI", targets: ["OpenPeachUI"]),
    ],
    targets: [
        .target(name: "OpenPeachUI"),
        .testTarget(name: "OpenPeachUITests", dependencies: ["OpenPeachUI"]),
    ]
)
