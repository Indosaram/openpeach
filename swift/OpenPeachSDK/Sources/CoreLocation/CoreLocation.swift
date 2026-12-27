// Clean-room CoreLocation module for OpenPeachSDK (host + wasm32).
// Supplies CLLocationDegrees, CLLocationDistance, CLLocationCoordinate2D, CLLocation,
// CLAuthorizationStatus, CLLocationManager, CLLocationManagerDelegate, CLPlacemark,
// and CLGeocoder required by SwiftUI, MapKit, and WeatherKit apps.

import Foundation
internal import OpenPeachCommit

public typealias CLLocationDegrees = Double
public typealias CLLocationDistance = Double
public typealias CLLocationAccuracy = Double

public let kCLLocationAccuracyBestForNavigation: CLLocationAccuracy = -2
public let kCLLocationAccuracyBest: CLLocationAccuracy = -1
public let kCLLocationAccuracyNearestTenMeters: CLLocationAccuracy = 10
public let kCLLocationAccuracyHundredMeters: CLLocationAccuracy = 100
public let kCLLocationAccuracyKilometer: CLLocationAccuracy = 1000
public let kCLLocationAccuracyThreeKilometers: CLLocationAccuracy = 3000
public let kCLDistanceFilterNone: CLLocationDistance = -1

// MARK: - CLError

public struct CLError: Error, Equatable, Hashable, Sendable {
    public enum Code: Int, Equatable, Hashable, Sendable {
        case locationUnknown = 0
        case denied = 1
        case network = 2
        case headingFailure = 3
        case regionMonitoringDenied = 4
        case regionMonitoringFailure = 5
        case regionMonitoringSetupDelayed = 6
        case regionMonitoringResponseDelayed = 7
        case geocodeFoundNoResult = 8
        case geocodeFoundPartialResult = 9
        case geocodeCanceled = 10
    }

    public let code: Code
    public let localizedDescription: String

    public init(_ code: Code, description: String? = nil) {
        self.code = code
        self.localizedDescription = description ?? "CLError(\(code.rawValue))"
    }
}

// MARK: - CLLocationCoordinate2D & CLLocation

public struct CLLocationCoordinate2D: Equatable, Hashable, Sendable {
    public var latitude: CLLocationDegrees
    public var longitude: CLLocationDegrees

    public init(latitude: CLLocationDegrees = 0, longitude: CLLocationDegrees = 0) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

public func CLLocationCoordinate2DIsValid(_ coord: CLLocationCoordinate2D) -> Bool {
    coord.latitude.isFinite
        && coord.longitude.isFinite
        && coord.latitude >= -90.0
        && coord.latitude <= 90.0
        && coord.longitude >= -180.0
        && coord.longitude <= 180.0
}

public final class CLLocation: Equatable, Hashable, @unchecked Sendable {
    public let coordinate: CLLocationCoordinate2D
    public let altitude: CLLocationDistance
    public let horizontalAccuracy: CLLocationAccuracy
    public let verticalAccuracy: CLLocationAccuracy
    public let timestamp: Date

    public init(latitude: CLLocationDegrees, longitude: CLLocationDegrees) {
        self.coordinate = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
        self.altitude = 0
        self.horizontalAccuracy = 0
        self.verticalAccuracy = 0
        self.timestamp = Date()
    }

    public init(
        coordinate: CLLocationCoordinate2D,
        altitude: CLLocationDistance = 0,
        horizontalAccuracy: CLLocationAccuracy = 0,
        verticalAccuracy: CLLocationAccuracy = 0,
        timestamp: Date = Date()
    ) {
        self.coordinate = coordinate
        self.altitude = altitude
        self.horizontalAccuracy = horizontalAccuracy
        self.verticalAccuracy = verticalAccuracy
        self.timestamp = timestamp
    }

    public func distance(from location: CLLocation) -> CLLocationDistance {
        let earthRadius = 6_371_000.0
        let lat1 = coordinate.latitude * .pi / 180
        let lat2 = location.coordinate.latitude * .pi / 180
        let dLat = (location.coordinate.latitude - coordinate.latitude) * .pi / 180
        let dLon = (location.coordinate.longitude - coordinate.longitude) * .pi / 180
        let a = sin(dLat / 2) * sin(dLat / 2) + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        let c = 2 * atan2(sqrt(a), sqrt(max(0, 1 - a)))
        return earthRadius * c
    }

    public static func == (lhs: CLLocation, rhs: CLLocation) -> Bool {
        lhs.coordinate == rhs.coordinate && lhs.altitude == rhs.altitude
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(coordinate)
        hasher.combine(altitude)
    }
}

// MARK: - CLAuthorizationStatus

public enum CLAuthorizationStatus: Int32, Equatable, Hashable, Sendable, CaseIterable {
    case notDetermined = 0
    case restricted = 1
    case denied = 2
    case authorizedAlways = 3
    case authorizedWhenInUse = 4
}

// MARK: - CLPlacemark

public final class CLPlacemark: Equatable, Hashable, @unchecked Sendable {
    public let location: CLLocation?
    public let name: String?
    public let thoroughfare: String?
    public let subThoroughfare: String?
    public let locality: String?
    public let subLocality: String?
    public let administrativeArea: String?
    public let subAdministrativeArea: String?
    public let postalCode: String?
    public let isoCountryCode: String?
    public let country: String?
    public let timeZone: TimeZone?

    public init(
        location: CLLocation? = nil,
        name: String? = nil,
        thoroughfare: String? = nil,
        subThoroughfare: String? = nil,
        locality: String? = nil,
        subLocality: String? = nil,
        administrativeArea: String? = nil,
        subAdministrativeArea: String? = nil,
        postalCode: String? = nil,
        isoCountryCode: String? = nil,
        country: String? = nil,
        timeZone: TimeZone? = nil
    ) {
        self.location = location
        self.name = name
        self.thoroughfare = thoroughfare
        self.subThoroughfare = subThoroughfare
        self.locality = locality
        self.subLocality = subLocality
        self.administrativeArea = administrativeArea
        self.subAdministrativeArea = subAdministrativeArea
        self.postalCode = postalCode
        self.isoCountryCode = isoCountryCode
        self.country = country
        self.timeZone = timeZone
    }

    public static func == (lhs: CLPlacemark, rhs: CLPlacemark) -> Bool {
        lhs.location == rhs.location
            && lhs.name == rhs.name
            && lhs.locality == rhs.locality
            && lhs.administrativeArea == rhs.administrativeArea
            && lhs.country == rhs.country
            && lhs.isoCountryCode == rhs.isoCountryCode
            && lhs.postalCode == rhs.postalCode
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(location)
        hasher.combine(name)
        hasher.combine(locality)
        hasher.combine(administrativeArea)
        hasher.combine(country)
        hasher.combine(isoCountryCode)
        hasher.combine(postalCode)
    }
}

// MARK: - CLLocationManagerDelegate & CLLocationManager

public protocol CLLocationManagerDelegate: AnyObject {
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation])
    func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error)
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager)
    func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus)
}

public extension CLLocationManagerDelegate {
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {}
    func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {}
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {}
    func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus) {}
}

public final class CLLocationManager: @unchecked Sendable {
    public weak var delegate: (any CLLocationManagerDelegate)?
    public var desiredAccuracy: CLLocationAccuracy = kCLLocationAccuracyBest
    public var distanceFilter: CLLocationDistance = kCLDistanceFilterNone
    public var authorizationStatus: CLAuthorizationStatus = .authorizedWhenInUse
    public var location: CLLocation?

    private var isUpdatingLocation: Bool = false

    public init() {}

    public class func locationServicesEnabled() -> Bool {
        true
    }

    public func requestWhenInUseAuthorization() {
        if authorizationStatus == .notDetermined {
            authorizationStatus = .authorizedWhenInUse
        }
        delegate?.locationManagerDidChangeAuthorization(self)
        delegate?.locationManager(self, didChangeAuthorization: authorizationStatus)
    }

    public func requestAlwaysAuthorization() {
        if authorizationStatus == .notDetermined {
            authorizationStatus = .authorizedAlways
        }
        delegate?.locationManagerDidChangeAuthorization(self)
        delegate?.locationManager(self, didChangeAuthorization: authorizationStatus)
    }

    public func requestLocation() {
        guard authorizationStatus == .authorizedWhenInUse || authorizationStatus == .authorizedAlways else {
            delegate?.locationManager(self, didFailWithError: CLError(.denied, description: "Location access denied."))
            return
        }
        let resolved = location ?? CLLocation(latitude: 35.6940, longitude: 139.7536)
        location = resolved
        delegate?.locationManager(self, didUpdateLocations: [resolved])
    }

    public func startUpdatingLocation() {
        isUpdatingLocation = true
        requestLocation()
    }

    public func stopUpdatingLocation() {
        isUpdatingLocation = false
    }
}

// MARK: - CLGeocoder

public typealias CLGeocodeCompletionHandler = ([CLPlacemark]?, (any Error)?) -> Void

private struct DeterministicLocationPreset {
    let latitude: Double
    let longitude: Double
    let name: String
    let locality: String
    let subLocality: String
    let administrativeArea: String
    let country: String
    let isoCountryCode: String
    let postalCode: String
    let thoroughfare: String?
    let timeZoneIdentifier: String
}

private let openPeachLocationPresets: [DeterministicLocationPreset] = [
    DeterministicLocationPreset(
        latitude: 35.6940,
        longitude: 139.7536,
        name: "千代田区",
        locality: "千代田区",
        subLocality: "千代田",
        administrativeArea: "東京都",
        country: "日本",
        isoCountryCode: "JP",
        postalCode: "100-0001",
        thoroughfare: nil,
        timeZoneIdentifier: "Asia/Tokyo"
    ),
    DeterministicLocationPreset(
        latitude: 37.5634,
        longitude: 127.0369,
        name: "성동구",
        locality: "성동구",
        subLocality: "행당동",
        administrativeArea: "서울특별시",
        country: "대한민국",
        isoCountryCode: "KR",
        postalCode: "04750",
        thoroughfare: nil,
        timeZoneIdentifier: "Asia/Seoul"
    ),
    DeterministicLocationPreset(
        latitude: 37.3349,
        longitude: -122.0090,
        name: "Apple Park",
        locality: "Cupertino",
        subLocality: "Cupertino",
        administrativeArea: "CA",
        country: "United States",
        isoCountryCode: "US",
        postalCode: "95014",
        thoroughfare: "One Apple Park Way",
        timeZoneIdentifier: "America/Los_Angeles"
    ),
]

public final class CLGeocoder: @unchecked Sendable {
    public private(set) var isGeocoding: Bool = false

    public init() {}

    public func cancelGeocode() {
        isGeocoding = false
    }

    public func reverseGeocodeLocation(
        _ location: CLLocation,
        completionHandler: @escaping CLGeocodeCompletionHandler
    ) {
        reverseGeocodeLocation(location, preferredLocale: nil, completionHandler: completionHandler)
    }

    public func reverseGeocodeLocation(
        _ location: CLLocation,
        preferredLocale locale: Locale?,
        completionHandler: @escaping CLGeocodeCompletionHandler
    ) {
        _ = locale
        do {
            let placemarks = try resolvePlacemarksSync(for: location)
            completionHandler(placemarks, nil)
        } catch {
            completionHandler(nil, error)
        }
    }

    public func reverseGeocodeLocation(_ location: CLLocation) async throws -> [CLPlacemark] {
        try await reverseGeocodeLocation(location, preferredLocale: nil)
    }

    public func reverseGeocodeLocation(
        _ location: CLLocation,
        preferredLocale locale: Locale?
    ) async throws -> [CLPlacemark] {
        _ = locale
        return try resolvePlacemarksSync(for: location)
    }

    private func resolvePlacemarksSync(for location: CLLocation) throws -> [CLPlacemark] {
        guard CLLocationCoordinate2DIsValid(location.coordinate) else {
            throw CLError(
                .geocodeFoundNoResult,
                description: "Invalid coordinates (\(location.coordinate.latitude), \(location.coordinate.longitude))."
            )
        }
        let maxMatchMeters = 25_000.0
        var bestPreset: DeterministicLocationPreset?
        var bestDistance = Double.infinity
        for preset in openPeachLocationPresets {
            let presetLoc = CLLocation(latitude: preset.latitude, longitude: preset.longitude)
            let dist = location.distance(from: presetLoc)
            if dist <= maxMatchMeters && dist < bestDistance {
                bestDistance = dist
                bestPreset = preset
            }
        }
        if let preset = bestPreset {
            return [
                CLPlacemark(
                    location: location,
                    name: preset.name,
                    thoroughfare: preset.thoroughfare,
                    locality: preset.locality,
                    subLocality: preset.subLocality,
                    administrativeArea: preset.administrativeArea,
                    postalCode: preset.postalCode,
                    isoCountryCode: preset.isoCountryCode,
                    country: preset.country,
                    timeZone: TimeZone(identifier: preset.timeZoneIdentifier)
                ),
            ]
        }
        let formatted = String(format: "%.4f, %.4f", location.coordinate.latitude, location.coordinate.longitude)
        return [
            CLPlacemark(
                location: location,
                name: formatted,
                locality: formatted,
                timeZone: TimeZone(secondsFromGMT: 0)
            ),
        ]
    }
}
