import fs from 'node:fs';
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
import { injectCapacitorShimIntoHtml, rewriteSafeAreaEnv } from './bridge-shim.ts';
import {
  detectCapacitorProject,
  type CapacitorProjectDetection,
} from './project-scanner.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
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
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

export const CAPACITOR_MOUNT_PREFIX = '/__capacitor_app__';

function safeResolveUnder(rootDir: string, relPath: string): string | null {
  const clean = relPath.replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, clean);
  const rel = path.relative(rootDir, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

export class CapacitorProjectAdapter implements LiveProjectAdapter {
  readonly kind = 'capacitor' as const;

  private readonly projectDir: string;
  private readonly listeners = new Set<(msg: ServerStreamMessage) => void>();
  private detection: CapacitorProjectDetection | null = null;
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
    const detected = detectCapacitorProject(this.projectDir);
    if (!detected) {
      throw new Error(`No Capacitor project detected at "${this.projectDir}".`);
    }
    if (!detected.hasBuiltWebDir) {
      throw new Error(
        `Capacitor webDir "${detected.webDirAbs}" does not contain index.html. Run your web build (e.g. \`npm run build\`) first.`
      );
    }
    this.detection = detected;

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
            payload: { seq: this.reloadSeq, framework: 'capacitor' },
            timestampMs: Date.now(),
          });
        }, 120);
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
        watchTree(detected.webDirAbs);
      } else {
        try {
          this.watcher = fs.watch(detected.webDirAbs, { recursive: true }, triggerReload);
          this.watcher.on('error', () => {});
        } catch {
          watchTree(detected.webDirAbs);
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
    if (pathname !== CAPACITOR_MOUNT_PREFIX && !pathname.startsWith(`${CAPACITOR_MOUNT_PREFIX}/`)) {
      return null;
    }

    const subPath = pathname.slice(CAPACITOR_MOUNT_PREFIX.length) || '/index.html';
    const rel = subPath === '/' ? 'index.html' : subPath.replace(/^\/+/, '');
    let filePath = safeResolveUnder(this.detection.webDirAbs, rel);
    if (!filePath) {
      return new Response('Forbidden', { status: 403 });
    }

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      const indexCandidate = fs.existsSync(filePath)
        ? path.join(filePath, 'index.html')
        : path.join(this.detection.webDirAbs, 'index.html');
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
      const injected = injectCapacitorShimIntoHtml(
        rawHtml,
        {
          appId: this.detection.appId,
          appName: this.detection.appName,
          platform,
          safeArea,
          pluginsConfig: this.detection.plugins,
        },
        true
      );
      return new Response(injected, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
        },
      });
    }

    const rewritable = ext === '.css' || ext === '.js' || ext === '.mjs';
    const body = rewritable ? rewriteSafeAreaEnv(fs.readFileSync(filePath, 'utf8')) : fs.readFileSync(filePath);
    return new Response(body, {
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
      projectType: 'capacitor',
      framework: 'capacitor',
      renderMode: 'webview',
      appName: this.detection?.appName ?? path.basename(this.projectDir),
      appId: this.detection?.appId ?? '',
      webviewUrl: `${CAPACITOR_MOUNT_PREFIX}/index.html`,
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

export function createCapacitorProjectAdapter(projectDir: string): LiveProjectAdapter {
  return new CapacitorProjectAdapter(projectDir);
}
