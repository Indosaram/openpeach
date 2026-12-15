// Clean-room CoreLocation module for WASI / SwiftWasm cross-compilation.
// On Apple platforms, system CoreLocation is used; on WASI, this module supplies
// the exact CLLocationDegrees and CLLocationCoordinate2D types required by
// unmodified SwiftUI apps importing CoreLocation / MapKit.

public typealias CLLocationDegrees = Double

public struct CLLocationCoordinate2D: Equatable, Hashable, Sendable {
    public var latitude: CLLocationDegrees
    public var longitude: CLLocationDegrees

    public init(latitude: CLLocationDegrees = 0, longitude: CLLocationDegrees = 0) {
        self.latitude = latitude
        self.longitude = longitude
    }
}
