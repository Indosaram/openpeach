/**
 * @openpeach/react-native — Declarative Reanimated Graph Compiler for `native/compositor/`
 *
 * Compiles declarative Reanimated `useSharedValue`, `useDerivedValue`, `useAnimatedStyle`,
 * `withTiming`, `withSpring`, `withDecay`, and `interpolate` graphs directly into:
 *   1. Binary OPCM `OP_CODE_ADD_ANIMATION` / `OP_CODE_REMOVE_ANIMATION` curves evaluated
 *      natively inside `native/compositor/` at 120Hz (zero JS re-entry on steady frames).
 *   2. Compositor-side shared-value bindings (`op_comp_bind_shared_value`) polling lock-free
 *      `SharedArrayBuffer` slots written by `ReanimatedWorkletRuntime` (Bun `Worker`).
 *   3. Exact `cancelAnimation(sv)` halting at the live compositor `presentation()` value.
 */

import {
  encodeCommit,
  OP_ANIM,
  OP_ANIM_FLAG,
  OP_CALCULATION,
  OP_COMPONENT,
  OP_FIELD,
  OP_FILL_MODE,
  OP_VT,
  type CommitAnimation,
  type CommitOp,
  type Quad,
} from '../../core/src/scene-commit-format.ts';
import {
  OP_COMP_EXTRAPOLATE,
  OP_COMP_SV_OP,
  type NativeCompositorSession,
  type NativeLayerPresentation,
} from '../../core/src/compositor-ffi.ts';
import {
  Extrapolation,
  getSharedValueAnimationMeta,
  registerSharedValueCancelHook,
  subscribeSharedValueAnimation,
  type DeclarativeAnimationSpec,
  type ExtrapolationConfig,
  type ExtrapolationType,
  type SharedValue,
} from './bridges/reanimated.ts';
import type { ReanimatedWorkletRuntime } from './reanimated-worklet-runtime.ts';

export type ReanimatedLayerProperty =
  | 'opacity'
  | 'translateX'
  | 'translateY'
  | 'translateZ'
  | 'scale'
  | 'scaleX'
  | 'scaleY'
  | 'rotate'
  | 'rotateX'
  | 'rotateY'
  | 'rotateZ'
  | 'cornerRadius'
  | 'posX'
  | 'posY'
  | 'width'
  | 'height';

export interface CompiledLayerTarget {
  field: number;
  component: number;
  /** Optional scale applied when converting unit (e.g. deg -> rad). */
  unitScale?: number;
}

export function resolveLayerTarget(prop: ReanimatedLayerProperty): CompiledLayerTarget {
  switch (prop) {
    case 'opacity':
      return { field: OP_FIELD.OPACITY.id, component: OP_COMPONENT.ALL };
    case 'translateX':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.TRANSLATION_X };
    case 'translateY':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.TRANSLATION_Y };
    case 'translateZ':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.TRANSLATION_Z };
    case 'scale':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.SCALE };
    case 'scaleX':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.SCALE_X };
    case 'scaleY':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.SCALE_Y };
    case 'rotate':
    case 'rotateZ':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.ROTATION_Z };
    case 'rotateX':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.ROTATION_X };
    case 'rotateY':
      return { field: OP_FIELD.TRANSFORM.id, component: OP_COMPONENT.ROTATION_Y };
    case 'cornerRadius':
      return { field: OP_FIELD.CORNER_RADIUS.id, component: OP_COMPONENT.ALL };
    case 'posX':
      return { field: OP_FIELD.POSITION.id, component: OP_COMPONENT.X };
    case 'posY':
      return { field: OP_FIELD.POSITION.id, component: OP_COMPONENT.Y };
    case 'width':
      return { field: OP_FIELD.BOUNDS.id, component: OP_COMPONENT.WIDTH };
    case 'height':
      return { field: OP_FIELD.BOUNDS.id, component: OP_COMPONENT.HEIGHT };
  }
}

export interface DeclarativeBindingMapping {
  kind: 'identity' | 'affine' | 'interpolate';
  scale?: number;
  bias?: number;
  inputRange?: readonly number[];
  outputRange?: readonly number[];
  extrapolate?: ExtrapolationConfig;
}

function mapExtrapolationCode(ext: ExtrapolationType | undefined): number {
  if (ext === Extrapolation.CLAMP) return OP_COMP_EXTRAPOLATE.CLAMP;
  if (ext === Extrapolation.IDENTITY) return OP_COMP_EXTRAPOLATE.IDENTITY;
  return OP_COMP_EXTRAPOLATE.EXTEND;
}

function evalMappingScalar(val: number, mapping?: DeclarativeBindingMapping): number {
  if (!mapping || mapping.kind === 'identity') return val;
  if (mapping.kind === 'affine') {
    return val * (mapping.scale ?? 1) + (mapping.bias ?? 0);
  }
  const inR = mapping.inputRange ?? [];
  const outR = mapping.outputRange ?? [];
  const n = Math.min(inR.length, outR.length);
  if (n === 0) return val;
  if (n === 1) return outR[0]!;
  const extLeft =
    typeof mapping.extrapolate === 'string'
      ? mapping.extrapolate
      : (mapping.extrapolate?.extrapolateLeft ?? Extrapolation.EXTEND);
  const extRight =
    typeof mapping.extrapolate === 'string'
      ? mapping.extrapolate
      : (mapping.extrapolate?.extrapolateRight ?? Extrapolation.EXTEND);
  if (val <= inR[0]!) {
    if (extLeft === Extrapolation.CLAMP) return outR[0]!;
    if (extLeft === Extrapolation.IDENTITY) return val;
    const span = inR[1]! - inR[0]!;
    return span === 0 ? outR[0]! : outR[0]! + ((val - inR[0]!) / span) * (outR[1]! - outR[0]!);
  }
  if (val >= inR[n - 1]!) {
    if (extRight === Extrapolation.CLAMP) return outR[n - 1]!;
    if (extRight === Extrapolation.IDENTITY) return val;
    const span = inR[n - 1]! - inR[n - 2]!;
    return span === 0
      ? outR[n - 1]!
      : outR[n - 2]! + ((val - inR[n - 2]!) / span) * (outR[n - 1]! - outR[n - 2]!);
  }
  for (let i = 0; i < n - 1; i++) {
    if (val >= inR[i]! && val <= inR[i + 1]!) {
      const span = inR[i + 1]! - inR[i]!;
      return span === 0 ? outR[i + 1]! : outR[i]! + ((val - inR[i]!) / span) * (outR[i + 1]! - outR[i]!);
    }
  }
  return outR[n - 1]!;
}

/**
 * Estimates a generous settling duration (seconds) for an under/critically-damped
 * spring so `OP_ANIM.SPRING` completes smoothly in `native/compositor/`.
 */
function estimateSpringSettlingSec(mass: number, stiffness: number, damping: number): number {
  const m = Math.max(1e-4, mass);
  const k = Math.max(1e-3, stiffness);
  const c = Math.max(1e-3, damping);
  const w0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const decayRate = Math.max(0.25, zeta < 1 ? zeta * w0 : w0);
  // -ln(1e-4) / decayRate ~= 9.21 / decayRate, clamped to [0.5s, 8.0s]
  return Math.min(8.0, Math.max(0.5, 9.21 / decayRate));
}

/**
 * Compiles a declarative Reanimated animation spec (`withTiming`, `withSpring`, `withDecay`)
 * + optional `interpolate` / affine mapping into a binary `CommitAnimation` (`OP_CODE_ADD_ANIMATION`).
 */
export function compileDeclarativeSpecToCommitOp(options: {
  layerId: number;
  key: string;
  property: ReanimatedLayerProperty;
  fromValue: number;
  spec: DeclarativeAnimationSpec;
  beginTimeSec: number;
  additive?: boolean;
  mapping?: DeclarativeBindingMapping;
}): CommitAnimation {
  const target = resolveLayerTarget(options.property);
  const flags = options.additive ? OP_ANIM_FLAG.ADDITIVE : 0;
  const mapping = options.mapping;
  const isIdentityOrAffine = !mapping || mapping.kind === 'identity' || mapping.kind === 'affine';

  if (options.spec.kind === 'timing' && typeof options.spec.toValue === 'number') {
    const durationSec = Math.max(0.001, options.spec.durationMs / 1000);
    if (options.spec.bezier && isIdentityOrAffine) {
      const fromMapped = evalMappingScalar(options.fromValue, mapping);
      const toMapped = evalMappingScalar(options.spec.toValue, mapping);
      return {
        op: 'addAnimation',
        id: options.layerId,
        key: options.key,
        field: target.field,
        component: target.component,
        kind: OP_ANIM.BASIC,
        flags,
        fillMode: OP_FILL_MODE.FORWARDS,
        calculationMode: OP_CALCULATION.LINEAR,
        beginTime: options.beginTimeSec,
        duration: durationSec,
        speed: 1,
        timeOffset: 0,
        repeatCount: 1,
        repeatDuration: 0,
        timing: options.spec.bezier as Quad,
        spring: [1, 100, 10, 0],
        from: { type: OP_VT.F64, value: fromMapped },
        to: { type: OP_VT.F64, value: toMapped },
      };
    }

    // Non-bezier easing or piecewise interpolate -> sample into OP_ANIM.KEYFRAME
    const steps = 24;
    const values = [];
    const keyTimes: number[] = [];
    const timings: Quad[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const eased = options.spec.easing(t);
      const raw = options.fromValue + (options.spec.toValue - options.fromValue) * eased;
      values.push({ type: OP_VT.F64, value: evalMappingScalar(raw, mapping) });
      keyTimes.push(t);
      if (i < steps) timings.push([0, 0, 1, 1]);
    }
    return {
      op: 'addAnimation',
      id: options.layerId,
      key: options.key,
      field: target.field,
      component: target.component,
      kind: OP_ANIM.KEYFRAME,
      flags,
      fillMode: OP_FILL_MODE.FORWARDS,
      calculationMode: OP_CALCULATION.LINEAR,
      beginTime: options.beginTimeSec,
      duration: durationSec,
      speed: 1,
      timeOffset: 0,
      repeatCount: 1,
      repeatDuration: 0,
      timing: [0, 0, 1, 1],
      spring: [1, 100, 10, 0],
      keyframes: { values, keyTimes, timings },
    };
  }

  if (options.spec.kind === 'spring') {
    const { toValue, mass, stiffness, damping, velocity } = options.spec;
    const settlingSec = estimateSpringSettlingSec(mass, stiffness, damping);
    const delta = toValue - options.fromValue;
    const normVel = Math.abs(delta) > 1e-6 ? velocity / delta : 0;

    if (isIdentityOrAffine) {
      const fromMapped = evalMappingScalar(options.fromValue, mapping);
      const toMapped = evalMappingScalar(toValue, mapping);
      return {
        op: 'addAnimation',
        id: options.layerId,
        key: options.key,
        field: target.field,
        component: target.component,
        kind: OP_ANIM.SPRING,
        flags,
        fillMode: OP_FILL_MODE.FORWARDS,
        calculationMode: OP_CALCULATION.LINEAR,
        beginTime: options.beginTimeSec,
        duration: settlingSec,
        speed: 1,
        timeOffset: 0,
        repeatCount: 1,
        repeatDuration: 0,
        timing: [0, 0, 1, 1],
        spring: [mass, stiffness, damping, normVel],
        from: { type: OP_VT.F64, value: fromMapped },
        to: { type: OP_VT.F64, value: toMapped },
      };
    }

    // Piecewise interpolate on a spring -> sample exact spring into OP_ANIM.KEYFRAME
    const steps = 32;
    const w0 = Math.sqrt(stiffness / mass);
    const zeta = damping / (2 * Math.sqrt(stiffness * mass));
    const values = [];
    const keyTimes: number[] = [];
    const timings: Quad[] = [];
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const t = frac * settlingSec;
      let p: number;
      if (zeta < 1) {
        const wd = w0 * Math.sqrt(1 - zeta * zeta);
        const b = (zeta * w0 - normVel) / wd;
        p = 1 - Math.exp(-t * zeta * w0) * (Math.cos(wd * t) + b * Math.sin(wd * t));
      } else {
        const b = w0 - normVel;
        p = 1 - (1 + b * t) * Math.exp(-t * w0);
      }
      const raw = options.fromValue + delta * p;
      values.push({ type: OP_VT.F64, value: evalMappingScalar(raw, mapping) });
      keyTimes.push(frac);
      if (i < steps) timings.push([0, 0, 1, 1]);
    }
    return {
      op: 'addAnimation',
      id: options.layerId,
      key: options.key,
      field: target.field,
      component: target.component,
      kind: OP_ANIM.KEYFRAME,
      flags,
      fillMode: OP_FILL_MODE.FORWARDS,
      calculationMode: OP_CALCULATION.LINEAR,
      beginTime: options.beginTimeSec,
      duration: settlingSec,
      speed: 1,
      timeOffset: 0,
      repeatCount: 1,
      repeatDuration: 0,
      timing: [0, 0, 1, 1],
      spring: [mass, stiffness, damping, normVel],
      keyframes: { values, keyTimes, timings },
    };
  }

  // withDecay -> compile exponential decay curve into OP_ANIM.KEYFRAME
  const decay = options.spec as Extract<DeclarativeAnimationSpec, { kind: 'decay' }>;
  const lnDecel = Math.log(Math.min(0.9999, Math.max(0.1, decay.deceleration)));
  const absV0 = Math.abs(decay.velocity);
  const durationMs =
    absV0 > 1.0 ? Math.min(5000, Math.max(50, Math.log(1.0 / absV0) / lnDecel)) : 50;
  const durationSec = durationMs / 1000;
  const steps = 24;
  const values = [];
  const keyTimes: number[] = [];
  const timings: Quad[] = [];
  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const tMs = frac * durationMs;
    const factor = Math.pow(decay.deceleration, tMs);
    let pos = options.fromValue + (decay.velocity * (factor - 1)) / (1000 * lnDecel);
    if (decay.clamp && decay.clamp.length === 2) {
      pos = Math.min(decay.clamp[1], Math.max(decay.clamp[0], pos));
    }
    values.push({ type: OP_VT.F64, value: evalMappingScalar(pos, mapping) });
    keyTimes.push(frac);
    if (i < steps) timings.push([0, 0, 1, 1]);
  }
  return {
    op: 'addAnimation',
    id: options.layerId,
    key: options.key,
    field: target.field,
    component: target.component,
    kind: OP_ANIM.KEYFRAME,
    flags,
    fillMode: OP_FILL_MODE.FORWARDS,
    calculationMode: OP_CALCULATION.LINEAR,
    beginTime: options.beginTimeSec,
    duration: durationSec,
    speed: 1,
    timeOffset: 0,
    repeatCount: 1,
    repeatDuration: 0,
    timing: [0, 0, 1, 1],
    spring: [1, 100, 10, 0],
    keyframes: { values, keyTimes, timings },
  };
}

export function extractPresentationProperty(
  pres: NativeLayerPresentation,
  property: ReanimatedLayerProperty
): number {
  switch (property) {
    case 'opacity':
      return pres.opacity;
    case 'translateX':
      return pres.transform[12] ?? 0;
    case 'translateY':
      return pres.transform[13] ?? 0;
    case 'translateZ':
      return pres.transform[14] ?? 0;
    case 'scale':
    case 'scaleX':
      return pres.transform[0] ?? 1;
    case 'scaleY':
      return pres.transform[5] ?? 1;
    case 'rotate':
    case 'rotateZ':
      return Math.atan2(pres.transform[1] ?? 0, pres.transform[0] ?? 1);
    case 'posX':
      return pres.posX;
    case 'posY':
      return pres.posY;
    case 'width':
      return pres.boundsW;
    case 'height':
      return pres.boundsH;
    default:
      return 0;
  }
}

/**
 * Coordinates declarative Reanimated animation compilation + SAB shared-value
 * bindings against a live `NativeCompositorSession`.
 */
export class ReanimatedCompositorGraph {
  private readonly session: NativeCompositorSession;
  private readonly workletRuntime: ReanimatedWorkletRuntime | null;
  private commitSeq = 1000;
  private currentFrameTimeSec = 0;
  private readonly unsubs: Array<() => void> = [];

  constructor(session: NativeCompositorSession, workletRuntime?: ReanimatedWorkletRuntime) {
    this.session = session;
    this.workletRuntime = workletRuntime ?? null;
    if (this.workletRuntime) {
      this.workletRuntime.attachToCompositor(session);
    }
  }

  setFrameTimeSec(sec: number): void {
    this.currentFrameTimeSec = sec;
  }

  getFrameTimeSec(): number {
    return this.currentFrameTimeSec;
  }

  /**
   * Binds a declarative `SharedValue<number>` to a compositor layer property so any
   * `withTiming`, `withSpring`, or `withDecay` assigned to `sv` compiles directly to
   * `OP_CODE_ADD_ANIMATION` in `native/compositor/`, and `cancelAnimation(sv)` freezes
   * the layer at its exact current `presentation()` value.
   */
  bindDeclarativeSharedValue(options: {
    sv: SharedValue<number>;
    layerId: number;
    property: ReanimatedLayerProperty;
    key?: string;
    additive?: boolean;
    mapping?: DeclarativeBindingMapping;
  }): () => void {
    const animKey = options.key ?? `reanimated:${options.layerId}:${options.property}`;

    const commitCurrentMeta = () => {
      const meta = getSharedValueAnimationMeta(options.sv);
      if (!meta || typeof meta.fromValue !== 'number') return;
      const op = compileDeclarativeSpecToCommitOp({
        layerId: options.layerId,
        key: animKey,
        property: options.property,
        fromValue: meta.fromValue,
        spec: meta.spec,
        beginTimeSec: this.currentFrameTimeSec,
        additive: options.additive,
        mapping: options.mapping,
      });
      const bytes = encodeCommit({ sequence: ++this.commitSeq, ops: [op] });
      this.session.commitAndRender(bytes, this.currentFrameTimeSec);
    };

    // If sv already has an active animation, compile it immediately
    commitCurrentMeta();

    const unsubAnim = subscribeSharedValueAnimation(options.sv, (meta) => {
      if (meta && typeof meta.fromValue === 'number') {
        commitCurrentMeta();
      }
    });

    const unsubCancel = registerSharedValueCancelHook(options.sv, () => {
      if (this.session.isDestroyed) return undefined;
      const frozen = this.session.cancelAnimation(
        options.layerId,
        animKey,
        this.currentFrameTimeSec
      );
      return extractPresentationProperty(frozen, options.property);
    });

    const cleanup = () => {
      unsubAnim();
      unsubCancel();
    };
    this.unsubs.push(cleanup);
    return cleanup;
  }

  /**
   * Binds a SharedArrayBuffer slot (written by `ReanimatedWorkletRuntime` Bun Worker)
   * directly to a compositor layer property with optional identity/affine/interpolate op.
   */
  bindWorkletSlot(options: {
    slotIndex: number;
    layerId: number;
    property: ReanimatedLayerProperty;
    mapping?: DeclarativeBindingMapping;
  }): void {
    const target = resolveLayerTarget(options.property);
    const mapping = options.mapping;
    const opKind =
      !mapping || mapping.kind === 'identity'
        ? OP_COMP_SV_OP.IDENTITY
        : mapping.kind === 'affine'
          ? OP_COMP_SV_OP.AFFINE
          : OP_COMP_SV_OP.INTERPOLATE;
    const extLeft =
      typeof mapping?.extrapolate === 'string'
        ? mapExtrapolationCode(mapping.extrapolate)
        : mapExtrapolationCode(mapping?.extrapolate?.extrapolateLeft);
    const extRight =
      typeof mapping?.extrapolate === 'string'
        ? mapExtrapolationCode(mapping.extrapolate)
        : mapExtrapolationCode(mapping?.extrapolate?.extrapolateRight);

    this.session.bindSharedValue({
      layerId: options.layerId,
      fieldId: target.field,
      component: target.component,
      slotIndex: options.slotIndex,
      opKind,
      scale: mapping?.scale ?? 1.0,
      bias: mapping?.bias ?? 0.0,
      inputRange: mapping?.inputRange,
      outputRange: mapping?.outputRange,
      extrapolateLeft: extLeft,
      extrapolateRight: extRight,
    });
  }

  emitRemoveAnimation(layerId: number, key: string): void {
    const ops: CommitOp[] = [{ op: 'removeAnimation', id: layerId, key }];
    const bytes = encodeCommit({ sequence: ++this.commitSeq, ops });
    this.session.commitAndRender(bytes, this.currentFrameTimeSec);
  }

  dispose(): void {
    for (const u of this.unsubs) u();
    this.unsubs.length = 0;
  }
}
