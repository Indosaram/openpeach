import Foundation
@_exported import Observation
import SwiftUI

/// In-memory interactive state & C-ABI Wasm bridge for unmodified `LandmarksApp`.
/// Zero modifications to `external-apps/SwiftUI-Landmarks`: calls `LandmarksApp.renderOpenPeachSceneJSON()`
/// directly inside WebAssembly and exposes interactive state transitions to the browser.
private final class OpenPeachLandmarksWasmState {
    nonisolated(unsafe) static let shared = OpenPeachLandmarksWasmState()

    var showFavoritesOnly: Bool = false
    var selectedLandmarkId: Int32 = 0 // 0 = list/favorites, >0 = detail:<id>
    var utf8Buffer: [UInt8] = []

    func syncScreenMode() {
        if selectedLandmarkId > 0 {
            OpenPeachScreenMode.overrideScreen = "detail:\(selectedLandmarkId)"
        } else if showFavoritesOnly {
            OpenPeachScreenMode.overrideScreen = "favorites"
        } else {
            OpenPeachScreenMode.overrideScreen = "list"
        }
    }

    func render() -> Int32 {
        syncScreenMode()
        let json = LandmarksApp.renderOpenPeachSceneJSON()
        utf8Buffer = Array(json.utf8)
        return Int32(utf8Buffer.count)
    }
}

@_cdecl("op_landmarks_render")
public func op_landmarks_render() -> Int32 {
    OpenPeachLandmarksWasmState.shared.render()
}

@_cdecl("op_landmarks_get_buf_ptr")
public func op_landmarks_get_buf_ptr() -> UnsafePointer<UInt8>? {
    let state = OpenPeachLandmarksWasmState.shared
    if state.utf8Buffer.isEmpty {
        _ = state.render()
    }
    return state.utf8Buffer.withUnsafeBufferPointer { $0.baseAddress }
}

@_cdecl("op_landmarks_get_buf_len")
public func op_landmarks_get_buf_len() -> Int32 {
    Int32(OpenPeachLandmarksWasmState.shared.utf8Buffer.count)
}

@_cdecl("op_landmarks_toggle_favorites")
public func op_landmarks_toggle_favorites() -> Int32 {
    let state = OpenPeachLandmarksWasmState.shared
    state.showFavoritesOnly.toggle()
    state.selectedLandmarkId = 0
    _ = state.render()
    return state.showFavoritesOnly ? 1 : 0
}

@_cdecl("op_landmarks_select_landmark")
public func op_landmarks_select_landmark(_ landmarkId: Int32) -> Int32 {
    let state = OpenPeachLandmarksWasmState.shared
    state.selectedLandmarkId = landmarkId
    return state.render()
}

@_cdecl("op_landmarks_navigate_back")
public func op_landmarks_navigate_back() -> Int32 {
    let state = OpenPeachLandmarksWasmState.shared
    state.selectedLandmarkId = 0
    return state.render()
}

@_cdecl("op_landmarks_is_favorites_only")
public func op_landmarks_is_favorites_only() -> Int32 {
    OpenPeachLandmarksWasmState.shared.showFavoritesOnly ? 1 : 0
}

@_cdecl("op_landmarks_current_screen_id")
public func op_landmarks_current_screen_id() -> Int32 {
    OpenPeachLandmarksWasmState.shared.selectedLandmarkId
}
