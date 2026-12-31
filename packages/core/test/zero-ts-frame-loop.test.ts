import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  NativeCompositorSession,
  NativeFrameLoopSession,
  OP_FLEX_FLAG,
  OP_GESTURE_STATE,
  OP_TOUCH_PHASE,
  isNativeFrameLoopAvailable,
} from '../src/compositor-ffi.ts';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

describe('Epic 4.3: C++20 Single Frame Loop Consolidation (Zero-TS Frame Path) & Native Hosts', () => {
  test('executes 240 frames of 120Hz scroll + sheet + keyboard + flexbox layout + hit-test entirely in C++ with 0 TS boundary calls and <8.33ms p99', () => {
    expect(isNativeFrameLoopAvailable()).toBe(true);

    const compositor = new NativeCompositorSession({
      width: 393,
      height: 852,
      scale: 1,
      backend: 'cpu',
    });
    const loop = new NativeFrameLoopSession({
      viewportWidth: 393,
      viewportHeight: 852,
      compositor,
    });

    try {
      // Root -> ScrollContainer -> 2 rows + Sheet overlay
      loop.setLayoutNodes([
        { nodeId: 1, parentId: 0, flags: OP_FLEX_FLAG.HIT_TESTABLE, width: 393, height: 852 },
        {
          nodeId: 2,
          parentId: 1,
          flags: OP_FLEX_FLAG.SCROLLABLE | OP_FLEX_FLAG.HIT_TESTABLE,
          width: 393,
          height: 2400,
          padding: 16,
          gap: 12,
        },
        { nodeId: 10, parentId: 2, flags: OP_FLEX_FLAG.HIT_TESTABLE, width: 361, height: 120 },
        { nodeId: 11, parentId: 2, flags: OP_FLEX_FLAG.HIT_TESTABLE, width: 361, height: 120 },
        {
          nodeId: 3,
          parentId: 1,
          flags: OP_FLEX_FLAG.SHEET | OP_FLEX_FLAG.HIT_TESTABLE,
          width: 393,
          height: 400,
        },
      ]);
      loop.setScrollBounds(2400, 852);
      loop.setSheetDetent(452);
      loop.setKeyboardVisible(true, 291);

      // Software keyboard input & backspace inside C++
      for (const ch of 'OpenPeach!') {
        loop.pushKey(ch.charCodeAt(0), false);
      }
      loop.pushKey(0, true); // backspace '!'

      // Flick scroll gesture (finger drags up -> scrolls content down with momentum)
      loop.pushTouch(OP_TOUCH_PHASE.BEGAN, 196, 620, 0);
      loop.pushTouch(OP_TOUCH_PHASE.MOVED, 196, 480, 16);
      loop.pushTouch(OP_TOUCH_PHASE.ENDED, 196, 360, 32);

      // Step 1 frame synchronously to drain input & start momentum/springs
      const first = loop.step(1, 32);
      expect(first.structSize).toBe(96);
      expect(first.tsBoundaryCalls).toBe(0);
      expect(first.presented).toBe(true);
      expect(first.gestureState).toBe(OP_GESTURE_STATE.MOMENTUM);
      expect(first.caretPos).toBe(9);
      expect(loop.getText()).toBe('OpenPeach');
      expect(first.scrollOffsetY).toBeGreaterThan(200);

      // Run 240 consecutive 120Hz frames completely inside C++ (`op_frame_loop_run_batch`)
      const summary = loop.runBatch(240, 32 + 1000 / 120, 1000 / 120);
      expect(summary.structSize).toBe(64);
      expect(summary.framesExecuted).toBe(240);
      expect(summary.tsBoundaryCallsTotal).toBe(0);
      // >= 99% of frames must fit inside 8.333 ms (120Hz budget)
      expect(summary.framesUnderBudget / summary.framesExecuted).toBeGreaterThanOrEqual(0.99);
      expect(summary.p99FrameUs).toBeLessThan(8333.34);

      // Verify scroll momentum advanced, sheet settled to detent 452, keyboard settled to 291
      expect(summary.finalScrollOffsetY).toBeGreaterThan(first.scrollOffsetY);
      expect(Math.abs(summary.finalSheetDetentY - 452)).toBeLessThan(1.0);
      expect(Math.abs(summary.finalKeyboardHeight - 291)).toBeLessThan(1.0);

      // Verify C++ presentation-layer hit-test reflects live sheet position (y=452..852)
      expect(loop.hitTest(196, 520)).toBe(3);

      // Verify computed C++ flexbox layout rects reflect live scroll & sheet offsets
      const rects = loop.getLayoutRects();
      const sheetRect = rects.find((r) => r.nodeId === 3);
      const scrollRect = rects.find((r) => r.nodeId === 2);
      expect(sheetRect).toBeDefined();
      expect(Math.abs(sheetRect!.y - 452)).toBeLessThan(1.0);
      expect(scrollRect!.y).toBeLessThan(-200);

      // Verify left-edge interactive back gesture recognition in C++
      loop.pushTouch(OP_TOUCH_PHASE.BEGAN, 10, 300, 3000);
      loop.pushTouch(OP_TOUCH_PHASE.MOVED, 120, 305, 3016);
      loop.pushTouch(OP_TOUCH_PHASE.ENDED, 140, 305, 3032);
      const edgeStep = loop.step(242, 3032);
      expect(edgeStep.tsBoundaryCalls).toBe(0);
      expect(edgeStep.gestureState).toBe(OP_GESTURE_STATE.EDGE_BACK);
      expect(edgeStep.edgeBackTriggered).toBe(true);
    } finally {
      loop.destroy();
      compositor.destroy();
    }
  });

  test('compiles and runs REAL native macOS (Metal/CVDisplayLink) and headless C++ host binaries with 0 TS boundary calls', () => {
    const tmpBuild = mkdtempSync(join(tmpdir(), 'openpeach-hosts-build-'));
    try {
      // 1. Build & run headless C++ host (cross-platform Linux/macOS Vulkan/CPU host)
      const linuxHostBuild = join(tmpBuild, 'linux');
      const cfgLinux = Bun.spawnSync([
        'cmake',
        '-S',
        join(REPO_ROOT, 'native/hosts/linux'),
        '-B',
        linuxHostBuild,
      ]);
      expect(cfgLinux.exitCode).toBe(0);
      const bldLinux = Bun.spawnSync(['cmake', '--build', linuxHostBuild]);
      expect(bldLinux.exitCode).toBe(0);

      const runLinux = Bun.spawnSync([
        join(linuxHostBuild, 'openpeach_linux_host'),
        '--frames',
        '120',
        '--verify-zero-ts',
      ]);
      expect(runLinux.exitCode).toBe(0);
      const linuxJson = JSON.parse(runLinux.stdout.toString('utf8').trim());
      expect(linuxJson.frames).toBe(120);
      expect(linuxJson.ts_boundary_calls).toBe(0);
      expect(linuxJson.under_budget).toBeGreaterThanOrEqual(119);
      expect(linuxJson.scroll_y).toBeGreaterThan(200);

      // 2. On macOS, compile & execute real ObjC++ Metal/CVDisplayLink host in headless trace mode
      if (process.platform === 'darwin') {
        const macHostBuild = join(tmpBuild, 'macos');
        const cfgMac = Bun.spawnSync([
          'cmake',
          '-S',
          join(REPO_ROOT, 'native/hosts/macos'),
          '-B',
          macHostBuild,
        ]);
        expect(cfgMac.exitCode).toBe(0);
        const bldMac = Bun.spawnSync(['cmake', '--build', macHostBuild]);
        expect(bldMac.exitCode).toBe(0);

        const runMac = Bun.spawnSync([
          join(macHostBuild, 'openpeach_mac_host'),
          '--headless-frames',
          '120',
        ]);
        expect(runMac.exitCode).toBe(0);
        const macJson = JSON.parse(runMac.stdout.toString('utf8').trim());
        expect(macJson.host).toBe('macos');
        expect(macJson.frames).toBe(120);
        expect(macJson.ts_boundary_calls).toBe(0);
        expect(macJson.under_budget).toBeGreaterThanOrEqual(119);
      }

      // 3. Validate iOS AOT host project files exist and wire CADisplayLink + op_frame_loop_step
      const iosHostSwift = join(REPO_ROOT, 'native/hosts/ios/OpenPeachIOSHost.swift');
      const iosPlist = join(REPO_ROOT, 'native/hosts/ios/Info.plist');
      const iosProj = join(REPO_ROOT, 'native/hosts/ios/project.yml');
      expect(existsSync(iosHostSwift)).toBe(true);
      expect(existsSync(iosPlist)).toBe(true);
      expect(existsSync(iosProj)).toBe(true);
      const swiftSrc = readFileSync(iosHostSwift, 'utf8');
      expect(swiftSrc).toContain('CADisplayLink');
      expect(swiftSrc).toContain('op_frame_loop_step');
      expect(readFileSync(iosPlist, 'utf8')).toContain('CADisableMinimumFrameDurationOnPhone');
    } finally {
      rmSync(tmpBuild, { recursive: true, force: true });
    }
  });
});
