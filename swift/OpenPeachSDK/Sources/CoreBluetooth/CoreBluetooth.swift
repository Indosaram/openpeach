import Foundation
#if canImport(Dispatch)
import Dispatch
#endif
#if os(WASI)
import WASILibc

public final class DispatchQueue: @unchecked Sendable {
    public static let main = DispatchQueue(label: "com.openpeach.main")
    public let label: String
    public init(label: String = "com.openpeach.queue") {
        self.label = label
    }
    public func async(execute work: @escaping @Sendable () -> Void) {
        work()
    }
}
#endif

// MARK: - CBUUID

public final class CBUUID: Equatable, Hashable, CustomStringConvertible, @unchecked Sendable {
    public let uuidString: String

    public init(string: String) {
        self.uuidString = string.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }

    public var description: String { uuidString }

    public static func == (lhs: CBUUID, rhs: CBUUID) -> Bool {
        lhs.uuidString == rhs.uuidString
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(uuidString)
    }
}

// MARK: - CoreBluetooth State & Properties

public enum CBManagerState: Int, Equatable, Sendable {
    case unknown = 0
    case resetting = 1
    case unsupported = 2
    case unauthorized = 3
    case poweredOff = 4
    case poweredOn = 5
}

public enum CBPeripheralState: Int, Equatable, Sendable {
    case disconnected = 0
    case connecting = 1
    case connected = 2
    case disconnecting = 3
}

public struct CBCharacteristicProperties: OptionSet, Sendable {
    public let rawValue: UInt

    public init(rawValue: UInt) {
        self.rawValue = rawValue
    }

    public static let broadcast = CBCharacteristicProperties(rawValue: 1 << 0)
    public static let read = CBCharacteristicProperties(rawValue: 1 << 1)
    public static let writeWithoutResponse = CBCharacteristicProperties(rawValue: 1 << 2)
    public static let write = CBCharacteristicProperties(rawValue: 1 << 3)
    public static let notify = CBCharacteristicProperties(rawValue: 1 << 4)
    public static let indicate = CBCharacteristicProperties(rawValue: 1 << 5)
}

public enum CBCharacteristicWriteType: Int, Sendable {
    case withResponse = 0
    case withoutResponse = 1
}

// MARK: - CBService & CBCharacteristic

public final class CBService: @unchecked Sendable {
    public let uuid: CBUUID
    public let isPrimary: Bool
    public weak var peripheral: CBPeripheral?
    public var characteristics: [CBCharacteristic]?

    public init(
        uuid: CBUUID,
        isPrimary: Bool = true,
        peripheral: CBPeripheral? = nil,
        characteristics: [CBCharacteristic]? = nil
    ) {
        self.uuid = uuid
        self.isPrimary = isPrimary
        self.peripheral = peripheral
        self.characteristics = characteristics
    }
}

public final class CBCharacteristic: @unchecked Sendable {
    public let uuid: CBUUID
    public weak var service: CBService?
    public let properties: CBCharacteristicProperties
    public var value: Data?
    public var isNotifying: Bool

    public init(
        uuid: CBUUID,
        service: CBService? = nil,
        properties: CBCharacteristicProperties = [.read, .notify],
        value: Data? = nil,
        isNotifying: Bool = false
    ) {
        self.uuid = uuid
        self.service = service
        self.properties = properties
        self.value = value
        self.isNotifying = isNotifying
    }
}

// MARK: - Delegates

public protocol CBPeripheralDelegate: AnyObject {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?)
    func peripheral(
        _ peripheral: CBPeripheral,
        didDiscoverCharacteristicsFor service: CBService,
        error: Error?
    )
    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateValueFor characteristic: CBCharacteristic,
        error: Error?
    )
    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateNotificationStateFor characteristic: CBCharacteristic,
        error: Error?
    )
    func peripheral(
        _ peripheral: CBPeripheral,
        didWriteValueFor characteristic: CBCharacteristic,
        error: Error?
    )
}

public extension CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {}
    func peripheral(
        _ peripheral: CBPeripheral,
        didDiscoverCharacteristicsFor service: CBService,
        error: Error?
    ) {}
    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateValueFor characteristic: CBCharacteristic,
        error: Error?
    ) {}
    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateNotificationStateFor characteristic: CBCharacteristic,
        error: Error?
    ) {}
    func peripheral(
        _ peripheral: CBPeripheral,
        didWriteValueFor characteristic: CBCharacteristic,
        error: Error?
    ) {}
}

public protocol CBCentralManagerDelegate: AnyObject {
    func centralManagerDidUpdateState(_ central: CBCentralManager)
    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    )
    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral)
    func centralManager(
        _ central: CBCentralManager,
        didFailToConnect peripheral: CBPeripheral,
        error: Error?
    )
    func centralManager(
        _ central: CBCentralManager,
        didDisconnectPeripheral peripheral: CBPeripheral,
        error: Error?
    )
}

public extension CBCentralManagerDelegate {
    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {}
    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {}
    func centralManager(
        _ central: CBCentralManager,
        didFailToConnect peripheral: CBPeripheral,
        error: Error?
    ) {}
    func centralManager(
        _ central: CBCentralManager,
        didDisconnectPeripheral peripheral: CBPeripheral,
        error: Error?
    ) {}
}

// MARK: - WASI openpeach_host.ble_scan Bridge

public enum CBBluetoothHostBridge {
    /// Injectable mock handler for native SwiftPM tests (zero hardware dependency).
    public nonisolated(unsafe) static var nativeBleHandler: (([String: Any]) -> [String: Any])? = nil

    public static func invoke(_ payload: [String: Any]) -> [String: Any] {
        #if os(WASI)
        guard let reqData = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return ["ok": false]
        }
        let hostPath = "/.openpeach_host/ble_scan"
        let fd = hostPath.withCString { cPath in
            WASILibc.open(cPath, WASILibc.O_RDWR)
        }
        guard fd >= 0 else {
            return ["ok": false]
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
            return ["ok": false]
        }

        var responseBytes = Data()
        var chunk = [UInt8](repeating: 0, count: 16384)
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
            return ["ok": false]
        }
        return json
        #else
        if let handler = nativeBleHandler {
            return handler(payload)
        }
        return ["ok": true, "peripherals": []]
        #endif
    }
}

private func decodeBlePayloadData(base64: String?, utf8: String?) -> Data? {
    if let b64 = base64, !b64.isEmpty, let decoded = Data(base64Encoded: b64) {
        return decoded
    }
    if let text = utf8 {
        return Data(text.utf8)
    }
    return nil
}

private func deterministicUUID(from rawId: String) -> UUID {
    if let parsed = UUID(uuidString: rawId) {
        return parsed
    }
    // Derive a stable UUID from arbitrary string IDs like "hr-sensor-1"
    var bytes = [UInt8](repeating: 0, count: 16)
    let utf8 = Array(rawId.utf8)
    for (idx, b) in utf8.enumerated() {
        bytes[idx % 16] ^= b
        bytes[(idx + 5) % 16] = bytes[(idx + 5) % 16] &+ b &+ UInt8(idx & 0xff)
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    return UUID(uuid: (
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5], bytes[6], bytes[7],
        bytes[8], bytes[9], bytes[10], bytes[11],
        bytes[12], bytes[13], bytes[14], bytes[15]
    ))
}

// MARK: - CBPeripheral

public final class CBPeripheral: Equatable, Hashable, @unchecked Sendable {
    public let identifier: UUID
    public let rawIdentifier: String
    public var name: String?
    public internal(set) var state: CBPeripheralState
    public var services: [CBService]?
    public weak var delegate: (any CBPeripheralDelegate)?

    internal var advertisedServiceUUIDs: [String] = []

    public init(
        identifier: UUID = UUID(),
        rawIdentifier: String? = nil,
        name: String? = nil,
        state: CBPeripheralState = .disconnected
    ) {
        self.identifier = identifier
        self.rawIdentifier = rawIdentifier ?? identifier.uuidString
        self.name = name
        self.state = state
    }

    public static func == (lhs: CBPeripheral, rhs: CBPeripheral) -> Bool {
        lhs.rawIdentifier == rhs.rawIdentifier
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(rawIdentifier)
    }

    public func discoverServices(_ serviceUUIDs: [CBUUID]?) {
        guard state == .connected else { return }
        var req: [String: Any] = [
            "op": "discoverServices",
            "peripheralId": rawIdentifier,
        ]
        if let uuids = serviceUUIDs {
            req["serviceUUIDs"] = uuids.map(\.uuidString)
        }
        let resp = CBBluetoothHostBridge.invoke(req)
        let rawServices = (resp["services"] as? [String]) ?? advertisedServiceUUIDs
        let filterSet: Set<String>? = serviceUUIDs.map { Set($0.map(\.uuidString)) }

        var built: [CBService] = []
        for s in rawServices {
            let uuid = CBUUID(string: s)
            if let f = filterSet, !f.contains(uuid.uuidString) {
                continue
            }
            if let existing = services?.first(where: { $0.uuid == uuid }) {
                built.append(existing)
            } else {
                built.append(CBService(uuid: uuid, isPrimary: true, peripheral: self))
            }
        }
        self.services = built
        delegate?.peripheral(self, didDiscoverServices: nil)
    }

    public func discoverCharacteristics(
        _ characteristicUUIDs: [CBUUID]?,
        for service: CBService
    ) {
        guard state == .connected else { return }
        var req: [String: Any] = [
            "op": "discoverCharacteristics",
            "peripheralId": rawIdentifier,
            "serviceUUID": service.uuid.uuidString,
        ]
        if let uuids = characteristicUUIDs {
            req["characteristicUUIDs"] = uuids.map(\.uuidString)
        }
        let resp = CBBluetoothHostBridge.invoke(req)
        let rawChars = (resp["characteristics"] as? [[String: Any]]) ?? []
        let filterSet: Set<String>? = characteristicUUIDs.map { Set($0.map(\.uuidString)) }

        var built: [CBCharacteristic] = []
        for item in rawChars {
            guard let uuidStr = item["uuid"] as? String else { continue }
            let uuid = CBUUID(string: uuidStr)
            if let f = filterSet, !f.contains(uuid.uuidString) {
                continue
            }
            var props: CBCharacteristicProperties = []
            if (item["isReadable"] as? Bool) ?? true { props.insert(.read) }
            if (item["isWritableWithResponse"] as? Bool) ?? false { props.insert(.write) }
            if (item["isWritableWithoutResponse"] as? Bool) ?? false {
                props.insert(.writeWithoutResponse)
            }
            if (item["isNotifiable"] as? Bool) ?? true { props.insert(.notify) }

            let data = decodeBlePayloadData(
                base64: item["base64"] as? String,
                utf8: item["value"] as? String
            )
            if let existing = service.characteristics?.first(where: { $0.uuid == uuid }) {
                if let d = data { existing.value = d }
                built.append(existing)
            } else {
                built.append(
                    CBCharacteristic(
                        uuid: uuid,
                        service: service,
                        properties: props,
                        value: data,
                        isNotifying: false
                    )
                )
            }
        }
        service.characteristics = built
        delegate?.peripheral(self, didDiscoverCharacteristicsFor: service, error: nil)
    }

    public func readValue(for characteristic: CBCharacteristic) {
        guard state == .connected else { return }
        let resp = CBBluetoothHostBridge.invoke([
            "op": "readValue",
            "peripheralId": rawIdentifier,
            "characteristicUUID": characteristic.uuid.uuidString,
        ])
        if let data = decodeBlePayloadData(
            base64: resp["base64"] as? String,
            utf8: resp["value"] as? String
        ) {
            characteristic.value = data
        }
        delegate?.peripheral(self, didUpdateValueFor: characteristic, error: nil)
    }

    public func setNotifyValue(_ enabled: Bool, for characteristic: CBCharacteristic) {
        guard state == .connected else { return }
        characteristic.isNotifying = enabled
        let resp = CBBluetoothHostBridge.invoke([
            "op": "setNotifyValue",
            "peripheralId": rawIdentifier,
            "characteristicUUID": characteristic.uuid.uuidString,
            "enabled": enabled,
        ])
        delegate?.peripheral(self, didUpdateNotificationStateFor: characteristic, error: nil)

        if enabled,
           let notifications = resp["notifications"] as? [[String: Any]] {
            deliverNotificationEvents(notifications)
        }
    }

    public func writeValue(
        _ data: Data,
        for characteristic: CBCharacteristic,
        type: CBCharacteristicWriteType
    ) {
        guard state == .connected else { return }
        characteristic.value = data
        _ = CBBluetoothHostBridge.invoke([
            "op": "writeValue",
            "peripheralId": rawIdentifier,
            "characteristicUUID": characteristic.uuid.uuidString,
            "base64": data.base64EncodedString(),
            "withResponse": type == .withResponse,
        ])
        if type == .withResponse {
            delegate?.peripheral(self, didWriteValueFor: characteristic, error: nil)
        }
    }

    internal func findCharacteristic(uuidString: String?) -> CBCharacteristic? {
        guard let allServices = services else { return nil }
        let target = uuidString?.uppercased()
        for svc in allServices {
            guard let chars = svc.characteristics else { continue }
            if let t = target, let match = chars.first(where: { $0.uuid.uuidString == t }) {
                return match
            }
            if target == nil, let notifying = chars.first(where: { $0.isNotifying }) {
                return notifying
            }
        }
        return nil
    }

    internal func deliverNotificationEvents(_ events: [[String: Any]]) {
        guard state == .connected else { return }
        for ev in events {
            let charUUID = ev["characteristicUUID"] as? String
            guard let char = findCharacteristic(uuidString: charUUID), char.isNotifying else {
                continue
            }
            if let data = decodeBlePayloadData(
                base64: ev["base64"] as? String,
                utf8: ev["value"] as? String
            ) {
                char.value = data
                delegate?.peripheral(self, didUpdateValueFor: char, error: nil)
            }
        }
    }

    internal func disableAllNotifications() {
        for svc in services ?? [] {
            for ch in svc.characteristics ?? [] {
                ch.isNotifying = false
            }
        }
    }
}

// MARK: - CBCentralManager

public final class CBCentralManager: @unchecked Sendable {
    public weak var delegate: (any CBCentralManagerDelegate)?
    public private(set) var state: CBManagerState = .poweredOn
    public private(set) var isScanning: Bool = false

    private var knownPeripherals: [String: CBPeripheral] = [:]
    private var scanServiceFilter: [CBUUID]? = nil

    public init(
        delegate: (any CBCentralManagerDelegate)? = nil,
        queue: DispatchQueue? = nil,
        options: [String: Any]? = nil
    ) {
        _ = queue
        _ = options
        self.delegate = delegate
        self.state = .poweredOn
        delegate?.centralManagerDidUpdateState(self)
    }

    public func scanForPeripherals(
        withServices serviceUUIDs: [CBUUID]?,
        options: [String: Any]? = nil
    ) {
        _ = options
        guard state == .poweredOn else { return }
        isScanning = true
        scanServiceFilter = serviceUUIDs

        var req: [String: Any] = ["op": "scan"]
        if let uuids = serviceUUIDs {
            req["serviceUUIDs"] = uuids.map(\.uuidString)
        }
        let resp = CBBluetoothHostBridge.invoke(req)
        let rawList = (resp["peripherals"] as? [[String: Any]]) ?? []
        let filterSet: Set<String>? = serviceUUIDs.map { Set($0.map(\.uuidString)) }

        for item in rawList {
            guard let rawId = item["id"] as? String, !rawId.isEmpty else { continue }
            if let advertising = item["advertising"] as? Bool, !advertising {
                continue
            }
            let services = ((item["services"] as? [String]) ?? []).map { $0.uppercased() }
            if let f = filterSet, !f.isEmpty {
                let matches = services.contains { f.contains($0) }
                if !matches { continue }
            }

            let peripheral = knownPeripherals[rawId] ?? CBPeripheral(
                identifier: deterministicUUID(from: rawId),
                rawIdentifier: rawId,
                name: item["name"] as? String,
                state: (item["connected"] as? Bool) == true ? .connected : .disconnected
            )
            peripheral.name = (item["name"] as? String) ?? peripheral.name
            peripheral.advertisedServiceUUIDs = services
            knownPeripherals[rawId] = peripheral

            let rssiVal = (item["rssi"] as? NSNumber)?.intValue ?? -55
            let advData: [String: Any] = [
                "kCBAdvDataLocalName": peripheral.name ?? rawId,
                "kCBAdvDataServiceUUIDs": services.map { CBUUID(string: $0) },
                "kCBAdvDataIsConnectable": true,
            ]
            delegate?.centralManager(
                self,
                didDiscover: peripheral,
                advertisementData: advData,
                rssi: NSNumber(value: rssiVal)
            )
        }
    }

    public func stopScan() {
        isScanning = false
        scanServiceFilter = nil
    }

    public func connect(_ peripheral: CBPeripheral, options: [String: Any]? = nil) {
        _ = options
        knownPeripherals[peripheral.rawIdentifier] = peripheral
        peripheral.state = .connecting
        let resp = CBBluetoothHostBridge.invoke([
            "op": "connect",
            "peripheralId": peripheral.rawIdentifier,
        ])
        if (resp["ok"] as? Bool) == false {
            peripheral.state = .disconnected
            let err = NSError(
                domain: "CBErrorDomain",
                code: 6,
                userInfo: [NSLocalizedDescriptionKey: (resp["error"] as? String) ?? "Failed to connect peripheral"]
            )
            delegate?.centralManager(self, didFailToConnect: peripheral, error: err)
            return
        }
        peripheral.state = .connected
        delegate?.centralManager(self, didConnect: peripheral)
    }

    public func cancelPeripheralConnection(_ peripheral: CBPeripheral) {
        guard peripheral.state == .connected || peripheral.state == .connecting else { return }
        peripheral.state = .disconnecting
        _ = CBBluetoothHostBridge.invoke([
            "op": "disconnect",
            "peripheralId": peripheral.rawIdentifier,
        ])
        peripheral.disableAllNotifications()
        peripheral.state = .disconnected
        delegate?.centralManager(self, didDisconnectPeripheral: peripheral, error: nil)
    }

    /// Polls `openpeach_host.ble_scan` for mid-stream host disconnects and queued characteristic notifications.
    public func pollEvents() {
        for peripheral in knownPeripherals.values where peripheral.state == .connected {
            let resp = CBBluetoothHostBridge.invoke([
                "op": "poll",
                "peripheralId": peripheral.rawIdentifier,
            ])
            let isStillConnected = (resp["connected"] as? Bool) ?? true
            if !isStillConnected {
                peripheral.disableAllNotifications()
                peripheral.state = .disconnected
                delegate?.centralManager(self, didDisconnectPeripheral: peripheral, error: nil)
                continue
            }
            if let notifications = resp["notifications"] as? [[String: Any]], !notifications.isEmpty {
                peripheral.deliverNotificationEvents(notifications)
            }
        }
    }
}
