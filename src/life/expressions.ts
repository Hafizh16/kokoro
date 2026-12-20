import { clamp, easeInOutCubic, easeOutCubic } from '../motion/damp';
import { Spring } from '../motion/spring';
import type { MorphPanel } from '../loading/morphPanels';

/** A tapped row in the expression panel: in, hold, out (seconds). */
export const PREVIEW_TIMING = { attack: 0.2, hold: 0.8, release: 0.5 } as const;
/** How fast a pinned weight follows its slider, and fades on Clear all (half-life, s). */
const PIN_HALF_LIFE = 0.07;

interface Preview {
  readonly morph: number;
  readonly weight: number;
  time: number;
  /** Set when replaced: the old preview fades from here. */
  fadeFrom: number | null;
}

/**
 * The expression panel's layer (DESIGN §7.9): pinned sliders and short previews. Both
 * set absolute weights (combined with everything else by max), so a pin shows exactly
 * the strength on its slider. Pins glide rather than jump, including on Clear all.
 */
export class ExpressionLayer {
  readonly weights = new Map<number, number>();
  private readonly pins = new Map<number, Spring>();
  private readonly previews: Preview[] = [];

  /** Pins a morph at `weight` (0 unpins it, gliding out). */
  pin(morph: number, weight: number): void {
    const w = clamp(weight, 0, 1);
    let spring = this.pins.get(morph);
    if (!spring) {
      if (w === 0) return;
      spring = new Spring(PIN_HALF_LIFE, 1, 0);
      this.pins.set(morph, spring);
    }
    spring.target = w;
  }

  /** The slider value for a morph (its target, not the gliding value). */
  pinned(morph: number): number {
    return this.pins.get(morph)?.target ?? 0;
  }

  /** Morphs with a pin set (target above zero). */
  get pinnedMorphs(): number[] {
    return [...this.pins].filter(([, s]) => s.target > 0).map(([m]) => m);
  }

  clear(): void {
    for (const spring of this.pins.values()) spring.target = 0;
    for (const p of this.previews) p.fadeFrom ??= p.time;
  }

  /** Plays a morph briefly, so a tap on a row shows what it does. */
  preview(morph: number, weight = 1): void {
    for (const p of this.previews) p.fadeFrom ??= p.time;
    this.previews.push({ morph, weight: clamp(weight, 0, 1), time: 0, fadeFrom: null });
  }

  get previewing(): number | null {
    return this.previews.find((p) => p.fadeFrom === null)?.morph ?? null;
  }

  update(dt: number): Map<number, number> {
    const out = this.weights;
    out.clear();
    for (const [morph, spring] of this.pins) {
      const v = clamp(spring.update(dt), 0, 1);
      if (spring.target === 0 && v < 1e-3) {
        this.pins.delete(morph);
        continue;
      }
      if (v > 0) out.set(morph, v);
    }
    const { attack, hold, release } = PREVIEW_TIMING;
    for (let i = this.previews.length - 1; i >= 0; i--) {
      const p = this.previews[i];
      if (!p) continue;
      p.time += dt;
      let env: number;
      if (p.fadeFrom !== null) {
        // Replaced: fade out quickly from wherever it was.
        const from = previewEnvelope(p.fadeFrom);
        env = from * (1 - easeInOutCubic((p.time - p.fadeFrom) / 0.2));
        if (p.time - p.fadeFrom >= 0.2) env = 0;
      } else {
        env = previewEnvelope(p.time);
      }
      if (env <= 0 && (p.fadeFrom !== null || p.time > attack + hold + release)) {
        this.previews.splice(i, 1);
        continue;
      }
      const w = env * p.weight;
      if (w > (out.get(p.morph) ?? 0)) out.set(p.morph, w);
    }
    return out;
  }

  /** True when a pin or preview holds a morph of `panel` above `threshold`. */
  holds(panels: readonly MorphPanel[], panel: MorphPanel, threshold: number): boolean {
    for (const [morph, w] of this.weights) if (w > threshold && panels[morph] === panel) return true;
    return false;
  }
}

function previewEnvelope(t: number): number {
  const { attack, hold, release } = PREVIEW_TIMING;
  if (t <= 0) return 0;
  if (t < attack) return easeOutCubic(t / attack);
  if (t < attack + hold) return 1;
  return 1 - easeInOutCubic((t - attack - hold) / release);
}

/**
 * Sums the animated layers' morph contributions (reactions, speech), keeps each face
 * panel's total within 1 so stacked layers can't overdrive a mouth or brow, then lets
 * absolute weights (pins, previews) win by max.
 */
export class MorphMixer {
  private readonly sums = new Map<number, number>();
  private readonly result = new Map<number, number>();

  constructor(private readonly panels: readonly MorphPanel[]) {}

  begin(): void {
    this.sums.clear();
    this.result.clear();
  }

  add(morph: number, weight: number): void {
    if (weight <= 0) return;
    this.sums.set(morph, (this.sums.get(morph) ?? 0) + weight);
  }

  panelOf(morph: number): MorphPanel {
    return this.panels[morph] ?? 'other';
  }

  /** Caps each of brow, eye and mouth to a total of 1, then applies `absolute` by max. */
  resolve(absolute: ReadonlyMap<number, number>): ReadonlyMap<number, number> {
    const totals: Partial<Record<MorphPanel, number>> = {};
    for (const [morph, w] of this.sums) {
      const panel = this.panelOf(morph);
      totals[panel] = (totals[panel] ?? 0) + Math.min(w, 1);
    }
    for (const [morph, w] of this.sums) {
      const panel = this.panelOf(morph);
      const total = panel === 'brow' || panel === 'eye' || panel === 'mouth' ? (totals[panel] ?? 0) : 0;
      const scale = total > 1 ? 1 / total : 1;
      this.result.set(morph, clamp(Math.min(w, 1) * scale, 0, 1));
    }
    for (const [morph, w] of absolute) this.result.set(morph, Math.max(this.result.get(morph) ?? 0, clamp(w, 0, 1)));
    return this.result;
  }
}
