// Clean-room WeatherKit module for OpenPeachSDK (host + wasm32).
// Provides WeatherService, Weather, CurrentWeather, DayWeather, HourWeather,
// MinuteWeather, Temperature, WeatherCondition, Forecast, Wind, UVIndex, and WeatherAttribution,
// wired to the OpenPeach deterministic host-bridge (`/.openpeach_host/weather_query`).

import CoreLocation
import Foundation
internal import OpenPeachCommit
#if os(WASI)
import WASILibc
#endif

// MARK: - Temperature & WeatherError

public typealias Temperature = Measurement<UnitTemperature>

public enum WeatherError: Error, Equatable, Hashable, Sendable {
    case invalidCoordinates(latitude: Double, longitude: Double)
    case unavailable(String)
}

// MARK: - WeatherCondition

public enum WeatherCondition: String, CaseIterable, Codable, Equatable, Hashable, Sendable, CustomStringConvertible {
    case blizzard
    case blowingDust
    case blowingSnow
    case breezy
    case clear
    case cloudy
    case drizzle
    case flurries
    case foggy
    case freezingDrizzle
    case freezingRain
    case frigid
    case hail
    case haze
    case heavyRain
    case heavySnow
    case hot
    case hurricane
    case isolatedThunderstorms
    case mostlyClear
    case mostlyCloudy
    case partlyCloudy
    case rain
    case scatteredThunderstorms
    case sleet
    case smoky
    case snow
    case strongStorms
    case sunFlurries
    case sunShowers
    case thunderstorms
    case tropicalStorm
    case windy
    case wintryMix

    public var description: String {
        switch self {
        case .blizzard: return "Blizzard"
        case .blowingDust: return "Blowing Dust"
        case .blowingSnow: return "Blowing Snow"
        case .breezy: return "Breezy"
        case .clear: return "Clear"
        case .cloudy: return "Cloudy"
        case .drizzle: return "Drizzle"
        case .flurries: return "Flurries"
        case .foggy: return "Foggy"
        case .freezingDrizzle: return "Freezing Drizzle"
        case .freezingRain: return "Freezing Rain"
        case .frigid: return "Frigid"
        case .hail: return "Hail"
        case .haze: return "Haze"
        case .heavyRain: return "Heavy Rain"
        case .heavySnow: return "Heavy Snow"
        case .hot: return "Hot"
        case .hurricane: return "Hurricane"
        case .isolatedThunderstorms: return "Isolated Thunderstorms"
        case .mostlyClear: return "Mostly Clear"
        case .mostlyCloudy: return "Mostly Cloudy"
        case .partlyCloudy: return "Partly Cloudy"
        case .rain: return "Rain"
        case .scatteredThunderstorms: return "Scattered Thunderstorms"
        case .sleet: return "Sleet"
        case .smoky: return "Smoky"
        case .snow: return "Snow"
        case .strongStorms: return "Strong Storms"
        case .sunFlurries: return "Sun Flurries"
        case .sunShowers: return "Sun Showers"
        case .thunderstorms: return "Thunderstorms"
        case .tropicalStorm: return "Tropical Storm"
        case .windy: return "Windy"
        case .wintryMix: return "Wintry Mix"
        }
    }

    public var accessibilityDescription: String { description }

    /// Returns a deterministic localized condition description for Japanese (`ja`),
    /// Korean (`ko`), or English (`en`, default).
    public func localizedDescription(for locale: Locale = .current) -> String {
        let id = locale.identifier.lowercased()
        if id.hasPrefix("ja") {
            switch self {
            case .clear, .mostlyClear: return "晴れ"
            case .partlyCloudy: return "晴れ時々曇り"
            case .mostlyCloudy: return "曇り時々晴れ"
            case .cloudy: return "曇り"
            case .rain, .sunShowers, .freezingRain: return "雨"
            case .heavyRain: return "大雨"
            case .drizzle, .freezingDrizzle: return "霧雨"
            case .snow, .flurries, .sunFlurries, .blowingSnow: return "雪"
            case .heavySnow, .blizzard: return "大雪"
            case .sleet, .wintryMix: return "みぞれ"
            case .hail: return "ひょう"
            case .thunderstorms, .isolatedThunderstorms, .scatteredThunderstorms, .strongStorms: return "雷雨"
            case .windy, .breezy: return "強風"
            case .foggy, .haze, .smoky, .blowingDust: return "霧"
            case .hot: return "猛暑"
            case .frigid: return "極寒"
            case .hurricane, .tropicalStorm: return "台風"
            }
        }
        if id.hasPrefix("ko") {
            switch self {
            case .clear, .mostlyClear: return "맑음"
            case .partlyCloudy: return "구름 조금"
            case .mostlyCloudy: return "구름 많음"
            case .cloudy: return "흐림"
            case .rain, .sunShowers, .freezingRain: return "비"
            case .heavyRain: return "폭우"
            case .drizzle, .freezingDrizzle: return "이슬비"
            case .snow, .flurries, .sunFlurries, .blowingSnow: return "눈"
            case .heavySnow, .blizzard: return "폭설"
            case .sleet, .wintryMix: return "진눈깨비"
            case .hail: return "우박"
            case .thunderstorms, .isolatedThunderstorms, .scatteredThunderstorms, .strongStorms: return "뇌우"
            case .windy, .breezy: return "바람"
            case .foggy, .haze, .smoky, .blowingDust: return "안개"
            case .hot: return "폭염"
            case .frigid: return "한파"
            case .hurricane, .tropicalStorm: return "태풍"
            }
        }
        return description
    }

    /// Standard SF Symbol name corresponding to this weather condition.
    public var defaultSymbolName: String {
        switch self {
        case .clear, .mostlyClear, .hot: return "sun.max.fill"
        case .partlyCloudy, .mostlyCloudy: return "cloud.sun.fill"
        case .cloudy: return "cloud.fill"
        case .rain, .freezingRain: return "cloud.rain.fill"
        case .heavyRain: return "cloud.heavyrain.fill"
        case .drizzle, .freezingDrizzle: return "cloud.drizzle.fill"
        case .sunShowers: return "cloud.sun.rain.fill"
        case .snow, .heavySnow, .flurries, .sunFlurries, .blowingSnow, .blizzard: return "cloud.snow.fill"
        case .sleet, .wintryMix: return "cloud.sleet.fill"
        case .hail: return "cloud.hail.fill"
        case .thunderstorms, .isolatedThunderstorms, .scatteredThunderstorms, .strongStorms: return "cloud.bolt.rain.fill"
        case .windy, .breezy: return "wind"
        case .foggy: return "cloud.fog.fill"
        case .haze: return "sun.haze.fill"
        case .smoky, .blowingDust: return "smoke.fill"
        case .frigid: return "snowflake"
        case .hurricane, .tropicalStorm: return "hurricane"
        }
    }
}

// MARK: - WeatherMetadata, Wind, UVIndex

public struct WeatherMetadata: Equatable, Hashable, Sendable {
    public let date: Date
    public let expirationDate: Date
    public let location: CLLocation

    public init(
        date: Date = Date(),
        expirationDate: Date = Date().addingTimeInterval(3600),
        location: CLLocation = CLLocation(latitude: 37.3349, longitude: -122.0090)
    ) {
        self.date = date
        self.expirationDate = expirationDate
        self.location = location
    }

    public static func == (lhs: WeatherMetadata, rhs: WeatherMetadata) -> Bool {
        lhs.date == rhs.date
            && lhs.expirationDate == rhs.expirationDate
            && lhs.location.coordinate.latitude == rhs.location.coordinate.latitude
            && lhs.location.coordinate.longitude == rhs.location.coordinate.longitude
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(date)
        hasher.combine(expirationDate)
        hasher.combine(location.coordinate.latitude)
        hasher.combine(location.coordinate.longitude)
    }
}

public struct Wind: Equatable, Hashable, Sendable {
    public enum CompassDirection: String, CaseIterable, Codable, Equatable, Hashable, Sendable {
        case north, northNortheast, northeast, eastNortheast
        case east, eastSoutheast, southeast, southSoutheast
        case south, southSouthwest, southwest, westSouthwest
        case west, westNorthwest, northwest, northNorthwest

        public var abbreviation: String {
            switch self {
            case .north: return "N"
            case .northNortheast: return "NNE"
            case .northeast: return "NE"
            case .eastNortheast: return "ENE"
            case .east: return "E"
            case .eastSoutheast: return "ESE"
            case .southeast: return "SE"
            case .southSoutheast: return "SSE"
            case .south: return "S"
            case .southSouthwest: return "SSW"
            case .southwest: return "SW"
            case .westSouthwest: return "WSW"
            case .west: return "W"
            case .westNorthwest: return "WNW"
            case .northwest: return "NW"
            case .northNorthwest: return "NNW"
            }
        }
    }

    public let compassDirection: CompassDirection
    public let direction: Measurement<UnitAngle>
    public let speed: Measurement<UnitSpeed>
    public let gust: Measurement<UnitSpeed>?

    public init(
        compassDirection: CompassDirection = .west,
        direction: Measurement<UnitAngle> = Measurement(value: 270, unit: .degrees),
        speed: Measurement<UnitSpeed> = Measurement(value: 8, unit: .kilometersPerHour),
        gust: Measurement<UnitSpeed>? = nil
    ) {
        self.compassDirection = compassDirection
        self.direction = direction
        self.speed = speed
        self.gust = gust
    }
}

public struct UVIndex: Equatable, Hashable, Sendable {
    public enum ExposureCategory: String, CaseIterable, Codable, Equatable, Hashable, Sendable {
        case low
        case moderate
        case high
        case veryHigh
        case extreme
    }

    public let value: Int
    public let category: ExposureCategory

    public init(value: Int = 3, category: ExposureCategory? = nil) {
        self.value = value
        if let category {
            self.category = category
        } else {
            switch value {
            case ...2: self.category = .low
            case 3...5: self.category = .moderate
            case 6...7: self.category = .high
            case 8...10: self.category = .veryHigh
            default: self.category = .extreme
            }
        }
    }
}

// MARK: - CurrentWeather, HourWeather, DayWeather, MinuteWeather

public struct CurrentWeather: Equatable, Hashable, Sendable {
    public let date: Date
    public let temperature: Temperature
    public let apparentTemperature: Temperature
    public let dewPoint: Temperature
    public let humidity: Double
    public let condition: WeatherCondition
    public let symbolName: String
    public let isDaylight: Bool
    public let cloudCover: Double
    public let uvIndex: UVIndex
    public let wind: Wind
    public let metadata: WeatherMetadata

    public init(
        date: Date = Date(),
        temperature: Temperature = Temperature(value: 21, unit: .celsius),
        apparentTemperature: Temperature = Temperature(value: 21, unit: .celsius),
        dewPoint: Temperature = Temperature(value: 11, unit: .celsius),
        humidity: Double = 0.5,
        condition: WeatherCondition = .partlyCloudy,
        symbolName: String = "cloud.sun.fill",
        isDaylight: Bool = true,
        cloudCover: Double = 0.25,
        uvIndex: UVIndex = UVIndex(value: 4),
        wind: Wind = Wind(),
        metadata: WeatherMetadata = WeatherMetadata()
    ) {
        self.date = date
        self.temperature = temperature
        self.apparentTemperature = apparentTemperature
        self.dewPoint = dewPoint
        self.humidity = humidity
        self.condition = condition
        self.symbolName = symbolName
        self.isDaylight = isDaylight
        self.cloudCover = cloudCover
        self.uvIndex = uvIndex
        self.wind = wind
        self.metadata = metadata
    }
}

public struct HourWeather: Equatable, Hashable, Sendable {
    public let date: Date
    public let temperature: Temperature
    public let apparentTemperature: Temperature
    public let humidity: Double
    public let condition: WeatherCondition
    public let symbolName: String
    public let isDaylight: Bool
    public let precipitationChance: Double
    public let precipitationAmount: Measurement<UnitLength>
    public let uvIndex: UVIndex
    public let wind: Wind

    public init(
        date: Date = Date(),
        temperature: Temperature = Temperature(value: 21, unit: .celsius),
        apparentTemperature: Temperature = Temperature(value: 21, unit: .celsius),
        humidity: Double = 0.5,
        condition: WeatherCondition = .partlyCloudy,
        symbolName: String = "cloud.sun.fill",
        isDaylight: Bool = true,
        precipitationChance: Double = 0.1,
        precipitationAmount: Measurement<UnitLength> = Measurement(value: 0, unit: .millimeters),
        uvIndex: UVIndex = UVIndex(value: 4),
        wind: Wind = Wind()
    ) {
        self.date = date
        self.temperature = temperature
        self.apparentTemperature = apparentTemperature
        self.humidity = humidity
        self.condition = condition
        self.symbolName = symbolName
        self.isDaylight = isDaylight
        self.precipitationChance = precipitationChance
        self.precipitationAmount = precipitationAmount
        self.uvIndex = uvIndex
        self.wind = wind
    }
}

public struct DayWeather: Equatable, Hashable, Sendable {
    public let date: Date
    public let condition: WeatherCondition
    public let symbolName: String
    public let highTemperature: Temperature
    public let lowTemperature: Temperature
    public let precipitationChance: Double
    public let uvIndex: UVIndex
    public let wind: Wind

    public init(
        date: Date = Date(),
        condition: WeatherCondition = .partlyCloudy,
        symbolName: String = "cloud.sun.fill",
        highTemperature: Temperature = Temperature(value: 24, unit: .celsius),
        lowTemperature: Temperature = Temperature(value: 14, unit: .celsius),
        precipitationChance: Double = 0.1,
        uvIndex: UVIndex = UVIndex(value: 5),
        wind: Wind = Wind()
    ) {
        self.date = date
        self.condition = condition
        self.symbolName = symbolName
        self.highTemperature = highTemperature
        self.lowTemperature = lowTemperature
        self.precipitationChance = precipitationChance
        self.uvIndex = uvIndex
        self.wind = wind
    }
}

public struct MinuteWeather: Equatable, Hashable, Sendable {
    public let date: Date
    public let precipitationChance: Double
    public let precipitationIntensity: Measurement<UnitSpeed>

    public init(
        date: Date = Date(),
        precipitationChance: Double = 0,
        precipitationIntensity: Measurement<UnitSpeed> = Measurement(value: 0, unit: .metersPerSecond)
    ) {
        self.date = date
        self.precipitationChance = precipitationChance
        self.precipitationIntensity = precipitationIntensity
    }
}

// MARK: - Forecast & Weather

public struct Forecast<Element: Sendable>: RandomAccessCollection, Sendable {
    public let forecast: [Element]
    public let metadata: WeatherMetadata

    public init(forecast: [Element], metadata: WeatherMetadata = WeatherMetadata()) {
        self.forecast = forecast
        self.metadata = metadata
    }

    public var startIndex: Int { forecast.startIndex }
    public var endIndex: Int { forecast.endIndex }
    public subscript(position: Int) -> Element { forecast[position] }
}

extension Forecast: Equatable where Element: Equatable {}
extension Forecast: Hashable where Element: Hashable {}

public struct Weather: Equatable, Hashable, Sendable {
    public let currentWeather: CurrentWeather
    public let minuteForecast: Forecast<MinuteWeather>?
    public let hourlyForecast: Forecast<HourWeather>
    public let dailyForecast: Forecast<DayWeather>

    public init(
        currentWeather: CurrentWeather,
        minuteForecast: Forecast<MinuteWeather>? = nil,
        hourlyForecast: Forecast<HourWeather>,
        dailyForecast: Forecast<DayWeather>
    ) {
        self.currentWeather = currentWeather
        self.minuteForecast = minuteForecast
        self.hourlyForecast = hourlyForecast
        self.dailyForecast = dailyForecast
    }
}

public struct WeatherAttribution: Equatable, Hashable, Sendable {
    public let serviceName: String
    public let legalPageURL: URL
    public let combinedMarkDarkURL: URL
    public let combinedMarkLightURL: URL

    public init(
        serviceName: String = "Weather",
        legalPageURL: URL = URL(string: "https://weatherkit.apple.com/legal-attribution.html")!,
        combinedMarkDarkURL: URL = URL(string: "https://weatherkit.apple.com/assets/branding/en/Apple_Weather_blk_en_3X_090122.png")!,
        combinedMarkLightURL: URL = URL(string: "https://weatherkit.apple.com/assets/branding/en/Apple_Weather_wht_en_3X_090122.png")!
    ) {
        self.serviceName = serviceName
        self.legalPageURL = legalPageURL
        self.combinedMarkDarkURL = combinedMarkDarkURL
        self.combinedMarkLightURL = combinedMarkLightURL
    }
}

// MARK: - Deterministic Fixtures & Host Bridge (`openpeach_host.weather_query`)

/// Host-bridge connecting `WeatherKit` to OpenPeach's `/.openpeach_host/weather_query`
/// WASI channel (backed by `packages/core/src/location-weather-bridge.ts`) and providing
/// deterministic fixture injection for native SwiftPM tests and Mock Control Panel overrides.
public enum WeatherKitHostBridge {
    public static let hostChannelPath = "/.openpeach_host/weather_query"

    /// Injectable JSON wire-protocol handler for native SwiftPM tests (mirrors `weather_query`).
    public nonisolated(unsafe) static var nativeQueryHandler: (([String: Any]) -> [String: Any]?)? = nil

    private final class StateBox: @unchecked Sendable {
        let lock = NSLock()
        var weatherOverride: Weather?
        var presetFixtures: [String: Weather] = [:]
        var fixtureResolver: (@Sendable (CLLocation) -> Weather?)?
        var attributionOverride: WeatherAttribution?
    }

    private static let state = StateBox()

    /// Injects a global `Weather` override (highest priority, e.g., Mock Control Panel override).
    public static func setWeatherOverride(_ weather: Weather?) {
        state.lock.lock()
        state.weatherOverride = weather
        state.lock.unlock()
    }

    /// Injects a `Weather` fixture for a named preset (`"tokyo"`, `"seoul"`, `"cupertino"`, or `"custom"`).
    public static func setFixture(_ weather: Weather, for presetId: String) {
        state.lock.lock()
        state.presetFixtures[presetId] = weather
        state.lock.unlock()
    }

    /// Removes a previously injected preset fixture.
    public static func removeFixture(for presetId: String) {
        state.lock.lock()
        state.presetFixtures.removeValue(forKey: presetId)
        state.lock.unlock()
    }

    /// Installs a custom coordinate-based weather fixture resolver.
    public static func setFixtureResolver(_ resolver: (@Sendable (CLLocation) -> Weather?)?) {
        state.lock.lock()
        state.fixtureResolver = resolver
        state.lock.unlock()
    }

    /// Injects a custom `WeatherAttribution` override.
    public static func setAttributionOverride(_ attribution: WeatherAttribution?) {
        state.lock.lock()
        state.attributionOverride = attribution
        state.lock.unlock()
    }

    /// Clears all overrides, injected fixtures, and native handlers.
    public static func reset() {
        nativeQueryHandler = nil
        state.lock.lock()
        state.weatherOverride = nil
        state.presetFixtures.removeAll()
        state.fixtureResolver = nil
        state.attributionOverride = nil
        state.lock.unlock()
    }

    /// Sends a JSON request over `/.openpeach_host/weather_query` on WASI, or invokes
    /// `nativeQueryHandler` on native hosts.
    public static func queryHost(_ payload: [String: Any]) -> [String: Any]? {
        #if os(WASI)
        guard let reqData = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return nil
        }
        let fd = hostChannelPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else {
            return nil
        }
        defer { _ = WASILibc.close(fd) }

        let wroteAll: Bool = reqData.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return false }
            var total = 0
            while total < reqData.count {
                let n = WASILibc.write(fd, base.advanced(by: total), reqData.count - total)
                if n <= 0 { return false }
                total += n
            }
            return true
        }
        guard wroteAll else { return nil }

        var responseBytes = Data()
        var chunk = [UInt8](repeating: 0, count: 32768)
        while true {
            let n = chunk.withUnsafeMutableBytes { buf in
                WASILibc.read(fd, buf.baseAddress, buf.count)
            }
            if n <= 0 { break }
            responseBytes.append(contentsOf: chunk[0..<n])
        }
        guard !responseBytes.isEmpty,
              let json = try? JSONSerialization.jsonObject(with: responseBytes, options: []) as? [String: Any]
        else {
            return nil
        }
        return json
        #else
        return nativeQueryHandler?(payload)
        #endif
    }

    internal static func resolveWeather(for location: CLLocation) throws -> Weather {
        guard CLLocationCoordinate2DIsValid(location.coordinate) else {
            throw WeatherError.invalidCoordinates(
                latitude: location.coordinate.latitude,
                longitude: location.coordinate.longitude
            )
        }

        state.lock.lock()
        let overrideWeather = state.weatherOverride
        let customResolver = state.fixtureResolver
        let injectedPresets = state.presetFixtures
        state.lock.unlock()

        if let overrideWeather {
            return overrideWeather
        }
        if let resolved = customResolver?(location) {
            return resolved
        }

        if let json = queryHost([
            "op": "weather",
            "latitude": location.coordinate.latitude,
            "longitude": location.coordinate.longitude,
        ]) {
            let ok = (json["ok"] as? Bool) ?? false
            if !ok {
                let code = (json["code"] as? String) ?? ""
                let msg = (json["error"] as? String) ?? "Weather query failed."
                if code == "INVALID_COORDINATES" {
                    throw WeatherError.invalidCoordinates(
                        latitude: location.coordinate.latitude,
                        longitude: location.coordinate.longitude
                    )
                }
                throw WeatherError.unavailable(msg)
            }
            if let weatherDict = json["weather"] as? [String: Any],
               let parsed = parseWeatherPayload(weatherDict, location: location) {
                return parsed
            }
        }

        let matchedPreset = nearestPresetId(for: location)
        if let presetId = matchedPreset, let injected = injectedPresets[presetId] {
            return injected
        }
        if matchedPreset == nil, let customInjected = injectedPresets["custom"] {
            return customInjected
        }

        return buildDefaultFixture(presetId: matchedPreset ?? "cupertino", location: location)
    }

    internal static func resolveAttribution() -> WeatherAttribution {
        state.lock.lock()
        let overrideAttr = state.attributionOverride
        state.lock.unlock()
        return overrideAttr ?? WeatherAttribution()
    }

    // MARK: - Preset Matching & Built-in Deterministic Fixtures

    private struct PresetCoord {
        let id: String
        let latitude: Double
        let longitude: Double
    }

    private static let knownPresets: [PresetCoord] = [
        PresetCoord(id: "tokyo", latitude: 35.6940, longitude: 139.7536),
        PresetCoord(id: "seoul", latitude: 37.5634, longitude: 127.0369),
        PresetCoord(id: "cupertino", latitude: 37.3349, longitude: -122.0090),
    ]

    private static func nearestPresetId(for location: CLLocation) -> String? {
        let maxMatchMeters = 25_000.0
        var bestId: String?
        var bestDistance = Double.infinity
        for preset in knownPresets {
            let presetLoc = CLLocation(latitude: preset.latitude, longitude: preset.longitude)
            let dist = location.distance(from: presetLoc)
            if dist <= maxMatchMeters && dist < bestDistance {
                bestDistance = dist
                bestId = preset.id
            }
        }
        return bestId
    }

    /// Built-in deterministic fixtures mirroring `DEFAULT_WEATHER_FIXTURES` in
    /// `packages/core/src/location-weather-bridge.ts`.
    private static func buildDefaultFixture(presetId: String, location: CLLocation) -> Weather {
        // Deterministic reference timestamp: 2026-04-01T09:00:00Z (1775034000)
        let baseDate = Date(timeIntervalSince1970: 1_775_034_000)
        let meta = WeatherMetadata(
            date: baseDate,
            expirationDate: baseDate.addingTimeInterval(3600),
            location: location
        )

        let tempC: Double
        let apparentC: Double
        let dewPointC: Double
        let humidity: Double
        let condition: WeatherCondition
        let symbolName: String
        let cloudCover: Double
        let uv: Int
        let windSpeedKph: Double
        let windDirDeg: Double
        let windCompass: Wind.CompassDirection
        let baseHighC: Double
        let baseLowC: Double
        let hourlyPrecip: Double
        let dailyPrecip: Double

        switch presetId {
        case "tokyo":
            tempC = 19; apparentC = 18; dewPointC = 11; humidity = 0.62
            condition = .cloudy; symbolName = "cloud.fill"
            cloudCover = 0.75; uv = 3
            windSpeedKph = 11; windDirDeg = 135; windCompass = .southeast
            baseHighC = 21; baseLowC = 13; hourlyPrecip = 0.2; dailyPrecip = 0.25
        case "seoul":
            tempC = 16; apparentC = 15; dewPointC = 8; humidity = 0.52
            condition = .partlyCloudy; symbolName = "cloud.sun.fill"
            cloudCover = 0.35; uv = 4
            windSpeedKph = 14; windDirDeg = 290; windCompass = .westNorthwest
            baseHighC = 19; baseLowC = 9; hourlyPrecip = 0.1; dailyPrecip = 0.15
        default:
            // cupertino + unmapped fallback
            tempC = 22; apparentC = 22; dewPointC = 10; humidity = 0.45
            condition = .clear; symbolName = "sun.max.fill"
            cloudCover = 0.10; uv = 6
            windSpeedKph = 9; windDirDeg = 270; windCompass = .west
            baseHighC = 24; baseLowC = 12; hourlyPrecip = 0.05; dailyPrecip = 0.05
        }

        let wind = Wind(
            compassDirection: windCompass,
            direction: Measurement(value: windDirDeg, unit: .degrees),
            speed: Measurement(value: windSpeedKph, unit: .kilometersPerHour)
        )
        let current = CurrentWeather(
            date: baseDate,
            temperature: Temperature(value: tempC, unit: .celsius),
            apparentTemperature: Temperature(value: apparentC, unit: .celsius),
            dewPoint: Temperature(value: dewPointC, unit: .celsius),
            humidity: humidity,
            condition: condition,
            symbolName: symbolName,
            isDaylight: true,
            cloudCover: cloudCover,
            uvIndex: UVIndex(value: uv),
            wind: wind,
            metadata: meta
        )
        let hourly: [HourWeather] = (0..<24).map { offset in
            let t = tempC + Double((offset % 8) - 3)
            return HourWeather(
                date: baseDate.addingTimeInterval(Double(offset) * 3600),
                temperature: Temperature(value: t, unit: .celsius),
                apparentTemperature: Temperature(value: t - 1, unit: .celsius),
                humidity: 0.55,
                condition: condition,
                symbolName: symbolName,
                isDaylight: offset >= 6 && offset <= 18,
                precipitationChance: hourlyPrecip,
                precipitationAmount: Measurement(value: hourlyPrecip >= 0.4 ? 1.2 : 0, unit: .millimeters),
                uvIndex: UVIndex(value: (offset >= 10 && offset <= 15) ? 4 : 1),
                wind: wind
            )
        }
        let daily: [DayWeather] = (0..<7).map { (offset: Int) -> DayWeather in
            let dayDate: Date = baseDate.addingTimeInterval(Double(offset) * 86400.0)
            let highValue: Double = baseHighC + Double(offset % 4) - 1.0
            let lowValue: Double = baseLowC + Double(offset % 3) - 1.0
            let highTemp = Temperature(value: highValue, unit: .celsius)
            let lowTemp = Temperature(value: lowValue, unit: .celsius)
            let dayUV = UVIndex(value: 4 + (offset % 3))
            return DayWeather(
                date: dayDate,
                condition: condition,
                symbolName: symbolName,
                highTemperature: highTemp,
                lowTemperature: lowTemp,
                precipitationChance: dailyPrecip,
                uvIndex: dayUV,
                wind: wind
            )
        }
        return Weather(
            currentWeather: current,
            minuteForecast: nil,
            hourlyForecast: Forecast(forecast: hourly, metadata: meta),
            dailyForecast: Forecast(forecast: daily, metadata: meta)
        )
    }

    // MARK: - JSON Wire Payload Parser

    private static func parseWeatherPayload(_ dict: [String: Any], location: CLLocation) -> Weather? {
        guard let currentDict = dict["currentWeather"] as? [String: Any] else { return nil }

        let baseDate = parseISODate(currentDict["dateIso"] as? String)
            ?? Date(timeIntervalSince1970: 1_775_034_000)
        let meta = WeatherMetadata(
            date: baseDate,
            expirationDate: baseDate.addingTimeInterval(3600),
            location: location
        )

        let conditionRaw = (currentDict["condition"] as? String) ?? "partlyCloudy"
        let condition = WeatherCondition(rawValue: conditionRaw) ?? .partlyCloudy
        let symbolName = (currentDict["symbolName"] as? String) ?? condition.defaultSymbolName
        let tempC = (currentDict["temperatureC"] as? NSNumber)?.doubleValue ?? 21
        let apparentC = (currentDict["apparentTemperatureC"] as? NSNumber)?.doubleValue ?? tempC
        let dewPointC = (currentDict["dewPointC"] as? NSNumber)?.doubleValue ?? (tempC - 8)
        let humidity = (currentDict["humidity"] as? NSNumber)?.doubleValue ?? 0.5
        let isDaylight = (currentDict["isDaylight"] as? Bool) ?? true
        let cloudCover = (currentDict["cloudCover"] as? NSNumber)?.doubleValue ?? 0.25
        let uvVal = (currentDict["uvIndex"] as? NSNumber)?.intValue ?? 3
        let windSpeed = (currentDict["windSpeedKph"] as? NSNumber)?.doubleValue ?? 8
        let windDeg = (currentDict["windDirectionDegrees"] as? NSNumber)?.doubleValue ?? 270
        let compassRaw = (currentDict["windCompassDirection"] as? String) ?? "west"
        let compass = Wind.CompassDirection(rawValue: compassRaw) ?? .west
        let wind = Wind(
            compassDirection: compass,
            direction: Measurement(value: windDeg, unit: .degrees),
            speed: Measurement(value: windSpeed, unit: .kilometersPerHour)
        )

        let current = CurrentWeather(
            date: baseDate,
            temperature: Temperature(value: tempC, unit: .celsius),
            apparentTemperature: Temperature(value: apparentC, unit: .celsius),
            dewPoint: Temperature(value: dewPointC, unit: .celsius),
            humidity: humidity,
            condition: condition,
            symbolName: symbolName,
            isDaylight: isDaylight,
            cloudCover: cloudCover,
            uvIndex: UVIndex(value: uvVal),
            wind: wind,
            metadata: meta
        )

        let rawHourly = (dict["hourlyForecast"] as? [[String: Any]]) ?? []
        let hourly: [HourWeather] = rawHourly.enumerated().map { idx, item in
            let offset = (item["hourOffset"] as? NSNumber)?.intValue ?? idx
            let hCond = WeatherCondition(rawValue: (item["condition"] as? String) ?? conditionRaw) ?? condition
            let hSym = (item["symbolName"] as? String) ?? hCond.defaultSymbolName
            let hTemp = (item["temperatureC"] as? NSNumber)?.doubleValue ?? tempC
            let hApp = (item["apparentTemperatureC"] as? NSNumber)?.doubleValue ?? hTemp
            let hHum = (item["humidity"] as? NSNumber)?.doubleValue ?? humidity
            let hDaylight = (item["isDaylight"] as? Bool) ?? (offset >= 6 && offset <= 18)
            let hPrecip = (item["precipitationChance"] as? NSNumber)?.doubleValue ?? 0.1
            let hPrecipMm = (item["precipitationAmountMm"] as? NSNumber)?.doubleValue ?? 0
            let hUv = (item["uvIndex"] as? NSNumber)?.intValue ?? uvVal
            return HourWeather(
                date: baseDate.addingTimeInterval(Double(offset) * 3600),
                temperature: Temperature(value: hTemp, unit: .celsius),
                apparentTemperature: Temperature(value: hApp, unit: .celsius),
                humidity: hHum,
                condition: hCond,
                symbolName: hSym,
                isDaylight: hDaylight,
                precipitationChance: hPrecip,
                precipitationAmount: Measurement(value: hPrecipMm, unit: .millimeters),
                uvIndex: UVIndex(value: hUv),
                wind: wind
            )
        }

        let rawDaily = (dict["dailyForecast"] as? [[String: Any]]) ?? []
        let daily: [DayWeather] = rawDaily.enumerated().map { idx, item in
            let offset = (item["dayOffset"] as? NSNumber)?.intValue ?? idx
            let dCond = WeatherCondition(rawValue: (item["condition"] as? String) ?? conditionRaw) ?? condition
            let dSym = (item["symbolName"] as? String) ?? dCond.defaultSymbolName
            let dHigh = (item["highTemperatureC"] as? NSNumber)?.doubleValue ?? (tempC + 3)
            let dLow = (item["lowTemperatureC"] as? NSNumber)?.doubleValue ?? (tempC - 5)
            let dPrecip = (item["precipitationChance"] as? NSNumber)?.doubleValue ?? 0.1
            let dUv = (item["uvIndex"] as? NSNumber)?.intValue ?? uvVal
            return DayWeather(
                date: baseDate.addingTimeInterval(Double(offset) * 86400),
                condition: dCond,
                symbolName: dSym,
                highTemperature: Temperature(value: dHigh, unit: .celsius),
                lowTemperature: Temperature(value: dLow, unit: .celsius),
                precipitationChance: dPrecip,
                uvIndex: UVIndex(value: dUv),
                wind: wind
            )
        }

        if let attrDict = dict["attribution"] as? [String: Any],
           let serviceName = attrDict["serviceName"] as? String,
           let legalStr = attrDict["legalPageURL"] as? String,
           let legalURL = URL(string: legalStr),
           let darkStr = attrDict["combinedMarkDarkURL"] as? String,
           let darkURL = URL(string: darkStr),
           let lightStr = attrDict["combinedMarkLightURL"] as? String,
           let lightURL = URL(string: lightStr) {
            state.lock.lock()
            if state.attributionOverride == nil {
                state.attributionOverride = WeatherAttribution(
                    serviceName: serviceName,
                    legalPageURL: legalURL,
                    combinedMarkDarkURL: darkURL,
                    combinedMarkLightURL: lightURL
                )
            }
            state.lock.unlock()
        }

        return Weather(
            currentWeather: current,
            minuteForecast: nil,
            hourlyForecast: Forecast(forecast: hourly, metadata: meta),
            dailyForecast: Forecast(forecast: daily, metadata: meta)
        )
    }

    private static func parseISODate(_ raw: String?) -> Date? {
        guard let raw, !raw.isEmpty else { return nil }
        let formatter = ISO8601DateFormatter()
        if let date = formatter.date(from: raw) {
            return date
        }
        return nil
    }
}

// MARK: - WeatherQuery & WeatherService

public struct WeatherQuery<T: Sendable>: Sendable {
    fileprivate let resolve: @Sendable (Weather) -> T

    private init(resolve: @escaping @Sendable (Weather) -> T) {
        self.resolve = resolve
    }

    public static var current: WeatherQuery<CurrentWeather> {
        WeatherQuery<CurrentWeather> { $0.currentWeather }
    }

    public static var hourly: WeatherQuery<Forecast<HourWeather>> {
        WeatherQuery<Forecast<HourWeather>> { $0.hourlyForecast }
    }

    public static var daily: WeatherQuery<Forecast<DayWeather>> {
        WeatherQuery<Forecast<DayWeather>> { $0.dailyForecast }
    }

    public static var minute: WeatherQuery<Forecast<MinuteWeather>?> {
        WeatherQuery<Forecast<MinuteWeather>?> { $0.minuteForecast }
    }
}

public final class WeatherService: @unchecked Sendable {
    public static let shared = WeatherService()

    public init() {}

    public func weather(for location: CLLocation) async throws -> Weather {
        try WeatherKitHostBridge.resolveWeather(for: location)
    }

    public func weather<T: Sendable>(
        for location: CLLocation,
        including query: WeatherQuery<T>
    ) async throws -> T {
        let full = try await weather(for: location)
        return query.resolve(full)
    }

    public var attribution: WeatherAttribution {
        get async throws {
            WeatherKitHostBridge.resolveAttribution()
        }
    }
}
