import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  AgentCursorController,
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  CUPERTINO_SYMBOLS,
  CanvasBoardController,
  MATERIAL_SYMBOLS,
  ThreeDStageController,
  renderAgentCursorSvg,
  renderCanvasBoardSvg,
} from '../src/canvas-controller.ts';
import {
  WORKER_SAB_SLOTS,
  WorkerOrchestrator,
  createInProcessMessageChannel,
  detectSharedArrayBufferSupport,
  probeWebGpuGraphiteSupport,
  type WorkerLike,
} from '../src/worker-orchestrator.ts';

const PUBLIC_DIR = path.resolve(import.meta.dir, '../public');
const TENANT_WORKER_PATH = path.join(PUBLIC_DIR, 'tenant-worker.js');
const SHELL_WORKER_PATH = path.join(PUBLIC_DIR, 'shell-worker.js');
const COMPOSITOR_WORKER_PATH = path.join(PUBLIC_DIR, 'compositor-worker.js');

function loadWorkerSandbox(filePath: string) {
  const source = fs.readFileSync(filePath, 'utf8');
  const outbound: any[] = [];
  const scope: Record<string, any> = {
    postMessage(msg: any) {
      outbound.push(msg);
    },
    onmessage: null,
  };
  const fn = new Function('self', 'globalThis', source);
  fn(scope, scope);
  return { scope, outbound };
}

function createScriptedMockWorker(filePath: string): WorkerLike & { outbound: any[]; scope: Record<string, any> } {
  const { scope, outbound } = loadWorkerSandbox(filePath);
  const worker: WorkerLike & { outbound: any[]; scope: Record<string, any> } = {
    onmessage: null,
    onerror: null,
    outbound,
    scope,
    postMessage(message: any, transfer?: any[]) {
      const ports = Array.isArray(transfer) ? transfer : [];
      scope.onmessage?.({ data: message, ports });
    },
    terminate() {
      scope.onmessage = null;
      worker.onmessage = null;
    },
  };
  scope.postMessage = (msg: any) => {
    outbound.push(msg);
    worker.onmessage?.({ data: msg });
  };
  return worker;
}

describe('Workstream F — Zoomable Multi-Sim Canvas, Symbols, Comments, Cursor & 3D Stage', () => {
  test('CanvasBoardController supports pan, pivot zoom clamping, fitAll, focus/exitFocus, groups, filtering, and adaptive LOD', () => {
    const board = new CanvasBoardController();

    const sim1 = board.addTile({
      id: 'sim-ios',
      kind: 'simulator',
      title: 'iPhone 17 Pro',
      x: 0,
      y: 0,
      width: 402,
      height: 874,
      project: 'landmarks',
      author: 'alice',
      labels: ['ios', 'swiftui'],
      sceneSnapshot: {
        type: 'View',
        id: 'root',
        children: [{ type: 'Text', id: 'hero-title', text: 'Turtle Rock', style: { color: '#111' } }],
      },
    });
    const sim2 = board.addTile({
      id: 'sim-android',
      kind: 'stream',
      title: 'Pixel 9 Live',
      x: 480,
      y: 0,
      width: 412,
      height: 915,
      project: 'landmarks',
      author: 'bob',
      labels: ['android', 'compose'],
    });
    board.addTile({
      id: 'rec-1',
      kind: 'recording',
      title: 'Checkout Flow',
      x: 960,
      y: 40,
      width: 393,
      height: 852,
      project: 'shop',
      author: 'alice',
      labels: ['ios', 'qa'],
    });

    // Pan + zoom clamping
    board.panBy(100, -50);
    expect(board.getCamera()).toEqual({ panX: 100, panY: -50, zoom: 1 });

    // Pivot zoom preserves world point under (500, 400)
    const before = board.getCamera();
    const worldXBefore = (500 - before.panX) / before.zoom;
    const worldYBefore = (400 - before.panY) / before.zoom;
    const zoomed = board.zoomAt(2.0, 500, 400);
    expect(zoomed.zoom).toBe(2);
    expect((500 - zoomed.panX) / zoomed.zoom).toBeCloseTo(worldXBefore, 1);
    expect((400 - zoomed.panY) / zoomed.zoom).toBeCloseTo(worldYBefore, 1);

    // Clamps strictly to [0.15, 4.0]
    expect(board.zoomAt(0.01, 0, 0).zoom).toBe(CANVAS_MIN_ZOOM);
    expect(board.getTileRenderQuality(sim1.id)).toBe('low');

    expect(board.zoomAt(0.5, 0, 0).zoom).toBe(0.5);
    expect(board.getTileRenderQuality(sim1.id)).toBe('medium');

    expect(board.zoomAt(99, 0, 0).zoom).toBe(CANVAS_MAX_ZOOM);
    expect(board.getTileRenderQuality(sim1.id)).toBe('full');

    // fitAll frames all tiles
    const fitted = board.fitAll(1280, 800);
    expect(fitted.zoom).toBeGreaterThanOrEqual(CANVAS_MIN_ZOOM);
    expect(fitted.zoom).toBeLessThanOrEqual(CANVAS_MAX_ZOOM);

    // Focus tile + exitFocus restores prior camera
    const camBeforeFocus = board.getCamera();
    const focused = board.focusTile(sim1.id, 1280, 800);
    expect(focused?.id).toBe(sim1.id);
    expect(board.getFocusedTileId()).toBe(sim1.id);
    expect(board.getTileRenderQuality(sim1.id)).toBe('full');
    const restored = board.exitFocus();
    expect(board.getFocusedTileId()).toBeNull();
    expect(restored).toEqual(camBeforeFocus);

    // Drag, group, and filter
    board.dragTileBy(sim1.id, 20, 30);
    expect(board.getTile(sim1.id)?.x).toBe(20);
    const group = board.createGroup('Landmarks Pair', [sim1.id, sim2.id]);
    board.moveGroupBy(group.id, 10, 15);
    expect(board.getTile(sim1.id)?.x).toBe(30);
    expect(board.getTile(sim2.id)?.x).toBe(490);

    expect(board.filterTiles({ project: 'landmarks' }).length).toBe(2);
    expect(board.filterTiles({ author: 'alice', label: 'ios' }).length).toBe(2);
    expect(board.filterTiles({ kind: 'recording' }).length).toBe(1);
  });

  test('supports cloneTileAsSymbol, outline wireframe look, built-in Cupertino/Material + Team symbols, and pinned comments', () => {
    const board = new CanvasBoardController({ now: () => 1700000000000 });
    const sim = board.addTile({
      id: 'sim-main',
      kind: 'simulator',
      title: 'Home Screen',
      x: 0,
      y: 0,
      width: 393,
      height: 852,
      sceneSnapshot: {
        type: 'View',
        id: 'screen',
        children: [
          {
            type: 'Button',
            testID: 'cta-btn',
            text: 'Buy Now',
            style: { backgroundColor: '#007AFF', color: '#ffffff' },
          },
        ],
      },
    });

    // Clone as editable symbol
    const cloned = board.cloneTileAsSymbol(sim.id, { look: 'outline' })!;
    expect(cloned.kind).toBe('symbol');
    expect(cloned.symbolData?.look).toBe('outline');
    expect(cloned.symbolData?.sourceTileId).toBe(sim.id);

    // Editing symbol node does NOT mutate source simulator snapshot
    const edited = board.editSymbolNode(cloned.id, 'cta-btn', {
      text: 'Subscribe',
      style: { backgroundColor: '#ff6b4a' },
    })!;
    expect(edited.symbolData?.scene.children[0].text).toBe('Subscribe');
    expect(edited.symbolData?.scene.children[0].style.backgroundColor).toBe('#ff6b4a');
    expect(board.getTile(sim.id)?.sceneSnapshot?.children[0].text).toBe('Buy Now');

    // Toggle look back to normal
    expect(board.setSymbolLook(cloned.id, 'normal')?.symbolData?.look).toBe('normal');

    // Built-in symbol libraries contain all expected controls
    expect(CUPERTINO_SYMBOLS.map((s) => s.name)).toEqual(
      expect.arrayContaining(['NavigationBar', 'TabBar', 'Sheet', 'Button', 'Switch', 'Card', 'TextField'])
    );
    expect(MATERIAL_SYMBOLS.map((s) => s.name)).toEqual(
      expect.arrayContaining(['TopAppBar', 'BottomBar', 'FAB', 'Button', 'Switch', 'Card', 'TextField', 'Sheet'])
    );

    // Register team symbol, drop onto canvas, and build "Replace with Symbol" payload
    board.registerTeamSymbol({
      id: 'team/peach-banner',
      name: 'PeachBanner',
      category: 'Brand',
      description: 'Team promo banner',
      width: 360,
      height: 88,
      tags: ['brand'],
      scene: { type: 'View', testID: 'peach-banner', style: { backgroundColor: '#ff6b4a' } },
    });
    expect(board.listSymbols('team').length).toBe(1);

    const dropped = board.dropSymbolOnCanvas('cupertino/navigation-bar', 100, 200)!;
    expect(dropped.kind).toBe('symbol');
    expect(dropped.width).toBe(393);

    const replaceReq = board.buildReplaceWithSymbolPayload(
      sim.id,
      'cta-btn',
      'material/fab',
      'Swap button for Material 3 FAB'
    )!;
    expect(replaceReq.kind).toBe('replace_with_symbol');
    expect(replaceReq.endpoint).toBe('/api/agent/messages');
    expect(replaceReq.symbol.name).toBe('FAB');

    // Pinned element comments + reply + resolve + agent message payload
    const comment = board.addComment({
      tileId: sim.id,
      nodeTestId: 'cta-btn',
      nodePath: ['View#screen', 'Button#cta-btn'],
      rect: { x: 20, y: 720, width: 353, height: 50 },
      author: 'designer',
      body: 'Increase corner radius to 16pt and bump contrast',
    });
    expect(comment.cropRegion).toEqual({ x: 4, y: 704, width: 385, height: 82 });

    board.replyComment(comment.id, { author: 'agent', body: 'Updated to 16pt radius.' });
    const payload = board.formatAgentCommentPayload(comment.id)!;
    expect(payload.kind).toBe('element_comment');
    expect(payload.endpoint).toBe('/api/agent/messages');
    expect(payload.command).toBe('openpeach agent listen');
    expect(payload.target.testID).toBe('cta-btn');
    expect(payload.thread.length).toBe(2);

    board.resolveComment(comment.id, true);
    expect(board.listComments({ tileId: sim.id, resolved: true }).length).toBe(1);
    expect(board.listComments({ tileId: sim.id, resolved: false }).length).toBe(0);

    // SVG rendering works cleanly without browser DOM
    const svg = renderCanvasBoardSvg(board);
    expect(svg).toContain('<svg');
    expect(svg).toContain('data-tile-id="sim-main"');
  });

  test('AgentCursorController smoothly interpolates movement, press ripple, indicator visibility, and SVG overlay', () => {
    const cursor = new AgentCursorController({
      agentId: 'codex-qa',
      badgeLabel: 'Codex QA',
      x: 10,
      y: 20,
    });

    cursor.moveTo(10, 20, { durationMs: 0, nowMs: 0 });
    cursor.moveTo(210, 320, { durationMs: 200, nowMs: 100 });

    const mid = cursor.sampleAt(200); // t=0.5 -> easeOutCubic(0.5) = 0.875
    expect(mid.moving).toBe(true);
    expect(mid.x).toBeCloseTo(185, 1);
    expect(mid.y).toBeCloseTo(282.5, 1);
    expect(mid.visible).toBe(true);
    expect(mid.agentId).toBe('codex-qa');

    const end = cursor.sampleAt(300);
    expect(end.moving).toBe(false);
    expect(end.x).toBe(210);
    expect(end.y).toBe(320);

    // Tap press ripple
    const tapTimes = cursor.tapAt(120, 400, { moveDurationMs: 100, holdMs: 60, nowMs: 500 });
    const duringPress = cursor.sampleAt(tapTimes.pressAtMs + 20);
    expect(duringPress.pressed).toBe(true);
    expect(duringPress.rippleOpacity).toBeGreaterThan(0);
    expect(duringPress.rippleRadius).toBeGreaterThan(6);

    const svg = renderAgentCursorSvg(duringPress);
    expect(svg).toContain('data-agent-cursor="codex-qa"');
    expect(svg).toContain('Codex QA');

    // Toggle agentIndicator off hides cursor
    cursor.setAgentIndicator(false);
    expect(cursor.sampleAt(tapTimes.pressAtMs + 20).visible).toBe(false);
    expect(renderAgentCursorSvg(cursor.sampleAt(tapTimes.pressAtMs + 20))).toBe('');
  });

  test('ThreeDStageController computes deterministic 3D transforms, supports timeline load/seek/play/pause/reset', () => {
    const stage = new ThreeDStageController({
      enabled: true,
      colorway: 'peach',
      background: 'gradient-sunset',
      gradientAngle: 120,
      script: 'hero-pan',
      durationMs: 4000,
      focus: { enabled: true, amount: 8, range: 0.5 },
      environment: { enabled: true, shape: 'orb', spread: 0.7, size: 400, color: '#ff8a65', glow: 0.6 },
    });

    const s0 = stage.sampleAt(0);
    const sMid = stage.sampleAt(2000);
    const sEnd = stage.sampleAt(4000);

    expect(s0.rotateY).toBe(-22);
    expect(sEnd.rotateY).toBe(22);
    expect(sMid.translateZ).toBeGreaterThan(s0.translateZ);
    expect(sMid.matrix3d.length).toBe(16);
    expect(sMid.cssTransform).toContain('perspective(1200px)');
    expect(sMid.backdropFilter).toBe('blur(6px)');
    expect(sMid.framePalette.bezel).toBe('#ea7b5a');
    expect(sMid.backgroundCss).toContain('linear-gradient(120deg');

    // Custom JSON timeline loading & deterministic interpolation
    stage.loadTimeline(
      JSON.stringify({
        durationMs: 2000,
        state: { colorway: 'deep-blue', customGradient: '#0ea5e9, #6366f1' },
        keyframes: [
          { timeMs: 0, rotateX: 0, rotateY: -30, rotateZ: 0, translateZ: -50, perspective: 1000, scale: 0.9 },
          { timeMs: 2000, rotateX: 20, rotateY: 30, rotateZ: 10, translateZ: 50, perspective: 1400, scale: 1.1 },
        ],
      })
    );

    const kMid = stage.seek(1000);
    expect(kMid.rotateX).toBe(10);
    expect(kMid.rotateY).toBe(0);
    expect(kMid.rotateZ).toBe(5);
    expect(kMid.translateZ).toBe(0);
    expect(kMid.perspective).toBe(1200);
    expect(kMid.scale).toBe(1);
    expect(kMid.framePalette.bezel).toBe('#172554');
    expect(kMid.backgroundCss).toContain('#0ea5e9, #6366f1');

    stage.play();
    expect(stage.getState().playing).toBe(true);
    stage.pause();
    expect(stage.getState().playing).toBe(false);

    const reset = stage.resetPose();
    expect(reset.rotateX).toBe(0);
    expect(reset.rotateY).toBe(0);
    expect(reset.scale).toBe(1);
  });
});

describe('Workstream F — 4-Context Workers & WorkerOrchestrator', () => {
  test('tenant-worker.js enforces 600 msg/100ms microtask backpressure coalescing with zero drops & FIFO order', async () => {
    const { scope: tenantScope } = loadWorkerSandbox(TENANT_WORKER_PATH);
    const { scope: shellScope, outbound: shellOut } = loadWorkerSandbox(SHELL_WORKER_PATH);

    const tenantShellChan = createInProcessMessageChannel();
    const shellCompChan = createInProcessMessageChannel();
    const receivedAtCompositor: any[] = [];
    shellCompChan.port2.onmessage = (ev) => receivedAtCompositor.push(ev.data);

    // Wire Tenant <-> Shell <-> Compositor
    tenantScope.onmessage({ data: { type: 'init', threshold: 600, windowMs: 100 } });
    tenantScope.onmessage({ data: { type: 'bind_shell_port' }, ports: [tenantShellChan.port1] });

    const sab = new SharedArrayBuffer(WORKER_SAB_SLOTS.LENGTH * 8);
    const sabView = new Float64Array(sab);
    shellScope.onmessage({ data: { type: 'init', sharedBuffer: sab } });
    shellScope.onmessage({ data: { type: 'bind_tenant_port' }, ports: [tenantShellChan.port2] });
    shellScope.onmessage({ data: { type: 'bind_compositor_port' }, ports: [shellCompChan.port1] });

    // Burst 720 scene commits within <100ms: first 600 immediate, remaining 120 coalesced in microtask
    for (let i = 1; i <= 720; i++) {
      tenantScope.onmessage({
        data: {
          type: 'commit_scene',
          scene: { type: 'View', seq: i },
          damageRects: [],
        },
      });
    }

    // Immediately after sync loop: 600 delivered immediately, 120 queued for microtask flush
    const preFlushStats = tenantScope.__OPENPEACH_TENANT_INTERNALS__.runtime.getStats();
    expect(preFlushStats.immediateSent).toBe(600);
    expect(preFlushStats.pendingCoalesced).toBe(120);
    expect(receivedAtCompositor.length).toBe(600);

    // Flush microtask
    await Promise.resolve();

    const postFlushStats = tenantScope.__OPENPEACH_TENANT_INTERNALS__.runtime.getStats();
    expect(postFlushStats.totalSent).toBe(720);
    expect(postFlushStats.immediateSent).toBe(600);
    expect(postFlushStats.coalescedBatches).toBe(1);
    expect(postFlushStats.coalescedMessages).toBe(120);
    expect(postFlushStats.droppedCount).toBe(0);

    // Every single commit arrived in strict FIFO order 1..720 at Compositor
    expect(receivedAtCompositor.length).toBe(720);
    expect(receivedAtCompositor[0].scene.seq).toBe(1);
    expect(receivedAtCompositor[599].scene.seq).toBe(600);
    expect(receivedAtCompositor[600].scene.seq).toBe(601);
    expect(receivedAtCompositor[719].scene.seq).toBe(720);

    // Shell unwrapped the batch and published fast numeric state into SharedArrayBuffer
    const shellSnap = shellScope.__OPENPEACH_SHELL_INTERNALS__.runtime.getSnapshot();
    expect(shellSnap.stats.batchesUnwrapped).toBe(1);
    expect(sabView[WORKER_SAB_SLOTS.FRAME_NUMBER]).toBe(720);
    expect(sabView[WORKER_SAB_SLOTS.LAST_COMMIT_ID]).toBe(720);
    expect(shellOut.some((m) => m.type === 'shell_ready' && m.sharedBufferAttached)).toBe(true);
  });

  test('shell-worker.js runs OS chrome, rubber-band scroll momentum, gesture arbitration, native animations, and postMessage fallback', () => {
    const { scope: shellScope, outbound } = loadWorkerSandbox(SHELL_WORKER_PATH);

    // Initialize WITHOUT SharedArrayBuffer (simulating missing COOP/COEP)
    shellScope.onmessage({ data: { type: 'init' } });
    expect(outbound.some((m) => m.type === 'shell_ready' && m.sharedBufferAttached === false)).toBe(true);

    // OS chrome updates
    shellScope.onmessage({
      data: {
        type: 'chrome_update',
        patch: {
          keyboard: { visible: true, height: 336, focusedNodeId: 'email-input' },
          pushAlert: { id: 'a1', title: 'Confirm', message: 'Proceed?' },
          pushSheet: { id: 's1', detent: 'medium', progress: 0.5 },
          homeSwitcher: { open: false, activeAppId: 'landmarks' },
        },
      },
    });
    // Fallback postMessage sync emitted
    expect(
      outbound.some((m) => m.type === 'shell_state_sync' && m.state.keyboardHeight === 336)
    ).toBe(true);

    // Rubber-band overscroll drag past minScroll=0 & bounce-back settle
    shellScope.onmessage({
      data: {
        type: 'scroll_drag',
        scrollId: 'feed',
        deltaY: -120,
        minScroll: 0,
        maxScroll: 800,
        viewportSize: 600,
      },
    });
    let snap = shellScope.__OPENPEACH_SHELL_INTERNALS__.runtime.getSnapshot();
    expect(snap.scrolls[0].offset).toBeLessThan(0);
    expect(snap.scrolls[0].offset).toBeGreaterThan(-120); // rubber-band resistance applied

    shellScope.onmessage({ data: { type: 'scroll_release', scrollId: 'feed', velocityY: 0 } });
    for (let i = 0; i < 90; i++) {
      shellScope.onmessage({ data: { type: 'tick', dtMs: 16.67 } });
    }
    snap = shellScope.__OPENPEACH_SHELL_INTERNALS__.runtime.getSnapshot();
    expect(snap.scrolls[0].offset).toBeCloseTo(0, 1);
    expect(snap.scrolls[0].settled).toBe(true);

    // Gesture arbitration: edge-back swipe
    shellScope.onmessage({ data: { type: 'gesture', phase: 'down', x: 10, y: 200, timestampMs: 0 } });
    shellScope.onmessage({ data: { type: 'gesture', phase: 'move', x: 60, y: 204, timestampMs: 40 } });
    shellScope.onmessage({ data: { type: 'gesture', phase: 'up', x: 60, y: 204, timestampMs: 60 } });
    expect(shellScope.__OPENPEACH_SHELL_INTERNALS__.runtime.getSnapshot().gesture.winner).toBe('edgeBack');

    // Native-driver timing, spring, and decay animations
    shellScope.onmessage({
      data: {
        type: 'start_animation',
        animation: { id: 'fade', kind: 'timing', fromValue: 0, toValue: 1, durationMs: 100, easing: 'linear' },
      },
    });
    shellScope.onmessage({
      data: {
        type: 'start_animation',
        animation: { id: 'bounce', kind: 'spring', fromValue: 0, toValue: 100, stiffness: 200, damping: 24 },
      },
    });
    shellScope.onmessage({
      data: {
        type: 'start_animation',
        animation: { id: 'fling', kind: 'decay', fromValue: 0, velocity: 400, deceleration: 0.99 },
      },
    });

    shellScope.onmessage({ data: { type: 'tick', dtMs: 50 } });
    const midAnims = shellScope.__OPENPEACH_SHELL_INTERNALS__.runtime.getSnapshot().animations;
    expect(midAnims.find((a: any) => a.id === 'fade').value).toBeCloseTo(0.5, 2);

    for (let i = 0; i < 120; i++) {
      shellScope.onmessage({ data: { type: 'tick', dtMs: 16.67 } });
    }
    // Settled animations are evicted after publishing their final settled state (P0-8)
    const doneAnims = shellScope.__OPENPEACH_SHELL_INTERNALS__.runtime.getSnapshot().animations;
    expect(doneAnims.length).toBe(0);
    const lastSync = [...outbound].reverse().find((m) => m.type === 'shell_state_sync');
    expect(lastSync?.state.activeAnimations).toBe(0);
    expect(lastSync?.state.animValues).toEqual([]);
  });

  test('WorkerOrchestrator wires full 4-context worker mode, fallback mode backpressure, WebGPU Graphite probe, and teardown', async () => {
    // 1. Worker-mode topology with scripted real tenant & shell workers
    const compositorMsgs: any[] = [];
    const renderedViaCallback: any[] = [];
    const orchWorkers = new WorkerOrchestrator({
      createWorker: (_url, role) => {
        if (role === 'tenant') return createScriptedMockWorker(TENANT_WORKER_PATH);
        if (role === 'shell') return createScriptedMockWorker(SHELL_WORKER_PATH);
        const compMock: WorkerLike = {
          onmessage: null,
          postMessage(msg) {
            compositorMsgs.push(msg);
            if (msg.type === 'render') {
              compMock.onmessage?.({ data: { type: 'render_done' } });
            }
          },
          terminate() {},
        };
        return compMock;
      },
      createMessageChannel: createInProcessMessageChannel,
      allowUnisolatedSabForTest: true,
      onCompositorRender: (p) => renderedViaCallback.push(p),
    });

    expect(orchWorkers.getMode()).toBe('workers');
    expect(orchWorkers.getSharedArrayBufferSupport().supported).toBe(true);
    orchWorkers.commitScene({ type: 'View', id: 'hello' });
    expect(compositorMsgs.some((m) => m.type === 'render' && m.scene.id === 'hello')).toBe(true);
    expect(renderedViaCallback.length).toBe(1);
    expect(orchWorkers.readSharedState().source).toBe('shared-array-buffer');
    expect(orchWorkers.readSharedState().frameNumber).toBe(1);
    orchWorkers.dispose();
    expect(orchWorkers.isDisposed()).toBe(true);
    orchWorkers.dispose(); // idempotent

    // 2. Single-thread fallback mode with >600 msg/100ms microtask coalescing
    const fallbackFrames: any[] = [];
    let clock = 1000;
    const orchFallback = new WorkerOrchestrator({
      forceFallback: true,
      allowUnisolatedSabForTest: true,
      now: () => clock,
      onCompositorRender: (p) => fallbackFrames.push(p),
    });

    expect(orchFallback.getMode()).toBe('single-thread-fallback');
    for (let i = 1; i <= 650; i++) {
      orchFallback.commitScene({ type: 'View', seq: i });
    }
    expect(fallbackFrames.length).toBe(600);
    await Promise.resolve();
    expect(fallbackFrames.length).toBe(650);
    expect(fallbackFrames[649].scene.seq).toBe(650);

    const bp = orchFallback.getBackpressureStats();
    expect(bp.totalSent).toBe(650);
    expect(bp.immediateSent).toBe(600);
    expect(bp.coalescedBatches).toBe(1);
    expect(bp.coalescedMessages).toBe(50);
    expect(bp.droppedCount).toBe(0);

    // 3. SharedArrayBuffer detection & WebGPU Graphite surface preference checks
    expect(
      detectSharedArrayBufferSupport({ hasSharedArrayBuffer: true, crossOriginIsolated: false }).supported
    ).toBe(false);
    expect(
      detectSharedArrayBufferSupport({ hasSharedArrayBuffer: true, crossOriginIsolated: true }).supported
    ).toBe(true);

    const gpuYes = await orchFallback.probeWebGpuGraphite({
      gpu: {
        requestAdapter: async () => ({
          isFallbackAdapter: false,
          limits: { maxTextureDimension2D: 8192 },
          info: { vendor: 'apple', architecture: 'metal-3', device: 'M3', description: 'Apple GPU' },
        }),
      },
    });
    expect(gpuYes.preferredBackend).toBe('webgpu-graphite');
    expect(gpuYes.graphiteEligible).toBe(true);

    const gpuSoftware = await probeWebGpuGraphiteSupport({
      gpu: {
        requestAdapter: async () => ({
          isFallbackAdapter: true,
          limits: { maxTextureDimension2D: 4096 },
        }),
      },
    });
    expect(gpuSoftware.preferredBackend).toBe('webgl2-ganesh');
    expect(gpuSoftware.graphiteEligible).toBe(false);

    const noGpu = await probeWebGpuGraphiteSupport({ hasWebGL2: false });
    expect(noGpu.preferredBackend).toBe('canvas2d-sw');

    const debug = orchFallback.getDebugState();
    expect(debug.topology).toEqual(['host', 'tenant', 'shell', 'compositor']);
    expect(debug.webgpuGraphite.preferredBackend).toBe('webgpu-graphite');
    expect(debug.framesRendered).toBe(650);

    orchFallback.dispose();
    expect(orchFallback.isDisposed()).toBe(true);
  });

  test('Regression (P0-7, P1-22, P2-6): Canvas SVG XSS rejection, finite guards, customGradient/colorway validation, comment cleanup, and 3D stage precision', () => {
    const board = new CanvasBoardController();

    // Rejects invalid/XSS tile.kind in addTile
    expect(() =>
      board.addTile({
        kind: 'simulator" onload="alert(1)' as any,
        title: 'Bad Tile',
      })
    ).toThrow(/Invalid tile kind/);

    // Sanitizes NaN / string coordinates and escapes single quotes in SVG
    const tile = board.addTile({
      id: "tile'1",
      kind: 'simulator',
      title: "User's <Screen> & \"Quote\"",
      x: '10" onload="alert(1)' as any,
      y: Number.NaN,
      width: Number.POSITIVE_INFINITY,
      height: '200' as any,
    });
    expect(tile.x).toBe(0);
    expect(tile.y).toBe(0);
    expect(tile.width).toBe(393);
    expect(tile.height).toBe(852);

    // Non-finite moves are rejected without corrupting tile position
    expect(board.moveTile(tile.id, Number.NaN, 50)).toBeNull();
    expect(board.dragTileBy(tile.id, Number.POSITIVE_INFINITY, 10)).toBeNull();
    const grp = board.createGroup('g1', [tile.id]);
    expect(board.moveGroupBy(grp.id, Number.NaN, 5)).toEqual([]);
    expect(board.getTile(tile.id)?.x).toBe(0);

    // addComment sanitizes non-finite rect values
    const comment = board.addComment({
      tileId: tile.id,
      rect: {
        x: '5" onclick="alert(1)' as any,
        y: Number.NaN,
        width: Number.POSITIVE_INFINITY,
        height: -10,
      },
      author: 'qa',
      body: 'Check alignment',
    });
    expect(comment.rect).toEqual({ x: 0, y: 0, width: 0, height: 0 });

    // AgentCursorController ignores non-finite moveTo & renderAgentCursorSvg sanitizes injected fields
    const cursor = new AgentCursorController({ agentId: "bot'1", badgeLabel: "Bot's <Cursor>", x: 10, y: 20 });
    cursor.moveTo(40, 50, { durationMs: 0, nowMs: 100 });
    cursor.moveTo(Number.NaN, '99" onload="alert(1)' as any, { durationMs: 0, nowMs: 200 });
    expect(cursor.sampleAt(200).x).toBe(40);
    expect(cursor.sampleAt(200).y).toBe(50);

    const poisonedSample = {
      ...cursor.sampleAt(200),
      x: '1" onload="alert(1)' as any,
      y: Number.NaN,
      rippleRadius: '5" onclick="x' as any,
      rippleOpacity: 0.5,
    };
    const svg = renderCanvasBoardSvg(board, {
      width: '800" onload="alert(1)' as any,
      height: Number.NaN,
      cursorSample: poisonedSample,
    });
    expect(svg).not.toContain('onload=');
    expect(svg).not.toContain('onclick=');
    expect(svg).not.toContain('NaN');
    expect(svg).toContain('&#39;');
    expect(svg).toContain('width="1280" height="800"');

    // Defense-in-depth: escapeXml also escapes tile.kind if a mock board supplies an unsafe value
    const fakeBoard = {
      getCamera: () => ({ panX: Number.NaN, panY: 0, zoom: 1 }),
      listTiles: () => [
        {
          id: 't1',
          kind: 'sim" onclick="evil()' as any,
          title: 'T',
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          zIndex: 1,
          labels: [],
          groupId: null,
          locked: false,
          selected: false,
          renderQuality: 'full' as const,
        },
      ],
      listComments: () => [],
      getTile: () => null,
    } as unknown as CanvasBoardController;
    const escapedSvg = renderCanvasBoardSvg(fakeBoard);
    expect(escapedSvg).toContain('data-tile-kind="sim&quot; onclick=&quot;evil()"');

    // removeTile deletes attached comments (no orphaned comments)
    expect(board.listComments({ tileId: tile.id }).length).toBe(1);
    expect(board.removeTile(tile.id)).toBe(true);
    expect(board.listComments({ tileId: tile.id }).length).toBe(0);
    expect(board.listComments().length).toBe(0);

    // ThreeDStageController customGradient injection rejection, colorway allowlist, scale3d, progress precision
    const stage = new ThreeDStageController({
      enabled: true,
      colorway: '__proto__' as any,
      background: 'obsidian',
      customGradient: 'linear-gradient(90deg, #000, #fff); background: url(https://evil.test/x)',
      durationMs: 1000,
    });
    const initSample = stage.sampleAt(1);
    expect(stage.getState().colorway).toBe('titanium-black');
    expect(initSample.framePalette.bezel).toBe('#18181b');
    expect(stage.getState().customGradient).toBeNull();
    expect(initSample.backgroundCss).toContain('radial-gradient');
    expect(initSample.cssTransform).toContain('scale3d(');
    expect(initSample.progress).toBe(0.001); // round4 precision, not quantized to 0

    const maliciousGradients = [
      'url(https://evil.test/bg.png)',
      'expression(alert(1))',
      '@import "https://evil.test/x.css"',
      'linear-gradient(red, blue) } body { display: none',
      '<script>alert(1)</script>',
      'linear-gradient(90deg, var(--secret), #fff)',
    ];
    for (const bad of maliciousGradients) {
      stage.setState({ customGradient: bad });
      expect(stage.getState().customGradient).toBeNull();
    }

    stage.setState({ customGradient: 'conic-gradient(from 45deg, rgba(14, 165, 233, 0.9), #6366f1)' });
    expect(stage.sampleAt(0).backgroundCss).toBe(
      'conic-gradient(from 45deg, rgba(14, 165, 233, 0.9), #6366f1)'
    );
    stage.setState({ colorway: 'nonexistent-color' as any });
    expect(stage.sampleAt(0).framePalette.bezel).toBe('#18181b');
  });

  test('Regression (P0-8, P1-24): shell-worker.js >6 sequential animations update SAB slots, evict settled, use monotonic IDs, stabilize stiff springs, and no-op on 0ms dt', () => {
    const { scope: shellScope } = loadWorkerSandbox(SHELL_WORKER_PATH);
    const sab = new SharedArrayBuffer(WORKER_SAB_SLOTS.LENGTH * 8);
    const sabView = new Float64Array(sab);
    const seqView = new Int32Array(sab, 0, 2);

    shellScope.onmessage({ data: { type: 'init', sharedBuffer: sab } });

    const seenIds: string[] = [];
    for (let i = 1; i <= 9; i++) {
      const anim = shellScope.__OPENPEACH_SHELL_INTERNALS__.runtime.startAnimation({
        kind: 'timing',
        fromValue: i * 10,
        toValue: i * 10 + 10,
        durationMs: 100,
        easing: 'linear',
      });
      seenIds.push(anim.id);

      // Halfway through animation i, ANIM_VALUE_0 reflects live value (never stuck on anim 1..6)
      shellScope.onmessage({ data: { type: 'tick', dtMs: 50 } });
      expect(sabView[WORKER_SAB_SLOTS.ACTIVE_ANIMATIONS]).toBe(1);
      expect(sabView[WORKER_SAB_SLOTS.ANIM_VALUE_0]).toBeCloseTo(i * 10 + 5, 2);
      expect(sabView[WORKER_SAB_SLOTS.ANIM_VALUE_1]).toBe(0);
      // Seqlock counter is always even after a completed write
      expect(seqView[0]! & 1).toBe(0);
      expect(seqView[0]!).toBeGreaterThan(0);

      // Finish animation i -> settled & evicted, SAB slots cleared
      shellScope.onmessage({ data: { type: 'tick', dtMs: 50 } });
      expect(sabView[WORKER_SAB_SLOTS.ACTIVE_ANIMATIONS]).toBe(0);
      expect(sabView[WORKER_SAB_SLOTS.ANIM_VALUE_0]).toBe(0);
      expect(shellScope.__OPENPEACH_SHELL_INTERNALS__.runtime.getSnapshot().animations.length).toBe(0);
    }

    // Default IDs are strictly monotonic even after eviction
    expect(seenIds).toEqual([
      'anim-1',
      'anim-2',
      'anim-3',
      'anim-4',
      'anim-5',
      'anim-6',
      'anim-7',
      'anim-8',
      'anim-9',
    ]);

    // 0ms dt is a pure no-op on stepNativeAnimation and tick(0)
    const { stepNativeAnimation } = shellScope.__OPENPEACH_SHELL_INTERNALS__;
    const zeroDtSpring = {
      id: 'zero',
      kind: 'spring',
      fromValue: 0,
      toValue: 100,
      value: 0,
      velocity: 0,
      stiffness: 300,
      damping: 20,
      mass: 1,
      precision: 0.01,
      elapsedMs: 0,
      progress: 0,
      settled: false,
    };
    stepNativeAnimation(zeroDtSpring, 0);
    expect(zeroDtSpring.value).toBe(0);
    expect(zeroDtSpring.velocity).toBe(0);
    expect(zeroDtSpring.settled).toBe(false);

    // Very stiff spring at 20fps (dtMs = 50) substeps stably without Infinity/NaN explosion
    const stiffSpring = {
      id: 'stiff',
      kind: 'spring',
      fromValue: 0,
      toValue: 100,
      value: 0,
      velocity: 0,
      stiffness: 8000,
      damping: 40,
      mass: 0.25,
      precision: 0.01,
      elapsedMs: 0,
      progress: 0,
      settled: false,
    };
    for (let i = 0; i < 60; i++) {
      stepNativeAnimation(stiffSpring, 50);
      expect(Number.isFinite(stiffSpring.value)).toBe(true);
      expect(Number.isFinite(stiffSpring.velocity)).toBe(true);
    }
    expect(stiffSpring.value).toBeCloseTo(100, 1);
    expect(stiffSpring.settled).toBe(true);
  });

  test('Regression (P0-9, P1-24): compositor-worker.js bind_shell_port direct port handling, single-counted framesRendered, gestureWinner mapping, and worker-mode stats', () => {
    const events: Array<{ source: string; msg: any }> = [];
    const orchDirect = new WorkerOrchestrator({
      createWorker: (_url, role) => {
        if (role === 'tenant') return createScriptedMockWorker(TENANT_WORKER_PATH);
        if (role === 'shell') return createScriptedMockWorker(SHELL_WORKER_PATH);
        return createScriptedMockWorker(COMPOSITOR_WORKER_PATH);
      },
      createMessageChannel: createInProcessMessageChannel,
      compositorDirectPort: true,
      allowUnisolatedSabForTest: true,
      onEvent: (source, msg) => events.push({ source, msg }),
    });

    expect(
      events.some((e) => e.source === 'compositor' && e.msg.type === 'compositor_shell_bound' && e.msg.ok === true)
    ).toBe(true);

    const cid1 = orchDirect.commitScene({ type: 'View', id: 'direct-1' });
    const cid2 = orchDirect.commitScene({ type: 'View', id: 'direct-2' });
    expect(cid1).toBe(1);
    expect(cid2).toBe(2);
    expect(orchDirect.getDebugState().framesRendered).toBe(2);
    expect(orchDirect.readSharedState().lastCommitId).toBe(2);
    expect(orchDirect.getBackpressureStats().totalSent).toBe(2);

    // Seqlock odd guard: reader does not return torn values if writer seq is odd
    const sab = orchDirect.getSharedBuffer()!;
    const seqView = new Int32Array(sab, 0, 2);
    const f64 = new Float64Array(sab);
    const lastGood = orchDirect.readSharedState();
    Atomics.store(seqView, 0, (Atomics.load(seqView, 0) + 1) | 1); // simulate mid-write
    f64[WORKER_SAB_SLOTS.FRAME_NUMBER] = 999999;
    expect(orchDirect.readSharedState().frameNumber).toBe(lastGood.frameNumber);
    orchDirect.dispose();

    // Relay path (`shell_compositor_render`) with an active compositorWorker must NOT double-count framesRendered
    let shellRef: WorkerLike | null = null;
    const orchRelay = new WorkerOrchestrator({
      createWorker: (_url, role) => {
        if (role === 'tenant') return createScriptedMockWorker(TENANT_WORKER_PATH);
        if (role === 'shell') {
          shellRef = {
            onmessage: null,
            postMessage() {},
            terminate() {},
          };
          return shellRef;
        }
        const compMock: WorkerLike = {
          onmessage: null,
          postMessage(msg) {
            if (msg.type === 'render') {
              compMock.onmessage?.({ data: { type: 'render_done' } });
            }
          },
          terminate() {},
        };
        return compMock;
      },
      createMessageChannel: createInProcessMessageChannel,
      allowUnisolatedSabForTest: false,
    });

    // Simulate shell_compositor_render relay while compositorWorker is active
    shellRef!.onmessage?.({
      data: {
        type: 'shell_compositor_render',
        payload: { type: 'render', scene: { type: 'View' }, frameNumber: 1 },
      },
    });
    expect(orchRelay.getDebugState().framesRendered).toBe(1);

    // Simulate shell_state_sync with gestureWinner -> mapped to WORKER_GESTURE_CODE (edgeBack === 5)
    shellRef!.onmessage?.({
      data: {
        type: 'shell_state_sync',
        state: {
          frameNumber: 1,
          scrollOffsetY: 0,
          scrollVelocityY: 0,
          scrollSettled: true,
          keyboardVisible: false,
          keyboardHeight: 0,
          gestureWinner: 'edgeBack',
          activeAnimations: 0,
          lastCommitId: 1,
          timestampMs: 1234,
        },
      },
    });
    expect(orchRelay.readSharedState().gestureStateCode).toBe(5);
    orchRelay.dispose();

    // Relay path (`shell_compositor_render`) with NO compositorWorker attached still counts framesRendered once
    let shellOnlyRef: WorkerLike | null = null;
    const orchNoComp = new WorkerOrchestrator({
      createWorker: (_url, role) => {
        if (role === 'tenant') return createScriptedMockWorker(TENANT_WORKER_PATH);
        if (role === 'shell') {
          shellOnlyRef = {
            onmessage: null,
            postMessage() {},
            terminate() {},
          };
          return shellOnlyRef;
        }
        return null as unknown as WorkerLike;
      },
      createMessageChannel: createInProcessMessageChannel,
      allowUnisolatedSabForTest: false,
    });
    shellOnlyRef!.onmessage?.({
      data: {
        type: 'shell_compositor_render',
        payload: { type: 'render', scene: { type: 'View' }, frameNumber: 1 },
      },
    });
    expect(orchNoComp.getDebugState().framesRendered).toBe(1);
    orchNoComp.dispose();
  });

  test('Regression (P0-10, P1-23, P1-24): createInProcessMessageChannel FIFO drain, tenant pre-bind buffering & queue cap, and re-entrant FIFO preservation', async () => {
    // 1. createInProcessMessageChannel drains pre-handler queued messages in FIFO order on assignment
    const chan = createInProcessMessageChannel();
    chan.port1.postMessage('first');
    chan.port1.postMessage('second');
    chan.port1.postMessage('third');

    const received: string[] = [];
    chan.port2.onmessage = (ev) => {
      received.push(ev.data);
      // Re-entrant post during drain must append behind remaining queued items
      if (ev.data === 'first') {
        chan.port1.postMessage('fourth-reentrant');
      }
    };
    expect(received).toEqual(['first', 'second', 'third', 'fourth-reentrant']);
    chan.port1.close();

    // 2. tenant-worker.js buffers messages while shellPort === null and flushes FIFO on bind_shell_port
    const { scope: tenantScope } = loadWorkerSandbox(TENANT_WORKER_PATH);
    tenantScope.onmessage({ data: { type: 'init', threshold: 2, windowMs: 100, maxQueueSize: 3 } });

    tenantScope.onmessage({ data: { type: 'app_message', payload: { seq: 1 } } });
    tenantScope.onmessage({ data: { type: 'app_message', payload: { seq: 2 } } });
    tenantScope.onmessage({ data: { type: 'app_message', payload: { seq: 3 } } });
    // 4th exceeds maxQueueSize=3 -> droppedCount increments
    tenantScope.onmessage({ data: { type: 'app_message', payload: { seq: 4 } } });

    const preBindStats = tenantScope.__OPENPEACH_TENANT_INTERNALS__.runtime.getStats();
    expect(preBindStats.pendingCoalesced).toBe(3);
    expect(preBindStats.droppedCount).toBe(1);
    expect(preBindStats.windowCount).toBeLessThanOrEqual(3); // bounded to threshold + 1

    const boundChan = createInProcessMessageChannel();
    const shellGot: number[] = [];
    boundChan.port2.onmessage = (ev) => {
      const msg = ev.data;
      if (msg.type === 'tenant_batch') {
        for (const inner of msg.messages) {
          shellGot.push(inner.seq);
          // Re-entrant send during synchronous batch delivery must NOT overtake seq 2 & 3
          if (inner.seq === 1) {
            tenantScope.onmessage({ data: { type: 'app_message', payload: { seq: 99 } } });
          }
        }
      } else if (typeof msg.seq === 'number') {
        shellGot.push(msg.seq);
      }
    };

    tenantScope.onmessage({ data: { type: 'bind_shell_port' }, ports: [boundChan.port1] });
    expect(shellGot).toEqual([1, 2, 3, 99]);

    // 3. WorkerOrchestrator fallback mode preserves strict FIFO on re-entrant commitScene during batch delivery
    const deliveredSeqs: number[] = [];
    let reentrantTriggered = false;
    const orch = new WorkerOrchestrator({
      forceFallback: true,
      backpressureThreshold: 1,
      backpressureWindowMs: 1000,
      now: () => 5000,
      onCompositorRender: (payload) => {
        const seq = payload.scene.seq as number;
        deliveredSeqs.push(seq);
        if (seq === 2 && !reentrantTriggered) {
          reentrantTriggered = true;
          orch.commitScene({ type: 'View', seq: 4 });
        }
      },
    });

    orch.commitScene({ type: 'View', seq: 1 }); // immediate
    orch.commitScene({ type: 'View', seq: 2 }); // queued in batch [2, 3]
    orch.commitScene({ type: 'View', seq: 3 }); // queued in batch [2, 3]
    await Promise.resolve();

    // seq 4 triggered during seq 2 MUST NOT overtake seq 3
    expect(deliveredSeqs).toEqual([1, 2, 3, 4]);
    orch.dispose();
  });
});
