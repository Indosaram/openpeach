import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  NativeCompositorSession,
  isNativeCompositorAvailable,
} from '../src/compositor-ffi.ts';
import { SceneCommitApplier } from '../src/scene-commit.ts';
import {
  OP_CLIP_FLAG,
  OP_COMMIT,
  OP_CONTENT,
  OP_FIELD,
  OP_FILL_RULE,
  OP_GRADIENT,
  OP_IMAGE_RENDERING,
  OP_KIND,
  OP_LINE_BREAK,
  OP_LINE_CAP,
  OP_LINE_JOIN,
  OP_PATH,
  OP_TEXT_ALIGN,
  OP_VCMD,
  OP_VT,
  decodeColorPalette,
  decodeCommit,
  encodeColorPalette,
  encodeCommit,
  type CommitOp,
  type CommitText,
  type CommitVectorCommand,
  type LayerFieldValue,
  type PathElement,
  type Rgba,
} from '../src/scene-commit-format.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');

function rectPath(x: number, y: number, w: number, h: number): PathElement[] {
  return [
    { verb: OP_PATH.MOVE, points: [[x, y]] },
    { verb: OP_PATH.LINE, points: [[x + w, y]] },
    { verb: OP_PATH.LINE, points: [[x + w, y + h]] },
    { verb: OP_PATH.LINE, points: [[x, y + h]] },
    { verb: OP_PATH.CLOSE, points: [] },
  ];
}

function makeText(text: string, fontSize = 14): CommitText {
  return {
    alignment: OP_TEXT_ALIGN.LEFT,
    lineBreakMode: OP_LINE_BREAK.WORD_WRAP,
    numberOfLines: 1,
    lineSpacing: 0,
    minimumLineHeight: 0,
    maximumLineHeight: 0,
    lineHeightMultiple: 0,
    runs: [
      {
        text,
        fontFamily: '',
        fontSize,
        fontWeight: 0,
        fontTraits: 0,
        color: [1, 1, 1, 1],
        kern: 0,
        underlineStyle: 0,
        strikethroughStyle: 0,
        baselineOffset: 0,
      },
    ],
  };
}

function rectFields(x: number, y: number, w: number, h: number, bg: Rgba): LayerFieldValue[] {
  return [
    { field: OP_FIELD.BOUNDS.id, value: { type: OP_VT.RECT, value: [0, 0, w, h] } },
    { field: OP_FIELD.POSITION.id, value: { type: OP_VT.VEC2, value: [x + w * 0.5, y + h * 0.5] } },
    { field: OP_FIELD.BACKGROUND_COLOR.id, value: { type: OP_VT.COLOR, value: bg } },
  ];
}

describe('OP_COMMIT_VERSION_MINOR 4-way lockstep', () => {
  test('op_commit.h (both SDKs), scene-commit-format.ts, native/compositor, and compositor-worker.js agree on v1.2 + OP_CONTENT_CANVAS', () => {
    const headerSrc = readFileSync(
      path.join(REPO_ROOT, 'swift/OpenPeachSDK/Sources/OpenPeachCommit/include/op_commit.h'),
      'utf8'
    );
    const embeddedHeaderSrc = readFileSync(
      path.join(REPO_ROOT, 'swift/OpenPeachEmbeddedSDK/Sources/OpenPeachCommit/include/op_commit.h'),
      'utf8'
    );
    const workerSrc = readFileSync(
      path.join(REPO_ROOT, 'packages/web/public/compositor-worker.js'),
      'utf8'
    );
    const compositorSrc = readFileSync(
      path.join(REPO_ROOT, 'native/compositor/op_compositor.cpp'),
      'utf8'
    );

    expect(embeddedHeaderSrc).toBe(headerSrc);
    expect(headerSrc).toMatch(/#define\s+OP_COMMIT_VERSION_MAJOR\s+2\b/);
    expect(headerSrc).toMatch(/#define\s+OP_COMMIT_VERSION_MINOR\s+1\b/);
    expect(headerSrc).toMatch(/#define\s+OP_CONTENT_CANVAS\s+5\b/);
    expect(headerSrc).toMatch(/#define\s+OP_FIELD_BACKDROP_BLUR_SIGMA\s+26\b/);
    expect(headerSrc).toMatch(/#define\s+OP_FIELD_FOREGROUND_PALETTE\s+30\b/);
    expect(headerSrc).toMatch(/#define\s+OP_FIELD_SEMANTICS\s+32\b/);
    expect(headerSrc).toMatch(/#define\s+OP_IMAGE_RENDERING_MULTICOLOR\s+4\b/);
    expect(OP_COMMIT.VERSION_MAJOR).toBe(2);
    expect(OP_COMMIT.VERSION_MINOR).toBe(1);
    expect(OP_CONTENT.CANVAS).toBe(5);
    expect(compositorSrc).toContain('OP_CONTENT_CANVAS');
    expect(compositorSrc).toContain('OP_VCMD_SAVE_LAYER');
    expect(compositorSrc).toContain('OP_FIELD_SEMANTICS');
    expect(workerSrc).toMatch(/const\s+OP_COMMIT_VERSION_MAJOR\s*=\s*2\b/);
    expect(workerSrc).toMatch(/const\s+OP_COMMIT_VERSION_MINOR\s*=\s*1\b/);
    expect(workerSrc).toMatch(/const\s+OP_CONTENT_CANVAS\s*=\s*5\b/);
  });

  test('SceneCommitApplier applies v1.2 Liquid Glass and SF Symbol fields identically across fast and reference paths', () => {
    const palette: Rgba[] = [
      [1, 1, 1, 1],
      [0.2, 0.6, 1, 1],
    ];
    const encodedPalette = encodeColorPalette(palette);
    const ops: CommitOp[] = [
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      { op: 'setLayer', id: 1, fields: rectFields(0, 0, 200, 160, [0, 0, 0, 1]) },
      { op: 'create', id: 2, kind: OP_KIND.LAYER },
      {
        op: 'setLayer',
        id: 2,
        fields: [
          ...rectFields(10, 20, 120, 48, [0, 0, 0, 0]),
          { field: OP_FIELD.BACKDROP_BLUR_SIGMA.id, value: { type: OP_VT.F64, value: 18 } },
          { field: OP_FIELD.BACKDROP_TINT.id, value: { type: OP_VT.COLOR, value: [1, 1, 1, 0.25] } },
          { field: OP_FIELD.GLASS_SPECULAR_OPACITY.id, value: { type: OP_VT.F64, value: 0.35 } },
          { field: OP_FIELD.SYMBOL_RENDERING_MODE.id, value: { type: OP_VT.U32, value: OP_IMAGE_RENDERING.PALETTE } },
          { field: OP_FIELD.FOREGROUND_PALETTE.id, value: { type: OP_VT.BYTES, value: encodedPalette } },
        ],
      },
      { op: 'insert', parent: 1, id: 2, index: 0 },
    ];

    const bytes = encodeCommit({ sequence: 1, ops });
    const decoded = decodeCommit(bytes);

    const fastApplier = new SceneCommitApplier();
    fastApplier.applyBytes(bytes);
    const refApplier = new SceneCommitApplier();
    refApplier.applyCommit(decoded);

    const fastScene = fastApplier.toSceneInput();
    const refScene = refApplier.toSceneInput();
    expect(fastScene).toEqual(refScene);

    const child = fastScene?.children?.[0];
    expect(child?.glassEffect).toEqual({
      material: 'regular',
      blurRadius: 18,
      tintColor: 'rgba(255, 255, 255, 0.25)',
      refraction: 0.35,
    });
    expect(child?.style?.backdropBlurSigma).toBe(18);
    expect(child?.style?.glassSpecularOpacity).toBe(0.35);
    expect(child?.style?.symbolRenderingMode).toBe('palette');
    expect(child?.style?.foregroundPalette).toEqual(['rgba(255, 255, 255, 1)', 'rgba(51, 153, 255, 1)']);

    const modelPalette = fastApplier.modelValue(2, OP_FIELD.FOREGROUND_PALETTE.id);
    expect(modelPalette?.type).toBe(OP_VT.BYTES);
    if (modelPalette?.type === OP_VT.BYTES) {
      expect(decodeColorPalette(modelPalette.value)).toEqual(palette);
    }
  });
});

describe('OP_CONTENT.CANVAS wire codec and SceneCommitApplier', () => {
  test('encodes and decodes all 12 OP_VCMD vector opcodes losslessly', () => {
    const bezierPath: PathElement[] = [
      { verb: OP_PATH.MOVE, points: [[10, 10]] },
      { verb: OP_PATH.CUBIC, points: [[40, 0], [80, 90], [110, 60]] },
      { verb: OP_PATH.QUAD, points: [[60, 110], [10, 60]] },
      { verb: OP_PATH.CLOSE, points: [] },
    ];
    const commands: CommitVectorCommand[] = [
      { op: OP_VCMD.SAVE },
      { op: OP_VCMD.TRANSFORM, matrix: [1, 0, 0, 1, 12, 8] },
      {
        op: OP_VCMD.CLIP_PATH,
        fillRule: OP_FILL_RULE.EVEN_ODD,
        clipFlags: OP_CLIP_FLAG.INVERSE,
        path: rectPath(4, 4, 20, 20),
      },
      { op: OP_VCMD.SET_OPACITY, opacity: 0.75 },
      { op: OP_VCMD.SET_BLEND_MODE, blendMode: 1 },
      {
        op: OP_VCMD.FILL_PATH,
        fill: [0.9, 0.2, 0.1, 1],
        fillRule: OP_FILL_RULE.NONZERO,
        path: bezierPath,
      },
      {
        op: OP_VCMD.STROKE_PATH,
        stroke: [0.1, 0.4, 0.95, 1],
        lineWidth: 3,
        lineCap: OP_LINE_CAP.ROUND,
        lineJoin: OP_LINE_JOIN.ROUND,
        miterLimit: 10,
        dashPhase: 1,
        dashes: [6, 3],
        path: bezierPath,
      },
      {
        op: OP_VCMD.FILL_GRADIENT,
        gradientKind: OP_GRADIENT.LINEAR,
        geometry: [0, 10, 0, 110],
        fillRule: OP_FILL_RULE.NONZERO,
        stops: [
          { location: 0, color: [1, 0, 0, 1] },
          { location: 1, color: [0, 0, 1, 0.5] },
        ],
        path: bezierPath,
      },
      { op: OP_VCMD.SAVE_LAYER, opacity: 0.5, blendMode: 2 },
      {
        op: OP_VCMD.DRAW_TEXT,
        rect: [16, 80, 140, 28],
        text: makeText('Vector Text', 16),
      },
      {
        op: OP_VCMD.DRAW_IMAGE,
        imageId: 7,
        renderingMode: OP_IMAGE_RENDERING.TEMPLATE,
        tint: [0.2, 0.8, 0.4, 1],
        rect: [120, 16, 32, 24],
      },
      { op: OP_VCMD.RESTORE },
      { op: OP_VCMD.RESTORE },
    ];

    const ops: CommitOp[] = [
      { op: 'create', id: 1, kind: OP_KIND.ROOT },
      { op: 'setLayer', id: 1, fields: rectFields(0, 0, 200, 160, [0, 0, 0, 1]) },
      { op: 'create', id: 2, kind: OP_KIND.LAYER },
      { op: 'setLayer', id: 2, fields: rectFields(0, 0, 200, 160, [0, 0, 0, 0]) },
      { op: 'insert', parent: 1, id: 2, index: 0 },
      { op: 'setContent', id: 2, content: { kind: OP_CONTENT.CANVAS, commands } },
    ];

    const bytes = encodeCommit({ sequence: 1, ops });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint16(4, true)).toBe(OP_COMMIT.VERSION_MAJOR);
    expect(view.getUint16(6, true)).toBe(OP_COMMIT.VERSION_MINOR);

    const decoded = decodeCommit(bytes);
    expect(decoded.ops.length).toBe(ops.length);
    const setContent = decoded.ops[5]!;
    expect(setContent.op).toBe('setContent');
    if (setContent.op === 'setContent') {
      expect(setContent.content.kind).toBe(OP_CONTENT.CANVAS);
      if (setContent.content.kind === OP_CONTENT.CANVAS) {
        expect(setContent.content.commands).toEqual(commands);
      }
    }

    const fastApplier = new SceneCommitApplier();
    fastApplier.applyBytes(bytes);
    const refApplier = new SceneCommitApplier();
    refApplier.applyCommit(decoded);

    const fastScene = fastApplier.toSceneInput();
    const refScene = refApplier.toSceneInput();
    expect(fastScene).not.toBeNull();
    expect(fastScene).toEqual(refScene);

    const canvasNode = fastScene!.children?.[0];
    expect(canvasNode?.vectorDrawList).toBeDefined();
    expect(canvasNode!.vectorDrawList!.ops.length).toBeGreaterThan(0);
  });
});

describe('OP_VCMD.FILL_GRADIENT', () => {
  const W = 100;
  const H = 100;
  const gradientCommit = (command: CommitVectorCommand) =>
    encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0, 0, 0, 1]) },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        { op: 'setLayer', id: 2, fields: rectFields(0, 0, W, H, [0, 0, 0, 0]) },
        { op: 'insert', parent: 1, id: 2, index: 0 },
        { op: 'setContent', id: 2, content: { kind: OP_CONTENT.CANVAS, commands: [command] } },
      ],
    });
  const linear: CommitVectorCommand = {
    op: OP_VCMD.FILL_GRADIENT,
    gradientKind: OP_GRADIENT.LINEAR,
    geometry: [0, 0, 0, H],
    fillRule: OP_FILL_RULE.NONZERO,
    stops: [
      { location: 0, color: [1, 0, 0, 1] },
      { location: 1, color: [0, 0, 1, 1] },
    ],
    path: rectPath(0, 0, W, H),
  };
  const radial: CommitVectorCommand = {
    op: OP_VCMD.FILL_GRADIENT,
    gradientKind: OP_GRADIENT.RADIAL,
    geometry: [50, 50, 10, 40],
    fillRule: OP_FILL_RULE.NONZERO,
    stops: [
      { location: 0, color: [1, 1, 1, 1] },
      { location: 1, color: [1, 1, 1, 0] },
    ],
    path: rectPath(0, 0, W, H),
  };

  test('a gradient fill stays one path op with a gradient paint', () => {
    const fillOf = (command: CommitVectorCommand) => {
      const applier = new SceneCommitApplier();
      applier.applyBytes(gradientCommit(command));
      const ops = applier.toSceneInput()!.children![0]!.vectorDrawList!.ops;
      expect(ops.length).toBe(1);
      const op = ops[0]!;
      if (op.type !== 'path') throw new Error(`expected a path op, got ${op.type}`);
      return op.paint?.fill;
    };
    expect(fillOf(linear)).toEqual({
      kind: 'linearGradient',
      units: 'userSpaceOnUse',
      x1: 0,
      y1: 0,
      x2: 0,
      y2: H,
      stops: [
        { offset: 0, color: 'rgba(255, 0, 0, 1)' },
        { offset: 1, color: 'rgba(0, 0, 255, 1)' },
      ],
    });
    expect(fillOf(radial)).toEqual({
      kind: 'radialGradient',
      units: 'userSpaceOnUse',
      cx: 50,
      cy: 50,
      r: 40,
      stops: [
        { offset: 0.25, color: 'rgba(255, 255, 255, 1)' },
        { offset: 1, color: 'rgba(255, 255, 255, 0)' },
      ],
    });
  });

  test('the native compositor interpolates linear and radial stops', () => {
    const pixelsOf = (command: CommitVectorCommand) => {
      const session = new NativeCompositorSession({ width: W, height: H, scale: 1 });
      try {
        session.commitAndRender(gradientCommit(command), 0);
        return Uint8Array.from(session.readPixels());
      } finally {
        session.destroy();
      }
    };
    const at = (px: Uint8Array, x: number, y: number, channel: number) => px[(y * W + x) * 4 + channel]!;

    const lin = pixelsOf(linear);
    for (const y of [5, 50, 95]) {
      const t = (y + 0.5) / H;
      expect(Math.abs(at(lin, 50, y, 0) - 255 * (1 - t))).toBeLessThanOrEqual(2);
      expect(Math.abs(at(lin, 50, y, 2) - 255 * t)).toBeLessThanOrEqual(2);
    }
    const rad = pixelsOf(radial);
    expect(at(rad, 55, 50, 0)).toBe(255);
    expect(Math.abs(at(rad, 75, 50, 0) - 127)).toBeLessThanOrEqual(6);
    expect(at(rad, 95, 50, 0)).toBe(0);
  });
});

describe('Native C++ compositor Canvas OPCM rasterization', () => {
  test('happy path: Bézier fill + stroke + drawLayer + clipped transforms rasterize with < 0.5% diff against reference', () => {
    expect(isNativeCompositorAvailable()).toBe(true);
    const W = 160;
    const H = 160;

    const bezierStroke: PathElement[] = [
      { verb: OP_PATH.MOVE, points: [[16, 120]] },
      { verb: OP_PATH.CUBIC, points: [[56, 96], [104, 144], [144, 120]] },
    ];

    const canvasCommands: CommitVectorCommand[] = [
      {
        op: OP_VCMD.FILL_PATH,
        fill: [1, 0, 0, 1],
        fillRule: OP_FILL_RULE.NONZERO,
        path: rectPath(16, 16, 48, 48),
      },
      { op: OP_VCMD.SAVE_LAYER, opacity: 1.0, blendMode: 0 },
      {
        op: OP_VCMD.CLIP_PATH,
        fillRule: OP_FILL_RULE.NONZERO,
        clipFlags: 0,
        path: rectPath(80, 16, 64, 64),
      },
      { op: OP_VCMD.TRANSFORM, matrix: [1, 0, 0, 1, 64, 0] },
      {
        op: OP_VCMD.FILL_PATH,
        fill: [0, 1, 0, 1],
        fillRule: OP_FILL_RULE.NONZERO,
        path: rectPath(0, 16, 96, 96),
      },
      { op: OP_VCMD.RESTORE },
      {
        op: OP_VCMD.STROKE_PATH,
        stroke: [0, 0, 1, 1],
        lineWidth: 4,
        lineCap: OP_LINE_CAP.ROUND,
        lineJoin: OP_LINE_JOIN.ROUND,
        miterLimit: 10,
        dashPhase: 0,
        dashes: [],
        path: bezierStroke,
      },
      {
        op: OP_VCMD.DRAW_TEXT,
        rect: [16, 92, 128, 20],
        text: makeText('OPCM', 14),
      },
      {
        op: OP_VCMD.DRAW_IMAGE,
        imageId: 0,
        renderingMode: OP_IMAGE_RENDERING.TEMPLATE,
        tint: [1, 1, 0, 1],
        rect: [120, 130, 20, 16],
      },
    ];

    const canvasBytes = encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0, 0, 0, 1]) },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        { op: 'setLayer', id: 2, fields: rectFields(0, 0, W, H, [0, 0, 0, 0]) },
        { op: 'insert', parent: 1, id: 2, index: 0 },
        { op: 'setContent', id: 2, content: { kind: OP_CONTENT.CANVAS, commands: canvasCommands } },
      ],
    });

    const refCanvasCommands: CommitVectorCommand[] = [
      {
        op: OP_VCMD.FILL_PATH,
        fill: [1, 0, 0, 1],
        fillRule: OP_FILL_RULE.NONZERO,
        path: rectPath(16, 16, 48, 48),
      },
      {
        op: OP_VCMD.FILL_PATH,
        fill: [0, 1, 0, 1],
        fillRule: OP_FILL_RULE.NONZERO,
        path: rectPath(80, 16, 64, 64),
      },
      {
        op: OP_VCMD.STROKE_PATH,
        stroke: [0, 0, 1, 1],
        lineWidth: 4,
        lineCap: OP_LINE_CAP.ROUND,
        lineJoin: OP_LINE_JOIN.ROUND,
        miterLimit: 10,
        dashPhase: 0,
        dashes: [],
        path: bezierStroke,
      },
      {
        op: OP_VCMD.DRAW_TEXT,
        rect: [16, 92, 128, 20],
        text: makeText('OPCM', 14),
      },
      {
        op: OP_VCMD.DRAW_IMAGE,
        imageId: 0,
        renderingMode: OP_IMAGE_RENDERING.TEMPLATE,
        tint: [1, 1, 0, 1],
        rect: [120, 130, 20, 16],
      },
    ];
    const refBytes = encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0, 0, 0, 1]) },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        { op: 'setLayer', id: 2, fields: rectFields(0, 0, W, H, [0, 0, 0, 0]) },
        { op: 'insert', parent: 1, id: 2, index: 0 },
        { op: 'setContent', id: 2, content: { kind: OP_CONTENT.CANVAS, commands: refCanvasCommands } },
      ],
    });

    const sessA = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    const sessB = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      sessA.commitAndRender(canvasBytes, 0);
      sessB.commitAndRender(refBytes, 0);
      const pxA = sessA.readPixels();
      const pxB = sessB.readPixels();
      expect(pxA.length).toBe(W * H * 4);
      expect(pxB.length).toBe(W * H * 4);

      let diffPixels = 0;
      for (let i = 0; i < pxA.length; i += 4) {
        const dr = Math.abs(pxA[i]! - pxB[i]!);
        const dg = Math.abs(pxA[i + 1]! - pxB[i + 1]!);
        const db = Math.abs(pxA[i + 2]! - pxB[i + 2]!);
        const da = Math.abs(pxA[i + 3]! - pxB[i + 3]!);
        if (Math.max(dr, dg, db, da) > 2) {
          diffPixels++;
        }
      }
      const diffPercent = (diffPixels / (W * H)) * 100;
      console.log(`[canvas-opcm] pixel diff vs reference: ${diffPercent.toFixed(4)}% (${diffPixels}/${W * H})`);
      expect(diffPercent).toBeLessThan(0.5);

      const idxInside = (40 * W + 110) * 4;
      expect(pxA[idxInside + 1]!).toBeGreaterThan(240);
      const idxOutside = (40 * W + 70) * 4;
      expect(pxA[idxOutside]!).toBeLessThan(10);
      expect(pxA[idxOutside + 1]!).toBeLessThan(10);
      expect(pxA[idxOutside + 2]!).toBeLessThan(10);
    } finally {
      sessA.destroy();
      sessB.destroy();
    }
  });

  test('edge cases: empty paths, nested clipToLayer isolation, and zero-size bounds render with zero crashes', () => {
    expect(isNativeCompositorAvailable()).toBe(true);
    const W = 128;
    const H = 128;

    const edgeCommands: CommitVectorCommand[] = [
      { op: OP_VCMD.FILL_PATH, fill: [1, 0, 0, 1], fillRule: OP_FILL_RULE.NONZERO, path: [] },
      {
        op: OP_VCMD.STROKE_PATH,
        stroke: [0, 1, 0, 1],
        lineWidth: 2,
        lineCap: OP_LINE_CAP.BUTT,
        lineJoin: OP_LINE_JOIN.MITER,
        miterLimit: 10,
        dashPhase: 0,
        dashes: [],
        path: [],
      },
      { op: OP_VCMD.SAVE_LAYER, opacity: 0.8, blendMode: 0 },
      { op: OP_VCMD.CLIP_PATH, fillRule: OP_FILL_RULE.NONZERO, clipFlags: 0, path: rectPath(10, 10, 40, 40) },
      { op: OP_VCMD.SAVE_LAYER, opacity: 0.5, blendMode: 0 },
      {
        op: OP_VCMD.CLIP_PATH,
        fillRule: OP_FILL_RULE.EVEN_ODD,
        clipFlags: OP_CLIP_FLAG.INVERSE,
        path: rectPath(20, 20, 10, 10),
      },
      { op: OP_VCMD.FILL_PATH, fill: [0, 0.5, 1, 1], fillRule: OP_FILL_RULE.NONZERO, path: rectPath(0, 0, 128, 128) },
      { op: OP_VCMD.RESTORE },
      { op: OP_VCMD.RESTORE },
    ];

    const bytes = encodeCommit({
      sequence: 1,
      ops: [
        { op: 'create', id: 1, kind: OP_KIND.ROOT },
        { op: 'setLayer', id: 1, fields: rectFields(0, 0, W, H, [0, 0, 0, 1]) },
        { op: 'create', id: 2, kind: OP_KIND.LAYER },
        { op: 'setLayer', id: 2, fields: rectFields(0, 0, 0, 0, [0, 0, 0, 0]) },
        { op: 'insert', parent: 1, id: 2, index: 0 },
        { op: 'setContent', id: 2, content: { kind: OP_CONTENT.CANVAS, commands: edgeCommands } },
        { op: 'create', id: 3, kind: OP_KIND.LAYER },
        { op: 'setLayer', id: 3, fields: rectFields(0, 0, W, H, [0, 0, 0, 0]) },
        { op: 'insert', parent: 1, id: 3, index: 1 },
        { op: 'setContent', id: 3, content: { kind: OP_CONTENT.CANVAS, commands: edgeCommands } },
      ],
    });

    const session = new NativeCompositorSession({ width: W, height: H, scale: 1 });
    try {
      session.commitAndRender(bytes, 0);
      const px = session.readPixels();
      expect(px.length).toBe(W * H * 4);
      const outIdx = (90 * W + 90) * 4;
      expect(px[outIdx]!).toBe(0);
      expect(px[outIdx + 1]!).toBe(0);
      expect(px[outIdx + 2]!).toBe(0);
      const holeIdx = (25 * W + 25) * 4;
      expect(px[holeIdx + 2]!).toBe(0);
      const inIdx = (15 * W + 15) * 4;
      expect(px[inIdx + 2]!).toBeGreaterThan(50);
    } finally {
      session.destroy();
    }
  });
});
