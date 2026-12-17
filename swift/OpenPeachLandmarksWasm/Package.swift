// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OpenPeachLandmarksWasm",
    products: [
        .executable(name: "OpenPeachLandmarksWasm", targets: ["OpenPeachLandmarksWasm"]),
    ],
    dependencies: [
        .package(path: "../OpenPeachSDK"),
    ],
    targets: [
        .executableTarget(
            name: "OpenPeachLandmarksWasm",
            dependencies: [
                .product(name: "CoreLocation", package: "OpenPeachSDK"),
                .product(name: "SwiftUI", package: "OpenPeachSDK"),
                .product(name: "MapKit", package: "OpenPeachSDK"),
            ],
            linkerSettings: [
                .unsafeFlags(
                    [
                        "-Xlinker", "--strip-all",
                        "-Xlinker", "--export=op_landmarks_render",
                        "-Xlinker", "--export=op_landmarks_get_buf_ptr",
                        "-Xlinker", "--export=op_landmarks_get_buf_len",
                        "-Xlinker", "--export=op_landmarks_toggle_favorites",
                        "-Xlinker", "--export=op_landmarks_select_landmark",
                        "-Xlinker", "--export=op_landmarks_navigate_back",
                        "-Xlinker", "--export=op_landmarks_is_favorites_only",
                        "-Xlinker", "--export=op_landmarks_current_screen_id",
                    ],
                    .when(platforms: [.wasi])
                ),
            ]
        ),
    ]
)
