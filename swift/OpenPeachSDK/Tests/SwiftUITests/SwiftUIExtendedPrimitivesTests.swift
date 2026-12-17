import CoreGraphics
import Foundation
import XCTest
@testable import SwiftUI
@testable import UIKit

private struct SampleDiagonalLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
        let base = proposal.replacingUnspecifiedDimensions(by: CGSize(width: 80, height: 80))
        return CGSize(width: base.width, height: base.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) {
        for (index, subview) in subviews.enumerated() {
            let offset = CGFloat(index) * 12
            subview.place(
                at: CGPoint(x: bounds.minX + offset, y: bounds.minY + offset),
                anchor: .center,
                proposal: proposal
            )
        }
    }
}

private struct SamplePreview: PreviewProvider {
    static var previews: some View {
        Text("Preview Content")
            .previewDisplayName("Sample")
            .previewLayout(.sizeThatFits)
            .previewDevice("iPhone 15")
    }
}

@MainActor
final class SwiftUIExtendedPrimitivesTests: XCTestCase {
    func testGradientsAndShapeStyles() {
        let gradient = Gradient(colors: [.red, .orange, .yellow])
        XCTAssertEqual(gradient.stops.count, 3)
        XCTAssertEqual(gradient.stops[0].location, 0, accuracy: 0.0001)
        XCTAssertEqual(gradient.stops[1].location, 0.5, accuracy: 0.0001)
        XCTAssertEqual(gradient.stops[2].location, 1.0, accuracy: 0.0001)

        let linear = LinearGradient(gradient: gradient, startPoint: .top, endPoint: .bottom)
        let radial = RadialGradient(colors: [.blue, .purple], center: .center, startRadius: 4, endRadius: 40)
        let angular = AngularGradient(colors: [.green, .mint], center: .center, angle: .degrees(90))
        let elliptical = EllipticalGradient(colors: [.pink, .clear])

        XCTAssertEqual(linear.startPoint, .top)
        XCTAssertEqual(radial.endRadius, 40)
        XCTAssertEqual(angular.startAngle.degrees, 90, accuracy: 0.0001)
        XCTAssertEqual(elliptical.endRadiusFraction, 0.5)

        let view = VStack {
            linear
            radial
            angular
            elliptical
        }
        .background(.regularMaterial)
        .border(.quaternary)
        .foregroundStyle(.primary, .secondary)

        let host = UIHostingController(rootView: view)
        host.view.frame = CGRect(x: 0, y: 0, width: 200, height: 200)
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.subviews.count, 0)
    }

    func testCanvasGraphicsContextAndTimelineView() {
        var didRenderCanvas = false
        var observedSize: CGSize = .zero

        let view = TimelineView(.animation(paused: true)) { context in
            let _ = context.date.timeIntervalSince1970
            Canvas { ctx, size in
                didRenderCanvas = true
                observedSize = size
                ctx.translateBy(x: 10, y: 20)
                ctx.rotate(by: -Angle.degrees(15))
                ctx.scaleBy(x: 2, y: 2)
                ctx.drawLayer { layerCtx in
                    layerCtx.fill(
                        Path(CGRect(x: 0, y: 0, width: 20, height: 20)),
                        with: .linearGradient(
                            Gradient(colors: [.blue, .cyan]),
                            startPoint: .zero,
                            endPoint: CGPoint(x: 20, y: 20)
                        )
                    )
                }
                let resolvedText = ctx.resolve(Text("Hello"))
                ctx.draw(resolvedText, at: CGPoint(x: 10, y: 10))
                ctx.withCGContext { cgCtx in
                    cgCtx.saveGState()
                    cgCtx.restoreGState()
                }
            }
            .frame(width: 120, height: 80)
        }

        let host = UIHostingController(rootView: view)
        host.view.frame = CGRect(x: 0, y: 0, width: 120, height: 80)
        host.view.layoutIfNeeded()

        XCTAssertTrue(didRenderCanvas)
        XCTAssertGreaterThan(observedSize.width, 0)
        XCTAssertGreaterThan(observedSize.height, 0)

        let renderer = ImageRenderer(content: Text("Snapshot"))
        renderer.proposedSize = ProposedViewSize(width: 64, height: 64)
        renderer.scale = 2.0
        XCTAssertEqual(renderer.proposedSize.width, 64)
        XCTAssertEqual(renderer.scale, 2.0)
    }

    func testCustomLayoutGridAndContainers() {
        let layout = SampleDiagonalLayout()
        var cache: Void = ()
        let subviews = LayoutSubviews([LayoutSubview(), LayoutSubview()])
        let fitted = layout.sizeThatFits(
            proposal: ProposedViewSize(width: 100, height: 90),
            subviews: subviews,
            cache: &cache
        )
        XCTAssertEqual(fitted, CGSize(width: 100, height: 90))
        layout.placeSubviews(
            in: CGRect(origin: .zero, size: fitted),
            proposal: ProposedViewSize(fitted),
            subviews: subviews,
            cache: &cache
        )

        let containerView = VStack {
            SampleDiagonalLayout {
                Text("A")
                Text("B")
            }
            .overlay(alignment: .bottomTrailing) {
                Text("Badge")
            }
            Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 6) {
                GridRow {
                    Text("Key").gridColumnAlignment(.leading)
                    Text("Value").gridCellColumns(2)
                }
            }
            LabeledContent("Orders", value: "42")
            Gauge(value: 0.75, in: 0...1) {
                Text("Capacity")
            } currentValueLabel: {
                Text("75%")
            }
            .gaugeStyle(.accessoryLinearCapacity)
            ContentUnavailableView {
                Label("Empty", systemImage: "tray")
            } description: {
                Text("Nothing here yet")
            }
            .task { }
        }

        let host = UIHostingController(rootView: containerView)
        host.view.frame = CGRect(x: 0, y: 0, width: 320, height: 480)
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.subviews.count, 0)
    }

    func testNavigationSplitViewNavigationPathAndPreviews() {
        var path = NavigationPath()
        XCTAssertTrue(path.isEmpty)
        path.append("orders")
        path.append(42)
        XCTAssertEqual(path.count, 2)
        path.removeLast()
        XCTAssertEqual(path.count, 1)

        var visibility = NavigationSplitViewVisibility.all
        let splitView = NavigationSplitView(
            columnVisibility: Binding(get: { visibility }, set: { visibility = $0 })
        ) {
            Text("Sidebar")
        } detail: {
            Text("Detail")
        }
        .navigationSplitViewStyle(.balanced)

        let host = UIHostingController(rootView: splitView)
        host.view.frame = CGRect(x: 0, y: 0, width: 400, height: 300)
        host.view.layoutIfNeeded()
        XCTAssertGreaterThan(host.view.subviews.count, 0)

        var animatedFlag = false
        withAnimation(.spring(response: 0.25, dampingFraction: 1.0)) {
            animatedFlag = true
        }
        XCTAssertTrue(animatedFlag)

        let previewView = SamplePreview.previews
        let previewHost = UIHostingController(rootView: previewView)
        previewHost.view.frame = CGRect(x: 0, y: 0, width: 200, height: 100)
        previewHost.view.layoutIfNeeded()
        XCTAssertGreaterThan(previewHost.view.subviews.count, 0)

        let env = EnvironmentValues()
        XCTAssertEqual(env.displayScale, 2.0)

        let angleSum = Angle.degrees(30) + Angle.degrees(60)
        XCTAssertEqual(angleSum.degrees, 90, accuracy: 0.0001)
        XCTAssertEqual((-Angle.degrees(45)).degrees, -45, accuracy: 0.0001)

        let img = Image("sample", bundle: .main)
            .resizable()
            .interpolation(.medium)
            .scaledToFit()
            .aspectRatio(1, contentMode: .fit)
            .compositingGroup()
            .transition(.opacity)
        let imgHost = UIHostingController(rootView: img)
        imgHost.view.frame = CGRect(x: 0, y: 0, width: 100, height: 100)
        imgHost.view.layoutIfNeeded()
        XCTAssertGreaterThan(imgHost.view.subviews.count, 0)
    }
}
