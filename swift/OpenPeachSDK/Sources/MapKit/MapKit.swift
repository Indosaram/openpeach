import CoreGraphics
@_exported import CoreLocation
import Foundation
import SwiftUI
import UIKit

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
