import CoreGraphics
@_exported import CoreLocation
import Foundation
import SwiftUI
import UIKit

// MARK: - MKMapView & Configuration Types

public typealias CLLocationDirection = Double

public class MKPointOfInterestFilter: @unchecked Sendable {
    public static let includingAll = MKPointOfInterestFilter()
    public static let excludingAll = MKPointOfInterestFilter()
    public init() {}
}

open class MKMapConfiguration: @unchecked Sendable {
    public enum ElevationStyle: Int, Equatable, Hashable, Sendable {
        case flat = 0
        case realistic = 1
    }

    public var elevationStyle: ElevationStyle = .flat
    public init() {}
}

open class MKStandardMapConfiguration: MKMapConfiguration, @unchecked Sendable {
    public enum EmphasisStyle: Int, Equatable, Hashable, Sendable {
        case `default` = 0
        case muted = 1
    }

    public var emphasisStyle: EmphasisStyle = .default
    public var pointOfInterestFilter: MKPointOfInterestFilter?
    public var showsTraffic: Bool = false

    public override init() {
        super.init()
    }

    public init(elevationStyle: ElevationStyle, emphasisStyle: EmphasisStyle = .default) {
        super.init()
        self.elevationStyle = elevationStyle
        self.emphasisStyle = emphasisStyle
    }

    public init(emphasisStyle: EmphasisStyle) {
        super.init()
        self.emphasisStyle = emphasisStyle
    }
}

open class MKMapCamera: @unchecked Sendable {
    public var centerCoordinate: CLLocationCoordinate2D
    public var centerCoordinateDistance: CLLocationDistance
    public var heading: CLLocationDirection
    public var pitch: CGFloat

    public init(
        lookingAtCenter centerCoordinate: CLLocationCoordinate2D,
        fromDistance distance: CLLocationDistance,
        pitch: CGFloat,
        heading: CLLocationDirection
    ) {
        self.centerCoordinate = centerCoordinate
        self.centerCoordinateDistance = distance
        self.pitch = pitch
        self.heading = heading
    }

    public convenience init(
        lookingAtCenter centerCoordinate: CLLocationCoordinate2D,
        fromEyeCoordinate eyeCoordinate: CLLocationCoordinate2D,
        eyeAltitude: CLLocationDistance
    ) {
        _ = eyeCoordinate
        self.init(lookingAtCenter: centerCoordinate, fromDistance: eyeAltitude, pitch: 0, heading: 0)
    }
}

@MainActor
open class MKMapView: UIView {
    public var preferredConfiguration: MKMapConfiguration = MKStandardMapConfiguration()
    public var region: MKCoordinateRegion = MKCoordinateRegion(
        center: CLLocationCoordinate2D(latitude: 0, longitude: 0),
        span: MKCoordinateSpan(latitudeDelta: 0.1, longitudeDelta: 0.1)
    )
    public var camera: MKMapCamera = MKMapCamera(
        lookingAtCenter: CLLocationCoordinate2D(latitude: 0, longitude: 0),
        fromDistance: 1000,
        pitch: 0,
        heading: 0
    )
    public var isZoomEnabled: Bool = true
    public var isScrollEnabled: Bool = true
    public var isPitchEnabled: Bool = true
    public var isRotateEnabled: Bool = true
    public var showsUserLocation: Bool = false
    public var showsCompass: Bool = true
    public var showsScale: Bool = false
    public var pointOfInterestFilter: MKPointOfInterestFilter?

    public func setRegion(_ region: MKCoordinateRegion, animated: Bool) {
        _ = animated
        self.region = region
    }

    public func setCamera(_ camera: MKMapCamera, animated: Bool) {
        _ = animated
        self.camera = camera
    }
}

public struct MKCoordinateSpan: Equatable, Sendable {
    public var latitudeDelta: CLLocationDegrees
    public var longitudeDelta: CLLocationDegrees

    public init(latitudeDelta: CLLocationDegrees = 0, longitudeDelta: CLLocationDegrees = 0) {
        self.latitudeDelta = latitudeDelta
        self.longitudeDelta = longitudeDelta
    }
}

public struct MKCoordinateRegion: Equatable, Sendable {
    public var center: CLLocationCoordinate2D
    public var span: MKCoordinateSpan

    public init(center: CLLocationCoordinate2D, span: MKCoordinateSpan) {
        self.center = center
        self.span = span
    }

    public static func == (lhs: MKCoordinateRegion, rhs: MKCoordinateRegion) -> Bool {
        lhs.center.latitude == rhs.center.latitude &&
        lhs.center.longitude == rhs.center.longitude &&
        lhs.span == rhs.span
    }
}

public struct MapCameraPosition: Equatable, Sendable {
    public var region: MKCoordinateRegion?

    public init(region: MKCoordinateRegion? = nil) {
        self.region = region
    }

    public static func region(_ region: MKCoordinateRegion) -> MapCameraPosition {
        MapCameraPosition(region: region)
    }
}

public struct MapProxy: Sendable {
    public init() {}

    public func convert(_ point: CGPoint, from space: CoordinateSpace) -> CLLocationCoordinate2D? {
        _ = point
        _ = space
        return CLLocationCoordinate2D(latitude: 0, longitude: 0)
    }
}

public struct MapReader<Content: View>: View {
    private let content: (MapProxy) -> Content

    public init(@ViewBuilder content: @escaping (MapProxy) -> Content) {
        self.content = content
    }

    public var body: some View {
        content(MapProxy())
    }
}

public struct Annotation<Content: View>: View {
    public let title: String
    public let coordinate: CLLocationCoordinate2D
    private let content: Content

    public init(_ title: String, coordinate: CLLocationCoordinate2D, @ViewBuilder content: () -> Content) {
        self.title = title
        self.coordinate = coordinate
        self.content = content()
    }

    public var body: some View {
        VStack(spacing: 2) {
            content
            Text(title)
                .font(.caption)
                .foregroundColor(.primary)
        }
    }
}

public struct Map<Content: View>: View {
    public var position: Binding<MapCameraPosition>
    private let content: Content?

    public init(position: Binding<MapCameraPosition>) where Content == EmptyView {
        self.position = position
        self.content = nil
    }

    public init(initialPosition: MapCameraPosition, @ViewBuilder content: () -> Content) {
        self.position = Binding.constant(initialPosition)
        self.content = content()
    }

    public var body: some View {
        let reg = position.wrappedValue.region
        let label: String = {
            guard let reg else { return "Map" }
            let lat4 = (reg.center.latitude * 10000.0).rounded() / 10000.0
            let lon4 = (reg.center.longitude * 10000.0).rounded() / 10000.0
            return "Map(\(lat4), \(lon4))"
        }()

        ZStack(alignment: .center) {
            Color(red: 220.0 / 255.0, green: 232.0 / 255.0, blue: 213.0 / 255.0)
            VStack(spacing: 6) {
                Text(label)
                    .font(.caption)
                    .foregroundColor(.secondary)
                if let content {
                    content
                }
            }
        }
    }
}
