import Foundation
import SwiftUI
import TallyCore

@main
struct TallyApp: App {
    @State private var model = TallyModel()

    var body: some Scene {
        WindowGroup { TallyView(model: model) }
    }
}

struct TallyView: View {
    let model: TallyModel

    var body: some View {
        VStack {
            Text(model.now)
            ForEach(model.later, id: \.self) { Text($0) }
        }
    }
}

private let hear: TallyHear = { context, said in
    guard let context, let said else { return }
    let text = String(cString: said)
    let model = Unmanaged<TallyModel>.fromOpaque(context).takeUnretainedValue()
    // Both ways an app has to get from the library's thread to its own.
    if text.hasPrefix("first") {
        DispatchQueue.main.async {
            MainActor.assumeIsolated { model.later.append(text) }
        }
    } else {
        Task { @MainActor in model.later.append(text) }
    }
}

@MainActor
@Observable
final class TallyModel {
    var now = ""
    var later: [String] = []

    init() {
        let tally = tally_start("home", hear, Unmanaged.passUnretained(self).toOpaque())
        let total = tally_add(tally, [40, -3, 5], 3)
        var described = ""
        withUnsafeMutablePointer(to: &described) { described in
            tally_describe(
                tally,
                { context, said in
                    guard let context, let said else { return }
                    context.assumingMemoryBound(to: String.self).pointee = String(cString: said)
                }, described)
        }
        now = "\(total): \(described)"
        print(now)
        tally_describe_later(tally)
    }
}
