/**
 * OpenPeach QA — OS-Aware Smart Native Build Router (`resolveNativeVerifyBackend`)
 *
 * Deterministically selects the native iOS verification backend based on
 * explicit `--backend` flags, `--remote` configuration, host OS (`darwin` vs
 * Linux/Windows), local `xcodebuild`/`simctl` availability, and XenoCI Box
 * CLI availability — keeping BYO `openpeach worker` and XenoCI as equal,
 * zero-lock-in options.
 */

import {
  IosNativeVerifyBackend,
  type IosNativeVerifyBackendOptions,
} from './native-ios-backend';
import type {
  NativeBackendProvider,
  NativeExecutionMode,
  NativePlatform,
  NativeVerifyBackend,
} from './native-verify-types';
import {
  RemoteMacVerifyBackend,
  type RemoteMacVerifyBackendOptions,
} from './remote-mac-client';
import {
  XenoCiVerifyBackend,
  type XenoCiVerifyBackendOptions,
} from './xenoci-backend';

// ---------------------------------------------------------------------------
// Neutral Setup Hints (Zero Vendor Lock-In)
// ---------------------------------------------------------------------------

export const XENOCI_SETUP_HINT =
  'XenoCI Box managed Mac: `npm i -g @xenoci/box && box login` (then run with `--backend xenoci` or `--backend auto`)';

export const BYO_REMOTE_WORKER_HINT =
  'BYO Remote Mac worker: run `openpeach worker --token <secret>` on your Mac, then pass `--remote <url> --token <secret>`';

// ---------------------------------------------------------------------------
// Error Type
// ---------------------------------------------------------------------------

export type NativeRouterUnavailableCode =
  | 'LOCAL_UNAVAILABLE'
  | 'REMOTE_URL_MISSING'
  | 'REMOTE_TOKEN_MISSING'
  | 'XENOCI_UNAVAILABLE'
  | 'NO_BACKEND_AVAILABLE';

export class NativeRouterUnavailableError extends Error {
  readonly code: NativeRouterUnavailableCode;
  readonly hostPlatform: NodeJS.Platform;
  readonly requestedBackend: NativeBackendProvider;
  readonly hints: {
    readonly xenoci: string;
    readonly byoRemote: string;
  };

  constructor(
    code: NativeRouterUnavailableCode,
    message: string,
    opts: {
      hostPlatform: NodeJS.Platform;
      requestedBackend: NativeBackendProvider;
    },
  ) {
    super(message);
    this.name = 'NativeRouterUnavailableError';
    this.code = code;
    this.hostPlatform = opts.hostPlatform;
    this.requestedBackend = opts.requestedBackend;
    this.hints = {
      xenoci: XENOCI_SETUP_HINT,
      byoRemote: BYO_REMOTE_WORKER_HINT,
    };
  }
}

// ---------------------------------------------------------------------------
// Router Options & Result
// ---------------------------------------------------------------------------

export interface ResolveNativeBackendOptions {
  /** Requested backend mode (default: 'auto') */
  backend?: NativeBackendProvider;
  /** Target native platform (default: 'ios') */
  platform?: NativePlatform;
  /** Host OS platform override for deterministic testing (default: process.platform) */
  hostPlatform?: NodeJS.Platform;
  /** BYO Remote Mac worker URL (e.g. https://mac.example.ts.net:4321) */
  remoteUrl?: string;
  /** BYO Remote Mac worker Bearer token */
  remoteToken?: string;
  /** Options forwarded to `IosNativeVerifyBackend` */
  localOptions?: IosNativeVerifyBackendOptions;
  /** Extra options forwarded to `RemoteMacVerifyBackend` */
  remoteOptions?: Omit<
    RemoteMacVerifyBackendOptions,
    'remoteUrl' | 'token' | 'platform'
  >;
  /** Options forwarded to `XenoCiVerifyBackend` */
  xenociOptions?: XenoCiVerifyBackendOptions;
  /** Injectable backend instances for unit/E2E tests or daemon caching */
  backends?: {
    local?: NativeVerifyBackend;
    remote?: NativeVerifyBackend;
    xenoci?: NativeVerifyBackend;
  };
}

export interface ResolvedNativeBackend {
  mode: NativeExecutionMode;
  backend: NativeVerifyBackend;
  reason: string;
}

function buildNeutralOptionsBlock(): string {
  return [
    'Available native iOS build options:',
    `  1. ${XENOCI_SETUP_HINT}`,
    `  2. ${BYO_REMOTE_WORKER_HINT}`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Deterministic 4-Way Native Build Router
// ---------------------------------------------------------------------------

/**
 * Resolves the active `NativeVerifyBackend` using deterministic 4-way routing:
 *  1. `local`  -> `IosNativeVerifyBackend` (fails fast on non-macOS with both XenoCI & BYO worker hints)
 *  2. `remote` (or `auto` with `remoteUrl`) -> `RemoteMacVerifyBackend` (requires token)
 *  3. `xenoci` -> `XenoCiVerifyBackend`
 *  4. `auto`   -> remote (if `remoteUrl` set) -> local (if `darwin` + xcodebuild ok)
 *                 -> xenoci (if `XenoCiVerifyBackend.isAvailable()` ok)
 *                 -> `NativeRouterUnavailableError` naming both XenoCI Box and BYO `openpeach worker`
 */
export async function resolveNativeVerifyBackend(
  opts: ResolveNativeBackendOptions = {},
): Promise<ResolvedNativeBackend> {
  const requestedBackend: NativeBackendProvider = opts.backend ?? 'auto';
  const platform: NativePlatform = opts.platform ?? 'ios';
  const hostPlatform: NodeJS.Platform = opts.hostPlatform ?? process.platform;
  const remoteUrl = opts.remoteUrl?.trim() || undefined;
  const remoteToken = opts.remoteToken?.trim() || undefined;

  const createLocal = (): NativeVerifyBackend =>
    opts.backends?.local ??
    new IosNativeVerifyBackend({
      ...opts.localOptions,
      platform: hostPlatform,
    });

  const createRemote = (): NativeVerifyBackend => {
    if (opts.backends?.remote) {
      return opts.backends.remote;
    }
    if (!remoteUrl) {
      throw new NativeRouterUnavailableError(
        'REMOTE_URL_MISSING',
        `--backend remote requires --remote <url> (or OPENPEACH_REMOTE_URL).\n${buildNeutralOptionsBlock()}`,
        { hostPlatform, requestedBackend },
      );
    }
    if (!remoteToken) {
      throw new NativeRouterUnavailableError(
        'REMOTE_TOKEN_MISSING',
        `Remote Mac worker (${remoteUrl}) requires --token <secret> (or OPENPEACH_WORKER_TOKEN).\n${buildNeutralOptionsBlock()}`,
        { hostPlatform, requestedBackend },
      );
    }
    return new RemoteMacVerifyBackend({
      ...opts.remoteOptions,
      remoteUrl,
      token: remoteToken,
      platform,
    });
  };

  const createXenoCi = (): NativeVerifyBackend =>
    opts.backends?.xenoci ?? new XenoCiVerifyBackend(opts.xenociOptions);

  // 1. Explicit local
  if (requestedBackend === 'local') {
    if (hostPlatform !== 'darwin') {
      throw new NativeRouterUnavailableError(
        'LOCAL_UNAVAILABLE',
        `Local iOS native verification (--backend local) requires macOS with Xcode, but current host is "${hostPlatform}".\n${buildNeutralOptionsBlock()}`,
        { hostPlatform, requestedBackend },
      );
    }
    const localBackend = createLocal();
    const avail = await localBackend.isAvailable();
    if (!avail.ok) {
      throw new NativeRouterUnavailableError(
        'LOCAL_UNAVAILABLE',
        `${avail.reason ?? 'Local Xcode simulator backend is unavailable.'}\n${buildNeutralOptionsBlock()}`,
        { hostPlatform, requestedBackend },
      );
    }
    return {
      mode: 'local',
      backend: localBackend,
      reason: 'Explicit --backend local on macOS with Xcode available',
    };
  }

  // 2. Explicit remote
  if (requestedBackend === 'remote') {
    const remoteBackend = createRemote();
    return {
      mode: 'remote',
      backend: remoteBackend,
      reason: 'Explicit --backend remote (BYO Remote Mac worker)',
    };
  }

  // 3. Explicit xenoci
  if (requestedBackend === 'xenoci') {
    const xenociBackend = createXenoCi();
    const avail = await xenociBackend.isAvailable();
    if (!avail.ok) {
      throw new NativeRouterUnavailableError(
        'XENOCI_UNAVAILABLE',
        `${avail.reason ?? 'XenoCI Box CLI is unavailable.'}\n${buildNeutralOptionsBlock()}`,
        { hostPlatform, requestedBackend },
      );
    }
    return {
      mode: 'xenoci',
      backend: xenociBackend,
      reason: 'Explicit --backend xenoci (XenoCI Box managed Mac)',
    };
  }

  // 4. Auto routing: remote -> local (darwin + xcodebuild) -> xenoci -> unavailable error
  if (remoteUrl) {
    const remoteBackend = createRemote();
    return {
      mode: 'remote',
      backend: remoteBackend,
      reason: 'Auto-routed to BYO Remote Mac worker (--remote configured)',
    };
  }

  let localFailureReason: string | undefined;
  if (hostPlatform === 'darwin') {
    const localBackend = createLocal();
    const localAvail = await localBackend.isAvailable();
    if (localAvail.ok) {
      return {
        mode: 'local',
        backend: localBackend,
        reason: 'Auto-routed to local macOS Xcode simulator',
      };
    }
    localFailureReason = localAvail.reason;
  }

  const xenociBackend = createXenoCi();
  const xenociAvail = await xenociBackend.isAvailable();
  if (xenociAvail.ok) {
    return {
      mode: 'xenoci',
      backend: xenociBackend,
      reason: 'Auto-routed to XenoCI Box managed Mac',
    };
  }

  const summaryPrefix =
    hostPlatform === 'darwin'
      ? `No native iOS verification backend is ready on macOS (${localFailureReason ?? 'Xcode unavailable'} and XenoCI Box CLI not found).`
      : `No native iOS verification backend is configured on "${hostPlatform}" (local Xcode requires macOS, XenoCI Box CLI not found, and no --remote worker URL was provided).`;

  throw new NativeRouterUnavailableError(
    'NO_BACKEND_AVAILABLE',
    `${summaryPrefix}\n${buildNeutralOptionsBlock()}`,
    { hostPlatform, requestedBackend },
  );
}
