/**
 * @openpeach/react-native — Security, Crypto, Keychain, Auth Session, Permissions, FS & Sentry
 *
 * Production runtime implementations for:
 *   - `expo-crypto` (real `node:crypto` SHA-256 / SHA-512 / SHA-384 / SHA-1 / MD5, `randomUUID`, `getRandomBytes`)
 *   - `react-native-keychain` (isolated in-memory session keychain)
 *   - `expo-auth-session` (`makeRedirectUri`, `AuthRequest` with real SHA-256 PKCE, `useAuthRequest`, deterministic QA mock responses)
 *   - `react-native-permissions` (`check`, `request`, `checkMultiple`, `requestMultiple`, `openSettings`, `PERMISSIONS`, `RESULTS`)
 *   - `react-native-fs` (sandboxed virtual FS with `readFile`, `writeFile`, `exists`, `mkdir`, `unlink`, `readdir`, `readDir`, `stat`, `hash`)
 *   - `@sentry/react-native` (`init`, `captureException`, `captureMessage`, `addBreadcrumb`, `wrap`, QA event store)
 */

import { createHash, randomBytes, randomUUID as nodeRandomUUID } from 'node:crypto';
import React, { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { mockBridgeBus, PermissionStatus, type BridgePermissionKey } from './mock-bus.ts';

// ============================================================================
// 1. expo-crypto (Real `node:crypto` Backing)
// ============================================================================

export const CryptoDigestAlgorithm = {
  SHA1: 'SHA-1',
  SHA256: 'SHA-256',
  SHA384: 'SHA-384',
  SHA512: 'SHA-512',
  MD2: 'MD2',
  MD4: 'MD4',
  MD5: 'MD5',
} as const;

export type CryptoDigestAlgorithmType =
  (typeof CryptoDigestAlgorithm)[keyof typeof CryptoDigestAlgorithm] | string;

export const CryptoEncoding = {
  HEX: 'hex',
  BASE64: 'base64',
} as const;

export type CryptoEncodingType = (typeof CryptoEncoding)[keyof typeof CryptoEncoding];

export interface CryptoDigestOptions {
  encoding?: CryptoEncodingType;
}

function mapCryptoAlgorithm(algorithm: CryptoDigestAlgorithmType): string {
  const norm = String(algorithm).toUpperCase().replace(/[^A-Z0-9]/g, '');
  switch (norm) {
    case 'SHA1':
      return 'sha1';
    case 'SHA256':
      return 'sha256';
    case 'SHA384':
      return 'sha384';
    case 'SHA512':
      return 'sha512';
    case 'MD5':
      return 'md5';
    default:
      return norm.toLowerCase();
  }
}

export async function digestStringAsync(
  algorithm: CryptoDigestAlgorithmType,
  data: string,
  options?: CryptoDigestOptions,
): Promise<string> {
  const encoding = options?.encoding ?? CryptoEncoding.HEX;
  const hash = createHash(mapCryptoAlgorithm(algorithm));
  hash.update(String(data), 'utf8');
  return hash.digest(encoding === CryptoEncoding.BASE64 ? 'base64' : 'hex');
}

export async function digest(
  algorithm: CryptoDigestAlgorithmType,
  data: BufferSource,
): Promise<ArrayBuffer> {
  const hash = createHash(mapCryptoAlgorithm(algorithm));
  const view =
    data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  hash.update(view);
  const buf = hash.digest();
  const out = new Uint8Array(buf.byteLength);
  out.set(buf);
  return out.buffer;
}

export function randomUUID(): string {
  return nodeRandomUUID();
}

export function getRandomBytes(byteCount: number): Uint8Array {
  const count = Math.max(0, Math.floor(byteCount));
  return new Uint8Array(randomBytes(count));
}

export async function getRandomBytesAsync(byteCount: number): Promise<Uint8Array> {
  return getRandomBytes(byteCount);
}

export function getRandomValues<T extends ArrayBufferView>(typedArray: T): T {
  const bytes = randomBytes(typedArray.byteLength);
  new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength).set(bytes);
  return typedArray;
}

export const ExpoCrypto = {
  CryptoDigestAlgorithm,
  CryptoEncoding,
  digestStringAsync,
  digest,
  randomUUID,
  getRandomBytes,
  getRandomBytesAsync,
  getRandomValues,
};

// ============================================================================
// 2. react-native-keychain (Isolated In-Memory Session Keychain)
// ============================================================================

export const ACCESSIBLE = {
  WHEN_UNLOCKED: 'AccessibleWhenUnlocked',
  AFTER_FIRST_UNLOCK: 'AccessibleAfterFirstUnlock',
  ALWAYS: 'AccessibleAlways',
  WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 'AccessibleWhenPasscodeSetThisDeviceOnly',
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'AccessibleWhenUnlockedThisDeviceOnly',
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'AccessibleAfterFirstUnlockThisDeviceOnly',
  ALWAYS_THIS_DEVICE_ONLY: 'AccessibleAlwaysThisDeviceOnly',
} as const;

export const ACCESS_CONTROL = {
  USER_PRESENCE: 'UserPresence',
  BIOMETRY_ANY: 'BiometryAny',
  BIOMETRY_CURRENT_SET: 'BiometryCurrentSet',
  DEVICE_PASSCODE: 'DevicePasscode',
  APPLICATION_PASSWORD: 'ApplicationPassword',
  BIOMETRY_ANY_OR_DEVICE_PASSCODE: 'BiometryAnyOrDevicePasscode',
  BIOMETRY_CURRENT_SET_OR_DEVICE_PASSCODE: 'BiometryCurrentSetOrDevicePasscode',
} as const;

export const AUTHENTICATION_TYPE = {
  DEVICE_PASSCODE_OR_BIOMETRICS: 'AuthenticationWithBiometricsDevicePasscode',
  BIOMETRICS: 'AuthenticationWithBiometrics',
} as const;

export const BIOMETRY_TYPE = {
  TOUCH_ID: 'TouchID',
  FACE_ID: 'FaceID',
  FINGERPRINT: 'Fingerprint',
  FACE: 'Face',
  IRIS: 'Iris',
} as const;

export const SECURITY_LEVEL = {
  ANY: 'ANY',
  SECURE_SOFTWARE: 'SECURE_SOFTWARE',
  SECURE_HARDWARE: 'SECURE_HARDWARE',
} as const;

export const STORAGE_TYPE = {
  FB: 'FacebookConceal',
  AES: 'KeystoreAESCBC',
  RSA: 'KeystoreRSAECB',
  KC: 'keychain',
} as const;

export interface KeychainOptions {
  service?: string;
  server?: string;
  accessGroup?: string;
  accessible?: string;
  accessControl?: string;
  storage?: string;
}

export interface KeychainUserCredentials {
  username: string;
  password: string;
  service: string;
  storage: string;
}

export interface KeychainInternetCredentials extends KeychainUserCredentials {
  server: string;
}

export interface KeychainResult {
  service: string;
  storage: string;
}

const DEFAULT_KEYCHAIN_SERVICE = 'com.openpeach.app.default';
const genericKeychainStore = new Map<string, KeychainUserCredentials>();
const internetKeychainStore = new Map<string, KeychainInternetCredentials>();

function resolveKeychainService(options?: KeychainOptions | string): string {
  if (typeof options === 'string' && options.length > 0) return options;
  if (options && typeof options === 'object' && options.service) return options.service;
  return DEFAULT_KEYCHAIN_SERVICE;
}

export async function setGenericPassword(
  username: string,
  password: string,
  options?: KeychainOptions | string,
): Promise<KeychainResult | false> {
  const service = resolveKeychainService(options);
  const storage =
    typeof options === 'object' && options?.storage ? options.storage : STORAGE_TYPE.KC;
  genericKeychainStore.set(service, {
    username: String(username),
    password: String(password),
    service,
    storage,
  });
  return { service, storage };
}

export async function getGenericPassword(
  options?: KeychainOptions | string,
): Promise<KeychainUserCredentials | false> {
  const service = resolveKeychainService(options);
  const entry = genericKeychainStore.get(service);
  return entry ? { ...entry } : false;
}

export async function resetGenericPassword(
  options?: KeychainOptions | string,
): Promise<boolean> {
  const service = resolveKeychainService(options);
  return genericKeychainStore.delete(service);
}

export async function hasGenericPassword(
  options?: KeychainOptions | string,
): Promise<boolean> {
  const service = resolveKeychainService(options);
  return genericKeychainStore.has(service);
}

export async function getAllGenericPasswordServices(): Promise<string[]> {
  return Array.from(genericKeychainStore.keys());
}

export async function setInternetCredentials(
  server: string,
  username: string,
  password: string,
  options?: KeychainOptions,
): Promise<KeychainResult | false> {
  const key = String(server);
  const storage = options?.storage ?? STORAGE_TYPE.KC;
  internetKeychainStore.set(key, {
    server: key,
    username: String(username),
    password: String(password),
    service: key,
    storage,
  });
  return { service: key, storage };
}

export async function getInternetCredentials(
  server: string,
  _options?: KeychainOptions,
): Promise<KeychainInternetCredentials | false> {
  const entry = internetKeychainStore.get(String(server));
  return entry ? { ...entry } : false;
}

export async function resetInternetCredentials(
  serverOrOptions: string | { server: string },
): Promise<boolean> {
  const key = typeof serverOrOptions === 'string' ? serverOrOptions : serverOrOptions.server;
  return internetKeychainStore.delete(String(key));
}

export async function hasInternetCredentials(
  serverOrOptions: string | { server: string },
): Promise<boolean> {
  const key = typeof serverOrOptions === 'string' ? serverOrOptions : serverOrOptions.server;
  return internetKeychainStore.has(String(key));
}

export async function getSupportedBiometryType(): Promise<string | null> {
  return BIOMETRY_TYPE.FACE_ID;
}

export async function canImplyAuthentication(): Promise<boolean> {
  return true;
}

export function resetKeychainStore(): void {
  genericKeychainStore.clear();
  internetKeychainStore.clear();
}

export const Keychain = {
  ACCESSIBLE,
  ACCESS_CONTROL,
  AUTHENTICATION_TYPE,
  BIOMETRY_TYPE,
  SECURITY_LEVEL,
  STORAGE_TYPE,
  setGenericPassword,
  getGenericPassword,
  resetGenericPassword,
  hasGenericPassword,
  getAllGenericPasswordServices,
  setInternetCredentials,
  getInternetCredentials,
  resetInternetCredentials,
  hasInternetCredentials,
  getSupportedBiometryType,
  canImplyAuthentication,
  resetKeychainStore,
};

// ============================================================================
// 3. expo-auth-session (PKCE + Redirect URI + Deterministic QA Mock Flow)
// ============================================================================

export const ResponseType = {
  Code: 'code',
  Token: 'token',
  IdToken: 'id_token',
} as const;

export const Prompt = {
  None: 'none',
  Login: 'login',
  Consent: 'consent',
  SelectAccount: 'select_account',
} as const;

export const CodeChallengeMethod = {
  S256: 'S256',
  Plain: 'plain',
} as const;

export interface AuthSessionRedirectUriOptions {
  native?: string;
  scheme?: string;
  path?: string;
  preferLocalhost?: boolean;
  isTripleSlashed?: boolean;
  queryParams?: Record<string, string>;
}

export function makeRedirectUri(options: AuthSessionRedirectUriOptions = {}): string {
  if (options.native) return options.native;
  const scheme = options.scheme ?? 'openpeach';
  const cleanPath = (options.path ?? '').replace(/^\/+/, '');
  const prefix = options.isTripleSlashed ? `${scheme}:///` : `${scheme}://`;
  let uri = `${prefix}${cleanPath}`;
  if (options.queryParams && Object.keys(options.queryParams).length > 0) {
    const qs = new URLSearchParams(options.queryParams).toString();
    uri += (uri.includes('?') ? '&' : '?') + qs;
  }
  return uri;
}

export interface DiscoveryDocument {
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  revocationEndpoint?: string;
  userInfoEndpoint?: string;
  endSessionEndpoint?: string;
  discoveryDocument?: Record<string, unknown>;
}

export interface AuthRequestConfig {
  clientId: string;
  redirectUri: string;
  scopes?: string[];
  responseType?: string;
  state?: string;
  usePKCE?: boolean;
  codeChallengeMethod?: string;
  extraParams?: Record<string, string>;
  prompt?: string;
}

export type AuthSessionResult =
  | { type: 'cancel' | 'dismiss' | 'opened' | 'locked' }
  | {
      type: 'error';
      errorCode?: string | null;
      error?: Error | null;
      params: Record<string, string>;
      url?: string;
    }
  | {
      type: 'success';
      errorCode: null;
      params: Record<string, string>;
      authentication?: { accessToken: string; tokenType?: string; expiresIn?: number } | null;
      url: string;
    };

let queuedMockAuthResponses: AuthSessionResult[] = [];
let defaultMockAuthResponse: AuthSessionResult | null = null;
const authSessionListeners = new Set<(res: AuthSessionResult) => void>();

export function setMockAuthSessionResponse(response: AuthSessionResult | null): void {
  defaultMockAuthResponse = response;
}

export function queueMockAuthSessionResponse(response: AuthSessionResult): void {
  queuedMockAuthResponses.push(response);
}

export function triggerMockAuthSessionResponse(response: AuthSessionResult): void {
  for (const listener of Array.from(authSessionListeners)) {
    listener(response);
  }
}

export function resetAuthSessionMocks(): void {
  queuedMockAuthResponses = [];
  defaultMockAuthResponse = null;
  authSessionListeners.clear();
}

function base64UrlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export class AuthRequest {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly scopes: string[];
  readonly responseType: string;
  readonly state: string;
  readonly usePKCE: boolean;
  readonly codeChallengeMethod: string;
  readonly extraParams?: Record<string, string>;
  readonly prompt?: string;
  codeVerifier?: string;
  codeChallenge?: string;
  url: string | null = null;

  constructor(config: AuthRequestConfig) {
    this.clientId = config.clientId;
    this.redirectUri = config.redirectUri;
    this.scopes = config.scopes ?? [];
    this.responseType = config.responseType ?? ResponseType.Code;
    this.state = config.state ?? base64UrlEncode(getRandomBytes(12));
    this.usePKCE = config.usePKCE !== false;
    this.codeChallengeMethod = config.codeChallengeMethod ?? CodeChallengeMethod.S256;
    this.extraParams = config.extraParams;
    this.prompt = config.prompt;
    if (this.usePKCE) {
      this.codeVerifier = base64UrlEncode(getRandomBytes(32));
      const sha = createHash('sha256').update(this.codeVerifier, 'utf8').digest();
      this.codeChallenge =
        this.codeChallengeMethod === CodeChallengeMethod.Plain
          ? this.codeVerifier
          : base64UrlEncode(new Uint8Array(sha));
    }
  }

  async makeAuthUrlAsync(discovery: Pick<DiscoveryDocument, 'authorizationEndpoint'>): Promise<string> {
    const endpoint = discovery.authorizationEndpoint ?? 'https://auth.openpeach.local/authorize';
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: this.responseType,
      state: this.state,
    });
    if (this.scopes.length > 0) params.set('scope', this.scopes.join(' '));
    if (this.prompt) params.set('prompt', this.prompt);
    if (this.usePKCE && this.codeChallenge) {
      params.set('code_challenge', this.codeChallenge);
      params.set('code_challenge_method', this.codeChallengeMethod);
    }
    if (this.extraParams) {
      for (const [k, v] of Object.entries(this.extraParams)) {
        params.set(k, v);
      }
    }
    this.url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}${params.toString()}`;
    return this.url;
  }

  async promptAsync(
    discovery: Pick<DiscoveryDocument, 'authorizationEndpoint'>,
    _options?: Record<string, unknown>,
  ): Promise<AuthSessionResult> {
    await this.makeAuthUrlAsync(discovery);
    const nextMock = queuedMockAuthResponses.shift() ?? defaultMockAuthResponse;
    if (nextMock) {
      return nextMock;
    }
    const code = `op_code_${this.state.slice(0, 8)}`;
    const params: Record<string, string> =
      this.responseType === ResponseType.Token
        ? { access_token: `op_token_${this.state.slice(0, 8)}`, token_type: 'bearer', state: this.state }
        : { code, state: this.state };
    const callbackUrl = `${this.redirectUri}${this.redirectUri.includes('?') ? '&' : '?'}${new URLSearchParams(params).toString()}`;
    return {
      type: 'success',
      errorCode: null,
      params,
      authentication:
        this.responseType === ResponseType.Token
          ? { accessToken: params.access_token!, tokenType: 'bearer', expiresIn: 3600 }
          : null,
      url: callbackUrl,
    };
  }
}

export function useAuthRequest(
  config: AuthRequestConfig,
  discovery: DiscoveryDocument | null,
): [
  AuthRequest | null,
  AuthSessionResult | null,
  (options?: Record<string, unknown>) => Promise<AuthSessionResult>,
] {
  const request = useMemo(
    () => (config ? new AuthRequest(config) : null),
    [config.clientId, config.redirectUri, config.responseType, (config.scopes ?? []).join(' ')],
  );
  const [response, setResponse] = useState<AuthSessionResult | null>(null);

  useEffect(() => {
    const listener = (res: AuthSessionResult) => setResponse(res);
    authSessionListeners.add(listener);
    return () => {
      authSessionListeners.delete(listener);
    };
  }, []);

  const promptAsync = useCallback(
    async (options?: Record<string, unknown>): Promise<AuthSessionResult> => {
      if (!request) {
        const errRes: AuthSessionResult = {
          type: 'error',
          errorCode: 'ERR_NOT_READY',
          error: new Error('AuthRequest is not initialized'),
          params: {},
        };
        setResponse(errRes);
        return errRes;
      }
      const res = await request.promptAsync(discovery ?? {}, options);
      setResponse(res);
      return res;
    },
    [request, discovery],
  );

  return [request, response, promptAsync];
}

export function useAutoDiscovery(issuerOrUrl: string): DiscoveryDocument | null {
  return useMemo(() => {
    const base = issuerOrUrl.replace(/\/+$/, '');
    return {
      authorizationEndpoint: `${base}/authorize`,
      tokenEndpoint: `${base}/oauth/token`,
      revocationEndpoint: `${base}/oauth/revoke`,
      userInfoEndpoint: `${base}/userinfo`,
      endSessionEndpoint: `${base}/logout`,
    };
  }, [issuerOrUrl]);
}

export async function fetchDiscoveryAsync(issuer: string): Promise<DiscoveryDocument> {
  const base = issuer.replace(/\/+$/, '');
  return {
    authorizationEndpoint: `${base}/authorize`,
    tokenEndpoint: `${base}/oauth/token`,
    revocationEndpoint: `${base}/oauth/revoke`,
    userInfoEndpoint: `${base}/userinfo`,
    endSessionEndpoint: `${base}/logout`,
  };
}

export async function exchangeCodeAsync(
  config: { clientId: string; code: string; redirectUri: string; extraParams?: Record<string, string> },
  _discovery: Pick<DiscoveryDocument, 'tokenEndpoint'>,
): Promise<{ accessToken: string; tokenType: string; expiresIn: number; scope?: string }> {
  return {
    accessToken: `op_access_${config.code}`,
    tokenType: 'bearer',
    expiresIn: 3600,
  };
}

export async function refreshAsync(
  config: { clientId: string; refreshToken: string },
  _discovery: Pick<DiscoveryDocument, 'tokenEndpoint'>,
): Promise<{ accessToken: string; refreshToken: string; tokenType: string; expiresIn: number }> {
  return {
    accessToken: `op_refreshed_${config.refreshToken.slice(0, 8)}`,
    refreshToken: config.refreshToken,
    tokenType: 'bearer',
    expiresIn: 3600,
  };
}

export async function revokeAsync(
  _config: { token: string; clientId?: string },
  _discovery: Pick<DiscoveryDocument, 'revocationEndpoint'>,
): Promise<boolean> {
  return true;
}

export function dismiss(): void {}

export const ExpoAuthSession = {
  ResponseType,
  Prompt,
  CodeChallengeMethod,
  makeRedirectUri,
  AuthRequest,
  useAuthRequest,
  useAutoDiscovery,
  fetchDiscoveryAsync,
  exchangeCodeAsync,
  refreshAsync,
  revokeAsync,
  dismiss,
  setMockAuthSessionResponse,
  queueMockAuthSessionResponse,
  triggerMockAuthSessionResponse,
  resetAuthSessionMocks,
};

// ============================================================================
// 4. react-native-permissions
// ============================================================================

export const RESULTS = {
  UNAVAILABLE: 'unavailable',
  DENIED: 'denied',
  LIMITED: 'limited',
  GRANTED: 'granted',
  BLOCKED: 'blocked',
} as const;

export type PermissionResult = (typeof RESULTS)[keyof typeof RESULTS];

export const PERMISSIONS = {
  IOS: {
    APP_TRACKING_TRANSPARENCY: 'ios.permission.APP_TRACKING_TRANSPARENCY',
    BLUETOOTH: 'ios.permission.BLUETOOTH',
    BLUETOOTH_PERIPHERAL: 'ios.permission.BLUETOOTH_PERIPHERAL',
    CALENDARS: 'ios.permission.CALENDARS',
    CALENDARS_WRITE_ONLY: 'ios.permission.CALENDARS_WRITE_ONLY',
    CAMERA: 'ios.permission.CAMERA',
    CONTACTS: 'ios.permission.CONTACTS',
    FACE_ID: 'ios.permission.FACE_ID',
    LOCATION_ALWAYS: 'ios.permission.LOCATION_ALWAYS',
    LOCATION_WHEN_IN_USE: 'ios.permission.LOCATION_WHEN_IN_USE',
    MEDIA_LIBRARY: 'ios.permission.MEDIA_LIBRARY',
    MICROPHONE: 'ios.permission.MICROPHONE',
    MOTION: 'ios.permission.MOTION',
    PHOTO_LIBRARY: 'ios.permission.PHOTO_LIBRARY',
    PHOTO_LIBRARY_ADD_ONLY: 'ios.permission.PHOTO_LIBRARY_ADD_ONLY',
    REMINDERS: 'ios.permission.REMINDERS',
    SIRI: 'ios.permission.SIRI',
    SPEECH_RECOGNITION: 'ios.permission.SPEECH_RECOGNITION',
    STOREKIT: 'ios.permission.STOREKIT',
  },
  ANDROID: {
    ACCEPT_HANDOVER: 'android.permission.ACCEPT_HANDOVER',
    ACCESS_BACKGROUND_LOCATION: 'android.permission.ACCESS_BACKGROUND_LOCATION',
    ACCESS_COARSE_LOCATION: 'android.permission.ACCESS_COARSE_LOCATION',
    ACCESS_FINE_LOCATION: 'android.permission.ACCESS_FINE_LOCATION',
    ACTIVITY_RECOGNITION: 'android.permission.ACTIVITY_RECOGNITION',
    BLUETOOTH_CONNECT: 'android.permission.BLUETOOTH_CONNECT',
    BLUETOOTH_SCAN: 'android.permission.BLUETOOTH_SCAN',
    CAMERA: 'android.permission.CAMERA',
    POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS',
    READ_CONTACTS: 'android.permission.READ_CONTACTS',
    READ_EXTERNAL_STORAGE: 'android.permission.READ_EXTERNAL_STORAGE',
    READ_MEDIA_IMAGES: 'android.permission.READ_MEDIA_IMAGES',
    READ_MEDIA_VIDEO: 'android.permission.READ_MEDIA_VIDEO',
    RECORD_AUDIO: 'android.permission.RECORD_AUDIO',
    WRITE_EXTERNAL_STORAGE: 'android.permission.WRITE_EXTERNAL_STORAGE',
  },
} as const;

const permissionOverrides = new Map<string, PermissionResult>();
let openSettingsCallCount = 0;

function mapToBridgePermissionKey(permission: string): BridgePermissionKey | null {
  const upper = permission.toUpperCase();
  if (upper.includes('CAMERA')) return 'camera';
  if (upper.includes('LOCATION')) return 'location';
  if (upper.includes('NOTIFICATION')) return 'notifications';
  if (upper.includes('PHOTO') || upper.includes('MEDIA')) return 'mediaLibrary';
  if (upper.includes('MICROPHONE') || upper.includes('AUDIO')) return 'microphone';
  return null;
}

export function setMockPermissionResult(permission: string, result: PermissionResult): void {
  permissionOverrides.set(permission, result);
}

export function getOpenSettingsCallCount(): number {
  return openSettingsCallCount;
}

export function resetPermissionsState(): void {
  permissionOverrides.clear();
  openSettingsCallCount = 0;
}

export async function check(permission: string): Promise<PermissionResult> {
  if (permissionOverrides.has(permission)) {
    return permissionOverrides.get(permission)!;
  }
  const bridgeKey = mapToBridgePermissionKey(permission);
  if (bridgeKey) {
    const status = mockBridgeBus.getPermission(bridgeKey);
    if (status === PermissionStatus.GRANTED) return RESULTS.GRANTED;
    if (status === PermissionStatus.DENIED) return RESULTS.DENIED;
  }
  return RESULTS.DENIED;
}

export async function request(
  permission: string,
  _rationale?: Record<string, unknown>,
): Promise<PermissionResult> {
  const existing = permissionOverrides.get(permission);
  if (existing === RESULTS.BLOCKED || existing === RESULTS.UNAVAILABLE) {
    return existing;
  }
  const next = existing ?? RESULTS.GRANTED;
  permissionOverrides.set(permission, next);
  const bridgeKey = mapToBridgePermissionKey(permission);
  if (bridgeKey && next === RESULTS.GRANTED) {
    mockBridgeBus.setPermission(bridgeKey, PermissionStatus.GRANTED);
  }
  return next;
}

export async function checkMultiple(
  permissions: readonly string[],
): Promise<Record<string, PermissionResult>> {
  const out: Record<string, PermissionResult> = {};
  for (const p of permissions) {
    out[p] = await check(p);
  }
  return out;
}

export async function requestMultiple(
  permissions: readonly string[],
): Promise<Record<string, PermissionResult>> {
  const out: Record<string, PermissionResult> = {};
  for (const p of permissions) {
    out[p] = await request(p);
  }
  return out;
}

export async function checkNotifications(): Promise<{
  status: PermissionResult;
  settings: Record<string, boolean>;
}> {
  const status = await check('ios.permission.NOTIFICATIONS');
  return {
    status,
    settings: { alert: status === RESULTS.GRANTED, badge: status === RESULTS.GRANTED, sound: status === RESULTS.GRANTED },
  };
}

export async function requestNotifications(
  _options?: readonly string[],
): Promise<{ status: PermissionResult; settings: Record<string, boolean> }> {
  const status = await request('ios.permission.NOTIFICATIONS');
  return {
    status,
    settings: { alert: status === RESULTS.GRANTED, badge: status === RESULTS.GRANTED, sound: status === RESULTS.GRANTED },
  };
}

export async function openSettings(_type?: string): Promise<void> {
  openSettingsCallCount += 1;
}

export async function openPhotoPicker(): Promise<void> {}

export const RNPermissions = {
  PERMISSIONS,
  RESULTS,
  check,
  request,
  checkMultiple,
  requestMultiple,
  checkNotifications,
  requestNotifications,
  openSettings,
  openPhotoPicker,
  setMockPermissionResult,
  getOpenSettingsCallCount,
  resetPermissionsState,
};

// ============================================================================
// 5. react-native-fs (Sandboxed Virtual Filesystem)
// ============================================================================

export const DocumentDirectoryPath = '/openpeach-vfs/Documents';
export const CachesDirectoryPath = '/openpeach-vfs/Caches';
export const TemporaryDirectoryPath = '/openpeach-vfs/tmp';
export const MainBundlePath = '/openpeach-vfs/Bundle';
export const LibraryDirectoryPath = '/openpeach-vfs/Library';
export const ExternalDirectoryPath = '/openpeach-vfs/External';
export const DownloadDirectoryPath = '/openpeach-vfs/Downloads';

interface VirtualFsEntry {
  kind: 'file' | 'dir';
  data?: Uint8Array;
  mtime: Date;
}

const vfsEntries = new Map<string, VirtualFsEntry>();

function initDefaultVfsDirs(): void {
  const now = new Date();
  for (const dir of [
    '/',
    '/openpeach-vfs',
    DocumentDirectoryPath,
    CachesDirectoryPath,
    TemporaryDirectoryPath,
    MainBundlePath,
    LibraryDirectoryPath,
    ExternalDirectoryPath,
    DownloadDirectoryPath,
  ]) {
    if (!vfsEntries.has(dir)) {
      vfsEntries.set(dir, { kind: 'dir', mtime: now });
    }
  }
}
initDefaultVfsDirs();

function normalizeVfsPath(p: string): string {
  const stripped = String(p || '/').replace(/^file:\/\//i, '');
  const parts = stripped.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  const resolved: string[] = [];
  for (const seg of parts) {
    if (seg === '..') resolved.pop();
    else resolved.push(seg);
  }
  return '/' + resolved.join('/');
}

function ensureParentDirs(normalizedPath: string): void {
  const parts = normalizedPath.split('/').filter(Boolean);
  let cur = '';
  const now = new Date();
  for (let i = 0; i < parts.length - 1; i++) {
    cur += '/' + parts[i]!;
    if (!vfsEntries.has(cur)) {
      vfsEntries.set(cur, { kind: 'dir', mtime: now });
    }
  }
}

export interface RNFSReadDirItem {
  name: string;
  path: string;
  size: number;
  mtime: Date;
  ctime: Date;
  isFile: () => boolean;
  isDirectory: () => boolean;
}

export async function mkdir(filepath: string, _options?: Record<string, unknown>): Promise<void> {
  const norm = normalizeVfsPath(filepath);
  ensureParentDirs(norm);
  vfsEntries.set(norm, { kind: 'dir', mtime: new Date() });
}

export async function exists(filepath: string): Promise<boolean> {
  return vfsEntries.has(normalizeVfsPath(filepath));
}

export async function writeFile(
  filepath: string,
  contents: string,
  encoding: 'utf8' | 'base64' | 'ascii' = 'utf8',
): Promise<void> {
  const norm = normalizeVfsPath(filepath);
  ensureParentDirs(norm);
  const buf =
    encoding === 'base64'
      ? Buffer.from(contents, 'base64')
      : Buffer.from(contents, encoding === 'ascii' ? 'latin1' : 'utf8');
  vfsEntries.set(norm, { kind: 'file', data: new Uint8Array(buf), mtime: new Date() });
}

export async function appendFile(
  filepath: string,
  contents: string,
  encoding: 'utf8' | 'base64' | 'ascii' = 'utf8',
): Promise<void> {
  const norm = normalizeVfsPath(filepath);
  const existing = vfsEntries.get(norm);
  const addition =
    encoding === 'base64'
      ? Buffer.from(contents, 'base64')
      : Buffer.from(contents, encoding === 'ascii' ? 'latin1' : 'utf8');
  if (existing && existing.kind === 'file' && existing.data) {
    const merged = new Uint8Array(existing.data.byteLength + addition.byteLength);
    merged.set(existing.data, 0);
    merged.set(addition, existing.data.byteLength);
    vfsEntries.set(norm, { kind: 'file', data: merged, mtime: new Date() });
  } else {
    ensureParentDirs(norm);
    vfsEntries.set(norm, { kind: 'file', data: new Uint8Array(addition), mtime: new Date() });
  }
}

export async function readFile(
  filepath: string,
  encoding: 'utf8' | 'base64' | 'ascii' = 'utf8',
): Promise<string> {
  const norm = normalizeVfsPath(filepath);
  const entry = vfsEntries.get(norm);
  if (!entry || entry.kind !== 'file') {
    throw new Error(`ENOENT: no such file, open '${filepath}'`);
  }
  const buf = Buffer.from(entry.data ?? new Uint8Array());
  if (encoding === 'base64') return buf.toString('base64');
  if (encoding === 'ascii') return buf.toString('latin1');
  return buf.toString('utf8');
}

export async function unlink(filepath: string): Promise<void> {
  const norm = normalizeVfsPath(filepath);
  if (!vfsEntries.has(norm)) {
    throw new Error(`ENOENT: no such file or directory, unlink '${filepath}'`);
  }
  const prefix = norm === '/' ? '/' : `${norm}/`;
  for (const key of Array.from(vfsEntries.keys())) {
    if (key === norm || key.startsWith(prefix)) {
      vfsEntries.delete(key);
    }
  }
}

export async function readdir(dirpath: string): Promise<string[]> {
  const norm = normalizeVfsPath(dirpath);
  const dir = vfsEntries.get(norm);
  if (!dir || dir.kind !== 'dir') {
    throw new Error(`ENOENT: no such directory, scandir '${dirpath}'`);
  }
  const prefix = norm === '/' ? '/' : `${norm}/`;
  const names = new Set<string>();
  for (const key of vfsEntries.keys()) {
    if (key === norm || !key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const first = rest.split('/')[0];
    if (first) names.add(first);
  }
  return Array.from(names).sort();
}

export async function readDir(dirpath: string): Promise<RNFSReadDirItem[]> {
  const norm = normalizeVfsPath(dirpath);
  const names = await readdir(norm);
  const prefix = norm === '/' ? '/' : `${norm}/`;
  return names.map((name) => {
    const full = `${prefix}${name}`;
    const entry = vfsEntries.get(full)!;
    const isDir = entry.kind === 'dir';
    return {
      name,
      path: full,
      size: entry.data?.byteLength ?? 0,
      mtime: entry.mtime,
      ctime: entry.mtime,
      isFile: () => !isDir,
      isDirectory: () => isDir,
    };
  });
}

export async function stat(filepath: string): Promise<{
  path: string;
  size: number;
  mtime: Date;
  ctime: Date;
  isFile: () => boolean;
  isDirectory: () => boolean;
}> {
  const norm = normalizeVfsPath(filepath);
  const entry = vfsEntries.get(norm);
  if (!entry) {
    throw new Error(`ENOENT: no such file or directory, stat '${filepath}'`);
  }
  const isDir = entry.kind === 'dir';
  return {
    path: norm,
    size: entry.data?.byteLength ?? 0,
    mtime: entry.mtime,
    ctime: entry.mtime,
    isFile: () => !isDir,
    isDirectory: () => isDir,
  };
}

export async function copyFile(from: string, to: string): Promise<void> {
  const normFrom = normalizeVfsPath(from);
  const normTo = normalizeVfsPath(to);
  const entry = vfsEntries.get(normFrom);
  if (!entry || entry.kind !== 'file') {
    throw new Error(`ENOENT: no such file, copyFile '${from}'`);
  }
  ensureParentDirs(normTo);
  vfsEntries.set(normTo, {
    kind: 'file',
    data: entry.data ? entry.data.slice() : new Uint8Array(),
    mtime: new Date(),
  });
}

export async function moveFile(from: string, to: string): Promise<void> {
  await copyFile(from, to);
  await unlink(from);
}

export async function hash(filepath: string, algorithm: string): Promise<string> {
  const norm = normalizeVfsPath(filepath);
  const entry = vfsEntries.get(norm);
  if (!entry || entry.kind !== 'file') {
    throw new Error(`ENOENT: no such file, hash '${filepath}'`);
  }
  return createHash(mapCryptoAlgorithm(algorithm))
    .update(entry.data ?? new Uint8Array())
    .digest('hex');
}

export function resetReactNativeFS(): void {
  vfsEntries.clear();
  initDefaultVfsDirs();
}

export const RNFS = {
  DocumentDirectoryPath,
  CachesDirectoryPath,
  TemporaryDirectoryPath,
  MainBundlePath,
  LibraryDirectoryPath,
  ExternalDirectoryPath,
  DownloadDirectoryPath,
  mkdir,
  exists,
  writeFile,
  appendFile,
  readFile,
  unlink,
  readdir,
  readDir,
  stat,
  copyFile,
  moveFile,
  hash,
  resetReactNativeFS,
};

// ============================================================================
// 6. @sentry/react-native (QA-Inspectable Observability Runtime)
// ============================================================================

export type SentrySeverityLevel = 'fatal' | 'error' | 'warning' | 'log' | 'info' | 'debug';

export interface SentryBreadcrumb {
  type?: string;
  level?: SentrySeverityLevel;
  category?: string;
  message?: string;
  data?: Record<string, unknown>;
  timestamp?: number;
}

export interface SentryInitOptions {
  dsn?: string;
  release?: string;
  environment?: string;
  tracesSampleRate?: number;
  enabled?: boolean;
  debug?: boolean;
  integrations?: unknown[];
  [key: string]: unknown;
}

export interface SentryCapturedEvent {
  eventId: string;
  timestamp: number;
  level: SentrySeverityLevel;
  kind: 'exception' | 'message' | 'event';
  message?: string;
  exception?: {
    name: string;
    message: string;
    stack?: string;
  };
  breadcrumbs: SentryBreadcrumb[];
  tags: Record<string, string>;
  extra: Record<string, unknown>;
  user: Record<string, unknown> | null;
  contexts: Record<string, Record<string, unknown>>;
  raw?: unknown;
}

let sentryInitOptions: SentryInitOptions | null = null;
let sentryCapturedEvents: SentryCapturedEvent[] = [];
let sentryBreadcrumbs: SentryBreadcrumb[] = [];
let sentryUser: Record<string, unknown> | null = null;
let sentryTags: Record<string, string> = {};
let sentryExtra: Record<string, unknown> = {};
let sentryContexts: Record<string, Record<string, unknown>> = {};

function makeEventId(): string {
  return randomUUID().replace(/-/g, '');
}

export function init(options: SentryInitOptions = {}): void {
  sentryInitOptions = { ...options };
}

export function addBreadcrumb(breadcrumb: SentryBreadcrumb): void {
  sentryBreadcrumbs.push({
    ...breadcrumb,
    timestamp: breadcrumb.timestamp ?? Date.now() / 1000,
  });
  if (sentryBreadcrumbs.length > 100) {
    sentryBreadcrumbs = sentryBreadcrumbs.slice(-100);
  }
}

export function setUser(user: Record<string, unknown> | null): void {
  sentryUser = user ? { ...user } : null;
}

export function setTag(key: string, value: string): void {
  sentryTags[key] = String(value);
}

export function setTags(tags: Record<string, string>): void {
  for (const [k, v] of Object.entries(tags)) {
    sentryTags[k] = String(v);
  }
}

export function setExtra(key: string, value: unknown): void {
  sentryExtra[key] = value;
}

export function setExtras(extras: Record<string, unknown>): void {
  Object.assign(sentryExtra, extras);
}

export function setContext(name: string, context: Record<string, unknown> | null): void {
  if (context === null) {
    delete sentryContexts[name];
  } else {
    sentryContexts[name] = { ...context };
  }
}

export function captureException(error: unknown, _hint?: unknown): string {
  const eventId = makeEventId();
  if (sentryInitOptions?.enabled === false) return eventId;
  const errObj = error instanceof Error ? error : new Error(String(error));
  sentryCapturedEvents.push({
    eventId,
    timestamp: Date.now(),
    level: 'error',
    kind: 'exception',
    exception: {
      name: errObj.name || 'Error',
      message: errObj.message,
      stack: errObj.stack,
    },
    breadcrumbs: sentryBreadcrumbs.map((b) => ({ ...b })),
    tags: { ...sentryTags },
    extra: { ...sentryExtra },
    user: sentryUser ? { ...sentryUser } : null,
    contexts: { ...sentryContexts },
    raw: error,
  });
  return eventId;
}

export function captureMessage(
  message: string,
  captureContext?: SentrySeverityLevel | { level?: SentrySeverityLevel; tags?: Record<string, string>; extra?: Record<string, unknown> },
): string {
  const eventId = makeEventId();
  if (sentryInitOptions?.enabled === false) return eventId;
  const level: SentrySeverityLevel =
    typeof captureContext === 'string' ? captureContext : (captureContext?.level ?? 'info');
  const tags =
    typeof captureContext === 'object' && captureContext?.tags
      ? { ...sentryTags, ...captureContext.tags }
      : { ...sentryTags };
  const extra =
    typeof captureContext === 'object' && captureContext?.extra
      ? { ...sentryExtra, ...captureContext.extra }
      : { ...sentryExtra };
  sentryCapturedEvents.push({
    eventId,
    timestamp: Date.now(),
    level,
    kind: 'message',
    message: String(message),
    breadcrumbs: sentryBreadcrumbs.map((b) => ({ ...b })),
    tags,
    extra,
    user: sentryUser ? { ...sentryUser } : null,
    contexts: { ...sentryContexts },
  });
  return eventId;
}

export function captureEvent(event: Record<string, unknown>): string {
  const eventId = makeEventId();
  if (sentryInitOptions?.enabled === false) return eventId;
  sentryCapturedEvents.push({
    eventId,
    timestamp: Date.now(),
    level: (event.level as SentrySeverityLevel) ?? 'info',
    kind: 'event',
    message: typeof event.message === 'string' ? event.message : undefined,
    breadcrumbs: sentryBreadcrumbs.map((b) => ({ ...b })),
    tags: { ...sentryTags },
    extra: { ...sentryExtra },
    user: sentryUser ? { ...sentryUser } : null,
    contexts: { ...sentryContexts },
    raw: event,
  });
  return eventId;
}

const currentScopeApi = {
  setUser,
  setTag,
  setTags,
  setExtra,
  setExtras,
  setContext,
  addBreadcrumb,
  clear() {
    sentryBreadcrumbs = [];
    sentryUser = null;
    sentryTags = {};
    sentryExtra = {};
    sentryContexts = {};
  },
};

export function getCurrentScope() {
  return currentScopeApi;
}

export function configureScope(callback: (scope: typeof currentScopeApi) => void): void {
  callback(currentScopeApi);
}

export function withScope<T>(callback: (scope: typeof currentScopeApi) => T): T {
  const prevTags = { ...sentryTags };
  const prevExtra = { ...sentryExtra };
  const prevUser = sentryUser ? { ...sentryUser } : null;
  try {
    return callback(currentScopeApi);
  } finally {
    sentryTags = prevTags;
    sentryExtra = prevExtra;
    sentryUser = prevUser;
  }
}

export class SentryErrorBoundary extends React.Component<
  { fallback?: ReactNode | ((props: { error: unknown; resetError: () => void }) => ReactNode); children?: ReactNode },
  { hasError: boolean; error: unknown }
> {
  constructor(props: {
    fallback?: ReactNode | ((props: { error: unknown; resetError: () => void }) => ReactNode);
    children?: ReactNode;
  }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: unknown) {
    return { hasError: true, error };
  }

  override componentDidCatch(error: unknown) {
    captureException(error);
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      const fb = this.props.fallback;
      if (typeof fb === 'function') {
        return fb({
          error: this.state.error,
          resetError: () => this.setState({ hasError: false, error: null }),
        });
      }
      return fb ?? null;
    }
    return this.props.children ?? null;
  }
}

export function wrap<P extends Record<string, unknown>>(
  RootComponent: ComponentType<P>,
): ComponentType<P> {
  const Wrapped = (props: P) =>
    React.createElement(
      SentryErrorBoundary,
      null,
      React.createElement(RootComponent as ComponentType<any>, props),
    );
  Wrapped.displayName = `Sentry.wrap(${RootComponent.displayName || RootComponent.name || 'Component'})`;
  return Wrapped;
}

export function TouchEventBoundary(props: { children?: ReactNode }): ReactNode {
  return props.children ?? null;
}

export class ReactNavigationInstrumentation {
  registerNavigationContainer(_ref: unknown): void {}
}

export function reactNavigationIntegration(_opts?: Record<string, unknown>) {
  return {
    name: 'ReactNavigation',
    registerNavigationContainer(_ref: unknown): void {},
  };
}

export function mobileReplayIntegration(_opts?: Record<string, unknown>) {
  return { name: 'MobileReplay' };
}

export function getSentryCapturedEvents(): readonly SentryCapturedEvent[] {
  return [...sentryCapturedEvents];
}

export function getSentryBreadcrumbs(): readonly SentryBreadcrumb[] {
  return [...sentryBreadcrumbs];
}

export function getSentryInitOptions(): SentryInitOptions | null {
  return sentryInitOptions ? { ...sentryInitOptions } : null;
}

export function resetSentryState(): void {
  sentryInitOptions = null;
  sentryCapturedEvents = [];
  sentryBreadcrumbs = [];
  sentryUser = null;
  sentryTags = {};
  sentryExtra = {};
  sentryContexts = {};
}

export const Sentry = {
  init,
  captureException,
  captureMessage,
  captureEvent,
  addBreadcrumb,
  setUser,
  setTag,
  setTags,
  setExtra,
  setExtras,
  setContext,
  withScope,
  configureScope,
  getCurrentScope,
  wrap,
  ErrorBoundary: SentryErrorBoundary,
  TouchEventBoundary,
  ReactNavigationInstrumentation,
  reactNavigationIntegration,
  mobileReplayIntegration,
  getSentryCapturedEvents,
  getSentryBreadcrumbs,
  getSentryInitOptions,
  resetSentryState,
};

export default {
  ExpoCrypto,
  Keychain,
  ExpoAuthSession,
  RNPermissions,
  RNFS,
  Sentry,
};
