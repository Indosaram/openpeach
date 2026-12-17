// Clean-room CoreLocation module for OpenPeachSDK (host + wasm32).
// Supplies CLLocationDegrees and CLLocationCoordinate2D required by SwiftUI/MapKit apps.

public typealias CLLocationDegrees = Double

public struct CLLocationCoordinate2D: Equatable, Hashable, Sendable {
    public var latitude: CLLocationDegrees
    public var longitude: CLLocationDegrees

    public init(latitude: CLLocationDegrees = 0, longitude: CLLocationDegrees = 0) {
        self.latitude = latitude
        self.longitude = longitude
    }
}
