/**
 * @openpeach/react-native — Browser-Safe Reactive MockBridgeBus (`mock-bus.ts`)
 *
 * Standalone, zero-Node/zero-Bun-import state bus shared across native/Expo
 * bridges and the Web Simulator Mock Control Panel.
 *
 * Covers:
 *   - Permissions (`location`, `camera`, `mediaLibrary`, `microphone`, `notifications`)
 *   - Location overrides & live watchers
 *   - Image picker assets & browser file-picker hook
 *   - Font registry hook & loaded-font tracking
 *   - Deep-link initial URL & live URL listeners
 *   - Camera frame mock state
 *   - Audio & Video playback state
 *   - Notification queue & `triggerMockNotification()`
 *   - Haptic event log
 *   - Clipboard text
 *   - Share sheet log
 *   - Virtual file-system root & virtual file index
 *   - Network state (`isConnected`, `type`, `isInternetReachable`)
 *   - Sensors (`accelerometer`, `gyroscope`, `magnetometer` with `x, y, z, intervalMs`)
 *   - BLE mock peripherals (`id, name, rssi, services, characteristics, notifyValue`)
 *   - Generalized native bridge call log stream
 */

// ============================================================================
// Permissions & Core Bridge Types
// ============================================================================

export type BridgePermissionKey =
  | 'location'
  | 'camera'
  | 'mediaLibrary'
  | 'microphone'
  | 'notifications';

export type BridgePermissionValue = 'granted' | 'denied' | 'undetermined';

export const PermissionStatus = {
  GRANTED: 'granted',
  DENIED: 'denied',
  UNDETERMINED: 'undetermined',
} as const;

export type PermissionStatusValue = (typeof PermissionStatus)[keyof typeof PermissionStatus];

export interface PermissionResponse {
  status: PermissionStatusValue;
  granted: boolean;
  canAskAgain: boolean;
  expires: 'never' | number;
}

export type KnownBridgeModule =
  | 'expo-location'
  | 'expo-image'
  | 'expo-font'
  | 'expo-image-picker'
  | 'Linking'
  | 'expo-camera'
  | 'expo-av'
  | 'expo-audio'
  | 'expo-video'
  | 'expo-notifications'
  | 'expo-haptics'
  | 'expo-clipboard'
  | 'Share'
  | 'expo-sharing'
  | 'expo-file-system'
  | 'expo-network'
  | '@react-native-community/netinfo'
  | 'expo-sensors'
  | 'react-native-ble-plx'
  | 'async-storage'
  | 'expo-secure-store';

export type BridgeModuleName = KnownBridgeModule | (string & {});

export interface BridgeCallLogEntry {
  id: number;
  timestamp: number;
  module: BridgeModuleName;
  method: string;
  args?: unknown[];
  status: 'ok' | 'error';
  result?: unknown;
  error?: string;
}

// ============================================================================
// Location, Image Picker, Font & Linking Types
// ============================================================================

export interface LocationObjectCoords {
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy: number | null;
  altitudeAccuracy: number | null;
  heading: number | null;
  speed: number | null;
}

export interface LocationObject {
  coords: LocationObjectCoords;
  timestamp: number;
}

export interface MockLocationOverride {
  latitude: number;
  longitude: number;
  altitude?: number | null;
  accuracy?: number | null;
  altitudeAccuracy?: number | null;
  heading?: number | null;
  speed?: number | null;
  timestamp?: number;
}

export interface ImagePickerAsset {
  uri: string;
  width: number;
  height: number;
  type?: 'image' | 'video' | 'livePhoto' | 'pairedVideo';
  fileName?: string | null;
  fileSize?: number;
  mimeType?: string;
  base64?: string | null;
  bytes?: Uint8Array;
  duration?: number | null;
}

export type ImagePickerResult =
  | { canceled: false; assets: ImagePickerAsset[] }
  | { canceled: true; assets: null };

export interface ImagePickerOptions {
  mediaTypes?: string | string[];
  allowsEditing?: boolean;
  allowsMultipleSelection?: boolean;
  aspect?: [number, number];
  quality?: number;
  base64?: boolean;
  selectionLimit?: number;
}

export type BrowserFilePickerHandler = (
  options?: ImagePickerOptions
) => Promise<ImagePickerResult> | ImagePickerResult;

export type FontRegistryHook = (family: string, data: ArrayBuffer | Uint8Array) => void;

export interface RegisteredFontRecord {
  family: string;
  loaded: boolean;
  bytesLength?: number;
}

// ============================================================================
// Expanded Ecosystem Channel Types (Camera, Media, Notifications, Haptics,
// Clipboard, Share, Virtual FS, Network, Sensors, BLE)
// ============================================================================

export interface MockCameraFrame {
  uri: string;
  width: number;
  height: number;
  facing?: 'front' | 'back';
  mimeType?: string;
  base64?: string | null;
  timestamp: number;
}

export interface MockMediaPlaybackState {
  uri: string | null;
  isLoaded: boolean;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  isMuted: boolean;
  rate: number;
  isLooping: boolean;
  updatedAt: number;
}

export interface MockMediaState {
  audio: MockMediaPlaybackState;
  video: MockMediaPlaybackState;
}

export interface MockNotificationPayload {
  id: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  subtitle?: string;
  badge?: number;
  sound?: string | boolean;
  categoryIdentifier?: string;
  timestamp: number;
}

export type MockNotificationInput = Omit<MockNotificationPayload, 'id' | 'timestamp'> & {
  id?: string;
  timestamp?: number;
};

export type NotificationListener = (notification: MockNotificationPayload) => void;

export interface MockHapticEvent {
  id: number;
  kind: 'impact' | 'notification' | 'selection';
  style: string;
  timestamp: number;
}

export type HapticEventListener = (event: MockHapticEvent) => void;

export interface MockShareEntry {
  id: number;
  title?: string;
  message?: string;
  url?: string;
  dialogTitle?: string;
  timestamp: number;
}

export type MockShareInput = Omit<MockShareEntry, 'id' | 'timestamp'> & {
  timestamp?: number;
};

export interface VirtualFileEntry {
  path: string;
  content: string;
  encoding: 'utf8' | 'base64';
  size: number;
  modifiedAt: number;
}

export type NetworkConnectionType =
  | 'wifi'
  | 'cellular'
  | 'ethernet'
  | 'bluetooth'
  | 'vpn'
  | 'none'
  | 'unknown';

export interface MockNetworkState {
  isConnected: boolean;
  type: NetworkConnectionType;
  isInternetReachable: boolean | null;
}

export type NetworkStateListener = (state: MockNetworkState) => void;

export type SensorType = 'accelerometer' | 'gyroscope' | 'magnetometer';

export interface SensorReading {
  x: number;
  y: number;
  z: number;
  intervalMs: number;
  timestamp: number;
}

export interface SensorReadingInput {
  x: number;
  y: number;
  z: number;
  intervalMs?: number;
  timestamp?: number;
}

export type SensorListener = (reading: SensorReading) => void;

export interface MockBleCharacteristic {
  uuid: string;
  serviceUuid?: string;
  value?: string | null;
  notifyValue?: string | null;
  isReadable?: boolean;
  isWritableWithResponse?: boolean;
  isWritableWithoutResponse?: boolean;
  isNotifiable?: boolean;
}

export interface MockBlePeripheral {
  id: string;
  name: string | null;
  rssi: number;
  services: string[];
  characteristics: MockBleCharacteristic[];
  notifyValue: string | null;
  connected?: boolean;
  advertising?: boolean;
}

export type BlePeripheralListener = (peripherals: MockBlePeripheral[]) => void;

export interface BleNotifyEvent {
  peripheralId: string;
  characteristicUuid?: string;
  value: string | null;
  timestamp: number;
}

export type BleNotifyListener = (event: BleNotifyEvent) => void;

// ============================================================================
// Snapshot & Listener Types
// ============================================================================

export interface MockBridgeState {
  permissions: Record<BridgePermissionKey, BridgePermissionValue>;
  location: MockLocationOverride | null;
  imagePickerAssets: ImagePickerAsset[] | null;
  initialURL: string | null;
  lastDeepLink: string | null;
  loadedFonts: string[];
  callLogCount: number;
  cameraFrame: MockCameraFrame | null;
  media: MockMediaState;
  notifications: MockNotificationPayload[];
  hapticLog: MockHapticEvent[];
  clipboardText: string;
  shareLog: MockShareEntry[];
  virtualFsRoot: string;
  virtualFileCount: number;
  network: MockNetworkState;
  sensors: Record<SensorType, SensorReading>;
  blePeripherals: MockBlePeripheral[];
}

export type MockBridgeStateListener = (state: MockBridgeState) => void;
export type BridgeCallLogListener = (entry: BridgeCallLogEntry) => void;
export type LocationCallback = (location: LocationObject) => void;
export type LinkingUrlListener = (event: { url: string }) => void;

// ============================================================================
// Pure Helpers
// ============================================================================

export const DEFAULT_VIRTUAL_FS_ROOT = 'file:///openpeach-vfs/';

export function buildPermissionResponse(status: BridgePermissionValue): PermissionResponse {
  return {
    status,
    granted: status === PermissionStatus.GRANTED,
    canAskAgain: status !== PermissionStatus.DENIED,
    expires: 'never',
  };
}

export function createPermissionError(message: string, code: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export function toLocationObject(override: MockLocationOverride): LocationObject {
  return {
    coords: {
      latitude: override.latitude,
      longitude: override.longitude,
      altitude: override.altitude ?? null,
      accuracy: override.accuracy ?? 5,
      altitudeAccuracy: override.altitudeAccuracy ?? null,
      heading: override.heading ?? null,
      speed: override.speed ?? null,
    },
    timestamp: override.timestamp ?? Date.now(),
  };
}

function createDefaultPermissions(): Record<BridgePermissionKey, BridgePermissionValue> {
  return {
    location: 'undetermined',
    camera: 'undetermined',
    mediaLibrary: 'undetermined',
    microphone: 'undetermined',
    notifications: 'undetermined',
  };
}

function createDefaultMediaPlaybackState(): MockMediaPlaybackState {
  return {
    uri: null,
    isLoaded: false,
    isPlaying: false,
    positionMs: 0,
    durationMs: 0,
    volume: 1,
    isMuted: false,
    rate: 1,
    isLooping: false,
    updatedAt: 0,
  };
}

function createDefaultMediaState(): MockMediaState {
  return {
    audio: createDefaultMediaPlaybackState(),
    video: createDefaultMediaPlaybackState(),
  };
}

function createDefaultNetworkState(): MockNetworkState {
  return {
    isConnected: true,
    type: 'wifi',
    isInternetReachable: true,
  };
}

function createDefaultSensors(): Record<SensorType, SensorReading> {
  return {
    accelerometer: Object.freeze({ x: 0, y: 0, z: -1, intervalMs: 100, timestamp: 0 }),
    gyroscope: Object.freeze({ x: 0, y: 0, z: 0, intervalMs: 100, timestamp: 0 }),
    magnetometer: Object.freeze({ x: 0, y: 0, z: 0, intervalMs: 100, timestamp: 0 }),
  };
}

function cloneBlePeripheral(p: MockBlePeripheral): MockBlePeripheral {
  return {
    ...p,
    services: [...p.services],
    characteristics: p.characteristics.map((c) => ({ ...c })),
  };
}

// ============================================================================
// Reactive Mock Bridge Bus
// ============================================================================

export class MockBridgeBus {
  private permissions: Record<BridgePermissionKey, BridgePermissionValue> =
    createDefaultPermissions();
  private locationOverride: MockLocationOverride | null = null;
  private imagePickerAssets: ImagePickerAsset[] | null = null;
  private browserFilePickerHandler: BrowserFilePickerHandler | null = null;
  private fontRegistryHook: FontRegistryHook | null = null;
  private initialURL: string | null = null;
  private lastDeepLink: string | null = null;
  private loadedFonts = new Set<string>();
  private loadingFonts = new Set<string>();
  private callLog: BridgeCallLogEntry[] = [];
  private nextLogId = 1;

  // Expanded ecosystem channels
  private cameraFrame: MockCameraFrame | null = null;
  private media: MockMediaState = createDefaultMediaState();
  private notificationQueue: MockNotificationPayload[] = [];
  private nextNotificationId = 1;
  private hapticLog: MockHapticEvent[] = [];
  private nextHapticId = 1;
  private clipboardText = '';
  private shareLog: MockShareEntry[] = [];
  private nextShareId = 1;
  private virtualFsRoot: string = DEFAULT_VIRTUAL_FS_ROOT;
  private virtualFiles = new Map<string, VirtualFileEntry>();
  private networkState: MockNetworkState = createDefaultNetworkState();
  private sensors: Record<SensorType, SensorReading> = createDefaultSensors();
  private blePeripherals = new Map<string, MockBlePeripheral>();

  // Subscribers
  private stateListeners = new Set<MockBridgeStateListener>();
  private callLogListeners = new Set<BridgeCallLogListener>();
  private locationWatchers = new Set<LocationCallback>();
  private linkingListeners = new Set<LinkingUrlListener>();
  private notificationListeners = new Set<NotificationListener>();
  private hapticListeners = new Set<HapticEventListener>();
  private networkListeners = new Set<NetworkStateListener>();
  private sensorListeners: Record<SensorType, Set<SensorListener>> = {
    accelerometer: new Set<SensorListener>(),
    gyroscope: new Set<SensorListener>(),
    magnetometer: new Set<SensorListener>(),
  };
  private blePeripheralListeners = new Set<BlePeripheralListener>();
  private bleNotifyListeners = new Set<BleNotifyListener>();

  // Lazily-built immutable per-channel snapshot caches (structural sharing)
  private stateSnap: MockBridgeState | null = null;
  private permissionsSnap: Record<BridgePermissionKey, BridgePermissionValue> | null = null;
  private locationSnap: MockLocationOverride | null = null;
  private imagePickerAssetsSnap: ImagePickerAsset[] | null = null;
  private loadedFontsSnap: string[] | null = null;
  private cameraFrameSnap: MockCameraFrame | null = null;
  private mediaSnap: MockMediaState | null = null;
  private notificationsSnap: MockNotificationPayload[] | null = null;
  private hapticLogSnap: MockHapticEvent[] | null = null;
  private shareLogSnap: MockShareEntry[] | null = null;
  private networkSnap: MockNetworkState | null = null;
  private sensorsSnap: Record<SensorType, SensorReading> | null = null;
  private blePeripheralsSnap: MockBlePeripheral[] | null = null;
  private stateListenersSnap: MockBridgeStateListener[] | null = null;

  private invalidateAllSnapshots(): void {
    this.stateSnap = null;
    this.permissionsSnap = null;
    this.locationSnap = null;
    this.imagePickerAssetsSnap = null;
    this.loadedFontsSnap = null;
    this.cameraFrameSnap = null;
    this.mediaSnap = null;
    this.notificationsSnap = null;
    this.hapticLogSnap = null;
    this.shareLogSnap = null;
    this.networkSnap = null;
    this.sensorsSnap = null;
    this.blePeripheralsSnap = null;
  }

  getState(): MockBridgeState {
    if (this.stateSnap !== null) {
      return this.stateSnap;
    }

    const permissions = (this.permissionsSnap ??= Object.freeze({ ...this.permissions }));
    const location = this.locationOverride
      ? (this.locationSnap ??= Object.freeze({ ...this.locationOverride }))
      : null;
    const imagePickerAssets = this.imagePickerAssets
      ? (this.imagePickerAssetsSnap ??= Object.freeze(
          this.imagePickerAssets.map((a) => Object.freeze({ ...a }))
        ) as ImagePickerAsset[])
      : null;
    const loadedFonts = (this.loadedFontsSnap ??= Object.freeze(
      Array.from(this.loadedFonts)
    ) as string[]);
    const cameraFrame = this.cameraFrame
      ? (this.cameraFrameSnap ??= Object.freeze({ ...this.cameraFrame }))
      : null;
    const media = (this.mediaSnap ??= Object.freeze({
      audio: Object.freeze({ ...this.media.audio }),
      video: Object.freeze({ ...this.media.video }),
    }));
    const notifications = (this.notificationsSnap ??= Object.freeze(
      this.notificationQueue.map((n) =>
        Object.freeze({
          ...n,
          data: n.data ? Object.freeze({ ...n.data }) : undefined,
        })
      )
    ) as MockNotificationPayload[]);
    const hapticLog = (this.hapticLogSnap ??= Object.freeze(
      this.hapticLog.map((h) => Object.freeze({ ...h }))
    ) as MockHapticEvent[]);
    const shareLog = (this.shareLogSnap ??= Object.freeze(
      this.shareLog.map((s) => Object.freeze({ ...s }))
    ) as MockShareEntry[]);
    const network = (this.networkSnap ??= Object.freeze({ ...this.networkState }));
    const sensors = (this.sensorsSnap ??= Object.freeze({
      accelerometer: this.sensors.accelerometer,
      gyroscope: this.sensors.gyroscope,
      magnetometer: this.sensors.magnetometer,
    }));
    const blePeripherals = (this.blePeripheralsSnap ??= Object.freeze(
      Array.from(this.blePeripherals.values(), (p) =>
        Object.freeze({
          ...p,
          services: Object.freeze([...p.services]) as string[],
          characteristics: Object.freeze(
            p.characteristics.map((c) => Object.freeze({ ...c }))
          ) as MockBleCharacteristic[],
        })
      )
    ) as MockBlePeripheral[]);

    this.stateSnap = Object.freeze({
      permissions,
      location,
      imagePickerAssets,
      initialURL: this.initialURL,
      lastDeepLink: this.lastDeepLink,
      loadedFonts,
      callLogCount: this.callLog.length,
      cameraFrame,
      media,
      notifications,
      hapticLog,
      clipboardText: this.clipboardText,
      shareLog,
      virtualFsRoot: this.virtualFsRoot,
      virtualFileCount: this.virtualFiles.size,
      network,
      sensors,
      blePeripherals,
    });
    return this.stateSnap;
  }

  subscribe(listener: MockBridgeStateListener): () => void {
    this.stateListeners.add(listener);
    this.stateListenersSnap = null;
    return () => {
      if (this.stateListeners.delete(listener)) {
        this.stateListenersSnap = null;
      }
    };
  }

  onCallLog(listener: BridgeCallLogListener): () => void {
    this.callLogListeners.add(listener);
    return () => {
      this.callLogListeners.delete(listener);
    };
  }

  getCallLog(): BridgeCallLogEntry[] {
    return [...this.callLog];
  }

  clearCallLog(): void {
    this.callLog = [];
    this.emitState();
  }

  recordCall(entry: Omit<BridgeCallLogEntry, 'id' | 'timestamp'>): BridgeCallLogEntry {
    const fullEntry: BridgeCallLogEntry = {
      id: this.nextLogId++,
      timestamp: Date.now(),
      ...entry,
    };
    this.callLog.push(fullEntry);
    if (this.callLog.length > 500) {
      this.callLog.shift();
    }
    if (this.callLogListeners.size > 0) {
      for (const listener of Array.from(this.callLogListeners)) {
        listener(fullEntry);
      }
    }
    this.emitState();
    return fullEntry;
  }

  // ---- Permissions ----

  getPermission(key: BridgePermissionKey): BridgePermissionValue {
    return this.permissions[key];
  }

  setPermission(key: BridgePermissionKey, status: BridgePermissionValue): void {
    this.permissions[key] = status;
    this.permissionsSnap = null;
    this.emitState();
  }

  // ---- Location ----

  getLocationOverride(): MockLocationOverride | null {
    return this.locationOverride ? { ...this.locationOverride } : null;
  }

  setLocation(override: MockLocationOverride | null): void {
    this.locationOverride = override ? { ...override } : null;
    this.locationSnap = null;
    this.emitState();
    if (override) {
      const loc = toLocationObject(override);
      for (const watcher of Array.from(this.locationWatchers)) {
        watcher(loc);
      }
    }
  }

  addLocationWatcher(cb: LocationCallback): () => void {
    this.locationWatchers.add(cb);
    return () => {
      this.locationWatchers.delete(cb);
    };
  }

  // ---- Image Picker ----

  getImagePickerAssets(): ImagePickerAsset[] | null {
    return this.imagePickerAssets ? this.imagePickerAssets.map((a) => ({ ...a })) : null;
  }

  setImagePickerAssets(assets: ImagePickerAsset[] | null): void {
    this.imagePickerAssets = assets ? assets.map((a) => ({ ...a })) : null;
    this.imagePickerAssetsSnap = null;
    this.emitState();
  }

  getBrowserFilePickerHandler(): BrowserFilePickerHandler | null {
    return this.browserFilePickerHandler;
  }

  setBrowserFilePickerHandler(handler: BrowserFilePickerHandler | null): void {
    this.browserFilePickerHandler = handler;
  }

  // ---- Fonts ----

  getFontRegistryHook(): FontRegistryHook | null {
    return this.fontRegistryHook;
  }

  setFontRegistryHook(hook: FontRegistryHook | null): void {
    this.fontRegistryHook = hook;
  }

  markFontLoading(family: string): void {
    this.loadingFonts.add(family);
  }

  markFontLoaded(family: string): void {
    this.loadingFonts.delete(family);
    this.loadedFonts.add(family);
    this.loadedFontsSnap = null;
    this.emitState();
  }

  markFontFailed(family: string): void {
    this.loadingFonts.delete(family);
  }

  isFontLoaded(family: string): boolean {
    return this.loadedFonts.has(family);
  }

  isFontLoading(family: string): boolean {
    return this.loadingFonts.has(family);
  }

  // ---- Deep Linking ----

  getInitialURL(): string | null {
    return this.initialURL;
  }

  setInitialURL(url: string | null): void {
    this.initialURL = url;
    this.emitState();
  }

  addLinkingListener(listener: LinkingUrlListener): () => void {
    this.linkingListeners.add(listener);
    return () => {
      this.linkingListeners.delete(listener);
    };
  }

  triggerDeepLink(url: string): void {
    this.lastDeepLink = url;
    this.recordCall({
      module: 'Linking',
      method: 'triggerMockDeepLink',
      args: [url],
      status: 'ok',
      result: { url },
    });
    for (const listener of Array.from(this.linkingListeners)) {
      listener({ url });
    }
  }

  // ---- Camera Frame ----

  getCameraFrame(): MockCameraFrame | null {
    return this.cameraFrame ? { ...this.cameraFrame } : null;
  }

  setCameraFrame(frame: MockCameraFrame | null): void {
    this.cameraFrame = frame ? { ...frame, timestamp: frame.timestamp ?? Date.now() } : null;
    this.cameraFrameSnap = null;
    this.emitState();
  }

  // ---- Audio / Video Playback ----

  getMediaPlaybackState(kind: 'audio' | 'video'): MockMediaPlaybackState {
    return { ...this.media[kind] };
  }

  getMediaState(): MockMediaState {
    return {
      audio: { ...this.media.audio },
      video: { ...this.media.video },
    };
  }

  setMediaPlaybackState(
    kind: 'audio' | 'video',
    patch: Partial<MockMediaPlaybackState>
  ): MockMediaPlaybackState {
    const next: MockMediaPlaybackState = {
      ...this.media[kind],
      ...patch,
      updatedAt: patch.updatedAt ?? Date.now(),
    };
    this.media[kind] = next;
    this.mediaSnap = null;
    this.emitState();
    return { ...next };
  }

  // ---- Notifications ----

  getNotifications(): MockNotificationPayload[] {
    return this.notificationQueue.map((n) => ({
      ...n,
      data: n.data ? { ...n.data } : undefined,
    }));
  }

  clearNotifications(): void {
    this.notificationQueue = [];
    this.notificationsSnap = null;
    this.emitState();
  }

  addNotificationListener(listener: NotificationListener): () => void {
    this.notificationListeners.add(listener);
    return () => {
      this.notificationListeners.delete(listener);
    };
  }

  triggerMockNotification(input: MockNotificationInput): MockNotificationPayload {
    const payload: MockNotificationPayload = {
      id: input.id ?? `notif-${this.nextNotificationId++}`,
      title: input.title,
      body: input.body,
      data: input.data ? { ...input.data } : undefined,
      subtitle: input.subtitle,
      badge: input.badge,
      sound: input.sound,
      categoryIdentifier: input.categoryIdentifier,
      timestamp: input.timestamp ?? Date.now(),
    };
    this.notificationQueue.push(payload);
    if (this.notificationQueue.length > 200) {
      this.notificationQueue.shift();
    }
    this.notificationsSnap = null;
    this.recordCall({
      module: 'expo-notifications',
      method: 'triggerMockNotification',
      args: [payload],
      status: 'ok',
      result: { id: payload.id, title: payload.title },
    });
    for (const listener of Array.from(this.notificationListeners)) {
      listener({ ...payload, data: payload.data ? { ...payload.data } : undefined });
    }
    return { ...payload, data: payload.data ? { ...payload.data } : undefined };
  }

  // ---- Haptic Event Log ----

  recordHapticEvent(kind: MockHapticEvent['kind'], style: string): MockHapticEvent {
    const entry: MockHapticEvent = {
      id: this.nextHapticId++,
      kind,
      style,
      timestamp: Date.now(),
    };
    this.hapticLog.push(entry);
    if (this.hapticLog.length > 200) {
      this.hapticLog.shift();
    }
    this.hapticLogSnap = null;
    this.emitState();
    for (const listener of Array.from(this.hapticListeners)) {
      listener({ ...entry });
    }
    return { ...entry };
  }

  getHapticLog(): MockHapticEvent[] {
    return this.hapticLog.map((h) => ({ ...h }));
  }

  clearHapticLog(): void {
    this.hapticLog = [];
    this.hapticLogSnap = null;
    this.emitState();
  }

  addHapticListener(listener: HapticEventListener): () => void {
    this.hapticListeners.add(listener);
    return () => {
      this.hapticListeners.delete(listener);
    };
  }

  // ---- Clipboard ----

  getClipboardText(): string {
    return this.clipboardText;
  }

  setClipboardText(text: string): void {
    this.clipboardText = String(text);
    this.emitState();
  }

  // ---- Share Sheet Log ----

  recordShare(input: MockShareInput): MockShareEntry {
    const entry: MockShareEntry = {
      id: this.nextShareId++,
      title: input.title,
      message: input.message,
      url: input.url,
      dialogTitle: input.dialogTitle,
      timestamp: input.timestamp ?? Date.now(),
    };
    this.shareLog.push(entry);
    if (this.shareLog.length > 200) {
      this.shareLog.shift();
    }
    this.shareLogSnap = null;
    this.emitState();
    return { ...entry };
  }

  getShareLog(): MockShareEntry[] {
    return this.shareLog.map((s) => ({ ...s }));
  }

  clearShareLog(): void {
    this.shareLog = [];
    this.shareLogSnap = null;
    this.emitState();
  }

  // ---- Virtual File System ----

  getVirtualFsRoot(): string {
    return this.virtualFsRoot;
  }

  setVirtualFsRoot(root: string): void {
    const trimmed = String(root).trim();
    if (!trimmed) return;
    this.virtualFsRoot = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
    this.emitState();
  }

  getVirtualFiles(): Record<string, VirtualFileEntry> {
    const out: Record<string, VirtualFileEntry> = {};
    for (const [k, v] of this.virtualFiles.entries()) {
      out[k] = { ...v };
    }
    return out;
  }

  setVirtualFile(
    filePath: string,
    content: string,
    encoding: 'utf8' | 'base64' = 'utf8'
  ): VirtualFileEntry {
    const entry: VirtualFileEntry = {
      path: filePath,
      content,
      encoding,
      size: content.length,
      modifiedAt: Date.now(),
    };
    this.virtualFiles.set(filePath, entry);
    this.emitState();
    return { ...entry };
  }

  deleteVirtualFile(filePath: string): boolean {
    const removed = this.virtualFiles.delete(filePath);
    if (removed) {
      this.emitState();
    }
    return removed;
  }

  clearVirtualFiles(): void {
    this.virtualFiles.clear();
    this.emitState();
  }

  // ---- Network State ----

  getNetworkState(): MockNetworkState {
    return { ...this.networkState };
  }

  setNetworkState(patch: Partial<MockNetworkState>): MockNetworkState {
    const next: MockNetworkState = {
      ...this.networkState,
      ...patch,
    };
    this.networkState = next;
    this.networkSnap = null;
    this.emitState();
    for (const listener of Array.from(this.networkListeners)) {
      listener({ ...next });
    }
    return { ...next };
  }

  addNetworkListener(listener: NetworkStateListener): () => void {
    this.networkListeners.add(listener);
    return () => {
      this.networkListeners.delete(listener);
    };
  }

  // ---- Sensors (Accelerometer, Gyroscope, Magnetometer) ----

  getSensorReading(sensor: SensorType): SensorReading {
    return { ...this.sensors[sensor] };
  }

  setSensorReading(sensor: SensorType, reading: SensorReadingInput): SensorReading {
    const prev = this.sensors[sensor];
    const next: SensorReading = Object.freeze({
      x: reading.x,
      y: reading.y,
      z: reading.z,
      intervalMs:
        reading.intervalMs !== undefined && Number.isFinite(reading.intervalMs) && reading.intervalMs > 0
          ? reading.intervalMs
          : prev.intervalMs,
      timestamp: reading.timestamp ?? Date.now(),
    });
    this.sensors[sensor] = next;
    this.sensorsSnap = null;
    this.emitState();
    if (this.sensorListeners[sensor].size > 0) {
      for (const listener of Array.from(this.sensorListeners[sensor])) {
        listener({ ...next });
      }
    }
    return { ...next };
  }

  setSensorUpdateInterval(sensor: SensorType, intervalMs: number): void {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    this.sensors[sensor] = Object.freeze({
      ...this.sensors[sensor],
      intervalMs,
    });
    this.sensorsSnap = null;
    this.emitState();
  }

  addSensorListener(sensor: SensorType, listener: SensorListener): () => void {
    this.sensorListeners[sensor].add(listener);
    return () => {
      this.sensorListeners[sensor].delete(listener);
    };
  }

  // ---- BLE Mock Peripherals ----

  getBlePeripherals(): MockBlePeripheral[] {
    return Array.from(this.blePeripherals.values()).map(cloneBlePeripheral);
  }

  upsertBlePeripheral(peripheral: MockBlePeripheral): MockBlePeripheral {
    const stored = cloneBlePeripheral(peripheral);
    this.blePeripherals.set(stored.id, stored);
    this.blePeripheralsSnap = null;
    this.emitState();
    this.emitBlePeripherals();
    return cloneBlePeripheral(stored);
  }

  removeBlePeripheral(id: string): boolean {
    const removed = this.blePeripherals.delete(id);
    if (removed) {
      this.blePeripheralsSnap = null;
      this.emitState();
      this.emitBlePeripherals();
    }
    return removed;
  }

  setBlePeripherals(peripherals: MockBlePeripheral[]): void {
    this.blePeripherals.clear();
    for (const p of peripherals) {
      this.blePeripherals.set(p.id, cloneBlePeripheral(p));
    }
    this.blePeripheralsSnap = null;
    this.emitState();
    this.emitBlePeripherals();
  }

  emitBleNotification(
    peripheralId: string,
    notifyValue: string | null,
    characteristicUuid?: string
  ): void {
    const existing = this.blePeripherals.get(peripheralId);
    if (existing) {
      existing.notifyValue = notifyValue;
      if (characteristicUuid) {
        const char = existing.characteristics.find((c) => c.uuid === characteristicUuid);
        if (char) {
          char.notifyValue = notifyValue;
        }
      }
      this.blePeripheralsSnap = null;
    }
    const event: BleNotifyEvent = {
      peripheralId,
      characteristicUuid,
      value: notifyValue,
      timestamp: Date.now(),
    };
    this.emitState();
    for (const listener of Array.from(this.bleNotifyListeners)) {
      listener({ ...event });
    }
  }

  addBlePeripheralListener(listener: BlePeripheralListener): () => void {
    this.blePeripheralListeners.add(listener);
    return () => {
      this.blePeripheralListeners.delete(listener);
    };
  }

  addBleNotifyListener(listener: BleNotifyListener): () => void {
    this.bleNotifyListeners.add(listener);
    return () => {
      this.bleNotifyListeners.delete(listener);
    };
  }

  private emitBlePeripherals(): void {
    if (this.blePeripheralListeners.size === 0) return;
    const list = this.getBlePeripherals();
    for (const listener of Array.from(this.blePeripheralListeners)) {
      listener(list.map(cloneBlePeripheral));
    }
  }

  // ---- Reset ----

  reset(): void {
    this.permissions = createDefaultPermissions();
    this.locationOverride = null;
    this.imagePickerAssets = null;
    this.browserFilePickerHandler = null;
    this.fontRegistryHook = null;
    this.initialURL = null;
    this.lastDeepLink = null;
    this.loadedFonts.clear();
    this.loadingFonts.clear();
    this.callLog = [];
    this.nextLogId = 1;

    this.cameraFrame = null;
    this.media = createDefaultMediaState();
    this.notificationQueue = [];
    this.nextNotificationId = 1;
    this.hapticLog = [];
    this.nextHapticId = 1;
    this.clipboardText = '';
    this.shareLog = [];
    this.nextShareId = 1;
    this.virtualFsRoot = DEFAULT_VIRTUAL_FS_ROOT;
    this.virtualFiles.clear();
    this.networkState = createDefaultNetworkState();
    this.sensors = createDefaultSensors();
    this.blePeripherals.clear();

    this.locationWatchers.clear();
    this.linkingListeners.clear();
    this.notificationListeners.clear();
    this.hapticListeners.clear();
    this.networkListeners.clear();
    this.sensorListeners.accelerometer.clear();
    this.sensorListeners.gyroscope.clear();
    this.sensorListeners.magnetometer.clear();
    this.blePeripheralListeners.clear();
    this.bleNotifyListeners.clear();
    this.invalidateAllSnapshots();
    this.emitState();
  }

  private emitState(): void {
    this.stateSnap = null;
    if (this.stateListeners.size === 0) return;
    const snapshot = this.getState();
    const listeners = (this.stateListenersSnap ??= Array.from(this.stateListeners));
    for (let i = 0; i < listeners.length; i++) {
      listeners[i]!(snapshot);
    }
  }
}

export const mockBridgeBus = new MockBridgeBus();

export function resetMockBridgeBus(): void {
  mockBridgeBus.reset();
}

export function triggerMockDeepLink(url: string): void {
  mockBridgeBus.triggerDeepLink(url);
}

export function triggerMockNotification(input: MockNotificationInput): MockNotificationPayload {
  return mockBridgeBus.triggerMockNotification(input);
}
