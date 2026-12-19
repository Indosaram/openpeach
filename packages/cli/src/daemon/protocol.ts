/**
 * @openpeach/cli — Frozen Localhost Bridge Daemon HTTP/WS/PNA Wire Protocol
 *
 * Shared constants, route patterns, and DTO contracts between `openpeach daemon`,
 * OS autostart installers, and the hybrid Browser Studio UI.
 */

import {
  REMOTE_STREAM_CONTENT_TYPE,
  type NativeBackendProvider,
  type NativeExecutionMode,
  type NativeVerifyProgressEvent,
  type NativeVerifyReport,
} from '../../../qa/src/native-verify-types.ts';

export type {
  NativeBackendProvider,
  NativeExecutionMode,
  NativeVerifyProgressEvent,
  NativeVerifyReport,
};

// ---------------------------------------------------------------------------
// Frozen Protocol Constants
// ---------------------------------------------------------------------------

export const DAEMON_PROTOCOL_VERSION = 1 as const;
export const DEFAULT_DAEMON_PORT = 4791;
export const DEFAULT_DAEMON_HOST = '127.0.0.1';
export const MIN_DAEMON_TOKEN_LENGTH = 16;
export const WS_TOKEN_SUBPROTOCOL_PREFIX = 'openpeach-token.';
export const DAEMON_STREAM_CONTENT_TYPE = REMOTE_STREAM_CONTENT_TYPE;

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://indosaram.github.io',
  'https://app.openpeach.dev',
] as const;

export const DAEMON_ROUTES = {
  HEALTH: '/api/daemon/health',
  PROJECTS: '/api/daemon/projects',
  PROJECT_BY_ID: '/api/daemon/projects/:id',
  PROJECT_ACTIVATE: '/api/daemon/projects/:id/activate',
  REMOTE_TEST: '/api/daemon/remote/test',
  REMOTE_PROFILES: '/api/daemon/remote/profiles',
  REMOTE_PROFILE_BY_ID: '/api/daemon/remote/profiles/:id',
  NATIVE_VERIFY: '/api/daemon/native-verify',
  NATIVE_VERIFY_JOB: '/api/daemon/native-verify/:jobId',
  NATIVE_VERIFY_STREAM: '/api/daemon/native-verify/:jobId/stream',
  NATIVE_VERIFY_ARTIFACT: '/api/daemon/native-verify/:jobId/artifacts/:name',
  WS: '/ws',
} as const;

// ---------------------------------------------------------------------------
// Health & Capabilities DTOs
// ---------------------------------------------------------------------------

export interface DaemonCapabilities {
  localXcode: boolean;
  xenociBox: boolean;
  remoteWorkerConfigured: boolean;
  xenociAuthHint?: 'env-token' | 'cli-installed' | 'missing';
}

export interface DaemonHealthResponse {
  ok: true;
  version: typeof DAEMON_PROTOCOL_VERSION;
  platform: string;
  arch: string;
  pid: number;
  activeProjectId: string | null;
  capabilities: DaemonCapabilities;
}

// ---------------------------------------------------------------------------
// Project Registry DTOs
// ---------------------------------------------------------------------------

export interface DaemonProjectEntry {
  id: string;
  name: string;
  rootPath: string;
  framework: string;
  lastOpenedAt: string;
}

export interface DaemonProjectListResponse {
  activeProjectId: string | null;
  projects: DaemonProjectEntry[];
}

export interface DaemonRegisterProjectRequest {
  rootPath: string;
  name?: string;
}

// ---------------------------------------------------------------------------
// Remote Worker Test & Profile DTOs
// ---------------------------------------------------------------------------

export interface DaemonRemoteTestRequest {
  remoteUrl: string;
  remoteToken?: string;
  profileId?: string;
}

export interface DaemonRemoteTestResponse {
  ok: boolean;
  statusCode?: number;
  protocolVersion?: number;
  platform?: string;
  latencyMs: number;
  error?: string;
}

export interface DaemonRemoteProfileSummary {
  id: string;
  name: string;
  url: string;
  hasToken: boolean;
  updatedAt: string;
}

export interface DaemonRemoteProfileUpsertRequest {
  id?: string;
  name: string;
  url: string;
  token?: string;
}

export interface DaemonRemoteProfileListResponse {
  profiles: DaemonRemoteProfileSummary[];
}

// ---------------------------------------------------------------------------
// Native Verify Job DTOs
// ---------------------------------------------------------------------------

export interface DaemonNativeVerifyStartRequest {
  projectId?: string;
  backend: NativeBackendProvider;
  scheme?: string;
  device?: string;
  remoteUrl?: string;
  remoteToken?: string;
  remoteProfileId?: string;
  profile?: boolean;
  deviceBuild?: boolean;
  allowNpx?: boolean;
}

export interface DaemonNativeVerifyStartResponse {
  jobId: string;
  resolvedBackend: NativeExecutionMode;
}

// ---------------------------------------------------------------------------
// Persisted Daemon State & Error DTOs
// ---------------------------------------------------------------------------

export interface DaemonStateFile {
  version: typeof DAEMON_PROTOCOL_VERSION;
  token: string;
  port?: number;
  host?: string;
  pid?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DaemonErrorResponse {
  ok?: false;
  error: string;
  code?: string;
}
