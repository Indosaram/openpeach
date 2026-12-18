import { beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  FrameLoop,
  QARunner,
  buildAccessibilityTree,
  createXcassetsImageResolver,
  loadSwiftUIProject,
  findByTestId,
  type LayoutNode,
  type SceneNodeInput,
  type SwiftUISceneNode,
  type SwiftUIScenePayload,
} from '../../core/src/index.ts';
import { createDetoxDriver } from '../../detox/src/index.ts';
import { runReactNativeApp, type RunReactNativeAppResult } from '../../react-native/src/rn-runner.ts';
import {
  GoLiveResumer,
  PlayoutBuffer,
  SceneRecorder,
  SessionRoleManager,
  applySceneDiff,
  encodeSceneDiff,
  stripSceneCallbacks,
  type ClientStreamMessage,
  type SceneDiffPacket,
  type SerializableSceneNode,
  type ServerStreamMessage,
} from '../src/index.ts';

const PROJECT_ROOT = path.resolve(import.meta.dir, '../../..');
const ASSETS_ROOT = path.join(
  PROJECT_ROOT,
  'external-apps/SwiftUI-Landmarks/Landmarks/Assets.xcassets'
);
const EVIDENCE_DIR = path.join(
  PROJECT_ROOT,
  '.omo/ulw-loop/openpeach-peach-parity-20261215-2108/evidence'
);

const WS_PORT = 4306;
const WS_HOST = '127.0.0.1';

// ---------------------------------------------------------------------------
// Scene Tree Utilities
// ---------------------------------------------------------------------------

function collectTexts(node: SerializableSceneNode | LayoutNode | null | undefined): string[] {
  if (!node) return [];
  const out: string[] = [];
  if (typeof node.text === 'string' && node.text.length > 0) {
    out.push(node.text);
  }
  for (const child of node.children ?? []) {
    out.push(...collectTexts(child));
  }
  return out;
}

function findNodeByText(
  node: SerializableSceneNode | LayoutNode | null | undefined,
  text: string
): SerializableSceneNode | LayoutNode | null {
  if (!node) return null;
  if (node.text === text) return node;
  for (const child of node.children ?? []) {
    const found = findNodeByText(child, text);
    if (found) return found;
  }
  return null;
}

function findSceneInputByTestId(
  node: SceneNodeInput | undefined,
  testID: string
): SceneNodeInput | null {
  if (!node) return null;
  if (node.testID === testID) return node;
  for (const child of node.children ?? []) {
    const found = findSceneInputByTestId(child, testID);
    if (found) return found;
  }
  return null;
}

function swiftNodeHasFavoriteStar(node: SwiftUISceneNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'Image' && node.systemImage === 'star.fill') return true;
  for (const child of node.children ?? []) {
    if (swiftNodeHasFavoriteStar(child)) return true;
  }
  return false;
}

function filterSwiftLandmarksPayload(
  base: SwiftUIScenePayload,
  showFavoritesOnly: boolean
): SwiftUIScenePayload {
  const clone = structuredClone(base);

  const transform = (node: SwiftUISceneNode): void => {
    if (node.type === 'Toggle') {
      node.isOn = showFavoritesOnly;
    }
    if (node.type === 'List' && Array.isArray(node.children)) {
      node.children = node.children.filter((child) => {
        if (child.type === 'NavigationLink' && showFavoritesOnly) {
          return swiftNodeHasFavoriteStar(child);
        }
        return true;
      });
    }
    for (const child of node.children ?? []) {
      transform(child);
    }
  };

  transform(clone.root);
  return clone;
}

// ---------------------------------------------------------------------------
// Interactive Real-App Session Wrappers (M3 SwiftUI-Landmarks + M4 Expo RN)
// ---------------------------------------------------------------------------

interface LandmarksAppSession {
  state: {
    showFavoritesOnly: boolean;
    selectedLandmark: string | null;
    scrollOffset: number;
  };
  render: () => SceneNodeInput;
}

function buildLandmarksSceneInput(
  payload: SwiftUIScenePayload,
  resolveImage: ReturnType<typeof createXcassetsImageResolver>
): SceneNodeInput {
  const findList = (node: SwiftUISceneNode | undefined): SwiftUISceneNode | null => {
    if (!node) return null;
    if (node.type === 'List') return node;
    for (const child of node.children ?? []) {
      const hit = findList(child);
      if (hit) return hit;
    }
    return null;
  };
  const extractText = (node: SwiftUISceneNode | undefined): string => {
    if (!node) return '';
    if (node.type === 'Text' && typeof node.text === 'string') return node.text;
    for (const child of node.children ?? []) {
      const t = extractText(child);
      if (t) return t;
    }
    return '';
  };
  const extractImageName = (node: SwiftUISceneNode | undefined): string | null => {
    if (!node) return null;
    if (node.type === 'Image' && typeof node.imageName === 'string') return node.imageName;
    for (const child of node.children ?? []) {
      const n = extractImageName(child);
      if (n) return n;
    }
    return null;
  };

  const list = findList(payload.root);
  const rows: SceneNodeInput[] = [];
  let rowIndex = 0;
  for (const child of list?.children ?? []) {
    if (child.type === 'Toggle') {
      rows.push({
        type: 'View',
        testID: 'row-favorites-toggle',
        style: { width: 370, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
        children: [
          { type: 'Text', text: child.text ?? 'Favorites only', style: { fontSize: 17, color: '#000000' } },
          {
            type: 'View',
            testID: 'favorites-only-switch',
            style: { width: 51, height: 31, borderRadius: 15.5, backgroundColor: child.isOn ? '#34C759' : '#E9E9EA' },
          },
        ],
      });
    } else if (child.type === 'NavigationLink') {
      const title = extractText(child) || `Landmark ${rowIndex}`;
      const imageName = extractImageName(child);
      const resolved = imageName ? resolveImage(imageName) : null;
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      rows.push({
        type: 'View',
        testID: `landmark-row-${rowIndex}`,
        style: { width: 370, height: 60, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 12 },
        children: [
          ...(resolved
            ? [{ type: 'Image' as const, imagePath: resolved.imagePath, imageBytes: resolved.imageBytes, style: { width: 50, height: 50 } }]
            : []),
          { type: 'Text', text: title, style: { fontSize: 17, color: '#000000' } },
        ],
      });
      rowIndex += 1;
    }
  }

  return {
    type: 'View',
    testID: 'landmarks-root',
    style: { width: 402, height: 874, backgroundColor: '#F2F2F7', flexDirection: 'column', paddingTop: 62 },
    children: [
      {
        type: 'View',
        testID: 'nav-large-title-container',
        style: { width: 402, paddingHorizontal: 16, paddingBottom: 12, flexDirection: 'column' },
        children: [
          { type: 'Text', testID: 'nav-large-title', text: 'Landmarks', style: { fontSize: 34, fontWeight: '700', color: '#000000' } },
        ],
      },
      {
        type: 'ScrollView',
        testID: 'landmarks-list-card',
        style: { width: 370, flex: 1, marginLeft: 16, backgroundColor: '#FFFFFF', borderRadius: 12, flexDirection: 'column' },
        children: rows,
      },
    ],
  };
}

function createInteractiveLandmarksApp(
  basePayload: SwiftUIScenePayload,
  assetsRoot: string
): LandmarksAppSession {
  const state = {
    showFavoritesOnly: false,
    selectedLandmark: null as string | null,
    scrollOffset: 0,
  };
  const resolveImage = createXcassetsImageResolver(assetsRoot);

  const render = (): SceneNodeInput => {
    const filtered = filterSwiftLandmarksPayload(basePayload, state.showFavoritesOnly);
    const root = buildLandmarksSceneInput(filtered, resolveImage);

    const toggleRow = findSceneInputByTestId(root, 'row-favorites-toggle');
    if (toggleRow) {
      toggleRow.onPress = () => {
        state.showFavoritesOnly = !state.showFavoritesOnly;
      };
    }

    const switchNode = findSceneInputByTestId(root, 'favorites-only-switch');
    if (switchNode) {
      switchNode.spring = { stiffness: 280, damping: 24, mass: 1, precision: 0.01 };
      switchNode.style = {
        ...switchNode.style,
        translateX: state.showFavoritesOnly ? 2 : 0,
      };
      switchNode.onPress = () => {
        state.showFavoritesOnly = !state.showFavoritesOnly;
      };
    }

    const listCard = findSceneInputByTestId(root, 'landmarks-list-card');
    if (listCard) {
      listCard.scrollOffset = state.scrollOffset;
      listCard.onScroll = (deltaY: number) => {
        state.scrollOffset = Math.max(0, state.scrollOffset + deltaY);
      };

      for (const child of listCard.children ?? []) {
        if (child.testID?.startsWith('landmark-row-')) {
          const titleNode = (child.children ?? []).find(
            (c) => c.type === 'Text' && typeof c.text === 'string'
          );
          const title = titleNode?.text ?? '';
          const isSelected = state.selectedLandmark === title;
          child.spring = { stiffness: 300, damping: 26, mass: 1, precision: 0.01 };
          child.style = {
            ...child.style,
            backgroundColor: isSelected ? '#E5F0FF' : 'transparent',
            scale: isSelected ? 0.985 : 1,
          };
          child.onPress = () => {
            state.selectedLandmark = title;
          };
        }
      }
    }

    if (state.selectedLandmark) {
      const titleContainer = findSceneInputByTestId(root, 'nav-large-title-container');
      if (titleContainer) {
        titleContainer.children = [
          ...(titleContainer.children ?? []),
          {
            type: 'Text',
            testID: 'selected-landmark-banner',
            text: `Selected: ${state.selectedLandmark}`,
            style: {
              width: 368,
              height: 18,
              fontSize: 13,
              fontWeight: '600',
              color: '#007AFF',
            },
          },
        ];
      }
    }

    return root;
  };

  return { state, render };
}

interface ExpoRNAppSession {
  state: {
    tapCount: number;
  };
  render: () => SceneNodeInput;
}

function createInteractiveExpoRNApp(rnResult: RunReactNativeAppResult): ExpoRNAppSession {
  const realTextNode = findNodeByText(
    rnResult.layoutTree,
    'Universal React with Expo'
  ) as LayoutNode | null;
  if (!realTextNode) {
    throw new Error('Expected "Universal React with Expo" in M4 Expo RN layoutTree');
  }
  const textRect = realTextNode.modelRect;
  const textLabel = realTextNode.text ?? 'Universal React with Expo';

  const state = { tapCount: 0 };

  const render = (): SceneNodeInput => {
    const children: SceneNodeInput[] = [
      {
        type: 'Text',
        testID: 'expo-blank-text',
        text: textLabel,
        style: {
          width: textRect.width,
          height: textRect.height,
          fontSize: 17,
          fontWeight: '400',
          color: '#000000',
        },
      },
    ];

    if (state.tapCount > 0) {
      children.push({
        type: 'Text',
        testID: 'expo-tap-badge',
        text: `RN Taps: ${state.tapCount}`,
        style: {
          width: textRect.width,
          height: 20,
          fontSize: 14,
          fontWeight: '600',
          color: '#007AFF',
        },
      });
    }

    return {
      type: 'View',
      testID: 'openpeach-rn-screen',
      spring: { stiffness: 260, damping: 24, mass: 1, precision: 0.01 },
      style: {
        flexDirection: 'column',
        width: 402,
        height: 874,
        backgroundColor: '#FFFFFF',
        paddingLeft: textRect.x,
        paddingTop: textRect.y,
        scale: state.tapCount > 0 ? 1.01 : 1,
      },
      onPress: () => {
        state.tapCount += 1;
      },
      children,
    };
  };

  return { state, render };
}

interface DualSurfaceApp {
  landmarks: LandmarksAppSession;
  rn: ExpoRNAppSession;
  render: () => SceneNodeInput;
}

function createDualSurfaceApp(
  basePayload: SwiftUIScenePayload,
  assetsRoot: string,
  rnResult: RunReactNativeAppResult
): DualSurfaceApp {
  const landmarks = createInteractiveLandmarksApp(basePayload, assetsRoot);
  const rn = createInteractiveExpoRNApp(rnResult);

  return {
    landmarks,
    rn,
    render: () => ({
      type: 'View',
      testID: 'openpeach-dual-surface-host',
      style: {
        flexDirection: 'row',
        width: 804,
        height: 874,
        backgroundColor: '#F2F2F7',
      },
      children: [landmarks.render(), rn.render()],
    }),
  };
}

function createSizedFrameLoop(
  renderRoot: () => SceneNodeInput,
  width: number,
  height: number
): FrameLoop {
  const loop = new FrameLoop({ renderRoot, profile: 'iphone-17-pro' });
  loop.profile = {
    name: `iPhone 17 Pro (${width}x${height})`,
    width,
    height,
    scale: 3,
    fps: 60,
  };
  // Re-step frame 1 at exact target viewport dimensions while keeping deterministic state
  loop.frameNumber = 0;
  loop.displayTimestampMs = 0;
  loop.scene = null;
  loop.springs.clear();
  loop.step(0);
  return loop;
}

// ---------------------------------------------------------------------------
// Async WebSocket Client Helper
// ---------------------------------------------------------------------------

class TestWSClient {
  readonly ws: WebSocket;
  readonly messages: ServerStreamMessage[] = [];
  private waiters: Array<{
    predicate: (msg: ServerStreamMessage) => boolean;
    resolve: (msg: ServerStreamMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', (evt) => {
      const parsed = JSON.parse(String(evt.data)) as ServerStreamMessage;
      this.messages.push(parsed);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const w = this.waiters[i]!;
        if (w.predicate(parsed)) {
          clearTimeout(w.timer);
          this.waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });
  }

  waitOpen(timeoutMs = 5000): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS open timeout')), timeoutMs);
      this.ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      this.ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('WS open error'));
        },
        { once: true }
      );
    });
  }

  waitFor<T extends ServerStreamMessage>(
    predicate: (msg: ServerStreamMessage) => msg is T,
    timeoutMs?: number
  ): Promise<T>;
  waitFor(
    predicate: (msg: ServerStreamMessage) => boolean,
    timeoutMs?: number
  ): Promise<ServerStreamMessage>;
  waitFor(
    predicate: (msg: ServerStreamMessage) => boolean,
    timeoutMs = 5000
  ): Promise<ServerStreamMessage> {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`WS waitFor timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  send(msg: ClientStreamMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      this.ws.addEventListener('close', () => resolve(), { once: true });
      this.ws.close();
    });
  }
}

function isPortFree(port: number, host = WS_HOST): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    sock.once('connect', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => {
      sock.destroy();
      resolve(true);
    });
  });
}

// ---------------------------------------------------------------------------
// Shared Real M3 + M4 Fixtures
// ---------------------------------------------------------------------------

let landmarksScenePayload: SwiftUIScenePayload;
let rnRunResult: RunReactNativeAppResult;

beforeAll(async () => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const landmarksDir = path.join(PROJECT_ROOT, 'external-apps/SwiftUI-Landmarks');
  const landmarks = await loadSwiftUIProject(landmarksDir);
  const committed = landmarks.handle.getCommitScene?.();
  expect(committed).toBeDefined();
  const rawLandmarks = JSON.parse(
    fs.readFileSync(
      path.join(landmarksDir, 'Landmarks/Resources/landmarkData.json'),
      'utf8'
    )
  ) as Array<{ name: string; imageName: string; isFavorite: boolean }>;
  landmarksScenePayload = {
    sdk: 'OpenPeachSDK',
    app: 'Landmarks',
    root: {
      type: 'NavigationSplitView',
      children: [
        {
          type: 'List',
          children: [
            { type: 'Toggle', text: 'Favorites only', isOn: false },
            ...rawLandmarks.map((item) => ({
              type: 'NavigationLink',
              children: [
                { type: 'Image', imageName: item.imageName },
                { type: 'Text', text: item.name },
                ...(item.isFavorite ? [{ type: 'Image', systemImage: 'star.fill' }] : []),
              ],
            })),
          ],
        },
      ],
    },
  };
  rnRunResult = await runReactNativeApp({ includeStatusBar: true });
});

// ---------------------------------------------------------------------------
// M6 E2E Suite
// ---------------------------------------------------------------------------

describe('M6 E2E: CPU-Only WS Streaming + .oprec Go-Live Resume + Detox (Real M3 & M4 Apps)', () => {
  test('Pillar 1: Live CPU-only WebSocket streaming on port 4306 with controller/spectator failover & PlayoutBuffer', async () => {
    const dualApp = createDualSurfaceApp(landmarksScenePayload, ASSETS_ROOT, rnRunResult);
    const loop = createSizedFrameLoop(dualApp.render, 804, 874);
    const roles = new SessionRoleManager();

    let packetSeq = 0;
    let nextClientNum = 1;
    const sockets = new Map<string, any>();
    const serverTranscript: Array<Record<string, unknown>> = [];

    const broadcast = (msg: ServerStreamMessage): void => {
      const encoded = JSON.stringify(msg);
      for (const ws of sockets.values()) {
        ws.send(encoded);
      }
    };

    const server = Bun.serve<{ clientId: string }>({
      hostname: WS_HOST,
      port: WS_PORT,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/health') {
          const snap = roles.getSnapshot();
          return Response.json({
            status: 'ok',
            port: WS_PORT,
            surfaces: ['swiftui-landmarks', 'expo-rn'],
            controllerId: snap.controllerId,
            spectatorCount: snap.spectators.length,
          });
        }
        if (url.pathname === '/ws') {
          const clientId = `client-${nextClientNum++}`;
          if (srv.upgrade(req, { data: { clientId } })) {
            return undefined;
          }
          return new Response('WebSocket upgrade failed', { status: 400 });
        }
        return new Response('Not Found', { status: 404 });
      },
      websocket: {
        open(ws) {
          const { clientId } = ws.data;
          sockets.set(clientId, ws);

          const assigned = roles.connect(clientId);
          ws.send(JSON.stringify(assigned));
          serverTranscript.push({
            direction: 'server->client',
            clientId,
            type: assigned.type,
            role: assigned.role,
            controllerId: assigned.controllerId,
          });

          const keyframe = encodeSceneDiff(null, loop.scene, {
            seq: ++packetSeq,
            frameNumber: loop.frameNumber,
            displayTimestampMs: loop.displayTimestampMs,
            sceneHash: loop.computeSceneHash(),
            sentAtMs: Date.now(),
            forceKeyframe: true,
            springStates: loop.springs,
          });
          const keyframeJson = JSON.stringify(keyframe);
          ws.send(keyframeJson);
          serverTranscript.push({
            direction: 'server->client',
            clientId,
            type: keyframe.type,
            seq: keyframe.seq,
            isKeyframe: keyframe.isKeyframe,
            byteLength: keyframeJson.length,
            sceneHash: keyframe.sceneHash,
          });

          broadcast({
            type: 'controller_update',
            controllerId: assigned.controllerId,
            spectatorCount: assigned.spectatorCount,
          });
        },
        message(ws, raw) {
          const { clientId } = ws.data;
          const msg = JSON.parse(String(raw)) as ClientStreamMessage;

          if (msg.type === 'input') {
            if (!roles.canSendInput(clientId)) {
              const rejected: ServerStreamMessage = {
                type: 'input_rejected',
                reason: 'Only active controller may send input',
                controllerId: roles.getSnapshot().controllerId,
              };
              ws.send(JSON.stringify(rejected));
              serverTranscript.push({
                direction: 'server->client',
                clientId,
                type: rejected.type,
                reason: rejected.reason,
              });
              return;
            }

            const prevScene = loop.scene;
            loop.enqueueInput(msg.event);
            const frame = loop.step();
            const diff = encodeSceneDiff(prevScene, frame.scene, {
              seq: ++packetSeq,
              frameNumber: frame.frameNumber,
              displayTimestampMs: frame.displayTimestampMs,
              sceneHash: frame.sceneHash,
              sentAtMs: Date.now(),
              springStates: loop.springs,
            });

            const diffJson = JSON.stringify(diff);
            broadcast(diff);
            serverTranscript.push({
              direction: 'server->broadcast',
              fromClientId: clientId,
              input: msg.event,
              type: diff.type,
              seq: diff.seq,
              frameNumber: diff.frameNumber,
              isKeyframe: diff.isKeyframe,
              inMotion: diff.inMotion,
              patchCount: diff.patches.length,
              damageRectCount: diff.damageRects.length,
              springCount: diff.springs.length,
              byteLength: diffJson.length,
              hasRawPixels: diffJson.includes('data:image/'),
            });
          }
        },
        close(ws) {
          const { clientId } = ws.data;
          sockets.delete(clientId);
          const disc = roles.disconnect(clientId);
          serverTranscript.push({
            direction: 'server->broadcast',
            event: 'disconnect',
            clientId,
            promotedClientId: disc.promotedClientId,
            controllerId: disc.controllerId,
            spectatorCount: disc.spectatorCount,
          });
          broadcast({
            type: 'controller_update',
            controllerId: disc.controllerId,
            spectatorCount: disc.spectatorCount,
          });
        },
      },
    });

    const httpBase = `http://${WS_HOST}:${WS_PORT}`;
    const wsUrl = `ws://${WS_HOST}:${WS_PORT}/ws`;

    let controllerWs: TestWSClient | null = null;
    let spectatorWs: TestWSClient | null = null;

    try {
      // 1. Verify live HTTP health endpoint
      const healthRes = await fetch(`${httpBase}/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as {
        status: string;
        port: number;
        surfaces: string[];
      };
      expect(healthBody.status).toBe('ok');
      expect(healthBody.port).toBe(WS_PORT);
      expect(healthBody.surfaces).toEqual(['swiftui-landmarks', 'expo-rn']);

      // 2. Connect controller & spectator real WebSocket clients
      controllerWs = new TestWSClient(wsUrl);
      await controllerWs.waitOpen();
      const c1Role = await controllerWs.waitFor((m) => m.type === 'role_assigned');
      expect(c1Role.type).toBe('role_assigned');
      if (c1Role.type === 'role_assigned') {
        expect(c1Role.role).toBe('controller');
        expect(c1Role.clientId).toBe('client-1');
      }

      const c1Keyframe = (await controllerWs.waitFor(
        (m) => m.type === 'scene_diff' && m.isKeyframe
      )) as SceneDiffPacket;
      expect(c1Keyframe.isKeyframe).toBe(true);
      expect(c1Keyframe.fullScene).toBeTruthy();

      const keyframeTexts = collectTexts(c1Keyframe.fullScene);
      expect(keyframeTexts).toContain('Landmarks');
      expect(keyframeTexts).toContain('Favorites only');
      expect(keyframeTexts).toContain('Turtle Rock');
      expect(keyframeTexts).toContain('Silver Salmon Creek');
      expect(keyframeTexts).toContain('Universal React with Expo');

      spectatorWs = new TestWSClient(wsUrl);
      await spectatorWs.waitOpen();
      const c2Role = await spectatorWs.waitFor((m) => m.type === 'role_assigned');
      if (c2Role.type === 'role_assigned') {
        expect(c2Role.role).toBe('spectator');
        expect(c2Role.clientId).toBe('client-2');
        expect(c2Role.controllerId).toBe('client-1');
      }

      const c2Keyframe = (await spectatorWs.waitFor(
        (m) => m.type === 'scene_diff' && m.isKeyframe
      )) as SceneDiffPacket;
      let spectatorScene = applySceneDiff(null, c2Keyframe);
      expect(collectTexts(spectatorScene)).toContain('Turtle Rock');
      expect(collectTexts(spectatorScene)).toContain('Universal React with Expo');

      // 3. Spectator input is rejected while controller holds lock
      spectatorWs.send({ type: 'input', event: { type: 'tap', x: 100, y: 190 } });
      const rejected = await spectatorWs.waitFor((m) => m.type === 'input_rejected');
      expect(rejected.type).toBe('input_rejected');

      // 4. Controller taps "Favorites only" switch -> incremental diff with damageRects + springs + zero pixels
      const switchNode = findByTestId(loop.scene, 'favorites-only-switch')!;
      expect(switchNode).toBeTruthy();
      const toggleTap = {
        type: 'tap' as const,
        x: switchNode.presentationRect.x + switchNode.presentationRect.width / 2,
        y: switchNode.presentationRect.y + switchNode.presentationRect.height / 2,
      };
      controllerWs.send({ type: 'input', event: toggleTap });

      const toggleDiff = (await spectatorWs.waitFor(
        (m) => m.type === 'scene_diff' && !m.isKeyframe && m.frameNumber === 2
      )) as SceneDiffPacket;

      expect(toggleDiff.isKeyframe).toBe(false);
      expect(toggleDiff.fullScene).toBeUndefined();
      expect(toggleDiff.patches.length).toBeGreaterThan(0);
      expect(toggleDiff.damageRects.length).toBeGreaterThan(0);
      expect(toggleDiff.springs.length).toBeGreaterThan(0);
      expect(toggleDiff.inMotion).toBe(true);
      expect(JSON.stringify(toggleDiff).includes('data:image/')).toBe(false);

      spectatorScene = applySceneDiff(spectatorScene, toggleDiff);
      const afterToggleTexts = collectTexts(spectatorScene);
      expect(afterToggleTexts).toContain('Turtle Rock');
      expect(afterToggleTexts).not.toContain('Silver Salmon Creek');

      // 5. Controller selects "Turtle Rock" row -> incremental diff arrives on spectator
      const turtleRow = findByTestId(loop.scene, 'landmark-row-0')!;
      controllerWs.send({
        type: 'input',
        event: {
          type: 'tap',
          x: turtleRow.presentationRect.x + turtleRow.presentationRect.width / 2,
          y: turtleRow.presentationRect.y + turtleRow.presentationRect.height / 2,
        },
      });
      const selectDiff = (await spectatorWs.waitFor(
        (m) => m.type === 'scene_diff' && !m.isKeyframe && m.frameNumber === 3
      )) as SceneDiffPacket;
      spectatorScene = applySceneDiff(spectatorScene, selectDiff);
      expect(collectTexts(spectatorScene)).toContain('Selected: Turtle Rock');

      // 6. PlayoutBuffer verification: minTransit + min(p95Jitter, 50ms), buffers motion, bypasses idle
      const playout = new PlayoutBuffer<SceneDiffPacket>({ windowSize: 20, maxBufferMs: 50 });
      for (const sampleMs of [6, 8, 9, 10, 12, 11, 14, 9, 10, 18]) {
        playout.recordTransit(sampleMs);
      }
      const metrics = playout.computeMetrics();
      expect(metrics.minTransitMs).toBe(6);
      expect(metrics.p95JitterMs).toBeGreaterThan(0);
      expect(metrics.targetDelayMs).toBe(
        Math.round((metrics.minTransitMs + Math.min(50, metrics.p95JitterMs)) * 1000) / 1000
      );
      expect(metrics.targetDelayMs - metrics.minTransitMs).toBeLessThanOrEqual(50);

      // Buffer active-motion packet arriving faster than targetDelayMs
      const motionPacket: SceneDiffPacket = { ...toggleDiff, sentAtMs: 5000, inMotion: true };
      const motionPush = playout.push(motionPacket, 5006);
      expect(motionPush.bypassed).toBe(false);
      expect(motionPush.immediate).toBeNull();
      expect(motionPush.delayMs).toBeGreaterThan(0);
      expect(motionPush.delayMs).toBeLessThanOrEqual(50);
      const drained = playout.drainReady(motionPush.playoutAtMs);
      expect(drained.length).toBe(1);

      // Idle packet bypasses playout delay (0ms)
      const idlePacket: SceneDiffPacket = { ...selectDiff, sentAtMs: 6000, inMotion: false };
      const idlePush = playout.push(idlePacket, 6008);
      expect(idlePush.bypassed).toBe(true);
      expect(idlePush.delayMs).toBe(0);
      expect(idlePush.immediate?.seq).toBe(idlePacket.seq);

      // 7. Disconnect controller -> spectator auto-promotes to controller & sends live input
      await controllerWs.close();
      controllerWs = null;

      const promoted = await spectatorWs.waitFor(
        (m) => m.type === 'controller_update' && m.controllerId === 'client-2'
      );
      expect(promoted.type).toBe('controller_update');

      // Newly promoted client-2 toggles Favorites only OFF -> Silver Salmon Creek returns!
      spectatorWs.send({ type: 'input', event: toggleTap });
      const restoreDiff = (await spectatorWs.waitFor(
        (m) => m.type === 'scene_diff' && !m.isKeyframe && m.frameNumber === 4
      )) as SceneDiffPacket;
      spectatorScene = applySceneDiff(spectatorScene, restoreDiff);
      expect(collectTexts(spectatorScene)).toContain('Silver Salmon Creek');

      // Persist Pillar 1 evidence artifact
      const wsLogPath = path.join(EVIDENCE_DIR, 'm6-ws-stream-log.json');
      await Bun.write(
        wsLogPath,
        JSON.stringify(
          {
            milestone: 'M6-Pillar-1-WS-Streaming',
            port: WS_PORT,
            httpHealth: healthBody,
            surfaces: {
              landmarksInitialTextsCount: keyframeTexts.length,
              landmarksSampleTexts: ['Landmarks', 'Favorites only', 'Turtle Rock', 'Silver Salmon Creek'],
              rnText: 'Universal React with Expo',
            },
            diffVerification: {
              toggleDiffSeq: toggleDiff.seq,
              toggleDiffPatches: toggleDiff.patches.length,
              toggleDiffDamageRects: toggleDiff.damageRects.length,
              toggleDiffSprings: toggleDiff.springs,
              toggleDiffInMotion: toggleDiff.inMotion,
              zeroPixelPayload: !JSON.stringify(toggleDiff).includes('data:image/'),
              selectedLandmarkAfterTap: dualApp.landmarks.state.selectedLandmark,
            },
            failover: {
              initialController: 'client-1',
              promotedController: 'client-2',
              postPromotionRestoredSilverSalmonCreek: collectTexts(spectatorScene).includes(
                'Silver Salmon Creek'
              ),
            },
            playoutBuffer: {
              metrics,
              motionDelayMs: motionPush.delayMs,
              idleBypassed: idlePush.bypassed,
              idleDelayMs: idlePush.delayMs,
              stats: playout.getStats(),
            },
            transcript: serverTranscript,
          },
          null,
          2
        )
      );
    } finally {
      if (controllerWs) await controllerWs.close();
      if (spectatorWs) await spectatorWs.close();
      server.stop(true);
    }

    // Pillar 4 verification: Port 4306 is cleanly released
    expect(await isPortFree(WS_PORT)).toBe(true);
  });

  test('Pillar 2: .oprec zero-pixel recording & arbitrary mid-session Go-Live Resume', async () => {
    const dualApp = createDualSurfaceApp(landmarksScenePayload, ASSETS_ROOT, rnRunResult);
    const loop = createSizedFrameLoop(dualApp.render, 804, 874);
    const recorder = new SceneRecorder({
      appName: 'openpeach-m3-landmarks-m4-expo',
      profile: 'iphone-17-pro',
      keyframeInterval: 30,
    });

    const recordCurrentCommit = () => {
      recorder.recordCommit({
        frameNumber: loop.frameNumber,
        displayTimestampMs: loop.displayTimestampMs,
        sceneHash: loop.computeSceneHash(),
        scene: loop.scene,
        accessibilityTree: buildAccessibilityTree(loop.scene),
        springStates: loop.springs,
      });
    };

    const dispatchAndRecord = (event: any) => {
      loop.enqueueInput(event);
      const frame = loop.step();
      recorder.recordInput(event, frame.frameNumber, frame.displayTimestampMs);
      recordCurrentCommit();
      return frame;
    };

    // Frame 1: Initial mount (Landmarks list + Expo RN)
    recordCurrentCommit();
    recorder.recordNetworkResponse({
      url: '/api/landmarks',
      method: 'GET',
      status: 200,
      body: { source: 'landmarkData.json', count: 12 },
      timestampMs: loop.displayTimestampMs,
    });

    // Frame 2: Tap "Favorites only" ON (checkpoint target!)
    const switchNode = findByTestId(loop.scene, 'favorites-only-switch')!;
    const toggleCoords = {
      x: switchNode.presentationRect.x + switchNode.presentationRect.width / 2,
      y: switchNode.presentationRect.y + switchNode.presentationRect.height / 2,
    };
    dispatchAndRecord({ type: 'tap', ...toggleCoords });

    const checkpointFrame = loop.frameNumber; // Frame 2
    const checkpointTimestamp = loop.displayTimestampMs;
    const checkpointHash = loop.computeSceneHash();
    expect(checkpointFrame).toBe(2);
    expect(dualApp.landmarks.state.showFavoritesOnly).toBe(true);
    expect(collectTexts(loop.scene)).toContain('Turtle Rock');
    expect(collectTexts(loop.scene)).not.toContain('Silver Salmon Creek');

    // Frame 3: Scroll Landmarks list
    dispatchAndRecord({ type: 'scroll', testID: 'landmarks-list-card', deltaY: 64 });
    expect(dualApp.landmarks.state.scrollOffset).toBe(64);

    // Frame 4: Select landmark row "Turtle Rock" (re-query rect after scroll)
    const turtleRow = findByTestId(loop.scene, 'landmark-row-0')!;
    dispatchAndRecord({
      type: 'tap',
      x: turtleRow.presentationRect.x + turtleRow.presentationRect.width / 2,
      y: turtleRow.presentationRect.y + turtleRow.presentationRect.height / 2,
    });
    expect(dualApp.landmarks.state.selectedLandmark).toBe('Turtle Rock');

    // Frame 5: Scroll back to top so "Favorites only" toggle is in the clipped list viewport
    dispatchAndRecord({ type: 'scroll', testID: 'landmarks-list-card', deltaY: -64 });
    expect(dualApp.landmarks.state.scrollOffset).toBe(0);

    // Frame 6: Toggle "Favorites only" OFF
    dispatchAndRecord({ type: 'tap', ...toggleCoords });
    expect(dualApp.landmarks.state.showFavoritesOnly).toBe(false);
    expect(collectTexts(loop.scene)).toContain('Silver Salmon Creek');

    // Frame 7: Interact with M4 Expo RN app
    const rnRoot = findByTestId(loop.scene, 'openpeach-rn-screen')!;
    dispatchAndRecord({
      type: 'tap',
      x: rnRoot.presentationRect.x + rnRoot.presentationRect.width / 2,
      y: rnRoot.presentationRect.y + rnRoot.presentationRect.height / 2,
    });
    expect(dualApp.rn.state.tapCount).toBe(1);
    expect(collectTexts(loop.scene)).toContain('RN Taps: 1');

    // Frame 8: Settle frame
    loop.step();
    recordCurrentCommit();

    // Write real .oprec JSONL file to evidence directory
    const oprecJsonl = recorder.toJSONL();
    const stats = recorder.getStats();
    const oprecPath = path.join(EVIDENCE_DIR, 'm6-session.oprec');
    await Bun.write(oprecPath, oprecJsonl);

    expect(stats.commitCount).toBeGreaterThanOrEqual(6);
    expect(stats.inputCount).toBe(6);
    expect(stats.byteSize).toBeGreaterThan(1000);
    expect(stats.byteSize).toBeLessThan(256 * 1024);
    expect(oprecJsonl.includes('data:image/')).toBe(false);
    expect(oprecJsonl.includes('iVBORw0KGgo')).toBe(false);

    // Read .oprec from disk and scrub to mid-session frame 2 (Favorites only ON)
    const loadedJsonl = fs.readFileSync(oprecPath, 'utf8');
    const resumer = GoLiveResumer.fromJSONL(loadedJsonl);
    expect(resumer.getTimeline().length).toBe(stats.commitCount);

    const scrubbed = resumer.scrubToFrame(checkpointFrame);
    expect(scrubbed.frameNumber).toBe(checkpointFrame);
    expect(scrubbed.sceneHash).toBe(checkpointHash);
    const scrubbedTexts = collectTexts(scrubbed.scene);
    expect(scrubbedTexts).toContain('Turtle Rock');
    expect(scrubbedTexts).not.toContain('Silver Salmon Creek');

    // Go-Live Resume at mid-session frame 2!
    const live = resumer.goLiveAt<DualSurfaceApp, FrameLoop>({
      frameNumber: checkpointFrame,
      createSession: () => {
        const freshApp = createDualSurfaceApp(landmarksScenePayload, ASSETS_ROOT, rnRunResult);
        const freshLoop = createSizedFrameLoop(freshApp.render, 804, 874);
        return { app: freshApp, loop: freshLoop };
      },
    });

    expect(live.finalFrameNumber).toBe(checkpointFrame);
    expect(live.sceneHash).toBe(checkpointHash);
    expect(live.replayedInputs).toBe(1);
    expect(live.app.landmarks.state.showFavoritesOnly).toBe(true);
    expect(live.app.landmarks.state.scrollOffset).toBe(0);
    expect(live.app.landmarks.state.selectedLandmark).toBeNull();
    expect(live.app.rn.state.tapCount).toBe(0);
    expect(live.networkCache.get('/api/landmarks')?.[0]?.status).toBe(200);

    // Inject NEW divergent live inputs AFTER resume!
    // 1) Select "Chilkoot Trail" (second favorite row, landmark-row-1)
    const chilkootRow = findByTestId(live.loop.scene, 'landmark-row-1')!;
    expect(collectTexts(chilkootRow)).toContain('Chilkoot Trail');
    live.loop.enqueueInput({
      type: 'tap',
      x: chilkootRow.presentationRect.x + chilkootRow.presentationRect.width / 2,
      y: chilkootRow.presentationRect.y + chilkootRow.presentationRect.height / 2,
    });
    const postResumeFrame1 = live.loop.step();
    expect(live.app.landmarks.state.selectedLandmark).toBe('Chilkoot Trail');
    expect(collectTexts(postResumeFrame1.scene)).toContain('Selected: Chilkoot Trail');

    // 2) Tap M4 Expo RN surface twice after resume
    const liveRnRoot = findByTestId(live.loop.scene, 'openpeach-rn-screen')!;
    const rnCenter = {
      x: liveRnRoot.presentationRect.x + liveRnRoot.presentationRect.width / 2,
      y: liveRnRoot.presentationRect.y + liveRnRoot.presentationRect.height / 2,
    };
    live.loop.enqueueInput({ type: 'tap', ...rnCenter });
    live.loop.step();
    live.loop.enqueueInput({ type: 'tap', ...rnCenter });
    const postResumeFrame3 = live.loop.step();
    expect(live.app.rn.state.tapCount).toBe(2);
    expect(collectTexts(postResumeFrame3.scene)).toContain('RN Taps: 2');

    // Write Go-Live Resume verification report
    const reportPath = path.join(EVIDENCE_DIR, 'm6-golive-resume-report.json');
    await Bun.write(
      reportPath,
      JSON.stringify(
        {
          milestone: 'M6-Pillar-2-Oprec-GoLive-Resume',
          oprecPath,
          recordingStats: stats,
          zeroPixelsVerified:
            !oprecJsonl.includes('data:image/') && !oprecJsonl.includes('iVBORw0KGgo'),
          scrubTarget: {
            frameNumber: checkpointFrame,
            timestampMs: checkpointTimestamp,
            expectedHash: checkpointHash,
            scrubbedHash: scrubbed.sceneHash,
            hashMatched: scrubbed.sceneHash === checkpointHash,
            favoritesOnlyOn: !scrubbedTexts.includes('Silver Salmon Creek'),
          },
          goLiveResume: {
            resumedFrameNumber: live.finalFrameNumber,
            resumedHash: live.sceneHash,
            hashMatched: live.sceneHash === checkpointHash,
            replayedInputs: live.replayedInputs,
            cachedNetworkUrls: Array.from(live.networkCache.keys()),
            postResumeLiveTransitions: {
              selectedLandmark: live.app.landmarks.state.selectedLandmark,
              rnTapCount: live.app.rn.state.tapCount,
              finalLiveFrameNumber: postResumeFrame3.frameNumber,
              finalLiveSceneHash: postResumeFrame3.sceneHash,
            },
          },
        },
        null,
        2
      )
    );
  });

  test('Pillar 3: Full Detox E2E suite against real M3 SwiftUI-Landmarks & real M4 Expo RN FrameLoops', async () => {
    // --- Flow A: Real M3 SwiftUI-Landmarks FrameLoop (402x874) ---
    const landmarksApp = createInteractiveLandmarksApp(landmarksScenePayload, ASSETS_ROOT);
    const landmarksLoop = createSizedFrameLoop(landmarksApp.render, 402, 874);
    const landmarksQA = new QARunner(landmarksLoop);
    const { by, element, expect: detoxExpect } = createDetoxDriver(landmarksQA);

    await detoxExpect(element(by.text('Landmarks'))).toBeVisible();
    await detoxExpect(element(by.id('nav-large-title'))).toHaveText('Landmarks');
    await detoxExpect(element(by.text('Turtle Rock'))).toBeVisible();
    await detoxExpect(element(by.text('Silver Salmon Creek'))).toBeVisible();

    // Tap "Favorites only" toggle -> filters out non-favorites, keeps favorites visible
    await element(by.text('Favorites only')).tap();
    expect(landmarksApp.state.showFavoritesOnly).toBe(true);
    await detoxExpect(element(by.text('Silver Salmon Creek'))).not.toBeVisible();
    await detoxExpect(element(by.text('Turtle Rock'))).toBeVisible();
    await detoxExpect(element(by.text('Chilkoot Trail'))).toBeVisible();

    // Scroll list down and back to top via Detox element.scroll
    await element(by.id('landmarks-list-card')).scroll(48);
    expect(landmarksApp.state.scrollOffset).toBe(48);
    await element(by.id('landmarks-list-card')).scroll(-48);
    expect(landmarksApp.state.scrollOffset).toBe(0);

    // Tap "Favorites only" toggle again -> full list restores
    await element(by.text('Favorites only')).tap();
    expect(landmarksApp.state.showFavoritesOnly).toBe(false);
    await detoxExpect(element(by.text('Silver Salmon Creek'))).toBeVisible();
    await detoxExpect(element(by.text('Turtle Rock'))).toBeVisible();

    // --- Flow B: Real M4 Expo RN FrameLoop (402x874) ---
    const rnApp = createInteractiveExpoRNApp(rnRunResult);
    const rnLoop = createSizedFrameLoop(rnApp.render, 402, 874);
    const rnQA = new QARunner(rnLoop);
    const rnDetox = createDetoxDriver(rnQA);

    await rnDetox
      .expect(rnDetox.element(rnDetox.by.text('Universal React with Expo')))
      .toBeVisible();
    await rnDetox
      .expect(rnDetox.element(rnDetox.by.id('expo-blank-text')))
      .toHaveText('Universal React with Expo');

    // Verify centered layout bounds on 402x874
    const rnRootNode = findByTestId(rnLoop.scene, 'openpeach-rn-screen')!;
    const rnTextNode = findByTestId(rnLoop.scene, 'expo-blank-text')!;
    expect(rnRootNode.presentationRect.width).toBe(402);
    expect(rnRootNode.presentationRect.height).toBe(874);

    const textRect = rnTextNode.presentationRect;
    const centerX = textRect.x + textRect.width / 2;
    const centerY = textRect.y + textRect.height / 2;
    expect(Math.abs(centerX - 201)).toBeLessThanOrEqual(2);
    expect(Math.abs(centerY - 437)).toBeLessThanOrEqual(2);

    // Write Detox E2E report
    const detoxReportPath = path.join(EVIDENCE_DIR, 'm6-detox-e2e-report.json');
    await Bun.write(
      detoxReportPath,
      JSON.stringify(
        {
          milestone: 'M6-Pillar-3-Detox-E2E',
          passed: true,
          flows: {
            swiftUILandmarks: {
              viewport: { width: 402, height: 874 },
              assertions: [
                'by.text("Landmarks").toBeVisible()',
                'by.id("nav-large-title").toHaveText("Landmarks")',
                'by.text("Turtle Rock").toBeVisible()',
                'by.text("Silver Salmon Creek").toBeVisible()',
                'tap(by.text("Favorites only")) -> by.text("Silver Salmon Creek").not.toBeVisible()',
                'by.text("Turtle Rock").toBeVisible() && by.text("Chilkoot Trail").toBeVisible()',
                'scroll(by.id("landmarks-list-card"), 48)',
                'tap(by.text("Favorites only")) -> by.text("Silver Salmon Creek").toBeVisible()',
              ],
              traceSteps: landmarksQA.trace.length,
              finalScrollOffset: landmarksApp.state.scrollOffset,
              finalFavoritesOnly: landmarksApp.state.showFavoritesOnly,
            },
            expoReactNative: {
              viewport: { width: 402, height: 874 },
              assertions: [
                'by.text("Universal React with Expo").toBeVisible()',
                'by.id("expo-blank-text").toHaveText("Universal React with Expo")',
                'centeredBounds(402x874)',
              ],
              textRect,
              center: {
                x: Math.round(centerX * 100) / 100,
                y: Math.round(centerY * 100) / 100,
              },
              expectedCenter: { x: 201, y: 437 },
              deltaFromCenter: {
                dx: Math.round(Math.abs(centerX - 201) * 100) / 100,
                dy: Math.round(Math.abs(centerY - 437) * 100) / 100,
              },
            },
          },
        },
        null,
        2
      )
    );
  });
});
