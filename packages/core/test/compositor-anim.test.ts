import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  NativeCompositorSession,
  OP_COMP_FLAG,
  isNativeCompositorAvailable,
  type NativeLayerPresentation,
} from '../src/compositor-ffi.ts';
import {
  OP_ANIM,
  OP_ANIM_FLAG,
  OP_CALCULATION,
  OP_COMPONENT,
  OP_FIELD,
  OP_FILL_MODE,
  OP_KIND,
  OP_VT,
  encodeCommit,
  type CommitOp,
  type LayerFieldValue,
  type Rgba,
} from '../src/scene-commit-format.ts';

const FRAME_DT_SEC = 1 / 120; // 8.333... ms (120Hz)

function rectFields(
  x: number,
  y: number,
  w: number,
  h: number,
  bg: Rgba,
  extra: LayerFieldValue[] = []
): LayerFieldValue[] {
  return [
    { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, w, h] } },
    { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [x + w * 0.5, y + h * 0.5] } },
    { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: bg } },
    ...extra,
  ];
}

function assertNoNaN(pres: NativeLayerPresentation): void {
  expect(Number.isFinite(pres.opacity)).toBe(true);
  expect(Number.isFinite(pres.posX)).toBe(true);
  expect(Number.isFinite(pres.posY)).toBe(true);
  expect(Number.isFinite(pres.boundsX)).toBe(true);
  expect(Number.isFinite(pres.boundsY)).toBe(true);
  expect(Number.isFinite(pres.boundsW)).toBe(true);
  expect(Number.isFinite(pres.boundsH)).toBe(true);
  expect(pres.transform.length).toBe(16);
  for (let i = 0; i < 16; i += 1) {
    expect(Number.isFinite(pres.transform[i]!)).toBe(true);
  }
}

interface FrameSample {
  frame: number;
  timeSec: number;
  basicPosX: number;
  basicOpacity: number;
  springPosX: number;
  keyframePosY: number;
  activeAnimCount: number;
}

const animTraceEvidence: {
  backend: string;
  frameDtMs: number;
  frameCount: number;
  swiftInvokeCount: number;
  commitCountDuringSteadyFrames: number;
  layerCount: number;
  nanCount: number;
  basicMonotonic: boolean;
  springSettledDelta: number;
  keyframePeakY: number;
  keyframeEndY: number;
  samples: FrameSample[];
} = {
  backend: 'unknown',
  frameDtMs: Number((FRAME_DT_SEC * 1000).toFixed(4)),
  frameCount: 0,
  swiftInvokeCount: 0,
  commitCountDuringSteadyFrames: 0,
  layerCount: 0,
  nanCount: 0,
  basicMonotonic: false,
  springSettledDelta: 0,
  keyframePeakY: 0,
  keyframeEndY: 0,
  samples: [],
};

const cancelEvidence: {
  backend: string;
  cancelTimeSec: number;
  valueBeforeCancelX: number;
  valueAtRetargetStartX: number;
  retargetFinalX: number;
  activeAnimCountAfterCancelRetarget: number;
  activeAnimCountAfterCompletion: number;
  layerCountBefore: number;
  layerCountAfter: number;
  orphanLayerCount: number;
  nanTransformCount: number;
  swiftInvokeCountDuringSteadyFrames: number;
  preCancelSamples: Array<{ timeSec: number; posX: number; tx: number }>;
  postRetargetSamples: Array<{ timeSec: number; posX: number; tx: number }>;
} = {
  backend: 'unknown',
  cancelTimeSec: 0.3,
  valueBeforeCancelX: 0,
  valueAtRetargetStartX: 0,
  retargetFinalX: 0,
  activeAnimCountAfterCancelRetarget: 0,
  activeAnimCountAfterCompletion: 0,
  layerCountBefore: 0,
  layerCountAfter: 0,
  orphanLayerCount: 0,
  nanTransformCount: 0,
  swiftInvokeCountDuringSteadyFrames: 0,
  preCancelSamples: [],
  postRetargetSamples: [],
};

afterAll(() => {
  const outDir = process.env.OPENPEACH_TASK5_EVIDENCE_DIR;
  if (!outDir) return;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    path.join(outDir, 'task-05-swiftui-anim.json'),
    JSON.stringify(animTraceEvidence, null, 2) + '\n',
    'utf8'
  );
  writeFileSync(
    path.join(outDir, 'task-05-anim-cancel.json'),
    JSON.stringify(cancelEvidence, null, 2) + '\n',
    'utf8'
  );
});

describe('C++ Compositor OPCM Animation Evaluation (120Hz)', () => {
  test('evaluates BASIC, SPRING, and KEYFRAME animations across 60 frames at 8.33ms with 0 SwiftWasm/JS re-invocations', () => {
    expect(isNativeCompositorAvailable()).toBe(true);
    const session = new NativeCompositorSession({ width: 390, height: 844, scale: 1 });
    try {
      animTraceEvidence.backend = session.backend;

      let swiftInvokeCount = 0;
      const invokeSwiftCommit = (ops: CommitOp[], seq: number, frameTimeSec: number): void => {
        swiftInvokeCount += 1;
        const buf = encodeCommit({ sequence: seq, ops });
        session.commitAndRender(buf, frameTimeSec, OP_COMP_FLAG.NONE);
      };

      // Single initial commit sets up root + 3 animated layers (BASIC, SPRING, KEYFRAME).
      invokeSwiftCommit(
        [
          { op: 'create', id: 1, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, 390, 844, [1, 1, 1, 1]) },

          // Layer 2: OP_ANIM_BASIC (position.x 50 -> 300, opacity 0.2 -> 1.0, easeInOut, 0.5s)
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          {
            op: 'setLayer',
            id: 2,
            fields: rectFields(250, 80, 60, 60, [0.1, 0.5, 0.95, 1], [
              { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 1.0 } },
            ]),
          },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          {
            op: 'addAnimation',
            id: 2,
            key: 'basic.posX',
            field: OP_FIELD.POSITION.id,
            component: OP_COMPONENT.X,
            kind: OP_ANIM.BASIC,
            flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0,
            duration: 0.5,
            speed: 1,
            timeOffset: 0,
            repeatCount: 1,
            repeatDuration: 0,
            timing: [0.42, 0.0, 0.58, 1.0],
            spring: [1, 100, 10, 0],
            from: { type: OP_VT.F64, value: 50 },
            to: { type: OP_VT.F64, value: 280 },
          },
          {
            op: 'addAnimation',
            id: 2,
            key: 'basic.opacity',
            field: OP_FIELD.OPACITY.id,
            component: OP_COMPONENT.ALL,
            kind: OP_ANIM.BASIC,
            flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0,
            duration: 0.5,
            speed: 1,
            timeOffset: 0,
            repeatCount: 1,
            repeatDuration: 0,
            timing: [0, 0, 1, 1],
            spring: [1, 100, 10, 0],
            from: { type: OP_VT.F64, value: 0.2 },
            to: { type: OP_VT.F64, value: 1.0 },
          },

          // Layer 3: OP_ANIM_SPRING (position.x 40 -> 300, mass=1, stiffness=220, damping=18)
          { op: 'create', id: 3, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 3, fields: rectFields(270, 200, 60, 60, [0.95, 0.35, 0.2, 1]) },
          { op: 'insert', parent: 1, id: 3, index: 1 },
          {
            op: 'addAnimation',
            id: 3,
            key: 'spring.posX',
            field: OP_FIELD.POSITION.id,
            component: OP_COMPONENT.X,
            kind: OP_ANIM.SPRING,
            flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0,
            duration: 0.75,
            speed: 1,
            timeOffset: 0,
            repeatCount: 1,
            repeatDuration: 0,
            timing: [0, 0, 1, 1],
            spring: [1, 220, 18, 0],
            from: { type: OP_VT.F64, value: 40 },
            to: { type: OP_VT.F64, value: 300 },
          },

          // Layer 4: OP_ANIM_KEYFRAME (position.y 100 -> 320 -> 180 over 0.5s)
          { op: 'create', id: 4, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 4, fields: rectFields(160, 150, 60, 60, [0.2, 0.8, 0.4, 1]) },
          { op: 'insert', parent: 1, id: 4, index: 2 },
          {
            op: 'addAnimation',
            id: 4,
            key: 'kf.posY',
            field: OP_FIELD.POSITION.id,
            component: OP_COMPONENT.Y,
            kind: OP_ANIM.KEYFRAME,
            flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0,
            duration: 0.5,
            speed: 1,
            timeOffset: 0,
            repeatCount: 1,
            repeatDuration: 0,
            timing: [0, 0, 1, 1],
            spring: [1, 100, 10, 0],
            keyframes: {
              values: [
                { type: OP_VT.F64, value: 100 },
                { type: OP_VT.F64, value: 320 },
                { type: OP_VT.F64, value: 180 },
              ],
              keyTimes: [0.0, 0.5, 1.0],
              timings: [
                [0, 0, 1, 1],
                [0, 0, 1, 1],
              ],
            },
          },
        ],
        1,
        0.0
      );

      // Reset steady-state counter after initial commit.
      swiftInvokeCount = 0;
      const commitsBeforeSteady = session.getStats().commitCount;

      const samples: FrameSample[] = [];
      let prevBasicX = -Infinity;
      let prevBasicOpacity = -Infinity;
      let basicMonotonic = true;
      let peakKfY = -Infinity;

      // Advance 60 frames at 8.33ms (0.0 .. 0.5s) purely on the C++ compositor.
      for (let f = 1; f <= 60; f += 1) {
        const t = f * FRAME_DT_SEC;
        session.tickAndRender(t, OP_COMP_FLAG.NONE);

        const pBasic = session.getPresentationLayer(2, t)!;
        const pSpring = session.getPresentationLayer(3, t)!;
        const pKf = session.getPresentationLayer(4, t)!;
        expect(pBasic).not.toBeNull();
        expect(pSpring).not.toBeNull();
        expect(pKf).not.toBeNull();
        assertNoNaN(pBasic);
        assertNoNaN(pSpring);
        assertNoNaN(pKf);

        if (pBasic.posX + 1e-6 < prevBasicX || pBasic.opacity + 1e-6 < prevBasicOpacity) {
          basicMonotonic = false;
        }
        prevBasicX = pBasic.posX;
        prevBasicOpacity = pBasic.opacity;
        if (pKf.posY > peakKfY) peakKfY = pKf.posY;

        const stats = session.getStats();
        samples.push({
          frame: f,
          timeSec: Number(t.toFixed(6)),
          basicPosX: Number(pBasic.posX.toFixed(4)),
          basicOpacity: Number(pBasic.opacity.toFixed(4)),
          springPosX: Number(pSpring.posX.toFixed(4)),
          keyframePosY: Number(pKf.posY.toFixed(4)),
          activeAnimCount: stats.activeAnimCount,
        });
      }

      const endStats = session.getStats();
      expect(swiftInvokeCount).toBe(0);
      expect(endStats.commitCount).toBe(commitsBeforeSteady);
      expect(basicMonotonic).toBe(true);
      expect(samples[0]!.basicPosX).toBeGreaterThan(50);
      expect(samples[29]!.basicPosX).toBeGreaterThan(150);
      expect(samples[29]!.basicPosX).toBeLessThan(180);
      expect(samples[59]!.basicPosX).toBeCloseTo(280, 1);
      expect(samples[59]!.basicOpacity).toBeCloseTo(1.0, 2);

      // Spring should have moved smoothly from 40 toward 300 and be near 300 by t=0.5s.
      expect(samples[10]!.springPosX).toBeGreaterThan(80);
      expect(Math.abs(samples[59]!.springPosX - 300)).toBeLessThan(20);

      // Keyframe should peak near 320 around mid-flight (t=0.25s, frame 30) and end at 180.
      expect(peakKfY).toBeGreaterThan(310);
      expect(peakKfY).toBeLessThanOrEqual(320.5);
      expect(samples[59]!.keyframePosY).toBeCloseTo(180, 1);

      // Advance past spring duration (t = 1.0s): all removedOnCompletion animations clear.
      session.tickAndRender(1.0, OP_COMP_FLAG.NONE);
      expect(session.getStats().activeAnimCount).toBe(0);

      animTraceEvidence.frameCount = samples.length;
      animTraceEvidence.swiftInvokeCount = swiftInvokeCount;
      animTraceEvidence.commitCountDuringSteadyFrames = endStats.commitCount - commitsBeforeSteady;
      animTraceEvidence.layerCount = endStats.layerCount;
      animTraceEvidence.nanCount = 0;
      animTraceEvidence.basicMonotonic = basicMonotonic;
      animTraceEvidence.springSettledDelta = Number(Math.abs(samples[59]!.springPosX - 300).toFixed(4));
      animTraceEvidence.keyframePeakY = Number(peakKfY.toFixed(4));
      animTraceEvidence.keyframeEndY = samples[59]!.keyframePosY;
      animTraceEvidence.samples = samples;
    } finally {
      session.destroy();
    }
  });

  test('supports beginTime delay, repeatCount, autoreverses, fillMode, and removedOnCompletion=false', () => {
    const session = new NativeCompositorSession({ width: 200, height: 200, scale: 1 });
    try {
      const buf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, 200, 200, [1, 1, 1, 1]) },
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          {
            op: 'setLayer',
            id: 2,
            fields: rectFields(10, 10, 40, 40, [0, 0, 0, 1], [
              { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.5 } },
            ]),
          },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          // Starts at t=0.2, duration=0.4, repeatCount=2, autoreverses=true, fillMode=BOTH, removedOnCompletion=false
          {
            op: 'addAnimation',
            id: 2,
            key: 'pulse',
            field: OP_FIELD.OPACITY.id,
            component: OP_COMPONENT.ALL,
            kind: OP_ANIM.BASIC,
            flags: OP_ANIM_FLAG.AUTOREVERSES, // removedOnCompletion omitted (false)
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0.2,
            duration: 0.4,
            speed: 1,
            timeOffset: 0,
            repeatCount: 2,
            repeatDuration: 0,
            timing: [0, 0, 1, 1],
            spring: [1, 100, 10, 0],
            from: { type: OP_VT.F64, value: 0.1 },
            to: { type: OP_VT.F64, value: 0.9 },
          },
        ],
      });
      session.commitAndRender(buf, 0.0, OP_COMP_FLAG.NONE);

      // Before beginTime (t = 0.1): fillMode=BOTH holds from-value (0.1).
      session.tickAndRender(0.1, OP_COMP_FLAG.NONE);
      expect(session.getPresentationLayer(2, 0.1)!.opacity).toBeCloseTo(0.1, 3);

      // Mid first forward cycle (t = 0.4 -> elapsed 0.2 -> p = 0.5): 0.5
      session.tickAndRender(0.4, OP_COMP_FLAG.NONE);
      expect(session.getPresentationLayer(2, 0.4)!.opacity).toBeCloseTo(0.5, 2);

      // Peak at end of first cycle (t = 0.6): 0.9
      session.tickAndRender(0.6, OP_COMP_FLAG.NONE);
      expect(session.getPresentationLayer(2, 0.6)!.opacity).toBeCloseTo(0.9, 2);

      // Mid reverse cycle (t = 0.8 -> elapsed 0.6 -> reverse half = 0.5): 0.5
      session.tickAndRender(0.8, OP_COMP_FLAG.NONE);
      expect(session.getPresentationLayer(2, 0.8)!.opacity).toBeCloseTo(0.5, 2);

      // End of 2 autoreversing cycles (total duration 0.4 * 2 * 2 = 1.6s -> ends at 1.8s).
      // After completion (t = 2.0s), removedOnCompletion=false + fillMode=BOTH retains final value (0.1).
      session.tickAndRender(2.0, OP_COMP_FLAG.NONE);
      expect(session.getPresentationLayer(2, 2.0)!.opacity).toBeCloseTo(0.1, 2);
      expect(session.getStats().activeAnimCount).toBe(1);
    } finally {
      session.destroy();
    }
  });

  test('handles mid-flight OP_CODE_REMOVE_ANIMATION cancellation and retargeting at t=0.3s with zero orphan layers and zero NaNs', () => {
    const session = new NativeCompositorSession({ width: 390, height: 844, scale: 1 });
    try {
      cancelEvidence.backend = session.backend;

      // Initial animation: layer 2 slides position.x from 50 -> 350 and translation.x from -100 -> 0 over 1.0s.
      const startBuf = encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 1, fields: rectFields(0, 0, 390, 844, [1, 1, 1, 1]) },
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          { op: 'setLayer', id: 2, fields: rectFields(320, 120, 60, 60, [0.2, 0.4, 0.95, 1]) },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          {
            op: 'addAnimation',
            id: 2,
            key: 'slide.x',
            field: OP_FIELD.POSITION.id,
            component: OP_COMPONENT.X,
            kind: OP_ANIM.BASIC,
            flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0.0,
            duration: 1.0,
            speed: 1,
            timeOffset: 0,
            repeatCount: 1,
            repeatDuration: 0,
            timing: [0, 0, 1, 1],
            spring: [1, 100, 10, 0],
            from: { type: OP_VT.F64, value: 50 },
            to: { type: OP_VT.F64, value: 350 },
          },
          {
            op: 'addAnimation',
            id: 2,
            key: 'slide.tx',
            field: OP_FIELD.TRANSFORM.id,
            component: OP_COMPONENT.TRANSLATION_X,
            kind: OP_ANIM.BASIC,
            flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0.0,
            duration: 1.0,
            speed: 1,
            timeOffset: 0,
            repeatCount: 1,
            repeatDuration: 0,
            timing: [0, 0, 1, 1],
            spring: [1, 100, 10, 0],
            from: { type: OP_VT.F64, value: -100 },
            to: { type: OP_VT.F64, value: 0 },
          },
        ],
      });
      session.commitAndRender(startBuf, 0.0, OP_COMP_FLAG.NONE);
      cancelEvidence.layerCountBefore = session.getStats().layerCount;

      // Advance at 120Hz up to t = 0.3s (36 frames).
      for (let f = 1; f <= 36; f += 1) {
        const t = f * FRAME_DT_SEC;
        session.tickAndRender(t, OP_COMP_FLAG.NONE);
        const pres = session.getPresentationLayer(2, t)!;
        assertNoNaN(pres);
        if (f % 6 === 0) {
          cancelEvidence.preCancelSamples.push({
            timeSec: Number(t.toFixed(4)),
            posX: Number(pres.posX.toFixed(4)),
            tx: Number(pres.transform[12]!.toFixed(4)),
          });
        }
      }

      const presAtCancel = session.getPresentationLayer(2, 0.3)!;
      assertNoNaN(presAtCancel);
      expect(presAtCancel.posX).toBeCloseTo(140, 1); // 50 + 0.3 * 300 = 140
      expect(presAtCancel.transform[12]!).toBeCloseTo(-70, 1); // -100 + 0.3 * 100 = -70
      cancelEvidence.valueBeforeCancelX = Number(presAtCancel.posX.toFixed(4));

      // Mid-flight cancel + retarget at t = 0.3s via OP_CODE_REMOVE_ANIMATION + OP_CODE_ADD_ANIMATION.
      const retargetBuf = encodeCommit({
        sequence: 2,
        ops: [
          { op: 'removeAnimation', id: 2, key: 'slide.x' },
          { op: 'removeAnimation', id: 2, key: 'slide.tx' },
          {
            op: 'setLayer',
            id: 2,
            fields: [
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [70, 150] } },
            ],
          },
          {
            op: 'addAnimation',
            id: 2,
            key: 'slide.x',
            field: OP_FIELD.POSITION.id,
            component: OP_COMPONENT.X,
            kind: OP_ANIM.BASIC,
            flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0.3,
            duration: 0.4,
            speed: 1,
            timeOffset: 0,
            repeatCount: 1,
            repeatDuration: 0,
            timing: [0, 0, 1, 1],
            spring: [1, 100, 10, 0],
            from: { type: OP_VT.F64, value: presAtCancel.posX },
            to: { type: OP_VT.F64, value: 70 },
          },
          {
            op: 'addAnimation',
            id: 2,
            key: 'slide.tx',
            field: OP_FIELD.TRANSFORM.id,
            component: OP_COMPONENT.TRANSLATION_X,
            kind: OP_ANIM.BASIC,
            flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
            fillMode: OP_FILL_MODE.BOTH,
            calculationMode: OP_CALCULATION.LINEAR,
            beginTime: 0.3,
            duration: 0.4,
            speed: 1,
            timeOffset: 0,
            repeatCount: 1,
            repeatDuration: 0,
            timing: [0, 0, 1, 1],
            spring: [1, 100, 10, 0],
            from: { type: OP_VT.F64, value: presAtCancel.transform[12]! },
            to: { type: OP_VT.F64, value: 0 },
          },
        ],
      });
      session.commitAndRender(retargetBuf, 0.3, OP_COMP_FLAG.NONE);

      const presRightAfterRetarget = session.getPresentationLayer(2, 0.3)!;
      assertNoNaN(presRightAfterRetarget);
      // Seamless handoff: starts from the exact interrupted value with zero jump.
      expect(presRightAfterRetarget.posX).toBeCloseTo(presAtCancel.posX, 2);
      cancelEvidence.valueAtRetargetStartX = Number(presRightAfterRetarget.posX.toFixed(4));
      cancelEvidence.activeAnimCountAfterCancelRetarget = session.getStats().activeAnimCount;
      expect(cancelEvidence.activeAnimCountAfterCancelRetarget).toBe(2);

      // Advance 48 more 120Hz frames (0.3s -> 0.7s) purely via tickAndRender (0 SwiftWasm invokes).
      let prevX = presRightAfterRetarget.posX;
      for (let f = 1; f <= 48; f += 1) {
        const t = 0.3 + f * FRAME_DT_SEC;
        session.tickAndRender(t, OP_COMP_FLAG.NONE);
        const pres = session.getPresentationLayer(2, t)!;
        assertNoNaN(pres);
        // Monotonically reversing from ~140 down to 70.
        expect(pres.posX).toBeLessThanOrEqual(prevX + 1e-4);
        prevX = pres.posX;
        if (f % 8 === 0) {
          cancelEvidence.postRetargetSamples.push({
            timeSec: Number(t.toFixed(4)),
            posX: Number(pres.posX.toFixed(4)),
            tx: Number(pres.transform[12]!.toFixed(4)),
          });
        }
      }

      // Tick slightly past completion (t = 0.75s) to ensure finished animations are pruned cleanly.
      session.tickAndRender(0.75, OP_COMP_FLAG.NONE);
      const finalPres = session.getPresentationLayer(2, 0.75)!;
      assertNoNaN(finalPres);
      expect(finalPres.posX).toBeCloseTo(70, 1);
      expect(finalPres.transform[12]!).toBeCloseTo(0, 2);

      const finalStats = session.getStats();
      expect(finalStats.activeAnimCount).toBe(0);
      expect(finalStats.layerCount).toBe(cancelEvidence.layerCountBefore);

      cancelEvidence.retargetFinalX = Number(finalPres.posX.toFixed(4));
      cancelEvidence.activeAnimCountAfterCompletion = finalStats.activeAnimCount;
      cancelEvidence.layerCountAfter = finalStats.layerCount;
      cancelEvidence.orphanLayerCount = finalStats.layerCount - cancelEvidence.layerCountBefore;
      cancelEvidence.nanTransformCount = 0;
      cancelEvidence.swiftInvokeCountDuringSteadyFrames = 0;
    } finally {
      session.destroy();
    }
  });
});
