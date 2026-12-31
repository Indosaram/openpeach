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

private struct _OpenPeachMapAnnotationPayload: Encodable {
    let title: String?
    let subtitle: String?
    let latitude: Double
    let longitude: Double
}

private struct _OpenPeachMapSemanticsPayload: Encodable {
    let latitude: Double
    let longitude: Double
    let latitudeDelta: Double
    let longitudeDelta: Double
    let annotations: [_OpenPeachMapAnnotationPayload]?
}

private func _encodeOpenPeachMapSemantics(
    region: MKCoordinateRegion,
    annotations: [_OpenPeachMapAnnotationPayload]
) -> String {
    let payload = _OpenPeachMapSemanticsPayload(
        latitude: region.center.latitude,
        longitude: region.center.longitude,
        latitudeDelta: max(0.0001, region.span.latitudeDelta),
        longitudeDelta: max(0.0001, region.span.longitudeDelta),
        annotations: annotations.isEmpty ? nil : annotations
    )
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    if let data = try? encoder.encode(payload), let str = String(data: data, encoding: .utf8) {
        return str
    }
    return "{\"latitude\":\(region.center.latitude),\"latitudeDelta\":\(region.span.latitudeDelta),\"longitude\":\(region.center.longitude),\"longitudeDelta\":\(region.span.longitudeDelta)}"
}

@MainActor
private protocol _OpenPeachMapAnnotationExtractable {
    var _extractedMapAnnotation: _OpenPeachMapAnnotationPayload { get }
}

@MainActor
private func _collectSwiftUIMapAnnotations(from value: Any, into out: inout [_OpenPeachMapAnnotationPayload], depth: Int = 0) {
    guard depth < 6 else { return }
    if let annot = value as? _OpenPeachMapAnnotationExtractable {
        out.append(annot._extractedMapAnnotation)
        return
    }
    let mirror = Mirror(reflecting: value)
    for child in mirror.children {
        _collectSwiftUIMapAnnotations(from: child.value, into: &out, depth: depth + 1)
    }
}

@MainActor
open class MKMapView: UIView {
    public var preferredConfiguration: MKMapConfiguration = MKStandardMapConfiguration()
    public var region: MKCoordinateRegion = MKCoordinateRegion(
        center: CLLocationCoordinate2D(latitude: 0, longitude: 0),
        span: MKCoordinateSpan(latitudeDelta: 0.1, longitudeDelta: 0.1)
    ) {
        didSet { _syncMapSemantics() }
    }
    public var camera: MKMapCamera = MKMapCamera(
        lookingAtCenter: CLLocationCoordinate2D(latitude: 0, longitude: 0),
        fromDistance: 1000,
        pitch: 0,
        heading: 0
    )
    public private(set) var annotations: [any MKAnnotation] = []
    public var isZoomEnabled: Bool = true
    public var isScrollEnabled: Bool = true
    public var isPitchEnabled: Bool = true
    public var isRotateEnabled: Bool = true
    public var showsUserLocation: Bool = false
    public var showsCompass: Bool = true
    public var showsScale: Bool = false
    public var pointOfInterestFilter: MKPointOfInterestFilter?

    public override init(frame: CGRect) {
        super.init(frame: frame)
        _syncMapSemantics()
    }

    public func setRegion(_ region: MKCoordinateRegion, animated: Bool) {
        _ = animated
        self.region = region
    }

    public func setCamera(_ camera: MKMapCamera, animated: Bool) {
        _ = animated
        self.camera = camera
    }

    open func addAnnotation(_ annotation: any MKAnnotation) {
        annotations.append(annotation)
        _syncMapSemantics()
    }

    open func addAnnotations(_ annotations: [any MKAnnotation]) {
        self.annotations.append(contentsOf: annotations)
        _syncMapSemantics()
    }

    open func removeAnnotation(_ annotation: any MKAnnotation) {
        annotations.removeAll { $0 === annotation }
        _syncMapSemantics()
    }

    open func removeAnnotations(_ annotations: [any MKAnnotation]) {
        let removeIDs = Set(annotations.map { ObjectIdentifier($0) })
        self.annotations.removeAll { removeIDs.contains(ObjectIdentifier($0)) }
        _syncMapSemantics()
    }

    @MainActor
    public func openpeachMapSemanticsJSON() -> String {
        let payloads = annotations.map {
            _OpenPeachMapAnnotationPayload(
                title: $0.title,
                subtitle: $0.subtitle,
                latitude: $0.coordinate.latitude,
                longitude: $0.coordinate.longitude
            )
        }
        return _encodeOpenPeachMapSemantics(region: region, annotations: payloads)
    }

    private func _syncMapSemantics() {
        _openpeachSetLayerSemantics(
            role: 0,
            textValue: openpeachMapSemanticsJSON(),
            title: "Map",
            actionTarget: "openpeach:map"
        )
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

public struct Annotation<Content: View>: View, _OpenPeachMapAnnotationExtractable {
    public let title: String
    public let coordinate: CLLocationCoordinate2D
    private let content: Content

    public init(_ title: String, coordinate: CLLocationCoordinate2D, @ViewBuilder content: () -> Content) {
        self.title = title
        self.coordinate = coordinate
        self.content = content()
    }

    fileprivate var _extractedMapAnnotation: _OpenPeachMapAnnotationPayload {
        _OpenPeachMapAnnotationPayload(
            title: title,
            subtitle: nil,
            latitude: coordinate.latitude,
            longitude: coordinate.longitude
        )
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

    public init(initialPosition: MapCameraPosition) where Content == EmptyView {
        self.position = Binding.constant(initialPosition)
        self.content = nil
    }

    public init(position: Binding<MapCameraPosition>, @ViewBuilder content: () -> Content) {
        self.position = position
        self.content = content()
    }

    public init(initialPosition: MapCameraPosition, @ViewBuilder content: () -> Content) {
        self.position = Binding.constant(initialPosition)
        self.content = content()
    }

    @MainActor
    public func openpeachMapSemanticsJSON() -> String {
        let resolvedRegion = position.wrappedValue.region ?? MKCoordinateRegion(
            center: CLLocationCoordinate2D(latitude: 37.3346, longitude: -122.0090),
            span: MKCoordinateSpan(latitudeDelta: 0.05, longitudeDelta: 0.05)
        )
        var annots: [_OpenPeachMapAnnotationPayload] = []
        if let content {
            _collectSwiftUIMapAnnotations(from: content, into: &annots)
        }
        return _encodeOpenPeachMapSemantics(region: resolvedRegion, annotations: annots)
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
            if let content {
                content
            }
        }
        ._openpeachLayerSemantics(
            role: 0,
            textValue: openpeachMapSemanticsJSON(),
            title: label,
            actionTarget: "openpeach:map"
        )
    }
}

// ============================================================================
// Epic 3.3: MapKit Annotations, Overlays & MKLocalSearch
// ============================================================================

public protocol MKAnnotation: AnyObject {
    var coordinate: CLLocationCoordinate2D { get }
    var title: String? { get }
    var subtitle: String? { get }
}

open class MKPointAnnotation: MKAnnotation, @unchecked Sendable {
    public var coordinate: CLLocationCoordinate2D
    public var title: String?
    public var subtitle: String?

    public init(coordinate: CLLocationCoordinate2D = CLLocationCoordinate2D(latitude: 0, longitude: 0), title: String? = nil, subtitle: String? = nil) {
        self.coordinate = coordinate
        self.title = title
        self.subtitle = subtitle
    }
}

public protocol MKOverlay: MKAnnotation {
    var boundingMapRect: CGRect { get }
}

private func boundingRectForCoordinates(_ coordinates: [CLLocationCoordinate2D]) -> CGRect {
    guard let first = coordinates.first else { return .zero }
    var minLat = first.latitude
    var maxLat = first.latitude
    var minLon = first.longitude
    var maxLon = first.longitude
    for c in coordinates.dropFirst() {
        minLat = min(minLat, c.latitude)
        maxLat = max(maxLat, c.latitude)
        minLon = min(minLon, c.longitude)
        maxLon = max(maxLon, c.longitude)
    }
    return CGRect(x: minLon, y: minLat, width: maxLon - minLon, height: maxLat - minLat)
}

public final class MKPolyline: MKOverlay, @unchecked Sendable {
    public let coordinates: [CLLocationCoordinate2D]
    public var title: String?
    public var subtitle: String?
    public var coordinate: CLLocationCoordinate2D { coordinates.first ?? CLLocationCoordinate2D(latitude: 0, longitude: 0) }
    public var boundingMapRect: CGRect { boundingRectForCoordinates(coordinates) }

    public init(coordinates: [CLLocationCoordinate2D]) {
        self.coordinates = coordinates
    }
}

public final class MKPolygon: MKOverlay, @unchecked Sendable {
    public let coordinates: [CLLocationCoordinate2D]
    public var title: String?
    public var subtitle: String?
    public var coordinate: CLLocationCoordinate2D { coordinates.first ?? CLLocationCoordinate2D(latitude: 0, longitude: 0) }
    public var boundingMapRect: CGRect { boundingRectForCoordinates(coordinates) }

    public init(coordinates: [CLLocationCoordinate2D]) {
        self.coordinates = coordinates
    }
}

public final class MKCircle: MKOverlay, @unchecked Sendable {
    public let coordinate: CLLocationCoordinate2D
    public let radius: Double
    public var title: String?
    public var subtitle: String?
    public var boundingMapRect: CGRect {
        let degDelta = max(0, radius) / 111_320.0
        return CGRect(
            x: coordinate.longitude - degDelta,
            y: coordinate.latitude - degDelta,
            width: degDelta * 2,
            height: degDelta * 2
        )
    }

    public init(center: CLLocationCoordinate2D, radius: Double) {
        self.coordinate = center
        self.radius = radius
    }
}

public final class MKPlacemark: @unchecked Sendable {
    public let coordinate: CLLocationCoordinate2D
    public let name: String?

    public init(coordinate: CLLocationCoordinate2D, name: String? = nil) {
        self.coordinate = coordinate
        self.name = name
    }
}

public final class MKMapItem: @unchecked Sendable {
    public let placemark: MKPlacemark
    public var name: String?

    public init(placemark: MKPlacemark) {
        self.placemark = placemark
        self.name = placemark.name
    }
}

public final class MKLocalSearch: @unchecked Sendable {
    public final class Request: @unchecked Sendable {
        public var naturalLanguageQuery: String?
        public var region: MKCoordinateRegion?
        public init(naturalLanguageQuery: String? = nil) {
            self.naturalLanguageQuery = naturalLanguageQuery
        }
    }

    public final class Response: @unchecked Sendable {
        public let mapItems: [MKMapItem]
        public init(mapItems: [MKMapItem]) {
            self.mapItems = mapItems
        }
    }

    private let request: Request

    public init(request: Request) {
        self.request = request
    }

    public func start() async throws -> Response {
        let query = (request.naturalLanguageQuery ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let center = request.region?.center ?? CLLocationCoordinate2D(latitude: 37.3346, longitude: -122.0090)
        if query.isEmpty { return Response(mapItems: []) }
        let item = MKMapItem(placemark: MKPlacemark(coordinate: center, name: query))
        return Response(mapItems: [item])
    }
}
