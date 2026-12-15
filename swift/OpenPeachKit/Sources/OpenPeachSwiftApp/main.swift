import Foundation
import OpenPeachKit

// 1. Seed CoreData entity store with realistic telemetry & studio items
let context = OPManagedObjectContext()
context.insert(
    entityName: "MetricPoint",
    objectID: "metric-mon",
    attributes: ["day": "Mon", "framesPerSecond": "60"]
)
context.insert(
    entityName: "MetricPoint",
    objectID: "metric-tue",
    attributes: ["day": "Tue", "framesPerSecond": "59"]
)
context.insert(
    entityName: "MetricPoint",
    objectID: "metric-wed",
    attributes: ["day": "Wed", "framesPerSecond": "60"]
)
context.insert(
    entityName: "MetricPoint",
    objectID: "metric-thu",
    attributes: ["day": "Thu", "framesPerSecond": "58"]
)
context.save()

let storedMetrics = context.fetch(entityName: "MetricPoint")
let chartMarks: [Charts.BarMark] = storedMetrics.map { record in
    let day = record.attributes["day"] ?? "Day"
    let fps = Double(record.attributes["framesPerSecond"] ?? "0") ?? 0
    return Charts.BarMark(x: day, y: fps, color: "#007AFF")
}

// 2. Drive reactive UI state via Combine
let statusSubject = OPCurrentValueSubject<String>("Online")
let refreshEvents = OPPassthroughSubject<String>()
let cancellable = refreshEvents.sink { nextStatus in
    statusSubject.send(nextStatus)
}
refreshEvents.send("Synced (\(FrameworkCatalog.all.count) Frameworks)")
cancellable.cancel()

// 3. Configure MapKit region & annotation
let studioCoordinate = OPCLLocationCoordinate2D(latitude: 37.3346, longitude: -122.0090)
let mapRegion = OPMKCoordinateRegion(
    center: studioCoordinate,
    span: OPMKCoordinateSpan(latitudeDelta: 0.025, longitudeDelta: 0.025)
)
let mapAnnotations = [
    OPMKPointAnnotation(title: "OpenPeach Lab", coordinate: studioCoordinate),
]

// 4. Build multi-section SwiftUI screen with Liquid Glass, Charts, MapKit, and Actions
let screen = NavigationStack(title: "OpenPeach Studio", path: ["dashboard"], testID: "openpeach-swift-app") {
    VStack(spacing: 14, testID: "dashboard-content") {
        VStack(spacing: 8, testID: "status-glass-card") {
            Text("Runtime Status", testID: "status-heading", fontSize: 18, fontWeight: "700")
            HStack(spacing: 10, testID: "status-badges") {
                Text(statusSubject.value, testID: "status-value", fontSize: 14, color: "#007AFF")
                Text("Records: \(storedMetrics.count)", testID: "coredata-count", fontSize: 14, color: "#34C759")
            }
        }
        .padding(16)
        .cornerRadius(20)
        .glassEffect(material: .liquid, blurRadius: 24)

        Chart(
            title: "Frame Rate (FPS)",
            marks: chartMarks,
            height: 150,
            testID: "fps-chart"
        )

        OPMapView(
            region: mapRegion,
            annotations: mapAnnotations,
            height: 160,
            testID: "studio-map"
        )

        HStack(spacing: 12, testID: "action-row") {
            Button("Refresh Metrics", testID: "btn-refresh", backgroundColor: "#007AFF") {
                refreshEvents.send("Refreshed")
            }
            Button("Export Scene IR", testID: "btn-export", backgroundColor: "#34C759")
        }
    }
    .padding(16)
}

do {
    let json = try SceneSerializer.encodeJSON(screen)
    print(json)
} catch {
    fputs("Failed to encode Scene IR: \(error)\n", stderr)
    exit(1)
}
