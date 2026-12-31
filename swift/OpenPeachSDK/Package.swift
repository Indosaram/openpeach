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
    "CoreTransferable",
    "Metal",
    "NaturalLanguage",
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
    "AVFAudio",
    "CoreVideo",
    "CoreMedia",
    "VideoToolbox",
    "ImageIO",
    "Security",
    "OpenPeachSecurity",
    "SafariServices",
    "GameController",
    "BackgroundTasks",
    "Vision",
    "VisionKit",
    "CoreML",
    "Accelerate",
    "CryptoKit",
    "CoreData",
    "CoreImage",
    "Contacts",
    "simd",
    "SceneKit",
    "RealityKit",
    "GLKit",
    "ModelIO",
    "USDKit",
    "MetalPerformanceShaders",
]

// The settings of swift-crypto's own manifest.
let cryptoSwiftSettings: [SwiftSetting] = [
    .define("CRYPTO_IN_SWIFTPM"),
    .enableExperimentalFeature("Lifetimes"),
    .enableExperimentalFeature("SourceWarningControl"),
    .enableUpcomingFeature("MemberImportVisibility"),
    // Upstream uses Apple's CryptoKit on a Mac, so its sources name no macOS version for what they need
    // (macOS 26). Only the host tests build them there.
    .unsafeFlags(["-Xfrontend", "-disable-availability-checking"], .when(platforms: [.macOS])),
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
        .library(name: "CoreTransferable", targets: ["CoreTransferable"]),
        .library(name: "PhotosUI", targets: ["PhotosUI"]),
        .library(name: "OpenPeachMach", targets: ["OpenPeachMach"]),
        .library(name: "Metal", targets: ["Metal"]),
        .library(name: "NaturalLanguage", targets: ["NaturalLanguage"]),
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
        .library(name: "AVFAudio", targets: ["AVFAudio"]),
        .library(name: "CoreVideo", targets: ["CoreVideo"]),
        .library(name: "CoreMedia", targets: ["CoreMedia"]),
        .library(name: "VideoToolbox", targets: ["VideoToolbox"]),
        .library(name: "ImageIO", targets: ["ImageIO"]),
        .library(name: "Security", targets: ["Security"]),
        // Named `OpenPeachSecurity` (like `OpenPeachFoundation`) because on macOS Darwin,
        // `Foundation` transitively imports Apple's system `Security` Clang module; naming
        // this target `Security` shadows Darwin's system framework during `swift test`.
        .library(name: "OpenPeachSecurity", targets: ["OpenPeachSecurity"]),
        .library(name: "SafariServices", targets: ["SafariServices"]),
        .library(name: "GameController", targets: ["GameController"]),
        .library(name: "BackgroundTasks", targets: ["BackgroundTasks"]),
        .library(name: "Vision", targets: ["Vision"]),
        .library(name: "VisionKit", targets: ["VisionKit"]),
        .library(name: "CoreML", targets: ["CoreML"]),
        .library(name: "Accelerate", targets: ["Accelerate"]),
        .library(name: "CryptoKit", targets: ["CryptoKit"]),
        .library(name: "ExpoModulesCore", targets: ["ExpoModulesCore"]),
        .library(name: "CoreData", targets: ["CoreData"]),
        .library(name: "CoreImage", targets: ["CoreImage"]),
        .library(name: "Contacts", targets: ["Contacts"]),
        .library(name: "simd", targets: ["simd"]),
        .library(name: "SceneKit", targets: ["SceneKit"]),
        .library(name: "RealityKit", targets: ["RealityKit"]),
        .library(name: "GLKit", targets: ["GLKit"]),
        .library(name: "ModelIO", targets: ["ModelIO"]),
        .library(name: "USDKit", targets: ["USDKit"]),
        .library(name: "MetalPerformanceShaders", targets: ["MetalPerformanceShaders"]),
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
        .target(name: "CoreGraphics", dependencies: ["OpenPeachFoundation"]),
        .target(name: "QuartzCore", dependencies: ["OpenPeachFoundation", "CoreGraphics", "OpenPeachCommit"]),
        .target(name: "CoreText", dependencies: ["CoreGraphics", "OpenPeachCommit"]),
        .target(
            name: "UIKit",
            dependencies: ["OpenPeachFoundation", "CoreGraphics", "ImageIO", "QuartzCore", "CoreText", "OpenPeachCommit", "UniformTypeIdentifiers"]
        ),
        // Phase 2: SwiftUI hosted directly on UIKit/CALayer (zero JSON).
        .target(
            name: "SwiftUI",
            dependencies: ["OpenPeachFoundation", "OpenPeachObservation", "CoreGraphics", "QuartzCore", "CoreText", "OpenPeachCommit", "UIKit", "Combine", "UniformTypeIdentifiers"]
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
        .target(name: "AVKit", dependencies: ["AVFoundation", "UIKit", "SwiftUI"]),
        // Headers for C code in an app's packages that includes <mach/mach.h>.
        .target(name: "OpenPeachMach"),
        .target(name: "Metal", dependencies: ["simd"]),
        .target(name: "NaturalLanguage"),
        .target(name: "CoreTransferable", dependencies: ["UniformTypeIdentifiers"]),
        .target(name: "PhotosUI", dependencies: ["CoreTransferable", "UIKit", "SwiftUI", "UniformTypeIdentifiers"]),
        .target(name: "Charts", dependencies: ["CoreGraphics", "QuartzCore", "UIKit", "SwiftUI"]),
        .target(name: "SwiftData", dependencies: ["OpenPeachFoundation", "SwiftUI"]),
        .target(name: "StoreKit", dependencies: ["SwiftUI"]),
        .target(name: "AuthenticationServices", dependencies: ["UIKit", "SwiftUI"]),
        .target(name: "WeatherKit", dependencies: ["CoreLocation", "OpenPeachCommit"]),
        .target(name: "ActivityKit", dependencies: ["UserNotifications"]),
        .target(name: "AppIntents", dependencies: ["OpenPeachFoundation", "SwiftUI"]),
        .target(name: "WidgetKit", dependencies: ["CoreGraphics", "SwiftUI", "AppIntents", "ActivityKit"]),
        .target(name: "AVFAudio", dependencies: ["OpenPeachFoundation", "CoreMedia"]),
        .target(name: "CoreVideo", dependencies: ["OpenPeachFoundation", "CoreGraphics"]),
        .target(name: "CoreMedia", dependencies: ["OpenPeachFoundation", "CoreVideo"]),
        .target(name: "VideoToolbox", dependencies: ["OpenPeachFoundation", "CoreGraphics", "CoreMedia"]),
        .target(name: "ImageIO", dependencies: ["OpenPeachFoundation", "CoreGraphics", "OpenPeachCommit"]),
        // Named `OpenPeachSecurity` to avoid shadowing Darwin's system `Security` framework
        // imported transitively by `Foundation` on macOS hosts (same pattern as `OpenPeachFoundation`).
        .target(name: "OpenPeachSecurity", dependencies: ["OpenPeachFoundation", "LocalAuthentication", "CryptoKit"]),
        // On a Mac this passes Apple's Security on, which Foundation itself imports, so it may not depend on
        // anything that imports Foundation there.
        .target(name: "Security", dependencies: [.target(name: "OpenPeachSecurity", condition: .when(platforms: [.wasi]))]),
        .target(name: "SafariServices", dependencies: ["OpenPeachFoundation", "UIKit", "WebKit"]),
        .target(name: "GameController", dependencies: ["OpenPeachFoundation"]),
        .target(name: "BackgroundTasks", dependencies: ["OpenPeachFoundation"]),
        .target(name: "Vision", dependencies: ["CoreGraphics"]),
        .target(name: "VisionKit", dependencies: ["OpenPeachFoundation", "UIKit", "Vision"]),
        .target(name: "CoreML", dependencies: ["OpenPeachFoundation", "CoreVideo"]),
        .target(name: "Accelerate", dependencies: ["OpenPeachFoundation"]),
        .target(name: "CoreData", dependencies: ["OpenPeachFoundation"]),
        .target(name: "CoreImage", dependencies: ["OpenPeachFoundation", "CoreGraphics"]),
        .target(name: "Contacts", dependencies: ["OpenPeachFoundation"]),
        .target(name: "simd"),
        .target(name: "SceneKit", dependencies: ["CoreGraphics", "simd", "UIKit", "SwiftUI"]),
        .target(name: "RealityKit", dependencies: ["simd", "SwiftUI"]),
        .target(name: "GLKit", dependencies: ["simd", "UIKit"]),
        .target(name: "ModelIO", dependencies: ["simd"]),
        .target(name: "USDKit"),
        .target(name: "MetalPerformanceShaders", dependencies: ["Metal"]),
        // CryptoKit is swift-crypto 5.4.0 (https://github.com/apple/swift-crypto, commit
        // df01f95c89b1e93435419ed15ffd51c9d98293db, Apache License 2.0: Sources/CryptoKitVendor/LICENSE.txt)
        // built under Apple's module name. Only the BoringSSL files its API links are kept. The C
        // modules and their symbols carry a prefix of their own, so an app may use swift-crypto as well.
        .target(
            name: "COpenPeachBoringSSL",
            path: "Sources/CryptoKitVendor/COpenPeachBoringSSL",
            cSettings: [
                // As upstream sets for WASI, which has one thread and no assembler sources.
                .define("OPENSSL_NO_ASM"),
                .define("OPENSSL_NO_THREADS_CORRUPT_MEMORY_AND_LEAK_SECRETS_IF_THREADED", .when(platforms: [.wasi])),
            ]
        ),
        .target(
            name: "COpenPeachXKCP",
            path: "Sources/CryptoKitVendor/COpenPeachXKCP",
            cSettings: [
                .define("XKCP_has_KeccakP1600"),
                .headerSearchPath("include"),
                .headerSearchPath("high"),
                .headerSearchPath("low"),
                .headerSearchPath("low/KeccakP-1600"),
                .headerSearchPath("low/common"),
                .headerSearchPath("common"),
            ]
        ),
        .target(name: "COpenPeachXKCPShims", dependencies: ["COpenPeachXKCP"], path: "Sources/CryptoKitVendor/COpenPeachXKCPShims"),
        .target(
            name: "OpenPeachCryptoBoringWrapper",
            dependencies: ["COpenPeachBoringSSL"],
            path: "Sources/CryptoKitVendor/OpenPeachCryptoBoringWrapper",
            swiftSettings: cryptoSwiftSettings
        ),
        .target(
            name: "CryptoKit",
            dependencies: [
                "COpenPeachBoringSSL",
                "COpenPeachXKCP",
                "COpenPeachXKCPShims",
                "OpenPeachCryptoBoringWrapper",
                "OpenPeachFoundation",
                "LocalAuthentication",
            ],
            swiftSettings: cryptoSwiftSettings
        ),
        .target(name: "AVFoundation", dependencies: ["OpenPeachFoundation", "CoreGraphics", "QuartzCore", "AVFAudio", "CoreMedia", "CoreVideo"]),
        .target(name: "Speech", dependencies: ["OpenPeachFoundation", "AVFoundation"]),
        .target(name: "Network", dependencies: ["OpenPeachFoundation"]),
        .target(name: "WebKit", dependencies: ["OpenPeachFoundation", "CoreGraphics", "QuartzCore", "UIKit", "Network"]),
        .target(name: "UserNotifications", dependencies: ["OpenPeachFoundation"]),
        .target(
            name: "SpriteKit",
            dependencies: ["OpenPeachFoundation", "CoreGraphics", "QuartzCore", "UIKit", "SwiftUI", "OpenPeachCommit"]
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
    ],
    cxxLanguageStandard: .cxx17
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
