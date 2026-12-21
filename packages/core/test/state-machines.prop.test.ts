import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { OverlayStack, type OverlayKind } from '../src/overlay-stack.ts';
import { FocusManager, getFocusNodeKey } from '../src/focus-manager.ts';
import {
  computeVirtualWindow,
  stepScrollMomentum,
  type ScrollMomentumState,
} from '../src/scroll-physics.ts';
import { DeferredSDKRegistry } from '../src/deferred-sdk.ts';
import type { LayoutNode, SceneNodeInput } from '../src/scene.ts';

const NUM_RUNS = 150;

const DEFAULT_BASE_Z_INDEX: Record<OverlayKind, number> = {
  modal: 1000,
  sheet: 1050,
  alert: 1100,
};

const overlayNode = (id: string): SceneNodeInput => ({
  type: 'View',
  testID: `overlay-${id}`,
  style: { width: 100, height: 100 },
});

// ============================================================================
// 1. OverlayStack stateful model-based tests (fc.commands)
// ============================================================================

interface OverlayModelEntry {
  id: string;
  kind: OverlayKind;
  zIndex?: number;
}

interface OverlayModel {
  stack: OverlayModelEntry[];
}

class PushOverlayCmd implements fc.Command<OverlayModel, OverlayStack> {
  constructor(
    readonly id: string,
    readonly kind: OverlayKind,
    readonly zIndex: number | undefined
  ) {}

  check(): boolean {
    return true;
  }

  run(model: OverlayModel, real: OverlayStack): void {
    const existingIdx = model.stack.findIndex((e) => e.id === this.id);
    if (existingIdx >= 0) {
      model.stack.splice(existingIdx, 1);
    }
    model.stack.push({ id: this.id, kind: this.kind, zIndex: this.zIndex });

    real.push({
      id: this.id,
      kind: this.kind,
      node: overlayNode(this.id),
      ...(this.zIndex !== undefined ? { zIndex: this.zIndex } : {}),
    });

    assertOverlayInvariants(model, real);
  }

  toString(): string {
    return `push(${this.id}, ${this.kind}, z=${this.zIndex})`;
  }
}

class DismissOverlayCmd implements fc.Command<OverlayModel, OverlayStack> {
  constructor(readonly id: string) {}

  check(): boolean {
    return true;
  }

  run(model: OverlayModel, real: OverlayStack): void {
    const idx = model.stack.findIndex((e) => e.id === this.id);
    const expected = idx >= 0 ? model.stack.splice(idx, 1)[0]! : null;
    const actual = real.dismiss(this.id);

    expect(actual?.id ?? null).toBe(expected?.id ?? null);
    assertOverlayInvariants(model, real);
  }

  toString(): string {
    return `dismiss(${this.id})`;
  }
}

class DismissTopOverlayCmd implements fc.Command<OverlayModel, OverlayStack> {
  check(): boolean {
    return true;
  }

  run(model: OverlayModel, real: OverlayStack): void {
    const expected = model.stack.pop() ?? null;
    const actual = real.dismissTop();

    expect(actual?.id ?? null).toBe(expected?.id ?? null);
    assertOverlayInvariants(model, real);
  }

  toString(): string {
    return 'dismissTop()';
  }
}

class ClearOverlaysCmd implements fc.Command<OverlayModel, OverlayStack> {
  check(): boolean {
    return true;
  }

  run(model: OverlayModel, real: OverlayStack): void {
    model.stack.length = 0;
    real.clear();
    assertOverlayInvariants(model, real);
  }

  toString(): string {
    return 'clear()';
  }
}

function assertOverlayInvariants(model: OverlayModel, real: OverlayStack): void {
  expect(real.size).toBe(model.stack.length);
  expect(real.hasActiveOverlay).toBe(real.size > 0);

  const expectedTop = model.stack.length > 0 ? model.stack[model.stack.length - 1]! : null;
  expect(real.top?.id ?? null).toBe(expectedTop?.id ?? null);

  const entries = real.getEntries();
  expect(entries.length).toBe(real.size);

  // Unique IDs
  const ids = entries.map((e) => e.id);
  expect(new Set(ids).size).toBe(ids.length);

  // Deterministic ascending paint order matching model
  const expectedOrder = model.stack
    .map((entry, idx) => ({
      id: entry.id,
      idx,
      z: entry.zIndex ?? DEFAULT_BASE_Z_INDEX[entry.kind] + idx * 10,
    }))
    .sort((a, b) => (a.z !== b.z ? a.z - b.z : a.idx - b.idx));

  expect(ids).toEqual(expectedOrder.map((e) => e.id));

  // Effective z-indices in returned paint order match non-decreasing z when explicit zIndex is computed
  const returnedZ = entries.map((e) => {
    const origIdx = model.stack.findIndex((m) => m.id === e.id);
    return e.zIndex ?? DEFAULT_BASE_Z_INDEX[e.kind] + origIdx * 10;
  });
  for (let i = 1; i < returnedZ.length; i++) {
    expect(returnedZ[i]!).toBeGreaterThanOrEqual(returnedZ[i - 1]!);
  }
}

// ============================================================================
// 2. FocusManager stateful model-based tests (fc.commands)
// ============================================================================

interface FocusHarness {
  fm: FocusManager;
  registered: Map<string, LayoutNode>;
  order: string[];
  root: LayoutNode;
  rebuildRoot(): LayoutNode;
}

interface FocusModel {
  registered: string[];
  focusedId: string | null;
}

function makeLayoutNode(
  type: string,
  testID: string,
  width: number,
  height: number,
  extra: Record<string, unknown> = {}
): LayoutNode {
  const rect = { x: 0, y: 0, width, height };
  return {
    type,
    testID,
    x: 0,
    y: 0,
    width,
    height,
    modelRect: rect,
    presentationRect: rect,
    presentationTransform: {
      translateX: 0,
      translateY: 0,
      scale: 1,
      scaleX: 1,
      scaleY: 1,
      rotate: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      opacity: 1,
    },
    style: {},
    children: [],
    ...extra,
  };
}

function createFocusHarness(): FocusHarness {
  const fm = new FocusManager();
  const registered = new Map<string, LayoutNode>();
  const order: string[] = [];
  const root = makeLayoutNode('View', 'root', 393, 852);

  return {
    fm,
    registered,
    order,
    root,
    rebuildRoot() {
      root.children = order.map((id) => registered.get(id)!);
      return root;
    },
  };
}

function assertFocusInvariants(model: FocusModel, harness: FocusHarness): void {
  const { fm, order, registered } = harness;
  const regSet = new Set(order);

  // Model and harness registered sets agree
  expect(order).toEqual(model.registered);
  expect(registered.size).toBe(model.registered.length);

  // Focused ID always exists in registered set or is null
  if (fm.focusedNodeKey !== null) {
    expect(fm.focusedNodeKey.startsWith('id:')).toBe(true);
    const id = fm.focusedNodeKey.slice(3);
    expect(regSet.has(id)).toBe(true);
    expect(fm.focusedTestID).toBe(id);
  } else {
    expect(fm.focusedTestID).toBeNull();
  }

  // Matches model
  const expectedKey = model.focusedId === null ? null : `id:${model.focusedId}`;
  expect(fm.focusedNodeKey).toBe(expectedKey);

  // Exactly 0 or 1 node in synced tree has focused === true
  const focusedNodes = (harness.root.children ?? []).filter((n) => n.focused === true);
  if (fm.focusedNodeKey === null) {
    expect(focusedNodes.length).toBe(0);
  } else {
    expect(focusedNodes.length).toBe(1);
    expect(getFocusNodeKey(focusedNodes[0]!)).toBe(fm.focusedNodeKey);
  }
}

class RegisterFocusCmd implements fc.Command<FocusModel, FocusHarness> {
  constructor(readonly id: string) {}

  check(): boolean {
    return true;
  }

  run(model: FocusModel, harness: FocusHarness): void {
    if (!model.registered.includes(this.id)) {
      model.registered.push(this.id);
      const node = makeLayoutNode('TextInput', this.id, 200, 44, {
        text: '',
        editable: true,
      });
      harness.registered.set(this.id, node);
      harness.order.push(this.id);
    }
    harness.fm.syncNodeFocusProps(harness.rebuildRoot());
    assertFocusInvariants(model, harness);
  }

  toString(): string {
    return `register(${this.id})`;
  }
}

class UnregisterFocusCmd implements fc.Command<FocusModel, FocusHarness> {
  constructor(readonly id: string) {}

  check(): boolean {
    return true;
  }

  run(model: FocusModel, harness: FocusHarness): void {
    const idx = model.registered.indexOf(this.id);
    if (idx >= 0) {
      model.registered.splice(idx, 1);
      harness.order.splice(idx, 1);
      harness.registered.delete(this.id);
      if (model.focusedId === this.id) {
        model.focusedId = null;
      }
    }
    // syncNodeFocusProps must clear dangling focus when the focused node leaves the tree
    harness.fm.syncNodeFocusProps(harness.rebuildRoot());
    assertFocusInvariants(model, harness);
  }

  toString(): string {
    return `unregister(${this.id})`;
  }
}

class FocusNodeCmd implements fc.Command<FocusModel, FocusHarness> {
  constructor(readonly id: string) {}

  check(): boolean {
    return true;
  }

  run(model: FocusModel, harness: FocusHarness): void {
    const node = harness.registered.get(this.id);
    if (node) {
      const prev =
        harness.fm.focusedTestID !== null
          ? (harness.registered.get(harness.fm.focusedTestID) ?? null)
          : null;
      harness.fm.focus(node, `id:${this.id}`, 0, prev);
      model.focusedId = this.id;
    }
    harness.fm.syncNodeFocusProps(harness.rebuildRoot());
    assertFocusInvariants(model, harness);
  }

  toString(): string {
    return `focus(${this.id})`;
  }
}

class BlurFocusCmd implements fc.Command<FocusModel, FocusHarness> {
  check(): boolean {
    return true;
  }

  run(model: FocusModel, harness: FocusHarness): void {
    const prev =
      harness.fm.focusedTestID !== null
        ? (harness.registered.get(harness.fm.focusedTestID) ?? null)
        : null;
    harness.fm.blur(prev);
    model.focusedId = null;
    harness.fm.syncNodeFocusProps(harness.rebuildRoot());
    assertFocusInvariants(model, harness);
  }

  toString(): string {
    return 'blur()';
  }
}

class MoveFocusCmd implements fc.Command<FocusModel, FocusHarness> {
  constructor(readonly delta: 1 | -1) {}

  check(): boolean {
    return true;
  }

  run(model: FocusModel, harness: FocusHarness): void {
    const n = model.registered.length;
    if (n === 0) {
      harness.fm.blur();
      model.focusedId = null;
    } else {
      const curIdx =
        model.focusedId !== null ? model.registered.indexOf(model.focusedId) : -1;
      const nextIdx =
        curIdx < 0
          ? this.delta > 0
            ? 0
            : n - 1
          : (curIdx + this.delta + n) % n;
      const nextId = model.registered[nextIdx]!;
      const prev =
        harness.fm.focusedTestID !== null
          ? (harness.registered.get(harness.fm.focusedTestID) ?? null)
          : null;
      harness.fm.focus(harness.registered.get(nextId)!, `id:${nextId}`, 0, prev);
      model.focusedId = nextId;
    }
    harness.fm.syncNodeFocusProps(harness.rebuildRoot());
    assertFocusInvariants(model, harness);
  }

  toString(): string {
    return this.delta > 0 ? 'moveNext()' : 'movePrev()';
  }
}

// ============================================================================
// Tests
// ============================================================================

describe('OverlayStack stateful properties (fast-check)', () => {
  const idArb = fc.constantFrom('m1', 'm2', 's1', 's2', 'a1', 'a2', 'x', 'y');
  const kindArb = fc.constantFrom<OverlayKind>('modal', 'sheet', 'alert');
  const zArb = fc.option(fc.integer({ min: 0, max: 2000 }), { nil: undefined });

  const commandArbs = [
    fc.tuple(idArb, kindArb, zArb).map(([id, kind, z]) => new PushOverlayCmd(id, kind, z)),
    idArb.map((id) => new DismissOverlayCmd(id)),
    fc.constant(new DismissTopOverlayCmd()),
    fc.constant(new ClearOverlaysCmd()),
  ];

  test('push/dismiss/dismissTop/clear maintain unique IDs, paint order, size & top invariants', () => {
    fc.assert(
      fc.property(fc.commands(commandArbs, { maxCommands: 60 }), (cmds) => {
        const s = () => ({
          model: { stack: [] },
          real: new OverlayStack(),
        });
        fc.modelRun(s, cmds);
      }),
      { numRuns: NUM_RUNS }
    );
  });
});

describe('FocusManager stateful properties (fast-check)', () => {
  const idArb = fc.constantFrom('f1', 'f2', 'f3', 'f4', 'f5', 'f6');

  const commandArbs = [
    idArb.map((id) => new RegisterFocusCmd(id)),
    idArb.map((id) => new UnregisterFocusCmd(id)),
    idArb.map((id) => new FocusNodeCmd(id)),
    fc.constant(new BlurFocusCmd()),
    fc.constant(new MoveFocusCmd(1)),
    fc.constant(new MoveFocusCmd(-1)),
  ];

  test('register/unregister/focus/blur/moveNext/movePrev never leave dangling focus', () => {
    fc.assert(
      fc.property(fc.commands(commandArbs, { maxCommands: 60 }), (cmds) => {
        const s = () => ({
          model: { registered: [], focusedId: null },
          real: createFocusHarness(),
        });
        fc.modelRun(s, cmds);
      }),
      { numRuns: NUM_RUNS }
    );
  });
});

describe('scroll-physics.ts properties (fast-check)', () => {
  test('computeVirtualWindow (uniform itemSize) satisfies index and spacer bounds', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2000 }),
        fc.double({ min: -5000, max: 50000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -100, max: 4000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1, max: 300, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 400, noNaN: true, noDefaultInfinity: true }),
        (itemCount, scrollOffset, viewportSize, itemSize, gap, overscan, headerSize) => {
          const res = computeVirtualWindow({
            itemCount,
            scrollOffset,
            viewportSize,
            itemSize,
            gap,
            overscan,
            headerSize,
          });

          expect(res.totalCount).toBe(itemCount);
          expect(Number.isFinite(res.totalContentSize)).toBe(true);
          expect(Number.isFinite(res.leadingSpacerSize)).toBe(true);
          expect(Number.isFinite(res.trailingSpacerSize)).toBe(true);
          expect(res.leadingSpacerSize).toBeGreaterThanOrEqual(0);
          expect(res.trailingSpacerSize).toBeGreaterThanOrEqual(0);

          if (res.visibleCount === 0) {
            expect(res.startIndex).toBe(0);
            expect(res.endIndex).toBe(-1);
          } else {
            expect(res.startIndex).toBeGreaterThanOrEqual(0);
            expect(res.startIndex).toBeLessThanOrEqual(res.endIndex);
            expect(res.endIndex).toBeLessThan(itemCount);
            expect(res.visibleCount).toBe(res.endIndex - res.startIndex + 1);
          }
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  test('computeVirtualWindow (variable itemSize array) satisfies index and spacer bounds', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 1, max: 200, noNaN: true, noDefaultInfinity: true }), {
          minLength: 0,
          maxLength: 200,
        }),
        fc.double({ min: -2000, max: 30000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -50, max: 2000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 40, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 400, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 300, noNaN: true, noDefaultInfinity: true }),
        (sizes, scrollOffset, viewportSize, gap, overscan, headerSize) => {
          const itemCount = sizes.length;
          const res = computeVirtualWindow({
            itemCount,
            scrollOffset,
            viewportSize,
            itemSize: sizes,
            gap,
            overscan,
            headerSize,
          });

          expect(res.totalCount).toBe(itemCount);
          expect(res.leadingSpacerSize).toBeGreaterThanOrEqual(0);
          expect(res.trailingSpacerSize).toBeGreaterThanOrEqual(0);
          expect(Number.isFinite(res.leadingSpacerSize)).toBe(true);
          expect(Number.isFinite(res.trailingSpacerSize)).toBe(true);

          if (res.visibleCount === 0) {
            expect(res.startIndex).toBe(0);
            expect(res.endIndex).toBe(-1);
          } else {
            expect(res.startIndex).toBeGreaterThanOrEqual(0);
            expect(res.startIndex).toBeLessThanOrEqual(res.endIndex);
            expect(res.endIndex).toBeLessThan(itemCount);
            expect(res.visibleCount).toBe(res.endIndex - res.startIndex + 1);
          }
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  test('stepScrollMomentum produces finite outputs and settles within bounded frames', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -500, max: 5000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -50000, max: 50000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 4000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 50, max: 1200, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1 / 240, max: 0.25, noNaN: true, noDefaultInfinity: true }),
        (offset, velocity, minScroll, span, viewportSize, dtSec) => {
          const maxScroll = minScroll + span;
          let state: ScrollMomentumState = {
            offset,
            velocity,
            minScroll,
            maxScroll,
            viewportSize,
            settled: false,
            dragging: false,
          };

          const maxSteps = Math.ceil(20 / Math.min(dtSec, 0.25)) + 50;
          for (let i = 0; i < maxSteps && !state.settled; i++) {
            state = stepScrollMomentum(state, dtSec);
            expect(Number.isFinite(state.offset)).toBe(true);
            expect(Number.isFinite(state.velocity)).toBe(true);
          }

          expect(state.settled).toBe(true);
          expect(state.velocity).toBe(0);
          // stepScrollMomentum rounds output offsets to 3 decimal places (0.001 px tolerance)
          expect(state.offset).toBeGreaterThanOrEqual(minScroll - 0.001);
          expect(state.offset).toBeLessThanOrEqual(maxScroll + 0.001);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});

describe('DeferredSDKRegistry DAG & cycle properties (fast-check)', () => {
  const dagArb = fc
    .integer({ min: 1, max: 10 })
    .chain((count) =>
      fc
        .tuple(
          ...Array.from({ length: count }, (_, i) =>
            i === 0
              ? fc.constant<number[]>([])
              : fc.uniqueArray(fc.integer({ min: 0, max: i - 1 }), { maxLength: i })
          )
        )
        .map((deps) => ({ count, deps }))
    );

  test('acyclic DAGs resolve all transitive dependencies in strict topological order', async () => {
    await fc.assert(
      fc.asyncProperty(dagArb, async ({ count, deps }) => {
        const registry = new DeferredSDKRegistry();
        const idOf = (i: number) => `mod_${i}`;

        for (let i = 0; i < count; i++) {
          registry.register({
            id: idOf(i),
            tier: 'deferred',
            byteSize: 16,
            dependencies: deps[i]!.map(idOf),
            loader: async () => {
              await Promise.resolve();
              return { id: idOf(i) };
            },
          });
        }

        const results = await Promise.all(
          Array.from({ length: count }, (_, i) => registry.resolve(idOf(i)))
        );
        expect(results.length).toBe(count);

        const order = registry.getLoadOrder();
        expect(order.length).toBe(count);
        expect(new Set(order).size).toBe(count);

        const pos = new Map(order.map((id, idx) => [id, idx]));
        for (let i = 0; i < count; i++) {
          const uPos = pos.get(idOf(i))!;
          for (const d of deps[i]!) {
            const vPos = pos.get(idOf(d))!;
            expect(vPos).toBeLessThan(uPos);
          }
        }
      }),
      { numRuns: NUM_RUNS }
    );
  });

  test('cyclic graphs (including concurrent resolves) always reject rather than deadlock', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 6 }),
        fc.boolean(),
        async (cycleLen, withGatedLeaf) => {
          const registry = new DeferredSDKRegistry();
          const gate = Promise.withResolvers<void>();

          if (withGatedLeaf) {
            registry.register({
              id: 'gated_leaf',
              tier: 'deferred',
              byteSize: 8,
              loader: async () => {
                await gate.promise;
                return { leaf: true };
              },
            });
          }

          for (let i = 0; i < cycleLen; i++) {
            const next = (i + 1) % cycleLen;
            const deps = withGatedLeaf
              ? ['gated_leaf', `cyc_${next}`]
              : [`cyc_${next}`];
            registry.register({
              id: `cyc_${i}`,
              tier: 'deferred',
              byteSize: 16,
              dependencies: deps,
              loader: async () => {
                await Promise.resolve();
                return { id: `cyc_${i}` };
              },
            });
          }

          const promises = Array.from({ length: cycleLen }, (_, i) =>
            registry.resolve(`cyc_${i}`)
          );
          if (withGatedLeaf) {
            gate.resolve();
          }

          let timer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('deadlock detected')), 1000);
          });

          try {
            const outcomes = await Promise.race([Promise.allSettled(promises), timeout]);
            for (const outcome of outcomes) {
              expect(outcome.status).toBe('rejected');
              if (outcome.status === 'rejected') {
                expect(String(outcome.reason)).toMatch(/cyclic dependency/i);
              }
            }
          } finally {
            clearTimeout(timer);
          }
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});
