import { Quaternion, Vector3 } from 'three';
import { CHANNEL_PANEL, type MorphPanel } from '../loading/morphPanels';
import { clamp } from '../motion/damp';
import { SmoothNoise } from '../motion/noise';
import { Rng } from '../motion/rng';
import type { CharacterRig } from '../rig/CharacterRig';
import { mmdBodyRotation } from '../rig/coords';
import type { MorphChannel } from '../rig/nameMap';
import { VOWELS, type SpeechFrame } from '../voice/lipSync';
import { Blinker } from './blink';
import { Breath } from './breath';
import { ExpressionLayer, MorphMixer } from './expressions';
import { IdleGaze } from './gaze';
import { LOOK_LIMITS, LookAt, type LookPose } from './lookAt';
import { ReactionPlayer, ReactionSelector, resolveRecipes, type ReactionId, type ResolvedRecipe } from './reactions';
import type { Region } from './regions';
import { findSecondaryChains, SpringChains } from './secondary';
import { WeightShift } from './weightShift';

const DEG = Math.PI / 180;

/** How each behaviour found its way onto this model (DESIGN §7.11). */
export interface LifeCapabilities {
  readonly blink: 'blink' | 'blink-pair' | 'wink-pair' | null;
  readonly eyes: 'both' | 'each' | null;
  readonly head: boolean;
  readonly neck: boolean;
  readonly breathing: boolean;
  /** 'ik': hips move and leg IK keeps the feet planted; 'sway': rotation only. */
  readonly weightShift: 'ik' | 'sway' | null;
  readonly secondaryChains: number;
  readonly secondaryBones: readonly number[];
}

export interface LifeFrame {
  /** World point she looks toward (three.js space). */
  readonly target: Vector3;
  /** A finger or cursor is holding her attention. */
  readonly engaged: boolean;
  /** The viewer's eye point, for reactions that look straight back. */
  readonly camera?: Vector3;
}

export interface LifeOptions {
  readonly seed?: number;
  /** Between the eyes, three.js world space, rest pose. */
  readonly eyeOrigin: Vector3;
  /** Model height, world units. */
  readonly height: number;
  /** Bones under real physics, left to Bullet. */
  readonly physicsBones?: ReadonlySet<number>;
  /** Each morph's face panel (from the file, or guessed from its channel). */
  readonly morphPanels?: readonly MorphPanel[];
}

/**
 * The life engine's composer (DESIGN §7.12). Each layer produces small, bounded
 * offsets; the composer turns them into bone-local rotations and morph weights on top
 * of the relaxed stance, in a fixed order, then runs the secondary chains on the
 * finished pose.
 */
export class Life {
  readonly blink: Blinker;
  readonly breath: Breath;
  readonly weight: WeightShift;
  readonly gaze: IdleGaze;
  readonly look: LookAt;
  readonly springs: SpringChains;
  readonly capabilities: LifeCapabilities;
  readonly reactions = new ReactionPlayer();
  readonly selector: ReactionSelector;
  readonly recipes: ReadonlyMap<ReactionId, ResolvedRecipe>;
  readonly expressions = new ExpressionLayer();
  readonly panels: readonly MorphPanel[];
  /** Eye closure a smile or wink already makes, so a blink doesn't double it. */
  smileEyes = 0;
  /** A pinned or previewed eye expression pauses blinking. */
  blinkSuspended = false;
  /** The voice this frame, or null with the microphone off. */
  speech: SpeechFrame | null = null;

  private readonly rig: CharacterRig;
  private readonly eyeOrigin: Vector3;
  private readonly height: number;
  private readonly headNoise: SmoothNoise;
  private readonly headNoise2: SmoothNoise;
  private readonly eyeBones: readonly number[];
  private readonly blinkMorphs: readonly number[];
  private readonly rng: Rng;
  private readonly mixer: MorphMixer;
  private readonly tapPoint = new Vector3();
  private readonly gazeTarget = new Vector3();
  private readonly vowelMorphs: readonly (readonly [number, number])[];
  private readonly humMorph: number | undefined;
  private speechPeaks = 0;
  private speechPauses = 0;
  private lastNod = -Infinity;
  private time = 0;
  private readonly q = new Quaternion();
  private readonly qs = new Quaternion();
  private readonly dir = new Vector3();
  private readonly aim = { yaw: 0, pitch: 0 };

  constructor(rig: CharacterRig, options: LifeOptions) {
    this.rig = rig;
    const rng = new Rng(options.seed ?? (Date.now() ^ 0x5f3759df));
    this.rng = rng;
    this.blink = new Blinker(rng);
    this.breath = new Breath(rng);
    this.weight = new WeightShift(rng);
    this.gaze = new IdleGaze(rng);
    this.look = new LookAt();
    this.eyeOrigin = options.eyeOrigin.clone();
    this.height = Math.max(options.height, 1e-3);
    this.headNoise = new SmoothNoise(Math.floor(rng.next() * 1e9), 0.07);
    this.headNoise2 = new SmoothNoise(Math.floor(rng.next() * 1e9), 0.09);

    const b = rig.boneMap.indices;
    const m = rig.morphMap.indices;
    const bones = rig.model.bones;
    const eyesHaveChildren = b.eyes !== undefined && bones.some((bone) => bone.appendTransform?.parentIndex === b.eyes);
    const eachEye = [b.eyeL, b.eyeR].filter((i): i is number => i !== undefined);
    this.eyeBones = eyesHaveChildren && b.eyes !== undefined ? [b.eyes] : eachEye;

    let blink: LifeCapabilities['blink'] = null;
    if (m.blink !== undefined) {
      blink = 'blink';
      this.blinkMorphs = [m.blink];
    } else if (m.blinkL !== undefined && m.blinkR !== undefined) {
      blink = 'blink-pair';
      this.blinkMorphs = [m.blinkL, m.blinkR];
    } else if (m.winkL !== undefined && m.winkR !== undefined) {
      blink = 'wink-pair';
      this.blinkMorphs = [m.winkL, m.winkR];
    } else {
      this.blinkMorphs = [];
    }

    const chains = findSecondaryChains(bones, options.physicsBones);
    this.springs = new SpringChains(rig, chains, this.height);
    const hasLegIk = b.legIkL !== undefined && b.legIkR !== undefined && b.center !== undefined;
    this.capabilities = {
      blink,
      eyes: this.eyeBones.length === 0 ? null : eyesHaveChildren ? 'both' : 'each',
      head: b.head !== undefined,
      neck: b.neck !== undefined,
      breathing: b.upperBody !== undefined,
      weightShift: hasLegIk ? 'ik' : b.lowerBody !== undefined || b.upperBody !== undefined ? 'sway' : null,
      secondaryChains: this.springs.chains.length,
      secondaryBones: this.springs.chains.flatMap((c) => c.bones),
    };

    const count = rig.morphs.length;
    this.panels = options.morphPanels ?? guessPanels(m, count);
    this.mixer = new MorphMixer(this.panels);
    this.recipes = resolveRecipes(m);
    this.selector = new ReactionSelector(rng, new Set(this.recipes.keys()));
    // Vowels the model lacks borrow あ at a fraction, so every syllable still moves the lips.
    const borrow: Record<(typeof VOWELS)[number], number> = { a: 1, i: 0.45, u: 0.4, e: 0.6, o: 0.7 };
    const vowelMorphs: [number, number][] = [];
    for (const v of VOWELS) {
      const own = m[v];
      if (own !== undefined) vowelMorphs.push([own, 1]);
      else if (m.a !== undefined) vowelMorphs.push([m.a, borrow[v]]);
      else vowelMorphs.push([-1, 0]);
    }
    this.vowelMorphs = vowelMorphs;
    this.humMorph = m.n;
  }

  /**
   * A tap on her (DESIGN §7.8): picks a reaction for the region and plays it. `side` is
   * where on her the tap landed, −1 her right … +1 her left. Returns what she did, or
   * null for a tap too soon after the last one.
   */
  react(region: Region, point: Vector3, side: number): ReactionId | null {
    const id = this.selector.choose(region, this.time);
    if (!id) return null;
    const resolved = this.recipes.get(id);
    if (!resolved) return null;
    this.reactions.play(resolved, side, this.rng);
    this.tapPoint.copy(point);
    const r = resolved.recipe;
    const m = r.motion;
    this.look.kick((m.kickYaw ?? 0) * DEG * (m.sideYaw ? Math.sign(side) : 1), (m.kickPitch ?? 0) * DEG);
    if (r.breath) this.breath.excite(r.breath);
    if (r.blink) this.blink.trigger();
    this.gaze.noteActivity();
    return id;
  }

  /** Direction from between her eyes to a world point, in body angles (written into `out`). */
  aimAt(target: Vector3, out: { yaw: number; pitch: number } = { yaw: 0, pitch: 0 }): { yaw: number; pitch: number } {
    const d = this.dir.copy(target).sub(this.eyeOrigin);
    const flat = Math.hypot(d.x, d.z);
    // She faces +Z in three.js space; +X is her left.
    out.yaw = Math.atan2(d.x, d.z);
    out.pitch = Math.atan2(d.y, Math.max(flat, 1e-4));
    return out;
  }

  /** Starts with everything settled on the target, so the first frame has no swing. */
  settle(target: Vector3): void {
    const aim = this.aimAt(target);
    this.look.snap(aim.yaw, aim.pitch);
    this.springs.reset();
  }

  /** Advances every layer by `dt` and writes the frame into the rig's pose (after `rig.beginFrame()`). */
  step(dt: number, frame: LifeFrame): void {
    this.update(dt, frame);
    this.apply(dt);
  }

  private update(dt: number, frame: LifeFrame): void {
    this.time += dt;
    this.gaze.setEngaged(frame.engaged);
    this.breath.update(dt);
    this.weight.update(dt);
    const offsets = this.gaze.update(dt);
    // A slow wander of the head alone; the eyes stay on target and counter-rotate.
    offsets.headYaw += this.headNoise.at(this.time) * 1.1 * DEG;
    offsets.headPitch += this.headNoise2.at(this.time) * 0.8 * DEG;

    // Reactions may redirect her gaze: to the tapped spot, down, or straight back at you.
    const reaction = this.reactions.update(dt);
    let target = frame.target;
    const g = reaction.gaze;
    if (g) {
      if (g.target === 'tap') target = this.gazeTarget.copy(frame.target).lerp(this.tapPoint, g.weight);
      else if (g.target === 'camera' && frame.camera) target = this.gazeTarget.copy(frame.target).lerp(frame.camera, g.weight);
      else if (g.target === 'down') {
        offsets.eyePitch -= 8 * DEG * g.weight;
        offsets.headPitch -= 5 * DEG * g.weight;
      }
    }

    // Speech: a small dip of the head on stressed syllables, a blink at some pauses.
    const speech = this.speech;
    if (speech) {
      if (speech.peaks !== this.speechPeaks) {
        // Not every syllable: about every other stressed one, at most twice a second.
        if (speech.peaks > this.speechPeaks && this.time - this.lastNod > 0.5 && this.rng.chance(0.55)) {
          this.look.kick(this.rng.range(-8, 8) * DEG, -this.rng.range(40, 65) * DEG);
          this.lastNod = this.time;
        }
        this.speechPeaks = speech.peaks;
      }
      if (speech.pauses !== this.speechPauses) {
        if (speech.pauses > this.speechPauses && this.rng.chance(0.6)) this.blink.trigger();
        this.speechPauses = speech.pauses;
      }
      if (speech.active) this.gaze.noteActivity();
    }

    this.aimAt(target, this.aim);
    this.look.update(dt, this.aim.yaw, this.aim.pitch, offsets);
    if (this.look.jump > 20 * DEG) this.blink.trigger();
    this.look.jump = 0;
    this.gaze.jump = 0;
    this.blink.update(dt);

    this.expressions.update(dt);
    this.blinkSuspended = this.expressions.holds(this.panels, 'eye', 0.3);
    this.smileEyes = reaction.lids;
  }

  private apply(dt: number): void {
    const rig = this.rig;
    const b = rig.boneMap.indices;
    const look = this.look.pose;

    // Weight shift: hips over one leg, an S-curve up the spine.
    const side = this.weight.side;
    const sway = this.weight.sway;
    if (this.capabilities.weightShift === 'ik') {
      const amp = this.height * 0.012;
      rig.translate(b.center, side * amp + sway * amp * 0.12, 0, 0);
      // Soft knees: a touch lower while the weight is on one leg.
      rig.translate(b.groove ?? b.center, 0, -this.height * (0.0018 + 0.0042 * Math.abs(side)), 0);
    }
    const scale = this.capabilities.weightShift === 'ik' ? 1 : 0.5;
    // Left hip up when the weight is on the left leg.
    this.turn(b.lowerBody, 0, 0, -1.6 * DEG * side * scale);

    // Breathing: chest lifts and tips back a hair; the neck counters so the head stays put.
    const breath = this.capabilities.breathing ? this.breath.value : 0;
    const bodyYaw = look.bodyYaw;
    const reaction = this.reactions.output;
    const upper2 = b.upperBody2 !== undefined && b.upperBody2 !== b.upperBody;
    this.turn(
      b.upperBody,
      bodyYaw * (upper2 ? 0.5 : 1) + sway * 0.5 * DEG,
      0.6 * DEG * breath + reaction.bodyPitch,
      -2.2 * DEG * side * scale + sway * 0.3 * DEG,
    );
    if (upper2) this.turn(b.upperBody2, bodyYaw * 0.5, 0.4 * DEG * breath, 2.6 * DEG * side * scale);
    const shoulderLift = 0.5 * DEG * breath;
    this.turn(b.shoulderL, 0, 0, -shoulderLift);
    this.turn(b.shoulderR, 0, 0, shoulderLift);

    this.turn(b.neck, look.neckYaw, look.neckPitch - 0.85 * DEG * breath, -0.8 * DEG * side * scale);
    // Reaction motion rides on top of the look, already shaped by its own envelope.
    // The eyes counter part of it, so a nod or tilt keeps her looking at you.
    this.turn(b.head, look.headYaw + reaction.headYaw, look.headPitch + reaction.headPitch, look.headRoll + reaction.headRoll);
    const eyeYaw = clamp(look.eyeYaw - reaction.headYaw * 0.4, -LOOK_LIMITS.eyeYaw, LOOK_LIMITS.eyeYaw);
    const eyePitch = clamp(look.eyePitch - reaction.headPitch * 0.6, -LOOK_LIMITS.eyePitch, LOOK_LIMITS.eyePitch);
    for (const eye of this.eyeBones) this.turn(eye, eyeYaw, eyePitch, 0);

    this.applyMorphs();

    // Lids: blink, minus what a smile already closes; lids follow the eyes down a little.
    if (!this.blinkSuspended) {
      const lookingDown = clamp(-(look.eyePitch + look.headPitch + look.neckPitch) / (20 * DEG), 0, 1) * 0.22;
      const lid = Math.max(this.blink.value, lookingDown) * (1 - clamp(this.smileEyes, 0, 1));
      for (const morph of this.blinkMorphs) rig.setMorph(morph, Math.max(rig.morphWeight(morph), lid));
    }

    // Last: hair and ribbons react to the finished pose.
    this.springs.update(dt);
  }

  /**
   * Morph layers (DESIGN §7.12): reactions and speech add up, each face panel capped,
   * a speaking mouth takes over from a reaction's; pins and previews win by max.
   */
  private applyMorphs(): void {
    const rig = this.rig;
    const mix = this.mixer;
    mix.begin();
    const speech = this.speech;
    const speaking = speech ? speech.level : 0;
    for (const [morph, w] of this.reactions.output.morphs) {
      mix.add(morph, mix.panelOf(morph) === 'mouth' ? w * (1 - 0.8 * speaking) : w);
    }
    if (speech) {
      VOWELS.forEach((v, i) => {
        const [morph, scale] = this.vowelMorphs[i] ?? [-1, 0];
        if (morph >= 0) mix.add(morph, speech.vowels[v] * scale);
      });
      if (this.humMorph !== undefined) mix.add(this.humMorph, speech.hum);
    }
    for (const [morph, w] of mix.resolve(this.expressions.weights)) rig.setMorph(morph, Math.max(rig.morphWeight(morph), w));
  }

  get lookPose(): Readonly<LookPose> {
    return this.look.pose;
  }

  get aimAngles(): Readonly<{ yaw: number; pitch: number }> {
    return this.aim;
  }

  /** Pose-space angles of the reaction layer, for the probe. */
  get reactionMotion(): { headYaw: number; headPitch: number; headRoll: number } {
    const r = this.reactions.output;
    return { headYaw: r.headYaw, headPitch: r.headPitch, headRoll: r.headRoll };
  }

  private turn(bone: number | undefined, yaw: number, pitch: number, roll: number): void {
    if (bone === undefined || (yaw === 0 && pitch === 0 && roll === 0)) return;
    this.rig.rotate(bone, mmdBodyRotation(this.q, yaw, pitch, roll, this.qs));
  }
}

/** Panels from recognized channels alone, for models whose file panels we couldn't read. */
function guessPanels(channels: Partial<Record<MorphChannel, number>>, count: number): MorphPanel[] {
  const out: MorphPanel[] = new Array<MorphPanel>(count).fill('other');
  for (const [channel, index] of Object.entries(channels) as [MorphChannel, number][]) {
    if (index < count) out[index] = CHANNEL_PANEL[channel];
  }
  return out;
}
