import { spawn as cpSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  LiveProjectAdapter,
  LiveProjectAdapterStartOptions,
} from '../../cli/src/project-adapter.ts';
import type { DevicePreset } from '../../core/src/device-presets.ts';
import type {
  HmrErrorMessage,
  SceneDiffPacket,
  ServerStreamMessage,
} from '../../streaming/src/protocol.ts';
import { injectFlutterShimIntoHtml } from './bridge-shim.ts';
import {
  detectFlutterProject,
  type FlutterProjectDetection,
} from './project-scanner.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.frag': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export const FLUTTER_MOUNT_PREFIX = '/__flutter_app__';

function safeResolveUnder(rootDir: string, relPath: string): string | null {
  const clean = relPath.replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, clean);
  const rel = path.relative(rootDir, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

export function resolveFlutterBinary(): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          process.env.FLUTTER_BIN,
          Bun.which('flutter.bat'),
          Bun.which('flutter'),
        ]
      : [
          process.env.FLUTTER_BIN,
          Bun.which('flutter'),
          '/opt/homebrew/bin/flutter',
          '/usr/local/bin/flutter',
        ];
  for (const bin of candidates.filter((v): v is string => Boolean(v))) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

const EPHEMERAL_FLUTTER_WEB_INDEX_HTML = `<!DOCTYPE html>
<html>
<head>
  <base href="./">
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>Flutter App</title>
</head>
<body>
  <script src="flutter_bootstrap.js" async></script>
</body>
</html>
`;

function prepareEphemeralWebBuildDir(appDir: string, workspaceRoot?: string): string {
  const hash = crypto.createHash('sha256').update(appDir).digest('hex').slice(0, 12);
  const scratchRoot = path.join(os.tmpdir(), `openpeach-flutter-web-${hash}`);
  fs.rmSync(scratchRoot, { recursive: true, force: true });
  fs.mkdirSync(scratchRoot, { recursive: true });

  const linkChildrenExcept = (srcDir: string, dstDir: string, skip: Set<string>) => {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const src = path.join(srcDir, entry.name);
      const dst = path.join(dstDir, entry.name);
      const isDirTarget =
        entry.isDirectory() ||
        (entry.isSymbolicLink() && (() => { try { return fs.statSync(src).isDirectory(); } catch { return false; } })());
      try {
        if (process.platform === 'win32' && isDirTarget) {
          fs.symlinkSync(src, dst, 'junction');
        } else {
          fs.symlinkSync(src, dst, isDirTarget ? 'dir' : 'file');
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') {
          if (isDirTarget) {
            fs.cpSync(src, dst, { recursive: true, force: true });
          } else {
            try {
              fs.linkSync(src, dst);
            } catch {
              fs.copyFileSync(src, dst);
            }
          }
        }
      }
    }
  };

  let scratchAppDir = scratchRoot;
  if (workspaceRoot && path.resolve(workspaceRoot) !== path.resolve(appDir)) {
    const relApp = path.relative(workspaceRoot, appDir);
    const segments = relApp.split(path.sep).filter(Boolean);
    let curSrc = workspaceRoot;
    let curDst = scratchRoot;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      linkChildrenExcept(curSrc, curDst, new Set([seg, '.git']));
      curSrc = path.join(curSrc, seg);
      curDst = path.join(curDst, seg);
    }
    scratchAppDir = curDst;
  }

  linkChildrenExcept(appDir, scratchAppDir, new Set(['web', 'build', '.git']));
  const webDir = path.join(scratchAppDir, 'web');
  fs.mkdirSync(webDir, { recursive: true });
  fs.writeFileSync(path.join(webDir, 'index.html'), EPHEMERAL_FLUTTER_WEB_INDEX_HTML, 'utf8');
  return scratchAppDir;
}

/**
 * Ensures a built Flutter web directory containing `index.html` exists by invoking
 * `flutter build web` when missing. For mobile-only Flutter apps that lack a `web/`
 * folder, builds inside an ephemeral symlinked overlay in `os.tmpdir()` so tracked
 * source files in the target repository are NEVER modified.
 */
export async function ensureFlutterWebBuild(
  appDir: string,
  workspaceRoot?: string
): Promise<string> {
  const buildWebDir = path.join(appDir, 'build', 'web');
  if (fs.existsSync(path.join(buildWebDir, 'index.html'))) {
    return buildWebDir;
  }

  const flutterBin = resolveFlutterBinary();
  if (!flutterBin) {
    throw new Error(
      `Flutter web build not found at "${buildWebDir}" and no \`flutter\` binary was found in PATH. Run \`flutter build web\` first.`
    );
  }

  const hasWebFolder = fs.existsSync(path.join(appDir, 'web', 'index.html'));
  const targetBuildCwd = hasWebFolder
    ? appDir
    : prepareEphemeralWebBuildDir(appDir, workspaceRoot);
  const targetBuildWebDir = path.join(targetBuildCwd, 'build', 'web');

  let stdout = '';
  let stderr = '';
  let exitCode = 1;
  if (process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(flutterBin)) {
    const quoteWinCmdArg = (arg: string): string => {
      if (/[\0\r\n]/.test(arg)) throw new Error('Invalid control character in command argument');
      if (arg.length === 0) return '""';
      if (!/[\s"&|<>()^;=%]/.test(arg)) return arg;
      return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
    };
    const cmdLine = `"${[quoteWinCmdArg(flutterBin), 'build', 'web', '--no-wasm-dry-run'].join(' ')}"`;
    const res = await new Promise<{ stdout: string; stderr: string; exitCode: number }>((resolve) => {
      const child = cpSpawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
        cwd: targetBuildCwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsVerbatimArguments: true,
        windowsHide: true,
      });
      let out = '';
      let err = '';
      child.stdout?.on('data', (d: Buffer | string) => { out += d.toString(); });
      child.stderr?.on('data', (d: Buffer | string) => { err += d.toString(); });
      child.on('error', (e) => resolve({ stdout: out, stderr: e.message, exitCode: 127 }));
      child.on('close', (c) => resolve({ stdout: out, stderr: err, exitCode: c ?? 1 }));
    });
    stdout = res.stdout;
    stderr = res.stderr;
    exitCode = res.exitCode;
  } else {
    const proc = Bun.spawn([flutterBin, 'build', 'web', '--no-wasm-dry-run'], {
      cwd: targetBuildCwd,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
  }

  if (exitCode !== 0 || !fs.existsSync(path.join(targetBuildWebDir, 'index.html'))) {
    throw new Error(
      `\`flutter build web\` failed in "${targetBuildCwd}" (exit ${exitCode}):\n${stderr || stdout}`
    );
  }
  return targetBuildWebDir;
}

export class FlutterProjectAdapter implements LiveProjectAdapter {
  readonly kind = 'flutter' as const;

  private readonly projectDir: string;
  private readonly listeners = new Set<(msg: ServerStreamMessage) => void>();
  private detection: FlutterProjectDetection | null = null;
  private activeDevice: DevicePreset | null = null;
  private watcher: fs.FSWatcher | null = null;
  private dirWatchers = new Map<string, { watcher: fs.FSWatcher; ino: number }>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private lastError: HmrErrorMessage | null = null;
  private reloadSeq = 0;

  constructor(projectDir: string) {
    this.projectDir = path.resolve(projectDir);
  }

  private broadcast(msg: ServerStreamMessage): void {
    for (const cb of this.listeners) {
      try {
        cb(msg);
      } catch {
        // isolate listener errors
      }
    }
  }

  async start(opts: LiveProjectAdapterStartOptions): Promise<void> {
    this.activeDevice = opts.device;
    this.lastError = null;
    const detected = detectFlutterProject(this.projectDir);
    if (!detected) {
      throw new Error(`No Flutter project detected at "${this.projectDir}".`);
    }
    const builtDir = await ensureFlutterWebBuild(
      detected.appDir,
      detected.workspaceRootDir ?? (detected.isWorkspaceRoot ? detected.projectDir : undefined)
    );
    this.detection = {
      ...detected,
      buildWebDirAbs: builtDir,
      hasBuiltWebDir: true,
    };

    this.stopped = false;
    if (opts.hmr) {
      const ignored = new Set(['.git', 'node_modules']);
      const triggerReload = () => {
        if (this.stopped) return;
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null;
          if (this.stopped) return;
          this.reloadSeq += 1;
          this.broadcast({
            type: 'tauri_ipc_event',
            event: 'openpeach:webview_reload',
            payload: { seq: this.reloadSeq, framework: 'flutter' },
            timestampMs: Date.now(),
          });
        }, 150);
      };
      const evictTree = (dirAbs: string) => {
        if (!this.dirWatchers.has(dirAbs)) return;
        const prefix = dirAbs.endsWith(path.sep) ? dirAbs : dirAbs + path.sep;
        for (const [k, entry] of this.dirWatchers) {
          if (k === dirAbs || k.startsWith(prefix)) {
            this.dirWatchers.delete(k);
            try { entry.watcher.close(); } catch {}
          }
        }
      };
      const watchTree = (dirAbs: string) => {
        if (this.stopped) return;
        let st: fs.Stats;
        try { st = fs.lstatSync(dirAbs); } catch { return; }
        if (!st.isDirectory() || st.isSymbolicLink()) return;
        const existing = this.dirWatchers.get(dirAbs);
        if (existing) {
          if (existing.ino === st.ino) return;
          evictTree(dirAbs);
        }
        try {
          const w = fs.watch(dirAbs, { recursive: false }, (_ev, rawFilename) => {
            if (this.stopped) return;
            if (rawFilename) {
              const name = String(rawFilename);
              if (!ignored.has(name)) {
                const full = path.join(dirAbs, name);
                try {
                  const cst = fs.lstatSync(full);
                  if (cst.isDirectory() && !cst.isSymbolicLink()) watchTree(full);
                } catch {
                  evictTree(full);
                }
              }
            }
            triggerReload();
          });
          w.on('error', () => { evictTree(dirAbs); });
          this.dirWatchers.set(dirAbs, { watcher: w, ino: st.ino });
        } catch {
          return;
        }
        try {
          for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
            if (entry.isDirectory() && !entry.isSymbolicLink() && !ignored.has(entry.name)) {
              watchTree(path.join(dirAbs, entry.name));
            }
          }
        } catch {
          // ignore
        }
      };
      if (process.platform === 'linux') {
        watchTree(builtDir);
      } else {
        try {
          this.watcher = fs.watch(builtDir, { recursive: true }, triggerReload);
          this.watcher.on('error', () => {});
        } catch {
          watchTree(builtDir);
        }
      }
    }
  }

  async handleHttp(
    _req: Request,
    pathname: string,
    _searchParams: URLSearchParams
  ): Promise<Response | null> {
    if (!this.detection) return null;
    if (pathname !== FLUTTER_MOUNT_PREFIX && !pathname.startsWith(`${FLUTTER_MOUNT_PREFIX}/`)) {
      return null;
    }

    const subPath = pathname.slice(FLUTTER_MOUNT_PREFIX.length) || '/index.html';
    const rel = subPath === '/' ? 'index.html' : subPath.replace(/^\/+/, '');
    let filePath = safeResolveUnder(this.detection.buildWebDirAbs, rel);
    if (!filePath) {
      return new Response('Forbidden', { status: 403 });
    }

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      const indexCandidate = fs.existsSync(filePath)
        ? path.join(filePath, 'index.html')
        : path.join(this.detection.buildWebDirAbs, 'index.html');
      if (fs.existsSync(indexCandidate)) {
        filePath = indexCandidate;
      } else {
        return new Response('Not Found', { status: 404 });
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    if (ext === '.html') {
      const rawHtml = fs.readFileSync(filePath, 'utf8');
      const platform = this.activeDevice?.os === 'android' ? 'android' : 'ios';
      const safeArea = this.activeDevice?.safeArea ?? { top: 59, bottom: 34, left: 0, right: 0 };
      const injected = injectFlutterShimIntoHtml(rawHtml, {
        appName: this.detection.appName,
        platform,
        safeArea,
      });
      return new Response(injected, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
        },
      });
    }

    const bytes = fs.readFileSync(filePath);
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
      },
    });
  }

  async onDeviceChange(device: DevicePreset): Promise<SceneDiffPacket | null> {
    this.activeDevice = device;
    return null;
  }

  onMessage(cb: (msg: ServerStreamMessage) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  getRunConfig(): Record<string, unknown> {
    return {
      projectType: 'flutter',
      framework: 'flutter',
      renderMode: 'webview',
      appName: this.detection?.appName ?? path.basename(this.projectDir),
      webviewUrl: `${FLUTTER_MOUNT_PREFIX}/index.html`,
      device: this.activeDevice?.id ?? 'iphone-17-pro',
    };
  }

  getLastHmrError(): HmrErrorMessage | null {
    return this.lastError;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
    for (const { watcher } of this.dirWatchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.dirWatchers.clear();
  }
}

export function createFlutterProjectAdapter(projectDir: string): LiveProjectAdapter {
  return new FlutterProjectAdapter(projectDir);
}
