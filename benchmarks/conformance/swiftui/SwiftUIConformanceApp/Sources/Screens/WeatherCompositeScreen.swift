import CoreLocation
import SwiftUI
import WeatherKit

// MARK: - Pure-Swift WeatherScreenDataSource Protocol (No Platform Conditionals)

struct WeatherDayForecast: Identifiable, Equatable, Sendable {
    let id: String
    let dayLabel: String
    let symbolName: String
    let lowCelsius: Int
    let highCelsius: Int
    let precipitationChance: Int?
}

struct WeatherSnapshot: Equatable, Sendable {
    let locationName: String
    let subtitle: String
    let temperatureCelsius: Int
    let conditionText: String
    let highCelsius: Int
    let lowCelsius: Int
    let symbolName: String
    let dailyForecast: [WeatherDayForecast]

    static let chiyodaFixture = WeatherSnapshot(
        locationName: "千代田区",
        subtitle: "現在地",
        temperatureCelsius: 6,
        conditionText: "雨",
        highCelsius: 9,
        lowCelsius: 4,
        symbolName: "cloud.rain.fill",
        dailyForecast: [
            WeatherDayForecast(id: "d0", dayLabel: "今日", symbolName: "cloud.rain.fill", lowCelsius: 4, highCelsius: 9, precipitationChance: 80),
            WeatherDayForecast(id: "d1", dayLabel: "月", symbolName: "cloud.sun.fill", lowCelsius: 5, highCelsius: 13, precipitationChance: 20),
            WeatherDayForecast(id: "d2", dayLabel: "火", symbolName: "sun.max.fill", lowCelsius: 6, highCelsius: 15, precipitationChance: nil),
            WeatherDayForecast(id: "d3", dayLabel: "水", symbolName: "cloud.fill", lowCelsius: 7, highCelsius: 14, precipitationChance: 30),
            WeatherDayForecast(id: "d4", dayLabel: "木", symbolName: "cloud.drizzle.fill", lowCelsius: 6, highCelsius: 11, precipitationChance: 60),
            WeatherDayForecast(id: "d5", dayLabel: "金", symbolName: "cloud.sun.fill", lowCelsius: 5, highCelsius: 13, precipitationChance: 10),
            WeatherDayForecast(id: "d6", dayLabel: "土", symbolName: "sun.max.fill", lowCelsius: 7, highCelsius: 16, precipitationChance: nil),
        ]
    )
}

protocol WeatherScreenDataSource: Sendable {
    var initialSnapshot: WeatherSnapshot { get }
    var loadsAsynchronously: Bool { get }
    func loadWeather() async -> WeatherSnapshot
}

// MARK: - Default Deterministic Fixture Data Source (--weather-source fixture)

struct FixtureWeatherScreenDataSource: WeatherScreenDataSource {
    var initialSnapshot: WeatherSnapshot { .chiyodaFixture }
    var loadsAsynchronously: Bool { false }

    func loadWeather() async -> WeatherSnapshot {
        .chiyodaFixture
    }
}

// MARK: - Live CoreLocation + WeatherKit SDK Data Source (--weather-source live-sdk)

struct LiveSDKWeatherScreenDataSource: WeatherScreenDataSource {
    static let defaultLocation = CLLocation(latitude: 35.6940, longitude: 139.7536)

    var initialSnapshot: WeatherSnapshot { .chiyodaFixture }
    var loadsAsynchronously: Bool { true }

    func loadWeather() async -> WeatherSnapshot {
        let location = Self.defaultLocation
        let resolvedName = await resolveLocality(for: location) ?? "現在地"

        do {
            let weather = try await WeatherService.shared.weather(for: location)
            let currentTemp = Int(weather.currentWeather.temperature.converted(to: .celsius).value.rounded())
            let dailySlice = Array(weather.dailyForecast.prefix(7))
            let dayLabels = ["今日", "月", "火", "水", "木", "金", "土"]

            let mappedDays: [WeatherDayForecast] = dailySlice.enumerated().map { index, day in
                let chance = Int((day.precipitationChance * 100.0).rounded())
                return WeatherDayForecast(
                    id: "live-\(index)",
                    dayLabel: index < dayLabels.count ? dayLabels[index] : "日",
                    symbolName: day.symbolName,
                    lowCelsius: Int(day.lowTemperature.converted(to: .celsius).value.rounded()),
                    highCelsius: Int(day.highTemperature.converted(to: .celsius).value.rounded()),
                    precipitationChance: chance >= 10 ? chance : nil
                )
            }

            let high = mappedDays.first?.highCelsius ?? (currentTemp + 3)
            let low = mappedDays.first?.lowCelsius ?? (currentTemp - 2)

            return WeatherSnapshot(
                locationName: resolvedName,
                subtitle: "現在地",
                temperatureCelsius: currentTemp,
                conditionText: localizedJapaneseCondition(weather.currentWeather.condition),
                highCelsius: high,
                lowCelsius: low,
                symbolName: weather.currentWeather.symbolName,
                dailyForecast: mappedDays.isEmpty ? WeatherSnapshot.chiyodaFixture.dailyForecast : mappedDays
            )
        } catch {
            return WeatherSnapshot(
                locationName: resolvedName,
                subtitle: "現在地",
                temperatureCelsius: WeatherSnapshot.chiyodaFixture.temperatureCelsius,
                conditionText: WeatherSnapshot.chiyodaFixture.conditionText,
                highCelsius: WeatherSnapshot.chiyodaFixture.highCelsius,
                lowCelsius: WeatherSnapshot.chiyodaFixture.lowCelsius,
                symbolName: WeatherSnapshot.chiyodaFixture.symbolName,
                dailyForecast: WeatherSnapshot.chiyodaFixture.dailyForecast
            )
        }
    }

    private func resolveLocality(for location: CLLocation) async -> String? {
        do {
            let placemarks = try await CLGeocoder().reverseGeocodeLocation(location)
            if let first = placemarks.first {
                if let locality = first.locality, !locality.isEmpty {
                    return locality
                }
                if let subLocality = first.subLocality, !subLocality.isEmpty {
                    return subLocality
                }
            }
        } catch {
            return nil
        }
        return nil
    }

    private func localizedJapaneseCondition(_ condition: WeatherCondition) -> String {
        switch condition {
        case .rain, .heavyRain, .freezingRain, .sunShowers:
            return "雨"
        case .drizzle, .freezingDrizzle:
            return "霧雨"
        case .clear, .mostlyClear:
            return "晴れ"
        case .partlyCloudy, .mostlyCloudy, .cloudy:
            return "曇り"
        case .snow, .heavySnow, .flurries:
            return "雪"
        case .thunderstorms, .isolatedThunderstorms, .scatteredThunderstorms, .strongStorms:
            return "雷雨"
        default:
            return condition.description
        }
    }
}

// MARK: - 14 · Weather Composite Screen

struct WeatherCompositeScreen: View {
    let dataSource: any WeatherScreenDataSource
    @State private var snapshot: WeatherSnapshot
    @State private var selectedTab: Int = 0

    init(dataSource: any WeatherScreenDataSource) {
        self.dataSource = dataSource
        _snapshot = State(initialValue: dataSource.initialSnapshot)
    }

    private var weekMinTemp: Int {
        snapshot.dailyForecast.map(\.lowCelsius).min() ?? 0
    }

    private var weekMaxTemp: Int {
        max(weekMinTemp + 1, snapshot.dailyForecast.map(\.highCelsius).max() ?? 20)
    }

    var body: some View {
        TabView(selection: $selectedTab) {
            weatherContent
                .tabItem {
                    Label("天気", systemImage: "cloud.rain.fill")
                }
                .tag(0)

            Text("マップ")
                .tabItem {
                    Label("マップ", systemImage: "map.fill")
                }
                .tag(1)

            Text("一覧")
                .tabItem {
                    Label("一覧", systemImage: "list.bullet")
                }
                .tag(2)
        }
        .task {
            if dataSource.loadsAsynchronously {
                snapshot = await dataSource.loadWeather()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conformance-screen-14-weather-composite")
    }

    private var weatherContent: some View {
        ZStack {
            LinearGradient(
                colors: [
                    Color(red: 0.16, green: 0.24, blue: 0.36),
                    Color(red: 0.24, green: 0.33, blue: 0.45),
                    Color(red: 0.19, green: 0.26, blue: 0.37),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea()

            ScrollView {
                VStack(spacing: 22) {
                    // Top location + current temperature hero
                    VStack(spacing: 4) {
                        HStack(spacing: 4) {
                            Image(systemName: "location.fill")
                                .font(.caption2)
                            Text(snapshot.subtitle)
                                .font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(.white.opacity(0.85))

                        Text(snapshot.locationName)
                            .font(.system(size: 32, weight: .regular))
                            .foregroundStyle(.white)

                        Text("\(snapshot.temperatureCelsius)°")
                            .font(.system(size: 86, weight: .thin))
                            .monospacedDigit()
                            .foregroundStyle(.white)

                        HStack(spacing: 6) {
                            Image(systemName: snapshot.symbolName)
                                .symbolRenderingMode(.multicolor)
                                .font(.title3)
                            Text(snapshot.conditionText)
                                .font(.title3.weight(.medium))
                                .foregroundStyle(.white.opacity(0.92))
                        }

                        Text("最高:\(snapshot.highCelsius)°  最低:\(snapshot.lowCelsius)°")
                            .font(.subheadline.weight(.medium))
                            .monospacedDigit()
                            .foregroundStyle(.white.opacity(0.88))
                            .padding(.top, 2)
                    }
                    .padding(.top, 24)

                    // 7-Day Forecast Liquid Glass Card
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 6) {
                            Image(systemName: "calendar")
                                .font(.caption.weight(.semibold))
                            Text("7日間予報")
                                .font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(.white.opacity(0.75))

                        Divider()
                            .overlay(Color.white.opacity(0.2))

                        ForEach(Array(snapshot.dailyForecast.enumerated()), id: \.element.id) { index, day in
                            forecastRow(day)
                            if index < snapshot.dailyForecast.count - 1 {
                                Divider()
                                    .overlay(Color.white.opacity(0.15))
                            }
                        }
                    }
                    .padding(16)
                    .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 28)
            }
        }
    }

    private func forecastRow(_ day: WeatherDayForecast) -> some View {
        HStack(spacing: 10) {
            Text(day.dayLabel)
                .font(.body.weight(.medium))
                .foregroundStyle(.white)
                .frame(width: 44, alignment: .leading)

            VStack(spacing: 1) {
                Image(systemName: day.symbolName)
                    .symbolRenderingMode(.multicolor)
                    .font(.body)
                if let chance = day.precipitationChance {
                    Text("\(chance)%")
                        .font(.system(size: 10, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(.cyan)
                }
            }
            .frame(width: 36)

            Text("\(day.lowCelsius)°")
                .font(.subheadline.weight(.medium))
                .monospacedDigit()
                .foregroundStyle(.white.opacity(0.65))
                .frame(width: 32, alignment: .trailing)

            temperatureRangeBar(low: day.lowCelsius, high: day.highCelsius)
                .frame(height: 5)

            Text("\(day.highCelsius)°")
                .font(.subheadline.weight(.medium))
                .monospacedDigit()
                .foregroundStyle(.white)
                .frame(width: 32, alignment: .trailing)
        }
        .padding(.vertical, 2)
    }

    private func temperatureRangeBar(low: Int, high: Int) -> some View {
        let span = Double(weekMaxTemp - weekMinTemp)
        let startFraction = max(0, min(1, Double(low - weekMinTemp) / span))
        let endFraction = max(startFraction + 0.08, min(1, Double(high - weekMinTemp) / span))

        return GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(Color.white.opacity(0.18))
                Capsule()
                    .fill(
                        LinearGradient(
                            colors: [.cyan, .yellow, .orange],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .frame(width: max(8, geo.size.width * (endFraction - startFraction)))
                    .offset(x: geo.size.width * startFraction)
            }
        }
    }
}
