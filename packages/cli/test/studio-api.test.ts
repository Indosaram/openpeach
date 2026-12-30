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
  studioCliCommand,
  StudioTunnelManager,
  buildLanUrl,
  detectLanIpv4,
  handleStudioApiRequest,
  renderQrSvg,
  renderTerminalQr,
  type AppliedChange,
  type StudioApiHooks,
} from '../src/studio-server.ts';
import { StudioLive, type StudioActivity } from '../src/studio-live.ts';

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

/** Applies a change the way the server does once it has built. */
function record(session: StudioSession, change: AppliedChange): AppliedChange {
  session.pushSnapshot(change.snapshot);
  return change;
}

function writeFile(session: StudioSession, relPath: string, content: string): AppliedChange {
  return record(session, session.applyAtomicEdits([{ path: relPath, content }], `Edit ${relPath}`));
}

function undo(session: StudioSession): string[] {
  const { snapshot } = session.revertLatest();
  session.popSnapshot();
  return snapshot.files.map((entry) => entry.relPath);
}

/** A compiler failure as the SwiftWasm builder reports it. */
function compileError(file: string, line: number, message: string): Error {
  return Object.assign(new Error(`${file}:${line}:1: error: ${message}`), {
    diagnostics: [{ file, line, column: 1, message, severity: 'error' }],
  });
}

interface HarnessOptions extends Partial<StudioApiHooks> {
  /** Stands in for the compiler; throws to fail the build. */
  compile?: (changedFile: string) => Promise<void>;
}

/** The REST API around `session` with a build that only runs `compile`. */
function createHarness(session: StudioSession, { compile, ...overrides }: HarnessOptions = {}) {
  const reloads: string[] = [];
  const activities: StudioActivity[] = [];
  const readSourceHash = () => JSON.stringify(session.listFiles().map((file) => [file, session.hashFile(file)]));
  const live: StudioLive = new StudioLive({
    builtSourceHash: readSourceHash(),
    readSourceHash,
    async build(changedFile) {
      const sourceHash = readSourceHash();
      await compile?.(changedFile);
      reloads.push(changedFile);
      return { version: reloads.length, sourceHash };
    },
    onActivity: (activity) => activities.push(activity),
  });
  const hooks: StudioApiHooks = {
    access: 'full',
    live,
    previewBridge: new StudioPreviewBridge(),
    tunnelManager: new StudioTunnelManager({ env: {}, whichFn: () => null }),
    port: 4173,
    appName: 'TestApp',
    device: 'iphone-17-pro',
    url: 'http://127.0.0.1:4173',
    cliCommand: ['bunx', '@openpeach/cli'],
    lanUrl: null,
    lanUrlWithKey: null,
    ...overrides,
  };
  const call = async (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const pathname = `/api/studio/${route.split('?')[0]}`;
    const response = await handleStudioApiRequest(
      new Request(`http://localhost:4173/api/studio/${route}`, {
        method,
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      pathname,
      session,
      hooks
    );
    if (!response) throw new Error(`${pathname} was not handled`);
    return response;
  };
  return { hooks, live, reloads, activities, call };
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
    expect(() => writeFile(session, '../pwn.swift', 'bad')).toThrow(StudioPathError);
    expect(() => writeFile(session, '/tmp/pwn.swift', 'bad')).toThrow(StudioPathError);
    expect(() => writeFile(session, 'linked_out/new.swift', 'bad')).toThrow(StudioPathError);
    expect(() => writeFile(session, '.git/config', 'bad')).toThrow(StudioPathError);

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
    writeFile(session, 'ContentView.swift', 'let version = 2\n');
    expect(session.readFile('ContentView.swift')).toBe('let version = 2\n');
    expect(session.undoDepth).toBe(1);

    writeFile(session, 'NewHelper.swift', 'let helper = true\n');
    expect(session.listFiles()).toEqual(['ContentView.swift', 'NewHelper.swift']);
    expect(session.undoDepth).toBe(2);

    expect(undo(session)).toEqual(['NewHelper.swift']);
    expect(session.listFiles()).toEqual(['ContentView.swift']);

    expect(undo(session)).toEqual(['ContentView.swift']);
    expect(session.readFile('ContentView.swift')).toBe('let version = 1\n');
    expect(session.canUndo).toBe(false);
  });
});

describe('StudioSession Quick-Mods & Game Templates', () => {
  test('applies all 5 built-in Quick-Mods deterministically and supports 1-tap Undo', () => {
    const projectDir = makeTempProject();
    const session = new StudioSession(projectDir);
    record(session, session.scaffoldGameTemplate('powderline'));

    const backflip = record(session, session.applyQuickMod('backflip-1000'));
    expect(backflip.editedPaths).toContain('Tricks.swift');
    const tricksAfterBackflip = session.readFile('Tricks.swift');
    expect(tricksAfterBackflip).toContain('case .backflip: return 1000');
    expect(tricksAfterBackflip).toContain('"SUPER BACKFLIP!"');

    const moon = record(session, session.applyQuickMod('moon-gravity'));
    expect(moon.editedPaths).toContain('ContentView.swift');
    expect(session.readFile('ContentView.swift')).toContain('let gravity: Double = 0.38');

    const night = record(session, session.applyQuickMod('aurora-night'));
    expect(night.editedPaths).toContain('ContentView.swift');
    expect(session.readFile('ContentView.swift')).toContain('isNightMode: Bool = true');

    const turbo = record(session, session.applyQuickMod('turbo-speed'));
    expect(turbo.editedPaths).toContain('ContentView.swift');
    expect(session.readFile('ContentView.swift')).toContain('let baseSpeed: Double = 384');

    const spin = record(session, session.applyQuickMod('spin-360'));
    expect(spin.editedPaths).toContain('Tricks.swift');
    expect(session.readFile('Tricks.swift')).toContain('case .spin360: return 750');

    // Undo spin-360
    expect(undo(session)).toEqual(['Tricks.swift']);
    expect(session.readFile('Tricks.swift')).toContain('case .spin360: return 350');
  });

  test('Quick-Mod falls back cleanly on custom Swift apps without Powderline symbols', () => {
    const projectDir = makeTempProject({
      'MyCustomApp.swift': 'import SwiftUI\nstruct MyCustomApp: View { var body: some View { Text("Hello") } }\n',
    });
    const session = new StudioSession(projectDir);
    const res = record(session, session.applyQuickMod('backflip-1000'));
    expect(res.editedPaths).toEqual(['MyCustomApp.swift']);
    expect(session.readFile('MyCustomApp.swift')).toContain('SUPER BACKFLIP!');
    expect(session.readFile('MyCustomApp.swift')).toContain('1000');
  });

  test('scaffolds neon-dodge and flappy-peach templates and undoes back to prior project', () => {
    const projectDir = makeTempProject({
      'OriginalApp.swift': 'import SwiftUI\n// original\n',
    });
    const session = new StudioSession(projectDir);

    record(session, session.scaffoldGameTemplate('neon-dodge'));
    expect(session.listFiles()).toEqual(['ContentView.swift', 'NeonDodgeApp.swift']);
    expect(session.readFile('ContentView.swift')).toContain('TimelineView(.animation)');
    expect(session.readFile('ContentView.swift')).toContain('DragGesture');

    record(session, session.scaffoldGameTemplate('flappy-peach'));
    expect(session.listFiles()).toEqual(['ContentView.swift', 'FlappyPeachApp.swift']);
    expect(session.readFile('ContentView.swift')).toContain('FLAPPY PEACH');

    // Undo back to neon-dodge
    undo(session);
    expect(session.listFiles()).toEqual(['ContentView.swift', 'NeonDodgeApp.swift']);

    // Undo back to OriginalApp.swift
    undo(session);
    expect(session.listFiles()).toEqual(['OriginalApp.swift']);
    expect(session.readFile('OriginalApp.swift')).toContain('// original');
  });
});

describe('handleStudioApiRequest REST API integration', () => {
  test('serves status, files, file R/W, quick-mod, undo, templates, and new-game endpoints', async () => {
    const projectDir = makeTempProject();
    const session = new StudioSession(projectDir);
    record(session, session.scaffoldGameTemplate('powderline'));

    const { hooks, reloads } = createHarness(session, {
      lanUrl: 'http://192.168.1.42:4173',
      appName: 'PowderlineApp',
    });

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
    expect(reloads.length).toBe(1);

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
    expect(((await newGameRes!.json()) as { templateId: string }).templateId).toBe('neon-dodge');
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
    const { hooks } = createHarness(session);

    expect(() => writeFile(session, 'Package.swift', '// rce')).toThrow(StudioPathError);
    expect(() => writeFile(session, 'package.swift', '// rce')).toThrow(StudioPathError);
    expect(() => writeFile(session, 'Package.resolved', '{}')).toThrow(StudioPathError);
    expect(() => writeFile(session, 'run.sh', '#!/bin/sh\n')).toThrow(StudioPathError);
    expect(() => writeFile(session, '.GIT/config.json', '{}')).toThrow(StudioPathError);
    expect(() => writeFile(session, '.Git/hooks/post.swift', '// bad')).toThrow(StudioPathError);
    expect(() => writeFile(session, '.env.json', '{}')).toThrow(StudioPathError);
    expect(() => writeFile(session, 'DerivedData/gen.swift', '// bad')).toThrow(StudioPathError);
    expect(() => writeFile(session, '.omo/state.json', '{}')).toThrow(StudioPathError);

    // Dangling directory symlink is rejected
    const danglingDirLink = path.join(projectDir, 'dangling_dir');
    fs.symlinkSync('/nonexistent-openpeach-outside-dir', danglingDirLink);
    expect(() => writeFile(session, 'dangling_dir/New.swift', 'let a = 1')).toThrow(StudioPathError);

    // Symlink cycle in listFiles does not stack-overflow
    fs.symlinkSync('.', path.join(projectDir, 'loop'));
    expect(session.listFiles()).toEqual(['ContentView.swift']);

    // Writing over a directory throws 400 StudioPathError instead of EISDIR
    fs.mkdirSync(path.join(projectDir, 'Sub.swift'));
    expect(() => writeFile(session, 'Sub.swift', 'let x = 1')).toThrow(StudioPathError);

    // REST API returns 403 for Package.swift and cross-site mutations
    const pkgPut = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'Package.swift', content: '// rce' }),
      }),
      '/api/studio/file',
      session,
      hooks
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
      session,
      hooks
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
      session,
      hooks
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
      session,
      hooks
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

    const { hooks } = createHarness(session, {
      compile: async () => {
        releaseRebuild();
        await rebuildGate;
      },
    });

    const firstPromise = handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'ContentView.swift', content: 'let x = 2\n' }),
      }),
      '/api/studio/file',
      session,
      hooks
    );

    await rebuildStarted;

    const secondRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/quick-mod', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modId: 'aurora-night' }),
      }),
      '/api/studio/quick-mod',
      session,
      hooks
    );
    expect(secondRes!.status).toBe(409);

    resolveGate();
    const firstRes = await firstPromise;
    expect(firstRes!.status).toBe(200);
    expect(session.isMutating).toBe(false);
  });

  test('serves scannable SVG QR code at GET /api/studio/qr.svg and rejects arbitrary open QR relay text', async () => {
    const projectDir = makeTempProject({ 'ContentView.swift': 'let x = 1\n' });
    const session = new StudioSession(projectDir);
    const lanUrl = 'http://192.168.1.42:4173';

    const { hooks } = createHarness(session, { lanUrl });

    const directSvg = renderQrSvg(lanUrl);
    expect(directSvg.startsWith('<svg ')).toBe(true);
    expect(directSvg).toContain('</svg>');

    const qrRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg'),
      '/api/studio/qr.svg',
      session,
      hooks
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
      hooks
    );
    expect(allowedTextRes!.status).toBe(200);

    // Arbitrary external ?text is rejected with 400 (no open QR relay)
    const blockedTextRes = await handleStudioApiRequest(
      new Request('http://localhost:4173/api/studio/qr.svg?text=https%3A%2F%2Fevil.example'),
      '/api/studio/qr.svg',
      session,
      hooks
    );
    expect(blockedTextRes!.status).toBe(400);
  });
});

describe('Access without the key', () => {
  test('a play-only caller gets the public status and nothing else', async () => {
    const session = new StudioSession(makeTempProject({ 'App.swift': 'let secret = 1\n' }));
    const { call } = createHarness(session, { access: 'play', lanUrl: 'http://192.168.1.42:4173' });

    const status = await call('GET', 'status');
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({
      ok: true,
      studioMode: true,
      access: 'play',
      appName: 'TestApp',
      device: 'iphone-17-pro',
    });

    const attempts: Array<[string, string, unknown?]> = [
      ['GET', 'file?path=App.swift'],
      ['GET', 'files'],
      ['GET', 'qr.svg'],
      ['GET', 'tunnel/status'],
      ['PUT', 'file', { path: 'App.swift', content: 'x' }],
      ['POST', 'edit', { edits: [{ path: 'App.swift', content: 'x' }] }],
      ['POST', 'undo'],
      ['POST', 'preview', { action: 'snapshot' }],
      ['POST', 'tunnel/start'],
    ];
    for (const [method, route, body] of attempts) {
      const response = await call(method, route, body);
      expect([route, response.status]).toEqual([route, 403]);
      expect(await response.json()).toMatchObject({ ok: false, code: 'forbidden' });
    }
    expect(session.readFile('App.swift')).toBe('let secret = 1\n');
  });

  test('the LAN QR code carries the key and the tunnel QR code does not', async () => {
    const session = new StudioSession(makeTempProject());
    const lanUrlWithKey = 'http://192.168.1.42:4173/?key=abc';
    const { call } = createHarness(session, { lanUrl: 'http://192.168.1.42:4173', lanUrlWithKey });
    expect(await (await call('GET', 'qr.svg?target=lan')).text()).toBe(renderQrSvg(lanUrlWithKey));
    expect(await (await call('GET', 'status')).json()).toMatchObject({ access: 'full', lanUrlWithKey });
  });
});

describe('POST /api/studio/edit', () => {
  const tricks = 'let flip = 500\nlet spin = 350\n';

  test('applies several edits to one file in order, keeps $ literal, and reports what changed', async () => {
    const session = new StudioSession(makeTempProject({ 'Tricks.swift': tricks }));
    const { call, reloads, activities } = createHarness(session);
    const response = await call('POST', 'edit', {
      source: 'mcp',
      label: 'More points',
      edits: [
        { path: 'Tricks.swift', oldText: 'flip = 500', newText: 'flip = 900' },
        { path: 'Tricks.swift', oldText: 'flip = 900', newText: "flip = 1000 // $& $1 $'" },
        { path: 'Extra.swift', content: 'let extra = true\n' },
      ],
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { activityId: string };
    expect(body).toMatchObject({
      ok: true,
      editedPaths: ['Tricks.swift', 'Extra.swift'],
      editStats: [
        { path: 'Tricks.swift', added: 1, removed: 1 },
        { path: 'Extra.swift', added: 1, removed: 0 },
      ],
      build: { status: 'ok', version: 1 },
      undoDepth: 1,
      undoLabel: 'More points',
    });
    expect(session.readFile('Tricks.swift')).toBe("let flip = 1000 // $& $1 $'\nlet spin = 350\n");
    expect(reloads).toEqual(['Tricks.swift']);
    expect(activities.map(({ id, source, label, status }) => ({ id, source, label, status }))).toEqual([
      { id: body.activityId, source: 'mcp', label: 'More points', status: 'building' },
      { id: body.activityId, source: 'mcp', label: 'More points', status: 'done' },
    ]);
  });

  test('refuses edits it cannot place, without touching any file', async () => {
    const session = new StudioSession(makeTempProject({ 'Tricks.swift': 'aa\naa\nbbb\n' }));
    const { call, reloads } = createHarness(session);
    const good = { path: 'New.swift', content: 'let ok = 1' };
    const cases: Array<[unknown, number, string]> = [
      [[good, { path: 'Tricks.swift', oldText: 'zz', newText: '' }], 409, 'text_not_found'],
      [[good, { path: 'Tricks.swift', oldText: 'aa', newText: '' }], 409, 'text_not_unique'],
      // Overlapping matches are more than one place too.
      [[good, { path: 'Tricks.swift', oldText: 'bb', newText: '' }], 409, 'text_not_unique'],
      [[good, { path: 'Tricks.swift', oldText: '', newText: 'x' }], 400, 'invalid'],
      [[good, { path: 'Tricks.swift', oldText: 'aa' }], 400, 'invalid'],
      [[], 400, 'invalid'],
      [undefined, 400, 'invalid'],
      [[good, { path: 'Missing.swift', oldText: 'a', newText: 'b' }], 404, 'not_found'],
      [[good, { path: '../out.swift', content: 'x' }], 403, 'forbidden'],
      [[good, { path: 'Package.swift', content: 'x' }], 403, 'forbidden'],
    ];
    for (const [edits, status, code] of cases) {
      const response = await call('POST', 'edit', { edits });
      expect([JSON.stringify(edits), response.status]).toEqual([JSON.stringify(edits), status]);
      expect(await response.json()).toMatchObject({ ok: false, code });
    }
    expect(session.listFiles()).toEqual(['Tricks.swift']);
    expect(session.undoDepth).toBe(0);
    expect(reloads).toEqual([]);
  });

  test('a change that does not build is taken back and leaves the app, undo and build state alone', async () => {
    const session = new StudioSession(makeTempProject({ 'Tricks.swift': tricks }));
    const { call, live, reloads, activities } = createHarness(session, {
      compile: async () => {
        if (session.readFile('Tricks.swift').includes('oops')) {
          throw compileError('Tricks.swift', 1, "cannot find 'oops' in scope");
        }
      },
    });
    const response = await call('POST', 'edit', {
      edits: [
        { path: 'Tricks.swift', oldText: '500', newText: 'oops' },
        { path: 'New.swift', content: 'let new = 1' },
      ],
    });
    expect(response.status).toBe(422);
    const diagnostics = [{ file: 'Tricks.swift', line: 1, column: 1, message: "cannot find 'oops' in scope" }];
    expect(await response.json()).toMatchObject({ ok: false, code: 'build_failed', rolledBack: true, diagnostics });
    expect(session.readFile('Tricks.swift')).toBe(tricks);
    expect(session.listFiles()).toEqual(['Tricks.swift']);
    expect(session.undoDepth).toBe(0);
    expect(reloads).toEqual([]);
    expect(live.build).toEqual({ status: 'ok', version: 0 });
    expect(activities.at(-1)).toMatchObject({ status: 'failed', diagnostics });
    expect(session.isMutating).toBe(false);
  });

  test('a rollback never overwrites a save made during the build', async () => {
    const projectDir = makeTempProject({ 'Tricks.swift': tricks });
    const session = new StudioSession(projectDir);
    const { call, live } = createHarness(session, {
      compile: async () => {
        fs.writeFileSync(path.join(projectDir, 'Tricks.swift'), '// saved in an editor\n');
        throw compileError('Tricks.swift', 1, 'broken');
      },
    });
    const response = await call('POST', 'edit', { edits: [{ path: 'Tricks.swift', content: 'broken' }] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'conflict', rolledBack: false });
    expect(session.readFile('Tricks.swift')).toBe('// saved in an editor\n');
    expect(live.build.status).toBe('failed');
  });

  test('answers 202 after waitMs and holds the project until the build is done', async () => {
    const session = new StudioSession(makeTempProject({ 'Tricks.swift': tricks }));
    const gate = Promise.withResolvers<void>();
    const { call, live } = createHarness(session, { compile: () => gate.promise });
    const edit = { edits: [{ path: 'Tricks.swift', oldText: '500', newText: '900' }], waitMs: 0 };
    const response = await call('POST', 'edit', edit);
    expect(response.status).toBe(202);
    const { activityId, building } = (await response.json()) as { activityId: string; building: boolean };
    expect(building).toBe(true);

    const second = await call('POST', 'edit', { edits: [{ path: 'Tricks.swift', content: 'x' }] });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: 'busy' });

    gate.resolve();
    await live.exclusive(async () => {});
    const status = (await (await call('GET', 'status')).json()) as { activities: StudioActivity[] };
    expect(status.activities).toMatchObject([{ id: activityId, status: 'done' }]);
    expect(session.isMutating).toBe(false);
  });
});

describe('A change answered with 202', () => {
  test('is in the status while it waits for an earlier build, and stays there until it is done', async () => {
    const projectDir = makeTempProject({ 'App.swift': 'let a = 1\n', 'B.swift': 'let b = 1\n' });
    const session = new StudioSession(projectDir);
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const { call, live, reloads } = createHarness(session, {
      compile: () => {
        started.resolve();
        return gate.promise;
      },
    });
    fs.writeFileSync(path.join(projectDir, 'B.swift'), 'let b = 2\n');
    const external = live.externalChange(['B.swift']);
    await started.promise;

    const response = await call('POST', 'edit', { edits: [{ path: 'App.swift', content: 'let a = 2\n' }], waitMs: 0 });
    expect(response.status).toBe(202);
    const { activityId } = (await response.json()) as { activityId: string };
    const find = async () => {
      const { activities } = (await (await call('GET', 'status')).json()) as { activities: StudioActivity[] };
      return activities.filter((activity) => activity.id === activityId);
    };
    // Still queued: nothing of it is on disk yet.
    expect(session.readFile('App.swift')).toBe('let a = 1\n');
    expect(await find()).toMatchObject([{ status: 'building' }]);

    // More finished changes than the log holds must not push it out.
    for (let i = 0; i < 60; i++) live.recordWithoutBuild({ id: `other-${i}`, source: 'cli', label: 'Other', files: [] });
    expect(await find()).toMatchObject([{ status: 'building' }]);

    gate.resolve();
    await external;
    await live.exclusive(async () => {});
    expect(await find()).toMatchObject([{ status: 'done', files: ['App.swift'] }]);
    expect(reloads).toEqual(['B.swift', 'App.swift']);
  });
});

describe('PUT /api/studio/file', () => {
  test('refuses to save over a file that changed since it was opened', async () => {
    const projectDir = makeTempProject({ 'App.swift': 'let a = 1\n' });
    const session = new StudioSession(projectDir);
    const { call } = createHarness(session);
    const { hash } = (await (await call('GET', 'file?path=App.swift')).json()) as { hash: string };
    fs.writeFileSync(path.join(projectDir, 'App.swift'), 'let a = 2\n');

    const stale = await call('PUT', 'file', { path: 'App.swift', content: 'let a = 3\n', baseHash: hash });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ ok: false, code: 'stale' });
    expect(session.readFile('App.swift')).toBe('let a = 2\n');

    const fresh = (await (await call('GET', 'file?path=App.swift')).json()) as { hash: string };
    const saved = await call('PUT', 'file', { path: 'App.swift', content: 'let a = 3\n', baseHash: fresh.hash });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true, path: 'App.swift', hash: session.hashFile('App.swift') });
  });

  test('a save that does not build is taken back with its diagnostics', async () => {
    const session = new StudioSession(makeTempProject({ 'App.swift': 'let a = 1\n' }));
    const { call } = createHarness(session, {
      compile: async () => {
        throw compileError('App.swift', 1, 'expected expression');
      },
    });
    const response = await call('PUT', 'file', { path: 'App.swift', content: 'let a = \n' });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: 'build_failed', diagnostics: [{ line: 1 }] });
    expect(session.readFile('App.swift')).toBe('let a = 1\n');
  });
});

describe('POST /api/studio/undo', () => {
  test('reports an empty stack as nothing_to_undo', async () => {
    const { call } = createHarness(new StudioSession(makeTempProject({ 'App.swift': 'let a = 1\n' })));
    const response = await call('POST', 'undo');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, code: 'nothing_to_undo' });
  });

  test('keeps the change when the earlier source no longer builds', async () => {
    const session = new StudioSession(makeTempProject({ 'App.swift': 'let a = 1\n' }));
    let broken = false;
    const { call } = createHarness(session, {
      compile: async () => {
        if (broken) throw new Error('the toolchain is gone');
      },
    });
    await call('POST', 'edit', { label: 'Two', edits: [{ path: 'App.swift', content: 'let a = 2\n' }] });
    broken = true;
    const failed = await call('POST', 'undo');
    expect(failed.status).toBe(422);
    expect(session.readFile('App.swift')).toBe('let a = 2\n');
    expect(session.undoLabel).toBe('Two');

    broken = false;
    const undone = await call('POST', 'undo');
    expect(undone.status).toBe(200);
    expect(await undone.json()).toMatchObject({ ok: true, label: 'Two', restoredPaths: ['App.swift'], canUndo: false });
    expect(session.readFile('App.swift')).toBe('let a = 1\n');
  });

  test('does not overwrite a save made after the change', async () => {
    const projectDir = makeTempProject({ 'App.swift': 'let a = 1\n', 'B.swift': 'let b = 1\n' });
    const session = new StudioSession(projectDir);
    const { call } = createHarness(session);
    await call('POST', 'edit', {
      edits: [
        { path: 'B.swift', content: 'let b = 2\n' },
        { path: 'App.swift', content: 'let a = 2\n' },
      ],
    });
    fs.writeFileSync(path.join(projectDir, 'App.swift'), 'let a = 99\n');
    const response = await call('POST', 'undo');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'conflict' });
    expect(session.readFile('App.swift')).toBe('let a = 99\n');
    expect(session.readFile('B.swift')).toBe('let b = 2\n');
    expect(session.undoDepth).toBe(1);
  });
});

describe('Projects with a Package.swift', () => {
  test('templates and quick mods leave the manifest alone', () => {
    const manifest = '// swift-tools-version: 6.0\n// let gravity: Double = 920\n';
    const session = new StudioSession(makeTempProject({ 'Package.swift': manifest, 'App.swift': 'let a = 1\n' }));
    record(session, session.scaffoldGameTemplate('powderline'));
    record(session, session.applyQuickMod('moon-gravity'));
    expect(session.readFile('Package.swift')).toBe(manifest);
    expect(session.listFiles()).not.toContain('App.swift');
  });
});

describe('Files saved outside Studio', () => {
  test('are built once, and a file event for a finished Studio change builds nothing', async () => {
    const projectDir = makeTempProject({ 'App.swift': 'let a = 1\n' });
    const session = new StudioSession(projectDir);
    const { call, live, reloads, activities } = createHarness(session);
    await call('POST', 'edit', { edits: [{ path: 'App.swift', content: 'let a = 2\n' }] });
    await live.externalChange(['App.swift'], (file) => session.isStudioWrite(file));
    expect(reloads.length).toBe(1);

    fs.writeFileSync(path.join(projectDir, 'App.swift'), 'let a = 3\n');
    await Promise.all([live.externalChange(['App.swift']), live.externalChange(['App.swift'])]);
    expect(reloads.length).toBe(2);
    expect(activities.at(-1)).toMatchObject({ source: 'external', status: 'done', files: ['App.swift'] });
  });

  test('saved during a build are built after it', async () => {
    const projectDir = makeTempProject({ 'App.swift': 'let a = 1\n', 'B.swift': 'let b = 1\n' });
    const session = new StudioSession(projectDir);
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const { call, live, reloads } = createHarness(session, {
      compile: () => {
        started.resolve();
        return gate.promise;
      },
    });
    const edit = call('POST', 'edit', { edits: [{ path: 'App.swift', content: 'let a = 2\n' }] });
    await started.promise;
    fs.writeFileSync(path.join(projectDir, 'B.swift'), 'let b = 2\n');
    const external = live.externalChange(['App.swift', 'B.swift'], (file) => session.isStudioWrite(file));
    gate.resolve();
    expect((await edit).status).toBe(200);
    await external;
    expect(reloads).toEqual(['App.swift', 'B.swift']);
  });

  test('that do not build leave the state failed until they are fixed', async () => {
    const projectDir = makeTempProject({ 'App.swift': 'let a = 1\n' });
    const session = new StudioSession(projectDir);
    const { live } = createHarness(session, {
      compile: async () => {
        if (session.readFile('App.swift').includes('oops')) throw compileError('App.swift', 1, 'oops');
      },
    });
    fs.writeFileSync(path.join(projectDir, 'App.swift'), 'oops\n');
    await live.externalChange(['App.swift']);
    expect(live.build).toMatchObject({ status: 'failed', version: 0, diagnostics: [{ file: 'App.swift' }] });
    expect(session.readFile('App.swift')).toBe('oops\n');

    fs.writeFileSync(path.join(projectDir, 'App.swift'), 'let a = 2\n');
    await live.externalChange(['App.swift']);
    expect(live.build).toEqual({ status: 'ok', version: 1 });
  });
});

describe('Preview bridge', () => {
  /** Opens a tab whose answers come from `answer` through POST preview/result. */
  function openTab(
    harness: ReturnType<typeof createHarness>,
    tabId: string,
    visible: boolean,
    answer: (command: Record<string, unknown>) => Record<string, unknown> | null
  ) {
    const commands: Array<Record<string, unknown>> = [];
    harness.hooks.previewBridge.updateTab(tabId, visible, (command) => {
      commands.push(command);
      const body = answer(command);
      if (body) void harness.call('POST', 'preview/result', { requestId: command.requestId, ...body });
    });
    return commands;
  }

  test('sends an action to the visible tab only and returns its answer', async () => {
    const control: string[] = [];
    const harness = createHarness(new StudioSession(makeTempProject()), {
      previewBridge: new StudioPreviewBridge({ onControl: (owner, action) => control.push(`${owner}:${action ?? ''}`) }),
    });
    const visible = openTab(harness, 'visible', true, () => ({
      ok: true,
      version: 3,
      texts: ['POWDERLINE', '1000 pts'],
      pngBase64: 'iVBORw0KGgo=',
    }));
    const hidden = openTab(harness, 'hidden', false, () => ({ ok: true, texts: [] }));

    const response = await harness.call('POST', 'preview', { action: 'tap', x: 0.5, y: 0.85 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      version: 3,
      texts: ['POWDERLINE', '1000 pts'],
      pngBase64: 'iVBORw0KGgo=',
    });
    expect(visible).toMatchObject([{ type: 'studio_preview_cmd', action: 'tap', x: 0.5, y: 0.85 }]);
    expect(hidden).toEqual([]);
    expect(control).toEqual(['ai:tap', 'user:']);
    expect(await (await harness.call('GET', 'status')).json()).toMatchObject({ previewTabs: 2 });
  });

  test('says which URL to open when there is no tab', async () => {
    const { call } = createHarness(new StudioSession(makeTempProject()));
    const response = await call('POST', 'preview', { action: 'snapshot' });
    expect(response.status).toBe(503);
    const body = (await response.json()) as { code: string; error: string };
    expect(body.code).toBe('no_preview');
    expect(body.error).toContain('http://127.0.0.1:4173');
  });

  test('passes on why the tab could not run the action', async () => {
    const harness = createHarness(new StudioSession(makeTempProject()));
    let answer: Record<string, unknown> = {};
    openTab(harness, 'tab', true, () => answer);
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ ok: false, code: 'app_crashed', error: 'index out of range', version: 4 }, 409, 'app_crashed'],
      [{ ok: false, code: 'reloading', error: 'still loading' }, 409, 'reloading'],
      [{ ok: false, error: 'no canvas' }, 502, 'preview_failed'],
    ];
    for (const [result, status, code] of cases) {
      answer = result;
      const response = await harness.call('POST', 'preview', { action: 'snapshot' });
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ ok: false, code, error: result.error });
    }
  });

  test('times out, and ends at once when the tab closes or the person takes over', async () => {
    const session = new StudioSession(makeTempProject());
    const slow = createHarness(session, { previewBridge: new StudioPreviewBridge({ timeoutMs: 1 }) });
    openTab(slow, 'tab', true, () => null);
    const timedOut = await slow.call('POST', 'preview', { action: 'snapshot' });
    expect(timedOut.status).toBe(504);
    expect(await timedOut.json()).toMatchObject({ code: 'preview_timeout' });

    for (const interrupt of ['close', 'control'] as const) {
      const harness = createHarness(session);
      const sent = Promise.withResolvers<void>();
      openTab(harness, 'tab', true, () => {
        sent.resolve();
        return null;
      });
      const pending = harness.call('POST', 'preview', { action: 'snapshot' });
      await sent.promise;
      if (interrupt === 'close') harness.hooks.previewBridge.removeTab('tab');
      else expect((await harness.call('POST', 'control', { owner: 'user' })).status).toBe(200);
      const response = await pending;
      expect(response.status).toBe(502);
      expect(harness.hooks.previewBridge.controlOwner).toBe('user');
    }
  });

  test('refuses taps outside the screen', async () => {
    const harness = createHarness(new StudioSession(makeTempProject()));
    const commands = openTab(harness, 'tab', true, () => ({ ok: true }));
    for (const point of [{ x: 1.2, y: 0.5 }, { x: 0.5, y: -0.1 }, { x: '0.5', y: 0.5 }, { x: 0.5 }]) {
      const response = await harness.call('POST', 'preview', { action: 'tap', ...point });
      expect(response.status).toBe(400);
    }
    expect(commands).toEqual([]);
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

    const { hooks } = createHarness(session, { lanUrl, tunnelManager });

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

  test('shares one tunnel between two starts, and stopping during the start kills it for good', async () => {
    let spawned = 0;
    let killed = 0;
    let output: ReadableStreamDefaultController<Uint8Array> | undefined;
    const spawnedOnce = Promise.withResolvers<void>();
    const manager = new StudioTunnelManager({
      env: {},
      whichFn: (bin) => (bin === 'cloudflared' ? '/bin/cloudflared' : null),
      spawnFn: () => {
        spawned += 1;
        spawnedOnce.resolve();
        const stderr = new ReadableStream<Uint8Array>({
          start(controller) {
            output = controller;
          },
        });
        return { stdout: null, stderr, kill: () => (killed += 1) };
      },
    });
    const starts = [manager.start(4173), manager.start(4173)];
    await spawnedOnce.promise;
    expect(manager.stop().active).toBe(false);
    expect(killed).toBe(1);
    output?.enqueue(new TextEncoder().encode('https://late.trycloudflare.com\n'));
    for (const status of await Promise.all(starts)) {
      expect(status).toMatchObject({ ok: false, active: false, publicUrl: null });
    }
    expect(spawned).toBe(1);
    expect(manager.getStatus().active).toBe(false);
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

describe('Edit stats', () => {
  /** Reference O(N*M) DP LCS implementation for exact parity verification. */
  function referenceCountLineChanges(before: string, after: string): { added: number; removed: number } {
    const lines = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));
    const a = lines(before);
    const b = lines(after);
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--;
      endB--;
    }
    let row = new Array<number>(endB - start + 1).fill(0);
    for (let i = start; i < endA; i++) {
      const next = [0];
      for (let j = start; j < endB; j++) {
        const k = j - start;
        next.push(a[i] === b[j] ? row[k]! + 1 : Math.max(row[k + 1]!, next[k]!));
      }
      row = next;
    }
    const common = row[row.length - 1]!;
    return { added: endB - start - common, removed: endA - start - common };
  }

  test('countLineChanges counts changed, added and removed lines apart from the common ones', () => {
    expect(countLineChanges('a\nb\nc', 'a\nB\nc')).toEqual({ added: 1, removed: 1 });
    expect(countLineChanges('a\nb\nc\nd', 'x\na\nc\nd\ne')).toEqual({ added: 2, removed: 1 });
    expect(countLineChanges('', 'a\nb')).toEqual({ added: 2, removed: 0 });
    expect(countLineChanges('a\nb', 'a\nb')).toEqual({ added: 0, removed: 0 });
  });

  test('countLineChanges matches reference DP LCS across edge cases, scattered edits, fallback (>2048), and 10k lines', () => {
    // Empty & identical files
    const basicCases: Array<[string, string]> = [
      ['', ''],
      ['', 'line1\nline2\n'],
      ['line1\nline2\n', ''],
      ['same\nlines\nhere\n', 'same\nlines\nhere\n'],
      ['same\nlines\nhere', 'same\nlines\nhere\n'],
      // Pure insert / pure delete
      ['a\nb\nc\n', 'x\ny\na\nb\nc\nz\n'],
      ['x\ny\na\nb\nc\nz\n', 'a\nb\nc\n'],
      ['a\nb\nc\nd\n', 'a\nb\nins1\nins2\nc\nd\n'],
      ['a\nb\ndel1\ndel2\nc\nd\n', 'a\nb\nc\nd\n'],
    ];
    for (const [before, after] of basicCases) {
      expect(countLineChanges(before, after)).toEqual(referenceCountLineChanges(before, after));
    }

    // Top + bottom scattered edits on a 300-line file
    const base300 = Array.from({ length: 300 }, (_, i) => `let line_${i} = ${i}`);
    const edited300 = [...base300];
    edited300[0] = 'let line_0 = 999';
    edited300[5] = 'let line_5 = 999';
    edited300.splice(100, 3);
    edited300.splice(200, 0, 'let inserted_a = 1', 'let inserted_b = 2');
    edited300[edited300.length - 1] = 'let last_changed = true';
    expect(countLineChanges(base300.join('\n'), edited300.join('\n'))).toEqual(
      referenceCountLineChanges(base300.join('\n'), edited300.join('\n'))
    );

    // 100% completely rewritten file exercising maxD > 2048 fallback (1200 old + 1200 new => d = 2400)
    const oldRewrite = Array.from({ length: 1200 }, (_, i) => `old_line_${i}`).join('\n');
    const newRewrite = Array.from({ length: 1200 }, (_, i) => `new_line_${i}`).join('\n');
    expect(countLineChanges(oldRewrite, newRewrite)).toEqual({ added: 1200, removed: 1200 });

    // Partially overlapping file with edit distance > 2048 (exercises fallback with non-zero LCS)
    const partialOld: string[] = [];
    const partialNew: string[] = [];
    for (let i = 0; i < 1200; i++) {
      if (i % 10 === 0) {
        partialOld.push(`shared_${i}`);
        partialNew.push(`shared_${i}`);
      } else {
        partialOld.push(`old_only_${i}`);
        partialNew.push(`new_only_${i}`);
      }
    }
    // 120 shared lines, 1080 replaced => d = 2160 > 2048
    expect(countLineChanges(partialOld.join('\n'), partialNew.join('\n'))).toEqual(
      referenceCountLineChanges(partialOld.join('\n'), partialNew.join('\n'))
    );

    // 10,000-line file with 10 scattered edits (top, middle, bottom)
    const base10k = Array.from({ length: 10_000 }, (_, i) => `func step_${i}() { return ${i} }`);
    const edited10k = [...base10k];
    const editIndices = [0, 1000, 2500, 4000, 5000, 6500, 7500, 8888, 9500, 9999];
    for (const idx of editIndices) {
      edited10k[idx] = `func step_${idx}_edited() { return ${idx + 1} }`;
    }
    expect(countLineChanges(base10k.join('\n'), edited10k.join('\n'))).toEqual({ added: 10, removed: 10 });
  });
});

describe('StudioSession.listFiles() dirent parity, symlink safety, caching & burst', () => {
  test('handles internal symlinks, blocks escaped symlinks, breaks symlink cycles, and skips non-swift/json assets', () => {
    const outsideDir = makeTempProject({
      'outside.swift': 'let secret = true\n',
      'nested/deep.json': '{"secret":true}\n',
    });
    const projectDir = makeTempProject({
      'App.swift': 'import SwiftUI\n',
      'Sources/View.swift': 'struct V {}\n',
      'Resources/data.json': '{"ok":true}\n',
      'Assets/logo.png': 'PNGDATA',
      'Assets/notes.txt': 'ignored',
      'DirA/a.swift': 'let a = 1\n',
      'DirB/b.swift': 'let b = 2\n',
    });

    // Internal file symlink (allowed)
    fs.symlinkSync(path.join(projectDir, 'Sources/View.swift'), path.join(projectDir, 'AliasView.swift'));
    // Internal file symlink with non-swift extension (ignored)
    fs.symlinkSync(path.join(projectDir, 'Sources/View.swift'), path.join(projectDir, 'AliasView.txt'));
    // Internal directory symlink (allowed, deduplicated by canonical realPath)
    fs.symlinkSync(path.join(projectDir, 'Resources'), path.join(projectDir, 'LinkedResources'));
    // Escaped file and directory symlinks (blocked)
    fs.symlinkSync(path.join(outsideDir, 'outside.swift'), path.join(projectDir, 'EscapeFile.swift'));
    fs.symlinkSync(outsideDir, path.join(projectDir, 'EscapeDir'));
    // Dangling symlink (skipped cleanly)
    fs.symlinkSync(path.join(projectDir, 'does-not-exist.swift'), path.join(projectDir, 'Dangling.swift'));
    // Symlink cycles: self-loop to root, parent-loop, and mutual cycle A <-> B
    fs.symlinkSync(projectDir, path.join(projectDir, 'RootLoop'));
    fs.symlinkSync(path.join(projectDir, 'Sources'), path.join(projectDir, 'Sources/SelfLoop'));
    fs.symlinkSync(path.join(projectDir, 'DirB'), path.join(projectDir, 'DirA/ToB'));
    fs.symlinkSync(path.join(projectDir, 'DirA'), path.join(projectDir, 'DirB/ToA'));

    const session = new StudioSession(projectDir);
    const files = session.listFiles();

    expect(files).toContain('AliasView.swift');
    expect(files).toContain('App.swift');
    expect(files).toContain('Sources/View.swift');
    // Resources is reachable via either Resources/data.json or LinkedResources/data.json depending on readdir order
    expect(files.some((f) => f === 'Resources/data.json' || f === 'LinkedResources/data.json')).toBe(true);
    // DirA and DirB are both visited without infinite recursion
    expect(files.some((f) => f.endsWith('/a.swift'))).toBe(true);
    expect(files.some((f) => f.endsWith('/b.swift'))).toBe(true);

    // Excluded items
    expect(files).not.toContain('AliasView.txt');
    expect(files).not.toContain('Assets/logo.png');
    expect(files).not.toContain('Assets/notes.txt');
    expect(files).not.toContain('EscapeFile.swift');
    expect(files).not.toContain('EscapeDir/outside.swift');
    expect(files).not.toContain('Dangling.swift');
  });

  test('caches listFiles() with shallow copy isolation and invalidates on edits, rollback, and external changes', async () => {
    const projectDir = makeTempProject({
      'App.swift': 'let v = 1\n',
    });
    const session = new StudioSession(projectDir);

    // Shallow copy isolation: mutating returned array must not corrupt cache
    const first = session.listFiles();
    expect(first).toEqual(['App.swift']);
    first.push('Mutated.swift');
    expect(session.listFiles()).toEqual(['App.swift']);

    // applyAtomicEdits (calls putFile) immediately invalidates cache
    const change = session.applyAtomicEdits([{ path: 'Added.swift', content: 'let added = true\n' }], 'Add file');
    expect(session.listFiles()).toEqual(['Added.swift', 'App.swift']);

    // rollbackSnapshot immediately invalidates cache
    session.rollbackSnapshot(change.snapshot);
    expect(session.listFiles()).toEqual(['App.swift']);

    // External file creation: cached within TTL, visible immediately on invalidateFileListCache()
    fs.writeFileSync(path.join(projectDir, 'External.swift'), 'let ext = 1\n');
    expect(session.listFiles()).toEqual(['App.swift']);
    session.invalidateFileListCache();
    expect(session.listFiles()).toEqual(['App.swift', 'External.swift']);

    // TTL expiration (>500ms) refreshes without explicit invalidation
    fs.writeFileSync(path.join(projectDir, 'AfterTtl.swift'), 'let ttl = 1\n');
    expect(session.listFiles()).toEqual(['App.swift', 'External.swift']);
    await Bun.sleep(550);
    expect(session.listFiles()).toEqual(['AfterTtl.swift', 'App.swift', 'External.swift']);
  });

  test('handles 5,000-file project burst accurately', () => {
    const projectDir = makeTempProject();
    // Create 5,000 files across 50 directories (100 .swift/.json + 4,900 non-code assets)
    for (let d = 0; d < 50; d++) {
      const subDir = path.join(projectDir, `dir_${String(d).padStart(2, '0')}`);
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(path.join(subDir, `File_${d}.swift`), `let x = ${d}\n`);
      fs.writeFileSync(path.join(subDir, `Config_${d}.json`), `{"d":${d}}\n`);
      for (let a = 0; a < 98; a++) {
        fs.writeFileSync(path.join(subDir, `asset_${a}.png`), '');
      }
    }

    const session = new StudioSession(projectDir);
    const first = session.listFiles();
    expect(first.length).toBe(100);
    for (let i = 0; i < 19; i++) {
      expect(session.listFiles()).toEqual(first);
    }
  });
});

describe('studioCliCommand', () => {
  test('names the published package only when Studio runs from it', () => {
    expect(studioCliCommand('/home/me/.bun/install/cache/node_modules/@openpeach/cli/dist/cli.js')).toEqual(['bunx', '@openpeach/cli']);
    expect(studioCliCommand('/home/me/openpeach/packages/cli/src/cli.ts')).toEqual(['bun', '/home/me/openpeach/packages/cli/src/cli.ts']);
  });
});
