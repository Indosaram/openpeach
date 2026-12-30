import Foundation
import UIKit
import UniformTypeIdentifiers

// MARK: - @Entry

/// Declares an environment value together with the key that stores it.
@attached(accessor)
@attached(peer, names: prefixed(__Key_))
public macro Entry() = #externalMacro(module: "OpenPeachPreviewMacros", type: "EntryMacro")

// MARK: - App delegate

// UIKit creates the delegate from its class. Swift only calls `init()` on a class that is known at run
// time if every subclass is required to have it, which NSObject does not ask for, though it always
// dispatches `init()` to the subclass. The initializer below is that call, and `_make` is the same
// function declared as a class method, which may be called on any class.
extension NSObject {
    @_silgen_name("openpeach_swiftui_make_object")
    @nonobjc internal convenience init(_openPeachDynamicClass: Void) { self.init() }

    @_silgen_name("openpeach_swiftui_make_object")
    @nonobjc internal class func _openPeachMake() -> NSObject
}

/// Creates the app's delegate and makes it UIKit's.
@MainActor
@preconcurrency
@propertyWrapper
public struct UIApplicationDelegateAdaptor<DelegateType: NSObject & UIApplicationDelegate>: DynamicProperty {
    public let wrappedValue: DelegateType

    public init(_ delegateType: DelegateType.Type = DelegateType.self) {
        guard let delegate = delegateType._openPeachMake() as? DelegateType else {
            fatalError("\(delegateType) did not create an instance of itself")
        }
        wrappedValue = delegate
        UIApplication.shared.delegate = wrappedValue
    }
}

// MARK: - Environment

public extension EnvironmentValues {
    /// The side of the screen that vertical toolbars use, or nil where bars are horizontal, as here.
    var toolbarVerticalEdge: HorizontalEdge? { nil }
}

// MARK: - Presentation

public extension View {
    nonisolated func fileImporter(
        isPresented: Binding<Bool>, allowedContentTypes: [UTType],
        onCompletion: @escaping (_ result: Result<URL, any Error>) -> Void
    ) -> _LifecycleModifierView<Self> {
        fileImporter(
            isPresented: isPresented, allowedContentTypes: allowedContentTypes, allowsMultipleSelection: false,
            onCompletion: { result in onCompletion(result.flatMap { urls in
                urls.first.map { .success($0) } ?? .failure(CocoaError(.fileNoSuchFile))
            }) }
        )
    }

    nonisolated func fileImporter(
        isPresented: Binding<Bool>, allowedContentTypes: [UTType], allowsMultipleSelection: Bool,
        onCompletion: @escaping (_ result: Result<[URL], any Error>) -> Void
    ) -> _LifecycleModifierView<Self> {
        fileImporter(
            isPresented: isPresented, allowedContentTypes: allowedContentTypes,
            allowsMultipleSelection: allowsMultipleSelection, onCompletion: onCompletion, onCancellation: {}
        )
    }

    /// There are no files to pick from here, so asking for one ends as if the person had cancelled.
    nonisolated func fileImporter(
        isPresented: Binding<Bool>, allowedContentTypes: [UTType], allowsMultipleSelection: Bool,
        onCompletion: @escaping (_ result: Result<[URL], any Error>) -> Void, onCancellation: @escaping () -> Void
    ) -> _LifecycleModifierView<Self> {
        nonisolated(unsafe) let (isPresented, onCancellation) = (isPresented, onCancellation)
        return onChange(of: isPresented.wrappedValue, initial: true) { _, asked in
            guard asked else { return }
            isPresented.wrappedValue = false
            onCancellation()
        }
    }
}
