export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
  precision: number;
}

export interface SpringState {
  value: number;
  velocity: number;
  settled?: boolean;
}

// Mirrors packages/core/src/ffi.ts (DEFAULT_SPRING + fallbackStepSpring) so browser
// springs follow the same trajectory as the host/native engine.
export const DEFAULT_SPRING: SpringConfig = {
  stiffness: 260,
  damping: 26,
  mass: 1,
  precision: 0.01,
};

const SPRING_MAX_SUBSTEP_SEC = 1 / 120;
const SPRING_MAX_FRAME_DT_SEC = 0.25;

export function nativeStepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  config: Partial<SpringConfig> = DEFAULT_SPRING
): Required<SpringState> {
  const stiffness = config.stiffness ?? DEFAULT_SPRING.stiffness;
  const damping = config.damping ?? DEFAULT_SPRING.damping;
  const rawMass = config.mass ?? DEFAULT_SPRING.mass;
  const mass = Number.isFinite(rawMass) && rawMass > 0 ? rawMass : 1;
  const rawPrecision = config.precision ?? DEFAULT_SPRING.precision;
  const precision = Number.isFinite(rawPrecision) && rawPrecision >= 0 ? rawPrecision : 0.01;

  if (!(dtSec > 0)) {
    return {
      value: state.value,
      velocity: state.velocity,
      settled:
        Math.abs(state.value - target) <= precision && Math.abs(state.velocity) <= precision,
    };
  }

  const totalDt = Math.min(dtSec, SPRING_MAX_FRAME_DT_SEC);
  // The 1e-3 slack absorbs timestamp rounding jitter (16.667ms vs 1/60s) so a frame
  // never gains an extra substep from it, keeping replayed frames on the live trajectory.
  const substeps = Math.max(1, Math.ceil(totalDt / SPRING_MAX_SUBSTEP_SEC - 1e-3));
  const h = totalDt / substeps;

  let value = state.value;
  let velocity = state.velocity;
  for (let i = 0; i < substeps; i++) {
    const accel = (-stiffness * (value - target) - damping * velocity) / mass;
    velocity = velocity + accel * h;
    value = value + velocity * h;
  }

  const settled = Math.abs(value - target) <= precision && Math.abs(velocity) <= precision;
  return {
    value: settled ? target : value,
    velocity: settled ? 0 : velocity,
    settled,
  };
}

export function rasterizeTextWithCoreText(): null {
  return null;
}
