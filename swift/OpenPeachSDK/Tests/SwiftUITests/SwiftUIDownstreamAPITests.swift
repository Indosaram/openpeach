import XCTest
import SwiftUI
import Charts
import MapKit
import AuthenticationServices
import WidgetKit
import OpenPeachFoundation

@MainActor
final class SwiftUIDownstreamAPITests: XCTestCase {
    private struct SampleItem: Identifiable, Hashable {
        let id: String
        var name: String
        var count: Int
    }

    func testBindingDynamicMemberLookupAndControls() {
        var backing = SampleItem(id: "1", name: "Glazed", count: 3)
        let itemBinding = Binding(
            get: { backing },
            set: { backing = $0 }
        )
        let nameBinding: Binding<String> = itemBinding.name
        XCTAssertEqual(nameBinding.wrappedValue, "Glazed")
        nameBinding.wrappedValue = "Maple"
        XCTAssertEqual(backing.name, "Maple")

        var searchText = ""
        var selectedItem: SampleItem? = nil
        var selection: Set<String> = []
        var sortOrder: [KeyPathComparator<SampleItem>] = [KeyPathComparator(\.name)]
        let items = [backing]

        let form = Form {
            Section("Details") {
                TextField("Name", text: nameBinding)
                    .textContentType(.username)
                    .labelsHidden()
                Button("Cancel", role: .cancel) {}
                    .fixedSize()
                Menu("More") {
                    Button("Action", role: .destructive) {}
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                Picker("Pick", selection: Binding.constant(0)) {
                    Text("Zero").tag(0)
                }
            }
        }
        .formStyle(.grouped)
        .searchable(text: Binding(get: { searchText }, set: { searchText = $0 }))
        .dynamicTypeSize(.large)
        .listItemTint(.monochrome)
        .symbolVariant(.fill)
        .contentTransition(.numericText())
        .blendMode(.multiply)
        .sheet(item: Binding(get: { selectedItem }, set: { selectedItem = $0 })) { item in
            Text(item.name)
        }
        _ = form

        let table = Table(
            selection: Binding(get: { selection }, set: { selection = $0 }),
            sortOrder: Binding(get: { sortOrder }, set: { sortOrder = $0 })
        ) {
            TableColumn("Name", value: \SampleItem.name) { item in
                Text(item.name)
            }
        } rows: {
            Section {
                ForEach(items) { item in
                    TableRow(item)
                }
            }
        }
        _ = table

        let grid = LazyVGrid(columns: [GridItem(.adaptive(minimum: 80))]) {
            ViewThatFits {
                Text("Wide")
                Text("Compact")
            }
        }
        _ = grid

        let shape = ContainerRelativeShape().scale(0.5)
        _ = shape
        let imageRes = SwiftUI.ImageResource(name: "sample", bundle: .main)
        let colorRes = SwiftUI.ColorResource(name: "accent", bundle: .main)
        let img = Image(imageRes)
            .colorMultiply(Color(colorRes))
            .flipsForRightToLeftLayoutDirection(true)
        _ = img
        XCTAssertEqual(HorizontalEdge.leading, .leading)
        XCTAssertEqual(VerticalEdge.top, .top)
    }

    func testChartsMapKitAuthWidgetAndFoundationAPIs() {
        let now = Date()
        let later = now.addingTimeInterval(3600)
        let bins = DateBins(unit: .hour, by: 1, range: now...later)
        XCTAssertFalse(bins.thresholds.isEmpty)

        let chart = Chart {
            RectangleMark(
                x: .value("Time", now),
                yStart: .value("Low", 10.0),
                yEnd: .value("High", 25.0),
                width: .fixed(4)
            )
            .mask {
                RectangleMark(
                    xStart: .value("Start", now),
                    xEnd: .value("End", later),
                    y: .value("Temp", 20.0),
                    height: .fixed(2)
                )
            }
        }
        .chartYScale(domain: .automatic(includesZero: false))
        .chartXAxis {
            AxisMarks { _ in
                AxisGridLine()
                AxisTick()
                AxisValueLabel {
                    VStack {
                        Text("Now")
                    }
                }
            }
        }
        .chartPlotStyle { plotArea in
            plotArea
        }
        _ = chart

        let mapView = MKMapView()
        let config = MKStandardMapConfiguration(elevationStyle: .realistic, emphasisStyle: .muted)
        config.pointOfInterestFilter = .excludingAll
        mapView.preferredConfiguration = config
        let heading: CLLocationDirection = 90.0
        let camera = MKMapCamera(
            lookingAtCenter: CLLocationCoordinate2D(latitude: 37.7749, longitude: -122.4194),
            fromDistance: 500,
            pitch: 45,
            heading: heading
        )
        mapView.camera = camera
        XCTAssertEqual(mapView.camera.heading, 90.0)

        let env = EnvironmentValues()
        _ = env.authorizationController

        let previewCtx = WidgetPreviewContext(family: .systemSmall)
        let activityCtx = ActivityPreviewContext()
        _ = Text("Widget").previewContext(previewCtx).previewContext(activityCtx)
        let placement: DynamicIslandPlacement = .expanded
        _ = placement

        let temp = Measurement(value: 72.0, unit: UnitTemperature.fahrenheit)
        XCTAssertFalse(temp.formatted().isEmpty)
    }
}
