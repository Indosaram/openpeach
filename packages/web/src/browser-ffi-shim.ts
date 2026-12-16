export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
  precision: number;
}

export interface SpringState {
  value: number;
  velocity: number;
  settled: boolean;
}

export const DEFAULT_SPRING: SpringConfig = {
  stiffness: 180,
  damping: 22,
  mass: 1,
  precision: 0.01,
};

export function nativeStepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  config: SpringConfig = DEFAULT_SPRING
): SpringState {
  const dt = Math.min(0.05, Math.max(0.001, dtSec));
  const accel = (-config.stiffness * (state.value - target) - config.damping * state.velocity) / config.mass;
  const velocity = state.velocity + accel * dt;
  const value = state.value + velocity * dt;
  const settled = Math.abs(value - target) <= config.precision && Math.abs(velocity) <= config.precision;
  return {
    value: settled ? target : value,
    velocity: settled ? 0 : velocity,
    settled,
  };
}

export function rasterizeTextWithCoreText(): null {
  return null;
}
