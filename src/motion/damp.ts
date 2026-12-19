/**
 * Frame-rate independent exponential smoothing. `lambda` is the convergence rate in
 * 1/s: after 1/lambda seconds about 63 % of the gap is closed, at any frame rate.
 */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return target + (current - target) * Math.exp(-lambda * dt);
}

/** Time for `damp` to close `fraction` of the gap (e.g. 0.95). */
export function dampDuration(lambda: number, fraction: number): number {
  return -Math.log(1 - fraction) / lambda;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Cubic ease-in-out, for authored transitions. */
export function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

export function easeOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return 1 - (1 - x) ** 3;
}
