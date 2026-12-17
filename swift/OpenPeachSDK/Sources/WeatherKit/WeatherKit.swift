// Clean-room WeatherKit shim for OpenPeachSDK (host + wasm32).
// Provides WeatherService, Weather, CurrentWeather, DayWeather, HourWeather,
// MinuteWeather, Temperature, WeatherCondition, Forecast, Wind, UVIndex, and WeatherAttribution.

import CoreLocation
import Foundation

// MARK: - Temperature

public typealias Temperature = Measurement<UnitTemperature>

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
        case .clear: return "Clear"
        case .mostlyClear: return "Mostly Clear"
        case .partlyCloudy: return "Partly Cloudy"
        case .mostlyCloudy: return "Mostly Cloudy"
        case .cloudy: return "Cloudy"
        case .rain: return "Rain"
        case .heavyRain: return "Heavy Rain"
        case .drizzle: return "Drizzle"
        case .snow: return "Snow"
        case .heavySnow: return "Heavy Snow"
        case .thunderstorms: return "Thunderstorms"
        case .windy: return "Windy"
        case .foggy: return "Foggy"
        default: return rawValue
        }
    }

    public var accessibilityDescription: String { description }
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
        let now = Date()
        let meta = WeatherMetadata(date: now, expirationDate: now.addingTimeInterval(3600), location: location)
        let current = CurrentWeather(date: now, metadata: meta)
        let hourly = (0..<24).map { offset in
            HourWeather(
                date: now.addingTimeInterval(Double(offset) * 3600),
                temperature: Temperature(value: 18 + Double(offset % 8), unit: .celsius)
            )
        }
        let daily = (0..<7).map { offset in
            DayWeather(
                date: now.addingTimeInterval(Double(offset) * 86400),
                highTemperature: Temperature(value: 23 + Double(offset % 4), unit: .celsius),
                lowTemperature: Temperature(value: 13 + Double(offset % 3), unit: .celsius)
            )
        }
        return Weather(
            currentWeather: current,
            minuteForecast: nil,
            hourlyForecast: Forecast(forecast: hourly, metadata: meta),
            dailyForecast: Forecast(forecast: daily, metadata: meta)
        )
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
            WeatherAttribution()
        }
    }
}
