import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSwiftWasmProject } from '../src/swiftwasm-builder.ts';
import {
  createMockBusSensorBridge,
  instantiateSwiftWasmLandmarks,
  type SwiftWasmAppHandle,
} from '../src/swiftwasm-runtime.ts';
import { OP_TOUCH_PHASE } from '../src/scene-commit-format.ts';
import { MockBridgeBus } from '../../react-native/src/runtime/mock-bus.ts';
import {
  BLE_PRESET_PERIPHERALS,
  createMockPanelController,
  SENSOR_PRESETS,
} from '../../web/src/mock-panel-controller.ts';

const WORKSPACE_ROOT = path.resolve(import.meta.dir, '../../..');

function findTextCenter(
  node: any,
  labelMatch: string,
  originX = 0,
  originY = 0
): { x: number; y: number } | null {
  if (!node || typeof node !== 'object') return null;
  const style = node.style ?? {};
  const left = typeof style.left === 'number' ? style.left : 0;
  const top = typeof style.top === 'number' ? style.top : 0;
  const width = typeof style.width === 'number' ? style.width : 0;
  const height = typeof style.height === 'number' ? style.height : 0;
  const absX = originX + left;
  const absY = originY + top;
  if (typeof node.text === 'string' && node.text.includes(labelMatch)) {
    return { x: absX + Math.max(width, 2) / 2, y: absY + Math.max(height, 2) / 2 };
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const hit = findTextCenter(child, labelMatch, absX, absY);
      if (hit) return hit;
    }
  }
  return null;
}

let motionTapSeq = 1;
function tapButtonByLabel(handle: SwiftWasmAppHandle, labelMatch: string): boolean {
  const scene = handle.getCommitScene();
  const pt = findTextCenter(scene, labelMatch);
  if (!pt) return false;
  const t = motionTapSeq++ * 0.1;
  handle.dispatchTouch(OP_TOUCH_PHASE.BEGAN, pt.x, pt.y, t, 1);
  handle.dispatchTouch(OP_TOUCH_PHASE.ENDED, pt.x, pt.y, t + 0.02, 1);
  handle.runLoopTick({ timestamp: t + 0.04 });
  return true;
}

const MOTION_BLE_FIXTURE_SWIFT = `import Foundation
import SwiftUI
import CoreMotion
import CoreBluetooth

final class SensorBleStore: CBCentralManagerDelegate, CBPeripheralDelegate, @unchecked Sendable {
    let motionManager = CMMotionManager()
    var centralManager: CBCentralManager!

    var accelX: Double = 0
    var accelY: Double = 0
    var accelZ: Double = 0
    var accelCallbackCount: Int = 0

    var gyroX: Double = 0
    var gyroY: Double = 0
    var gyroZ: Double = 0
    var deviceMotionCount: Int = 0

    var discoveredPeripheral: CBPeripheral? = nil
    var discoveredName: String = "none"
    var discoveredRSSI: Int = 0
    var bleState: String = "idle"
    var discoveredServices: [String] = []
    var discoveredChars: [String] = []
    var hrCharacteristic: CBCharacteristic? = nil
    var lastNotifyHex: String = "none"
    var lastHeartRateBPM: Int = 0
    var notifyCount: Int = 0
    var disconnectCount: Int = 0

    init() {
        self.centralManager = CBCentralManager(delegate: self)
    }

    func startMotion() {
        motionManager.accelerometerUpdateInterval = 0.05
        motionManager.startAccelerometerUpdates(to: .main) { [weak self] data, _ in
            guard let self, let data else { return }
            self.accelX = data.acceleration.x
            self.accelY = data.acceleration.y
            self.accelZ = data.acceleration.z
            self.accelCallbackCount += 1
        }
        motionManager.startGyroUpdates(to: .main) { [weak self] data, _ in
            guard let self, let data else { return }
            self.gyroX = data.rotationRate.x
            self.gyroY = data.rotationRate.y
            self.gyroZ = data.rotationRate.z
        }
        motionManager.startDeviceMotionUpdates(to: .main) { [weak self] motion, _ in
            guard let self, motion != nil else { return }
            self.deviceMotionCount += 1
        }
    }

    func pollMotion() {
        motionManager.pollUpdates()
    }

    func stopMotion() {
        motionManager.stopAccelerometerUpdates()
        motionManager.stopGyroUpdates()
        motionManager.stopDeviceMotionUpdates()
    }

    func scanAndConnectHR() {
        centralManager.scanForPeripherals(withServices: [CBUUID(string: "180D")])
    }

    func pollBle() {
        centralManager.pollEvents()
    }

    // MARK: CBCentralManagerDelegate

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn {
            bleState = "poweredOn"
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        _ = advertisementData
        discoveredPeripheral = peripheral
        discoveredName = peripheral.name ?? peripheral.rawIdentifier
        discoveredRSSI = RSSI.intValue
        bleState = "discovered"
        central.stopScan()
        central.connect(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        _ = central
        bleState = "connected"
        peripheral.delegate = self
        peripheral.discoverServices([CBUUID(string: "180D")])
    }

    func centralManager(
        _ central: CBCentralManager,
        didDisconnectPeripheral peripheral: CBPeripheral,
        error: Error?
    ) {
        _ = central
        _ = peripheral
        _ = error
        bleState = "disconnected"
        disconnectCount += 1
    }

    // MARK: CBPeripheralDelegate

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        _ = error
        guard let services = peripheral.services else { return }
        discoveredServices = services.map { $0.uuid.uuidString }
        for svc in services where svc.uuid == CBUUID(string: "180D") {
            peripheral.discoverCharacteristics([CBUUID(string: "2A37")], for: svc)
        }
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didDiscoverCharacteristicsFor service: CBService,
        error: Error?
    ) {
        _ = error
        guard let chars = service.characteristics else { return }
        discoveredChars = chars.map { $0.uuid.uuidString }
        if let hr = chars.first(where: { $0.uuid == CBUUID(string: "2A37") }) {
            hrCharacteristic = hr
            peripheral.setNotifyValue(true, for: hr)
        }
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateValueFor characteristic: CBCharacteristic,
        error: Error?
    ) {
        _ = peripheral
        _ = error
        guard let data = characteristic.value else { return }
        let bytes = [UInt8](data)
        lastNotifyHex = bytes.map { String(format: "%02X", $0) }.joined()
        if bytes.count >= 2 {
            lastHeartRateBPM = Int(bytes[1])
        }
        notifyCount += 1
    }
}

@main
struct MotionBluetoothDemoApp: App {
    var body: some Scene {
        WindowGroup {
            MotionBluetoothContentView()
        }
    }
}

struct MotionBluetoothContentView: View {
    @State private var store = SensorBleStore()
    @State private var tick: Int = 0

    var body: some View {
        VStack(spacing: 8) {
            Text("ACCEL:\\(String(format: "%.2f", store.accelX)),\\(String(format: "%.2f", store.accelY)),\\(String(format: "%.2f", store.accelZ)):N=\\(store.accelCallbackCount)")
            Text("GYRO:\\(String(format: "%.2f", store.gyroX)),\\(String(format: "%.2f", store.gyroY)),\\(String(format: "%.2f", store.gyroZ)):DM=\\(store.deviceMotionCount)")
            Text("BLE:\\(store.bleState):NAME=\\(store.discoveredName):RSSI=\\(store.discoveredRSSI)")
            Text("BLE_GATT:SVC=\\(store.discoveredServices.joined(separator: ",")):CHR=\\(store.discoveredChars.joined(separator: ","))")
            Text("BLE_NOTIFY:HEX=\\(store.lastNotifyHex):BPM=\\(store.lastHeartRateBPM):CNT=\\(store.notifyCount):DISC=\\(store.disconnectCount):T=\\(tick)")

            VStack(spacing: 6) {
                Button("Start Motion") {
                    store.startMotion()
                    tick += 1
                }
                Button("Poll Motion") {
                    store.pollMotion()
                    tick += 1
                }
                Button("Stop Motion") {
                    store.stopMotion()
                    tick += 1
                }
                Button("Scan BLE") {
                    store.scanAndConnectHR()
                    tick += 1
                }
                Button("Poll BLE") {
                    store.pollBle()
                    tick += 1
                }
            }
        }
        .padding(12)
    }
}
`;

describe('Todo 17 [C3] — CoreMotion & CoreBluetooth Mock Bridges + Mock Panel Sensor Controls', () => {
  test('MockPanelController Sensors & BLE controls update MockBridgeBus state and record bridge calls', () => {
    const bus = new MockBridgeBus();
    const panel = createMockPanelController(bus);
    try {
      expect(SENSOR_PRESETS.some((p) => p.id === 'shake')).toBe(true);
      expect(BLE_PRESET_PERIPHERALS[0]!.services).toContain('180D');

      // Accelerometer + Gyroscope manual slider updates
      panel.setSensorReading('accelerometer', { x: 0.5, y: -0.8, z: 0.2 });
      panel.setSensorReading('gyroscope', { x: 1.2, y: -0.3, z: 0.4 });
      expect(panel.getState().sensors.accelerometer.x).toBe(0.5);
      expect(panel.getState().sensors.accelerometer.y).toBe(-0.8);
      expect(panel.getState().sensors.accelerometer.z).toBe(0.2);
      expect(panel.getState().sensors.gyroscope.x).toBe(1.2);

      // Shake preset
      const shakeRes = panel.applySensorPreset('shake');
      expect(shakeRes.ok).toBe(true);
      expect(panel.getState().sensors.accelerometer.x).toBe(2.4);

      // BLE peripheral manager: add, toggle advertising, RSSI, connect/disconnect, notify
      const added = panel.addMockBlePeripheral({
        id: 'hr-test-1',
        name: 'Polar H10 Mock',
        rssi: -48,
        services: ['180d'],
        characteristics: [
          { uuid: '2A37', serviceUuid: '180D', value: 'hex:0048', isReadable: true, isNotifiable: true },
        ],
      });
      expect(added.services).toEqual(['180D']);
      expect(added.advertising).toBe(true);

      const toggled = panel.toggleBlePeripheralAdvertising('hr-test-1');
      expect(toggled?.advertising).toBe(false);
      panel.toggleBlePeripheralAdvertising('hr-test-1');

      const rssiUpdated = panel.setBlePeripheralRssi('hr-test-1', -63);
      expect(rssiUpdated?.rssi).toBe(-63);

      const connected = panel.setBlePeripheralConnected('hr-test-1', true);
      expect(connected?.connected).toBe(true);

      const notifyEvents: Array<{ peripheralId: string; value: string | null }> = [];
      const unsub = bus.addBleNotifyListener((ev) => {
        notifyEvents.push({ peripheralId: ev.peripheralId, value: ev.value });
      });
      panel.emitBleNotification('hr-test-1', 'hex:004B', '2A37');
      unsub();
      expect(notifyEvents).toEqual([{ peripheralId: 'hr-test-1', value: 'hex:004B' }]);
    } finally {
      panel.dispose();
    }
  });

  test(
    'happy & failure paths: compiles SwiftWasm app with CoreMotion + CoreBluetooth via Task 5 auto-discovery, streams accelerometer (0.5, -0.8, 0.2) & BLE 180D notifications, then verifies stopAccelerometerUpdates & mid-stream didDisconnectPeripheral',
    async () => {
      const tmpAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-motion-ble-'));
      try {
        fs.writeFileSync(
          path.join(tmpAppDir, 'MotionBluetoothDemoApp.swift'),
          MOTION_BLE_FIXTURE_SWIFT,
          'utf8'
        );

        // 1. Compile SwiftUI app importing CoreMotion + CoreBluetooth (auto-discovered, zero edits to swiftwasm-builder.ts)
        const built = buildSwiftWasmProject(tmpAppDir, { workspaceRoot: WORKSPACE_ROOT });
        expect(fs.existsSync(built.wasmPath)).toBe(true);
        expect(built.discoveredSdkTargets).toContain('CoreMotion');
        expect(built.discoveredSdkTargets).toContain('CoreBluetooth');
        const wasmBytes = fs.readFileSync(built.wasmPath);

        // 2. Wire MockBridgeBus + MockPanelController -> SwiftWasmSensorBridge
        const bus = new MockBridgeBus();
        const panel = createMockPanelController(bus);
        const sensorBridge = createMockBusSensorBridge(bus);

        try {
          // Set exact QA scenario values BEFORE starting CoreMotion & BLE
          panel.setSensorReading('accelerometer', { x: 0.5, y: -0.8, z: 0.2 });
          panel.setSensorReading('gyroscope', { x: 1.1, y: -0.4, z: 0.7 });
          panel.addMockBlePeripheral({
            id: 'ble-hr-180d',
            name: 'HeartRate-180D',
            rssi: -52,
            services: ['180D'],
            characteristics: [
              {
                uuid: '2A37',
                serviceUuid: '180D',
                value: 'hex:0044',
                isReadable: true,
                isNotifiable: true,
              },
            ],
            notifyValue: 'hex:0044',
            connected: false,
            advertising: true,
          });

          const handle = await instantiateSwiftWasmLandmarks({
            wasmBytes,
            sensorBridge,
          });

          handle.render(390, 844, 1);
          const initialCommit = handle.getCommitScene();
          expect(findTextCenter(initialCommit, 'Start Motion')).toBeTruthy();
          expect(findTextCenter(initialCommit, 'Poll Motion')).toBeTruthy();
          expect(findTextCenter(initialCommit, 'Stop Motion')).toBeTruthy();
          expect(findTextCenter(initialCommit, 'Scan BLE')).toBeTruthy();
          expect(findTextCenter(initialCommit, 'Poll BLE')).toBeTruthy();

          // 3. Happy path (CoreMotion): start updates -> receives exact (0.50, -0.80, 0.20)
          expect(tapButtonByLabel(handle, 'Start Motion')).toBe(true);
          const afterStartMotion = JSON.stringify(handle.render(390, 844, 1).root);
          expect(afterStartMotion).toContain('ACCEL:0.50,-0.80,0.20:N=1');
          expect(afterStartMotion).toContain('GYRO:1.10,-0.40,0.70:DM=1');

          // Apply Shake preset from MockPanelController & poll -> SwiftUI updates live
          panel.applySensorPreset('shake');
          expect(tapButtonByLabel(handle, 'Poll Motion')).toBe(true);
          const afterShake = JSON.stringify(handle.render(390, 844, 1).root);
          expect(afterShake).toContain('ACCEL:2.40,-1.90,1.50:N=2');

          // 4. Happy path (CoreBluetooth): scan -> discover 180D -> connect -> discover 2A37 -> notify bytes
          expect(tapButtonByLabel(handle, 'Scan BLE')).toBe(true);
          const afterScan = JSON.stringify(handle.render(390, 844, 1).root);
          expect(afterScan).toContain('BLE:connected:NAME=HeartRate-180D:RSSI=-52');
          expect(afterScan).toContain('BLE_GATT:SVC=180D:CHR=2A37');

          // Emit heart rate notification bytes [0x00, 0x48] (72 BPM) from MockPanelController
          panel.emitBleNotification('ble-hr-180d', 'hex:0048', '2A37');
          expect(tapButtonByLabel(handle, 'Poll BLE')).toBe(true);
          const afterNotify = JSON.stringify(handle.render(390, 844, 1).root);
          expect(afterNotify).toContain('BLE_NOTIFY:HEX=0048:BPM=72:CNT=1:DISC=0');

          // 5. Failure path (CoreMotion): stopAccelerometerUpdates -> callbacks cease immediately
          expect(tapButtonByLabel(handle, 'Stop Motion')).toBe(true);
          panel.setSensorReading('accelerometer', { x: 9.9, y: 9.9, z: 9.9 });
          expect(tapButtonByLabel(handle, 'Poll Motion')).toBe(true);
          const afterStopMotion = JSON.stringify(handle.render(390, 844, 1).root);
          // Count remains N=2 and vector stays at pre-stop (2.40, -1.90, 1.50), NOT 9.90
          expect(afterStopMotion).toContain('ACCEL:2.40,-1.90,1.50:N=2');
          expect(afterStopMotion).not.toContain('9.90');

          // 6. Failure path (CoreBluetooth): disconnect BLE peripheral mid-stream -> didDisconnectPeripheral fires cleanly & notifications cease
          panel.setBlePeripheralConnected('ble-hr-180d', false);
          expect(tapButtonByLabel(handle, 'Poll BLE')).toBe(true);
          const afterDisconnect = JSON.stringify(handle.render(390, 844, 1).root);
          expect(afterDisconnect).toContain('BLE:disconnected:NAME=HeartRate-180D:RSSI=-52');
          expect(afterDisconnect).toContain('BLE_NOTIFY:HEX=0048:BPM=72:CNT=1:DISC=1');

          // Subsequent notify after disconnect must NOT fire didUpdateValueFor
          panel.emitBleNotification('ble-hr-180d', 'hex:0064', '2A37');
          expect(tapButtonByLabel(handle, 'Poll BLE')).toBe(true);
          const afterPostDisconnectNotify = JSON.stringify(handle.render(390, 844, 1).root);
          expect(afterPostDisconnectNotify).toContain('BLE_NOTIFY:HEX=0048:BPM=72:CNT=1:DISC=1');
        } finally {
          sensorBridge.dispose?.();
          panel.dispose();
        }
      } finally {
        fs.rmSync(tmpAppDir, { recursive: true, force: true });
      }
    },
    120000
  );
});
