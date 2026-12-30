// swift-tools-version: 6.0
//
// OpenPeach clean-room Apple framework SDK (plan: .omo/plans/architecture-switch.md, decision D1).
// One target per framework, named like the Apple module so app sources compile unmodified.
// Every framework commits to the engine only through the C contract in
// Sources/OpenPeachCommit/include/op_commit.h (mirrored by packages/core/src/scene-commit-format.ts).
//
// Phase 1 targets: OpenPeachCommit, OpenPeachFoundation, CoreGraphics, QuartzCore, CoreText, UIKit.
// Phase 2 targets: SwiftUI (hosted directly on UIKit) and 9 Apple framework shims (Charts, MapKit,
// SwiftData, AVKit, PhotosUI, CoreMotion, CoreBluetooth, CoreLocation, LocalAuthentication).
import PackageDescription

let sdkTargets: [Target.Dependency] = [
    "OpenPeachCommit", "OpenPeachFoundation", "OpenPeachObservation", "CoreGraphics", "QuartzCore", "CoreText", "UIKit", "Combine", "UniformTypeIdentifiers", "OSLog", "os",
]

let allSDKTargets: [Target.Dependency] = sdkTargets + [
    "SwiftUI",
    "CoreLocation",
    "LocalAuthentication",
    "CoreMotion",
    "CoreBluetooth",
    "MapKit",
    "AVKit",
    "PhotosUI",
    "Charts",
    "SwiftData",
    "StoreKit",
    "AuthenticationServices",
    "WeatherKit",
    "ActivityKit",
    "AppIntents",
    "WidgetKit",
    "AVFoundation",
    "Speech",
    "Network",
    "WebKit",
    "UserNotifications",
    "SpriteKit",
    "CryptoKit",
    "OpenPeachSecurity",
]

#if os(macOS)
let uttypeHostDependencies: [Target.Dependency] = [
    .target(name: "UniformTypeIdentifiersHostBridge", condition: .when(platforms: [.macOS])),
]
let osHostDependencies: [Target.Dependency] = [
    "OSLog",
    .target(name: "osHostBridge", condition: .when(platforms: [.macOS])),
]
#else
let uttypeHostDependencies: [Target.Dependency] = []
let osHostDependencies: [Target.Dependency] = ["OSLog"]
#endif

let package = Package(
    name: "OpenPeachSDK",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "OpenPeachCommit", targets: ["OpenPeachCommit"]),
        .library(name: "OpenPeachFoundation", targets: ["OpenPeachFoundation"]),
        .library(name: "OpenPeachObservation", targets: ["OpenPeachObservation"]),
        .library(name: "CoreGraphics", targets: ["CoreGraphics"]),
        .library(name: "QuartzCore", targets: ["QuartzCore"]),
        .library(name: "CoreText", targets: ["CoreText"]),
        .library(name: "UIKit", targets: ["UIKit"]),
        .library(name: "SwiftUI", targets: ["SwiftUI"]),
        .library(name: "CoreLocation", targets: ["CoreLocation"]),
        .library(name: "LocalAuthentication", targets: ["LocalAuthentication"]),
        .library(name: "CoreMotion", targets: ["CoreMotion"]),
        .library(name: "CoreBluetooth", targets: ["CoreBluetooth"]),
        .library(name: "UniformTypeIdentifiers", targets: ["UniformTypeIdentifiers"]),
        .library(name: "OSLog", targets: ["OSLog"]),
        .library(name: "os", targets: ["os"]),
        .library(name: "Combine", targets: ["Combine"]),
        .library(name: "MapKit", targets: ["MapKit"]),
        .library(name: "AVKit", targets: ["AVKit"]),
        .library(name: "PhotosUI", targets: ["PhotosUI"]),
        .library(name: "Charts", targets: ["Charts"]),
        .library(name: "SwiftData", targets: ["SwiftData"]),
        .library(name: "StoreKit", targets: ["StoreKit"]),
        .library(name: "AuthenticationServices", targets: ["AuthenticationServices"]),
        .library(name: "WeatherKit", targets: ["WeatherKit"]),
        .library(name: "ActivityKit", targets: ["ActivityKit"]),
        .library(name: "AppIntents", targets: ["AppIntents"]),
        .library(name: "WidgetKit", targets: ["WidgetKit"]),
        .library(name: "AVFoundation", targets: ["AVFoundation"]),
        .library(name: "Speech", targets: ["Speech"]),
        .library(name: "Network", targets: ["Network"]),
        .library(name: "WebKit", targets: ["WebKit"]),
        .library(name: "UserNotifications", targets: ["UserNotifications"]),
        .library(name: "SpriteKit", targets: ["SpriteKit"]),
        .library(name: "CryptoKit", targets: ["CryptoKit"]),
        // Named `OpenPeachSecurity` (like `OpenPeachFoundation`) because on macOS Darwin,
        // `Foundation` transitively imports Apple's system `Security` Clang module; naming
        // this target `Security` shadows Darwin's system framework during `swift test`.
        .library(name: "OpenPeachSecurity", targets: ["OpenPeachSecurity"]),
        .library(name: "ExpoModulesCore", targets: ["ExpoModulesCore"]),
    ],
    targets: [
        // C contract: op codes, field ids, buffer layout, host imports and wasm exports.
        .target(name: "OpenPeachCommit"),
        // Foundation additions (run loop with CFRunLoop observer phases). Re-exports the toolchain's
        // swift-foundation; the module cannot itself be named `Foundation` without shadowing it.
        .target(name: "OpenPeachFoundation", path: "Sources/Foundation"),
        // Observation bridge (re-exports toolchain `Observation` + cancellable tracking tokens
        // without shadowing `Observation` or `ObservationMacros` on Darwin or wasm32).
        .target(name: "OpenPeachObservation", path: "Sources/Observation"),
        .target(name: "CoreGraphics"),
        .target(name: "QuartzCore", dependencies: ["OpenPeachFoundation", "CoreGraphics", "OpenPeachCommit"]),
        .target(name: "CoreText", dependencies: ["CoreGraphics", "OpenPeachCommit"]),
        .target(
            name: "UIKit",
            dependencies: ["OpenPeachFoundation", "CoreGraphics", "QuartzCore", "CoreText", "OpenPeachCommit"]
        ),
        // Phase 2: SwiftUI hosted directly on UIKit/CALayer (zero JSON).
        .target(
            name: "SwiftUI",
            dependencies: ["OpenPeachFoundation", "OpenPeachObservation", "CoreGraphics", "QuartzCore", "CoreText", "OpenPeachCommit", "UIKit", "Combine"]
        ),
        // Phase 2: Apple framework shims.
        .target(name: "Combine"),
        .target(name: "CoreLocation", dependencies: ["OpenPeachCommit"]),
        .target(name: "LocalAuthentication"),
        .target(name: "CoreMotion"),
        .target(name: "CoreBluetooth"),
        .target(
            name: "UniformTypeIdentifiers",
            dependencies: uttypeHostDependencies,
            exclude: ["HostBridge"]
        ),
        .target(name: "OSLog"),
        .target(
            name: "os",
            dependencies: osHostDependencies,
            exclude: ["HostBridge"]
        ),
        .target(name: "MapKit", dependencies: ["CoreLocation", "CoreGraphics", "UIKit", "SwiftUI"]),
        .target(name: "AVKit", dependencies: ["UIKit", "SwiftUI"]),
        .target(name: "PhotosUI", dependencies: ["UIKit", "SwiftUI"]),
        .target(name: "Charts", dependencies: ["CoreGraphics", "QuartzCore", "UIKit", "SwiftUI"]),
        .target(name: "SwiftData", dependencies: ["SwiftUI"]),
        .target(name: "StoreKit", dependencies: ["SwiftUI"]),
        .target(name: "AuthenticationServices", dependencies: ["UIKit", "SwiftUI"]),
        .target(name: "WeatherKit", dependencies: ["CoreLocation", "OpenPeachCommit"]),
        .target(name: "ActivityKit", dependencies: ["UserNotifications"]),
        .target(name: "AppIntents", dependencies: ["SwiftUI"]),
        .target(name: "WidgetKit", dependencies: ["CoreGraphics", "SwiftUI", "AppIntents", "ActivityKit"]),
        .target(name: "AVFoundation", dependencies: ["OpenPeachFoundation"]),
        .target(name: "Speech", dependencies: ["OpenPeachFoundation", "AVFoundation"]),
        .target(name: "Network", dependencies: ["OpenPeachFoundation"]),
        .target(name: "WebKit", dependencies: ["CoreGraphics", "UIKit"]),
        .target(name: "UserNotifications"),
        .target(
            name: "SpriteKit",
            dependencies: ["OpenPeachFoundation", "CoreGraphics", "QuartzCore", "UIKit", "SwiftUI", "OpenPeachCommit"]
        ),
        .target(
            name: "CryptoKit",
            dependencies: ["OpenPeachFoundation", "LocalAuthentication"]
        ),
        // Named `OpenPeachSecurity` to avoid shadowing Darwin's system `Security` framework
        // imported transitively by `Foundation` on macOS hosts (same pattern as `OpenPeachFoundation`).
        .target(
            name: "OpenPeachSecurity",
            dependencies: ["OpenPeachFoundation", "LocalAuthentication", "CryptoKit"]
        ),
        // Phase 4: Clean-room ExpoModulesCore wasm32 port + HapticsModule + FontModule.
        .target(
            name: "ExpoModulesCore",
            dependencies: ["OpenPeachFoundation", "CoreGraphics", "CoreText", "UIKit", "OpenPeachCommit"]
        ),
        // Host-side `swift test` unit tests, one per framework track. On a Darwin host these module
        // names shadow Apple's, and XCTest's Foundation import then resolves them from the build
        // directory, so every test target links the whole SDK.
        .testTarget(name: "OpenPeachCommitTests", dependencies: sdkTargets),
        .testTarget(name: "CoreGraphicsTests", dependencies: sdkTargets),
        .testTarget(name: "QuartzCoreTests", dependencies: sdkTargets),
        .testTarget(name: "CoreTextTests", dependencies: sdkTargets),
        .testTarget(name: "UIKitTests", dependencies: sdkTargets + ["SwiftUI"]),
        .testTarget(name: "SwiftUITests", dependencies: allSDKTargets),
        .testTarget(
            name: "AppleShimTests",
            dependencies: allSDKTargets
        ),
        .testTarget(name: "SpriteKitTests", dependencies: allSDKTargets),
        .testTarget(name: "CryptoKitSecurityTests", dependencies: allSDKTargets),
        .testTarget(name: "ExpoModulesCoreTests", dependencies: sdkTargets + ["ExpoModulesCore"]),
    ]
)

#if os(macOS)
// Objective-C host bridges are macOS-only; declaring them conditionally prevents SwiftPM on
// Linux/Windows from attempting to compile `.m` sources without an Apple ObjC runtime.
package.targets.append(contentsOf: [
    .target(
        name: "UniformTypeIdentifiersHostBridge",
        path: "Sources/UniformTypeIdentifiers/HostBridge"
    ),
    .target(
        name: "osHostBridge",
        path: "Sources/os/HostBridge"
    ),
])
#endif
