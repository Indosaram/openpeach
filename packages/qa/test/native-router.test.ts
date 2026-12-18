import { describe, expect, test } from 'bun:test';
import { IosNativeVerifyBackend, type ProcessRunner } from '../src/native-ios-backend';
import {
  NativeRouterUnavailableError,
  resolveNativeVerifyBackend,
} from '../src/native-router';
import { RemoteMacVerifyBackend } from '../src/remote-mac-client';
import { XenoCiVerifyBackend, type CommandRunner } from '../src/xenoci-backend';

function mockProcessRunner(available: boolean): ProcessRunner {
  return {
    async run(cmd) {
      if (available && (cmd === 'xcodebuild' || cmd === 'xcrun')) {
        return {
          exitCode: 0,
          stdout: cmd === 'xcodebuild' ? 'Xcode 16.2\n' : '{"devices":{}}\n',
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      }
      return {
        exitCode: 127,
        stdout: '',
        stderr: `${cmd}: not found`,
        timedOut: false,
        aborted: false,
        durationMs: 5,
      };
    },
  };
}

function mockCommandRunner(boxAvailable: boolean): CommandRunner {
  return {
    async run(cmd, args) {
      if (boxAvailable && cmd === 'box' && args[0] === '--version') {
        return {
          exitCode: 0,
          stdout: 'box 1.4.0\n',
          stderr: '',
          timedOut: false,
          aborted: false,
          durationMs: 5,
        };
      }
      return {
        exitCode: 127,
        stdout: '',
        stderr: `${cmd}: not found`,
        timedOut: false,
        aborted: false,
        durationMs: 5,
      };
    },
  };
}

describe('resolveNativeVerifyBackend (OS-aware 4-way router)', () => {
  test('auto on darwin with Xcode available routes to local', async () => {
    const resolved = await resolveNativeVerifyBackend({
      backend: 'auto',
      hostPlatform: 'darwin',
      localOptions: { runner: mockProcessRunner(true) },
      xenociOptions: { runner: mockCommandRunner(true) },
    });

    expect(resolved.mode).toBe('local');
    expect(resolved.backend).toBeInstanceOf(IosNativeVerifyBackend);
  });

  test('auto on linux with XenoCI Box available routes to xenoci', async () => {
    const resolved = await resolveNativeVerifyBackend({
      backend: 'auto',
      hostPlatform: 'linux',
      localOptions: { runner: mockProcessRunner(false) },
      xenociOptions: { runner: mockCommandRunner(true) },
    });

    expect(resolved.mode).toBe('xenoci');
    expect(resolved.backend).toBeInstanceOf(XenoCiVerifyBackend);
  });

  test('auto on darwin without Xcode falls back to xenoci when Box is available', async () => {
    const resolved = await resolveNativeVerifyBackend({
      backend: 'auto',
      hostPlatform: 'darwin',
      localOptions: { runner: mockProcessRunner(false) },
      xenociOptions: { runner: mockCommandRunner(true) },
    });

    expect(resolved.mode).toBe('xenoci');
    expect(resolved.backend).toBeInstanceOf(XenoCiVerifyBackend);
  });

  test('auto with remoteUrl routes to remote even on darwin with local Xcode', async () => {
    const resolved = await resolveNativeVerifyBackend({
      backend: 'auto',
      hostPlatform: 'darwin',
      remoteUrl: 'https://mac-worker.example.ts.net:4321',
      remoteToken: 'test-worker-token-1234',
      localOptions: { runner: mockProcessRunner(true) },
      xenociOptions: { runner: mockCommandRunner(true) },
    });

    expect(resolved.mode).toBe('remote');
    expect(resolved.backend).toBeInstanceOf(RemoteMacVerifyBackend);
  });

  test('auto on linux without Box or remoteUrl throws neutral NativeRouterUnavailableError naming both options', async () => {
    let caught: unknown;
    try {
      await resolveNativeVerifyBackend({
        backend: 'auto',
        hostPlatform: 'linux',
        localOptions: { runner: mockProcessRunner(false) },
        xenociOptions: { runner: mockCommandRunner(false) },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(NativeRouterUnavailableError);
    const routerErr = caught as NativeRouterUnavailableError;
    expect(routerErr.code).toBe('NO_BACKEND_AVAILABLE');
    expect(routerErr.hostPlatform).toBe('linux');
    expect(routerErr.requestedBackend).toBe('auto');
    expect(routerErr.message).toContain('@xenoci/box');
    expect(routerErr.message).toContain('openpeach worker');
    expect(routerErr.hints.xenoci).toContain('box login');
    expect(routerErr.hints.byoRemote).toContain('openpeach worker');
  });

  test('explicit --backend local fails fast on non-macOS naming both xenoci and remote', async () => {
    let caught: unknown;
    try {
      await resolveNativeVerifyBackend({
        backend: 'local',
        hostPlatform: 'win32',
        localOptions: { runner: mockProcessRunner(true) },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(NativeRouterUnavailableError);
    const routerErr = caught as NativeRouterUnavailableError;
    expect(routerErr.code).toBe('LOCAL_UNAVAILABLE');
    expect(routerErr.message).toContain('--backend xenoci');
    expect(routerErr.message).toContain('--remote <url>');
    expect(routerErr.message).toContain('openpeach worker');
  });

  test('explicit --backend local succeeds on darwin when Xcode is available', async () => {
    const resolved = await resolveNativeVerifyBackend({
      backend: 'local',
      hostPlatform: 'darwin',
      localOptions: { runner: mockProcessRunner(true) },
    });

    expect(resolved.mode).toBe('local');
    expect(resolved.backend).toBeInstanceOf(IosNativeVerifyBackend);
  });

  test('explicit --backend remote enforces remoteUrl and remoteToken', async () => {
    await expect(
      resolveNativeVerifyBackend({
        backend: 'remote',
        hostPlatform: 'linux',
      }),
    ).rejects.toMatchObject({
      name: 'NativeRouterUnavailableError',
      code: 'REMOTE_URL_MISSING',
    });

    await expect(
      resolveNativeVerifyBackend({
        backend: 'remote',
        hostPlatform: 'linux',
        remoteUrl: 'https://mac.local:4321',
      }),
    ).rejects.toMatchObject({
      name: 'NativeRouterUnavailableError',
      code: 'REMOTE_TOKEN_MISSING',
    });

    const resolved = await resolveNativeVerifyBackend({
      backend: 'remote',
      hostPlatform: 'linux',
      remoteUrl: 'https://mac.local:4321',
      remoteToken: 'secret-token-value',
    });
    expect(resolved.mode).toBe('remote');
    expect(resolved.backend).toBeInstanceOf(RemoteMacVerifyBackend);
  });

  test('explicit --backend xenoci resolves when Box is available and fails cleanly when missing', async () => {
    const resolved = await resolveNativeVerifyBackend({
      backend: 'xenoci',
      hostPlatform: 'darwin',
      xenociOptions: { runner: mockCommandRunner(true) },
    });
    expect(resolved.mode).toBe('xenoci');
    expect(resolved.backend).toBeInstanceOf(XenoCiVerifyBackend);

    await expect(
      resolveNativeVerifyBackend({
        backend: 'xenoci',
        hostPlatform: 'linux',
        xenociOptions: { runner: mockCommandRunner(false) },
      }),
    ).rejects.toMatchObject({
      name: 'NativeRouterUnavailableError',
      code: 'XENOCI_UNAVAILABLE',
    });
  });
});
