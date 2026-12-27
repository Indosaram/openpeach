import CoreLocation
import Foundation
import WeatherKit
import XCTest

final class CoreLocationWeatherKitTests: XCTestCase {
    override func setUp() {
        super.setUp()
        CLLocationHostBridge.reset()
        WeatherKitHostBridge.reset()
    }

    override func tearDown() {
        CLLocationHostBridge.reset()
        WeatherKitHostBridge.reset()
        super.tearDown()
    }

    // MARK: - Test Delegate Helpers

    private final class RecordingLocationDelegate: CLLocationManagerDelegate, @unchecked Sendable {
        var locations: [CLLocation] = []
        var errors: [any Error] = []
        var didChangeAuthCount: Int = 0
        var legacyAuthStatuses: [CLAuthorizationStatus] = []

        func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
            self.locations.append(contentsOf: locations)
        }

        func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
            self.errors.append(error)
        }

        func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
            self.didChangeAuthCount += 1
        }

        func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus) {
            self.legacyAuthStatuses.append(status)
        }
    }

    private final class AsyncLocationBridgeDelegate: CLLocationManagerDelegate, @unchecked Sendable {
        private var continuation: CheckedContinuation<CLLocation, any Error>?

        func requestSingleLocation(using manager: CLLocationManager) async throws -> CLLocation {
            try await withCheckedThrowingContinuation { cont in
                self.continuation = cont
                manager.delegate = self
                manager.requestLocation()
            }
        }

        func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
            guard let cont = continuation else { return }
            continuation = nil
            if let first = locations.first {
                cont.resume(returning: first)
            } else {
                cont.resume(throwing: CLError(.locationUnknown))
            }
        }

        func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
            guard let cont = continuation else { return }
            continuation = nil
            cont.resume(throwing: error)
        }
    }

    // MARK: - CoreLocation: CLLocationManager Authorization & Updates

    func testLocationManagerAuthorizationTransitionsAndUpdates() {
        CLLocationHostBridge.setAuthorizationStatus(.notDetermined)
        let manager = CLLocationManager()
        let delegate = RecordingLocationDelegate()
        manager.delegate = delegate

        XCTAssertEqual(manager.authorizationStatus, .notDetermined)

        // Transition .notDetermined -> .authorizedWhenInUse
        manager.requestWhenInUseAuthorization()
        XCTAssertEqual(manager.authorizationStatus, .authorizedWhenInUse)
        XCTAssertEqual(delegate.didChangeAuthCount, 1)
        XCTAssertEqual(delegate.legacyAuthStatuses, [.authorizedWhenInUse])

        // Inject Tokyo Chiyoda-ku via host bridge override (simulating Mock Control Panel)
        CLLocationHostBridge.setAuthorizationStatus(.authorizedWhenInUse)
        CLLocationHostBridge.setLocationOverride(CLLocation(latitude: 35.6940, longitude: 139.7536))
        manager.startUpdatingLocation()
        XCTAssertTrue(manager.isUpdatingLocation)
        XCTAssertEqual(delegate.locations.count, 1)
        XCTAssertEqual(delegate.locations.last?.coordinate.latitude ?? 0, 35.6940, accuracy: 0.0001)
        XCTAssertEqual(delegate.locations.last?.coordinate.longitude ?? 0, 139.7536, accuracy: 0.0001)
        XCTAssertTrue(delegate.errors.isEmpty)

        // Switch Mock Control Panel GPS to Seoul Seongdong-gu
        CLLocationHostBridge.setLocationOverride(CLLocation(latitude: 37.5634, longitude: 127.0369))
        manager.requestLocation()
        XCTAssertEqual(delegate.locations.count, 2)
        XCTAssertEqual(delegate.locations.last?.coordinate.latitude ?? 0, 37.5634, accuracy: 0.0001)
        XCTAssertEqual(delegate.locations.last?.coordinate.longitude ?? 0, 127.0369, accuracy: 0.0001)

        manager.stopUpdatingLocation()
        XCTAssertFalse(manager.isUpdatingLocation)
    }

    func testLocationManagerDeniedAuthorizationDeliversErrorWithoutHangingAsyncCaller() async {
        // Case 1: Direct .denied status on CLLocationManager
        let manager = CLLocationManager()
        manager.authorizationStatus = .denied

        let asyncDelegate = AsyncLocationBridgeDelegate()
        do {
            _ = try await asyncDelegate.requestSingleLocation(using: manager)
            XCTFail("Expected CLError(.denied) when authorizationStatus is .denied")
        } catch let error as CLError {
            XCTAssertEqual(error.code, .denied)
        } catch {
            XCTFail("Unexpected error type: \(error)")
        }

        // Case 2: Host bridge denies location via location_query wire protocol
        CLLocationHostBridge.nativeQueryHandler = { req in
            let op = (req["op"] as? String) ?? "current"
            if op == "authorization" {
                return [
                    "ok": true,
                    "contractVersion": 1,
                    "op": "authorization",
                    "authorizationStatus": "denied",
                ]
            }
            return [
                "ok": false,
                "contractVersion": 1,
                "code": "LOCATION_DENIED",
                "error": "Location access is denied.",
            ]
        }

        let hostDeniedManager = CLLocationManager()
        XCTAssertEqual(hostDeniedManager.authorizationStatus, .denied)
        let hostAsyncDelegate = AsyncLocationBridgeDelegate()
        do {
            _ = try await hostAsyncDelegate.requestSingleLocation(using: hostDeniedManager)
            XCTFail("Expected CLError(.denied) from host bridge LOCATION_DENIED")
        } catch let error as CLError {
            XCTAssertEqual(error.code, .denied)
        } catch {
            XCTFail("Unexpected error type: \(error)")
        }
    }

    // MARK: - CoreLocation: CLGeocoder & CLPlacemark

    func testReverseGeocodeReturnsChiyodaKuAndSeongdongGu() async throws {
        let geocoder = CLGeocoder()

        // Tokyo Chiyoda-ku (35.6940, 139.7536) -> "千代田区"
        let tokyoLocation = CLLocation(latitude: 35.6940, longitude: 139.7536)
        let tokyoPlacemarks = try await geocoder.reverseGeocodeLocation(tokyoLocation)
        XCTAssertEqual(tokyoPlacemarks.first?.locality, "千代田区")
        XCTAssertEqual(tokyoPlacemarks.first?.subLocality, "千代田")
        XCTAssertEqual(tokyoPlacemarks.first?.administrativeArea, "東京都")
        XCTAssertEqual(tokyoPlacemarks.first?.country, "日本")
        XCTAssertEqual(tokyoPlacemarks.first?.isoCountryCode, "JP")
        XCTAssertEqual(tokyoPlacemarks.first?.timeZone?.identifier, "Asia/Tokyo")

        // Seoul Seongdong-gu (37.5634, 127.0369) -> "성동구"
        let seoulLocation = CLLocation(latitude: 37.5634, longitude: 127.0369)
        let seoulPlacemarks = try await geocoder.reverseGeocodeLocation(seoulLocation)
        XCTAssertEqual(seoulPlacemarks.first?.locality, "성동구")
        XCTAssertEqual(seoulPlacemarks.first?.subLocality, "행당동")
        XCTAssertEqual(seoulPlacemarks.first?.administrativeArea, "서울특별시")
        XCTAssertEqual(seoulPlacemarks.first?.country, "대한민국")
        XCTAssertEqual(seoulPlacemarks.first?.isoCountryCode, "KR")
        XCTAssertEqual(seoulPlacemarks.first?.timeZone?.identifier, "Asia/Seoul")

        // Completion handler API
        let exp = expectation(description: "completionHandler reverseGeocode")
        geocoder.reverseGeocodeLocation(seoulLocation) { placemarks, error in
            XCTAssertNil(error)
            XCTAssertEqual(placemarks?.first?.locality, "성동구")
            exp.fulfill()
        }
        await fulfillment(of: [exp], timeout: 2.0)
    }

    func testReverseGeocodeUnmappedCoordinatesFallbackCleanlyToLocalizedLabel() async throws {
        let geocoder = CLGeocoder()
        let unmapped = CLLocation(latitude: 12.3456, longitude: -45.6789)

        // Default fallback -> "現在地"
        let defaultPlacemarks = try await geocoder.reverseGeocodeLocation(unmapped)
        XCTAssertEqual(defaultPlacemarks.first?.locality, "現在地")
        XCTAssertEqual(defaultPlacemarks.first?.name, "現在地")

        // Korean locale fallback -> "현재 위치"
        let koPlacemarks = try await geocoder.reverseGeocodeLocation(
            unmapped,
            preferredLocale: Locale(identifier: "ko_KR")
        )
        XCTAssertEqual(koPlacemarks.first?.locality, "현재 위치")

        // English locale fallback -> "Current Location"
        let enPlacemarks = try await geocoder.reverseGeocodeLocation(
            unmapped,
            preferredLocale: Locale(identifier: "en_US")
        )
        XCTAssertEqual(enPlacemarks.first?.locality, "Current Location")

        // Host bridge unmapped coordinate response also normalizes cleanly to "現在地"
        CLLocationHostBridge.nativeQueryHandler = { req in
            let lat = (req["latitude"] as? NSNumber)?.doubleValue ?? 0
            let lon = (req["longitude"] as? NSNumber)?.doubleValue ?? 0
            let formatted = String(format: "%.4f, %.4f", lat, lon)
            return [
                "ok": true,
                "contractVersion": 1,
                "op": "reverseGeocode",
                "authorizationStatus": "authorizedWhenInUse",
                "placemarks": [
                    [
                        "name": formatted,
                        "locality": formatted,
                        "subLocality": "",
                        "administrativeArea": "",
                        "country": "",
                        "isoCountryCode": "",
                        "postalCode": "",
                        "timeZoneIdentifier": "UTC",
                    ],
                ],
            ]
        }
        let bridgedUnmapped = try await geocoder.reverseGeocodeLocation(unmapped)
        XCTAssertEqual(bridgedUnmapped.first?.locality, "現在地")
    }

    func testLocationManagerToGeocoderEndToEndWithHostBridge() async throws {
        CLLocationHostBridge.nativeQueryHandler = { req in
            let op = (req["op"] as? String) ?? "current"
            switch op {
            case "authorization":
                return [
                    "ok": true,
                    "contractVersion": 1,
                    "op": "authorization",
                    "authorizationStatus": "authorizedWhenInUse",
                ]
            case "current":
                return [
                    "ok": true,
                    "contractVersion": 1,
                    "op": "current",
                    "authorizationStatus": "authorizedWhenInUse",
                    "location": [
                        "latitude": 35.6940,
                        "longitude": 139.7536,
                        "altitude": 16.0,
                        "horizontalAccuracy": 5.0,
                        "verticalAccuracy": 5.0,
                        "timestampMs": 1775034000000.0,
                    ],
                ]
            case "reverseGeocode":
                return [
                    "ok": true,
                    "contractVersion": 1,
                    "op": "reverseGeocode",
                    "authorizationStatus": "authorizedWhenInUse",
                    "placemarks": [
                        [
                            "name": "千代田区",
                            "locality": "千代田区",
                            "subLocality": "千代田",
                            "administrativeArea": "東京都",
                            "country": "日本",
                            "isoCountryCode": "JP",
                            "postalCode": "100-0001",
                            "timeZoneIdentifier": "Asia/Tokyo",
                        ],
                    ],
                ]
            default:
                return ["ok": false, "code": "UNSUPPORTED_OP", "error": "Unsupported op"]
            }
        }

        let manager = CLLocationManager()
        let asyncDelegate = AsyncLocationBridgeDelegate()
        let currentLocation = try await asyncDelegate.requestSingleLocation(using: manager)
        let placemarks = try await CLGeocoder().reverseGeocodeLocation(currentLocation)
        XCTAssertEqual(placemarks.first?.locality, "千代田区")
        XCTAssertEqual(placemarks.first?.isoCountryCode, "JP")
    }

    // MARK: - WeatherKit: Deterministic Presets, Fixtures & Host Bridge

    func testWeatherServiceReturnsDistinctPresetFixturesWithoutNetwork() async throws {
        let tokyo = try await WeatherService.shared.weather(
            for: CLLocation(latitude: 35.6940, longitude: 139.7536)
        )
        XCTAssertEqual(tokyo.currentWeather.temperature.value, 19, accuracy: 0.01)
        XCTAssertEqual(tokyo.currentWeather.condition, .cloudy)
        XCTAssertEqual(tokyo.currentWeather.symbolName, "cloud.fill")
        XCTAssertEqual(tokyo.hourlyForecast.count, 24)
        XCTAssertEqual(tokyo.dailyForecast.count, 7)

        let seoul = try await WeatherService.shared.weather(
            for: CLLocation(latitude: 37.5634, longitude: 127.0369)
        )
        XCTAssertEqual(seoul.currentWeather.temperature.value, 16, accuracy: 0.01)
        XCTAssertEqual(seoul.currentWeather.condition, .partlyCloudy)
        XCTAssertEqual(seoul.currentWeather.symbolName, "cloud.sun.fill")

        let cupertino = try await WeatherService.shared.weather(
            for: CLLocation(latitude: 37.3349, longitude: -122.0090)
        )
        XCTAssertEqual(cupertino.currentWeather.temperature.value, 22, accuracy: 0.01)
        XCTAssertEqual(cupertino.currentWeather.condition, .clear)
        XCTAssertEqual(cupertino.currentWeather.symbolName, "sun.max.fill")
    }

    func testWeatherServiceReturnsInjectedFixtureAndLocalizedDescriptions() async throws {
        let chiyodaLoc = CLLocation(latitude: 35.6940, longitude: 139.7536)
        let meta = WeatherMetadata(location: chiyodaLoc)
        let injected = Weather(
            currentWeather: CurrentWeather(
                temperature: Temperature(value: 6, unit: .celsius),
                apparentTemperature: Temperature(value: 4, unit: .celsius),
                humidity: 0.85,
                condition: .rain,
                symbolName: "cloud.rain.fill",
                metadata: meta
            ),
            hourlyForecast: Forecast(
                forecast: [
                    HourWeather(
                        temperature: Temperature(value: 6, unit: .celsius),
                        condition: .rain,
                        symbolName: "cloud.rain.fill",
                        precipitationChance: 0.8
                    ),
                ],
                metadata: meta
            ),
            dailyForecast: Forecast(
                forecast: [
                    DayWeather(
                        condition: .rain,
                        symbolName: "cloud.rain.fill",
                        highTemperature: Temperature(value: 9, unit: .celsius),
                        lowTemperature: Temperature(value: 4, unit: .celsius),
                        precipitationChance: 0.8
                    ),
                ],
                metadata: meta
            )
        )

        WeatherKitHostBridge.setFixture(injected, for: "tokyo")

        let weather = try await WeatherService.shared.weather(for: chiyodaLoc)
        XCTAssertEqual(weather.currentWeather.temperature.value, 6, accuracy: 0.01)
        XCTAssertEqual(weather.currentWeather.condition, .rain)
        XCTAssertEqual(weather.currentWeather.symbolName, "cloud.rain.fill")
        XCTAssertEqual(weather.dailyForecast.first?.highTemperature.value ?? 0, 9, accuracy: 0.01)
        XCTAssertEqual(weather.dailyForecast.first?.lowTemperature.value ?? 0, 4, accuracy: 0.01)

        // Verify localized condition descriptions
        XCTAssertEqual(
            weather.currentWeather.condition.localizedDescription(for: Locale(identifier: "ja_JP")),
            "雨"
        )
        XCTAssertEqual(
            weather.currentWeather.condition.localizedDescription(for: Locale(identifier: "ko_KR")),
            "비"
        )
        XCTAssertEqual(
            weather.currentWeather.condition.localizedDescription(for: Locale(identifier: "en_US")),
            "Rain"
        )

        // Query overload respects injected fixture
        let currentOnly = try await WeatherService.shared.weather(for: chiyodaLoc, including: .current)
        XCTAssertEqual(currentOnly.temperature.value, 6, accuracy: 0.01)
        XCTAssertEqual(currentOnly.symbolName, "cloud.rain.fill")
    }

    func testWeatherServiceParsesWireHostBridgeJSONPayload() async throws {
        WeatherKitHostBridge.nativeQueryHandler = { req in
            XCTAssertEqual(req["op"] as? String, "weather")
            return [
                "ok": true,
                "contractVersion": 1,
                "weather": [
                    "presetId": "seoul",
                    "latitude": 37.5634,
                    "longitude": 127.0369,
                    "currentWeather": [
                        "dateIso": "2026-04-01T09:00:00Z",
                        "temperatureC": -2.0,
                        "apparentTemperatureC": -5.0,
                        "dewPointC": -7.0,
                        "humidity": 0.70,
                        "condition": "snow",
                        "symbolName": "cloud.snow.fill",
                        "isDaylight": true,
                        "cloudCover": 0.90,
                        "uvIndex": 1,
                        "windSpeedKph": 18.0,
                        "windDirectionDegrees": 315.0,
                        "windCompassDirection": "northwest",
                    ],
                    "hourlyForecast": [
                        [
                            "hourOffset": 0,
                            "temperatureC": -2.0,
                            "apparentTemperatureC": -5.0,
                            "humidity": 0.70,
                            "condition": "snow",
                            "symbolName": "cloud.snow.fill",
                            "isDaylight": true,
                            "precipitationChance": 0.75,
                            "precipitationAmountMm": 2.4,
                            "uvIndex": 1,
                        ],
                    ],
                    "dailyForecast": [
                        [
                            "dayOffset": 0,
                            "condition": "snow",
                            "symbolName": "cloud.snow.fill",
                            "highTemperatureC": 1.0,
                            "lowTemperatureC": -6.0,
                            "precipitationChance": 0.75,
                            "uvIndex": 2,
                        ],
                    ],
                ],
            ]
        }

        let weather = try await WeatherService.shared.weather(
            for: CLLocation(latitude: 37.5634, longitude: 127.0369)
        )
        XCTAssertEqual(weather.currentWeather.temperature.value, -2.0, accuracy: 0.01)
        XCTAssertEqual(weather.currentWeather.condition, .snow)
        XCTAssertEqual(weather.currentWeather.symbolName, "cloud.snow.fill")
        XCTAssertEqual(weather.currentWeather.wind.compassDirection, .northwest)
        XCTAssertEqual(weather.hourlyForecast.count, 1)
        XCTAssertEqual(weather.dailyForecast.first?.highTemperature.value ?? 99, 1.0, accuracy: 0.01)
        XCTAssertEqual(weather.dailyForecast.first?.lowTemperature.value ?? 99, -6.0, accuracy: 0.01)
    }

    func testWeatherServiceRejectsInvalidCoordinatesCleanly() async {
        do {
            _ = try await WeatherService.shared.weather(for: CLLocation(latitude: 999, longitude: 999))
            XCTFail("Expected WeatherError.invalidCoordinates for (999, 999)")
        } catch let err as WeatherError {
            XCTAssertEqual(err, .invalidCoordinates(latitude: 999, longitude: 999))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }
}
