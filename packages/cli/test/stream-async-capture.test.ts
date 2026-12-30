import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ServerWebSocket } from 'bun';
import {
  DEFAULT_WS_BACKPRESSURE_LIMIT_BYTES,
  LocalSimulatorStreamManager,
  defaultCommandRunner,
  type CommandRunner,
  type LocalNativeSimulator,
} from '../src/commands/stream.ts';

const activeManagers: LocalSimulatorStreamManager[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeManagers.length > 0) {
    await activeManagers.pop()!.stopAll();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeFakePng(seed: number, size = 128): Uint8Array {
  const buf = new Uint8Array(size);
  // PNG magic header
  buf[0] = 0x89;
  buf[1] = 0x50;
  buf[2] = 0x4e;
  buf[3] = 0x47;
  for (let i = 4; i < size; i++) {
    buf[i] = (seed + i) & 0xff;
  }
  return buf;
}

function connectWsViewer(wsUrl: string): {
  ws: WebSocket;
  frames: Uint8Array[];
  waitForFrames: (count: number, timeoutMs?: number) => Promise<Uint8Array[]>;
  waitForOpen: (timeoutMs?: number) => Promise<void>;
} {
  const ws = new WebSocket(wsUrl);
  ws.binaryType = 'arraybuffer';
  const frames: Uint8Array[] = [];
  const waiters: Array<{ target: number; resolve: (f: Uint8Array[]) => void }> = [];

  let opened = false;
  const openWaiters: Array<() => void> = [];

  ws.onopen = () => {
    opened = true;
    while (openWaiters.length > 0) openWaiters.shift()!();
  };

  ws.onmessage = (ev) => {
    if (typeof ev.data !== 'string') {
      frames.push(new Uint8Array(ev.data as ArrayBuffer));
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (frames.length >= waiters[i]!.target) {
          const w = waiters.splice(i, 1)[0]!;
          w.resolve(frames);
        }
      }
    }
  };

  return {
    ws,
    frames,
    waitForOpen(timeoutMs = 3000) {
      if (opened) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('WS open timeout')), timeoutMs);
        openWaiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    },
    waitForFrames(count: number, timeoutMs = 4000) {
      if (frames.length >= count) return Promise.resolve(frames);
      return new Promise<Uint8Array[]>((resolve, reject) => {
        const t = setTimeout(
          () => reject(new Error(`WS frame timeout: expected ${count}, got ${frames.length}`)),
          timeoutMs
        );
        waiters.push({
          target: count,
          resolve: (f) => {
            clearTimeout(t);
            resolve(f);
          },
        });
      });
    },
  };
}

describe('async stream capture runner, frame dedup, and WS backpressure', () => {
  test('event loop stays responsive (<20ms HTTP latency) during slow capture subprocesses and multi-sim captures run concurrently', async () => {
    // Subprocess that sleeps 150ms then writes a distinct binary frame
    let seq = 0;
    const slowSubprocessRunner: CommandRunner = (_cmd, _args, opts) => {
      const id = ++seq;
      return defaultCommandRunner(
        process.execPath,
        [
          '-e',
          `await Bun.sleep(150); const b = new Uint8Array(64); b[0]=0x89; b[1]=0x50; b[2]=0x4e; b[3]=0x47; b[4]=${id & 0xff}; process.stdout.write(b);`,
        ],
        opts
      );
    };

    const manager = new LocalSimulatorStreamManager({
      port: 0,
      runner: slowSubprocessRunner,
    });
    activeManagers.push(manager);

    const sims: LocalNativeSimulator[] = [1, 2, 3, 4].map((i) => ({
      id: `android-emu-${i}`,
      platform: 'android',
      name: `Pixel Sim ${i}`,
      serial: `emulator-555${i}`,
      state: 'booted',
    }));

    const metas = await Promise.all(
      sims.map((device) =>
        manager.startStream({
          device,
          fps: 10,
        })
      )
    );

    const t0 = performance.now();
    // Connect a viewer to each of the 4 simulators simultaneously (--all scenario)
    const viewers = metas.map((m) => connectWsViewer(m.wsUrl));

    // Probe HTTP responsiveness while all 4 slow capture subprocesses are in flight
    const latencies: number[] = [];
    for (let i = 0; i < 10; i++) {
      const reqStart = performance.now();
      const res = await fetch(`${manager.serverUrl}/api/streams`);
      expect(res.status).toBe(200);
      await res.json();
      latencies.push(performance.now() - reqStart);
      await Bun.sleep(12);
    }

    // Wait for all 4 viewers to receive their first frame
    await Promise.all(viewers.map((v) => v.waitForFrames(1, 3000)));
    const totalWallMs = performance.now() - t0;

    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length / 2)]!;
    expect(p50).toBeLessThan(20);
    // 4 x 150ms serialized would be >= 600ms; concurrent should finish well under 500ms
    expect(totalWallMs).toBeLessThan(500);

    for (const v of viewers) v.ws.close();
  });

  test('timeout/kill guard terminates hung capture subprocesses cleanly (including SIGTERM-ignoring process) without leaking child processes', async () => {
    // 1. Missing executable returns exitCode 127 cleanly
    const enoent = await defaultCommandRunner('__nonexistent_openpeach_binary_xyz__', []);
    expect(enoent.exitCode).toBe(127);
    expect(enoent.timedOut).toBeUndefined();

    // 2. Normal hung subprocess terminated via SIGTERM on timeout
    const dir = makeTempDir('openpeach-hung-proc-');
    const pidFile1 = path.join(dir, 'hung1.pid');
    const t1 = performance.now();
    const res1 = await defaultCommandRunner(
      process.execPath,
      [
        '-e',
        `require('fs').writeFileSync(${JSON.stringify(pidFile1)}, String(process.pid)); setInterval(() => {}, 1000);`,
      ],
      { timeoutMs: 120 }
    );
    const elapsed1 = performance.now() - t1;
    expect(res1.timedOut).toBe(true);
    expect(res1.exitCode).toBe(124);
    expect(elapsed1).toBeLessThan(1000);

    if (fs.existsSync(pidFile1)) {
      const pid1 = Number(fs.readFileSync(pidFile1, 'utf8').trim());
      expect(() => process.kill(pid1, 0)).toThrow();
    }

    // 3. SIGTERM-ignoring hung subprocess terminated via SIGKILL fallback
    const pidFile2 = path.join(dir, 'hung2.pid');
    const t2 = performance.now();
    const res2 = await defaultCommandRunner(
      process.execPath,
      [
        '-e',
        `process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(pidFile2)}, String(process.pid)); setInterval(() => {}, 1000);`,
      ],
      { timeoutMs: 120 }
    );
    const elapsed2 = performance.now() - t2;
    expect(res2.timedOut).toBe(true);
    expect(res2.exitCode).toBe(124);
    expect(elapsed2).toBeLessThan(1500);

    if (fs.existsSync(pidFile2)) {
      const pid2 = Number(fs.readFileSync(pidFile2, 'utf8').trim());
      expect(() => process.kill(pid2, 0)).toThrow();
    }
  });

  test('stopStream cleanly aborts an in-flight capture subprocess without unhandled rejections or waiting for full timeout', async () => {
    const dir = makeTempDir('openpeach-stop-abort-');
    const pidFile = path.join(dir, 'inflight.pid');

    const hungRunner: CommandRunner = (_cmd, _args, opts) =>
      defaultCommandRunner(
        process.execPath,
        [
          '-e',
          `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
        ],
        opts
      );

    const manager = new LocalSimulatorStreamManager({ port: 0, runner: hungRunner });
    activeManagers.push(manager);

    const meta = await manager.startStream({
      device: {
        id: 'android-abort-test',
        platform: 'android',
        name: 'Abort Sim',
        serial: 'emulator-5599',
        state: 'booted',
      },
      fps: 10,
    });

    const viewer = connectWsViewer(meta.wsUrl);
    await viewer.waitForOpen();

    // Wait for child process to spawn
    for (let i = 0; i < 40 && !fs.existsSync(pidFile); i++) {
      await Bun.sleep(15);
    }
    expect(fs.existsSync(pidFile)).toBe(true);
    const childPid = Number(fs.readFileSync(pidFile, 'utf8').trim());

    const stopStart = performance.now();
    const res = await manager.stopStream(meta.id);
    const stopElapsed = performance.now() - stopStart;

    expect(res.stopped).toBe(true);
    // Must abort promptly rather than waiting for the 5000ms capture timeout
    expect(stopElapsed).toBeLessThan(1500);
    expect(() => process.kill(childPid, 0)).toThrow();
    viewer.ws.close();
  });

  test('static-frame deduplication skips redundant WS sends to existing viewers while serving latest frame to newly joined viewers', async () => {
    const frameA = makeFakePng(1, 256);
    const frameB = makeFakePng(2, 256);
    let captureCount = 0;
    let sendFrameB = false;

    const manager = new LocalSimulatorStreamManager({ port: 0 });
    activeManagers.push(manager);

    const meta = await manager.startStream({
      device: {
        id: 'openpeach-dedup-sim',
        platform: 'openpeach',
        name: 'Dedup Sim',
        state: 'booted',
      },
      fps: 30,
      captureFrame: async () => {
        captureCount += 1;
        return sendFrameB ? frameB : frameA;
      },
    });

    const viewer1 = connectWsViewer(meta.wsUrl);
    await viewer1.waitForFrames(1);

    // Let several static identical frames be captured
    await Bun.sleep(200);
    expect(captureCount).toBeGreaterThanOrEqual(4);
    // Viewer 1 should have received frameA only ONCE despite >=4 identical captures
    expect(viewer1.frames.length).toBe(1);
    expect(Buffer.compare(viewer1.frames[0]!, frameA)).toBe(0);

    const midMeta = manager.getStream(meta.id)!;
    expect(midMeta.deduplicatedFrames).toBeGreaterThanOrEqual(2);

    // Newly joined viewer 2 connects while stream is static — must immediately get frameA
    const viewer2 = connectWsViewer(meta.wsUrl);
    await viewer2.waitForFrames(1);
    expect(viewer2.frames.length).toBe(1);
    expect(Buffer.compare(viewer2.frames[0]!, frameA)).toBe(0);

    // Now switch to frameB — both viewers must receive frameB exactly once
    sendFrameB = true;
    await Promise.all([viewer1.waitForFrames(2), viewer2.waitForFrames(2)]);
    await Bun.sleep(100);

    expect(viewer1.frames.length).toBe(2);
    expect(viewer2.frames.length).toBe(2);
    expect(Buffer.compare(viewer1.frames[1]!, frameB)).toBe(0);
    expect(Buffer.compare(viewer2.frames[1]!, frameB)).toBe(0);

    viewer1.ws.close();
    viewer2.ws.close();
  });

  test('slow/backpressured WS viewer skips frames cleanly without disconnecting or blocking healthy viewers', async () => {
    let seq = 0;
    const manager = new LocalSimulatorStreamManager({
      port: 0,
      wsBackpressureLimitBytes: 1024,
    });
    activeManagers.push(manager);

    const meta = await manager.startStream({
      device: {
        id: 'openpeach-bp-sim',
        platform: 'openpeach',
        name: 'Backpressure Sim',
        state: 'booted',
      },
      fps: 25,
      captureFrame: async () => makeFakePng(++seq, 512),
    });

    // Attach a real healthy WS viewer
    const healthyViewer = connectWsViewer(meta.wsUrl);
    await healthyViewer.waitForFrames(1);

    // Inject a simulated backpressured ServerWebSocket viewer directly into the stream's viewer set
    let slowSendCalls = 0;
    let slowCloseCalls = 0;
    const slowWsStub = {
      data: { streamId: meta.id, viewerId: 'slow-viewer' },
      getBufferedAmount: () => DEFAULT_WS_BACKPRESSURE_LIMIT_BYTES * 2,
      send: () => {
        slowSendCalls += 1;
        return 0;
      },
      close: () => {
        slowCloseCalls += 1;
      },
    } as unknown as ServerWebSocket<{ streamId: string; viewerId: string }>;

    // Access internal stream record to attach the deterministic backpressured viewer
    const rec = (manager as unknown as { streams: Map<string, { viewers: Set<unknown> }> }).streams.get(
      meta.id
    )!;
    rec.viewers.add(slowWsStub);

    const startHealthyCount = healthyViewer.frames.length;
    await healthyViewer.waitForFrames(startHealthyCount + 4);

    // Slow viewer had frames skipped (never sent, never disconnected)
    expect(slowSendCalls).toBe(0);
    expect(slowCloseCalls).toBe(0);
    // Healthy viewer kept receiving distinct frames uninterrupted
    expect(healthyViewer.frames.length).toBeGreaterThanOrEqual(startHealthyCount + 4);
    // Dropped-frame counter incremented
    const stats = manager.getStream(meta.id)!;
    expect(stats.droppedFrames).toBeGreaterThanOrEqual(4);

    rec.viewers.delete(slowWsStub);
    healthyViewer.ws.close();
  });

  test('dropped connection / mid-stream viewer disconnect and reconnect cleans up cleanly', async () => {
    let seq = 0;
    const manager = new LocalSimulatorStreamManager({ port: 0 });
    activeManagers.push(manager);

    const meta = await manager.startStream({
      device: {
        id: 'openpeach-reconnect-sim',
        platform: 'openpeach',
        name: 'Reconnect Sim',
        state: 'booted',
      },
      fps: 25,
      captureFrame: async () => makeFakePng(++seq, 128),
    });

    // Viewer 1 connects, receives frames, then disconnects mid-stream
    const viewer1 = connectWsViewer(meta.wsUrl);
    await viewer1.waitForFrames(2);
    viewer1.ws.close();

    // Wait for close propagation and verify capture pauses
    await Bun.sleep(100);
    expect(manager.getStream(meta.id)?.viewerCount).toBe(0);
    const seqAfterDisconnect = seq;
    await Bun.sleep(120);
    expect(seq - seqAfterDisconnect).toBeLessThanOrEqual(1);

    // Viewer 2 reconnects: receives cached latest frame + resumes live frames
    const viewer2 = connectWsViewer(meta.wsUrl);
    await viewer2.waitForFrames(3);
    expect(manager.getStream(meta.id)?.viewerCount).toBe(1);
    expect(seq).toBeGreaterThan(seqAfterDisconnect);

    viewer2.ws.close();
    await Bun.sleep(60);
    expect(manager.getStream(meta.id)?.viewerCount).toBe(0);
  });
});
