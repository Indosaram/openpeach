// Clean-room CoreLocation module for OpenPeachSDK (host + wasm32).
// Supplies CLLocationDegrees, CLLocationDistance, CLLocationCoordinate2D, CLLocation,
// CLAuthorizationStatus, CLLocationManager, CLLocationManagerDelegate, CLPlacemark,
// and CLGeocoder wired to the OpenPeach deterministic host-bridge (`/.openpeach_host/location_query`).

import Foundation
internal import OpenPeachCommit
#if os(WASI)
import WASILibc
#elseif canImport(Glibc)
import Glibc
#elseif canImport(Musl)
import Musl
#elseif canImport(CRT)
import CRT
#endif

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

    public var hostString: String {
        switch self {
        case .notDetermined: return "notDetermined"
        case .restricted: return "restricted"
        case .denied: return "denied"
        case .authorizedAlways: return "authorizedAlways"
        case .authorizedWhenInUse: return "authorizedWhenInUse"
        }
    }

    public static func fromHostString(_ raw: String) -> CLAuthorizationStatus? {
        switch raw {
        case "notDetermined": return .notDetermined
        case "restricted": return .restricted
        case "denied": return .denied
        case "authorizedAlways": return .authorizedAlways
        case "authorizedWhenInUse": return .authorizedWhenInUse
        default: return nil
        }
    }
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
    public let inlandWater: String?
    public let ocean: String?
    public let areasOfInterest: [String]?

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
        timeZone: TimeZone? = nil,
        inlandWater: String? = nil,
        ocean: String? = nil,
        areasOfInterest: [String]? = nil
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
        self.inlandWater = inlandWater
        self.ocean = ocean
        self.areasOfInterest = areasOfInterest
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

// MARK: - Deterministic Presets & Host Bridge (`openpeach_host.location_query`)

private struct DeterministicLocationPreset: Sendable {
    let id: String
    let latitude: Double
    let longitude: Double
    let altitude: Double
    let horizontalAccuracy: Double
    let verticalAccuracy: Double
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
        id: "tokyo",
        latitude: 35.6940,
        longitude: 139.7536,
        altitude: 16,
        horizontalAccuracy: 5,
        verticalAccuracy: 5,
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
        id: "seoul",
        latitude: 37.5634,
        longitude: 127.0369,
        altitude: 24,
        horizontalAccuracy: 5,
        verticalAccuracy: 5,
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
        id: "cupertino",
        latitude: 37.3349,
        longitude: -122.0090,
        altitude: 72,
        horizontalAccuracy: 5,
        verticalAccuracy: 5,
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

/// Host-bridge connecting `CoreLocation` to OpenPeach's `/.openpeach_host/location_query`
/// WASI channel (backed by `packages/core/src/location-weather-bridge.ts`) and providing
/// deterministic native overrides for SwiftPM tests and Mock Control Panel injection.
public enum CLLocationHostBridge {
    public static let hostChannelPath = "/.openpeach_host/location_query"

    /// Injectable JSON wire-protocol handler for native SwiftPM tests (mirrors `location_query`).
    public nonisolated(unsafe) static var nativeQueryHandler: (([String: Any]) -> [String: Any]?)? = nil

    private final class StateBox: @unchecked Sendable {
        let lock = NSLock()
        var locationOverride: CLLocation?
        var authorizationStatusOverride: CLAuthorizationStatus?
        var placemarkResolver: (@Sendable (CLLocation, Locale?) -> [CLPlacemark]?)?
    }

    private static let state = StateBox()

    public static func setLocationOverride(_ location: CLLocation?) {
        state.lock.lock()
        state.locationOverride = location
        state.lock.unlock()
    }

    public static func clearLocationOverride() {
        setLocationOverride(nil)
    }

    public static func currentLocationOverride() -> CLLocation? {
        state.lock.lock()
        defer { state.lock.unlock() }
        return state.locationOverride
    }

    public static func setAuthorizationStatus(_ status: CLAuthorizationStatus?) {
        state.lock.lock()
        state.authorizationStatusOverride = status
        state.lock.unlock()
    }

    public static func currentAuthorizationStatusOverride() -> CLAuthorizationStatus? {
        state.lock.lock()
        defer { state.lock.unlock() }
        return state.authorizationStatusOverride
    }

    public static func setPlacemarkResolver(
        _ resolver: (@Sendable (CLLocation, Locale?) -> [CLPlacemark]?)?
    ) {
        state.lock.lock()
        state.placemarkResolver = resolver
        state.lock.unlock()
    }

    public static func reset() {
        nativeQueryHandler = nil
        state.lock.lock()
        state.locationOverride = nil
        state.authorizationStatusOverride = nil
        state.placemarkResolver = nil
        state.lock.unlock()
    }

    /// Sends a JSON request over `/.openpeach_host/location_query` on WASI, or invokes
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
        var chunk = [UInt8](repeating: 0, count: 16384)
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

    internal static func queryAuthorizationStatus() -> CLAuthorizationStatus? {
        if let json = queryHost(["op": "authorization"]),
           let ok = json["ok"] as? Bool, ok,
           let statusRaw = json["authorizationStatus"] as? String,
           let status = CLAuthorizationStatus.fromHostString(statusRaw) {
            return status
        }
        return currentAuthorizationStatusOverride()
    }

    internal static func queryCurrentLocation() -> Result<CLLocation, CLError>? {
        if let json = queryHost(["op": "current"]) {
            let ok = (json["ok"] as? Bool) ?? false
            if !ok {
                let code = (json["code"] as? String) ?? ""
                let msg = (json["error"] as? String) ?? "Location query failed."
                if code == "LOCATION_DENIED" {
                    return .failure(CLError(.denied, description: msg))
                }
                return .failure(CLError(.locationUnknown, description: msg))
            }
            if let locDict = json["location"] as? [String: Any],
               let lat = (locDict["latitude"] as? NSNumber)?.doubleValue,
               let lon = (locDict["longitude"] as? NSNumber)?.doubleValue {
                let coord = CLLocationCoordinate2D(latitude: lat, longitude: lon)
                guard CLLocationCoordinate2DIsValid(coord) else {
                    return .failure(CLError(.locationUnknown, description: "Invalid coordinates from host."))
                }
                let alt = (locDict["altitude"] as? NSNumber)?.doubleValue ?? 0
                let hAcc = (locDict["horizontalAccuracy"] as? NSNumber)?.doubleValue ?? 5
                let vAcc = (locDict["verticalAccuracy"] as? NSNumber)?.doubleValue ?? 5
                let tsMs = (locDict["timestampMs"] as? NSNumber)?.doubleValue
                let timestamp = tsMs.map { Date(timeIntervalSince1970: $0 / 1000.0) } ?? Date()
                return .success(
                    CLLocation(
                        coordinate: coord,
                        altitude: alt,
                        horizontalAccuracy: hAcc,
                        verticalAccuracy: vAcc,
                        timestamp: timestamp
                    )
                )
            }
        }

        if let authOverride = currentAuthorizationStatusOverride(),
           authOverride == .denied || authOverride == .restricted {
            return .failure(CLError(.denied, description: "Location access is \(authOverride.hostString)."))
        }

        if let locOverride = currentLocationOverride() {
            return .success(locOverride)
        }
        return nil
    }

    internal static func localizedFallbackLocality(for locale: Locale?) -> String {
        let id = locale?.identifier.lowercased() ?? ""
        if id.hasPrefix("ko") {
            return "현재 위치"
        }
        if id.hasPrefix("en") {
            return "Current Location"
        }
        return "現在地"
    }

    internal static func reverseGeocode(
        location: CLLocation,
        preferredLocale: Locale?
    ) throws -> [CLPlacemark] {
        guard CLLocationCoordinate2DIsValid(location.coordinate) else {
            throw CLError(
                .geocodeFoundNoResult,
                description: "Invalid coordinates (\(location.coordinate.latitude), \(location.coordinate.longitude))."
            )
        }

        state.lock.lock()
        let resolver = state.placemarkResolver
        state.lock.unlock()
        if let custom = resolver?(location, preferredLocale), !custom.isEmpty {
            return custom
        }

        var req: [String: Any] = [
            "op": "reverseGeocode",
            "latitude": location.coordinate.latitude,
            "longitude": location.coordinate.longitude,
        ]
        if let localeId = preferredLocale?.identifier {
            req["preferredLocale"] = localeId
        }
        if let json = queryHost(req) {
            let ok = (json["ok"] as? Bool) ?? false
            if !ok {
                let msg = (json["error"] as? String) ?? "Reverse geocode failed."
                throw CLError(.geocodeFoundNoResult, description: msg)
            }
            if let rawList = json["placemarks"] as? [[String: Any]], !rawList.isEmpty {
                let fallbackLabel = localizedFallbackLocality(for: preferredLocale)
                let coordFallback = String(
                    format: "%.4f, %.4f",
                    location.coordinate.latitude,
                    location.coordinate.longitude
                )
                return rawList.map { dict in
                    let rawName = nonEmpty(dict["name"] as? String)
                    let rawLocality = nonEmpty(dict["locality"] as? String)
                    let rawCountry = nonEmpty(dict["country"] as? String)
                    let rawIso = nonEmpty(dict["isoCountryCode"] as? String)
                    let isUnmappedFallback = rawCountry == nil && rawIso == nil
                        && (rawLocality == nil || rawLocality == coordFallback)
                    let resolvedLocality = isUnmappedFallback ? fallbackLabel : (rawLocality ?? fallbackLabel)
                    let resolvedName = isUnmappedFallback ? fallbackLabel : (rawName ?? resolvedLocality)
                    let tzId = nonEmpty(dict["timeZoneIdentifier"] as? String)
                    let tz = tzId.flatMap { TimeZone(identifier: $0) } ?? TimeZone(secondsFromGMT: 0)
                    return CLPlacemark(
                        location: location,
                        name: resolvedName,
                        thoroughfare: nonEmpty(dict["thoroughfare"] as? String),
                        subThoroughfare: nonEmpty(dict["subThoroughfare"] as? String),
                        locality: resolvedLocality,
                        subLocality: nonEmpty(dict["subLocality"] as? String),
                        administrativeArea: nonEmpty(dict["administrativeArea"] as? String),
                        subAdministrativeArea: nonEmpty(dict["subAdministrativeArea"] as? String),
                        postalCode: nonEmpty(dict["postalCode"] as? String),
                        isoCountryCode: rawIso,
                        country: rawCountry,
                        timeZone: tz
                    )
                }
            }
        }

        // Local deterministic preset resolution (mirrors packages/core/src/location-weather-bridge.ts)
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

        // Clean localized fallback for unmapped GPS coordinates ("現在地" by default)
        let fallback = localizedFallbackLocality(for: preferredLocale)
        return [
            CLPlacemark(
                location: location,
                name: fallback,
                locality: fallback,
                timeZone: TimeZone(secondsFromGMT: 0)
            ),
        ]
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let value, !value.isEmpty else { return nil }
        return value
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
    public var authorizationStatus: CLAuthorizationStatus
    public var location: CLLocation?

    public private(set) var isUpdatingLocation: Bool = false

    public init() {
        self.authorizationStatus = CLLocationHostBridge.queryAuthorizationStatus() ?? .authorizedWhenInUse
    }

    public class func locationServicesEnabled() -> Bool {
        true
    }

    public class func authorizationStatus() -> CLAuthorizationStatus {
        CLLocationHostBridge.queryAuthorizationStatus() ?? .authorizedWhenInUse
    }

    public func requestWhenInUseAuthorization() {
        if let hostStatus = CLLocationHostBridge.queryAuthorizationStatus(),
           hostStatus == .denied || hostStatus == .restricted {
            authorizationStatus = hostStatus
        } else if authorizationStatus == .notDetermined {
            authorizationStatus = .authorizedWhenInUse
        }
        delegate?.locationManagerDidChangeAuthorization(self)
        delegate?.locationManager(self, didChangeAuthorization: authorizationStatus)
    }

    public func requestAlwaysAuthorization() {
        if let hostStatus = CLLocationHostBridge.queryAuthorizationStatus(),
           hostStatus == .denied || hostStatus == .restricted {
            authorizationStatus = hostStatus
        } else if authorizationStatus == .notDetermined {
            authorizationStatus = .authorizedAlways
        }
        delegate?.locationManagerDidChangeAuthorization(self)
        delegate?.locationManager(self, didChangeAuthorization: authorizationStatus)
    }

    public func requestLocation() {
        guard authorizationStatus == .authorizedWhenInUse || authorizationStatus == .authorizedAlways else {
            delegate?.locationManager(
                self,
                didFailWithError: CLError(.denied, description: "Location access denied.")
            )
            return
        }

        if let hostResult = CLLocationHostBridge.queryCurrentLocation() {
            switch hostResult {
            case .success(let resolved):
                location = resolved
                delegate?.locationManager(self, didUpdateLocations: [resolved])
            case .failure(let error):
                if error.code == .denied {
                    authorizationStatus = .denied
                }
                delegate?.locationManager(self, didFailWithError: error)
            }
            return
        }

        let resolved = location ?? CLLocation(
            coordinate: CLLocationCoordinate2D(latitude: 35.6940, longitude: 139.7536),
            altitude: 16,
            horizontalAccuracy: 5,
            verticalAccuracy: 5
        )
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
        isGeocoding = true
        defer { isGeocoding = false }
        do {
            let placemarks = try CLLocationHostBridge.reverseGeocode(
                location: location,
                preferredLocale: locale
            )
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
        isGeocoding = true
        defer { isGeocoding = false }
        return try CLLocationHostBridge.reverseGeocode(
            location: location,
            preferredLocale: locale
        )
    }
}
