import Foundation
import SwiftUI

enum ConformanceWeatherSourceMode: String, Equatable, Sendable {
    case fixture = "fixture"
    case liveSDK = "live-sdk"
}

struct ConformanceLaunchConfig: Equatable, Sendable {
    let screenId: String
    let weatherSource: ConformanceWeatherSourceMode

    static func resolve(
        arguments: [String] = ProcessInfo.processInfo.arguments,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> ConformanceLaunchConfig {
        let screenId: String
        if let idx = arguments.firstIndex(of: "--screen"), idx + 1 < arguments.count {
            screenId = arguments[idx + 1]
        } else if let envScreen = environment["CONFORMANCE_SCREEN"], !envScreen.isEmpty {
            screenId = envScreen
        } else {
            screenId = SwiftUIConformanceRegistry.allScreenIds[0]
        }

        let rawWeatherSource: String?
        if let idx = arguments.firstIndex(of: "--weather-source"), idx + 1 < arguments.count {
            rawWeatherSource = arguments[idx + 1]
        } else if let envWeather = environment["CONFORMANCE_WEATHER_SOURCE"], !envWeather.isEmpty {
            rawWeatherSource = envWeather
        } else {
            rawWeatherSource = nil
        }

        let weatherSource = rawWeatherSource.flatMap(ConformanceWeatherSourceMode.init(rawValue:)) ?? .fixture
        return ConformanceLaunchConfig(screenId: screenId, weatherSource: weatherSource)
    }
}

@main
struct SwiftUIConformanceApp: App {
    private let config = ConformanceLaunchConfig.resolve()

    var body: some Scene {
        WindowGroup {
            ConformanceRootView(config: config)
        }
    }
}

struct ConformanceRootView: View {
    let config: ConformanceLaunchConfig

    var body: some View {
        if let entry = SwiftUIConformanceRegistry.entry(for: config.screenId) {
            entry.makeView(config)
                .preferredColorScheme(entry.colorScheme)
        } else {
            InvalidScreenErrorView(requestedId: config.screenId)
                .preferredColorScheme(.light)
        }
    }
}

struct InvalidScreenErrorView: View {
    let requestedId: String

    private var message: String {
        "ERROR: Unknown conformance screen '\(requestedId)'."
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Invalid Conformance Screen")
                .font(.title2.bold())
                .foregroundStyle(.red)
            Text(message)
                .font(.body.monospaced())
                .accessibilityIdentifier("conformance-screen-error-message")
            Text("Valid IDs: \(SwiftUIConformanceRegistry.allScreenIds.joined(separator: ", "))")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color(.systemBackground))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conformance-screen-error")
        .onAppear {
            print("[SwiftUIConformance] \(message)")
        }
    }
}
