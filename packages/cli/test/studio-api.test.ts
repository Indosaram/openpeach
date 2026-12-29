import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STUDIO_QUICK_MODS,
  STUDIO_TEMPLATES,
  StudioPathError,
  StudioSession,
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
    const mockFetch: typeof fetch = (async (_url, init) => {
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
    let seenGeminiHeader: string | null = null;
    let seenGeminiUrl = '';

    const mockFetch: typeof fetch = (async (input, init) => {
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
