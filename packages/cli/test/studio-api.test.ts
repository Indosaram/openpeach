import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  countLineChanges,
  STUDIO_QUICK_MODS,
  STUDIO_TEMPLATES,
  StudioPathError,
  StudioPreviewBridge,
  StudioSession,
  StudioTunnelManager,
  buildLanUrl,
  detectLanIpv4,
  handleStudioApiRequest,
  renderQrSvg,
  renderTerminalQr,
  resolveLlmProvider,
} from '../src/studio-server.ts';

const tmpDirs: string[] = [];

function makeTempProject(initialFiles: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-studio-test-'));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(initialFiles)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('LAN discovery & QR rendering', () => {
  test('detectLanIpv4 prefers RFC1918 private IPv4 and skips loopback/IPv6', () => {
    const mockIfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      lo0: [
        { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' },
      ],
      en0: [
        { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: 'aa:bb:cc:dd:ee:ff', internal: false, scopeid: 4, cidr: 'fe80::1/64' },
        { address: '169.254.12.34', netmask: '255.255.0.0', family: 'IPv4', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: '169.254.12.34/16' },
        { address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: '192.168.1.42/24' },
      ],
    };

    expect(detectLanIpv4(mockIfaces)).toBe('192.168.1.42');
    expect(buildLanUrl(4173, '0.0.0.0', mockIfaces)).toBe('http://192.168.1.42:4173');
    expect(buildLanUrl(4173, undefined, mockIfaces)).toBe('http://192.168.1.42:4173');
    expect(buildLanUrl(4173, '127.0.0.1', mockIfaces)).toBeNull();
    expect(buildLanUrl(4173, 'localhost', mockIfaces)).toBeNull();
    expect(buildLanUrl(4173, '10.0.0.88', mockIfaces)).toBe('http://10.0.0.88:4173');
  });

  test('detectLanIpv4 returns null when only loopback interfaces exist', () => {
    const loopbackOnly: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      lo0: [
        { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' },
      ],
    };
    expect(detectLanIpv4(loopbackOnly)).toBeNull();
    expect(buildLanUrl(4173, '0.0.0.0', loopbackOnly)).toBeNull();
  });

  test('renderTerminalQr produces compact UTF-8 block QR code for LAN URLs', () => {
    const qr = renderTerminalQr('http://192.168.1.42:4173');
    expect(qr).not.toBeNull();
    expect(qr!.split('\n').length).toBeGreaterThanOrEqual(12);
    expect(/[█▀▄]/.test(qr!)).toBe(true);
  });
});

describe('StudioSession path confinement & file operations', () => {
  test('rejects path traversal, absolute paths, .git access, and escaping symlinks', () => {
    const outsideDir = makeTempProject({ 'secret.swift': 'let secret = "top-secret"' });
    const projectDir = makeTempProject({
      'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Text("Hi") } }\n',
    });

    // Create escaping symlink inside projectDir
    const escapeLink = path.join(projectDir, 'escape.swift');
    fs.symlinkSync(path.join(outsideDir, 'secret.swift'), escapeLink);

    // Create escaping directory symlink
    const escapeDirLink = path.join(projectDir, 'linked_out');
    fs.symlinkSync(outsideDir, escapeDirLink);

    const session = new StudioSession(projectDir);

    expect(() => session.readFile('../secret.swift')).toThrow(StudioPathError);
    expect(() => session.readFile('/etc/passwd')).toThrow(StudioPathError);
    expect(() => session.readFile('sub/../../secret.swift')).toThrow(StudioPathError);
    expect(() => session.readFile('escape.swift')).toThrow(StudioPathError);
    expect(() => session.readFile('linked_out/secret.swift')).toThrow(StudioPathError);
    expect(() => session.writeFile('../pwn.swift', 'bad')).toThrow(StudioPathError);
    expect(() => session.writeFile('/tmp/pwn.swift', 'bad')).toThrow(StudioPathError);
    expect(() => session.writeFile('linked_out/new.swift', 'bad')).toThrow(StudioPathError);
    expect(() => session.writeFile('.git/config', 'bad')).toThrow(StudioPathError);

    // listFiles must not include escaping symlinks
    expect(session.listFiles()).toEqual(['ContentView.swift']);
  });

  test('listFiles returns only .swift/.json and skips ignored directories', () => {
    const projectDir = makeTempProject({
      'App.swift': 'import SwiftUI\n',
      'Resources/config.json': '{"ok":true}',
      'README.md': '# ignore me',
      '.git/HEAD.json': '{}',
      '.build/debug.swift': '// ignored',
      '.swiftpm/state.json': '{}',
      'DerivedData/gen.swift': '// ignored',
      'node_modules/pkg/index.json': '{}',
      '.omo/state.json': '{}',
    });
    const session = new StudioSession(projectDir);
    expect(session.listFiles()).toEqual(['App.swift', 'Resources/config.json']);
  });

  test('writeFile and undo restore modified files and delete newly created files', () => {
    const projectDir = makeTempProject({
      'ContentView.swift': 'let version = 1\n',
    });
    const session = new StudioSession(projectDir);

    expect(session.canUndo).toBe(false);
    session.writeFile('ContentView.swift', 'let version = 2\n');
    expect(session.readFile('ContentView.swift')).toBe('let version = 2\n');
    expect(session.undoDepth).toBe(1);

    session.writeFile('NewHelper.swift', 'let helper = true\n');
    expect(session.listFiles()).toEqual(['ContentView.swift', 'NewHelper.swift']);
    expect(session.undoDepth).toBe(2);

    const undo1 = session.undo();
    expect(undo1.ok).toBe(true);
    expect(undo1.restoredPaths).toEqual(['NewHelper.swift']);
    expect(session.listFiles()).toEqual(['ContentView.swift']);

    const undo2 = session.undo();
    expect(undo2.ok).toBe(true);
    expect(undo2.restoredPaths).toEqual(['ContentView.swift']);
    expect(session.readFile('ContentView.swift')).toBe('let version = 1\n');
    expect(session.canUndo).toBe(false);
  });
});

describe('StudioSession Quick-Mods & Game Templates', () => {
  test('applies all 5 built-in Quick-Mods deterministically and supports 1-tap Undo', () => {
    const projectDir = makeTempProject();
    const session = new StudioSession(projectDir);
    session.scaffoldGameTemplate('powderline');

    const backflip = session.applyQuickMod('backflip-1000');
    expect(backflip.editedPaths).toContain('Tricks.swift');
    const tricksAfterBackflip = session.readFile('Tricks.swift');
    expect(tricksAfterBackflip).toContain('case .backflip: return 1000');
    expect(tricksAfterBackflip).toContain('"SUPER BACKFLIP!"');

    const moon = session.applyQuickMod('moon-gravity');
    expect(moon.editedPaths).toContain('ContentView.swift');
    expect(session.readFile('ContentView.swift')).toContain('let gravity: Double = 0.38');

    const night = session.applyQuickMod('aurora-night');
    expect(night.editedPaths).toContain('ContentView.swift');
    expect(session.readFile('ContentView.swift')).toContain('isNightMode: Bool = true');

    const turbo = session.applyQuickMod('turbo-speed');
    expect(turbo.editedPaths).toContain('ContentView.swift');
    expect(session.readFile('ContentView.swift')).toContain('let baseSpeed: Double = 384');

    const spin = session.applyQuickMod('spin-360');
    expect(spin.editedPaths).toContain('Tricks.swift');
    expect(session.readFile('Tricks.swift')).toContain('case .spin360: return 750');

    // Undo spin-360
    const undone = session.undo();
    expect(undone.ok).toBe(true);
    expect(session.readFile('Tricks.swift')).toContain('case .spin360: return 350');
  });

  test('Quick-Mod falls back cleanly on custom Swift apps without Powderline symbols', () => {
    const projectDir = makeTempProject({
      'MyCustomApp.swift': 'import SwiftUI\nstruct MyCustomApp: View { var body: some View { Text("Hello") } }\n',
    });
    const session = new StudioSession(projectDir);
    const res = session.applyQuickMod('backflip-1000');
    expect(res.editedPaths).toEqual(['MyCustomApp.swift']);
    expect(session.readFile('MyCustomApp.swift')).toContain('SUPER BACKFLIP!');
    expect(session.readFile('MyCustomApp.swift')).toContain('1000');
  });

  test('scaffolds neon-dodge and flappy-peach templates and undoes back to prior project', () => {
    const projectDir = makeTempProject({
      'OriginalApp.swift': 'import SwiftUI\n// original\n',
    });
    const session = new StudioSession(projectDir);

    const neon = session.scaffoldGameTemplate('neon-dodge');
    expect(neon.templateId).toBe('neon-dodge');
    expect(session.listFiles()).toEqual(['ContentView.swift', 'NeonDodgeApp.swift']);
    expect(session.readFile('ContentView.swift')).toContain('TimelineView(.animation)');
    expect(session.readFile('ContentView.swift')).toContain('DragGesture');

    const flappy = session.scaffoldGameTemplate('flappy-peach');
    expect(flappy.templateId).toBe('flappy-peach');
    expect(session.listFiles()).toEqual(['ContentView.swift', 'FlappyPeachApp.swift']);
    expect(session.readFile('ContentView.swift')).toContain('FLAPPY PEACH');

    // Undo back to neon-dodge
    session.undo();
    expect(session.listFiles()).toEqual(['ContentView.swift', 'NeonDodgeApp.swift']);

    // Undo back to OriginalApp.swift
    session.undo();
    expect(session.listFiles()).toEqual(['OriginalApp.swift']);
    expect(session.readFile('OriginalApp.swift')).toContain('// original');
  });
});

describe('StudioSession AI Chat-to-Code Engine', () => {
  test('returns graceful no-api-key fallback with suggested quick mods when unconfigured', async () => {
    const projectDir = makeTempProject({ 'ContentView.swift': 'let x = 1\n' });
    const session = new StudioSession(projectDir);

    const result = await session.chat({
      message: 'Make backflips worth 1000 points',
      env: {},
    });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('no-api-key');
    expect(result.edits).toEqual([]);
    expect(result.suggestedMods?.length).toBe(STUDIO_QUICK_MODS.length);
  });

  test('applies AI edit on happy path and supports undo', async () => {
    const projectDir = makeTempProject({
      'Tricks.swift': 'let backflipPoints = 500\n',
    });
    const session = new StudioSession(projectDir);

    const mockFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: 'Boosted backflip points to 2000!',
                  edits: [{ path: 'Tricks.swift', content: 'let backflipPoints = 2000\n' }],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as unknown as typeof fetch;

    let rebuildCount = 0;
    const result = await session.chat({
      message: 'Set backflip points to 2000',
      providerConfig: { provider: 'openai', apiKey: 'sk-test-123' },
      fetchFn: mockFetch,
      rebuild: async () => {
        rebuildCount += 1;
      },
    });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('chat');
    expect(result.provider).toBe('openai');
    expect(result.edits).toEqual(['Tricks.swift']);
    expect(result.repaired).toBe(false);
    expect(rebuildCount).toBe(1);
    expect(session.readFile('Tricks.swift')).toBe('let backflipPoints = 2000\n');

    session.undo();
    expect(session.readFile('Tricks.swift')).toBe('let backflipPoints = 500\n');
  });

  test('auto-repairs compile error on retry attempt and succeeds', async () => {
    const projectDir = makeTempProject({
      'Tricks.swift': 'let backflipPoints: Int = 500\n',
    });
    const session = new StudioSession(projectDir);

    const seenPrompts: string[] = [];
    let callIdx = 0;
    const mockFetch: typeof fetch = (async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      callIdx += 1;
      seenPrompts.push(String(init?.body ?? ''));
      if (callIdx === 1) {
        // First response has a Swift type error
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    reply: 'Updated points.',
                    edits: [{ path: 'Tricks.swift', content: 'let backflipPoints: Int = "broken"\n' }],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      // Second response fixes the type error
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: 'Fixed type mismatch and set backflip points to 1500.',
                  edits: [{ path: 'Tricks.swift', content: 'let backflipPoints: Int = 1500\n' }],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    let buildCalls = 0;
    const result = await session.chat({
      message: 'Make backflip 1500 points',
      providerConfig: { provider: 'openai', apiKey: 'sk-test-repair' },
      fetchFn: mockFetch,
      rebuild: async () => {
        buildCalls += 1;
        const src = session.readFile('Tricks.swift');
        if (src.includes('"broken"')) {
          throw new Error('Tricks.swift:1:27: error: cannot convert value of type String to specified type Int');
        }
      },
    });

    expect(result.ok).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.repairAttempts).toBe(1);
    expect(buildCalls).toBe(2);
    expect(seenPrompts.length).toBe(2);
    expect(seenPrompts[1]).toContain('cannot convert value of type String to specified type Int');
    expect(session.readFile('Tricks.swift')).toBe('let backflipPoints: Int = 1500\n');
  });

  test('rolls back to pre-edit snapshot when compile errors persist past max retries', async () => {
    const projectDir = makeTempProject({
      'Tricks.swift': 'let backflipPoints: Int = 500\n',
    });
    const session = new StudioSession(projectDir);

    let llmCalls = 0;
    const mockFetch: typeof fetch = (async () => {
      llmCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: `Attempt ${llmCalls}`,
                  edits: [{ path: 'Tricks.swift', content: `let broken_${llmCalls} = ???\n` }],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const result = await session.chat({
      message: 'Break the build',
      providerConfig: { provider: 'openai', apiKey: 'sk-test-fail' },
      fetchFn: mockFetch,
      maxRepairAttempts: 2,
      rebuild: async () => {
        throw new Error('Tricks.swift:1:1: error: expected expression');
      },
    });

    expect(result.ok).toBe(false);
    expect(result.mode).toBe('compile-error');
    expect(result.rolledBack).toBe(true);
    expect(result.repairAttempts).toBe(2);
    expect(llmCalls).toBe(3); // initial + 2 repair retries
    // Original playable file must remain intact!
    expect(session.readFile('Tricks.swift')).toBe('let backflipPoints: Int = 500\n');
    expect(session.canUndo).toBe(false);
  });

  test('resolves Anthropic and Gemini providers from env vars', () => {
    const anthropic = resolveLlmProvider(undefined, { ANTHROPIC_API_KEY: 'sk-ant-123' });
    expect(anthropic?.provider).toBe('anthropic');
    const gemini = resolveLlmProvider(undefined, { GEMINI_API_KEY: 'AIza-test' });
    expect(gemini?.provider).toBe('gemini');
  });
});

describe('handleStudioApiRequest REST API integration', () => {
  test('serves status, files, file R/W, quick-mod, undo, templates, and new-game endpoints', async () => {
    const projectDir = makeTempProject();
    const session = new StudioSession(projectDir);
    session.scaffoldGameTemplate('powderline');

    const broadcasts: Array<string | undefined> = [];
    const hooks = {
      lanUrl: 'http://192.168.1.42:4173',
      appName: 'PowderlineApp',
      device: 'iphone-17-pro',
      rebuild: async () => {},
      onReloadBroadcast: (changed?: string) => broadcasts.push(changed),
      env: {},
    };

    // GET /api/studio/status
    const statusRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/status'),
      '/api/studio/status',
      session,
      hooks
    );
    expect(statusRes!.status).toBe(200);
    const statusJson = (await statusRes!.json()) as { studioMode: boolean; lanUrl: string; files: string[] };
    expect(statusJson.studioMode).toBe(true);
    expect(statusJson.lanUrl).toBe('http://192.168.1.42:4173');
    expect(statusJson.files).toContain('Tricks.swift');

    // GET /api/studio/file?path=../etc/passwd -> 403
    const badRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file?path=../etc/passwd'),
      '/api/studio/file',
      session,
      hooks
    );
    expect(badRes!.status).toBe(403);

    // PUT /api/studio/file
    const putRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'Notes.json', content: '{"hello":"ios"}' }),
      }),
      '/api/studio/file',
      session,
      hooks
    );
    expect(putRes!.status).toBe(200);
    expect(broadcasts.length).toBe(1);

    // GET /api/studio/file?path=Notes.json
    const getRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file?path=Notes.json'),
      '/api/studio/file',
      session,
      hooks
    );
    const getJson = (await getRes!.json()) as { ok: boolean; content: string };
    expect(getJson.ok).toBe(true);
    expect(getJson.content).toBe('{"hello":"ios"}');

    // POST /api/studio/quick-mod
    const modRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/quick-mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modId: 'backflip-1000' }),
      }),
      '/api/studio/quick-mod',
      session,
      hooks
    );
    expect(modRes!.status).toBe(200);
    expect(session.readFile('Tricks.swift')).toContain('SUPER BACKFLIP!');

    // POST /api/studio/undo
    const undoRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/undo', { method: 'POST' }),
      '/api/studio/undo',
      session,
      hooks
    );
    expect(undoRes!.status).toBe(200);
    expect(session.readFile('Tricks.swift')).toContain('case .backflip: return 500');

    // GET /api/studio/templates
    const tplRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/templates'),
      '/api/studio/templates',
      session,
      hooks
    );
    const tplJson = (await tplRes!.json()) as { templates: Array<{ id: string }> };
    expect(tplJson.templates.map((t) => t.id)).toEqual(STUDIO_TEMPLATES.map((t) => t.id));

    // POST /api/studio/new-game
    const newGameRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/new-game', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId: 'neon-dodge' }),
      }),
      '/api/studio/new-game',
      session,
      hooks
    );
    expect(newGameRes!.status).toBe(200);
    expect(session.listFiles()).toContain('NeonDodgeApp.swift');

    // Non-studio path returns null
    const nonStudio = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/scene'),
      '/api/scene',
      session,
      hooks
    );
    expect(nonStudio).toBeNull();
  });

  test('blocks writes to Package.swift, Package.resolved, non-swift/json files, and case-insensitive .GIT / hidden dirs', async () => {
    const projectDir = makeTempProject({
      'ContentView.swift': 'import SwiftUI\n',
    });
    const session = new StudioSession(projectDir);

    expect(() => session.writeFile('Package.swift', '// rce')).toThrow(StudioPathError);
    expect(() => session.writeFile('package.swift', '// rce')).toThrow(StudioPathError);
    expect(() => session.writeFile('Package.resolved', '{}')).toThrow(StudioPathError);
    expect(() => session.writeFile('run.sh', '#!/bin/sh\n')).toThrow(StudioPathError);
    expect(() => session.writeFile('.GIT/config.json', '{}')).toThrow(StudioPathError);
    expect(() => session.writeFile('.Git/hooks/post.swift', '// bad')).toThrow(StudioPathError);
    expect(() => session.writeFile('.env.json', '{}')).toThrow(StudioPathError);
    expect(() => session.writeFile('DerivedData/gen.swift', '// bad')).toThrow(StudioPathError);
    expect(() => session.writeFile('.omo/state.json', '{}')).toThrow(StudioPathError);

    // Dangling directory symlink is rejected
    const danglingDirLink = path.join(projectDir, 'dangling_dir');
    fs.symlinkSync('/nonexistent-openpeach-outside-dir', danglingDirLink);
    expect(() => session.writeFile('dangling_dir/New.swift', 'let a = 1')).toThrow(StudioPathError);

    // Symlink cycle in listFiles does not stack-overflow
    fs.symlinkSync('.', path.join(projectDir, 'loop'));
    expect(session.listFiles()).toEqual(['ContentView.swift']);

    // Writing over a directory throws 400 StudioPathError instead of EISDIR
    fs.mkdirSync(path.join(projectDir, 'Sub.swift'));
    expect(() => session.writeFile('Sub.swift', 'let x = 1')).toThrow(StudioPathError);

    // REST API returns 403 for Package.swift and cross-site mutations
    const pkgPut = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'Package.swift', content: '// rce' }),
      }),
      '/api/studio/file',
      session
    );
    expect(pkgPut!.status).toBe(403);

    const crossSitePut = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ path: 'ContentView.swift', content: 'import SwiftUI\n' }),
      }),
      '/api/studio/file',
      session
    );
    expect(crossSitePut!.status).toBe(403);

    const badOriginPut = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Host: 'localhost:4173',
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ path: 'ContentView.swift', content: 'import SwiftUI\n' }),
      }),
      '/api/studio/file',
      session
    );
    expect(badOriginPut!.status).toBe(403);

    // Oversized payload returns 413
    const hugeRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/quick-mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modId: 'x'.repeat(20_000) }),
      }),
      '/api/studio/quick-mod',
      session
    );
    expect(hugeRes!.status).toBe(413);
  });

  test('returns 409 Conflict when a concurrent Studio mutation is already in progress', async () => {
    const projectDir = makeTempProject({
      'ContentView.swift': 'let x = 1\n',
    });
    const session = new StudioSession(projectDir);

    let releaseRebuild!: () => void;
    const rebuildStarted = new Promise<void>((resolve) => {
      releaseRebuild = resolve;
    });
    let resolveGate!: () => void;
    const rebuildGate = new Promise<void>((resolve) => {
      resolveGate = resolve;
    });

    const firstPromise = handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'ContentView.swift', content: 'let x = 2\n' }),
      }),
      '/api/studio/file',
      session,
      {
        rebuild: async () => {
          releaseRebuild();
          await rebuildGate;
        },
      }
    );

    await rebuildStarted;

    const secondRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/quick-mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modId: 'aurora-night' }),
      }),
      '/api/studio/quick-mod',
      session
    );
    expect(secondRes!.status).toBe(409);

    resolveGate();
    const firstRes = await firstPromise;
    expect(firstRes!.status).toBe(200);
    expect(session.isMutating).toBe(false);
  });

  test('rolls back disk edits when LLM provider throws mid-repair and redacts API key', async () => {
    const projectDir = makeTempProject({
      'Tricks.swift': 'let backflipPoints: Int = 500\n',
    });
    const session = new StudioSession(projectDir);

    const secretKey = 'AIzaSyTestSecretKey987654321';
    let callCount = 0;
    let seenGeminiHeader = null as string | null;
    let seenGeminiUrl = '';

    const mockFetch: typeof fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      callCount += 1;
      seenGeminiUrl = String(input);
      const headers = new Headers(init?.headers);
      seenGeminiHeader = headers.get('x-goog-api-key');
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        reply: 'Broken edit',
                        edits: [{ path: 'Tricks.swift', content: 'let backflipPoints: Int = "broken"\n' }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      // Mid-repair provider error echoing the secret key
      return new Response(`Upstream error for key=${secretKey} and raw ${secretKey}`, { status: 502 });
    }) as unknown as typeof fetch;

    let thrownMessage = '';
    try {
      await session.chat({
        message: 'Change backflip points',
        providerConfig: { provider: 'gemini', apiKey: secretKey },
        fetchFn: mockFetch,
        maxRepairAttempts: 2,
        rebuild: async () => {
          throw new Error('Tricks.swift:1: error: cannot convert String to Int');
        },
      });
    } catch (err) {
      thrownMessage = err instanceof Error ? err.message : String(err);
    }

    expect(callCount).toBe(2);
    expect(seenGeminiUrl).not.toContain(secretKey);
    expect(seenGeminiHeader).toBe(secretKey);
    expect(thrownMessage).toContain('Gemini API error (502)');
    expect(thrownMessage).not.toContain(secretKey);
    // Original file must be rolled back on disk and undo stack untouched
    expect(session.readFile('Tricks.swift')).toBe('let backflipPoints: Int = 500\n');
    expect(session.canUndo).toBe(false);
  });

  test('executes multi-step autonomous coding agent loop (search_code -> read_file -> write_file -> build_and_check fail -> write_file fix -> build_and_check ok -> reply) and supports 1-tap undo', async () => {
    const originalTricks = 'import Foundation\nlet backflipPoints: Int = 500\n';
    const projectDir = makeTempProject({
      'Tricks.swift': originalTricks,
      'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Text("Ski") } }\n',
    });
    const session = new StudioSession(projectDir);

    const seenBodies: string[] = [];
    let stepCall = 0;
    const mockFetch: typeof fetch = (async (_url: unknown, init?: RequestInit) => {
      stepCall += 1;
      const bodyStr = String(init?.body ?? '');
      seenBodies.push(bodyStr);

      let content: string;
      if (stepCall === 1) {
        content = JSON.stringify({
          thought: 'Find where backflipPoints is defined.',
          tool: 'search_code',
          args: { query: 'backflipPoints' },
        });
      } else if (stepCall === 2) {
        content = JSON.stringify({
          thought: 'Read Tricks.swift to inspect exact types.',
          tool: 'read_file',
          args: { path: 'Tricks.swift' },
        });
      } else if (stepCall === 3) {
        content = JSON.stringify({
          thought: 'Write initial edit (intentionally introduces type error).',
          tool: 'write_file',
          args: { path: 'Tricks.swift', content: 'import Foundation\nlet backflipPoints: Int = "oops"\n' },
        });
      } else if (stepCall === 4) {
        content = JSON.stringify({
          thought: 'Verify build with SwiftWasm compiler.',
          tool: 'build_and_check',
          args: {},
        });
      } else if (stepCall === 5) {
        content = JSON.stringify({
          thought: 'Fix type mismatch reported by build_and_check.',
          tool: 'write_file',
          args: { path: 'Tricks.swift', content: 'import Foundation\nlet backflipPoints: Int = 2500\n' },
        });
      } else if (stepCall === 6) {
        content = JSON.stringify({
          thought: 'Re-run build_and_check to confirm clean compile.',
          tool: 'build_and_check',
          args: {},
        });
      } else {
        content = JSON.stringify({
          reply: 'Updated backflipPoints to 2500 and verified a clean build.',
          edits: [],
        });
      }

      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: content }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    let rebuildCalls = 0;
    const result = await session.chat({
      message: 'Boost backflipPoints to 2500 and verify the build',
      providerConfig: { provider: 'anthropic', apiKey: 'sk-ant-agent-test' },
      fetchFn: mockFetch,
      rebuild: async () => {
        rebuildCalls += 1;
        const src = session.readFile('Tricks.swift');
        if (src.includes('"oops"')) {
          throw new Error('Tricks.swift:2:27: error: cannot convert value of type String to specified type Int');
        }
      },
    });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe('chat');
    expect(result.provider).toBe('anthropic');
    expect(result.edits).toEqual(['Tricks.swift']);
    expect(result.repaired).toBe(true);
    expect(result.agentSteps.length).toBe(6);
    expect(result.agentSteps.length).toBeGreaterThanOrEqual(4);
    expect(result.agentSteps.map((s) => s.tool)).toEqual([
      'search_code',
      'read_file',
      'write_file',
      'build_and_check',
      'write_file',
      'build_and_check',
    ]);
    expect(result.agentSteps[3]!.ok).toBe(false);
    expect(result.agentSteps[5]!.ok).toBe(true);
    expect(rebuildCalls).toBe(2);
    expect(seenBodies[4]).toContain('cannot convert value of type String to specified type Int');
    expect(session.readFile('Tricks.swift')).toBe('import Foundation\nlet backflipPoints: Int = 2500\n');

    // 1-tap undo restores original file from before the multi-step agent turn
    const undone = session.undo();
    expect(undone.ok).toBe(true);
    expect(session.readFile('Tricks.swift')).toBe(originalTricks);
  });

  test('supports native OpenAI tool_calls, enforces confinement on write_file/delete_file, and rolls back on mid-loop failure', async () => {
    const projectDir = makeTempProject({
      'ContentView.swift': 'let v = 1\n',
      'Legacy.swift': 'let old = true\n',
    });
    const session = new StudioSession(projectDir);

    let callIdx = 0;
    const mockFetch: typeof fetch = (async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    { id: 'tc_1', type: 'function', function: { name: 'list_files', arguments: '{}' } },
                    {
                      id: 'tc_2',
                      type: 'function',
                      function: { name: 'write_file', arguments: JSON.stringify({ path: 'Package.swift', content: '// blocked' }) },
                    },
                    {
                      id: 'tc_3',
                      type: 'function',
                      function: { name: 'delete_file', arguments: JSON.stringify({ path: 'Legacy.swift' }) },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: 'Removed Legacy.swift.',
                  edits: [],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const result = await session.chat({
      message: 'Clean up Legacy.swift',
      providerConfig: { provider: 'openai', apiKey: 'sk-openai-tools-test' },
      fetchFn: mockFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.agentSteps.map((s) => s.tool)).toEqual(['list_files', 'write_file', 'delete_file']);
    expect(result.agentSteps[1]!.ok).toBe(false); // Package.swift blocked
    expect(result.agentSteps[2]!.ok).toBe(true);
    expect(session.listFiles()).toEqual(['ContentView.swift']);

    // Undo restores deleted Legacy.swift
    session.undo();
    expect(session.listFiles()).toEqual(['ContentView.swift', 'Legacy.swift']);
    expect(session.readFile('Legacy.swift')).toBe('let old = true\n');
  });

  test('serves scannable SVG QR code at GET /api/studio/qr.svg and rejects arbitrary open QR relay text', async () => {
    const projectDir = makeTempProject({ 'ContentView.swift': 'let x = 1\n' });
    const session = new StudioSession(projectDir);
    const lanUrl = 'http://192.168.1.42:4173';

    const directSvg = renderQrSvg(lanUrl);
    expect(directSvg.startsWith('<svg ')).toBe(true);
    expect(directSvg).toContain('</svg>');

    const qrRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg'),
      '/api/studio/qr.svg',
      session,
      { getLanUrl: () => lanUrl }
    );
    expect(qrRes!.status).toBe(200);
    expect(qrRes!.headers.get('content-type')).toContain('image/svg+xml');
    const svgBody = await qrRes!.text();
    expect(svgBody.startsWith('<svg ')).toBe(true);
    expect(svgBody).toContain('<path ');
    expect(svgBody).toContain('</svg>');

    // Explicit ?text matching lanUrl or origin is allowed
    const allowedTextRes = await handleStudioApiRequest(
      new Request(`http://localhost:4173/api/studio/qr.svg?text=${encodeURIComponent(lanUrl)}`),
      '/api/studio/qr.svg',
      session,
      { getLanUrl: () => lanUrl }
    );
    expect(allowedTextRes!.status).toBe(200);

    // Arbitrary external ?text is rejected with 400 (no open QR relay)
    const blockedTextRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg?text=https%3A%2F%2Fevil.example'),
      '/api/studio/qr.svg',
      session,
      { getLanUrl: () => lanUrl }
    );
    expect(blockedTextRes!.status).toBe(400);
  });
});

function parseSseFrames(raw: string): Array<{ event: string; data: any }> {
  const frames: Array<{ event: string; data: any }> = [];
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trim());
      }
    }
    if (dataLines.length > 0) {
      frames.push({ event, data: JSON.parse(dataLines.join('\n')) });
    }
  }
  return frames;
}

describe('Real-Time SSE Streaming & Preview Visual Self-Verification Bridge', () => {
  test('POST /api/studio/chat/stream emits control, step (running/done), and done SSE frames in real time', async () => {
    const projectDir = makeTempProject({
      'Tricks.swift': 'let backflipPoints: Int = 500\n',
    });
    const session = new StudioSession(projectDir);

    let callIdx = 0;
    const mockFetch: typeof fetch = (async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    thought: 'Check existing file',
                    tool: 'read_file',
                    args: { path: 'Tricks.swift' },
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (callIdx === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    thought: 'Update backflipPoints to 1200',
                    tool: 'write_file',
                    args: { path: 'Tricks.swift', content: 'let backflipPoints: Int = 1200\n' },
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: 'Updated backflipPoints to 1200!',
                  edits: [],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const reloaded: Array<string | undefined> = [];
    const res = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Set backflipPoints to 1200',
          providerConfig: { provider: 'openai', apiKey: 'sk-stream-test' },
        }),
      }),
      '/api/studio/chat/stream',
      session,
      {
        fetchFn: mockFetch,
        rebuild: async () => {},
        onReloadBroadcast: (f) => reloaded.push(f),
      }
    );

    expect(res!.status).toBe(200);
    expect(res!.headers.get('content-type')).toContain('text/event-stream');
    expect(res!.headers.get('cache-control')).toBe('no-cache');

    const bodyText = await res!.text();
    const frames = parseSseFrames(bodyText);

    const controlFrames = frames.filter((f) => f.event === 'control');
    expect(controlFrames.length).toBe(2);
    expect(controlFrames[0]!.data).toMatchObject({
      type: 'control',
      owner: 'ai',
      label: 'AI has control',
    });
    expect(controlFrames[1]!.data).toMatchObject({
      type: 'control',
      owner: 'user',
      label: 'You have control',
    });

    const stepFrames = frames.filter((f) => f.event === 'step');
    expect(stepFrames.map((f) => `${f.data.tool}:${f.data.status}`)).toEqual([
      'read_file:running',
      'read_file:done',
      'write_file:running',
      'write_file:done',
    ]);

    const doneFrames = frames.filter((f) => f.event === 'done');
    expect(doneFrames.length).toBe(1);
    expect(doneFrames[0]!.data.result.ok).toBe(true);
    expect(doneFrames[0]!.data.result.edits).toEqual(['Tricks.swift']);
    expect(doneFrames[0]!.data.result.canUndo).toBe(true);
    expect(reloaded).toEqual(['Tricks.swift']);
    expect(session.isMutating).toBe(false);
    expect(session.readFile('Tricks.swift')).toBe('let backflipPoints: Int = 1200\n');
  });

  test('preview_inspect and preview_tap round-trip through StudioPreviewBridge + POST /api/studio/preview/result, and POST /api/studio/control cancels pending commands', async () => {
    const projectDir = makeTempProject({
      'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Button("Backflip") {} } }\n',
    });
    const session = new StudioSession(projectDir);
    const previewBridge = new StudioPreviewBridge();
    const broadcasted: Array<Record<string, unknown>> = [];

    const hooks = {
      previewBridge,
      broadcastStudioEvent: (payload: Record<string, unknown>) => {
        broadcasted.push(payload);
        // Simulate connected browser preview responding via POST /api/studio/preview/result
        if (payload.type === 'studio_preview_cmd' && typeof payload.requestId === 'string') {
          const reqId = payload.requestId;
          const isTap = payload.action === 'tap';
          queueMicrotask(() => {
            void handleStudioApiRequest(
              new Request('http://localhost:4173/api/studio/preview/result', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  requestId: reqId,
                  ok: true,
                  frameNumber: isTap ? 42 : 41,
                  viewport: { width: 393, height: 852 },
                  texts: isTap ? ['POWDERLINE', '1000 pts', 'SUPER BACKFLIP!'] : ['POWDERLINE', '0 pts', 'Backflip'],
                  pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
                }),
              }),
              '/api/studio/preview/result',
              session,
              hooks
            );
          });
        }
      },
    };

    const seenLlmBodies: string[] = [];
    let callIdx = 0;
    const mockFetch: typeof fetch = (async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      callIdx += 1;
      seenLlmBodies.push(String(init?.body ?? ''));
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    thought: 'Inspect the initial preview state.',
                    tool: 'preview_inspect',
                    args: {},
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (callIdx === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    thought: 'Tap the Backflip button at center-bottom.',
                    tool: 'preview_tap',
                    args: { x: 0.5, y: 0.85 },
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: 'Verified live preview: tapping Backflip triggered SUPER BACKFLIP! and 1000 pts.',
                  edits: [],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const res = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Inspect the preview and test tapping Backflip',
          providerConfig: { provider: 'openai', apiKey: 'sk-preview-test' },
        }),
      }),
      '/api/studio/chat/stream',
      session,
      {
        ...hooks,
        fetchFn: mockFetch,
      }
    );

    const frames = parseSseFrames(await res!.text());
    const previewActions = frames.filter((f) => f.event === 'preview_action');
    expect(previewActions.length).toBe(2);
    expect(previewActions[0]!.data.action).toBe('snapshot');
    expect(previewActions[1]!.data.action).toBe('tap');
    expect(previewActions[1]!.data.x).toBe(0.5);
    expect(previewActions[1]!.data.y).toBe(0.85);

    const doneFrame = frames.find((f) => f.event === 'done');
    expect(doneFrame!.data.result.ok).toBe(true);
    expect(doneFrame!.data.result.agentSteps.map((s: { tool: string }) => s.tool)).toEqual([
      'preview_inspect',
      'preview_tap',
    ]);
    expect(doneFrame!.data.result.agentSteps[0].ok).toBe(true);
    expect(doneFrame!.data.result.agentSteps[1].ok).toBe(true);
    // Multimodal image_url should be passed to OpenAI after preview snapshot
    expect(seenLlmBodies[1]).toContain('data:image/png;base64,');
    expect(seenLlmBodies[2]).toContain('SUPER BACKFLIP!');
    // Control returns to user after run
    expect(previewBridge.controlOwner).toBe('user');

    // Now verify POST /api/studio/control { owner: 'user' } cancels an in-flight preview command immediately
    const cancelBroadcasts: Array<Record<string, unknown>> = [];
    previewBridge.setControlOwner('ai');
    const pendingPromise = previewBridge.requestPreviewAction(
      { action: 'snapshot' },
      (p) => cancelBroadcasts.push(p),
      5000
    );
    expect(previewBridge.pendingCount).toBe(1);

    const controlRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'user' }),
      }),
      '/api/studio/control',
      session,
      {
        previewBridge,
        broadcastStudioEvent: (p) => cancelBroadcasts.push(p),
      }
    );
    expect(controlRes!.status).toBe(200);
    const canceledResult = await pendingPromise;
    expect(canceledResult.ok).toBe(false);
    expect(canceledResult.canceledByUser).toBe(true);
    expect(canceledResult.note).toBe('User took over control');
    expect(previewBridge.pendingCount).toBe(0);
    expect(cancelBroadcasts.some((m) => m.type === 'studio_control' && m.owner === 'user')).toBe(true);

    // Further preview requests while owner === 'user' immediately return canceledByUser
    const immediateCancel = await previewBridge.requestPreviewAction(
      { action: 'tap', x: 0.5, y: 0.5 },
      () => {}
    );
    expect(immediateCancel.ok).toBe(false);
    expect(immediateCancel.canceledByUser).toBe(true);
  });
});

describe('StudioTunnelManager & Public Share QR', () => {
  test('starts cloudflared tunnel, parses trycloudflare URL, exposes status/QR, and stops cleanly', async () => {
    const projectDir = makeTempProject({ 'ContentView.swift': 'let x = 1\n' });
    const session = new StudioSession(projectDir);
    const lanUrl = 'http://192.168.1.42:4173';

    let spawnedCmd: string[] = [];
    let killed = false;
    const encoder = new TextEncoder();

    const tunnelManager = new StudioTunnelManager({
      env: {},
      whichFn: (bin) => (bin === 'cloudflared' ? '/opt/homebrew/bin/cloudflared' : null),
      spawnFn: (cmd) => {
        spawnedCmd = cmd;
        const stderr = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode('INF +------------------------------------------------------------------+\n')
            );
            controller.enqueue(
              encoder.encode('INF |  Your quick Tunnel has been created! Visit it at:                |\n')
            );
            controller.enqueue(
              encoder.encode('INF |  https://demo-abc.trycloudflare.com                              |\n')
            );
          },
        });
        return {
          stdout: null,
          stderr,
          kill: () => {
            killed = true;
          },
        };
      },
    });

    const hooks = {
      lanUrl,
      port: 4173,
      tunnelManager,
    };

    // Initial GET /api/studio/tunnel/status
    const initStatusRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/tunnel/status'),
      '/api/studio/tunnel/status',
      session,
      hooks
    );
    expect(initStatusRes!.status).toBe(200);
    const initStatus = (await initStatusRes!.json()) as {
      active: boolean;
      publicUrl: string | null;
      availableProviders: string[];
    };
    expect(initStatus.active).toBe(false);
    expect(initStatus.publicUrl).toBeNull();
    expect(initStatus.availableProviders).toEqual(['cloudflared']);

    // POST /api/studio/tunnel/start
    const startRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/tunnel/start', { method: 'POST' }),
      '/api/studio/tunnel/start',
      session,
      hooks
    );
    expect(startRes!.status).toBe(200);
    const started = (await startRes!.json()) as {
      ok: boolean;
      active: boolean;
      provider: string;
      publicUrl: string;
      availableProviders: string[];
    };
    expect(started.ok).toBe(true);
    expect(started.active).toBe(true);
    expect(started.provider).toBe('cloudflared');
    expect(started.publicUrl).toBe('https://demo-abc.trycloudflare.com');
    expect(spawnedCmd).toEqual([
      'cloudflared',
      'tunnel',
      '--url',
      'http://127.0.0.1:4173',
      '--no-autoupdate',
    ]);

    // GET /api/studio/status includes tunnel state
    const studioStatusRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/status'),
      '/api/studio/status',
      session,
      hooks
    );
    const studioStatus = (await studioStatusRes!.json()) as {
      tunnel: { active: boolean; publicUrl: string; provider: string };
    };
    expect(studioStatus.tunnel.active).toBe(true);
    expect(studioStatus.tunnel.publicUrl).toBe('https://demo-abc.trycloudflare.com');
    expect(studioStatus.tunnel.provider).toBe('cloudflared');

    // GET /api/studio/qr.svg encodes the active tunnel URL by default, and supports ?target=lan & ?target=tunnel
    const defaultQrRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg'),
      '/api/studio/qr.svg',
      session,
      hooks
    );
    const defaultQrSvg = await defaultQrRes!.text();
    expect(defaultQrSvg).toBe(renderQrSvg('https://demo-abc.trycloudflare.com'));

    const tunnelQrRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg?target=tunnel'),
      '/api/studio/qr.svg',
      session,
      hooks
    );
    expect(await tunnelQrRes!.text()).toBe(renderQrSvg('https://demo-abc.trycloudflare.com'));

    const lanQrRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg?target=lan'),
      '/api/studio/qr.svg',
      session,
      hooks
    );
    expect(await lanQrRes!.text()).toBe(renderQrSvg(lanUrl));

    // POST /api/studio/tunnel/stop kills child process and resets state
    const stopRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/tunnel/stop', { method: 'POST' }),
      '/api/studio/tunnel/stop',
      session,
      hooks
    );
    expect(stopRes!.status).toBe(200);
    const stopped = (await stopRes!.json()) as { active: boolean; publicUrl: string | null };
    expect(killed).toBe(true);
    expect(stopped.active).toBe(false);
    expect(stopped.publicUrl).toBeNull();

    // After stop, default QR falls back to LAN URL and ?target=tunnel returns 400
    const postStopQrRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg'),
      '/api/studio/qr.svg',
      session,
      hooks
    );
    expect(await postStopQrRes!.text()).toBe(renderQrSvg(lanUrl));

    const inactiveTunnelQr = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg?target=tunnel'),
      '/api/studio/qr.svg',
      session,
      hooks
    );
    expect(inactiveTunnelQr!.status).toBe(400);
  });

  test('returns graceful missing-provider response with installHint when no tunnel provider is installed, and supports OPENPEACH_PUBLIC_URL override', async () => {
    const noProviderManager = new StudioTunnelManager({
      env: {},
      whichFn: () => null,
    });
    expect(noProviderManager.detectAvailableProviders()).toEqual([]);

    const startResult = await noProviderManager.start(4173);
    expect(startResult).toEqual({
      ok: false,
      active: false,
      provider: null,
      publicUrl: null,
      availableProviders: [],
      error: 'No tunnel provider found',
      installHint: 'brew install cloudflared',
    });

    const customManager = new StudioTunnelManager({
      env: { OPENPEACH_PUBLIC_URL: 'https://studio.example.com' },
      whichFn: () => null,
    });
    expect(customManager.detectAvailableProviders()).toEqual(['custom']);
    const customStarted = await customManager.start(4173);
    expect(customStarted.ok).toBe(true);
    expect(customStarted.active).toBe(true);
    expect(customStarted.provider).toBe('custom');
    expect(customStarted.publicUrl).toBe('https://studio.example.com');
  });
});

describe('Multimodal Vision Self-Verification (OpenAI, Anthropic, Gemini)', () => {
  const TINY_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  test('delivers Vision image payloads with mimeType across OpenAI (detail: high), Anthropic (image.source), and Gemini (inlineData)', async () => {
    const providers: Array<{
      name: 'openai' | 'anthropic' | 'gemini';
      mimeType: 'image/png' | 'image/jpeg';
      makeToolResp: () => Response;
      makeFinalResp: () => Response;
      assertVisionBody: (body: Record<string, unknown>) => void;
    }> = [
      {
        name: 'openai',
        mimeType: 'image/jpeg',
        makeToolResp: () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({ thought: 'Inspect visually', tool: 'preview_inspect', args: {} }),
                  },
                },
              ],
            }),
            { status: 200 }
          ),
        makeFinalResp: () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify({ reply: 'OpenAI Vision verified.', edits: [] }) } }],
            }),
            { status: 200 }
          ),
        assertVisionBody: (body) => {
          const msgs = body.messages as Array<{ role: string; content: unknown }>;
          const imgMsg = msgs.find((m) => Array.isArray(m.content));
          expect(imgMsg).toBeDefined();
          const parts = imgMsg!.content as Array<Record<string, unknown>>;
          const imgPart = parts.find((p) => p.type === 'image_url') as
            | { image_url: { url: string; detail: string } }
            | undefined;
          expect(imgPart).toBeDefined();
          expect(imgPart!.image_url.url).toBe(`data:image/jpeg;base64,${TINY_PNG}`);
          expect(imgPart!.image_url.detail).toBe('high');
        },
      },
      {
        name: 'anthropic',
        mimeType: 'image/png',
        makeToolResp: () =>
          new Response(
            JSON.stringify({
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ thought: 'Inspect visually', tool: 'preview_inspect', args: {} }),
                },
              ],
            }),
            { status: 200 }
          ),
        makeFinalResp: () =>
          new Response(
            JSON.stringify({
              content: [{ type: 'text', text: JSON.stringify({ reply: 'Anthropic Vision verified.', edits: [] }) }],
            }),
            { status: 200 }
          ),
        assertVisionBody: (body) => {
          const msgs = body.messages as Array<{ role: string; content: unknown }>;
          const imgMsg = msgs.find((m) => Array.isArray(m.content));
          expect(imgMsg).toBeDefined();
          const parts = imgMsg!.content as Array<Record<string, unknown>>;
          const imgPart = parts.find((p) => p.type === 'image') as
            | { source: { type: string; media_type: string; data: string } }
            | undefined;
          expect(imgPart).toBeDefined();
          expect(imgPart!.source).toEqual({
            type: 'base64',
            media_type: 'image/png',
            data: TINY_PNG,
          });
        },
      },
      {
        name: 'gemini',
        mimeType: 'image/jpeg',
        makeToolResp: () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({ thought: 'Inspect visually', tool: 'preview_inspect', args: {} }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          ),
        makeFinalResp: () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [{ text: JSON.stringify({ reply: 'Gemini Vision verified.', edits: [] }) }],
                  },
                },
              ],
            }),
            { status: 200 }
          ),
        assertVisionBody: (body) => {
          const contents = body.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
          const imgContent = contents.find((c) => c.parts.some((p) => 'inlineData' in p));
          expect(imgContent).toBeDefined();
          const inlinePart = imgContent!.parts.find((p) => 'inlineData' in p) as {
            inlineData: { mimeType: string; data: string };
          };
          expect(inlinePart.inlineData).toEqual({
            mimeType: 'image/jpeg',
            data: TINY_PNG,
          });
        },
      },
    ];

    for (const p of providers) {
      const projectDir = makeTempProject({
        'App.swift': 'import SwiftUI\nstruct AppView: View { var body: some View { Text("Hello") } }\n',
      });
      const session = new StudioSession(projectDir);
      const previewBridge = new StudioPreviewBridge();
      const capturedBodies: Array<Record<string, unknown>> = [];
      let callCount = 0;

      const result = await session.chat({
        message: 'Check the preview visually',
        providerConfig: { provider: p.name, apiKey: `key-${p.name}` },
        previewBridge,
        broadcastFn: (payload) => {
          if (payload.type === 'studio_preview_cmd' && typeof payload.requestId === 'string') {
            queueMicrotask(() => {
              previewBridge.resolveResult(payload.requestId as string, {
                ok: true,
                pngBase64: TINY_PNG,
                mimeType: p.mimeType,
                imageDimensions: { width: 250, height: 540 },
                viewport: { width: 393, height: 852 },
                frameNumber: 12,
                texts: ['Hello'],
              });
            });
          }
        },
        fetchFn: (async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          callCount += 1;
          capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return callCount === 1 ? p.makeToolResp() : p.makeFinalResp();
        }) as unknown as typeof fetch,
      });

      expect(result.ok).toBe(true);
      expect(capturedBodies.length).toBe(2);
      p.assertVisionBody(capturedBodies[1]!);
    }
  });

  test('triggers live preview reload on build_and_check before preview_inspect and compacts older screenshots beyond latest 2', async () => {
    const projectDir = makeTempProject({
      'SlopeScene.swift': 'let riderOffset: Double = 150.0\n',
    });
    const session = new StudioSession(projectDir);
    const previewBridge = new StudioPreviewBridge();
    const eventsOrder: string[] = [];
    let snapIdx = 0;
    const seenRequests: Array<Record<string, unknown>> = [];
    let llmTurn = 0;

    const result = await session.chat({
      message: 'Fix rider offset and visually verify',
      providerConfig: { provider: 'openai', apiKey: 'sk-vision-loop' },
      previewBridge,
      previewReloadSettleMs: 0,
      rebuild: async () => {
        eventsOrder.push('rebuild');
      },
      onReloadBroadcast: (changedFile) => {
        eventsOrder.push(`reload:${changedFile}`);
      },
      broadcastFn: (payload) => {
        if (payload.type === 'studio_preview_cmd' && typeof payload.requestId === 'string') {
          snapIdx += 1;
          const idx = snapIdx;
          eventsOrder.push(`inspect:${idx}`);
          queueMicrotask(() => {
            previewBridge.resolveResult(payload.requestId as string, {
              ok: true,
              pngBase64: `${TINY_PNG}`,
              mimeType: 'image/png',
              imageDimensions: { width: 248, height: 540 },
              viewport: { width: 393, height: 852 },
              frameNumber: idx * 10,
              texts: [`frame-${idx}`],
            });
          });
        }
      },
      fetchFn: (async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        llmTurn += 1;
        seenRequests.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        if (llmTurn === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      thought: 'Inspect initial broken frame',
                      tool: 'preview_inspect',
                      args: {},
                    }),
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (llmTurn === 2) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      thought: 'Fix riderOffset to 0.0',
                      tool: 'write_file',
                      args: { path: 'SlopeScene.swift', content: 'let riderOffset: Double = 0.0\n' },
                    }),
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (llmTurn === 3) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      thought: 'Build and reload preview before visual check',
                      tool: 'build_and_check',
                      args: {},
                    }),
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (llmTurn === 4) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      thought: 'Inspect reloaded preview',
                      tool: 'preview_inspect',
                      args: {},
                    }),
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (llmTurn === 5) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      thought: 'Tap to verify jump animation',
                      tool: 'preview_tap',
                      args: { x: 0.2, y: 0.85 },
                    }),
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    reply: 'Fixed riderOffset and verified visually across 3 screenshots.',
                    edits: [],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        );
      }) as unknown as typeof fetch,
    });

    expect(result.ok).toBe(true);
    expect(session.readFile('SlopeScene.swift')).toBe('let riderOffset: Double = 0.0\n');
    // Verify build_and_check reloaded the browser preview BEFORE the 2nd preview_inspect!
    expect(eventsOrder).toEqual(['inspect:1', 'rebuild', 'reload:SlopeScene.swift', 'inspect:2', 'inspect:3']);

    // On turn 6 (after 3 screenshots), only the latest 2 screenshots should remain as image_url blocks
    const lastReq = seenRequests[seenRequests.length - 1]!;
    const lastMsgs = lastReq.messages as Array<{ role: string; content: unknown }>;
    const imageMsgs = lastMsgs.filter((m) => Array.isArray(m.content));
    expect(imageMsgs.length).toBe(2);
    const omittedMsg = lastMsgs.find(
      (m) => typeof m.content === 'string' && m.content.includes('[earlier screenshot omitted')
    );
    expect(omittedMsg).toBeDefined();
  });
});

describe('Edit stats', () => {
  test('countLineChanges counts changed, added and removed lines apart from the common ones', () => {
    expect(countLineChanges('a\nb\nc', 'a\nB\nc')).toEqual({ added: 1, removed: 1 });
    expect(countLineChanges('a\nb\nc\nd', 'x\na\nc\nd\ne')).toEqual({ added: 2, removed: 1 });
    expect(countLineChanges('', 'a\nb')).toEqual({ added: 2, removed: 0 });
    expect(countLineChanges('a\nb', 'a\nb')).toEqual({ added: 0, removed: 0 });
  });
});
