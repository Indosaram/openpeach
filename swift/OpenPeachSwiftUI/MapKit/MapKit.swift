import Foundation
@_exported import CoreLocation
import SwiftUI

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

public struct MapProxy {
    public init() {}

    public func convert(_ point: CGPoint, from space: CoordinateSpace) -> CLLocationCoordinate2D? {
        _ = point
        _ = space
        return CLLocationCoordinate2D(latitude: 0, longitude: 0)
    }
}

public struct MapReader<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    private let content: (MapProxy) -> Content

    public init(@ViewBuilder content: @escaping (MapProxy) -> Content) {
        self.content = content
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        evaluateOpenPeachView(content(MapProxy()), context: context)
    }
}

public struct Annotation<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
    public let title: String
    public let coordinate: CLLocationCoordinate2D
    private let content: Content

    public init(_ title: String, coordinate: CLLocationCoordinate2D, @ViewBuilder content: () -> Content) {
        self.title = title
        self.coordinate = coordinate
        self.content = content()
    }

    public var body: Never { fatalError() }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        OpenPeachSceneNode(
            type: "MapAnnotation",
            text: title,
            children: [evaluateOpenPeachView(content, context: context)],
            meta: [
                "latitude": coordinate.latitude,
                "longitude": coordinate.longitude
            ]
        )
    }
}

public struct Map<Content: View>: View, OpenPeachSceneEmit {
    public typealias Body = Never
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

    public var body: Never {
        fatalError("Map is a primitive OpenPeach SwiftUI view")
    }

    public func emitOpenPeachNode(context: OpenPeachEvalContext) -> OpenPeachSceneNode {
        let reg = position.wrappedValue.region
        let label: String
        if let reg {
            let lat4 = (reg.center.latitude * 10000.0).rounded() / 10000.0
            let lon4 = (reg.center.longitude * 10000.0).rounded() / 10000.0
            label = "Map(\(lat4), \(lon4))"
        } else {
            label = "Map"
        }
        var children: [OpenPeachSceneNode] = []
        if let content {
            let evaluated = evaluateOpenPeachView(content, context: context)
            children = evaluated.type == "TupleView" || evaluated.type == "ForEach" ? evaluated.children : [evaluated]
        }
        return OpenPeachSceneNode(
            type: "Map",
            text: label,
            style: OpenPeachStyle(backgroundColor: "#DCE8D5"),
            children: children,
            meta: [
                "latitude": reg?.center.latitude ?? 0,
                "longitude": reg?.center.longitude ?? 0,
                "latitudeDelta": reg?.span.latitudeDelta ?? 0.2,
                "longitudeDelta": reg?.span.longitudeDelta ?? 0.2
            ]
        )
    }
}
