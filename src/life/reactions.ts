import { clamp, easeInOutCubic, easeOutCubic } from '../motion/damp';
import type { Rng } from '../motion/rng';
import type { MorphChannel } from '../rig/nameMap';
import type { Region } from './regions';

export type ReactionId = 'pleased' | 'surprised' | 'shy' | 'pout' | 'flustered' | 'nod';

/** When in the reaction a channel plays: throughout, the first beat, or the second. */
type Part = 'all' | 'early' | 'late';

interface ChannelSpec {
  /** Tried in order; the first channel the model has is used, at its weight. */
  readonly alternatives: readonly (readonly [MorphChannel, number])[];
  readonly part?: Part;
}

/** Held offsets in degrees (scaled by the envelope); `side` ones flip toward the tap. */
interface MotionSpec {
  readonly headYaw?: number;
  readonly headPitch?: number;
  readonly headRoll?: number;
  readonly bodyPitch?: number;
  readonly motionPart?: Part;
  /** Toward the tapped side (+) or away from it (−). */
  readonly sideYaw?: number;
  readonly sideRoll?: number;
  /** Head spring kick at onset, degrees per second. */
  readonly kickPitch?: number;
  readonly kickYaw?: number;
  /** Nods (pitch) or a shake (yaw): cycles, amplitude °, rate Hz. */
  readonly nods?: { readonly count: number; readonly amplitude: number; readonly rate: number };
  readonly shake?: { readonly count: number; readonly amplitude: number; readonly rate: number };
  /** Short breathy bursts in the chest, like a suppressed giggle. */
  readonly giggle?: boolean;
}

export interface Recipe {
  readonly id: ReactionId;
  readonly channels: readonly ChannelSpec[];
  /** Indices into `channels`, at least one of which the model must have. */
  readonly essential: readonly number[];
  readonly motion: MotionSpec;
  /** Where her gaze goes during the reaction, and in which part. */
  readonly gaze?: { readonly target: 'tap' | 'down' | 'camera'; readonly part: Part };
  readonly attack: readonly [number, number];
  readonly hold: readonly [number, number];
  readonly release: readonly [number, number];
  readonly breath?: number;
  readonly blink?: boolean;
}

const ATTACK = [0.12, 0.22] as const;
const RELEASE = [0.35, 0.6] as const;

/**
 * Reaction recipes (DESIGN §7.8, D-016). Every one is tasteful and non-sexual; none
 * is flirtatious, whatever was tapped. Channel weights are for a "typical" model and
 * stay below full strength, so expressions read as warm rather than cartoonish.
 */
export const RECIPES: Readonly<Record<ReactionId, Recipe>> = {
  pleased: {
    id: 'pleased',
    channels: [
      { alternatives: [['smileEyes', 1], ['halfEyes', 0.6]] },
      { alternatives: [['browSmile', 0.8]] },
      { alternatives: [['mouthOmega', 0.55], ['mouthSmile', 0.6], ['i', 0.18]] },
      { alternatives: [['blush', 0.5]] },
    ],
    essential: [0, 1, 2],
    motion: { headPitch: -4, sideRoll: 6, bodyPitch: -0.6, kickPitch: -25 },
    attack: ATTACK,
    hold: [0.8, 1.4],
    release: [0.45, 0.6],
  },
  surprised: {
    id: 'surprised',
    channels: [
      { alternatives: [['browUp', 1], ['surprisedEyes', 0.7]], part: 'early' },
      { alternatives: [['surprisedEyes', 0.6]], part: 'early' },
      { alternatives: [['o', 0.35], ['a', 0.25]], part: 'early' },
      { alternatives: [['browSmile', 0.55]], part: 'late' },
      { alternatives: [['mouthOmega', 0.35], ['mouthSmile', 0.4]], part: 'late' },
    ],
    essential: [0, 2],
    motion: { headPitch: 4, bodyPitch: 1.5, motionPart: 'early', kickPitch: 60 },
    attack: [0.1, 0.14],
    hold: [0.9, 1.3],
    release: RELEASE,
    breath: 22,
  },
  shy: {
    id: 'shy',
    channels: [
      { alternatives: [['browSmile', 0.6], ['browTroubled', 0.35]] },
      { alternatives: [['mouthOmega', 0.3], ['mouthSmile', 0.35]] },
      { alternatives: [['blush', 0.8]] },
      { alternatives: [['smileEyes', 0.25]], part: 'late' },
    ],
    essential: [0, 1],
    motion: { headPitch: -3, sideYaw: -7, motionPart: 'late' },
    gaze: { target: 'tap', part: 'early' },
    attack: ATTACK,
    hold: [1, 1.4],
    release: RELEASE,
    blink: true,
  },
  pout: {
    id: 'pout',
    channels: [
      { alternatives: [['browTroubled', 0.5], ['browAngry', 0.35]] },
      { alternatives: [['mouthFrown', 0.6], ['mouthOmega', 0.45], ['n', 0.4]] },
    ],
    essential: [0, 1],
    motion: { headPitch: -1.5, shake: { count: 2, amplitude: 4, rate: 2.6 } },
    gaze: { target: 'camera', part: 'all' },
    attack: ATTACK,
    hold: [0.8, 1.2],
    release: RELEASE,
  },
  flustered: {
    id: 'flustered',
    channels: [
      { alternatives: [['smileEyes', 1], ['winkL', 1], ['winkR', 1]] },
      { alternatives: [['browTroubled', 0.45], ['browSmile', 0.5]] },
      { alternatives: [['a', 0.22], ['mouthOmega', 0.45]] },
      { alternatives: [['blush', 1]] },
    ],
    // Without squeezed eyes or a blush it reads as an ordinary smile, so it needs one.
    essential: [0, 3],
    motion: { headPitch: -2, sideRoll: -4, nods: { count: 2, amplitude: 5, rate: 3.2 }, giggle: true, kickPitch: -30 },
    attack: ATTACK,
    hold: [1.2, 1.7],
    release: [0.5, 0.7],
    breath: 24,
  },
  nod: {
    id: 'nod',
    channels: [],
    essential: [],
    motion: { nods: { count: 1, amplitude: 4, rate: 2.2 } },
    attack: ATTACK,
    hold: [0.5, 0.7],
    release: RELEASE,
    blink: true,
  },
};

/** Which reactions each region invites, and how often. */
export const REGION_WEIGHTS: Readonly<Record<Region, Partial<Record<ReactionId, number>>>> = {
  head: { pleased: 6, shy: 1.5, surprised: 1 },
  face: { surprised: 4, shy: 3, pleased: 1.5, pout: 1 },
  hand: { shy: 5, pleased: 2, surprised: 1 },
  body: { pout: 4, surprised: 2.5, shy: 2 },
};

export interface ResolvedChannel {
  readonly morph: number;
  readonly channel: MorphChannel;
  readonly weight: number;
  readonly part: Part;
}

export interface ResolvedRecipe {
  readonly recipe: Recipe;
  readonly channels: readonly ResolvedChannel[];
}

/** Picks each channel's first available alternative; drops recipes missing all essentials. */
export function resolveRecipes(morphs: Partial<Record<MorphChannel, number>>): Map<ReactionId, ResolvedRecipe> {
  const out = new Map<ReactionId, ResolvedRecipe>();
  for (const recipe of Object.values(RECIPES)) {
    const found = recipe.channels.map((spec) => {
      for (const [channel, weight] of spec.alternatives) {
        const morph = morphs[channel];
        if (morph !== undefined) return { morph, channel, weight, part: spec.part ?? 'all' };
      }
      return null;
    });
    if (recipe.essential.length > 0 && !recipe.essential.some((i) => found[i])) continue;
    out.set(recipe.id, { recipe, channels: found.filter((c): c is ResolvedChannel => c !== null) });
  }
  return out;
}

export const DEBOUNCE = 0.35;
export const ESCALATION_WINDOW = 4;
export const ESCALATION_TAPS = 3;
/** After getting flustered she needs a moment before it can happen again (s). */
export const ESCALATION_COOLDOWN = 10;

/**
 * Chooses a reaction for a tap (pure: injected RNG and clock, seconds).
 * - Region weights, limited to reactions the model can perform.
 * - Never the same reaction twice in a row.
 * - Three taps inside 4 s escalate to "flustered", after which she calms down and
 *   won't escalate again for 10 s.
 * - Taps within 350 ms of the last accepted one are ignored (debounce); later taps
 *   interrupt the current reaction.
 */
export class ReactionSelector {
  previous: ReactionId | null = null;
  private taps: number[] = [];
  private lastAccepted = -Infinity;
  private lastFlustered = -Infinity;

  constructor(
    private readonly rng: Rng,
    private readonly available: ReadonlySet<ReactionId>,
  ) {}

  /** Taps counted toward escalation at `now`. */
  escalation(now: number): number {
    return this.taps.filter((t) => now - t <= ESCALATION_WINDOW).length;
  }

  choose(region: Region, now: number): ReactionId | null {
    if (now - this.lastAccepted < DEBOUNCE) return null;
    this.lastAccepted = now;
    this.taps = this.taps.filter((t) => now - t <= ESCALATION_WINDOW);
    this.taps.push(now);

    let pick: ReactionId | null = null;
    const calm = now - this.lastFlustered >= ESCALATION_COOLDOWN;
    if (this.taps.length >= ESCALATION_TAPS && calm && this.available.has('flustered') && this.previous !== 'flustered') {
      pick = 'flustered';
      this.taps = [];
      this.lastFlustered = now;
    } else {
      const weights = Object.entries(REGION_WEIGHTS[region]) as [ReactionId, number][];
      const candidates = weights.filter(([id]) => this.available.has(id) && id !== this.previous && id !== 'flustered');
      const total = candidates.reduce((s, [, w]) => s + w, 0);
      if (total > 0) {
        let r = this.rng.next() * total;
        for (const [id, w] of candidates) {
          r -= w;
          if (r <= 0) {
            pick = id;
            break;
          }
        }
        pick ??= candidates.at(-1)?.[0] ?? null;
      }
    }
    pick ??= 'nod';
    this.previous = pick;
    return pick;
  }
}

/** What all playing reactions add up to this frame. Angles in radians. */
export interface ReactionOutput {
  readonly morphs: Map<number, number>;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  bodyPitch: number;
  /** Lid closure from reaction channels, for the blink × (1 − smileEyes) rule. */
  lids: number;
  gaze: { target: 'tap' | 'down' | 'camera'; weight: number } | null;
}

interface Instance {
  readonly resolved: ResolvedRecipe;
  readonly attack: number;
  readonly hold: number;
  readonly release: number;
  readonly side: number;
  time: number;
  /** 1 while playing; falls to 0 when interrupted. */
  fade: number;
  fading: boolean;
}

const DEG = Math.PI / 180;
const FADE = 0.18;
const MORPH_DELAY = 0.04;
const LID_CHANNELS: ReadonlySet<MorphChannel> = new Set(['smileEyes', 'winkL', 'winkR', 'blink', 'blinkL', 'blinkR', 'halfEyes']);

/** Smooth 0→1 between a and b. */
function smooth(a: number, b: number, t: number): number {
  const x = clamp((t - a) / Math.max(b - a, 1e-4), 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Plays reactions: attack (ease-out cubic), hold, release (ease-in-out). A new
 * reaction cross-fades the old one out over 180 ms. Morphs start ~40 ms after the
 * head moves, so expression follows motion rather than leading it.
 */
export class ReactionPlayer {
  private readonly playing: Instance[] = [];
  readonly output: ReactionOutput = { morphs: new Map(), headYaw: 0, headPitch: 0, headRoll: 0, bodyPitch: 0, lids: 0, gaze: null };

  get active(): ReactionId | null {
    const live = this.playing.filter((p) => !p.fading);
    return live.at(-1)?.resolved.recipe.id ?? null;
  }

  /** `side`: where the tap was, −1 her right … +1 her left. */
  play(resolved: ResolvedRecipe, side: number, rng: Rng): void {
    for (const p of this.playing) p.fading = true;
    const r = resolved.recipe;
    this.playing.push({
      resolved,
      attack: rng.range(r.attack[0], r.attack[1]),
      hold: rng.range(r.hold[0], r.hold[1]),
      release: rng.range(r.release[0], r.release[1]),
      side: clamp(side, -1, 1),
      time: 0,
      fade: 1,
      fading: false,
    });
  }

  update(dt: number): ReactionOutput {
    const out = this.output;
    out.morphs.clear();
    out.headYaw = 0;
    out.headPitch = 0;
    out.headRoll = 0;
    out.bodyPitch = 0;
    out.lids = 0;
    out.gaze = null;
    for (let i = this.playing.length - 1; i >= 0; i--) {
      const p = this.playing[i];
      if (!p) continue;
      p.time += dt;
      if (p.fading) p.fade = Math.max(0, p.fade - dt / FADE);
      if (p.fade <= 0 || p.time >= p.attack + p.hold + p.release) this.playing.splice(i, 1);
    }
    for (const p of this.playing) this.accumulate(p, out);
    return out;
  }

  private envelope(p: Instance, t: number): number {
    if (t <= 0) return 0;
    if (t < p.attack) return easeOutCubic(t / p.attack);
    if (t < p.attack + p.hold) return 1;
    return 1 - easeInOutCubic((t - p.attack - p.hold) / p.release);
  }

  private partMask(p: Instance, part: Part, t: number): number {
    const split = p.attack + p.hold * 0.5;
    if (part === 'early') return 1 - smooth(split - 0.12, split + 0.15, t);
    if (part === 'late') return smooth(split - 0.15, split + 0.2, t);
    return 1;
  }

  private accumulate(p: Instance, out: ReactionOutput): void {
    const fade = easeInOutCubic(p.fade);
    const t = p.time;
    const env = this.envelope(p, t) * fade;
    const morphEnv = this.envelope(p, t - MORPH_DELAY) * fade;
    for (const c of p.resolved.channels) {
      const w = c.weight * morphEnv * this.partMask(p, c.part, t);
      if (w <= 0) continue;
      out.morphs.set(c.morph, Math.max(out.morphs.get(c.morph) ?? 0, w));
      if (LID_CHANNELS.has(c.channel)) out.lids = Math.max(out.lids, w);
    }

    const m = p.resolved.recipe.motion;
    const k = env * this.partMask(p, m.motionPart ?? 'all', t);
    out.headYaw += ((m.headYaw ?? 0) + (m.sideYaw ?? 0) * p.side) * DEG * k;
    out.headPitch += (m.headPitch ?? 0) * DEG * k;
    out.headRoll += ((m.headRoll ?? 0) + (m.sideRoll ?? 0) * p.side) * DEG * k;
    out.bodyPitch += (m.bodyPitch ?? 0) * DEG * k;

    // Nods and shakes start halfway through the attack. A nod cycle is one dip down and
    // back; a shake cycle is one swing each way. Both soften at their ends.
    const cycles = (spec: { count: number; rate: number } | undefined): { u: number; window: number } | null => {
      if (!spec) return null;
      const u = (t - p.attack * 0.5) * spec.rate;
      if (u <= 0 || u >= spec.count) return null;
      return { u, window: Math.sqrt(Math.sin((Math.PI * u) / spec.count)) * fade };
    };
    const nod = cycles(m.nods);
    if (nod && m.nods) out.headPitch -= ((1 - Math.cos(2 * Math.PI * nod.u)) / 2) * m.nods.amplitude * DEG * nod.window;
    const shake = cycles(m.shake);
    if (shake && m.shake) out.headYaw += Math.sin(2 * Math.PI * shake.u) * m.shake.amplitude * DEG * shake.window;
    if (m.giggle) {
      const u = t - p.attack;
      if (u > 0 && u < 0.9) out.bodyPitch += Math.abs(Math.sin(u * Math.PI * 2 * 5.5)) * 0.9 * DEG * (1 - u / 0.9) * fade;
    }

    const gaze = p.resolved.recipe.gaze;
    if (gaze) {
      const w = env * this.partMask(p, gaze.part, t);
      if (w > (out.gaze?.weight ?? 0)) out.gaze = { target: gaze.target, weight: w };
    }
  }
}
