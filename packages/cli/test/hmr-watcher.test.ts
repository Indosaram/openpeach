import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applySceneDiff,
  type HmrErrorMessage,
  type HmrUpdateMessage,
  type SceneDiffPacket,
  type SerializableSceneNode,
} from '../../streaming/src/index.ts';
import { resolveDevicePreset } from '../../core/src/device-presets.ts';
import {
  HmrWatcher,
  startHmrServer,
  type HmrBroadcastMessage,
  type HmrServerHandle,
} from '../src/hmr-watcher.ts';

function collectAllText(node: SerializableSceneNode | null | undefined): string[] {
  if (!node) return [];
  const out: string[] = [];
  if (typeof node.text === 'string' && node.text.length > 0) {
    out.push(node.text);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      out.push(...collectAllText(child));
    }
  }
  return out;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

class WsTestClient {
  readonly ws: WebSocket;
  private queue: any[] = [];
  private waiters: Array<{
    predicate: (msg: any) => boolean;
    resolve: (msg: any) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      const parsed = JSON.parse(String(event.data));
      const waiterIdx = this.waiters.findIndex((w) => w.predicate(parsed));
      if (waiterIdx !== -1) {
        const waiter = this.waiters.splice(waiterIdx, 1)[0]!;
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
      } else {
        this.queue.push(parsed);
      }
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const w of this.waiters.splice(0)) {
        clearTimeout(w.timer);
        w.reject(new Error('WebSocket closed before expected message arrived'));
      }
    });
  }

  static connect(url: string, timeoutMs = 3000): Promise<WsTestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting to ${url}`));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new WsTestClient(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`WebSocket connection failed for ${url}`));
      });
    });
  }

  waitFor<T = any>(predicate: (msg: any) => boolean, timeoutMs = 3000): Promise<T> {
    const queuedIdx = this.queue.findIndex(predicate);
    if (queuedIdx !== -1) {
      return Promise.resolve(this.queue.splice(queuedIdx, 1)[0] as T);
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WebSocket message`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function makeSampleAppSource(headline: string, extraBody = ''): string {
  return `import React, { useRef } from 'react';
import { View, Text, StyleSheet } from 'react-native';

export default function App() {
  const mountToken = useRef('session-' + Math.random().toString(36).slice(2, 8));
  ${extraBody}
  return (
    <View testID="hmr-root" style={styles.container}>
      <Text testID="hmr-headline" style={styles.title}>${headline}</Text>
      <Text testID="hmr-token" style={styles.subtitle}>{mountToken.current}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 22,
    color: '#111111',
  },
  subtitle: {
    fontSize: 13,
    color: '#666666',
  },
});
`;
}

describe('Todo 8 — Bun HMR File Watcher & Live WebSocket Scene HMR Loop', () => {
  let tempProjectDir: string;
  let appFilePath: string;
  let serverHandle: HmrServerHandle | null = null;
  let client: WsTestClient | null = null;

  beforeAll(() => {
    tempProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hmr-app-'));
    appFilePath = path.join(tempProjectDir, 'App.tsx');

    fs.writeFileSync(
      path.join(tempProjectDir, 'package.json'),
      JSON.stringify(
        {
          name: 'temp-hmr-rn-app',
          version: '1.0.0',
          main: 'App.tsx',
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(appFilePath, makeSampleAppSource('Hello Initial HMR'), 'utf8');
  });

  afterAll(async () => {
    client?.close();
    client = null;
    if (serverHandle) {
      await serverHandle.stop();
      serverHandle = null;
    }
    if (tempProjectDir && fs.existsSync(tempProjectDir)) {
      fs.rmSync(tempProjectDir, { recursive: true, force: true });
    }
  });

  test('happy path: edits trigger hmr_update over WebSocket with <250ms max and <100ms p50 latency while preserving React root state', async () => {
    serverHandle = await startHmrServer({
      projectDir: tempProjectDir,
      port: 0,
      debounceMs: 15,
    });

    client = await WsTestClient.connect(serverHandle.wsUrl);

    // 1. Initial keyframe on connect
    const initialPacket = await client.waitFor<SceneDiffPacket>(
      (msg) => msg.type === 'scene_diff' && msg.isKeyframe === true
    );
    let currentScene = applySceneDiff(null, initialPacket);
    const initialTexts = collectAllText(currentScene);
    expect(initialTexts).toContain('Hello Initial HMR');

    const initialToken = initialTexts.find((t) => t.startsWith('session-'));
    expect(initialToken).toBeDefined();

    // 2. Perform 5 consecutive live edits and measure edit-to-WebSocket-frame latency
    const editLatenciesMs: number[] = [];
    const serverRebuildMs: number[] = [];

    for (let i = 1; i <= 5; i++) {
      const nextText = `Hot Reloaded Headline #${i}`;
      const updatePromise = client.waitFor<HmrUpdateMessage>(
        (msg) => msg.type === 'hmr_update' && msg.version >= i
      );

      const tWrite = performance.now();
      fs.writeFileSync(appFilePath, makeSampleAppSource(nextText), 'utf8');

      const updateMsg = await updatePromise;
      const e2eLatencyMs = Math.round((performance.now() - tWrite) * 100) / 100;
      editLatenciesMs.push(e2eLatencyMs);
      serverRebuildMs.push(updateMsg.rebuildMs);

      expect(updateMsg.type).toBe('hmr_update');
      expect(updateMsg.changedFile).toBe('App.tsx');
      expect(updateMsg.statePreserved).toBe(true);
      expect(updateMsg.rebuildMs).toBeGreaterThanOrEqual(0);
      expect(updateMsg.diff.type).toBe('scene_diff');
      expect(updateMsg.diff.patches.length).toBeGreaterThan(0);

      currentScene = applySceneDiff(currentScene, updateMsg.diff);
      const updatedTexts = collectAllText(currentScene);
      expect(updatedTexts).toContain(nextText);
      // React useRef state preserved across hot reload without unmount/remount
      expect(updatedTexts).toContain(initialToken!);
      expect(client.closed).toBe(false);
    }

    const p50Latency = percentile(editLatenciesMs, 50);
    const maxLatency = Math.max(...editLatenciesMs);
    expect(maxLatency).toBeLessThan(250);
    expect(p50Latency).toBeLessThan(100);

    const stats = serverHandle.watcher.getStats();
    expect(stats.updateCount).toBeGreaterThanOrEqual(5);
    expect(stats.errorCount).toBe(0);
    expect(stats.p50RebuildMs).toBeLessThan(100);
    expect(stats.maxRebuildMs).toBeLessThan(250);
  });

  test('failure path: invalid JSX emits hmr_error without crashing server, and restoring valid JSX recovers with clean hmr_update', async () => {
    expect(serverHandle).not.toBeNull();
    expect(client).not.toBeNull();

    // 1. Write broken JSX syntax
    const errorPromise = client!.waitFor<HmrErrorMessage>((msg) => msg.type === 'hmr_error');
    fs.writeFileSync(
      appFilePath,
      `import React from 'react';
import { View, Text } from 'react-native';
export default function App() {
  return <View><Text>Broken JSX Without Closing Tag</View>;
}
`,
      'utf8'
    );

    const errMsg = await errorPromise;
    expect(errMsg.type).toBe('hmr_error');
    expect(errMsg.phase).toBe('bundle');
    expect(errMsg.error.length).toBeGreaterThan(0);
    expect(errMsg.changedFile).toBe('App.tsx');
    expect(client!.closed).toBe(false);

    // 2. Restore valid JSX -> auto-recover with clean hmr_update
    const recoverPromise = client!.waitFor<HmrUpdateMessage>((msg) => msg.type === 'hmr_update');
    fs.writeFileSync(appFilePath, makeSampleAppSource('Recovered Cleanly After Syntax Error'), 'utf8');

    const recoveredMsg = await recoverPromise;
    expect(recoveredMsg.type).toBe('hmr_update');
    expect(recoveredMsg.diff.type).toBe('scene_diff');
    const recoveredScene = applySceneDiff(
      serverHandle!.watcher.getLastGoodScene(),
      recoveredMsg.diff
    );
    // Applying diff or checking current scene from watcher should reflect recovered text
    const currentWatcherScene = serverHandle!.watcher.getCurrentScene();
    expect(collectAllText(currentWatcherScene)).toContain('Recovered Cleanly After Syntax Error');
    expect(recoveredScene).not.toBeNull();
    expect(client!.closed).toBe(false);

    const stats = serverHandle!.watcher.getStats();
    expect(stats.errorCount).toBeGreaterThanOrEqual(1);
    expect(stats.lastError).toBeNull();
  });

  test('runtime error path: render exception emits hmr_error and recovers cleanly without crashing', async () => {
    expect(serverHandle).not.toBeNull();
    expect(client).not.toBeNull();

    const errorPromise = client!.waitFor<HmrErrorMessage>((msg) => msg.type === 'hmr_error');
    fs.writeFileSync(
      appFilePath,
      makeSampleAppSource('Will Throw', `throw new Error('Intentional HMR render crash');`),
      'utf8'
    );

    const errMsg = await errorPromise;
    expect(errMsg.type).toBe('hmr_error');
    expect(errMsg.error).toContain('Intentional HMR render crash');
    expect(client!.closed).toBe(false);

    const recoverPromise = client!.waitFor<HmrUpdateMessage>((msg) => msg.type === 'hmr_update');
    fs.writeFileSync(appFilePath, makeSampleAppSource('Recovered After Runtime Error'), 'utf8');

    const recoveredMsg = await recoverPromise;
    expect(recoveredMsg.type).toBe('hmr_update');
    expect(collectAllText(serverHandle!.watcher.getCurrentScene())).toContain(
      'Recovered After Runtime Error'
    );
  });

  test('packages/web/public/index.html wires hmr_update HUD badge and auto-clearing hmr_error overlay banner', () => {
    const htmlPath = path.resolve(import.meta.dir, '../../web/public/index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');

    expect(html).toContain("msg.type === 'hmr_update'");
    expect(html).toContain("msg.type === 'hmr_error'");
    expect(html).toContain('hmr-hud');
    expect(html).toContain('hmr-error-banner');
  });

  test('HmrWatcher.stop() cleanly closes watchers and prevents further broadcasts', async () => {
    const standaloneWatcher = new HmrWatcher({
      projectDir: tempProjectDir,
      debounceMs: 15,
    });
    const received: any[] = [];
    standaloneWatcher.onMessage((msg) => received.push(msg));
    await standaloneWatcher.start();
    expect(standaloneWatcher.isRunning()).toBe(true);

    await standaloneWatcher.stop();
    expect(standaloneWatcher.isRunning()).toBe(false);

    const countBefore = received.length;
    fs.writeFileSync(appFilePath, makeSampleAppSource('Post Stop Edit'), 'utf8');
    await Bun.sleep(60);
    expect(received.length).toBe(countBefore);
  });
});

describe('HmrWatcher module isolation and device preset', () => {
  test('rebuilds do not grow the module registry', async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hmr-registry-'));
    const appPath = path.join(projectDir, 'App.tsx');
    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'hmr-registry-app', version: '1.0.0', main: 'App.tsx' }),
      'utf8'
    );
    fs.writeFileSync(appPath, makeSampleAppSource('Registry 0'), 'utf8');
    const watcher = new HmrWatcher({ projectDir, debounceMs: 5 });
    const bundleEntries = () =>
      Object.keys(require.cache).filter((k) => k.includes('openpeach-hmr-bundle-')).length;
    try {
      await watcher.start();
      const before = bundleEntries();
      for (let i = 1; i <= 12; i++) {
        const next = new Promise<HmrBroadcastMessage>((resolve) => {
          const off = watcher.onMessage((msg) => {
            if (msg.type === 'hmr_update' && collectAllText(watcher.getCurrentScene()).includes(`Registry ${i}`)) {
              off();
              resolve(msg);
            }
          });
        });
        fs.writeFileSync(appPath, makeSampleAppSource(`Registry ${i}`), 'utf8');
        expect((await next).type).toBe('hmr_update');
      }
      expect(watcher.getStats().updateCount).toBeGreaterThanOrEqual(12);
      expect(bundleEntries()).toBe(before);
      expect(bundleEntries()).toBe(0);
    } finally {
      await watcher.stop();
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('hmr_update diffs are positional and apply with a positional-only applier', async () => {
    const listSource = (ids: string[]) => `import React from 'react';
import { View, Text } from 'react-native';
export default function App() {
  return (
    <View testID="list-root">
      ${ids.map((id) => `<Text testID="row-${id}">Row ${id}</Text>`).join('\n      ')}
    </View>
  );
}
`;
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-hmr-positional-'));
    const appPath = path.join(projectDir, 'App.tsx');
    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'hmr-positional-app', version: '1.0.0', main: 'App.tsx' }),
      'utf8'
    );
    fs.writeFileSync(appPath, listSource(['a', 'b', 'c']), 'utf8');
    const watcher = new HmrWatcher({ projectDir, debounceMs: 5 });
    try {
      const keyframe = await watcher.start();
      expect(keyframe.pathScheme).toBe('positional');
      // The dashboard applier ignores pathScheme, i.e. it is the legacy positional applier.
      const positionalApply = (prev: SerializableSceneNode | null, packet: SceneDiffPacket) => {
        const { pathScheme: _ignored, ...legacy } = packet;
        return applySceneDiff(prev, legacy);
      };
      let dashboardScene = positionalApply(null, keyframe);

      const update = new Promise<HmrUpdateMessage>((resolve) => {
        const off = watcher.onMessage((msg) => {
          if (msg.type === 'hmr_update') {
            off();
            resolve(msg);
          }
        });
      });
      // Inserting a keyed row at the top is where keyed and positional paths diverge.
      fs.writeFileSync(appPath, listSource(['z', 'a', 'b', 'c']), 'utf8');
      const msg = await update;
      expect(msg.diff.pathScheme).toBe('positional');
      dashboardScene = positionalApply(dashboardScene, msg.diff);
      expect(dashboardScene).toEqual(watcher.getCurrentScene());
      expect(collectAllText(dashboardScene)).toEqual(['Row z', 'Row a', 'Row b', 'Row c']);
    } finally {
      await watcher.stop();
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test('device preset supplies viewport size and SafeAreaView insets', () => {
    const preset = resolveDevicePreset('pixel-9');
    const watcher = new HmrWatcher({ projectDir: os.tmpdir(), device: 'pixel-9', watch: false });
    expect(watcher.width).toBe(preset.width);
    expect(watcher.height).toBe(preset.height);
    expect(watcher.safeArea).toEqual(preset.safeArea);
  });
});
