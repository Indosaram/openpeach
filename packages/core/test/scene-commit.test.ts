import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CommitApplyError,
  SceneCommitApplier,
  animationDescriptor,
  cssFontWeight,
  cubicBezierEase,
  springProgress,
} from '../src/scene-commit.ts';
import {
  CommitFormatError,
  OP_ANIM,
  OP_ANIM_FLAG,
  OP_CALCULATION,
  OP_CODE,
  OP_COMMIT,
  OP_COMPONENT,
  OP_CONTENT,
  OP_CORNER,
  OP_CORNER_CURVE,
  OP_FIELD,
  OP_FILL_MODE,
  OP_FILL_RULE,
  OP_GRAVITY,
  OP_IMAGE_RENDERING,
  OP_KIND,
  OP_LINE_BREAK,
  OP_LINE_CAP,
  OP_LINE_JOIN,
  OP_PATH,
  OP_STATUS,
  OP_TEXT_ALIGN,
  OP_VT,
  decodeCommit,
  encodeCommit,
  encodeCommitPath,
  type Commit,
  type CommitAnimation,
  type CommitOp,
  type CommitShape,
} from '../src/scene-commit-format.ts';
import { computeLayout, VECTOR_PATH_VERB } from '../src/scene.ts';
import { encodeRgbaToPng, renderSceneWithSkia } from '../src/skia-renderer.ts';

const fixtureDir = path.join(import.meta.dir, 'fixtures/scene-commit');

interface GoldenFixture {
  name: string;
  byteLength: number;
  commit: Commit;
  hex: string[];
}

function loadGoldenFixtures(): GoldenFixture[] {
  return readdirSync(fixtureDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(fixtureDir, f), 'utf8')) as GoldenFixture);
}

function makeAnimation(overrides: Partial<CommitAnimation> & { id: number; key: string; field: number }): CommitAnimation {
  return {
    op: 'addAnimation',
    component: OP_COMPONENT.ALL,
    kind: OP_ANIM.BASIC,
    flags: OP_ANIM_FLAG.REMOVED_ON_COMPLETION,
    fillMode: OP_FILL_MODE.REMOVED,
    calculationMode: OP_CALCULATION.LINEAR,
    beginTime: 0,
    duration: 1,
    speed: 1,
    timeOffset: 0,
    repeatCount: 1,
    repeatDuration: 0,
    timing: [0, 0, 1, 1],
    spring: [1, 100, 10, 0],
    ...overrides,
  };
}

async function makeSolidPng(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255
): Promise<Uint8Array> {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return encodeRgbaToPng(rgba, width, height);
}

function pixelAt(rgba: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!, rgba[idx + 3]!];
}

describe('SceneCommitApplier — op round-trip', () => {
  test('CREATE, INSERT, REMOVE, DESTROY manage layer lifecycle and reject invalid operations', () => {
    const applier = new SceneCommitApplier();
    const bytes = encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        { op: 'create', id: 3, kind: OP_KIND.LAYER },
        { op: 'insert', parent: 1, id: 2, index: 0 },
        { op: 'insert', parent: 1, id: 3, index: 0 },
      ],
    });
    expect(applier.applyBytes(bytes)).toBe(1);
    expect(applier.sequence).toBe(1);
    expect(applier.layerCount).toBe(3);
    expect(applier.rootId()).toBe(1);
    expect(applier.childrenOf(1)).toEqual([3, 2]);
    expect(applier.parentOf(2)).toBe(1);
    expect(applier.parentOf(1)).toBeNull();

    // Reparenting detaches from old parent and clamps index past end
    applier.applyBytes(
      encodeCommit({
        sequence: 2,
        ops: [
          { op: 'insert', parent: 2, id: 3, index: 99 },
          { op: 'remove', id: 3 },
        ],
      })
    );
    expect(applier.childrenOf(1)).toEqual([2]);
    expect(applier.childrenOf(2)).toEqual([]);
    expect(applier.parentOf(3)).toBeNull();

    // Cycle detection
    expect(() =>
      applier.applyBytes(
        encodeCommit({
          sequence: 3,
          ops: [{ op: 'insert', parent: 2, id: 1, index: 0 }],
        })
      )
    ).toThrow(CommitApplyError);

    // Duplicate create & unknown kind
    expect(() => applier.applyOp({ op: 'create', id: 1, kind: OP_KIND.LAYER })).toThrow(CommitApplyError);
    expect(() => applier.applyOp({ op: 'create', id: 99, kind: 0 })).toThrow(CommitApplyError);

    // Destroy detaches children and removes layer
    applier.applyBytes(
      encodeCommit({
        sequence: 4,
        ops: [
          { op: 'insert', parent: 2, id: 3, index: 0 },
          { op: 'destroy', id: 2 },
        ],
      })
    );
    expect(applier.has(2)).toBe(false);
    expect(applier.has(3)).toBe(true);
    expect(applier.parentOf(3)).toBeNull();
    expect(applier.childrenOf(1)).toEqual([]);
  });

  test('SET_LAYER round-trips all layer fields into model values and NodeStyle', () => {
    const applier = new SceneCommitApplier();
    const shadowPathBytes = encodeCommitPath([
      { verb: OP_PATH.MOVE, points: [[10, 20]] },
      { verb: OP_PATH.LINE, points: [[110, 20]] },
      { verb: OP_PATH.LINE, points: [[110, 70]] },
      { verb: OP_PATH.CLOSE, points: [] },
    ]);
    // 2D affine: rotate 90 deg clockwise, scaleX=2, scaleY=3, translate (15, -5)
    const cos = Math.cos(Math.PI / 2);
    const sin = Math.sin(Math.PI / 2);
    const affine3d = [
      2 * cos, 2 * sin, 0, 0,
      -3 * sin, 3 * cos, 0, 0,
      0, 0, 1, 0,
      15, -5, 0, 1,
    ];
    // Non-affine 3D perspective sublayerTransform
    const perspective = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, -1 / 500,
      0, 0, 0, 1,
    ];

    applier.applyBytes(
      encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          { op: 'create', id: 3, kind: OP_KIND.LAYER },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          {
            op: 'setLayer',
            id: 1,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [10, 20, 300, 400] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [150, 200] } },
              { field: OP_FIELD.SUBLAYER_TRANSFORM.id, value: { type: OP_VT.TRANSFORM3D, value: perspective } },
            ],
          },
          {
            op: 'setLayer',
            id: 3,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 50, 50] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [25, 25] } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 0, 0, 1] } },
            ],
          },
          {
            op: 'setLayer',
            id: 2,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [10, 20, 100, 50] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [70, 60] } },
              { field: OP_FIELD.ANCHOR_POINT.id, value: { type: OP_VT.VEC2, value: [0.25, 0.5] } },
              { field: OP_FIELD.Z_POSITION.id, value: { type: OP_VT.F64, value: 4.5 } },
              { field: OP_FIELD.TRANSFORM.id, value: { type: OP_VT.TRANSFORM3D, value: affine3d } },
              { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.75 } },
              { field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 1 } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [1, 0.5, 0, 0.8] } },
              { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 12 } },
              { field: OP_FIELD.CORNER_CURVE.id, value: { type: OP_VT.U32, value: OP_CORNER_CURVE.CONTINUOUS } },
              {
                field: OP_FIELD.MASKED_CORNERS.id,
                value: { type: OP_VT.U32, value: OP_CORNER.MIN_X_MIN_Y | OP_CORNER.MAX_X_MIN_Y },
              },
              { field: OP_FIELD.BORDER_WIDTH.id, value: { type: OP_VT.F64, value: 2 } },
              { field: OP_FIELD.BORDER_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 0, 1, 1] } },
              { field: OP_FIELD.MASKS_TO_BOUNDS.id, value: { type: OP_VT.U32, value: 1 } },
              { field: OP_FIELD.SHADOW_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 0, 0, 1] } },
              { field: OP_FIELD.SHADOW_OPACITY.id, value: { type: OP_VT.F64, value: 0.5 } },
              { field: OP_FIELD.SHADOW_RADIUS.id, value: { type: OP_VT.F64, value: 8 } },
              { field: OP_FIELD.SHADOW_OFFSET.id, value: { type: OP_VT.VEC2, value: [2, 4] } },
              { field: OP_FIELD.SHADOW_PATH.id, value: { type: OP_VT.BYTES, value: shadowPathBytes } },
              { field: OP_FIELD.MASK_LAYER.id, value: { type: OP_VT.U32, value: 3 } },
              { field: OP_FIELD.IS_DOUBLE_SIDED.id, value: { type: OP_VT.U32, value: 0 } },
            ],
          },
        ],
      })
    );

    const root = applier.toSceneInput()!;
    expect(root.style?.sublayerTransform).toEqual(perspective);
    const child = root.children![0]!;
    // left = position.x - anchorX * width - parentBoundsOrigin.x = 70 - 25 - 10 = 35
    // top  = position.y - anchorY * height - parentBoundsOrigin.y = 60 - 25 - 20 = 15
    expect(child.style?.left).toBeCloseTo(35, 6);
    expect(child.style?.top).toBeCloseTo(15, 6);
    expect(child.style?.width).toBe(100);
    expect(child.style?.height).toBe(50);
    expect(child.style?.zIndex).toBe(4.5);
    expect(child.style?.opacity).toBe(0.75);
    expect(child.style?.hidden).toBe(true);
    expect(child.style?.doubleSided).toBe(false);
    expect(child.style?.borderRadius).toBe(12);
    expect(child.style?.cornerCurve).toBe('continuous');
    expect(child.style?.maskedCorners).toBe(3);
    expect(child.style?.borderWidth).toBe(2);
    expect(child.style?.borderOverSublayers).toBe(true);
    expect(child.style?.overflow).toBe('hidden');
    expect(child.style?.shadowRadius).toBe(8);
    expect(child.style?.shadowOffsetX).toBe(2);
    expect(child.style?.shadowOffsetY).toBe(4);
    // shadowPath shifted by layer's bounds origin (10, 20)
    expect(child.style?.shadowPath).toBe('M 0 0 L 100 0 L 100 50 Z');
    expect(child.style?.translateX).toBeCloseTo(15, 6);
    expect(child.style?.translateY).toBeCloseTo(-5, 6);
    expect(child.style?.rotate).toBeCloseTo(Math.PI / 2, 6);
    expect(child.style?.scaleX).toBeCloseTo(2, 6);
    expect(child.style?.scaleY).toBeCloseTo(3, 6);
    expect(child.style?.mask?.key).toBe('layer:3');

    // Model value readback for shadowPath returns encoded path bytes
    expect(applier.modelValue(2, OP_FIELD.SHADOW_PATH.id)).toEqual({
      type: OP_VT.BYTES,
      value: shadowPathBytes,
    });

    // Destroying host releases maskHost cleanly
    applier.applyOp({ op: 'destroy', id: 2 });
    expect(applier.has(3)).toBe(true);
  });

  test('SET_CONTENT supports TEXT, IMAGE, PATH, VECTOR, and NONE', async () => {
    const imgBytes = await makeSolidPng(4, 4, 255, 0, 0);
    const applier = new SceneCommitApplier({
      resolveImage: (imageId) => (imageId === 7 ? { imageBytes: imgBytes } : null),
    });

    const shape1: CommitShape = {
      path: [
        { verb: OP_PATH.MOVE, points: [[5, 5]] },
        { verb: OP_PATH.QUAD, points: [[15, 0], [25, 5]] },
        { verb: OP_PATH.CUBIC, points: [[30, 10], [30, 20], [25, 25]] },
        { verb: OP_PATH.CLOSE, points: [] },
      ],
      fill: [1, 0, 0, 1],
      stroke: [0, 0, 1, 1],
      lineWidth: 2,
      fillRule: OP_FILL_RULE.EVEN_ODD,
      lineCap: OP_LINE_CAP.ROUND,
      lineJoin: OP_LINE_JOIN.BEVEL,
      miterLimit: 4,
      strokeStart: 0.1,
      strokeEnd: 0.9,
      dashPhase: 1,
      dashes: [4, 2],
    };
    const shape2: CommitShape = {
      ...shape1,
      fill: [0, 1, 0, 0],
      stroke: [0, 1, 0, 1],
      dashes: [],
      strokeStart: 0,
      strokeEnd: 1,
    };

    applier.applyBytes(
      encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'create', id: 2, kind: OP_KIND.TEXT },
          { op: 'create', id: 3, kind: OP_KIND.IMAGE },
          { op: 'create', id: 4, kind: OP_KIND.SHAPE },
          { op: 'create', id: 5, kind: OP_KIND.SHAPE },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          { op: 'insert', parent: 1, id: 3, index: 1 },
          { op: 'insert', parent: 1, id: 4, index: 2 },
          { op: 'insert', parent: 1, id: 5, index: 3 },
          {
            op: 'setContent',
            id: 2,
            content: {
              kind: OP_CONTENT.TEXT,
              text: {
                alignment: OP_TEXT_ALIGN.CENTER,
                lineBreakMode: OP_LINE_BREAK.TRUNCATE_TAIL,
                numberOfLines: 2,
                lineSpacing: 0,
                minimumLineHeight: 22,
                maximumLineHeight: 22,
                lineHeightMultiple: 0,
                runs: [
                  {
                    text: 'Hello ',
                    fontFamily: 'SF Pro',
                    fontSize: 17,
                    fontWeight: 0,
                    fontTraits: 0,
                    color: [0, 0, 0, 1],
                    kern: 0.5,
                    underlineStyle: 0,
                    strikethroughStyle: 0,
                    baselineOffset: 0,
                  },
                  {
                    text: 'World',
                    fontFamily: 'SF Pro',
                    fontSize: 17,
                    fontWeight: 0.4,
                    fontTraits: 0,
                    color: [0, 0, 0, 1],
                    kern: 0.5,
                    underlineStyle: 0,
                    strikethroughStyle: 0,
                    baselineOffset: 0,
                  },
                ],
              },
            },
          },
          {
            op: 'setLayer',
            id: 3,
            fields: [
              { field: OP_FIELD.CONTENTS_GRAVITY.id, value: { type: OP_VT.U32, value: OP_GRAVITY.TOP_LEFT } },
              { field: OP_FIELD.CONTENTS_SCALE.id, value: { type: OP_VT.F64, value: 2 } },
              { field: OP_FIELD.CONTENTS_RECT.id, value: { type: OP_VT.RECT, value: [0.25, 0.25, 0.5, 0.5] } },
            ],
          },
          {
            op: 'setContent',
            id: 3,
            content: {
              kind: OP_CONTENT.IMAGE,
              imageId: 7,
              renderingMode: OP_IMAGE_RENDERING.TEMPLATE,
              tint: [0, 0.5, 1, 1],
            },
          },
          {
            op: 'setLayer',
            id: 4,
            fields: [{ field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [5, 5, 40, 40] } }],
          },
          { op: 'setContent', id: 4, content: { kind: OP_CONTENT.PATH, shape: shape1 } },
          { op: 'setContent', id: 5, content: { kind: OP_CONTENT.VECTOR, shapes: [shape1, shape2] } },
        ],
      })
    );

    const root = applier.toSceneInput()!;
    const [textNode, imageNode, pathNode, vectorNode] = root.children!;

    // TEXT
    expect(textNode!.type).toBe('Text');
    expect(textNode!.text).toBe('Hello World');
    expect(textNode!.style?.fontFamily).toBe('SF Pro');
    expect(textNode!.style?.fontSize).toBe(17);
    expect(textNode!.style?.fontWeight).toBe(400);
    expect(textNode!.style?.textAlign).toBe('center');
    expect(textNode!.style?.maxLines).toBe(2);
    expect(textNode!.style?.ellipsis).toBe('\u2026');
    expect(textNode!.style?.lineHeight).toBe(22);
    expect(textNode!.style?.letterSpacing).toBe(0.5);
    expect(textNode!.children?.map((r) => [r.text, r.style?.fontWeight])).toEqual([
      ['Hello ', 400],
      ['World', 700],
    ]);

    // IMAGE (CA TOP_LEFT swaps to visual bottomLeft on y-down screen)
    expect(imageNode!.type).toBe('Image');
    expect(imageNode!.imageBytes).toEqual(imgBytes);
    expect(imageNode!.style?.contentsGravity).toBe('bottomLeft');
    expect(imageNode!.style?.contentsScale).toBe(2);
    expect(imageNode!.style?.contentsRect).toEqual([0.25, 0.25, 0.5, 0.5]);
    expect(imageNode!.style?.contentsTintColor).toBe('rgba(0, 127.5, 255, 1)');

    // PATH (shifted by bounds origin (5, 5))
    expect(pathNode!.vectorDrawList?.ops.length).toBe(1);
    const pOp = pathNode!.vectorDrawList!.ops[0]!;
    expect(pOp.type).toBe('path');
    if (pOp.type === 'path') {
      const { MOVE, QUAD, CUBIC, CLOSE } = VECTOR_PATH_VERB;
      expect(pOp.d).toEqual([MOVE, 0, 0, QUAD, 10, -5, 20, 0, CUBIC, 25, 5, 25, 15, 20, 20, CLOSE]);
      expect(pOp.fillRule).toBe('evenodd');
      expect(pOp.trimStart).toBe(0.1);
      expect(pOp.trimEnd).toBe(0.9);
      expect(pOp.paint?.strokeLineCap).toBe('round');
      expect(pOp.paint?.strokeLineJoin).toBe('bevel');
      expect(pOp.paint?.strokeDashArray).toEqual([4, 2]);
      expect(pOp.paint?.strokeDashOffset).toBe(1);
    }

    // VECTOR
    expect(vectorNode!.vectorDrawList?.ops.length).toBe(2);

    // Clearing content with NONE
    applier.applyBytes(
      encodeCommit({
        sequence: 2,
        ops: [{ op: 'setContent', id: 2, content: { kind: OP_CONTENT.NONE } }],
      })
    );
    const updatedRoot = applier.toSceneInput()!;
    expect(updatedRoot.children![0]!.type).toBe('View');
    expect(updatedRoot.children![0]!.text).toBeUndefined();
  });

  test('ADD_ANIMATION & REMOVE_ANIMATION evaluate timing, spring, and keyframe animations', () => {
    const applier = new SceneCommitApplier();
    const springAnim = makeAnimation({
      id: 2,
      key: 'bounce',
      field: OP_FIELD.POSITION.id,
      component: OP_COMPONENT.X,
      kind: OP_ANIM.SPRING,
      beginTime: 10,
      duration: 2,
      spring: [1, 200, 20, 0],
      from: { type: OP_VT.F64, value: 0 },
      to: { type: OP_VT.F64, value: 100 },
    });
    const timingAnim = makeAnimation({
      id: 3,
      key: 'fade',
      field: OP_FIELD.OPACITY.id,
      kind: OP_ANIM.BASIC,
      flags: OP_ANIM_FLAG.AUTOREVERSES,
      fillMode: OP_FILL_MODE.BOTH,
      beginTime: 10,
      duration: 1,
      timing: [0.42, 0, 0.58, 1], // easeInOut
      from: { type: OP_VT.F64, value: 0 },
      to: { type: OP_VT.F64, value: 1 },
    });
    const keyframeAnim = makeAnimation({
      id: 4,
      key: 'steps',
      field: OP_FIELD.OPACITY.id,
      kind: OP_ANIM.KEYFRAME,
      flags: 0,
      fillMode: OP_FILL_MODE.FORWARDS,
      calculationMode: OP_CALCULATION.LINEAR,
      beginTime: 10,
      duration: 2,
      keyframes: {
        values: [
          { type: OP_VT.F64, value: 0 },
          { type: OP_VT.F64, value: 0.8 },
          { type: OP_VT.F64, value: 0.2 },
        ],
        keyTimes: [0, 0.5, 1],
        timings: [
          [0, 0, 1, 1],
          [0, 0, 1, 1],
        ],
      },
    });

    applier.applyBytes(
      encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          { op: 'create', id: 3, kind: OP_KIND.LAYER },
          { op: 'create', id: 4, kind: OP_KIND.LAYER },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          { op: 'insert', parent: 1, id: 3, index: 1 },
          { op: 'insert', parent: 1, id: 4, index: 2 },
          {
            op: 'setLayer',
            id: 2,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 40, 40] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [100, 50] } },
            ],
          },
          springAnim,
          timingAnim,
          keyframeAnim,
        ],
      })
    );

    // Model tree carries descriptors, presentation tree bakes values with no descriptors
    const modelTree = applier.toSceneInput()!;
    expect(modelTree.children![0]!.spring).toEqual({ mass: 1, stiffness: 200, damping: 20 });
    expect(modelTree.children![1]!.timing).toEqual({ durationMs: 2000, easing: 'easeInOut' });
    expect(modelTree.children![2]!.timing).toEqual({ durationMs: 2000, easing: 'linear' });
    expect(animationDescriptor(springAnim)).toEqual({ spring: { mass: 1, stiffness: 200, damping: 20 } });

    // Before beginTime: fillMode BOTH holds start value (0); REMOVED is inactive (model value 100)
    expect(applier.presentationValue(2, OP_FIELD.POSITION.id, 9.5)).toEqual({
      type: OP_VT.VEC2,
      value: [100, 50],
    });
    expect(applier.presentationValue(3, OP_FIELD.OPACITY.id, 9.5)).toEqual({
      type: OP_VT.F64,
      value: 0,
    });

    // Mid-animation at t=10.5
    const expectedSpringX = 100 * springProgress(0.5, 1, 200, 20, 0);
    const presPos = applier.presentationValue(2, OP_FIELD.POSITION.id, 10.5)!;
    expect(presPos.type).toBe(OP_VT.VEC2);
    if (presPos.type === OP_VT.VEC2) {
      expect(presPos.value[0]).toBeCloseTo(expectedSpringX, 6);
      expect(presPos.value[1]).toBe(50);
    }
    // Presentation frame reflects spring position (anchor 0.5, width 40 -> x = posX - 20)
    expect(applier.presentationFrame(2, 10.5)?.x).toBeCloseTo(expectedSpringX - 20, 6);
    expect(applier.modelFrame(2)?.x).toBe(80);

    // Timing easeInOut at 0.5 is 0.5; autoreverse at 1.5 (0.5 into reverse) is also 0.5
    const presFadeHalf = applier.presentationValue(3, OP_FIELD.OPACITY.id, 10.5)!;
    if (presFadeHalf.type === OP_VT.F64) expect(presFadeHalf.value).toBeCloseTo(0.5, 4);
    const presFadePeak = applier.presentationValue(3, OP_FIELD.OPACITY.id, 11.0)!;
    if (presFadePeak.type === OP_VT.F64) expect(presFadePeak.value).toBeCloseTo(1, 4);
    const presFadeRev = applier.presentationValue(3, OP_FIELD.OPACITY.id, 11.5)!;
    if (presFadeRev.type === OP_VT.F64) expect(presFadeRev.value).toBeCloseTo(0.5, 4);

    // Keyframes at t=10.5 (progress 0.25 -> midpoint of 0..0.8 = 0.4), t=11.5 (progress 0.75 -> midpoint of 0.8..0.2 = 0.5)
    const kf1 = applier.presentationValue(4, OP_FIELD.OPACITY.id, 10.5)!;
    const kf2 = applier.presentationValue(4, OP_FIELD.OPACITY.id, 11.5)!;
    if (kf1.type === OP_VT.F64) expect(kf1.value).toBeCloseTo(0.4, 6);
    if (kf2.type === OP_VT.F64) expect(kf2.value).toBeCloseTo(0.5, 6);

    const presTree = applier.toSceneInput({ time: 10.5 })!;
    expect(presTree.children![0]!.spring).toBeUndefined();
    expect(presTree.children![1]!.timing).toBeUndefined();
    expect(presTree.children![0]!.style?.left).toBeCloseTo(expectedSpringX - 20, 6);
    expect(applier.hasActiveAnimations(10.5)).toBe(true);

    // After spring finishes (t=12.5), removedOnCompletion drops 'bounce'
    expect(applier.presentationValue(2, OP_FIELD.POSITION.id, 12.5)).toEqual({
      type: OP_VT.VEC2,
      value: [100, 50],
    });
    expect(applier.animationKeys(2)).toEqual([]);

    // REMOVE_ANIMATION by key and remove all (key = '')
    applier.applyBytes(
      encodeCommit({
        sequence: 2,
        ops: [
          { op: 'removeAnimation', id: 3, key: 'fade' },
          { op: 'removeAnimation', id: 4, key: '' },
        ],
      })
    );
    expect(applier.animationKeys(3)).toEqual([]);
    expect(applier.animationKeys(4)).toEqual([]);
    expect(applier.hasActiveAnimations(10.5)).toBe(false);
  });

  test('transform component animation, cubic/discrete/paced keyframes, and helper math', () => {
    expect(cssFontWeight(0)).toBe(400);
    expect(cssFontWeight(0.4)).toBe(700);
    expect(cubicBezierEase(0, [0.42, 0, 0.58, 1])).toBe(0);
    expect(cubicBezierEase(1, [0.42, 0, 0.58, 1])).toBe(1);
    expect(springProgress(10, 1, 100, 20, 0)).toBeCloseTo(1, 3); // critically damped settles to 1

    const applier = new SceneCommitApplier();
    applier.applyBytes(
      encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          {
            op: 'setLayer',
            id: 2,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 20, 10] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [50, 50] } },
            ],
          },
          makeAnimation({
            id: 2,
            key: 'spin',
            field: OP_FIELD.TRANSFORM.id,
            component: OP_COMPONENT.ROTATION_Z,
            beginTime: 0,
            duration: 1,
            from: { type: OP_VT.F64, value: 0 },
            to: { type: OP_VT.F64, value: Math.PI / 2 },
          }),
        ],
      })
    );
    // At t=1 (or just before completion at t=0.999999), 20x10 rotated 90 deg becomes ~10x20 bounding frame
    const frameAtEnd = applier.presentationFrame(2, 0.999999)!;
    expect(frameAtEnd.width).toBeCloseTo(10, 3);
    expect(frameAtEnd.height).toBeCloseTo(20, 3);
  });
});

describe('SceneCommitApplier — fast-path vs reference decodeCommit equivalence', () => {
  const fixtures = loadGoldenFixtures();

  for (const fixture of fixtures) {
    test(`golden fixture ${fixture.name}: applyBytes matches applyCommit(decodeCommit(bytes))`, () => {
      const bytes = Uint8Array.from(Buffer.from(fixture.hex.join(''), 'hex'));
      const fast = new SceneCommitApplier();
      const ref = new SceneCommitApplier();

      if (fixture.name === '04-update-commit') {
        const base = fixtures.find((f) => f.name === '01-single-layer')!;
        const baseBytes = Uint8Array.from(Buffer.from(base.hex.join(''), 'hex'));
        const extra = encodeCommit({
          sequence: 1,
          ops: [
            { op: 'create', id: 3, kind: OP_KIND.LAYER },
            { op: 'insert', parent: 1, id: 3, index: 1 },
          ],
        });
        fast.applyBytes(baseBytes);
        fast.applyBytes(extra);
        ref.applyCommit(decodeCommit(baseBytes));
        ref.applyCommit(decodeCommit(extra));
      }

      fast.applyBytes(bytes);
      ref.applyCommit(decodeCommit(bytes));

      expect(fast.sequence).toBe(ref.sequence);
      expect(fast.layerCount).toBe(ref.layerCount);
      expect(fast.rootId()).toBe(ref.rootId());
      expect(fast.toSceneInput()).toEqual(ref.toSceneInput());
      expect(fast.toSceneInput({ time: 0.25 })).toEqual(ref.toSceneInput({ time: 0.25 }));
    });
  }

  test('multi-commit sequence with all ops, future unknown opcode, and unknown field stays identical', () => {
    const commits: Commit[] = [
      {
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          { op: 'create', id: 3, kind: OP_KIND.TEXT },
          { op: 'create', id: 4, kind: OP_KIND.LAYER },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          { op: 'insert', parent: 1, id: 3, index: 1 },
          {
            op: 'setLayer',
            id: 2,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 120, 80] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [60, 40] } },
              { field: OP_FIELD.Z_POSITION.id, value: { type: OP_VT.F64, value: 2 } },
              { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 10 } },
              { field: OP_FIELD.MASK_LAYER.id, value: { type: OP_VT.U32, value: 4 } },
            ],
          },
          makeAnimation({
            id: 2,
            key: 'move',
            field: OP_FIELD.POSITION.id,
            beginTime: 0,
            duration: 1,
            from: { type: OP_VT.VEC2, value: [60, 40] },
            to: { type: OP_VT.VEC2, value: [160, 40] },
          }),
        ],
      },
      {
        sequence: 2,
        ops: [
          { op: 'insert', parent: 1, id: 3, index: 0 },
          { op: 'removeAnimation', id: 2, key: 'move' },
          { op: 'setLayer', id: 2, fields: [{ field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.5 } }] },
          { op: 'destroy', id: 4 },
        ],
      },
    ];

    const fast = new SceneCommitApplier();
    const ref = new SceneCommitApplier();

    for (const commit of commits) {
      const encoded = encodeCommit(commit);
      fast.applyBytes(encoded);
      ref.applyCommit(decodeCommit(encoded));
      expect(fast.toSceneInput()).toEqual(ref.toSceneInput());
      expect(fast.toSceneInput({ time: 0.5 })).toEqual(ref.toSceneInput({ time: 0.5 }));
      expect(fast.modelFrame(2)).toEqual(ref.modelFrame(2));
      expect(fast.presentationFrame(2, 0.5)).toEqual(ref.presentationFrame(2, 0.5));
    }

    // Malformed buffers reject identically with CommitFormatError
    expect(() => fast.applyBytes(new Uint8Array(4))).toThrow(CommitFormatError);
    const badMagic = encodeCommit({ sequence: 3, ops: [] });
    badMagic[0] = 0;
    expect(() => fast.applyBytes(badMagic)).toThrow(CommitFormatError);
  });
});

describe('SceneCommitApplier — ordering, zIndex, identity caching, and writePresentationValue', () => {
  test('preserves sublayer order, zIndex, and reuses unchanged subtree references', () => {
    const applier = new SceneCommitApplier();
    applier.applyBytes(
      encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          { op: 'create', id: 10, kind: OP_KIND.LAYER },
          { op: 'create', id: 20, kind: OP_KIND.LAYER },
          { op: 'create', id: 30, kind: OP_KIND.LAYER },
          { op: 'insert', parent: 1, id: 10, index: 0 },
          { op: 'insert', parent: 1, id: 20, index: 1 },
          { op: 'insert', parent: 1, id: 30, index: 1 }, // [10, 30, 20]
          { op: 'setLayer', id: 10, fields: [{ field: OP_FIELD.Z_POSITION.id, value: { type: OP_VT.F64, value: 5 } }] },
          { op: 'setLayer', id: 20, fields: [{ field: OP_FIELD.Z_POSITION.id, value: { type: OP_VT.F64, value: -1 } }] },
        ],
      })
    );

    const tree1 = applier.toSceneInput()!;
    expect(tree1.children!.map((c) => c.key)).toEqual(['layer:10', 'layer:30', 'layer:20']);
    expect(tree1.children![0]!.style?.zIndex).toBe(5);
    expect(tree1.children![1]!.style?.zIndex).toBeUndefined();
    expect(tree1.children![2]!.style?.zIndex).toBe(-1);

    // Mutate only layer 20 -> layer 10 and layer 30 keep identical object references
    applier.applyBytes(
      encodeCommit({
        sequence: 2,
        ops: [{ op: 'setLayer', id: 20, fields: [{ field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.4 } }] }],
      })
    );
    const tree2 = applier.toSceneInput()!;
    expect(tree2).not.toBe(tree1);
    expect(tree2.children![0]).toBe(tree1.children![0]);
    expect(tree2.children![1]).toBe(tree1.children![1]);
    expect(tree2.children![2]).not.toBe(tree1.children![2]);
    expect(tree2.children![2]!.style?.opacity).toBe(0.4);
  });

  test('writePresentationValue encodes binary field values and returns OP_STATUS error codes', () => {
    const applier = new SceneCommitApplier();
    applier.applyBytes(
      encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          {
            op: 'setLayer',
            id: 1,
            fields: [
              { field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 1 } },
              { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.6 } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [12, 34] } },
            ],
          },
        ],
      })
    );

    const buf = new ArrayBuffer(64);
    const view = new DataView(buf);

    expect(applier.writePresentationValue(999, OP_FIELD.OPACITY.id, 0, view, 0, 64)).toBe(OP_STATUS.NOT_FOUND);
    expect(applier.writePresentationValue(1, 999, 0, view, 0, 64)).toBe(OP_STATUS.INVALID);
    expect(applier.writePresentationValue(1, OP_FIELD.POSITION.id, 0, view, 0, 8)).toBe(OP_STATUS.BUFFER_TOO_SMALL);

    expect(applier.writePresentationValue(1, OP_FIELD.HIDDEN.id, 0, view, 0, 64)).toBe(4);
    expect(view.getUint32(0, true)).toBe(1);

    expect(applier.writePresentationValue(1, OP_FIELD.OPACITY.id, 0, view, 0, 64)).toBe(8);
    expect(view.getFloat64(0, true)).toBeCloseTo(0.6, 9);

    expect(applier.writePresentationValue(1, OP_FIELD.POSITION.id, 0, view, 0, 64)).toBe(16);
    expect(view.getFloat64(0, true)).toBe(12);
    expect(view.getFloat64(8, true)).toBe(34);
  });
});

describe('SceneCommitApplier -> Skia renderer integration for new NodeStyle fields', () => {
  test('paints hidden, maskedCorners, borderOverSublayers, shadowPath, contentsTintColor/Rect, mask, and doubleSided', async () => {
    const whitePng = await makeSolidPng(20, 20, 255, 255, 255, 255);
    const applier = new SceneCommitApplier({
      resolveImage: (id) => (id === 1 ? { imageBytes: whitePng } : null),
    });

    // 180-degree Y rotation (back-facing)
    const flipY = [
      -1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, -1, 0,
      0, 0, 0, 1,
    ];

    const shadowPathBytes = encodeCommitPath([
      { verb: OP_PATH.MOVE, points: [[0, 0]] },
      { verb: OP_PATH.LINE, points: [[30, 0]] },
      { verb: OP_PATH.LINE, points: [[30, 30]] },
      { verb: OP_PATH.LINE, points: [[0, 30]] },
      { verb: OP_PATH.CLOSE, points: [] },
    ]);

    applier.applyBytes(
      encodeCommit({
        sequence: 1,
        ops: [
          { op: 'create', id: 1, kind: OP_KIND.ROOT },
          // Hidden red square at (0, 0, 20, 20)
          { op: 'create', id: 2, kind: OP_KIND.LAYER },
          // Single-corner rounded blue square at (30, 0, 30, 30) — only top-left corner rounded
          { op: 'create', id: 3, kind: OP_KIND.LAYER },
          // Border-over-sublayers container at (70, 0, 30, 30) with green child covering it
          { op: 'create', id: 4, kind: OP_KIND.LAYER },
          { op: 'create', id: 5, kind: OP_KIND.LAYER },
          // Template-tinted image at (0, 40, 20, 20)
          { op: 'create', id: 6, kind: OP_KIND.IMAGE },
          // Masked layer at (30, 40, 30, 30) with 15x30 left-half mask
          { op: 'create', id: 7, kind: OP_KIND.LAYER },
          { op: 'create', id: 8, kind: OP_KIND.LAYER },
          // Back-facing non-doubleSided layer at (70, 40, 20, 20) -> invisible
          { op: 'create', id: 9, kind: OP_KIND.LAYER },
          // ShadowPath layer at (0, 70, 10, 10) with 30x30 shadowPath
          { op: 'create', id: 10, kind: OP_KIND.LAYER },
          { op: 'insert', parent: 1, id: 2, index: 0 },
          { op: 'insert', parent: 1, id: 3, index: 1 },
          { op: 'insert', parent: 1, id: 4, index: 2 },
          { op: 'insert', parent: 4, id: 5, index: 0 },
          { op: 'insert', parent: 1, id: 6, index: 3 },
          { op: 'insert', parent: 1, id: 7, index: 4 },
          { op: 'insert', parent: 1, id: 9, index: 5 },
          { op: 'insert', parent: 1, id: 10, index: 6 },
          {
            op: 'setLayer',
            id: 1,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 120, 120] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [60, 60] } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [1, 1, 1, 1] } },
            ],
          },
          {
            op: 'setLayer',
            id: 2,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 20, 20] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [10, 10] } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [1, 0, 0, 1] } },
              { field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 1 } },
            ],
          },
          {
            op: 'setLayer',
            id: 3,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 30, 30] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [45, 15] } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 0, 1, 1] } },
              { field: OP_FIELD.CORNER_RADIUS.id, value: { type: OP_VT.F64, value: 12 } },
              { field: OP_FIELD.MASKED_CORNERS.id, value: { type: OP_VT.U32, value: OP_CORNER.MIN_X_MIN_Y } },
            ],
          },
          {
            op: 'setLayer',
            id: 4,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 30, 30] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [85, 15] } },
              { field: OP_FIELD.BORDER_WIDTH.id, value: { type: OP_VT.F64, value: 6 } },
              { field: OP_FIELD.BORDER_COLOR.id, value: { type: OP_VT.COLOR, value: [1, 0, 0, 1] } },
            ],
          },
          {
            op: 'setLayer',
            id: 5,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 30, 30] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [15, 15] } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 1, 0, 1] } },
            ],
          },
          {
            op: 'setLayer',
            id: 6,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 20, 20] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [10, 50] } },
              { field: OP_FIELD.CONTENTS_RECT.id, value: { type: OP_VT.RECT, value: [0, 0, 0.5, 0.5] } },
            ],
          },
          {
            op: 'setContent',
            id: 6,
            content: {
              kind: OP_CONTENT.IMAGE,
              imageId: 1,
              renderingMode: OP_IMAGE_RENDERING.TEMPLATE,
              tint: [0, 1, 0, 1],
            },
          },
          {
            op: 'setLayer',
            id: 8,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 15, 30] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [7.5, 15] } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 0, 0, 1] } },
            ],
          },
          {
            op: 'setLayer',
            id: 7,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 30, 30] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [45, 55] } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [1, 0, 0, 1] } },
              { field: OP_FIELD.MASK_LAYER.id, value: { type: OP_VT.U32, value: 8 } },
            ],
          },
          {
            op: 'setLayer',
            id: 9,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 20, 20] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [80, 50] } },
              { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [1, 0, 1, 1] } },
              { field: OP_FIELD.TRANSFORM.id, value: { type: OP_VT.TRANSFORM3D, value: flipY } },
              { field: OP_FIELD.IS_DOUBLE_SIDED.id, value: { type: OP_VT.U32, value: 0 } },
            ],
          },
          {
            op: 'setLayer',
            id: 10,
            fields: [
              { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 10, 10] } },
              { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [5, 75] } },
              { field: OP_FIELD.SHADOW_COLOR.id, value: { type: OP_VT.COLOR, value: [0, 0, 0, 1] } },
              { field: OP_FIELD.SHADOW_OPACITY.id, value: { type: OP_VT.F64, value: 1 } },
              { field: OP_FIELD.SHADOW_RADIUS.id, value: { type: OP_VT.F64, value: 1 } },
              { field: OP_FIELD.SHADOW_OFFSET.id, value: { type: OP_VT.VEC2, value: [0, 0] } },
              { field: OP_FIELD.SHADOW_PATH.id, value: { type: OP_VT.BYTES, value: shadowPathBytes } },
            ],
          },
        ],
      })
    );

    const sceneInput = applier.toSceneInput()!;
    const layout = computeLayout(sceneInput, { x: 0, y: 0, width: 120, height: 120 });
    const rendered = await renderSceneWithSkia(layout, { width: 120, height: 120, scale: 1 });

    // Hidden layer (id=2) leaves white background untouched
    expect(pixelAt(rendered.rgba, 120, 10, 10)).toEqual([255, 255, 255, 255]);

    // Masked corners (id=3): top-left corner pixel (31, 1) is clipped (white), bottom-right corner pixel (58, 28) is sharp (blue)
    expect(pixelAt(rendered.rgba, 120, 31, 1)[2]).toBe(255);
    expect(pixelAt(rendered.rgba, 120, 31, 1)[0]).toBeGreaterThan(200); // white background
    expect(pixelAt(rendered.rgba, 120, 58, 28)).toEqual([0, 0, 255, 255]); // sharp blue

    // Border over sublayers (id=4): edge at (72, 15) is red border, center (85, 15) is green child
    expect(pixelAt(rendered.rgba, 120, 72, 15)[0]).toBeGreaterThan(220);
    expect(pixelAt(rendered.rgba, 120, 72, 15)[1]).toBeLessThan(30);
    expect(pixelAt(rendered.rgba, 120, 85, 15)).toEqual([0, 255, 0, 255]);

    // Template-tinted image (id=6) at (10, 50) is tinted green
    expect(pixelAt(rendered.rgba, 120, 10, 50)).toEqual([0, 255, 0, 255]);

    // Mask layer (id=7 masked by id=8): left half (35, 55) is red, right half (52, 55) is masked away to white
    expect(pixelAt(rendered.rgba, 120, 35, 55)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(rendered.rgba, 120, 52, 55)).toEqual([255, 255, 255, 255]);

    // Back-facing non-doubleSided layer (id=9) at (80, 50) is culled -> white
    expect(pixelAt(rendered.rgba, 120, 80, 50)).toEqual([255, 255, 255, 255]);

    // ShadowPath (id=10): layer bounds are 10x10 at (0..10, 70..80), but 30x30 shadowPath darkens (20, 90)
    const shadowPx = pixelAt(rendered.rgba, 120, 20, 90);
    expect(shadowPx[0]).toBeLessThan(50);
  });
});

describe('SceneCommitApplier — 2,000-layer commit benchmark', () => {
  test('applies a synthetic 2,000-layer commit in under 2 ms', () => {
    const layerCount = 2000;
    const ops: CommitOp[] = [{ op: 'create', id: 1, kind: OP_KIND.ROOT }];
    ops.push({
      op: 'setLayer',
      id: 1,
      fields: [
        { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 402, 874] } },
        { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [201, 437] } },
      ],
    });
    for (let id = 2; id <= layerCount; id++) {
      ops.push({ op: 'create', id, kind: OP_KIND.LAYER });
      ops.push({ op: 'insert', parent: 1, id, index: id - 2 });
      ops.push({
        op: 'setLayer',
        id,
        fields: [
          { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, 40, 20] } },
          { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [(id % 10) * 40, Math.floor(id / 10) * 20] } },
          { field: OP_FIELD.OPACITY.id, value: { type: OP_VT.F64, value: 0.9 } },
          { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: [0.2, 0.4, 0.8, 1] } },
        ],
      });
    }
    const bytes = encodeCommit({ sequence: 1, ops });

    // Warm up JIT
    for (let i = 0; i < 5; i++) {
      const warm = new SceneCommitApplier();
      warm.applyBytes(bytes);
    }

    const runs = 15;
    const samples: number[] = [];
    for (let i = 0; i < runs; i++) {
      const applier = new SceneCommitApplier();
      const start = performance.now();
      applier.applyBytes(bytes);
      const elapsed = performance.now() - start;
      samples.push(elapsed);
      expect(applier.layerCount).toBe(layerCount);
    }

    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)]!;
    const minMs = samples[0]!;
    console.log(
      `[bench] 2,000-layer applyBytes: median=${medianMs.toFixed(3)}ms, min=${minMs.toFixed(3)}ms, bytes=${bytes.byteLength}`
    );
    expect(medianMs).toBeLessThan(2);
  });
});

describe('several windows', () => {
  const atLevel = (id: number, value: number): CommitOp => ({
    op: 'setLayer',
    id,
    fields: [{ field: OP_FIELD.Z_POSITION.id, value: { type: OP_VT.F64, value } }],
  });
  const roots = (sequence: number, ops: CommitOp[]) => encodeCommit({ sequence, ops });
  const keys = (applier: SceneCommitApplier) => applier.toSceneInput()?.children?.map((window) => window.key);

  test('lie over each other by level, and a hidden one is not there', () => {
    const applier = new SceneCommitApplier();
    applier.applyBytes(
      roots(1, [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'create', id: 2, kind: OP_KIND.ROOT },
        { op: 'create', id: 3, kind: OP_KIND.ROOT },
        atLevel(2, 2001),
        atLevel(3, 1000),
      ])
    );
    expect(keys(applier)).toEqual(['layer:1', 'layer:3', 'layer:2']);
    expect(applier.toSceneInput()).toBe(applier.toSceneInput());
    expect(applier.toSceneInput({ rootId: 2 })?.key).toBe('layer:2');

    const hide: CommitOp = { op: 'setLayer', id: 2, fields: [{ field: OP_FIELD.HIDDEN.id, value: { type: OP_VT.U32, value: 1 } }] };
    applier.applyBytes(roots(2, [hide, { op: 'destroy', id: 3 }]));
    expect(applier.toSceneInput()?.key).toBe('layer:1');
  });
});

describe('SceneCommitApplier.insert no-op fast path', () => {
  test('re-inserting 5,000 existing children in place skips detach/splice, preserves identity, and runs in O(N)', () => {
    const N = 5000;
    const applier = new SceneCommitApplier();
    const mountOps: CommitOp[] = [{ op: 'create', id: 1, kind: OP_KIND.ROOT }];
    const reinsertOps: CommitOp[] = [];
    for (let i = 0; i < N; i++) {
      const id = i + 2;
      mountOps.push({ op: 'create', id, kind: OP_KIND.LAYER });
      mountOps.push({ op: 'insert', parent: 1, id, index: i });
      reinsertOps.push({ op: 'insert', parent: 1, id, index: i });
    }
    applier.applyBytes(encodeCommit({ sequence: 1, ops: mountOps }));
    const sceneBefore = applier.toSceneInput();

    const reinsertBytes = encodeCommit({ sequence: 2, ops: reinsertOps });
    const t0 = performance.now();
    applier.applyBytes(reinsertBytes);
    const elapsedMs = performance.now() - t0;

    // Exact child order and cached SceneNodeInput identity preserved (no dirty marking on no-op insert)
    expect(applier.childCountOf(1)).toBe(N);
    expect(applier.childIdAt(1, 0)).toBe(2);
    expect(applier.childIdAt(1, N - 1)).toBe(N + 1);
    expect(applier.toSceneInput()).toBe(sceneBefore);
    expect(elapsedMs).toBeLessThan(10);

    // Real move still reorders and marks dirty
    applier.applyBytes(
      encodeCommit({
        sequence: 3,
        ops: [{ op: 'insert', parent: 1, id: N + 1, index: 0 }],
      }),
    );
    expect(applier.childIdAt(1, 0)).toBe(N + 1);
    expect(applier.childIdAt(1, 1)).toBe(2);
    expect(applier.toSceneInput()).not.toBe(sceneBefore);
  });
});

