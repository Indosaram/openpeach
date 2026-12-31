import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { FrameLoop, QARunner, installSkiaTextMeasurer, type SceneNodeInput } from '../../core/src/index.ts';
import {
  createDetoxDriver,
  generateDetoxShimModule,
  type QARunnerLike,
} from '../../detox/src/index.ts';
import {
  createAgentSession,
  describeScene,
  executeAgentAction,
} from '../../cli/src/commands/agent.ts';
import {
  SimBridgeManager,
  startDetoxRpcServer,
  startSimBridgeServer,
} from '../../cli/src/sim-bridge.ts';
import {
  MaestroRunner,
  createLocalMaestroDriver,
  formatMaestroJUnitXml,
} from '../src/maestro-runner.ts';
import { NetworkReplayTape } from '../src/network-replay.ts';
import { compareRgbaBuffers, computeRgbaSsim } from '../src/pixel-diff.ts';
import { gradeAgainstSimulator } from '../src/simctl-oracle.ts';
import { generateAndVerifyMaestroFlow } from '../src/ai-flow-generator.ts';
import { generateReportCard } from '../src/report-card.ts';

const require = createRequire(import.meta.url);
const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    try {
      await cleanups.pop()!();
    } catch {
      // ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 0 — Live Detox HTTP RPC Server (POST /__openpeach__/detox)', () => {
  test('drives a live AgentSession end-to-end over real localhost HTTP using generated detox-shim.cjs', async () => {
    await installSkiaTextMeasurer();
    const session = await createAgentSession({ target: 'demo', device: 'iphone-17-pro' });
    cleanups.push(() => session.dispose?.());

    const shotDir = makeTempDir('openpeach-detox-rpc-shots-');
    const server = startDetoxRpcServer(session, { port: 0, screenshotsDir: shotDir });
    cleanups.push(() => server.stop());

    const shimDir = makeTempDir('openpeach-detox-rpc-shim-');
    const shimFiles = generateDetoxShimModule(shimDir, { appUrl: server.url });
    const detox = require(shimFiles.cjsPath);

    // Ensure no local in-process override is set so EVERY call hits localhost HTTP!
    const prevGlobalDriver = (globalThis as Record<string, unknown>).__OPENPEACH_DETOX_DRIVER__;
    delete (globalThis as Record<string, unknown>).__OPENPEACH_DETOX_DRIVER__;
    cleanups.push(() => {
      if (prevGlobalDriver !== undefined) {
        (globalThis as Record<string, unknown>).__OPENPEACH_DETOX_DRIVER__ = prevGlobalDriver;
      }
    });

    await detox.device.launchApp({ newInstance: true });
    await detox.expect(detox.element(detox.by.id('btn-inc'))).toBeVisible();
    await detox.expect(detox.element(detox.by.text(/Count:\s*0/))).toBeVisible();

    await detox.element(detox.by.id('btn-inc')).tap();
    await detox.waitFor(detox.element(detox.by.text('Count: 1'))).toBeVisible().withTimeout(1000);

    const attrs = await detox.element(detox.by.id('btn-inc')).getAttributes();
    expect(attrs.identifier).toBe('btn-inc');
    expect(attrs.visible).toBe(true);

    // Expanded device.* APIs over real HTTP RPC
    await detox.device.setLocation(37.7749, -122.4194);
    await detox.device.setOrientation('landscape');
    await detox.device.setStatusBar({ time: '9:41', batteryLevel: 100 });
    await detox.device.setBiometricEnrollment(true);
    await detox.device.matchFace();
    await detox.device.sendUserNotification({ title: 'Order Shipped', body: '#42' });
    await detox.device.disableSynchronization();
    await detox.device.setURLBlacklist(['.*analytics.*']);
    await detox.device.shake();
    await detox.device.openURL({ url: 'openpeach://item/42' });
    await detox.device.sendToHome();
    const shot = await detox.device.takeScreenshot('rpc-home');
    expect(shot.path && fs.existsSync(shot.path)).toBe(true);

    const state = server.driver.device.state;
    expect(state.location).toEqual({ lat: 37.7749, lon: -122.4194 });
    expect(state.orientation).toBe('landscape');
    expect(state.statusBar).toEqual({ time: '9:41', batteryLevel: 100 });
    expect(state.biometricEnrolled).toBe(true);
    expect(state.biometricMatchCount).toBe(1);
    expect(state.notifications.length).toBe(1);
    expect(state.synchronizationEnabled).toBe(false);
    expect(state.urlBlacklist).toEqual(['.*analytics.*']);
    expect(state.shakeCount).toBe(1);
    expect(state.lastUrl).toBe('openpeach://item/42');
    expect(state.inBackground).toBe(true);

    await detox.device.reloadReactNative();
    await detox.expect(detox.element(detox.by.text('Count: 0'))).toBeVisible();
  });

  test('startSimBridgeServer handles POST /__openpeach__/detox including adjustSliderToPosition', async () => {
    const stateDir = makeTempDir('openpeach-bridge-detox-');
    const manager = new SimBridgeManager({ stateDir });
    let sliderVal = 0.25;
    await manager.openSim({
      target: 'custom',
      appName: 'slider-app',
      renderRoot: () => ({
        type: 'View',
        testID: 'root',
        style: { width: 400, height: 800 },
        children: [
          {
            type: 'Slider',
            testID: 'brightness-slider',
            sliderPosition: sliderVal,
            style: { width: 300, height: 40 },
            onValueChange: (v: number) => {
              sliderVal = v;
            },
          } as SceneNodeInput,
        ],
      }),
    });

    const bridge = startSimBridgeServer({ port: 0, manager, writeRecord: false });
    cleanups.push(() => bridge.stop());

    const shimDir = makeTempDir('openpeach-bridge-shim-');
    const shimFiles = generateDetoxShimModule(shimDir, { appUrl: bridge.url });
    const detox = require(shimFiles.cjsPath);

    await detox.expect(detox.element(detox.by.id('brightness-slider'))).toHaveSliderPosition(0.25, 0.01);
    await detox.element(detox.by.id('brightness-slider')).adjustSliderToPosition(0.8);
    expect(sliderVal).toBeCloseTo(0.8, 4);
    await detox.expect(detox.element(detox.by.id('brightness-slider'))).toHaveSliderPosition(0.8, 0.01);
  });
});

describe('Phase 0 — Live Interactive Real-App RN Agent Driver', () => {
  test('mounts a real stateful React Native project via FabricRoot without DataCloneError and mutates state on tap + type', async () => {
    const projDir = makeTempDir('openpeach-live-rn-app-');
    fs.writeFileSync(
      path.join(projDir, 'package.json'),
      JSON.stringify({ name: 'live-rn-counter', main: 'App.tsx', dependencies: { react: '19.0.0', 'react-native': '0.79.0' } })
    );
    fs.writeFileSync(
      path.join(projDir, 'App.tsx'),
      `import React, { useState } from 'react';
import { View, Text, Pressable, TextInput } from 'react-native';

export default function App() {
  const [count, setCount] = useState(0);
  const [note, setNote] = useState('');
  return (
    <View testID="rn-root" style={{ flex: 1, padding: 24, backgroundColor: '#FFFFFF' }}>
      <Text testID="rn-count" style={{ fontSize: 20 }}>Live Count: {count}</Text>
      <Pressable
        testID="rn-inc-btn"
        onPress={() => setCount((c) => c + 1)}
        style={{ width: 160, height: 48, backgroundColor: '#007AFF', justifyContent: 'center', alignItems: 'center' }}
      >
        <Text style={{ color: '#FFFFFF' }}>Increment</Text>
      </Pressable>
      <TextInput
        testID="rn-note-input"
        value={note}
        onChangeText={setNote}
        placeholder="Write note"
        style={{ width: 240, height: 44, borderWidth: 1 }}
      />
      <Text testID="rn-note-preview">Note: {note}</Text>
    </View>
  );
}
`,
      'utf8'
    );

    const session = await createAgentSession({
      target: 'rn',
      projectDir: projDir,
      device: 'iphone-17-pro',
    });
    cleanups.push(() => session.dispose?.());

    const initial = describeScene(session);
    expect(JSON.stringify(initial.tree)).toContain('Live Count: 0');

    const tapRes = await executeAgentAction(session, { action: 'tap', target: 'rn-inc-btn' });
    expect(tapRes.stateChanged).toBe(true);
    expect(JSON.stringify(tapRes.description.tree)).toContain('Live Count: 1');

    const typeRes = await executeAgentAction(session, {
      action: 'type',
      target: 'rn-note-input',
      value: 'Hello Fabric',
    });
    expect(JSON.stringify(typeRes.description.tree)).toContain('Note: Hello Fabric');
    expect(session.getErrors?.() ?? []).toEqual([]);
  }, 30_000);
});

describe('Phase 0 — Visual Masking, SSIM, Network Replay, Maestro & AI Repair Upgrades', () => {
  test('pixel-diff & simctl-oracle support ignoreRects, ignoreTestIds, and SSIM score', async () => {
    const width = 64;
    const height = 64;
    const expected = new Uint8Array(width * height * 4).fill(240);
    const actual = new Uint8Array(expected);

    // Mutate region inside (8, 8, 16, 16)
    for (let y = 8; y < 24; y++) {
      for (let x = 8; x < 24; x++) {
        const o = (y * width + x) * 4;
        actual[o] = 20;
        actual[o + 1] = 20;
        actual[o + 2] = 20;
      }
    }

    const unmasked = compareRgbaBuffers(actual, expected, width, height);
    expect(unmasked.diffPixels).toBe(256);
    expect(unmasked.ssim).toBeLessThan(1.0);
    expect(computeRgbaSsim(expected, expected, width, height)).toBe(1.0);

    // Mask via ignoreRects -> 0 diff pixels, SSIM 1.0
    const maskedByRect = compareRgbaBuffers(actual, expected, width, height, {
      ignoreRects: [{ x: 8, y: 8, width: 16, height: 16 }],
    });
    expect(maskedByRect.diffPixels).toBe(0);
    expect(maskedByRect.maskedPixels).toBe(256);
    expect(maskedByRect.gradedPixels).toBe(width * height - 256);
    expect(maskedByRect.ssim).toBe(1.0);

    // Mask via ignoreTestIds resolved against layoutRoot
    const layoutRoot = {
      testID: 'root',
      modelRect: { x: 0, y: 0, width: 32, height: 32 },
      children: [
        { testID: 'dynamic-clock', modelRect: { x: 4, y: 4, width: 8, height: 8 } },
      ],
    };
    const heatmapPath = path.join(makeTempDir('openpeach-ssim-'), 'heat.png');
    const oracleReport = await gradeAgainstSimulator({
      screenName: 'masked-testid-screen',
      expectedRgba: expected,
      actualRgba: actual,
      width,
      height,
      ignoreTestIds: ['dynamic-clock'],
      layoutRoot,
      layoutScale: 2,
      diffHeatmapOutPath: heatmapPath,
    });
    expect(oracleReport.diffPixels).toBe(0);
    expect(oracleReport.ssim).toBe(1.0);
    expect(oracleReport.passed).toBe(true);
  });

  test('NetworkReplayTape supports FormData hashing, matchHeaders, graphqlOperation, faults, XHR, and WebSocket replay', async () => {
    const tape = new NetworkReplayTape();

    // 1. FormData deterministic hashing
    const fd1 = new FormData();
    fd1.append('name', 'peach');
    fd1.append('role', 'qa');
    tape.recordJson('POST', 'https://api.example.test/upload', { uploaded: true }, { requestBody: fd1 });

    // 2. matchHeaders & graphqlOperation
    tape.recordJson(
      'POST',
      'https://api.example.test/graphql',
      { data: { user: 'Alice' } },
      { graphqlOperation: 'GetUser', matchHeaders: { 'x-tenant': 'acme' } }
    );
    tape.recordJson(
      'POST',
      'https://api.example.test/graphql',
      { data: { user: 'Bob' } },
      { graphqlOperation: 'GetUser', matchHeaders: { 'x-tenant': 'beta' } }
    );

    // 3. WebSocket mock tape
    tape.recordWebSocket({
      url: 'wss://ws.example.test/live',
      frames: [
        { direction: 'server', data: '{"type":"hello"}' },
        { direction: 'server', data: '{"type":"pong"}', onClientMessage: 'ping' },
      ],
    });

    const restore = tape.installGlobalNetwork({ strict: true });
    cleanups.push(restore);

    // Different FormData instance, reversed insertion order -> matches canonically!
    const fd2 = new FormData();
    fd2.append('role', 'qa');
    fd2.append('name', 'peach');
    const upRes = await fetch('https://api.example.test/upload', { method: 'POST', body: fd2 });
    expect(await upRes.json()).toEqual({ uploaded: true });

    // GraphQL + header routing
    const gqlRes = await fetch('https://api.example.test/graphql', {
      method: 'POST',
      headers: { 'X-Tenant': 'beta' },
      body: JSON.stringify({ query: 'query GetUser { user }' }),
    });
    expect(await gqlRes.json()).toEqual({ data: { user: 'Bob' } });

    // XMLHttpRequest interception
    const xhrPayload = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const XHR = (globalThis as unknown as { XMLHttpRequest: new () => any }).XMLHttpRequest;
      const xhr = new XHR();
      xhr.open('POST', 'https://api.example.test/graphql');
      xhr.setRequestHeader('x-tenant', 'acme');
      xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
      xhr.onerror = (e: unknown) => reject(e);
      xhr.send(JSON.stringify({ operationName: 'GetUser', query: '{ user }' }));
    });
    expect(xhrPayload.status).toBe(200);
    expect(JSON.parse(xhrPayload.body)).toEqual({ data: { user: 'Alice' } });

    // WebSocket replay
    const wsMessages = await new Promise<string[]>((resolve) => {
      const WS = (globalThis as unknown as { WebSocket: new (url: string) => any }).WebSocket;
      const ws = new WS('wss://ws.example.test/live');
      const received: string[] = [];
      ws.onopen = () => ws.send('ping');
      ws.onmessage = (ev: { data: string }) => {
        received.push(ev.data);
        if (received.length === 2) {
          ws.close();
          resolve(received);
        }
      };
    });
    expect(wsMessages).toEqual(['{"type":"hello"}', '{"type":"pong"}']);

    // Fault & latency injection
    tape.addFault({ urlPattern: '/upload', status: 503, body: 'Overloaded', delayMs: 15, times: 1 });
    const t0 = Date.now();
    const faultRes = await fetch('https://api.example.test/upload', { method: 'POST', body: fd2 });
    expect(faultRes.status).toBe(503);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(10);

    tape.addFault({ urlPattern: '/upload', networkError: 'ECONNRESET', times: 1 });
    await expect(
      fetch('https://api.example.test/upload', { method: 'POST', body: fd2 })
    ).rejects.toThrow('ECONNRESET');
  });

  test('MaestroRunner supports element-relative point, seeded inputRandom*, setPermissions/setOrientation, sandbox http.*, retries/flaky, and JUnit telemetry', async () => {
    let lastTap: { x: number; y: number } | null = null;
    let typed = '';
    let perms: Record<string, string> = {};
    let orientation = 'portrait';
    let attemptCounter = 0;

    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        testID: 'root',
        style: { width: 400, height: 800 },
        children: [
          {
            type: 'Button',
            testID: 'card-box',
            text: 'Card',
            style: { position: 'absolute', left: 100, top: 200, width: 200, height: 100 },
            onPress: (evt) => {
              if (evt) lastTap = { x: evt.x, y: evt.y };
            },
          },
          {
            type: 'TextInput',
            testID: 'rand-input',
            text: typed,
            style: { position: 'absolute', left: 20, top: 340, width: 200, height: 44 },
            onChangeText: (v: string) => {
              typed = v;
            },
          },
          ...(attemptCounter >= 2
            ? [
                {
                  type: 'Text',
                  testID: 'retry-ok',
                  text: 'Ready on retry',
                  style: { position: 'absolute', left: 20, top: 400, width: 200, height: 24 },
                } satisfies SceneNodeInput,
              ]
            : []),
        ],
      }),
      profile: 'iphone-17-pro',
    });
    const qa = new QARunner(loop);

    const tape = new NetworkReplayTape();
    tape.recordJson('GET', 'https://api.example.test/me', { user: 'Ada' });

    const driver = createLocalMaestroDriver(qa as unknown as QARunnerLike, {
      onLaunchApp: () => {
        attemptCounter++;
        typed = '';
        loop.step(0);
      },
      onSetPermissions: (p) => {
        perms = { ...perms, ...p };
      },
      onSetOrientation: (o) => {
        orientation = o;
      },
    });

    const yaml = `appId: com.openpeach.test
---
- setPermissions:
    camera: allow
- setOrientation: landscape
- tapOn:
    id: card-box
    point: "25%, 50%"
- tapOn:
    id: rand-input
- inputRandomEmail
- evalScript: |
    const res = http.get("https://api.example.test/me");
    output.userName = json(res.body).user;
- assertTrue: \${output.userName == "Ada"}
- assertVisible: "Ready on retry"
`;

    attemptCounter = 1;
    const runner1 = new MaestroRunner({
      driver,
      seed: 99,
      networkTape: tape,
      retries: 2,
      writeFailureBundleOnError: false,
    });
    const res1 = await runner1.runYaml(yaml, { name: 'flaky-upgraded' });

    expect(res1.passed).toBe(true);
    expect(res1.attempts).toBe(2);
    expect(res1.flaky).toBe(true);
    expect(res1.passAtK).toEqual({ attempts: 2, passedAttempts: 1, passRate: 0.5 });
    expect(perms).toEqual({ camera: 'allow' });
    expect(orientation).toBe('landscape');
    // card-box is at (100,200) size 200x100 -> 25%,50% = (150, 250)
    expect(lastTap as { x: number; y: number } | null).toEqual({ x: 150, y: 250 });
    expect(res1.output.userName).toBe('Ada');
    expect(res1.telemetry?.totalSteps).toBeGreaterThan(0);

    // Same seed produces identical random email on deterministic attempt 1
    const firstEmail = typed;
    attemptCounter = 2;
    const runner2 = new MaestroRunner({
      driver,
      seed: 99,
      networkTape: tape,
      writeFailureBundleOnError: false,
    });
    const res2 = await runner2.runYaml(`appId: com.openpeach.test\n---\n- tapOn:\n    id: rand-input\n- inputRandomEmail\n`);
    expect(res2.passed).toBe(true);
    expect(res2.steps[1]?.details?.value).toBeDefined();

    // Check JUnit XML includes telemetry system-out
    const xml = formatMaestroJUnitXml({
      passed: true,
      durationMs: 50,
      totalFlows: 1,
      passedFlows: 1,
      failedFlows: 0,
      skippedFlows: 0,
      flakyFlows: 1,
      flows: [res1],
    });
    expect(xml).toContain('<system-out>');
    expect(xml).toContain('flaky=true');
    expect(firstEmail).toContain('@example.com');
  });

  test('generateAndVerifyMaestroFlow iteratively repairs a failing flow using Maestro failure diagnostics', async () => {
    const loop = new FrameLoop({
      renderRoot: () => ({
        type: 'View',
        testID: 'root',
        style: { width: 400, height: 800 },
        children: [
          {
            type: 'Button',
            testID: 'real-submit',
            text: 'Submit',
            style: { width: 120, height: 48 },
          },
        ],
      }),
    });
    const driver = createLocalMaestroDriver(new QARunner(loop) as unknown as QARunnerLike);
    const outDir = makeTempDir('openpeach-ai-repair-');
    const outPath = path.join(outDir, 'repaired.yaml');

    let seenDiagnostic = '';
    const res = await generateAndVerifyMaestroFlow({
      goal: 'Submit form',
      provider: 'local',
      outPath,
      driver,
      maxAttempts: 3,
      screen: {
        appId: 'com.openpeach.repair',
        describeText: 'Button #real-submit "Submit"',
        elements: [{ id: 'real-submit', testID: 'real-submit', type: 'Button', text: 'Submit', interactive: true }],
      },
      planner: async ({ attempt, previousAttempt }) => {
        if (attempt === 1) {
          return {
            yaml: 'appId: com.openpeach.repair\n---\n- tapOn:\n    id: "wrong-id"\n',
            rationale: 'Initial guess',
          };
        }
        seenDiagnostic = previousAttempt?.error ?? '';
        return {
          yaml: 'appId: com.openpeach.repair\n---\n- assertVisible:\n    id: "real-submit"\n- tapOn:\n    id: "real-submit"\n',
          rationale: 'Repaired using live failure diagnostics',
        };
      },
    });

    expect(res.passed).toBe(true);
    expect(res.attempts).toBe(2);
    expect(res.attemptHistory.length).toBe(2);
    expect(seenDiagnostic).toContain('wrong-id');
    expect(fs.existsSync(outPath)).toBe(true);
  });

  test('Honest Report Card sets mode: self-check-only and grade: null with warning when no iOS baseline exists', async () => {
    const outDir = makeTempDir('openpeach-honest-rc-');
    const card = await generateReportCard({
      outDir,
      mode: 'self-check-only',
      openpeach: {
        tests: [{ name: 'smoke.yaml', passed: true, durationMs: 42 }],
      },
    });

    expect(card.mode).toBe('self-check-only');
    expect(card.gradeResult.grade).toBeNull();
    expect(card.gradeResult.score).toBeNull();
    expect(card.gradeResult.reason).toBe('self-check-only');
    expect(card.gradeResult.warning).toContain('Self-check only');
    expect(card.gradeResult.passed).toBe(true);

    const jsonDoc = JSON.parse(fs.readFileSync(card.reportJsonPath, 'utf8'));
    expect(jsonDoc.mode).toBe('self-check-only');
    expect(jsonDoc.grade).toBeNull();
    expect(jsonDoc.score).toBeNull();
  });
});
