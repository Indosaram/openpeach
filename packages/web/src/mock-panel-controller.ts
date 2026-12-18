/**
 * OpenPeach Simulator Mock Control Panel — Pure-TS State Controller
 *
 * Wired directly to the browser-safe `MockBridgeBus` singleton (`mock-bus.ts`)
 * so simulator UI controls and automated tests can live-override:
 *   1. GPS coordinates (Seoul, Joshua Tree, Tokyo, or Custom lat/lng)
 *   2. Permissions (location, camera, mediaLibrary, microphone, notifications)
 *   3. Mock image picker sample photos + custom uploaded image files
 *   4. Deep-link URL triggers (`myapp://...`) with non-throwing inline validation
 *   5. Live native bridge call log stream
 *   6. Wave 2–3 ecosystem channels (camera frame, audio/video playback,
 *      notifications, haptics, clipboard, share log, virtual FS, network,
 *      sensors, and BLE mock peripherals)
 */

import {
  mockBridgeBus,
  type BridgeCallLogEntry,
  type BridgeModuleName,
  type BridgePermissionKey,
  type BridgePermissionValue,
  type ImagePickerAsset,
  type MockBlePeripheral,
  type MockBridgeBus,
  type MockBridgeState,
  type MockBridgeStateListener,
  type MockCameraFrame,
  type MockHapticEvent,
  type MockLocationOverride,
  type MockMediaPlaybackState,
  type MockMediaState,
  type MockNetworkState,
  type MockNotificationInput,
  type MockNotificationPayload,
  type MockShareEntry,
  type MockShareInput,
  type SensorReading,
  type SensorReadingInput,
  type SensorType,
  type VirtualFileEntry,
} from '../../react-native/src/runtime/mock-bus.ts';

export type NetworkPresetId = 'wifi' | 'cellular' | 'offline';

export interface NetworkPreset {
  id: NetworkPresetId;
  label: string;
  state: MockNetworkState;
}

export const NETWORK_PRESETS: readonly NetworkPreset[] = [
  {
    id: 'wifi',
    label: 'Wi-Fi',
    state: { isConnected: true, type: 'wifi', isInternetReachable: true },
  },
  {
    id: 'cellular',
    label: 'Cellular (5G)',
    state: { isConnected: true, type: 'cellular', isInternetReachable: true },
  },
  {
    id: 'offline',
    label: 'Offline',
    state: { isConnected: false, type: 'none', isInternetReachable: false },
  },
] as const;

export type GpsPresetId = 'seoul' | 'joshua-tree' | 'tokyo';

export interface GpsPreset {
  id: GpsPresetId;
  label: string;
  latitude: number;
  longitude: number;
  region: string;
}

export const GPS_PRESETS: readonly GpsPreset[] = [
  {
    id: 'seoul',
    label: 'Seoul',
    latitude: 37.5665,
    longitude: 126.978,
    region: 'KR',
  },
  {
    id: 'joshua-tree',
    label: 'Joshua Tree',
    latitude: 33.8734,
    longitude: -115.901,
    region: 'US-CA',
  },
  {
    id: 'tokyo',
    label: 'Tokyo',
    latitude: 35.6762,
    longitude: 139.6503,
    region: 'JP',
  },
] as const;

export type SensorPresetId = 'flat' | 'portrait' | 'tilt-left' | 'tilt-right' | 'shake';

export interface SensorPreset {
  id: SensorPresetId;
  label: string;
  accelerometer: { x: number; y: number; z: number };
  gyroscope: { x: number; y: number; z: number };
}

export const SENSOR_PRESETS: readonly SensorPreset[] = [
  {
    id: 'flat',
    label: 'Flat',
    accelerometer: { x: 0, y: 0, z: -1 },
    gyroscope: { x: 0, y: 0, z: 0 },
  },
  {
    id: 'portrait',
    label: 'Portrait',
    accelerometer: { x: 0, y: -1, z: 0 },
    gyroscope: { x: 0, y: 0, z: 0 },
  },
  {
    id: 'tilt-left',
    label: 'Tilt Left',
    accelerometer: { x: -0.7, y: -0.6, z: -0.3 },
    gyroscope: { x: 0.1, y: -0.8, z: 0.2 },
  },
  {
    id: 'tilt-right',
    label: 'Tilt Right',
    accelerometer: { x: 0.7, y: -0.6, z: -0.3 },
    gyroscope: { x: 0.1, y: 0.8, z: -0.2 },
  },
  {
    id: 'shake',
    label: 'Shake!',
    accelerometer: { x: 2.4, y: -1.9, z: 1.5 },
    gyroscope: { x: 3.2, y: -2.8, z: 4.1 },
  },
] as const;

export const BLE_PRESET_PERIPHERALS: readonly MockBlePeripheral[] = [
  {
    id: 'ble-hr-180d',
    name: 'OpenPeach HR Monitor',
    rssi: -52,
    services: ['180D'],
    characteristics: [
      {
        uuid: '2A37',
        serviceUuid: '180D',
        value: 'hex:0048',
        isReadable: true,
        isNotifiable: true,
      },
    ],
    notifyValue: 'hex:0048',
    connected: false,
    advertising: true,
  },
];

export interface MockImageSample {
  id: string;
  label: string;
  accent: string;
  asset: ImagePickerAsset;
}

function makeSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;
}

export const MOCK_IMAGE_SAMPLES: readonly MockImageSample[] = [
  {
    id: 'seoul-skyline',
    label: 'Seoul Skyline',
    accent: '#38bdf8',
    asset: {
      uri: makeSvgDataUrl(
        `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
          <defs><linearGradient id="g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e3a8a"/></linearGradient></defs>
          <rect width="800" height="600" fill="url(#g1)"/>
          <circle cx="640" cy="120" r="44" fill="#fde68a" opacity="0.9"/>
          <path d="M0 440 L120 350 L210 410 L350 280 L470 390 L610 260 L800 380 L800 600 L0 600 Z" fill="#0f172a"/>
          <rect x="385" y="120" width="16" height="220" rx="6" fill="#38bdf8"/>
          <text x="40" y="545" fill="#e2e8f0" font-family="sans-serif" font-size="28" font-weight="700">SEOUL · 37.5665, 126.978</text>
        </svg>`
      ),
      width: 800,
      height: 600,
      type: 'image',
      fileName: 'seoul-skyline.svg',
      mimeType: 'image/svg+xml',
    },
  },
  {
    id: 'joshua-tree',
    label: 'Joshua Tree',
    accent: '#fb923c',
    asset: {
      uri: makeSvgDataUrl(
        `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
          <defs><linearGradient id="g2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#7c2d12"/><stop offset="60%" stop-color="#ea580c"/><stop offset="100%" stop-color="#fed7aa"/></linearGradient></defs>
          <rect width="800" height="600" fill="url(#g2)"/>
          <circle cx="400" cy="240" r="80" fill="#fef3c7" opacity="0.85"/>
          <path d="M0 450 Q220 390 420 440 T800 430 L800 600 L0 600 Z" fill="#431407"/>
          <text x="40" y="545" fill="#ffedd5" font-family="sans-serif" font-size="28" font-weight="700">JOSHUA TREE · 33.8734, -115.901</text>
        </svg>`
      ),
      width: 800,
      height: 600,
      type: 'image',
      fileName: 'joshua-tree.svg',
      mimeType: 'image/svg+xml',
    },
  },
  {
    id: 'tokyo-neon',
    label: 'Tokyo Night',
    accent: '#c084fc',
    asset: {
      uri: makeSvgDataUrl(
        `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
          <defs><linearGradient id="g3" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1e1b4b"/><stop offset="100%" stop-color="#701a75"/></linearGradient></defs>
          <rect width="800" height="600" fill="url(#g3)"/>
          <rect x="90" y="180" width="90" height="320" rx="8" fill="#312e81"/>
          <rect x="220" y="120" width="110" height="380" rx="8" fill="#4c1d95"/>
          <rect x="380" y="210" width="120" height="290" rx="8" fill="#3b0764"/>
          <rect x="540" y="150" width="140" height="350" rx="8" fill="#581c87"/>
          <text x="40" y="545" fill="#f5d0fe" font-family="sans-serif" font-size="28" font-weight="700">TOKYO · 35.6762, 139.6503</text>
        </svg>`
      ),
      width: 800,
      height: 600,
      type: 'image',
      fileName: 'tokyo-neon.svg',
      mimeType: 'image/svg+xml',
    },
  },
  {
    id: 'openpeach-badge',
    label: 'OpenPeach',
    accent: '#ff8a65',
    asset: {
      uri: makeSvgDataUrl(
        `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
          <rect width="512" height="512" rx="96" fill="#18181b"/>
          <circle cx="256" cy="256" r="144" fill="#ff8a65"/>
          <circle cx="296" cy="208" r="42" fill="#fed7aa" opacity="0.55"/>
          <text x="256" y="458" text-anchor="middle" fill="#f4f4f5" font-family="sans-serif" font-size="30" font-weight="700">OPENPEACH MOCK</text>
        </svg>`
      ),
      width: 512,
      height: 512,
      type: 'image',
      fileName: 'openpeach-badge.svg',
      mimeType: 'image/svg+xml',
    },
  },
] as const;

export interface CustomImageUploadInput {
  name: string;
  type?: string;
  size?: number;
  dataUrl: string;
  width?: number;
  height?: number;
}

export type DeepLinkValidationResult =
  | { valid: true; normalizedUrl: string }
  | { valid: false; error: string };

const DEEP_LINK_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s]+$/;

export function validateDeepLinkUrl(rawUrl: string): DeepLinkValidationResult {
  if (typeof rawUrl !== 'string') {
    return {
      valid: false,
      error: 'Enter a valid deep-link URL (e.g. myapp://landmarks/1001).',
    };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'Deep-link URL cannot be empty (e.g. myapp://landmarks/1001).',
    };
  }
  if (/\s/.test(trimmed)) {
    return {
      valid: false,
      error: 'Malformed deep-link URL: spaces are not allowed.',
    };
  }
  if (!DEEP_LINK_SCHEME_RE.test(trimmed)) {
    return {
      valid: false,
      error: 'Malformed deep-link URL: expected "<scheme>://<path>" (e.g. myapp://landmarks/1001).',
    };
  }
  const afterScheme = trimmed.slice(trimmed.indexOf('://') + 3);
  if (!afterScheme || afterScheme.startsWith('/')) {
    return {
      valid: false,
      error: 'Malformed deep-link URL: missing host or route after "://".',
    };
  }
  try {
    // Structural URL validation without ever throwing to callers
    new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: `Malformed deep-link URL: "${trimmed}" could not be parsed.`,
    };
  }
  return { valid: true, normalizedUrl: trimmed };
}

export interface MockPanelState {
  isOpen: boolean;
  activeLocationPreset: GpsPresetId | 'custom' | null;
  location: MockLocationOverride | null;
  locationError: string | null;
  permissions: Record<BridgePermissionKey, BridgePermissionValue>;
  selectedImageId: string | null;
  selectedImageAsset: ImagePickerAsset | null;
  imageError: string | null;
  deepLinkInput: string;
  deepLinkError: string | null;
  lastDeepLink: string | null;
  callLog: BridgeCallLogEntry[];
  // Wave 2–3 structured ecosystem state snapshots
  cameraFrame: MockCameraFrame | null;
  selectedCameraFrameId: string | null;
  media: MockMediaState;
  notifications: MockNotificationPayload[];
  notificationError: string | null;
  hapticLog: MockHapticEvent[];
  clipboardText: string;
  shareLog: MockShareEntry[];
  virtualFsRoot: string;
  virtualFileCount: number;
  virtualFiles: Record<string, VirtualFileEntry>;
  network: MockNetworkState;
  sensors: Record<SensorType, SensorReading>;
  blePeripherals: MockBlePeripheral[];
}

export type MockPanelStateListener = (state: MockPanelState) => void;

function permissionKeyToModule(key: BridgePermissionKey): BridgeModuleName {
  switch (key) {
    case 'location':
      return 'expo-location';
    case 'microphone':
      return 'expo-av';
    case 'notifications':
      return 'expo-notifications';
    case 'camera':
    case 'mediaLibrary':
    default:
      return 'expo-image-picker';
  }
}

export class MockPanelController {
  private readonly bus: MockBridgeBus;
  private isOpen = false;
  private activeLocationPreset: GpsPresetId | 'custom' | null = null;
  private locationError: string | null = null;
  private selectedImageId: string | null = null;
  private selectedImageAsset: ImagePickerAsset | null = null;
  private imageError: string | null = null;
  private deepLinkInput = 'myapp://landmarks/1001';
  private deepLinkError: string | null = null;
  private selectedCameraFrameId: string | null = null;
  private notificationError: string | null = null;

  private readonly listeners = new Set<MockPanelStateListener>();
  private readonly unsubBusState: () => void;

  constructor(bus: MockBridgeBus = mockBridgeBus) {
    this.bus = bus;
    this.unsubBusState = this.bus.subscribe(() => {
      this.emit();
    });
  }

  getState(): MockPanelState {
    const busState = this.bus.getState();
    return {
      isOpen: this.isOpen,
      activeLocationPreset: this.activeLocationPreset,
      location: busState.location,
      locationError: this.locationError,
      permissions: busState.permissions,
      selectedImageId: this.selectedImageId,
      selectedImageAsset: this.selectedImageAsset ? { ...this.selectedImageAsset } : null,
      imageError: this.imageError,
      deepLinkInput: this.deepLinkInput,
      deepLinkError: this.deepLinkError,
      lastDeepLink: busState.lastDeepLink,
      callLog: this.bus.getCallLog(),
      cameraFrame: busState.cameraFrame,
      selectedCameraFrameId: this.selectedCameraFrameId,
      media: busState.media,
      notifications: busState.notifications,
      notificationError: this.notificationError,
      hapticLog: busState.hapticLog,
      clipboardText: busState.clipboardText,
      shareLog: busState.shareLog,
      virtualFsRoot: busState.virtualFsRoot,
      virtualFileCount: busState.virtualFileCount,
      virtualFiles: this.bus.getVirtualFiles(),
      network: busState.network,
      sensors: busState.sensors,
      blePeripherals: busState.blePeripherals,
    };
  }

  getBusState(): MockBridgeState {
    return this.bus.getState();
  }

  subscribe(listener: MockPanelStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeBus(listener: MockBridgeStateListener): () => void {
    return this.bus.subscribe(listener);
  }

  private emit(): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  // ---- Panel open/close state ----

  open(): void {
    if (!this.isOpen) {
      this.isOpen = true;
      this.emit();
    }
  }

  close(): void {
    if (this.isOpen) {
      this.isOpen = false;
      this.emit();
    }
  }

  toggle(): boolean {
    this.isOpen = !this.isOpen;
    this.emit();
    return this.isOpen;
  }

  // ---- 1. GPS Presets & Custom Coordinates ----

  selectLocationPreset(
    presetIdOrLabel: GpsPresetId | string
  ): { ok: true; preset: GpsPreset } | { ok: false; error: string } {
    const needle = String(presetIdOrLabel).trim().toLowerCase();
    const preset = GPS_PRESETS.find(
      (p) => p.id === needle || p.label.toLowerCase() === needle
    );
    if (!preset) {
      const error = `Unknown GPS preset "${presetIdOrLabel}".`;
      this.locationError = error;
      this.emit();
      return { ok: false, error };
    }

    this.activeLocationPreset = preset.id;
    this.locationError = null;
    const override: MockLocationOverride = {
      latitude: preset.latitude,
      longitude: preset.longitude,
      accuracy: 5,
      timestamp: Date.now(),
    };
    this.bus.setLocation(override);
    this.bus.recordCall({
      module: 'expo-location',
      method: 'setMockLocation',
      args: [{ preset: preset.label, latitude: preset.latitude, longitude: preset.longitude }],
      status: 'ok',
      result: { latitude: preset.latitude, longitude: preset.longitude },
    });
    return { ok: true, preset };
  }

  setCustomLocation(
    latitude: number | string,
    longitude: number | string
  ): { ok: true; coords: { latitude: number; longitude: number } } | { ok: false; error: string } {
    const lat = typeof latitude === 'number' ? latitude : Number(String(latitude).trim());
    const lng = typeof longitude === 'number' ? longitude : Number(String(longitude).trim());
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      const error = 'Latitude must be a number between -90 and 90.';
      this.locationError = error;
      this.emit();
      return { ok: false, error };
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      const error = 'Longitude must be a number between -180 and 180.';
      this.locationError = error;
      this.emit();
      return { ok: false, error };
    }

    this.activeLocationPreset = 'custom';
    this.locationError = null;
    const override: MockLocationOverride = {
      latitude: lat,
      longitude: lng,
      accuracy: 5,
      timestamp: Date.now(),
    };
    this.bus.setLocation(override);
    this.bus.recordCall({
      module: 'expo-location',
      method: 'setMockLocation',
      args: [{ preset: 'Custom', latitude: lat, longitude: lng }],
      status: 'ok',
      result: { latitude: lat, longitude: lng },
    });
    return { ok: true, coords: { latitude: lat, longitude: lng } };
  }

  // ---- 2. Permission Toggles ----

  setPermission(key: BridgePermissionKey, status: 'granted' | 'denied'): void {
    this.bus.setPermission(key, status);
    this.bus.recordCall({
      module: permissionKeyToModule(key),
      method: 'setMockPermission',
      args: [key, status],
      status: 'ok',
      result: { permission: key, status },
    });
  }

  togglePermission(key: BridgePermissionKey): 'granted' | 'denied' {
    const current = this.bus.getPermission(key);
    const next: 'granted' | 'denied' = current === 'granted' ? 'denied' : 'granted';
    this.setPermission(key, next);
    return next;
  }

  // ---- 3. Mock Image Picker Sample Selector & Custom File Upload ----

  selectSampleImage(
    sampleId: string
  ): { ok: true; asset: ImagePickerAsset } | { ok: false; error: string } {
    const sample = MOCK_IMAGE_SAMPLES.find((s) => s.id === sampleId);
    if (!sample) {
      const error = `Unknown sample image "${sampleId}".`;
      this.imageError = error;
      this.emit();
      return { ok: false, error };
    }
    this.selectedImageId = sample.id;
    this.selectedImageAsset = { ...sample.asset };
    this.imageError = null;
    this.bus.setImagePickerAssets([this.selectedImageAsset]);
    this.bus.recordCall({
      module: 'expo-image-picker',
      method: 'setMockImageSample',
      args: [sample.id],
      status: 'ok',
      result: { fileName: sample.asset.fileName, width: sample.asset.width, height: sample.asset.height },
    });
    return { ok: true, asset: { ...this.selectedImageAsset } };
  }

  handleCustomImageUpload(
    input: CustomImageUploadInput
  ): { ok: true; asset: ImagePickerAsset } | { ok: false; error: string } {
    const name = typeof input?.name === 'string' && input.name.trim() ? input.name.trim() : 'upload.png';
    const dataUrl = typeof input?.dataUrl === 'string' ? input.dataUrl.trim() : '';
    if (!dataUrl || !dataUrl.startsWith('data:image/')) {
      const error = 'Invalid image upload: please select a valid image file.';
      this.imageError = error;
      this.emit();
      return { ok: false, error };
    }
    const asset: ImagePickerAsset = {
      uri: dataUrl,
      width: input.width && input.width > 0 ? input.width : 800,
      height: input.height && input.height > 0 ? input.height : 600,
      type: 'image',
      fileName: name,
      fileSize: input.size,
      mimeType: input.type || 'image/png',
    };
    this.selectedImageId = 'custom-upload';
    this.selectedImageAsset = asset;
    this.imageError = null;
    this.bus.setImagePickerAssets([asset]);
    this.bus.recordCall({
      module: 'expo-image-picker',
      method: 'setCustomImageUpload',
      args: [name],
      status: 'ok',
      result: { fileName: name, width: asset.width, height: asset.height },
    });
    return { ok: true, asset: { ...asset } };
  }

  // ---- 4. Deep-Link URL Trigger with Inline Validation ----

  setDeepLinkInput(value: string): void {
    this.deepLinkInput = value;
    if (this.deepLinkError) {
      this.deepLinkError = null;
    }
    this.emit();
  }

  triggerDeepLink(
    rawUrl?: string
  ): { ok: true; url: string } | { ok: false; error: string } {
    const candidate = rawUrl !== undefined ? rawUrl : this.deepLinkInput;
    this.deepLinkInput = typeof candidate === 'string' ? candidate : '';

    const validation = validateDeepLinkUrl(this.deepLinkInput);
    if (!validation.valid) {
      this.deepLinkError = validation.error;
      this.emit();
      return { ok: false, error: validation.error };
    }

    this.deepLinkError = null;
    this.bus.triggerDeepLink(validation.normalizedUrl);
    return { ok: true, url: validation.normalizedUrl };
  }

  // ---- 5. Live Native Bridge Call Log ----

  getCallLog(): BridgeCallLogEntry[] {
    return this.bus.getCallLog();
  }

  clearCallLog(): void {
    this.bus.clearCallLog();
  }

  // ---- 6. Wave 2–3 Ecosystem Channel Controls ----

  setCameraFrame(frame: MockCameraFrame | null): void {
    this.selectedCameraFrameId = frame ? 'custom' : null;
    this.bus.setCameraFrame(frame);
  }

  setCameraFramePreset(
    sampleId: string
  ): { ok: true; frame: MockCameraFrame } | { ok: false; error: string } {
    const sample = MOCK_IMAGE_SAMPLES.find((s) => s.id === sampleId);
    if (!sample) {
      return { ok: false, error: `Unknown camera frame sample "${sampleId}".` };
    }
    const frame: MockCameraFrame = {
      uri: sample.asset.uri,
      width: sample.asset.width,
      height: sample.asset.height,
      facing: 'back',
      mimeType: sample.asset.mimeType,
      timestamp: Date.now(),
    };
    this.selectedCameraFrameId = sample.id;
    this.bus.setCameraFrame(frame);
    this.bus.recordCall({
      module: 'expo-camera',
      method: 'setMockCameraFrame',
      args: [sample.id],
      status: 'ok',
      result: { sampleId: sample.id, width: frame.width, height: frame.height },
    });
    return { ok: true, frame };
  }

  setMediaPlaybackState(
    kind: 'audio' | 'video',
    patch: Partial<MockMediaPlaybackState>
  ): MockMediaPlaybackState {
    return this.bus.setMediaPlaybackState(kind, patch);
  }

  triggerNotification(input: MockNotificationInput): MockNotificationPayload {
    this.notificationError = null;
    return this.bus.triggerMockNotification(input);
  }

  triggerMockPushNotification(
    title: string,
    body: string,
    data?: Record<string, unknown>
  ): { ok: true; notification: MockNotificationPayload } | { ok: false; error: string } {
    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    const cleanBody = typeof body === 'string' ? body.trim() : '';
    if (!cleanTitle && !cleanBody) {
      const error = 'Enter a notification title or body before triggering.';
      this.notificationError = error;
      this.emit();
      return { ok: false, error };
    }
    this.notificationError = null;
    const notification = this.bus.triggerMockNotification({
      title: cleanTitle || 'OpenPeach Notification',
      body: cleanBody,
      data,
    });
    return { ok: true, notification };
  }

  clearNotifications(): void {
    this.notificationError = null;
    this.bus.clearNotifications();
  }

  recordHaptic(kind: MockHapticEvent['kind'], style: string): MockHapticEvent {
    return this.bus.recordHapticEvent(kind, style);
  }

  clearHapticLog(): void {
    this.bus.clearHapticLog();
  }

  setClipboardText(text: string): void {
    this.bus.setClipboardText(text);
    this.bus.recordCall({
      module: 'expo-clipboard',
      method: 'setMockClipboard',
      args: [String(text)],
      status: 'ok',
    });
  }

  recordShare(input: MockShareInput): MockShareEntry {
    return this.bus.recordShare(input);
  }

  clearShareLog(): void {
    this.bus.clearShareLog();
  }

  setVirtualFsRoot(root: string): void {
    this.bus.setVirtualFsRoot(root);
  }

  getVirtualFiles(): Record<string, VirtualFileEntry> {
    return this.bus.getVirtualFiles();
  }

  setNetworkState(patch: Partial<MockNetworkState>): MockNetworkState {
    return this.bus.setNetworkState(patch);
  }

  setNetworkPreset(
    presetId: NetworkPresetId
  ): { ok: true; network: MockNetworkState } | { ok: false; error: string } {
    const preset = NETWORK_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      return { ok: false, error: `Unknown network preset "${presetId}".` };
    }
    const next = this.bus.setNetworkState(preset.state);
    this.bus.recordCall({
      module: '@react-native-community/netinfo',
      method: 'setMockNetworkPreset',
      args: [presetId],
      status: 'ok',
      result: next,
    });
    return { ok: true, network: next };
  }

  toggleNetworkOnline(): MockNetworkState {
    const current = this.bus.getNetworkState();
    const nextPreset: NetworkPresetId = current.isConnected ? 'offline' : 'wifi';
    const res = this.setNetworkPreset(nextPreset);
    return res.ok ? res.network : this.bus.getNetworkState();
  }

  setSensorReading(sensor: SensorType, reading: SensorReadingInput): SensorReading {
    const next = this.bus.setSensorReading(sensor, reading);
    this.bus.recordCall({
      module: 'expo-sensors',
      method: `setMockSensor:${sensor}`,
      args: [reading],
      status: 'ok',
      result: next,
    });
    return next;
  }

  applySensorPreset(
    presetId: SensorPresetId
  ):
    | { ok: true; accelerometer: SensorReading; gyroscope: SensorReading }
    | { ok: false; error: string } {
    const preset = SENSOR_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      return { ok: false, error: `Unknown sensor preset "${presetId}".` };
    }
    const accelerometer = this.bus.setSensorReading('accelerometer', preset.accelerometer);
    const gyroscope = this.bus.setSensorReading('gyroscope', preset.gyroscope);
    this.bus.recordCall({
      module: 'expo-sensors',
      method: 'applySensorPreset',
      args: [presetId],
      status: 'ok',
      result: { accelerometer, gyroscope },
    });
    return { ok: true, accelerometer, gyroscope };
  }

  setSensorUpdateInterval(sensor: SensorType, intervalMs: number): void {
    this.bus.setSensorUpdateInterval(sensor, intervalMs);
  }

  upsertBlePeripheral(peripheral: MockBlePeripheral): MockBlePeripheral {
    return this.bus.upsertBlePeripheral(peripheral);
  }

  addMockBlePeripheral(
    peripheral: Partial<MockBlePeripheral> & { id: string; services: string[] }
  ): MockBlePeripheral {
    const normalized: MockBlePeripheral = {
      id: peripheral.id,
      name: peripheral.name ?? peripheral.id,
      rssi: typeof peripheral.rssi === 'number' ? peripheral.rssi : -55,
      services: peripheral.services.map((s) => s.toUpperCase()),
      characteristics:
        peripheral.characteristics && peripheral.characteristics.length > 0
          ? peripheral.characteristics
          : [
              {
                uuid: '2A37',
                serviceUuid: peripheral.services[0]?.toUpperCase() ?? '180D',
                value: peripheral.notifyValue ?? null,
                isReadable: true,
                isNotifiable: true,
              },
            ],
      notifyValue: peripheral.notifyValue ?? null,
      connected: Boolean(peripheral.connected),
      advertising: peripheral.advertising !== false,
    };
    const stored = this.bus.upsertBlePeripheral(normalized);
    this.bus.recordCall({
      module: 'react-native-ble-plx',
      method: 'addMockBlePeripheral',
      args: [stored.id, stored.services],
      status: 'ok',
      result: { id: stored.id, rssi: stored.rssi, advertising: stored.advertising },
    });
    return stored;
  }

  toggleBlePeripheralAdvertising(id: string): MockBlePeripheral | null {
    const existing = this.bus.getBlePeripherals().find((p) => p.id === id);
    if (!existing) return null;
    const nextAdvertising = existing.advertising === false;
    return this.bus.upsertBlePeripheral({ ...existing, advertising: nextAdvertising });
  }

  setBlePeripheralRssi(id: string, rssi: number): MockBlePeripheral | null {
    const existing = this.bus.getBlePeripherals().find((p) => p.id === id);
    if (!existing) return null;
    return this.bus.upsertBlePeripheral({ ...existing, rssi: Math.round(rssi) });
  }

  setBlePeripheralConnected(id: string, connected: boolean): MockBlePeripheral | null {
    const existing = this.bus.getBlePeripherals().find((p) => p.id === id);
    if (!existing) return null;
    const updated = this.bus.upsertBlePeripheral({ ...existing, connected });
    this.bus.recordCall({
      module: 'react-native-ble-plx',
      method: connected ? 'connectMockBlePeripheral' : 'disconnectMockBlePeripheral',
      args: [id],
      status: 'ok',
      result: { id, connected },
    });
    return updated;
  }

  removeBlePeripheral(id: string): boolean {
    return this.bus.removeBlePeripheral(id);
  }

  emitBleNotification(
    peripheralId: string,
    notifyValue: string | null,
    characteristicUuid?: string
  ): void {
    this.bus.emitBleNotification(peripheralId, notifyValue, characteristicUuid);
    this.bus.recordCall({
      module: 'react-native-ble-plx',
      method: 'emitBleNotification',
      args: [peripheralId, characteristicUuid ?? 'default', notifyValue],
      status: 'ok',
    });
  }

  dispose(): void {
    this.unsubBusState();
    this.listeners.clear();
  }
}

export function createMockPanelController(bus: MockBridgeBus = mockBridgeBus): MockPanelController {
  return new MockPanelController(bus);
}
