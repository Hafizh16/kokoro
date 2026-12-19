/**
 * Damped springs solved in closed form for a target held constant over each step,
 * so the result is the same at 30, 60 or 120 Hz and a long frame never explodes
 * (DESIGN §7.1). `zeta` < 1 overshoots a little and settles; 1 is critically
 * damped; > 1 creeps in.
 */

/** Angular frequency for a spring that covers half the distance in `halfLife` s (exact at ζ = 1). */
export function omegaForHalfLife(halfLife: number): number {
  // Critically damped step response 1 − (1 + ωt)e^(−ωt) = 0.5 at ωt ≈ 1.6783.
  return 1.6783469900166612 / Math.max(1e-4, halfLife);
}

export interface SpringState {
  value: number;
  velocity: number;
}

/** Advances `state` toward `target` by `dt` seconds. */
export function stepSpring(state: SpringState, target: number, omega: number, zeta: number, dt: number): void {
  if (dt <= 0) return;
  const y0 = state.value - target;
  const v0 = state.velocity;
  if (y0 === 0 && v0 === 0) return;

  let y: number;
  let v: number;
  if (Math.abs(zeta - 1) < 1e-4) {
    const e = Math.exp(-omega * dt);
    const c = v0 + omega * y0;
    y = (y0 + c * dt) * e;
    v = (v0 - omega * c * dt) * e;
  } else if (zeta < 1) {
    const a = zeta * omega;
    const b = omega * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-a * dt);
    const cos = Math.cos(b * dt);
    const sin = Math.sin(b * dt);
    y = e * (y0 * cos + ((v0 + a * y0) / b) * sin);
    v = e * (v0 * cos - ((a * v0 + omega * omega * y0) / b) * sin);
  } else {
    const s = Math.sqrt(zeta * zeta - 1);
    const r1 = -omega * (zeta - s);
    const r2 = -omega * (zeta + s);
    const c1 = (v0 - r2 * y0) / (r1 - r2);
    const c2 = y0 - c1;
    const e1 = Math.exp(r1 * dt);
    const e2 = Math.exp(r2 * dt);
    y = c1 * e1 + c2 * e2;
    v = c1 * r1 * e1 + c2 * r2 * e2;
  }
  // Settle exactly instead of dithering in denormals forever.
  if (Math.abs(y) < 1e-7 && Math.abs(v) < 1e-6) {
    y = 0;
    v = 0;
  }
  state.value = target + y;
  state.velocity = v;
}

/** A scalar spring with its own parameters. */
export class Spring implements SpringState {
  value: number;
  velocity = 0;
  target: number;
  private readonly omega: number;

  constructor(
    halfLife: number,
    private readonly zeta = 1,
    initial = 0,
  ) {
    this.omega = omegaForHalfLife(halfLife);
    this.value = initial;
    this.target = initial;
  }

  update(dt: number): number {
    stepSpring(this, this.target, this.omega, this.zeta, dt);
    return this.value;
  }

  /** Adds velocity, e.g. a reaction's head kick. */
  impulse(velocity: number): void {
    this.velocity += velocity;
  }

  snap(value: number): void {
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }
}
