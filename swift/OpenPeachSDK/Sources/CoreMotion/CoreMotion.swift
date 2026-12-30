import Foundation
#if os(WASI)
import WASILibc

public final class OperationQueue: @unchecked Sendable {
    public static let main = OperationQueue()
    public static var current: OperationQueue? { main }
    public var name: String?
    public init() {}
    public func addOperation(_ block: @escaping @Sendable () -> Void) {
        block()
    }
}
#elseif canImport(Glibc)
import Glibc
#elseif canImport(Musl)
import Musl
#elseif canImport(CRT)
import CRT
#endif

// MARK: - CoreMotion Value Types

public struct CMAcceleration: Equatable, Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var z: Double

    public init(x: Double = 0, y: Double = 0, z: Double = 0) {
        self.x = x
        self.y = y
        self.z = z
    }
}

public struct CMRotationRate: Equatable, Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var z: Double

    public init(x: Double = 0, y: Double = 0, z: Double = 0) {
        self.x = x
        self.y = y
        self.z = z
    }
}

public struct CMMagneticField: Equatable, Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var z: Double

    public init(x: Double = 0, y: Double = 0, z: Double = 0) {
        self.x = x
        self.y = y
        self.z = z
    }
}

public final class CMAttitude: @unchecked Sendable {
    public var roll: Double
    public var pitch: Double
    public var yaw: Double

    public init(roll: Double = 0, pitch: Double = 0, yaw: Double = 0) {
        self.roll = roll
        self.pitch = pitch
        self.yaw = yaw
    }
}

open class CMLogItem: @unchecked Sendable {
    public let timestamp: TimeInterval

    public init(timestamp: TimeInterval = Date().timeIntervalSince1970) {
        self.timestamp = timestamp
    }
}

public final class CMAccelerometerData: CMLogItem, @unchecked Sendable {
    public let acceleration: CMAcceleration

    public init(
        acceleration: CMAcceleration,
        timestamp: TimeInterval = Date().timeIntervalSince1970
    ) {
        self.acceleration = acceleration
        super.init(timestamp: timestamp)
    }
}

public final class CMGyroData: CMLogItem, @unchecked Sendable {
    public let rotationRate: CMRotationRate

    public init(
        rotationRate: CMRotationRate,
        timestamp: TimeInterval = Date().timeIntervalSince1970
    ) {
        self.rotationRate = rotationRate
        super.init(timestamp: timestamp)
    }
}

public final class CMDeviceMotion: CMLogItem, @unchecked Sendable {
    public let attitude: CMAttitude
    public let rotationRate: CMRotationRate
    public let gravity: CMAcceleration
    public let userAcceleration: CMAcceleration
    public let magneticField: CMMagneticField

    public init(
        attitude: CMAttitude = CMAttitude(),
        rotationRate: CMRotationRate = CMRotationRate(),
        gravity: CMAcceleration = CMAcceleration(x: 0, y: 0, z: -1),
        userAcceleration: CMAcceleration = CMAcceleration(),
        magneticField: CMMagneticField = CMMagneticField(),
        timestamp: TimeInterval = Date().timeIntervalSince1970
    ) {
        self.attitude = attitude
        self.rotationRate = rotationRate
        self.gravity = gravity
        self.userAcceleration = userAcceleration
        self.magneticField = magneticField
        super.init(timestamp: timestamp)
    }
}

public typealias CMAccelerometerHandler = (CMAccelerometerData?, Error?) -> Void
public typealias CMGyroHandler = (CMGyroData?, Error?) -> Void
public typealias CMDeviceMotionHandler = (CMDeviceMotion?, Error?) -> Void

// MARK: - WASI openpeach_host.sensor_read Bridge

public struct CMSensorSnapshot: Sendable {
    public var accelerometer: CMAcceleration
    public var gyroscope: CMRotationRate
    public var magnetometer: CMMagneticField
    public var timestamp: TimeInterval

    public init(
        accelerometer: CMAcceleration = CMAcceleration(x: 0, y: 0, z: -1),
        gyroscope: CMRotationRate = CMRotationRate(x: 0, y: 0, z: 0),
        magnetometer: CMMagneticField = CMMagneticField(x: 0, y: 0, z: 0),
        timestamp: TimeInterval = Date().timeIntervalSince1970
    ) {
        self.accelerometer = accelerometer
        self.gyroscope = gyroscope
        self.magnetometer = magnetometer
        self.timestamp = timestamp
    }
}

public enum CMMotionHostBridge {
    /// Injectable mock handler for native SwiftPM tests.
    public nonisolated(unsafe) static var nativeSensorHandler: ((String) -> CMSensorSnapshot)? = nil

    public static func readSensors(sensor: String, intervalMs: Int = 100) -> CMSensorSnapshot {
        #if os(WASI)
        let payload: [String: Any] = [
            "op": "read",
            "sensor": sensor,
            "intervalMs": intervalMs,
        ]
        guard let reqData = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return CMSensorSnapshot()
        }
        let hostPath = "/.openpeach_host/sensor_read"
        let fd = hostPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else {
            return CMSensorSnapshot()
        }
        defer { _ = WASILibc.close(fd) }

        let wroteAll: Bool = reqData.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return false }
            var total = 0
            while total < reqData.count {
                let n = WASILibc.write(fd, base.advanced(by: total), reqData.count - total)
                if n <= 0 { return false }
                total += n
            }
            return true
        }
        guard wroteAll else {
            return CMSensorSnapshot()
        }

        var responseBytes = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        while true {
            let n = chunk.withUnsafeMutableBytes { buf in
                WASILibc.read(fd, buf.baseAddress, buf.count)
            }
            if n <= 0 { break }
            responseBytes.append(contentsOf: chunk[0..<n])
        }

        guard !responseBytes.isEmpty,
              let json = try? JSONSerialization.jsonObject(with: responseBytes, options: []) as? [String: Any]
        else {
            return CMSensorSnapshot()
        }

        func parseTriple(_ key: String, defaultZ: Double = 0) -> (Double, Double, Double, TimeInterval) {
            guard let obj = json[key] as? [String: Any] else {
                return (0, 0, defaultZ, Date().timeIntervalSince1970)
            }
            let x = (obj["x"] as? NSNumber)?.doubleValue ?? 0
            let y = (obj["y"] as? NSNumber)?.doubleValue ?? 0
            let z = (obj["z"] as? NSNumber)?.doubleValue ?? defaultZ
            let tsMs = (obj["timestamp"] as? NSNumber)?.doubleValue ?? (Date().timeIntervalSince1970 * 1000.0)
            return (x, y, z, tsMs > 1_000_000_000_000 ? tsMs / 1000.0 : tsMs)
        }

        let acc = parseTriple("accelerometer", defaultZ: -1)
        let gyr = parseTriple("gyroscope", defaultZ: 0)
        let mag = parseTriple("magnetometer", defaultZ: 0)
        return CMSensorSnapshot(
            accelerometer: CMAcceleration(x: acc.0, y: acc.1, z: acc.2),
            gyroscope: CMRotationRate(x: gyr.0, y: gyr.1, z: gyr.2),
            magnetometer: CMMagneticField(x: mag.0, y: mag.1, z: mag.2),
            timestamp: acc.3
        )
        #else
        if let handler = nativeSensorHandler {
            return handler(sensor)
        }
        return CMSensorSnapshot()
        #endif
    }
}

// MARK: - CMMotionManager

public final class CMMotionManager: @unchecked Sendable {
    public var isAccelerometerAvailable: Bool = true
    public var isGyroAvailable: Bool = true
    public var isDeviceMotionAvailable: Bool = true

    public private(set) var isAccelerometerActive: Bool = false
    public private(set) var isGyroActive: Bool = false
    public private(set) var isDeviceMotionActive: Bool = false

    public var accelerometerUpdateInterval: TimeInterval = 0.1
    public var gyroUpdateInterval: TimeInterval = 0.1
    public var deviceMotionUpdateInterval: TimeInterval = 0.1

    public private(set) var accelerometerData: CMAccelerometerData? = nil
    public private(set) var gyroData: CMGyroData? = nil
    public private(set) var deviceMotion: CMDeviceMotion? = nil

    private var accelerometerHandler: CMAccelerometerHandler? = nil
    private var gyroHandler: CMGyroHandler? = nil
    private var deviceMotionHandler: CMDeviceMotionHandler? = nil

    public init() {}

    // MARK: Accelerometer

    public func startAccelerometerUpdates() {
        guard isAccelerometerAvailable else { return }
        isAccelerometerActive = true
        let snap = CMMotionHostBridge.readSensors(
            sensor: "accelerometer",
            intervalMs: max(1, Int(accelerometerUpdateInterval * 1000.0))
        )
        accelerometerData = CMAccelerometerData(
            acceleration: snap.accelerometer,
            timestamp: snap.timestamp
        )
    }

    public func startAccelerometerUpdates(
        to queue: OperationQueue = .main,
        withHandler handler: @escaping CMAccelerometerHandler
    ) {
        _ = queue
        guard isAccelerometerAvailable else { return }
        isAccelerometerActive = true
        accelerometerHandler = handler
        pollAccelerometer()
    }

    public func stopAccelerometerUpdates() {
        isAccelerometerActive = false
        accelerometerHandler = nil
    }

    // MARK: Gyroscope

    public func startGyroUpdates() {
        guard isGyroAvailable else { return }
        isGyroActive = true
        let snap = CMMotionHostBridge.readSensors(
            sensor: "gyroscope",
            intervalMs: max(1, Int(gyroUpdateInterval * 1000.0))
        )
        gyroData = CMGyroData(rotationRate: snap.gyroscope, timestamp: snap.timestamp)
    }

    public func startGyroUpdates(
        to queue: OperationQueue = .main,
        withHandler handler: @escaping CMGyroHandler
    ) {
        _ = queue
        guard isGyroAvailable else { return }
        isGyroActive = true
        gyroHandler = handler
        pollGyro()
    }

    public func stopGyroUpdates() {
        isGyroActive = false
        gyroHandler = nil
    }

    // MARK: Device Motion

    public func startDeviceMotionUpdates() {
        guard isDeviceMotionAvailable else { return }
        isDeviceMotionActive = true
        let snap = CMMotionHostBridge.readSensors(
            sensor: "deviceMotion",
            intervalMs: max(1, Int(deviceMotionUpdateInterval * 1000.0))
        )
        deviceMotion = buildDeviceMotion(from: snap)
    }

    public func startDeviceMotionUpdates(
        to queue: OperationQueue = .main,
        withHandler handler: @escaping CMDeviceMotionHandler
    ) {
        _ = queue
        guard isDeviceMotionAvailable else { return }
        isDeviceMotionActive = true
        deviceMotionHandler = handler
        pollDeviceMotion()
    }

    public func stopDeviceMotionUpdates() {
        isDeviceMotionActive = false
        deviceMotionHandler = nil
    }

    // MARK: Deterministic Polling (WASI & Headless)

    /// Polls `openpeach_host.sensor_read` and dispatches callbacks ONLY for currently active sensors.
    public func pollUpdates() {
        if isAccelerometerActive {
            pollAccelerometer()
        }
        if isGyroActive {
            pollGyro()
        }
        if isDeviceMotionActive {
            pollDeviceMotion()
        }
    }

    private func pollAccelerometer() {
        guard isAccelerometerActive else { return }
        let snap = CMMotionHostBridge.readSensors(
            sensor: "accelerometer",
            intervalMs: max(1, Int(accelerometerUpdateInterval * 1000.0))
        )
        let data = CMAccelerometerData(
            acceleration: snap.accelerometer,
            timestamp: snap.timestamp
        )
        accelerometerData = data
        accelerometerHandler?(data, nil)
    }

    private func pollGyro() {
        guard isGyroActive else { return }
        let snap = CMMotionHostBridge.readSensors(
            sensor: "gyroscope",
            intervalMs: max(1, Int(gyroUpdateInterval * 1000.0))
        )
        let data = CMGyroData(rotationRate: snap.gyroscope, timestamp: snap.timestamp)
        gyroData = data
        gyroHandler?(data, nil)
    }

    private func pollDeviceMotion() {
        guard isDeviceMotionActive else { return }
        let snap = CMMotionHostBridge.readSensors(
            sensor: "deviceMotion",
            intervalMs: max(1, Int(deviceMotionUpdateInterval * 1000.0))
        )
        let motion = buildDeviceMotion(from: snap)
        deviceMotion = motion
        deviceMotionHandler?(motion, nil)
    }

    private func buildDeviceMotion(from snap: CMSensorSnapshot) -> CMDeviceMotion {
        let roll = atan2(snap.accelerometer.y, -snap.accelerometer.z)
        let pitch = atan2(
            -snap.accelerometer.x,
            sqrt(snap.accelerometer.y * snap.accelerometer.y + snap.accelerometer.z * snap.accelerometer.z)
        )
        let yaw = snap.gyroscope.z
        return CMDeviceMotion(
            attitude: CMAttitude(roll: roll, pitch: pitch, yaw: yaw),
            rotationRate: snap.gyroscope,
            gravity: CMAcceleration(x: 0, y: 0, z: -1),
            userAcceleration: snap.accelerometer,
            magneticField: snap.magnetometer,
            timestamp: snap.timestamp
        )
    }
}
