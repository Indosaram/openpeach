/**
 * @openpeach/react-native — 10 High-Frequency Expo / RN SDK Bridges (`expo-extended.ts`)
 *
 * Browser-safe (zero Node/Bun-only imports), MockBridgeBus-wired implementations of:
 *   1. `expo-camera` (`CameraView`, `useCameraPermissions`, `takePictureAsync`)
 *   2. `expo-av` & `expo-audio` (`Audio.Sound`, `Video`, `useAudioPlayer`, playback state machine)
 *   3. `expo-notifications` (`requestPermissionsAsync`, `scheduleNotificationAsync`, listeners)
 *   4. `expo-haptics` (`impactAsync`, `notificationAsync`, `selectionAsync`)
 *   5. `expo-clipboard` (`setStringAsync`, `getStringAsync`, `hasStringAsync`)
 *   6. `expo-sharing` (`isAvailableAsync`, `shareAsync`)
 *   7. `expo-file-system` (strictly `previewId`-isolated virtual FS; never touches host disk)
 *   8. `expo-constants` (`expoConfig`, `manifest2`, `appOwnership`, `deviceName`, `statusBarHeight`, `systemFonts`)
 *   9. `expo-device` (`isDevice`, `brand`, `manufacturer`, `modelName`, `osName`, `osVersion`, `deviceType`)
 *  10. `@react-native-community/netinfo` (`fetch`, `addEventListener`, `useNetInfo`)
 */

import React from 'react';
import {
  PermissionStatus,
  buildPermissionResponse,
  createPermissionError,
  mockBridgeBus,
  type MockCameraFrame,
  type MockNetworkState,
  type MockNotificationPayload,
  type NetworkConnectionType,
  type PermissionResponse,
} from '../runtime/mock-bus.ts';
import {
  resolveDevicePreset,
  type DeviceFormFactor,
  type DeviceOS,
  type DevicePreset,
} from '../../../core/src/device-presets.ts';

// ============================================================================
// Shared Preview-ID & Error Helpers (100% Browser-Safe)
// ============================================================================

let activePreviewId = 'default';

export function getExtendedBridgePreviewId(): string {
  return activePreviewId;
}

export function setExtendedBridgePreviewId(previewId: string): void {
  const normalized = String(previewId ?? '').trim() || 'default';
  activePreviewId = normalized;
  mockBridgeBus.setVirtualFsRoot(`file:///openpeach-vfs/${normalized}/`);
  const existingClip = previewClipboards.get(normalized) ?? '';
  mockBridgeBus.setClipboardText(existingClip);
}

function createExpoError(message: string, code: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function isInsideReactRender(): boolean {
  const internals =
    (React as unknown as Record<string, any>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE ??
    (React as unknown as Record<string, any>).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  if (!internals) return false;
  return Boolean(internals.H ?? internals.ReactCurrentDispatcher?.current);
}

const DEFAULT_CAMERA_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK3cAAAAASUVORK5CYII=';

// ============================================================================
// 1. expo-camera
// ============================================================================

export type CameraFacing = 'front' | 'back';

export interface CameraPictureOptions {
  quality?: number;
  base64?: boolean;
  exif?: boolean;
  skipProcessing?: boolean;
}

export interface CameraCapturedPicture {
  uri: string;
  width: number;
  height: number;
  base64?: string;
  exif?: Record<string, unknown>;
}

export interface CameraViewProps {
  key?: string;
  testID?: string;
  facing?: CameraFacing;
  style?: Record<string, unknown> | Array<Record<string, unknown> | null | undefined | false>;
  onCameraReady?: () => void;
  children?: React.ReactNode;
}

export interface CameraViewRef {
  takePictureAsync: (options?: CameraPictureOptions) => Promise<CameraCapturedPicture>;
}

export async function getCameraPermissionsAsync(): Promise<PermissionResponse> {
  const status = mockBridgeBus.getPermission('camera');
  const response = buildPermissionResponse(status);
  mockBridgeBus.recordCall({
    module: 'expo-camera',
    method: 'getCameraPermissionsAsync',
    status: 'ok',
    result: response,
  });
  return response;
}

export async function requestCameraPermissionsAsync(): Promise<PermissionResponse> {
  let status = mockBridgeBus.getPermission('camera');
  if (status === PermissionStatus.UNDETERMINED) {
    status = PermissionStatus.GRANTED;
    mockBridgeBus.setPermission('camera', status);
  }
  const response = buildPermissionResponse(status);
  mockBridgeBus.recordCall({
    module: 'expo-camera',
    method: 'requestCameraPermissionsAsync',
    status: 'ok',
    result: response,
  });
  return response;
}

export async function takePictureAsync(
  options: CameraPictureOptions = {}
): Promise<CameraCapturedPicture> {
  const perm = mockBridgeBus.getPermission('camera');
  if (perm === PermissionStatus.DENIED) {
    const err = createPermissionError(
      'Camera permission denied. Grant camera permission in the Mock Control Panel to capture photos.',
      'ERR_CAMERA_PERMISSION_DENIED'
    );
    mockBridgeBus.recordCall({
      module: 'expo-camera',
      method: 'takePictureAsync',
      args: [options],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  const mockFrame: MockCameraFrame | null = mockBridgeBus.getCameraFrame();
  const base64Value = options.base64
    ? mockFrame?.base64 ?? DEFAULT_CAMERA_BASE64
    : undefined;
  const picture: CameraCapturedPicture = {
    uri: mockFrame?.uri ?? `data:image/png;base64,${DEFAULT_CAMERA_BASE64}`,
    width: mockFrame?.width ?? 1080,
    height: mockFrame?.height ?? 1920,
    ...(base64Value !== undefined ? { base64: base64Value } : {}),
    ...(options.exif
      ? {
          exif: {
            Make: resolveDevicePreset().manufacturer,
            Model: `${resolveDevicePreset().modelName} (OpenPeach)`,
          },
        }
      : {}),
  };

  mockBridgeBus.recordCall({
    module: 'expo-camera',
    method: 'takePictureAsync',
    args: [options],
    status: 'ok',
    result: { uri: picture.uri, width: picture.width, height: picture.height },
  });
  return picture;
}

export function useCameraPermissions(): [
  PermissionResponse,
  () => Promise<PermissionResponse>,
  () => Promise<PermissionResponse>,
] {
  const statusRef = React.useRef<PermissionResponse>(
    buildPermissionResponse(mockBridgeBus.getPermission('camera'))
  );

  const subscribe = React.useCallback(
    (onStoreChange: () => void) => mockBridgeBus.subscribe(onStoreChange),
    []
  );

  const getSnapshot = React.useCallback(() => {
    const current = mockBridgeBus.getPermission('camera');
    if (statusRef.current.status !== current) {
      statusRef.current = buildPermissionResponse(current);
    }
    return statusRef.current;
  }, []);

  const permission = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return [permission, requestCameraPermissionsAsync, getCameraPermissionsAsync];
}

const CameraViewInner = React.forwardRef<CameraViewRef, CameraViewProps>(
  function CameraViewComponent(props, ref) {
    const { facing = 'back', testID = 'expo-camera-view', style, onCameraReady, children } = props;
    const frame = mockBridgeBus.getCameraFrame();

    React.useImperativeHandle(
      ref,
      () => ({
        takePictureAsync: (options?: CameraPictureOptions) => takePictureAsync(options),
      }),
      []
    );

    React.useEffect(() => {
      onCameraReady?.();
    }, [onCameraReady]);

    return React.createElement(
      'View',
      {
        testID,
        accessibilityRole: 'image',
        accessibilityLabel: `Camera preview (${facing})`,
        cameraFacing: facing,
        imagePath: frame?.uri,
        style: [{ backgroundColor: '#111827', overflow: 'hidden' }, style],
      },
      frame?.uri
        ? React.createElement('Image', {
            testID: `${testID}-frame`,
            imagePath: frame.uri,
            contentMode: 'cover',
            style: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
          })
        : null,
      children
    );
  }
);

export const CameraView = Object.assign(CameraViewInner, {
  takePictureAsync,
  getCameraPermissionsAsync,
  requestCameraPermissionsAsync,
});

export const CameraType = {
  front: 'front' as CameraFacing,
  back: 'back' as CameraFacing,
};

export const ExpoCamera = {
  CameraView,
  CameraType,
  PermissionStatus,
  useCameraPermissions,
  getCameraPermissionsAsync,
  requestCameraPermissionsAsync,
  takePictureAsync,
};

// ============================================================================
// 2. expo-av & expo-audio
// ============================================================================

export type AVPlaybackSource = string | number | { uri: string; headers?: Record<string, string> };

export interface AVPlaybackStatus {
  isLoaded: boolean;
  uri?: string;
  isPlaying: boolean;
  positionMillis: number;
  durationMillis: number;
  volume: number;
  isMuted: boolean;
  rate: number;
  isLooping: boolean;
  didJustFinish: boolean;
  error?: string;
}

export interface AVPlaybackStatusToSet {
  shouldPlay?: boolean;
  positionMillis?: number;
  volume?: number;
  isMuted?: boolean;
  rate?: number;
  isLooping?: boolean;
  durationMillis?: number;
}

export type PlaybackStatusListener = (status: AVPlaybackStatus) => void;

function resolveMediaUri(source: AVPlaybackSource | null | undefined): string {
  if (typeof source === 'string') return source;
  if (typeof source === 'number') return `asset://${source}`;
  if (source && typeof source === 'object' && typeof source.uri === 'string') {
    return source.uri;
  }
  return '';
}

export class AudioSound {
  private status: AVPlaybackStatus = {
    isLoaded: false,
    isPlaying: false,
    positionMillis: 0,
    durationMillis: 0,
    volume: 1,
    isMuted: false,
    rate: 1,
    isLooping: false,
    didJustFinish: false,
  };
  private statusListener: PlaybackStatusListener | null = null;
  private readonly channel: 'audio' | 'video';

  constructor(channel: 'audio' | 'video' = 'audio') {
    this.channel = channel;
  }

  static async createAsync(
    source: AVPlaybackSource,
    initialStatus: AVPlaybackStatusToSet = {},
    onPlaybackStatusUpdate?: PlaybackStatusListener
  ): Promise<{ sound: AudioSound; status: AVPlaybackStatus }> {
    const sound = new AudioSound('audio');
    if (onPlaybackStatusUpdate) {
      sound.setOnPlaybackStatusUpdate(onPlaybackStatusUpdate);
    }
    const status = await sound.loadAsync(source, initialStatus);
    return { sound, status };
  }

  setOnPlaybackStatusUpdate(listener: PlaybackStatusListener | null): void {
    this.statusListener = listener;
    if (listener) {
      listener({ ...this.status });
    }
  }

  private syncAndEmit(method: string, args?: unknown[]): AVPlaybackStatus {
    mockBridgeBus.setMediaPlaybackState(this.channel, {
      uri: this.status.uri ?? null,
      isLoaded: this.status.isLoaded,
      isPlaying: this.status.isPlaying,
      positionMs: this.status.positionMillis,
      durationMs: this.status.durationMillis,
      volume: this.status.volume,
      isMuted: this.status.isMuted,
      rate: this.status.rate,
      isLooping: this.status.isLooping,
    });
    mockBridgeBus.recordCall({
      module: this.channel === 'audio' ? 'expo-av' : 'expo-video',
      method,
      args,
      status: 'ok',
      result: { ...this.status },
    });
    const snap = { ...this.status };
    this.statusListener?.(snap);
    return snap;
  }

  async loadAsync(
    source: AVPlaybackSource,
    initialStatus: AVPlaybackStatusToSet = {}
  ): Promise<AVPlaybackStatus> {
    const uri = resolveMediaUri(source);
    if (!uri) {
      const err = createExpoError('Cannot load media: missing source URI.', 'ERR_AV_INVALID_SOURCE');
      mockBridgeBus.recordCall({
        module: 'expo-av',
        method: 'loadAsync',
        args: [source],
        status: 'error',
        error: err.message,
      });
      throw err;
    }

    this.status = {
      isLoaded: true,
      uri,
      isPlaying: Boolean(initialStatus.shouldPlay),
      positionMillis: Math.max(0, initialStatus.positionMillis ?? 0),
      durationMillis: Math.max(0, initialStatus.durationMillis ?? 30_000),
      volume: initialStatus.volume !== undefined ? Math.max(0, Math.min(1, initialStatus.volume)) : 1,
      isMuted: Boolean(initialStatus.isMuted),
      rate: initialStatus.rate !== undefined && initialStatus.rate > 0 ? initialStatus.rate : 1,
      isLooping: Boolean(initialStatus.isLooping),
      didJustFinish: false,
    };
    return this.syncAndEmit('loadAsync', [{ uri }]);
  }

  async unloadAsync(): Promise<AVPlaybackStatus> {
    this.status = {
      isLoaded: false,
      uri: undefined,
      isPlaying: false,
      positionMillis: 0,
      durationMillis: 0,
      volume: this.status.volume,
      isMuted: this.status.isMuted,
      rate: 1,
      isLooping: false,
      didJustFinish: false,
    };
    return this.syncAndEmit('unloadAsync');
  }

  async playAsync(): Promise<AVPlaybackStatus> {
    if (!this.status.isLoaded) {
      throw createExpoError('Cannot play sound before loadAsync().', 'ERR_AV_NOT_LOADED');
    }
    this.status = { ...this.status, isPlaying: true, didJustFinish: false };
    return this.syncAndEmit('playAsync');
  }

  async pauseAsync(): Promise<AVPlaybackStatus> {
    if (!this.status.isLoaded) {
      throw createExpoError('Cannot pause sound before loadAsync().', 'ERR_AV_NOT_LOADED');
    }
    this.status = { ...this.status, isPlaying: false };
    return this.syncAndEmit('pauseAsync');
  }

  async stopAsync(): Promise<AVPlaybackStatus> {
    if (!this.status.isLoaded) {
      throw createExpoError('Cannot stop sound before loadAsync().', 'ERR_AV_NOT_LOADED');
    }
    this.status = { ...this.status, isPlaying: false, positionMillis: 0 };
    return this.syncAndEmit('stopAsync');
  }

  async setPositionAsync(positionMillis: number): Promise<AVPlaybackStatus> {
    if (!this.status.isLoaded) {
      throw createExpoError('Cannot seek before loadAsync().', 'ERR_AV_NOT_LOADED');
    }
    const clamped = Math.max(
      0,
      this.status.durationMillis > 0
        ? Math.min(positionMillis, this.status.durationMillis)
        : positionMillis
    );
    const didJustFinish =
      this.status.durationMillis > 0 && clamped >= this.status.durationMillis && !this.status.isLooping;
    this.status = {
      ...this.status,
      positionMillis: clamped,
      isPlaying: didJustFinish ? false : this.status.isPlaying,
      didJustFinish,
    };
    return this.syncAndEmit('setPositionAsync', [clamped]);
  }

  async setVolumeAsync(volume: number): Promise<AVPlaybackStatus> {
    this.status = { ...this.status, volume: Math.max(0, Math.min(1, volume)) };
    return this.syncAndEmit('setVolumeAsync', [this.status.volume]);
  }

  async setIsMutedAsync(isMuted: boolean): Promise<AVPlaybackStatus> {
    this.status = { ...this.status, isMuted: Boolean(isMuted) };
    return this.syncAndEmit('setIsMutedAsync', [this.status.isMuted]);
  }

  async setRateAsync(rate: number): Promise<AVPlaybackStatus> {
    if (!Number.isFinite(rate) || rate <= 0) {
      throw createExpoError('Playback rate must be a positive number.', 'ERR_AV_INVALID_RATE');
    }
    this.status = { ...this.status, rate };
    return this.syncAndEmit('setRateAsync', [rate]);
  }

  async setIsLoopingAsync(isLooping: boolean): Promise<AVPlaybackStatus> {
    this.status = { ...this.status, isLooping: Boolean(isLooping) };
    return this.syncAndEmit('setIsLoopingAsync', [this.status.isLooping]);
  }

  async getStatusAsync(): Promise<AVPlaybackStatus> {
    return { ...this.status };
  }
}

export const Audio = {
  Sound: AudioSound,
  async setAudioModeAsync(mode: Record<string, unknown>): Promise<void> {
    mockBridgeBus.recordCall({
      module: 'expo-av',
      method: 'setAudioModeAsync',
      args: [mode],
      status: 'ok',
    });
  },
  async getPermissionsAsync(): Promise<PermissionResponse> {
    return buildPermissionResponse(mockBridgeBus.getPermission('microphone'));
  },
  async requestPermissionsAsync(): Promise<PermissionResponse> {
    let status = mockBridgeBus.getPermission('microphone');
    if (status === PermissionStatus.UNDETERMINED) {
      status = PermissionStatus.GRANTED;
      mockBridgeBus.setPermission('microphone', status);
    }
    return buildPermissionResponse(status);
  },
};

export const ResizeMode = {
  CONTAIN: 'contain',
  COVER: 'cover',
  STRETCH: 'stretch',
} as const;

export interface VideoProps {
  key?: string;
  testID?: string;
  source?: AVPlaybackSource;
  shouldPlay?: boolean;
  isLooping?: boolean;
  isMuted?: boolean;
  volume?: number;
  rate?: number;
  useNativeControls?: boolean;
  resizeMode?: 'contain' | 'cover' | 'stretch';
  onPlaybackStatusUpdate?: PlaybackStatusListener;
  style?: Record<string, unknown> | Array<Record<string, unknown> | null | undefined | false>;
}

export interface VideoRef {
  loadAsync: (source: AVPlaybackSource, initialStatus?: AVPlaybackStatusToSet) => Promise<AVPlaybackStatus>;
  unloadAsync: () => Promise<AVPlaybackStatus>;
  playAsync: () => Promise<AVPlaybackStatus>;
  pauseAsync: () => Promise<AVPlaybackStatus>;
  stopAsync: () => Promise<AVPlaybackStatus>;
  setPositionAsync: (positionMillis: number) => Promise<AVPlaybackStatus>;
  getStatusAsync: () => Promise<AVPlaybackStatus>;
}

export const Video = React.forwardRef<VideoRef, VideoProps>(function VideoComponent(props, ref) {
  const {
    testID = 'expo-av-video',
    source,
    shouldPlay = false,
    isLooping = false,
    isMuted = false,
    volume = 1,
    rate = 1,
    useNativeControls = false,
    resizeMode = 'contain',
    onPlaybackStatusUpdate,
    style,
  } = props;

  const controllerRef = React.useRef<AudioSound | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new AudioSound('video');
  }

  React.useImperativeHandle(
    ref,
    () => ({
      loadAsync: (src, init) => controllerRef.current!.loadAsync(src, init),
      unloadAsync: () => controllerRef.current!.unloadAsync(),
      playAsync: () => controllerRef.current!.playAsync(),
      pauseAsync: () => controllerRef.current!.pauseAsync(),
      stopAsync: () => controllerRef.current!.stopAsync(),
      setPositionAsync: (pos) => controllerRef.current!.setPositionAsync(pos),
      getStatusAsync: () => controllerRef.current!.getStatusAsync(),
    }),
    []
  );

  React.useEffect(() => {
    const ctrl = controllerRef.current!;
    ctrl.setOnPlaybackStatusUpdate(onPlaybackStatusUpdate ?? null);
    if (source) {
      void ctrl.loadAsync(source, { shouldPlay, isLooping, isMuted, volume, rate });
    }
    return () => {
      ctrl.setOnPlaybackStatusUpdate(null);
    };
  }, [source, shouldPlay, isLooping, isMuted, volume, rate, onPlaybackStatusUpdate]);

  const uri = resolveMediaUri(source);
  return React.createElement(
    'View',
    {
      testID,
      accessibilityRole: 'video',
      accessibilityLabel: uri ? `Video: ${uri}` : 'Video surface',
      videoSurface: true,
      videoUri: uri || undefined,
      resizeMode,
      useNativeControls,
      style: [{ backgroundColor: '#09090b', overflow: 'hidden' }, style],
    },
    useNativeControls
      ? React.createElement(
          'View',
          {
            testID: `${testID}-chrome`,
            style: {
              position: 'absolute',
              left: 8,
              right: 8,
              bottom: 8,
              height: 28,
              borderRadius: 6,
              backgroundColor: 'rgba(15, 23, 42, 0.75)',
            },
          },
          React.createElement('Text', { style: { color: '#f8fafc', fontSize: 11 } }, shouldPlay ? '▶ Playing' : '❚❚ Paused')
        )
      : null
  );
});

export interface ExpoAudioPlayer {
  readonly playing: boolean;
  readonly currentTime: number;
  readonly duration: number;
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => Promise<void>;
  replace: (source: AVPlaybackSource) => void;
  remove: () => void;
  getStatusAsync: () => Promise<AVPlaybackStatus>;
}

export function createAudioPlayer(source?: AVPlaybackSource): ExpoAudioPlayer {
  const sound = new AudioSound('audio');
  let latest: AVPlaybackStatus = {
    isLoaded: false,
    isPlaying: false,
    positionMillis: 0,
    durationMillis: 0,
    volume: 1,
    isMuted: false,
    rate: 1,
    isLooping: false,
    didJustFinish: false,
  };
  sound.setOnPlaybackStatusUpdate((s) => {
    latest = s;
  });
  if (source) {
    void sound.loadAsync(source);
  }
  return {
    get playing() {
      return latest.isPlaying;
    },
    get currentTime() {
      return latest.positionMillis / 1000;
    },
    get duration() {
      return latest.durationMillis / 1000;
    },
    play() {
      void sound.playAsync();
    },
    pause() {
      void sound.pauseAsync();
    },
    async seekTo(seconds: number) {
      await sound.setPositionAsync(seconds * 1000);
    },
    replace(nextSource: AVPlaybackSource) {
      void sound.loadAsync(nextSource);
    },
    remove() {
      void sound.unloadAsync();
    },
    getStatusAsync() {
      return sound.getStatusAsync();
    },
  };
}

export function useAudioPlayer(source?: AVPlaybackSource): ExpoAudioPlayer {
  const playerRef = React.useRef<ExpoAudioPlayer | null>(null);
  if (!playerRef.current) {
    playerRef.current = createAudioPlayer(source);
  }
  React.useEffect(() => {
    return () => {
      playerRef.current?.remove();
    };
  }, []);
  return playerRef.current;
}

export const ExpoAV = {
  Audio,
  Video,
  ResizeMode,
};

export const ExpoAudio = {
  Audio,
  useAudioPlayer,
  createAudioPlayer,
  getPermissionsAsync: Audio.getPermissionsAsync,
  requestPermissionsAsync: Audio.requestPermissionsAsync,
};

// ============================================================================
// 3. expo-notifications
// ============================================================================

export interface NotificationContentInput {
  title?: string;
  subtitle?: string;
  body?: string;
  data?: Record<string, unknown>;
  badge?: number;
  sound?: string | boolean;
  categoryIdentifier?: string;
}

export interface NotificationRequestInput {
  identifier?: string;
  content: NotificationContentInput;
  trigger?: null | { seconds?: number; repeats?: boolean; channelId?: string } | Record<string, unknown>;
}

export interface ExpoNotification {
  date: number;
  request: {
    identifier: string;
    content: NotificationContentInput;
    trigger: unknown;
  };
}

export interface ExpoNotificationResponse {
  actionIdentifier: string;
  notification: ExpoNotification;
  userText?: string;
}

export interface NotificationSubscription {
  remove: () => void;
}

export type NotificationReceivedListener = (notification: ExpoNotification) => void;
export type NotificationResponseListener = (response: ExpoNotificationResponse) => void;

export const DEFAULT_ACTION_IDENTIFIER = 'expo.modules.notifications.actions.DEFAULT';

const notificationResponseListeners = new Set<NotificationResponseListener>();
const scheduledNotifications = new Map<string, ExpoNotification>();
let activeNotificationHandler: ((notification: ExpoNotification) => Promise<Record<string, boolean>>) | null =
  null;

function toExpoNotification(payload: MockNotificationPayload, trigger: unknown = null): ExpoNotification {
  return {
    date: payload.timestamp,
    request: {
      identifier: payload.id,
      content: {
        title: payload.title,
        body: payload.body,
        subtitle: payload.subtitle,
        data: payload.data ? { ...payload.data } : undefined,
        badge: payload.badge,
        sound: payload.sound,
        categoryIdentifier: payload.categoryIdentifier,
      },
      trigger,
    },
  };
}

export function setNotificationHandler(
  handler: {
    handleNotification: (notification: ExpoNotification) => Promise<Record<string, boolean>>;
  } | null
): void {
  activeNotificationHandler = handler?.handleNotification ?? null;
}

export async function getNotificationPermissionsAsync(): Promise<PermissionResponse> {
  const status = mockBridgeBus.getPermission('notifications');
  const response = buildPermissionResponse(status);
  mockBridgeBus.recordCall({
    module: 'expo-notifications',
    method: 'getPermissionsAsync',
    status: 'ok',
    result: response,
  });
  return response;
}

export async function requestNotificationPermissionsAsync(): Promise<PermissionResponse> {
  let status = mockBridgeBus.getPermission('notifications');
  if (status === PermissionStatus.UNDETERMINED) {
    status = PermissionStatus.GRANTED;
    mockBridgeBus.setPermission('notifications', status);
  }
  const response = buildPermissionResponse(status);
  mockBridgeBus.recordCall({
    module: 'expo-notifications',
    method: 'requestPermissionsAsync',
    status: 'ok',
    result: response,
  });
  return response;
}

export async function scheduleNotificationAsync(
  request: NotificationRequestInput
): Promise<string> {
  const perm = mockBridgeBus.getPermission('notifications');
  if (perm === PermissionStatus.DENIED) {
    const err = createPermissionError(
      'Notification permission denied. Grant notifications permission in the Mock Control Panel.',
      'ERR_NOTIFICATIONS_PERMISSION_DENIED'
    );
    mockBridgeBus.recordCall({
      module: 'expo-notifications',
      method: 'scheduleNotificationAsync',
      args: [request],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  const content = request?.content ?? {};
  const payload = mockBridgeBus.triggerMockNotification({
    id: request?.identifier,
    title: content.title ?? '',
    body: content.body ?? '',
    subtitle: content.subtitle,
    data: content.data,
    badge: content.badge,
    sound: content.sound,
    categoryIdentifier: content.categoryIdentifier,
  });

  const expoNotif = toExpoNotification(payload, request?.trigger ?? null);
  scheduledNotifications.set(payload.id, expoNotif);
  if (activeNotificationHandler) {
    void activeNotificationHandler(expoNotif);
  }
  return payload.id;
}

export async function cancelScheduledNotificationAsync(identifier: string): Promise<void> {
  scheduledNotifications.delete(identifier);
  mockBridgeBus.recordCall({
    module: 'expo-notifications',
    method: 'cancelScheduledNotificationAsync',
    args: [identifier],
    status: 'ok',
  });
}

export async function cancelAllScheduledNotificationsAsync(): Promise<void> {
  scheduledNotifications.clear();
  mockBridgeBus.recordCall({
    module: 'expo-notifications',
    method: 'cancelAllScheduledNotificationsAsync',
    status: 'ok',
  });
}

export async function getAllScheduledNotificationsAsync(): Promise<ExpoNotification['request'][]> {
  return Array.from(scheduledNotifications.values()).map((n) => n.request);
}

export function addNotificationReceivedListener(
  listener: NotificationReceivedListener
): NotificationSubscription {
  const unsub = mockBridgeBus.addNotificationListener((payload) => {
    listener(toExpoNotification(payload));
  });
  return { remove: unsub };
}

export function addNotificationResponseReceivedListener(
  listener: NotificationResponseListener
): NotificationSubscription {
  notificationResponseListeners.add(listener);
  return {
    remove() {
      notificationResponseListeners.delete(listener);
    },
  };
}

export function triggerMockNotificationResponse(
  payload: MockNotificationPayload,
  actionIdentifier: string = DEFAULT_ACTION_IDENTIFIER,
  userText?: string
): ExpoNotificationResponse {
  const response: ExpoNotificationResponse = {
    actionIdentifier,
    notification: toExpoNotification(payload),
    ...(userText !== undefined ? { userText } : {}),
  };
  mockBridgeBus.recordCall({
    module: 'expo-notifications',
    method: 'triggerMockNotificationResponse',
    args: [{ id: payload.id, actionIdentifier }],
    status: 'ok',
  });
  for (const listener of Array.from(notificationResponseListeners)) {
    listener(response);
  }
  return response;
}

export const ExpoNotifications = {
  PermissionStatus,
  DEFAULT_ACTION_IDENTIFIER,
  setNotificationHandler,
  getPermissionsAsync: getNotificationPermissionsAsync,
  requestPermissionsAsync: requestNotificationPermissionsAsync,
  scheduleNotificationAsync,
  cancelScheduledNotificationAsync,
  cancelAllScheduledNotificationsAsync,
  getAllScheduledNotificationsAsync,
  addNotificationReceivedListener,
  addNotificationResponseReceivedListener,
  triggerMockNotificationResponse,
};

// ============================================================================
// 4. expo-haptics
// ============================================================================

export const ImpactFeedbackStyle = {
  Light: 'light',
  Medium: 'medium',
  Heavy: 'heavy',
  Soft: 'soft',
  Rigid: 'rigid',
} as const;

export type ImpactFeedbackStyleValue =
  (typeof ImpactFeedbackStyle)[keyof typeof ImpactFeedbackStyle];

export const NotificationFeedbackType = {
  Success: 'success',
  Warning: 'warning',
  Error: 'error',
} as const;

export type NotificationFeedbackTypeValue =
  (typeof NotificationFeedbackType)[keyof typeof NotificationFeedbackType];

function tryBrowserVibrate(pattern: number | number[]): void {
  try {
    const nav = globalThis.navigator as (Navigator & { vibrate?: (p: number | number[]) => boolean }) | undefined;
    if (nav && typeof nav.vibrate === 'function') {
      nav.vibrate(pattern);
    }
  } catch {
    // Ignore vibration errors in restricted environments
  }
}

export async function impactAsync(
  style: ImpactFeedbackStyleValue | string = ImpactFeedbackStyle.Medium
): Promise<void> {
  const normalized = String(style);
  mockBridgeBus.recordHapticEvent('impact', normalized);
  mockBridgeBus.recordCall({
    module: 'expo-haptics',
    method: 'impactAsync',
    args: [normalized],
    status: 'ok',
  });
  const ms = normalized === 'heavy' ? 28 : normalized === 'light' || normalized === 'soft' ? 10 : 18;
  tryBrowserVibrate(ms);
}

export async function notificationAsync(
  type: NotificationFeedbackTypeValue | string = NotificationFeedbackType.Success
): Promise<void> {
  const normalized = String(type);
  mockBridgeBus.recordHapticEvent('notification', normalized);
  mockBridgeBus.recordCall({
    module: 'expo-haptics',
    method: 'notificationAsync',
    args: [normalized],
    status: 'ok',
  });
  tryBrowserVibrate(normalized === 'error' ? [20, 40, 20, 40, 30] : [15, 30, 15]);
}

export async function selectionAsync(): Promise<void> {
  mockBridgeBus.recordHapticEvent('selection', 'selection');
  mockBridgeBus.recordCall({
    module: 'expo-haptics',
    method: 'selectionAsync',
    status: 'ok',
  });
  tryBrowserVibrate(8);
}

export const ExpoHaptics = {
  ImpactFeedbackStyle,
  NotificationFeedbackType,
  impactAsync,
  notificationAsync,
  selectionAsync,
};

// ============================================================================
// 5. expo-clipboard (MockBridgeBus + previewId-isolated state)
// ============================================================================

const previewClipboards = new Map<string, string>();
const clipboardListeners = new Set<(event: { content: string }) => void>();

export async function setStringAsync(text: string): Promise<boolean> {
  const value = String(text);
  previewClipboards.set(activePreviewId, value);
  mockBridgeBus.setClipboardText(value);
  mockBridgeBus.recordCall({
    module: 'expo-clipboard',
    method: 'setStringAsync',
    args: [value],
    status: 'ok',
    result: true,
  });
  for (const listener of Array.from(clipboardListeners)) {
    listener({ content: value });
  }
  return true;
}

export async function getStringAsync(): Promise<string> {
  // Mock Panel edits write directly to mockBridgeBus.setClipboardText(),
  // so prefer the live bus value and keep the previewId map synchronized.
  const busValue = mockBridgeBus.getClipboardText();
  previewClipboards.set(activePreviewId, busValue);
  mockBridgeBus.recordCall({
    module: 'expo-clipboard',
    method: 'getStringAsync',
    status: 'ok',
    result: busValue,
  });
  return busValue;
}

export async function hasStringAsync(): Promise<boolean> {
  const busValue = mockBridgeBus.getClipboardText();
  const hasContent = busValue.length > 0;
  mockBridgeBus.recordCall({
    module: 'expo-clipboard',
    method: 'hasStringAsync',
    status: 'ok',
    result: hasContent,
  });
  return hasContent;
}

export function addClipboardListener(
  listener: (event: { content: string }) => void
): { remove: () => void } {
  clipboardListeners.add(listener);
  return {
    remove() {
      clipboardListeners.delete(listener);
    },
  };
}

export const ExpoClipboard = {
  setStringAsync,
  getStringAsync,
  hasStringAsync,
  addClipboardListener,
};

// ============================================================================
// 6. expo-sharing
// ============================================================================

export interface SharingOptions {
  mimeType?: string;
  dialogTitle?: string;
  UTI?: string;
}

export async function isAvailableAsync(): Promise<boolean> {
  mockBridgeBus.recordCall({
    module: 'expo-sharing',
    method: 'isAvailableAsync',
    status: 'ok',
    result: true,
  });
  return true;
}

export async function shareAsync(url: string, options: SharingOptions = {}): Promise<void> {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) {
    const err = createExpoError(
      'expo-sharing: shareAsync requires a non-empty file URI or URL.',
      'ERR_SHARING_INVALID_URL'
    );
    mockBridgeBus.recordCall({
      module: 'expo-sharing',
      method: 'shareAsync',
      args: [url, options],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  const entry = mockBridgeBus.recordShare({
    url: trimmed,
    title: options.dialogTitle ?? 'Share',
    dialogTitle: options.dialogTitle,
    message: options.mimeType ? `MIME: ${options.mimeType}` : undefined,
  });
  mockBridgeBus.recordCall({
    module: 'expo-sharing',
    method: 'shareAsync',
    args: [trimmed, options],
    status: 'ok',
    result: entry,
  });
}

export const ExpoSharing = {
  isAvailableAsync,
  shareAsync,
};

// ============================================================================
// 7. expo-file-system (Strictly Virtualized per previewId — Zero Host Disk I/O)
// ============================================================================

export const EncodingType = {
  UTF8: 'utf8',
  Base64: 'base64',
} as const;

export type FileSystemEncodingType = (typeof EncodingType)[keyof typeof EncodingType];

export interface FileInfo {
  exists: boolean;
  uri: string;
  size?: number;
  isDirectory: boolean;
  modificationTime?: number;
}

interface VirtualFsNode {
  kind: 'file' | 'directory';
  uri: string;
  content: string;
  encoding: 'utf8' | 'base64';
  size: number;
  modificationTime: number;
}

const previewVirtualFs = new Map<string, Map<string, VirtualFsNode>>();

function getVirtualFsRootForPreview(previewId: string): string {
  return `file:///openpeach-vfs/${previewId}/`;
}

function getPreviewFsStore(previewId: string = activePreviewId): Map<string, VirtualFsNode> {
  let store = previewVirtualFs.get(previewId);
  if (!store) {
    store = new Map<string, VirtualFsNode>();
    const root = getVirtualFsRootForPreview(previewId);
    const now = Date.now();
    for (const dir of [root, `${root}documents/`, `${root}cache/`]) {
      store.set(dir, {
        kind: 'directory',
        uri: dir,
        content: '',
        encoding: 'utf8',
        size: 0,
        modificationTime: now,
      });
    }
    previewVirtualFs.set(previewId, store);
  }
  return store;
}

function normalizeVirtualUri(rawUri: string, isDirectory = false): string {
  if (typeof rawUri !== 'string' || !rawUri.trim()) {
    throw createExpoError(
      'expo-file-system: URI must be a non-empty string.',
      'ERR_FILESYSTEM_INVALID_PATH'
    );
  }
  let cleaned = rawUri.trim();
  if (cleaned.startsWith('file://')) {
    cleaned = cleaned.slice('file://'.length);
  }
  const rawSegments = cleaned.split('/');
  const resolvedSegments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (resolvedSegments.length === 0) {
        throw createExpoError(
          `expo-file-system: Path traversal outside virtual root is forbidden: "${rawUri}".`,
          'ERR_FILESYSTEM_INVALID_PATH'
        );
      }
      resolvedSegments.pop();
      continue;
    }
    resolvedSegments.push(seg);
  }
  const normalizedPath = `/${resolvedSegments.join('/')}`;
  const full = `file://${normalizedPath}`;
  if (isDirectory && !full.endsWith('/')) {
    return `${full}/`;
  }
  return full;
}

function ensureParentVirtualDirs(store: Map<string, VirtualFsNode>, fileUri: string): void {
  const withoutScheme = fileUri.slice('file://'.length);
  const parts = withoutScheme.split('/').filter(Boolean);
  parts.pop(); // remove filename
  let accum = 'file://';
  const now = Date.now();
  for (const part of parts) {
    accum = `${accum}/${part}`;
    const dirUri = `${accum}/`;
    if (!store.has(dirUri)) {
      store.set(dirUri, {
        kind: 'directory',
        uri: dirUri,
        content: '',
        encoding: 'utf8',
        size: 0,
        modificationTime: now,
      });
    }
  }
}

export function resetVirtualFileSystem(previewId?: string): void {
  if (previewId) {
    previewVirtualFs.delete(previewId);
  } else {
    previewVirtualFs.clear();
  }
  mockBridgeBus.clearVirtualFiles();
}

export async function writeAsStringAsync(
  fileUri: string,
  contents: string,
  options: { encoding?: FileSystemEncodingType } = {}
): Promise<void> {
  const uri = normalizeVirtualUri(fileUri, false);
  const encoding: 'utf8' | 'base64' = options.encoding === 'base64' ? 'base64' : 'utf8';
  const text = String(contents);
  const store = getPreviewFsStore();
  ensureParentVirtualDirs(store, uri);

  const byteSize = new TextEncoder().encode(text).byteLength;
  const now = Date.now();
  store.set(uri, {
    kind: 'file',
    uri,
    content: text,
    encoding,
    size: byteSize,
    modificationTime: now,
  });

  mockBridgeBus.setVirtualFile(uri, text, encoding);
  mockBridgeBus.recordCall({
    module: 'expo-file-system',
    method: 'writeAsStringAsync',
    args: [uri, { bytes: byteSize, encoding }],
    status: 'ok',
  });
}

export async function readAsStringAsync(
  fileUri: string,
  options: { encoding?: FileSystemEncodingType } = {}
): Promise<string> {
  const uri = normalizeVirtualUri(fileUri, false);
  const store = getPreviewFsStore();
  const node = store.get(uri);
  if (!node || node.kind !== 'file') {
    const err = createExpoError(
      `File '${uri}' could not be read: no such file in virtual filesystem.`,
      'ERR_FILESYSTEM_FILE_NOT_FOUND'
    );
    mockBridgeBus.recordCall({
      module: 'expo-file-system',
      method: 'readAsStringAsync',
      args: [uri, options],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  mockBridgeBus.recordCall({
    module: 'expo-file-system',
    method: 'readAsStringAsync',
    args: [uri, options],
    status: 'ok',
    result: { bytes: node.size },
  });
  return node.content;
}

export async function getInfoAsync(fileUri: string): Promise<FileInfo> {
  const fileNormalized = normalizeVirtualUri(fileUri, false);
  const dirNormalized = normalizeVirtualUri(fileUri, true);
  const store = getPreviewFsStore();
  const node = store.get(fileNormalized) ?? store.get(dirNormalized);

  const info: FileInfo = node
    ? {
        exists: true,
        uri: node.uri,
        size: node.size,
        isDirectory: node.kind === 'directory',
        modificationTime: node.modificationTime,
      }
    : {
        exists: false,
        uri: fileNormalized,
        isDirectory: false,
      };

  mockBridgeBus.recordCall({
    module: 'expo-file-system',
    method: 'getInfoAsync',
    args: [fileUri],
    status: 'ok',
    result: info,
  });
  return info;
}

export async function makeDirectoryAsync(
  fileUri: string,
  options: { intermediates?: boolean } = {}
): Promise<void> {
  const dirUri = normalizeVirtualUri(fileUri, true);
  const store = getPreviewFsStore();
  if (options.intermediates) {
    ensureParentVirtualDirs(store, dirUri.slice(0, -1));
  }
  store.set(dirUri, {
    kind: 'directory',
    uri: dirUri,
    content: '',
    encoding: 'utf8',
    size: 0,
    modificationTime: Date.now(),
  });
  mockBridgeBus.recordCall({
    module: 'expo-file-system',
    method: 'makeDirectoryAsync',
    args: [dirUri, options],
    status: 'ok',
  });
}

export async function deleteAsync(
  fileUri: string,
  options: { idempotent?: boolean } = {}
): Promise<void> {
  const fileNormalized = normalizeVirtualUri(fileUri, false);
  const dirNormalized = normalizeVirtualUri(fileUri, true);
  const store = getPreviewFsStore();

  let deletedAny = false;
  if (store.has(fileNormalized)) {
    store.delete(fileNormalized);
    mockBridgeBus.deleteVirtualFile(fileNormalized);
    deletedAny = true;
  }
  if (store.has(dirNormalized)) {
    for (const key of Array.from(store.keys())) {
      if (key === dirNormalized || key.startsWith(dirNormalized)) {
        store.delete(key);
        mockBridgeBus.deleteVirtualFile(key);
      }
    }
    deletedAny = true;
  }

  if (!deletedAny && !options.idempotent) {
    const err = createExpoError(
      `File '${fileNormalized}' could not be deleted because it could not be found.`,
      'ERR_FILESYSTEM_FILE_NOT_FOUND'
    );
    mockBridgeBus.recordCall({
      module: 'expo-file-system',
      method: 'deleteAsync',
      args: [fileUri, options],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  mockBridgeBus.recordCall({
    module: 'expo-file-system',
    method: 'deleteAsync',
    args: [fileUri, options],
    status: 'ok',
  });
}

export async function copyAsync(options: { from: string; to: string }): Promise<void> {
  const fromUri = normalizeVirtualUri(options.from, false);
  const toUri = normalizeVirtualUri(options.to, false);
  const store = getPreviewFsStore();
  const src = store.get(fromUri);
  if (!src || src.kind !== 'file') {
    const err = createExpoError(
      `File '${fromUri}' could not be copied: source file not found.`,
      'ERR_FILESYSTEM_FILE_NOT_FOUND'
    );
    mockBridgeBus.recordCall({
      module: 'expo-file-system',
      method: 'copyAsync',
      args: [options],
      status: 'error',
      error: err.message,
    });
    throw err;
  }
  ensureParentVirtualDirs(store, toUri);
  store.set(toUri, {
    ...src,
    uri: toUri,
    modificationTime: Date.now(),
  });
  mockBridgeBus.setVirtualFile(toUri, src.content, src.encoding);
  mockBridgeBus.recordCall({
    module: 'expo-file-system',
    method: 'copyAsync',
    args: [options],
    status: 'ok',
  });
}

export async function readDirectoryAsync(fileUri: string): Promise<string[]> {
  const dirUri = normalizeVirtualUri(fileUri, true);
  const store = getPreviewFsStore();
  const dirNode = store.get(dirUri);
  if (!dirNode || dirNode.kind !== 'directory') {
    const err = createExpoError(
      `Directory '${dirUri}' could not be read: directory does not exist.`,
      'ERR_FILESYSTEM_DIR_NOT_FOUND'
    );
    mockBridgeBus.recordCall({
      module: 'expo-file-system',
      method: 'readDirectoryAsync',
      args: [fileUri],
      status: 'error',
      error: err.message,
    });
    throw err;
  }

  const children = new Set<string>();
  for (const key of store.keys()) {
    if (key === dirUri || !key.startsWith(dirUri)) continue;
    const rel = key.slice(dirUri.length);
    const firstSegment = rel.split('/').filter(Boolean)[0];
    if (firstSegment) {
      children.add(firstSegment);
    }
  }
  const sorted = Array.from(children).sort();
  mockBridgeBus.recordCall({
    module: 'expo-file-system',
    method: 'readDirectoryAsync',
    args: [dirUri],
    status: 'ok',
    result: sorted,
  });
  return sorted;
}

export const ExpoFileSystem = {
  EncodingType,
  get documentDirectory(): string {
    return `${getVirtualFsRootForPreview(activePreviewId)}documents/`;
  },
  get cacheDirectory(): string {
    return `${getVirtualFsRootForPreview(activePreviewId)}cache/`;
  },
  writeAsStringAsync,
  readAsStringAsync,
  getInfoAsync,
  makeDirectoryAsync,
  deleteAsync,
  copyAsync,
  readDirectoryAsync,
};

// ============================================================================
// 8. expo-constants
// ============================================================================

export const ExecutionEnvironment = {
  Bare: 'bare',
  Standalone: 'standalone',
  StoreClient: 'storeClient',
} as const;

export interface ExpoConfigShape {
  name: string;
  slug: string;
  version: string;
  orientation: 'portrait' | 'landscape' | 'default';
  scheme?: string;
  extra?: Record<string, unknown>;
}

const DEFAULT_EXPO_CONFIG: ExpoConfigShape = {
  name: 'OpenPeachApp',
  slug: 'openpeach-app',
  version: '1.0.0',
  orientation: 'portrait',
  scheme: 'openpeach',
  extra: {},
};

let expoConfigState: ExpoConfigShape = { ...DEFAULT_EXPO_CONFIG };
let constantsDeviceName = `${resolveDevicePreset().name} (OpenPeach Simulator)`;
let constantsStatusBarHeight = resolveDevicePreset().statusBarHeight;

export function configureExpoConstants(overrides: {
  expoConfig?: Partial<ExpoConfigShape>;
  deviceName?: string;
  statusBarHeight?: number;
}): void {
  if (overrides.expoConfig) {
    expoConfigState = { ...expoConfigState, ...overrides.expoConfig };
  }
  if (overrides.deviceName !== undefined) {
    constantsDeviceName = overrides.deviceName;
  }
  if (overrides.statusBarHeight !== undefined) {
    constantsStatusBarHeight = overrides.statusBarHeight;
  }
}

export const ExpoConstants = {
  ExecutionEnvironment,
  executionEnvironment: ExecutionEnvironment.Standalone,
  appOwnership: 'standalone' as const,
  get expoConfig(): ExpoConfigShape {
    return { ...expoConfigState };
  },
  get manifest2() {
    return {
      id: 'openpeach-manifest-2',
      createdAt: '2026-01-01T00:00:00.000Z',
      runtimeVersion: expoConfigState.version,
      launchAsset: { url: '' },
      extra: {
        expoClient: { ...expoConfigState },
      },
    };
  },
  get deviceName(): string {
    return constantsDeviceName;
  },
  get statusBarHeight(): number {
    return constantsStatusBarHeight;
  },
  systemFonts: [
    'System',
    'SF Pro Display',
    'SF Pro Text',
    'Helvetica Neue',
    'Roboto',
    'Inter',
    'monospace',
  ],
};

// ============================================================================
// 9. expo-device
// ============================================================================

export const DeviceType = {
  UNKNOWN: 0,
  PHONE: 1,
  TABLET: 2,
  DESKTOP: 3,
  TV: 4,
} as const;

export type DeviceTypeValue = (typeof DeviceType)[keyof typeof DeviceType];

export interface ExpoDeviceState {
  isDevice: boolean;
  brand: string;
  manufacturer: string;
  modelName: string;
  osName: string;
  osVersion: string;
  deviceType: DeviceTypeValue;
}

/** expo-device `osName` per platform (https://docs.expo.dev/versions/latest/sdk/device/). */
const EXPO_OS_NAME: Record<DeviceOS, string> = {
  ios: 'iOS',
  ipados: 'iPadOS',
  android: 'Android',
  macos: 'macOS',
  windows: 'Windows',
};

const EXPO_DEVICE_TYPE: Record<DeviceFormFactor, DeviceTypeValue> = {
  phone: DeviceType.PHONE,
  tablet: DeviceType.TABLET,
  desktop: DeviceType.DESKTOP,
};

export function expoDeviceStateFromPreset(preset: DevicePreset): ExpoDeviceState {
  return {
    // OpenPeach is a simulator, never a physical device.
    isDevice: false,
    brand: preset.brand,
    manufacturer: preset.manufacturer,
    modelName: preset.modelName,
    osName: EXPO_OS_NAME[preset.os],
    osVersion: preset.osVersion,
    deviceType: EXPO_DEVICE_TYPE[preset.formFactor],
  };
}

const DEFAULT_DEVICE_STATE: ExpoDeviceState = expoDeviceStateFromPreset(resolveDevicePreset());

/**
 * Points expo-device and expo-constants at the device an app is running on. Call it when an RN
 * app starts for a device and again whenever the simulated device switches.
 */
let activeDevicePreset: DevicePreset = resolveDevicePreset();

/** Device the app is running on, as last set by `applyDeviceToExpoBridges`. */
export function getActiveDevicePreset(): DevicePreset {
  return activeDevicePreset;
}

export function applyDeviceToExpoBridges(device: DevicePreset): void {
  activeDevicePreset = device;
  configureExpoDevice(expoDeviceStateFromPreset(device));
  configureExpoConstants({
    deviceName: `${device.name} (OpenPeach Simulator)`,
    statusBarHeight: device.statusBarHeight,
  });
}

let expoDeviceState: ExpoDeviceState = { ...DEFAULT_DEVICE_STATE };

export function configureExpoDevice(overrides: Partial<ExpoDeviceState>): void {
  expoDeviceState = { ...expoDeviceState, ...overrides };
}

export const ExpoDevice = {
  DeviceType,
  get isDevice(): boolean {
    return expoDeviceState.isDevice;
  },
  get brand(): string {
    return expoDeviceState.brand;
  },
  get manufacturer(): string {
    return expoDeviceState.manufacturer;
  },
  get modelName(): string {
    return expoDeviceState.modelName;
  },
  get osName(): string {
    return expoDeviceState.osName;
  },
  get osVersion(): string {
    return expoDeviceState.osVersion;
  },
  get deviceType(): DeviceTypeValue {
    return expoDeviceState.deviceType;
  },
  async getDeviceTypeAsync(): Promise<DeviceTypeValue> {
    return expoDeviceState.deviceType;
  },
};

// ============================================================================
// 10. @react-native-community/netinfo
// ============================================================================

export const NetInfoStateType = {
  unknown: 'unknown',
  none: 'none',
  cellular: 'cellular',
  wifi: 'wifi',
  bluetooth: 'bluetooth',
  ethernet: 'ethernet',
  wimax: 'wimax',
  vpn: 'vpn',
  other: 'other',
} as const;

export interface NetInfoState {
  type: NetworkConnectionType;
  isConnected: boolean;
  isInternetReachable: boolean | null;
  details: {
    isConnectionExpensive: boolean;
    cellularGeneration?: '3g' | '4g' | '5g' | null;
  } | null;
}

export type NetInfoChangeHandler = (state: NetInfoState) => void;

function toNetInfoState(raw: MockNetworkState): NetInfoState {
  return {
    type: raw.type,
    isConnected: raw.isConnected,
    isInternetReachable: raw.isInternetReachable,
    details: raw.isConnected
      ? {
          isConnectionExpensive: raw.type === 'cellular',
          cellularGeneration: raw.type === 'cellular' ? '5g' : null,
        }
      : null,
  };
}

export async function fetchNetInfo(): Promise<NetInfoState> {
  const state = toNetInfoState(mockBridgeBus.getNetworkState());
  mockBridgeBus.recordCall({
    module: '@react-native-community/netinfo',
    method: 'fetch',
    status: 'ok',
    result: state,
  });
  return state;
}

export function addNetInfoEventListener(listener: NetInfoChangeHandler): () => void {
  // Emit current state immediately per @react-native-community/netinfo contract
  listener(toNetInfoState(mockBridgeBus.getNetworkState()));
  return mockBridgeBus.addNetworkListener((next) => {
    listener(toNetInfoState(next));
  });
}

export function useNetInfo(): NetInfoState {
  const cachedRef = React.useRef<{ raw: MockNetworkState; derived: NetInfoState } | null>(null);

  const subscribe = React.useCallback(
    (onStoreChange: () => void) => mockBridgeBus.addNetworkListener(onStoreChange),
    []
  );

  const getSnapshot = React.useCallback((): NetInfoState => {
    const raw = mockBridgeBus.getNetworkState();
    const prev = cachedRef.current;
    if (
      prev &&
      prev.raw.isConnected === raw.isConnected &&
      prev.raw.type === raw.type &&
      prev.raw.isInternetReachable === raw.isInternetReachable
    ) {
      return prev.derived;
    }
    const derived = toNetInfoState(raw);
    cachedRef.current = { raw, derived };
    return derived;
  }, []);

  if (!isInsideReactRender()) {
    return toNetInfoState(mockBridgeBus.getNetworkState());
  }
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export const NetInfo = {
  NetInfoStateType,
  fetch: fetchNetInfo,
  addEventListener: addNetInfoEventListener,
  useNetInfo,
};

// ============================================================================
// Global Test Reset Helper
// ============================================================================

export function resetExtendedBridges(): void {
  activePreviewId = 'default';
  previewClipboards.clear();
  clipboardListeners.clear();
  notificationResponseListeners.clear();
  scheduledNotifications.clear();
  activeNotificationHandler = null;
  previewVirtualFs.clear();
  expoConfigState = { ...DEFAULT_EXPO_CONFIG };
  constantsDeviceName = `${resolveDevicePreset().name} (OpenPeach Simulator)`;
  constantsStatusBarHeight = resolveDevicePreset().statusBarHeight;
  expoDeviceState = { ...DEFAULT_DEVICE_STATE };
}
