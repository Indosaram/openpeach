// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OpenPeachSwiftWasm",
    products: [
        .executable(name: "OpenPeachSwiftWasm", targets: ["OpenPeachSwiftWasm"]),
    ],
    targets: [
        .executableTarget(
            name: "OpenPeachSwiftWasm",
            linkerSettings: [
                .unsafeFlags(
                    [
                        "-Xlinker", "--strip-all",
                        "-Xlinker", "--export=op_swift_int64_shl",
                        "-Xlinker", "--export=op_swift_int64_from_f64",
                        "-Xlinker", "--export=op_swift_spring_step",
                        "-Xlinker", "--export=op_swift_landmark_count",
                        "-Xlinker", "--export=op_swift_favorite_count",
                    ],
                    .when(platforms: [.wasi])
                ),
            ]
        ),
    ]
)
