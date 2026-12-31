import CoreGraphics
import SwiftUI
import UIKit
import XCTest

@MainActor
private final class SamplePageController: UIViewController {
    var marker: String = "initialized-via-generic-T"
}

/// Regression fixture matching `heldout-jinxiansen-swiftui`'s `ControllerPage<T: UIViewController>`.
private struct GenericControllerPage<T: UIViewController>: UIViewControllerRepresentable {
    typealias UIViewControllerType = UIViewController

    func makeUIViewController(context: UIViewControllerRepresentableContext<GenericControllerPage>) -> UIViewController {
        return T()
    }

    func updateUIViewController(
        _ uiViewController: UIViewController,
        context: UIViewControllerRepresentableContext<GenericControllerPage>
    ) {}
}

@MainActor
final class Phase3UIKitProductionTests: XCTestCase {
    func testGenericUIViewControllerRequiredInitCompilesAndInstantiates() {
        let page = GenericControllerPage<SamplePageController>()
        let host = _UIHostingView(rootView: page)
        host.frame = CGRect(x: 0, y: 0, width: 320, height: 480)
        host.renderNow(flush: false)
        XCTAssertGreaterThan(host.subviews.count, 0)

        let direct: UIViewController = SamplePageController.self.init()
        XCTAssertEqual((direct as? SamplePageController)?.marker, "initialized-via-generic-T")
    }

    func testCollectionViewCompositionalLayoutAndDiffableDataSource() {
        enum Section: Hashable, Sendable { case main, secondary }
        struct Item: Hashable, Sendable { let id: String }

        // 1. Compositional list layout
        let listConfig = UICollectionLayoutListConfiguration(appearance: .insetGrouped)
        let listLayout = UICollectionViewCompositionalLayout.list(using: listConfig)
        let cv = UICollectionView(frame: CGRect(x: 0, y: 0, width: 390, height: 600), collectionViewLayout: listLayout)
        cv.register(UICollectionViewCell.self, forCellWithReuseIdentifier: "Cell")

        let dataSource = UICollectionViewDiffableDataSource<Section, Item>(collectionView: cv) { collectionView, indexPath, item in
            let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "Cell", for: indexPath)
            let label = UILabel()
            label.text = item.id
            cell.contentView.addSubview(label)
            return cell
        }

        var snapshot = UIKit.NSDiffableDataSourceSnapshot<Section, Item>()
        snapshot.appendSections([.main, .secondary])
        snapshot.appendItems([Item(id: "A"), Item(id: "B")], toSection: .main)
        snapshot.appendItems([Item(id: "C")], toSection: .secondary)

        var completionRan = false
        dataSource.apply(snapshot, animatingDifferences: false) {
            completionRan = true
        }
        XCTAssertTrue(completionRan)
        XCTAssertEqual(cv.numberOfSections, 2)
        XCTAssertEqual(cv.numberOfItems(inSection: 0), 2)
        XCTAssertEqual(cv.numberOfItems(inSection: 1), 1)
        XCTAssertEqual(dataSource.itemIdentifier(for: IndexPath(indexes: [0, 1])), Item(id: "B"))
        XCTAssertEqual(dataSource.indexPath(for: Item(id: "C")), IndexPath(indexes: [1, 0]))
        XCTAssertEqual(cv.visibleCells.count, 3)

        // 2. Custom multi-column grid compositional layout
        let itemSize = UIKit.NSCollectionLayoutSize(
            widthDimension: UIKit.NSCollectionLayoutDimension.fractionalWidth(0.5),
            heightDimension: UIKit.NSCollectionLayoutDimension.absolute(100)
        )
        let item = UIKit.NSCollectionLayoutItem(layoutSize: itemSize)
        let groupSize = UIKit.NSCollectionLayoutSize(
            widthDimension: UIKit.NSCollectionLayoutDimension.fractionalWidth(1.0),
            heightDimension: UIKit.NSCollectionLayoutDimension.absolute(100)
        )
        let group = UIKit.NSCollectionLayoutGroup.horizontal(layoutSize: groupSize, subitem: item, count: 2)
        group.interItemSpacing = UIKit.NSCollectionLayoutSpacing.fixed(10)
        let section = UIKit.NSCollectionLayoutSection(group: group)
        section.interGroupSpacing = 12
        section.contentInsets = UIKit.NSDirectionalEdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16)
        cv.collectionViewLayout = UICollectionViewCompositionalLayout(section: section)

        let firstFrame = cv.cellForItem(at: IndexPath(indexes: [0, 0]))?.frame ?? .zero
        let secondFrame = cv.cellForItem(at: IndexPath(indexes: [0, 1]))?.frame ?? .zero
        XCTAssertEqual(firstFrame.minX, 16, accuracy: 0.5)
        XCTAssertGreaterThan(secondFrame.minX, firstFrame.maxX)
        XCTAssertEqual(firstFrame.height, 100, accuracy: 0.5)
    }

    func testUIButtonConfigurationStylesAndAction() {
        var config = UIButton.Configuration.filled()
        config.title = "Checkout"
        config.subtitle = "2 items"
        config.image = UIImage(cgImage: CGImage(openPeachImageId: 1, width: 20, height: 20))
        config.cornerStyle = .capsule

        var tapped = false
        let action = UIAction(title: "Ignored") { _ in tapped = true }
        let button = UIButton(configuration: config, primaryAction: action)
        button.frame = CGRect(x: 0, y: 0, width: 180, height: 48)
        button.layoutIfNeeded()

        XCTAssertEqual(button.title(for: .normal), "Checkout")
        XCTAssertEqual(button.subtitleLabel?.text, "2 items")
        XCTAssertEqual(button.subtitleLabel?.isHidden, false)
        XCTAssertEqual(button.imageView?.isHidden, false)
        XCTAssertEqual(button.layer.cornerRadius, 24, accuracy: 0.5)

        button.sendActions(for: .touchUpInside)
        XCTAssertTrue(tapped)

        let prominent = UIButton.Configuration.borderedProminent()
        let tinted = UIButton.Configuration.tinted()
        let gray = UIButton.Configuration.gray()
        let plain = UIButton.Configuration.plain()
        XCTAssertEqual(prominent.styleKind, .borderedProminent)
        XCTAssertEqual(tinted.styleKind, .tinted)
        XCTAssertEqual(gray.styleKind, .gray)
        XCTAssertEqual(plain.styleKind, .plain)
    }
}
