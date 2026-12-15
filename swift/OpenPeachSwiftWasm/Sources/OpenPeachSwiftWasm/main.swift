import FoundationEssentials

// MARK: - Landmark Model (mirrors external-apps/SwiftUI-Landmarks/Landmarks/Model/Landmark.swift)

struct Landmark: Hashable, Codable, Identifiable {
    var id: Int
    var name: String
    var category: String
    var city: String
    var state: String
    var park: String
    var description: String
    var isFeatured: Bool
    var isFavorite: Bool
    var imageName: String
    var coordinates: Coordinates

    struct Coordinates: Hashable, Codable {
        var latitude: Double
        var longitude: Double
    }
}

// MARK: - Spring Physics

struct SpringState: Codable {
    var position: Double
    var velocity: Double
}

func stepSpring(
    position: Double,
    velocity: Double,
    target: Double,
    stiffness: Double = 300.0,
    damping: Double = 24.0,
    mass: Double = 1.0,
    dt: Double = 1.0 / 60.0
) -> SpringState {
    let displacement = position - target
    let springForce = -stiffness * displacement
    let dampingForce = -damping * velocity
    let acceleration = (springForce + dampingForce) / mass
    let nextVelocity = velocity + acceleration * dt
    let nextPosition = position + nextVelocity * dt
    return SpringState(position: nextPosition, velocity: nextVelocity)
}

func simulateSpring(
    steps: Int,
    target: Double = 100.0,
    stiffness: Double = 300.0,
    damping: Double = 24.0,
    dt: Double = 1.0 / 60.0
) -> SpringState {
    var state = SpringState(position: 0.0, velocity: 0.0)
    for _ in 0..<steps {
        state = stepSpring(
            position: state.position,
            velocity: state.velocity,
            target: target,
            stiffness: stiffness,
            damping: damping,
            dt: dt
        )
    }
    return state
}

// MARK: - 64-bit Arithmetic

func computeInt64ShiftLeft(_ value: Int64, _ shift: Int64) -> Int64 {
    guard shift >= 0 && shift < 64 else { return 0 }
    return value &<< shift
}

func computeInt64FromDouble(_ value: Double) -> Int64 {
    guard value.isFinite else { return 0 }
    return Int64(value)
}

// MARK: - Landmark Dataset (exact 12 entries from external-apps/SwiftUI-Landmarks/Landmarks/Resources/landmarkData.json)

let landmarksJSON = #"""
[
  {"id":1001,"name":"Turtle Rock","category":"Rivers","city":"Twentynine Palms","state":"California","isFeatured":true,"isFavorite":true,"park":"Joshua Tree National Park","coordinates":{"longitude":-116.166868,"latitude":34.011286},"description":"Turtle Rock in Joshua Tree National Park.","imageName":"turtlerock"},
  {"id":1002,"name":"Silver Salmon Creek","category":"Lakes","city":"Port Alsworth","state":"Alaska","isFeatured":false,"isFavorite":false,"park":"Lake Clark National Park and Preserve","coordinates":{"longitude":-152.665167,"latitude":59.980167},"description":"Silver Salmon Creek in Lake Clark.","imageName":"silversalmoncreek"},
  {"id":1003,"name":"Chilkoot Trail","category":"Mountains","city":"Skagway","state":"Alaska","isFeatured":false,"isFavorite":true,"park":"Klondike Gold Rush National Historical Park","coordinates":{"longitude":-135.334571,"latitude":59.560551},"description":"Chilkoot Trail in Skagway.","imageName":"chilkoottrail"},
  {"id":1004,"name":"St. Mary Lake","category":"Lakes","city":"Browning","state":"Montana","isFeatured":true,"isFavorite":true,"park":"Glacier National Park","coordinates":{"longitude":-113.536248,"latitude":48.69423},"description":"St. Mary Lake in Glacier National Park.","imageName":"stmarylake"},
  {"id":1005,"name":"Twin Lake","category":"Lakes","city":"Twin Lakes","state":"Alaska","isFeatured":false,"isFavorite":false,"park":"Lake Clark National Park and Preserve","coordinates":{"longitude":-153.849883,"latitude":60.641684},"description":"Twin Lake in Lake Clark.","imageName":"twinlake"},
  {"id":1006,"name":"Lake McDonald","category":"Mountains","city":"West Glacier","state":"Montana","isFeatured":false,"isFavorite":false,"park":"Glacier National Park","coordinates":{"longitude":-113.934831,"latitude":48.56002},"description":"Lake McDonald in Glacier National Park.","imageName":"lakemcdonald"},
  {"id":1007,"name":"Charley Rivers","category":"Rivers","city":"Eaking","state":"Alaska","isFeatured":true,"isFavorite":false,"park":"Charley Rivers National Preserve","coordinates":{"longitude":-143.122586,"latitude":65.350021},"description":"Charley Rivers National Preserve.","imageName":"charleyrivers"},
  {"id":1008,"name":"Icy Bay","category":"Mountains","city":"Icy Bay","state":"Alaska","isFeatured":false,"isFavorite":false,"park":"Wrangell-St. Elias National Park and Preserve","coordinates":{"longitude":-141.518167,"latitude":60.089917},"description":"Icy Bay in Wrangell-St. Elias.","imageName":"icybay"},
  {"id":1009,"name":"Rainbow Lake","category":"Lakes","city":"Willow","state":"Alaska","isFeatured":false,"isFavorite":false,"park":"State Recreation Area","coordinates":{"longitude":-150.086103,"latitude":61.694334},"description":"Rainbow Lake State Recreation Area.","imageName":"rainbowlake"},
  {"id":1010,"name":"Hidden Lake","category":"Lakes","city":"Newhalem","state":"Washington","isFeatured":false,"isFavorite":false,"park":"North Cascades National Park","coordinates":{"longitude":-121.17799,"latitude":48.495442},"description":"Hidden Lake in North Cascades.","imageName":"hiddenlake"},
  {"id":1011,"name":"Chincoteague","category":"Rivers","city":"Chincoteague","state":"Virginia","isFeatured":false,"isFavorite":false,"park":"Chincoteague National Wildlife Refuge","coordinates":{"longitude":-75.383212,"latitude":37.91531},"description":"Chincoteague National Wildlife Refuge.","imageName":"chincoteague"},
  {"id":1012,"name":"Lake Umbagog","category":"Lakes","city":"Errol","state":"New Hampshire","isFeatured":false,"isFavorite":false,"park":"Umbagog National Wildlife Refuge","coordinates":{"longitude":-71.056816,"latitude":44.747408},"description":"Lake Umbagog National Wildlife Refuge.","imageName":"umbagog"}
]
"""#

func decodeLandmarks() -> [Landmark] {
    guard let data = landmarksJSON.data(using: .utf8) else { return [] }
    return (try? JSONDecoder().decode([Landmark].self, from: data)) ?? []
}

// MARK: - C-ABI Wasm Exports

@_cdecl("op_swift_int64_shl")
public func op_swift_int64_shl(_ value: Int64, _ shift: Int64) -> Int64 {
    return computeInt64ShiftLeft(value, shift)
}

@_cdecl("op_swift_int64_from_f64")
public func op_swift_int64_from_f64(_ value: Double) -> Int64 {
    return computeInt64FromDouble(value)
}

@_cdecl("op_swift_spring_step")
public func op_swift_spring_step(
    _ position: Double,
    _ velocity: Double,
    _ target: Double,
    _ stiffness: Double,
    _ damping: Double,
    _ dt: Double
) -> Double {
    return stepSpring(
        position: position,
        velocity: velocity,
        target: target,
        stiffness: stiffness,
        damping: damping,
        dt: dt
    ).position
}

@_cdecl("op_swift_landmark_count")
public func op_swift_landmark_count() -> Int32 {
    return Int32(decodeLandmarks().count)
}

@_cdecl("op_swift_favorite_count")
public func op_swift_favorite_count() -> Int32 {
    return Int32(decodeLandmarks().filter { $0.isFavorite }.count)
}

// MARK: - WASI _start Entrypoint Report

struct SwiftWasmExecutionReport: Codable {
    let runtime: String
    let int64Shift1By40: Int64
    let int64From1_79e12: Int64
    let int64ByteSize: Int
    let pointerByteSize: Int
    let springStep1Position: Double
    let springStep60Position: Double
    let springStep60Velocity: Double
    let landmarkCount: Int
    let favoriteCount: Int
    let featuredCount: Int
    let favoriteNames: [String]
    let featuredNames: [String]
    let categoryCounts: [String: Int]
    let firstLandmarkName: String
    let firstLandmarkPark: String
    let firstLandmarkLatitude: Double
    let firstLandmarkLongitude: Double
}

let landmarks = decodeLandmarks()
let favorites = landmarks.filter { $0.isFavorite }
let featured = landmarks.filter { $0.isFeatured }
var categoryCounts: [String: Int] = [:]
for item in landmarks {
    categoryCounts[item.category, default: 0] += 1
}

let spring1 = simulateSpring(steps: 1)
let spring60 = simulateSpring(steps: 60)
let first = landmarks.first

let report = SwiftWasmExecutionReport(
    runtime: "OpenPeachSwiftWasm",
    int64Shift1By40: computeInt64ShiftLeft(1, 40),
    int64From1_79e12: computeInt64FromDouble(1.79e12),
    int64ByteSize: MemoryLayout<Int64>.size,
    pointerByteSize: MemoryLayout<Int>.size,
    springStep1Position: spring1.position,
    springStep60Position: spring60.position,
    springStep60Velocity: spring60.velocity,
    landmarkCount: landmarks.count,
    favoriteCount: favorites.count,
    featuredCount: featured.count,
    favoriteNames: favorites.map { $0.name },
    featuredNames: featured.map { $0.name },
    categoryCounts: categoryCounts,
    firstLandmarkName: first?.name ?? "",
    firstLandmarkPark: first?.park ?? "",
    firstLandmarkLatitude: first?.coordinates.latitude ?? 0.0,
    firstLandmarkLongitude: first?.coordinates.longitude ?? 0.0
)

let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys]
if let jsonData = try? encoder.encode(report),
   let jsonString = String(data: jsonData, encoding: .utf8) {
    print(jsonString)
}
