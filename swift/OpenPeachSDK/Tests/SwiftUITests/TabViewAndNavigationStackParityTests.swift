import XCTest
import CoreGraphics
import QuartzCore
import UIKit
@testable import SwiftUI

@MainActor
final class TabViewAndNavigationStackParityTests: XCTestCase {

    private func findAllSubviews<T: UIView>(ofType type: T.Type, in root: UIView) -> [T] {
        var result: [T] = []
        if let match = root as? T {
            result.append(match)
        }
        for sub in root.subviews {
            result.append(contentsOf: findAllSubviews(ofType: type, in: sub))
        }
        return result
    }

    func testAStackWithAHiddenBarStartsAtTheSafeArea() throws {
        struct Page: View {
            var body: some View {
                NavigationStack {
                    VStack(spacing: 0) {
                        Color.red.frame(height: 20)
                        Spacer(minLength: 0)
                    }
                    .toolbar(.hidden, for: .navigationBar)
                }
            }
        }
        let host = _UIHostingView(rootView: Page())
        host.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        host.renderNow(flush: true)
        let strip = try XCTUnwrap(findAllSubviews(ofType: UIView.self, in: host).first { $0.bounds.height == 20 })
        XCTAssertEqual(strip.convert(CGPoint.zero, to: host).y, UIScreen.main.safeAreaInsets.top)
    }

    // MARK: - 1. TabView Extraction & iOS 27.2 Liquid Glass Pill Geometry

    func testTabViewExtractsTabItemsAndTabStructWithLiquidGlassPillGeometry() {
        struct FourTabView: View {
            @State var selected: Int = 0
            var body: some View {
                TabView(selection: $selected) {
                    Text("Explore Content")
                        .tabItem { Label("Explore", systemImage: "safari.fill") }
                        .tag(0)
                    Text("Library Content")
                        .tabItem { Label("Library", systemImage: "square.grid.2x2.fill") }
                        .tag(1)
                    Text("Activity Content")
                        .tabItem { Label("Activity", systemImage: "bell.fill") }
                        .tag(2)
                    Text("Settings Content")
                        .tabItem { Label("Settings", systemImage: "gearshape.fill") }
                        .tag(3)
                }
            }
        }

        let host = _UIHostingView(rootView: FourTabView())
        host.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.renderNow(flush: true)

        let tabBars = findAllSubviews(ofType: _OpenPeachFloatingTabBarView.self, in: host)
        XCTAssertEqual(tabBars.count, 1)
        let bar = tabBars[0]
        XCTAssertEqual(bar.tabTitles, ["Explore", "Library", "Activity", "Settings"])
        XCTAssertEqual(bar.tabSystemImages, ["safari.fill", "square.grid.2x2.fill", "bell.fill", "gearshape.fill"])
        XCTAssertEqual(bar.tabButtons.count, 4)
        XCTAssertEqual(bar.activeIndex, 0)

        // Verify iOS 27.2 Liquid Glass pill geometry
        XCTAssertEqual(bar.platterView.frame.height, 62, accuracy: 0.5)
        XCTAssertEqual(bar.platterView.layer.cornerRadius, 31, accuracy: 0.5)
        XCTAssertEqual(bar.platterView.layer.cornerCurve, .continuous)
        XCTAssertEqual(bar.platterView.layer.backdropBlurSigma, Glass.regular.backdropBlurSigma, accuracy: 0.01)
        XCTAssertGreaterThan(bar.platterView.layer.glassSpecularOpacity, 0.2)
        // Bottom gap above home indicator (874 - 21 - 62 = 791)
        XCTAssertEqual(bar.frame.origin.y, 874 - 21 - 62, accuracy: 0.5)

        // Active selection capsule highlight geometry
        XCTAssertEqual(bar.selectionCapsuleView.frame.height, 54, accuracy: 0.5)
        XCTAssertEqual(bar.selectionCapsuleView.layer.cornerRadius, 27, accuracy: 0.5)
        XCTAssertEqual(bar.selectionCapsuleView.frame.origin.x, 4, accuracy: 0.5)

        // Verify 2-tab exact measured platter width (188pt) & Tab(...) struct extraction
        struct TwoTabStructView: View {
            @State var selected: String = "home"
            var body: some View {
                TabView(selection: $selected) {
                    Tab("Home", systemImage: "house.fill", value: "home") {
                        Text("Home Screen")
                    }
                    Tab("About", systemImage: "info.circle.fill", value: "about") {
                        Text("About Screen")
                    }
                }
            }
        }

        let twoHost = _UIHostingView(rootView: TwoTabStructView())
        twoHost.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        twoHost.renderNow(flush: true)

        let twoBar = findAllSubviews(ofType: _OpenPeachFloatingTabBarView.self, in: twoHost).first
        XCTAssertNotNil(twoBar)
        XCTAssertEqual(twoBar?.tabTitles, ["Home", "About"])
        XCTAssertEqual(twoBar?.tabSystemImages, ["house.fill", "info.circle.fill"])
        XCTAssertEqual(twoBar?.platterView.frame.width ?? 0, 188, accuracy: 0.5)
    }

    // MARK: - 2. TabView Tap Switching, Selection Binding & Tint Color

    func testTabViewTapSwitchingUpdatesSelectionBindingAndMovesCapsuleHighlight() {
        final class SelectionRecorder {
            var current: Int = 0
        }
        let recorder = SelectionRecorder()

        struct SwitchableTabView: View {
            let recorder: SelectionRecorder
            var body: some View {
                TabView(selection: Binding(
                    get: { recorder.current },
                    set: { recorder.current = $0 }
                )) {
                    Text("Page Explore")
                        .tabItem { Label("Explore", systemImage: "safari.fill") }
                        .tag(0)
                    Text("Page Library")
                        .tabItem { Label("Library", systemImage: "square.grid.2x2.fill") }
                        .tag(1)
                    Text("Page Activity")
                        .tabItem { Label("Activity", systemImage: "bell.fill") }
                        .tag(2)
                }
                .tint(.orange)
            }
        }

        let host = _UIHostingView(rootView: SwitchableTabView(recorder: recorder))
        host.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.renderNow(flush: true)

        XCTAssertTrue(findAllSubviews(ofType: UILabel.self, in: host).compactMap(\.text).contains("Page Explore"))
        guard let bar = findAllSubviews(ofType: _OpenPeachFloatingTabBarView.self, in: host).first else {
            return XCTFail("Expected floating tab bar")
        }
        let initialCapsuleX = bar.selectionCapsuleView.frame.origin.x

        // Tap tab 2 ("Activity")
        bar.tabButtons[2].triggerTap()
        host.renderNow(flush: true)

        XCTAssertEqual(recorder.current, 2)
        XCTAssertEqual(bar.activeIndex, 2)
        XCTAssertGreaterThan(bar.selectionCapsuleView.frame.origin.x, initialCapsuleX + 50)
        let textsAfterTap2 = findAllSubviews(ofType: UILabel.self, in: host).compactMap(\.text)
        XCTAssertTrue(textsAfterTap2.contains("Page Activity"))
        XCTAssertFalse(textsAfterTap2.contains("Page Explore"))

        // Verify tint color applied to active tab label
        let activeTabLabel = findAllSubviews(ofType: UILabel.self, in: bar.tabButtons[2]).first
        XCTAssertEqual(activeTabLabel?.textColor, UIColor.systemOrange)

        // Tap tab 1 ("Library")
        bar.tabButtons[1].triggerTap()
        host.renderNow(flush: true)
        XCTAssertEqual(recorder.current, 1)
        XCTAssertTrue(findAllSubviews(ofType: UILabel.self, in: host).compactMap(\.text).contains("Page Library"))
    }

    // MARK: - 3. TabViewStyle (.page)

    func testTabViewStylePageHidesFloatingPillAndShowsPageIndicatorDots() {
        struct PagedTabs: View {
            @State var page = 0
            var body: some View {
                TabView(selection: $page) {
                    Text("Slide One").tag(0)
                    Text("Slide Two").tag(1)
                    Text("Slide Three").tag(2)
                }
                .tabViewStyle(.page(indexDisplayMode: .always))
            }
        }

        let host = _UIHostingView(rootView: PagedTabs())
        host.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.renderNow(flush: true)

        XCTAssertTrue(findAllSubviews(ofType: _OpenPeachFloatingTabBarView.self, in: host).isEmpty)
        let indicators = findAllSubviews(ofType: _OpenPeachPageIndicatorView.self, in: host)
        XCTAssertEqual(indicators.count, 1)
        XCTAssertEqual(indicators[0].dots.count, 3)
        XCTAssertEqual(indicators[0].activeIndex, 0)

        indicators[0].dots[2].triggerTap()
        host.renderNow(flush: true)
        XCTAssertEqual(indicators[0].activeIndex, 2)
        XCTAssertTrue(findAllSubviews(ofType: UILabel.self, in: host).compactMap(\.text).contains("Slide Three"))
    }

    // MARK: - 4. Failure / Edge Cases: Empty Content & Missing .tag() Fallback

    func testTabViewEmptyContentAndMissingTagsFallbackGracefullyWithoutCrash() {
        struct EmptyTabView: View {
            var body: some View {
                TabView {
                    EmptyView()
                }
            }
        }

        let emptyHost = _UIHostingView(rootView: EmptyTabView())
        emptyHost.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        emptyHost.renderNow(flush: true)

        let emptyContainer = findAllSubviews(ofType: _HostedTabContainerView.self, in: emptyHost).first
        XCTAssertNotNil(emptyContainer)
        XCTAssertEqual(emptyContainer?.tabCount, 0)
        XCTAssertNil(emptyContainer?.tabBarView)

        struct UntaggedTabsView: View {
            @State var sel: Int = 1
            var body: some View {
                TabView(selection: $sel) {
                    Text("Untagged First")
                        .tabItem { Label("First", systemImage: "1.circle") }
                    Text("Untagged Second")
                        .tabItem { Label("Second", systemImage: "2.circle") }
                }
            }
        }

        let untaggedHost = _UIHostingView(rootView: UntaggedTabsView())
        untaggedHost.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        untaggedHost.renderNow(flush: true)

        let bar = findAllSubviews(ofType: _OpenPeachFloatingTabBarView.self, in: untaggedHost).first
        XCTAssertEqual(bar?.activeIndex, 1)
        XCTAssertTrue(findAllSubviews(ofType: UILabel.self, in: untaggedHost).compactMap(\.text).contains("Untagged Second"))

        // Switch back to tab 0 without tags
        bar?.tabButtons[0].triggerTap()
        untaggedHost.renderNow(flush: true)
        XCTAssertEqual(bar?.activeIndex, 0)
        XCTAssertTrue(findAllSubviews(ofType: UILabel.self, in: untaggedHost).compactMap(\.text).contains("Untagged First"))
    }

    // MARK: - 5. NavigationStack NavigationPath Programmatic Push/Pop & Value Link

    func testNavigationStackNavigationPathProgrammaticPushAndPop() {
        final class PathModel {
            var path = NavigationPath()
        }
        let model = PathModel()

        struct PathDrivenNavView: View {
            let model: PathModel
            var body: some View {
                NavigationStack(path: Binding(
                    get: { model.path },
                    set: { model.path = $0 }
                )) {
                    VStack(spacing: 12) {
                        Text("Root Home")
                        NavigationLink("Open Item", value: "Tapped-Item")
                    }
                    .navigationTitle("Root")
                    .navigationDestination(for: String.self) { value in
                        Text("Destination: \(value)")
                            .navigationTitle(value)
                    }
                }
            }
        }

        let host = _UIHostingView(rootView: PathDrivenNavView(model: model))
        host.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.renderNow(flush: true)

        guard let navContainer = findAllSubviews(ofType: _HostedNavContainerView.self, in: host).first else {
            return XCTFail("Expected _HostedNavContainerView")
        }
        XCTAssertEqual(navContainer.navController.viewControllers.count, 1)

        // Programmatic push of 2 elements
        model.path.append("Detail-1")
        model.path.append("Detail-2")
        host.renderNow(flush: true)

        XCTAssertEqual(navContainer.navController.viewControllers.count, 3)
        let topLabels = findAllSubviews(ofType: UILabel.self, in: navContainer.navController.topViewController!.view).compactMap(\.text)
        XCTAssertTrue(topLabels.contains("Destination: Detail-2"))

        // Programmatic pop of 1 element
        model.path.removeLast(1)
        host.renderNow(flush: true)

        XCTAssertEqual(navContainer.navController.viewControllers.count, 2)
        let afterPopLabels = findAllSubviews(ofType: UILabel.self, in: navContainer.navController.topViewController!.view).compactMap(\.text)
        XCTAssertTrue(afterPopLabels.contains("Destination: Detail-1"))

        // Interactive pop via UINavigationController syncs back to NavigationPath
        _ = navContainer.navController.popViewController(animated: false)
        XCTAssertEqual(model.path.count, 0)
        XCTAssertEqual(navContainer.navController.viewControllers.count, 1)

        // Value-based NavigationLink tap appends to NavigationPath and pushes
        host.renderNow(flush: true)
        let navLinks = findAllSubviews(ofType: _OpenPeachInteractiveView.self, in: navContainer.navController.topViewController!.view)
        XCTAssertFalse(navLinks.isEmpty)
        navLinks.first?.triggerTap()
        host.renderNow(flush: true)

        XCTAssertEqual(model.path.count, 1)
        XCTAssertEqual(navContainer.navController.viewControllers.count, 2)
        let pushedLabels = findAllSubviews(ofType: UILabel.self, in: navContainer.navController.topViewController!.view).compactMap(\.text)
        XCTAssertTrue(pushedLabels.contains("Destination: Tapped-Item"))
    }

    // MARK: - 6. NavigationStack Liquid Glass Chrome, Scroll-Edge Blur & .searchable

    func testNavigationStackLiquidGlassChromeScrollEdgeBlurAndSearchableBar() {
        final class SearchModel {
            var query: String = ""
        }
        let searchModel = SearchModel()

        struct SearchableToolbarScreen: View {
            let searchModel: SearchModel
            let placement: SearchFieldPlacement

            var body: some View {
                NavigationStack {
                    List {
                        Section("Navigation Chrome") {
                            NavigationLink("Disclosure Row") {
                                Text("Detail View")
                            }
                            Text("Second Row")
                        }
                    }
                    .navigationTitle("Components")
                    .navigationBarTitleDisplayMode(.large)
                    .searchable(
                        text: Binding(
                            get: { searchModel.query },
                            set: { searchModel.query = $0 }
                        ),
                        placement: placement,
                        prompt: "Search components"
                    )
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            Button(action: {}) {
                                Image(systemName: "line.3.horizontal")
                            }
                        }
                        ToolbarItem(placement: .topBarTrailing) {
                            Button(action: {}) {
                                Image(systemName: "plus")
                            }
                        }
                    }
                }
            }
        }

        let host = _UIHostingView(rootView: SearchableToolbarScreen(searchModel: searchModel, placement: .automatic))
        host.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        host.renderNow(flush: true)

        guard let navContainer = findAllSubviews(ofType: _HostedNavContainerView.self, in: host).first else {
            return XCTFail("Expected _HostedNavContainerView")
        }

        // Verify Liquid Glass toolbar button chrome
        let leftItem = navContainer.navController.topViewController?.navigationItem.leftBarButtonItems?.first
        let rightItem = navContainer.navController.topViewController?.navigationItem.rightBarButtonItems?.first
        let leftGlass = leftItem?.customView as? _OpenPeachLiquidGlassView
        let rightGlass = rightItem?.customView as? _OpenPeachLiquidGlassView
        XCTAssertNotNil(leftGlass)
        XCTAssertNotNil(rightGlass)
        XCTAssertEqual(leftGlass?.layer.cornerRadius, 22)
        XCTAssertEqual(leftGlass?.layer.backdropBlurSigma, Glass.regular.backdropBlurSigma)

        // Verify .searchable Liquid Glass bar node emission
        guard let searchBar = navContainer.searchBarView else {
            return XCTFail("Expected _OpenPeachSearchBarView for .searchable")
        }
        XCTAssertEqual(searchBar.accessibilityIdentifier, "openpeach.searchable.bar")
        XCTAssertEqual(searchBar.prompt, "Search components")
        XCTAssertEqual(searchBar.textLabel.text, "Search components")
        XCTAssertEqual(searchBar.pillView.layer.cornerRadius, 24, accuracy: 0.5)
        XCTAssertEqual(searchBar.pillView.layer.backdropBlurSigma, Glass.regular.backdropBlurSigma, accuracy: 0.01)
        XCTAssertGreaterThan(searchBar.frame.origin.y, 700, "Automatic iOS 27.2 searchable bar floats near bottom")

        // Typing into search bar updates Binding<String>
        searchBar.setSearchText("Chrome")
        host.renderNow(flush: true)
        XCTAssertEqual(searchModel.query, "Chrome")
        XCTAssertEqual(searchBar.textLabel.text, "Chrome")
        XCTAssertFalse(searchBar.clearButton.isHidden)

        // Clearing search bar resets query
        searchBar.clearButton.triggerTap()
        host.renderNow(flush: true)
        XCTAssertEqual(searchModel.query, "")
        XCTAssertEqual(searchBar.textLabel.text, "Search components")

        // Verify scroll-edge Liquid Glass blur transition
        XCTAssertEqual(navContainer.scrollEdgeBlurProgress, 0, accuracy: 0.001)
        let scrollViews = findAllSubviews(ofType: UIScrollView.self, in: navContainer.navController.topViewController!.view)
        XCTAssertFalse(scrollViews.isEmpty)
        scrollViews[0].contentOffset = CGPoint(x: 0, y: 30)
        navContainer.updateScrollEdgeTransition(for: scrollViews[0], barHeight: UINavigationBar.largeTitleTotalHeight, colorScheme: .light)
        XCTAssertEqual(navContainer.scrollEdgeBlurProgress, 1.0, accuracy: 0.001)
        XCTAssertEqual(navContainer.scrollEdgeBackdropView.layer.backdropBlurSigma, Material.bar.backdropBlurSigma, accuracy: 0.01)
        XCTAssertEqual(navContainer.scrollEdgeBackdropView.alpha, 1.0, accuracy: 0.001)

        // Verify .navigationBarDrawer placement positions search bar below nav bar
        let drawerHost = _UIHostingView(rootView: SearchableToolbarScreen(searchModel: searchModel, placement: .navigationBarDrawer))
        drawerHost.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        drawerHost.renderNow(flush: true)
        let drawerNav = findAllSubviews(ofType: _HostedNavContainerView.self, in: drawerHost).first
        XCTAssertNotNil(drawerNav?.searchBarView)
        XCTAssertLessThan(drawerNav?.searchBarView?.frame.origin.y ?? 999, 250)
    }
}
