import { clamp, damp } from '../motion/damp';

export type Vowel = 'a' | 'i' | 'u' | 'e' | 'o';
export const VOWELS: readonly Vowel[] = ['a', 'i', 'u', 'e', 'o'];

/** What the voice is doing this frame, ready for the composer. */
export interface SpeechFrame {
  /** The gate is open: someone is speaking. */
  readonly active: boolean;
  /** 0…1, rises quickly when speech starts and lingers through short pauses. */
  readonly level: number;
  /** Jaw openness 0…1. */
  readonly open: number;
  /** Mouth shape weights; their sum stays at or below `MOUTH_CAP`. */
  readonly vowels: Readonly<Record<Vowel, number>>;
  /** A brief closed-mouth ん as speech stops. */
  readonly hum: number;
  /** Counts syllable peaks, for small speech nods. */
  readonly peaks: number;
  /** Counts the ends of phrases, for pause blinks. */
  readonly pauses: number;
  readonly db: number;
  readonly floor: number;
}

/** Formant prototypes (Hz, F1 and F2) for Japanese vowels, a voice-neutral middle. */
export const VOWEL_FORMANTS: Readonly<Record<Vowel, readonly [number, number]>> = {
  a: [850, 1250],
  i: [300, 2300],
  u: [330, 1300],
  e: [500, 1900],
  o: [500, 850],
};

export const LIP_SYNC = {
  /** The gate opens this far above the noise floor (dB)… */
  openAbove: 8,
  /** …must stay there this long (s)… */
  openAfter: 0.03,
  /** …and closes again below this. */
  closeAbove: 4,
  /** Nothing quieter than this counts, whatever the floor (dB). */
  absoluteMin: -70,
  /** Openness spans this many dB above the open threshold. */
  range: 22,
  attack: 0.035,
  release: 0.11,
  /** A new vowel must beat the current one by this much probability… */
  margin: 0.12,
  /** …and the current one has been held at least this long (s). */
  hold: 0.06,
  shapeSmoothing: 0.08,
  mouthCap: 0.9,
} as const;

export const MOUTH_CAP = LIP_SYNC.mouthCap;

/** Root mean square level of a block of samples, in dBFS (−100 for silence). */
export function rmsDb(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return rms > 1e-5 ? 20 * Math.log10(rms) : -100;
}

/**
 * Speech gate with an adaptive noise floor and hysteresis: it opens well above the
 * floor and closes only once the level falls most of the way back, so a voice that
 * wavers near the threshold doesn't flicker the mouth.
 */
export class VoiceGate {
  floor = -60;
  open = false;
  private above = 0;
  private openFor = 0;
  private primed = false;

  update(db: number, dt: number): boolean {
    if (!this.primed) {
      this.floor = clamp(db, -90, -25);
      this.primed = true;
    }
    // The floor sinks quickly to quiet moments and rises slowly, hardly at all mid-speech.
    // Speech pauses every few seconds; a gate open far longer is probably new noise
    // (a fan, traffic), so then the floor catches up faster.
    this.openFor = this.open ? this.openFor + dt : 0;
    const rate = db < this.floor ? 4 : !this.open ? 0.5 : this.openFor > 8 ? 0.15 : 0.012;
    this.floor = clamp(damp(this.floor, db, rate, dt), -90, -25);

    if (db < LIP_SYNC.absoluteMin) {
      this.open = false;
      this.above = 0;
      return false;
    }
    if (this.open) {
      if (db < this.floor + LIP_SYNC.closeAbove) this.open = false;
    } else {
      this.above = db > this.floor + LIP_SYNC.openAbove ? this.above + dt : 0;
      if (this.above >= LIP_SYNC.openAfter) this.open = true;
    }
    return this.open;
  }
}

/** Gentle start above the threshold, then linear: quiet speech still moves the lips a little. */
export function opennessCurve(x: number): number {
  const knee = 0.15;
  const v = clamp(x, 0, 1);
  const y = v < knee ? (v * v) / (2 * knee) : v - knee / 2;
  return y / (1 - knee / 2);
}

/**
 * The two strongest resonances in the speech bands, from an analyser's dB spectrum:
 * F1 in 200–1000 Hz, F2 from just above F1 to 3 kHz. The spectrum is smoothed across
 * ~5 bins first, so pitch harmonics don't masquerade as formants.
 */
export function estimateFormants(spectrumDb: ArrayLike<number>, sampleRate: number, fftSize: number): { f1: number; f2: number; energy: number } {
  const bin = sampleRate / fftSize;
  const n = spectrumDb.length;
  const power = new Float32Array(n);
  for (let i = 0; i < n; i++) power[i] = 10 ** ((spectrumDb[i] ?? -140) / 10);
  const smooth = new Float32Array(n);
  const kernel = [1, 2, 3, 2, 1];
  for (let i = 0; i < n; i++) {
    let s = 0;
    let w = 0;
    for (let k = -2; k <= 2; k++) {
      const j = i + k;
      if (j < 0 || j >= n) continue;
      const kw = kernel[k + 2] ?? 0;
      s += (power[j] ?? 0) * kw;
      w += kw;
    }
    smooth[i] = s / w;
  }
  const peak = (lo: number, hi: number): { hz: number; power: number } => {
    const a = Math.max(1, Math.floor(lo / bin));
    const b = Math.min(n - 2, Math.ceil(hi / bin));
    let best = a;
    for (let i = a; i <= b; i++) if ((smooth[i] ?? 0) > (smooth[best] ?? 0)) best = i;
    // Parabolic interpolation between neighbouring bins.
    const l = smooth[best - 1] ?? 0;
    const c = smooth[best] ?? 0;
    const r = smooth[best + 1] ?? 0;
    const d = l - 2 * c + r;
    const offset = d !== 0 ? clamp((0.5 * (l - r)) / d, -0.5, 0.5) : 0;
    return { hz: (best + offset) * bin, power: c };
  };
  const f1 = peak(200, 1000);
  const f2 = peak(Math.max(700, f1.hz + 250), 3000);
  return { f1: f1.hz, f2: f2.hz, energy: f1.power + f2.power };
}

/** Probability of each vowel for a formant pair (softmax over log-frequency distance). */
export function vowelProbabilities(f1: number, f2: number): Record<Vowel, number> {
  const out = { a: 0, i: 0, u: 0, e: 0, o: 0 };
  let total = 0;
  for (const v of VOWELS) {
    const [p1, p2] = VOWEL_FORMANTS[v];
    const d1 = Math.log(Math.max(f1, 50) / p1) / 0.28;
    const d2 = Math.log(Math.max(f2, 50) / p2) / 0.3;
    const score = Math.exp(-(d1 * d1 + d2 * d2) / 2);
    out[v] = score;
    total += score;
  }
  for (const v of VOWELS) out[v] = total > 0 ? out[v] / total : v === 'a' ? 1 : 0;
  return out;
}

/** Audio for one frame: time-domain samples and the analyser's dB spectrum. */
export interface AudioBlock {
  readonly time: ArrayLike<number>;
  readonly spectrum: ArrayLike<number>;
  readonly sampleRate: number;
  readonly fftSize: number;
}

/**
 * Microphone audio to mouth shapes (DESIGN §7.10): the gate decides whether she
 * speaks, loudness sets how far the jaw opens, and the formants pick the vowel, with
 * a margin and a minimum hold so shapes don't chatter.
 */
export class LipSync {
  readonly gate = new VoiceGate();
  private open = 0;
  private level = 0;
  private current: Vowel = 'a';
  private heldFor = 0;
  private readonly shape: Record<Vowel, number> = { a: 0, i: 0, u: 0, e: 0, o: 0 };
  private readonly vowels: Record<Vowel, number> = { a: 0, i: 0, u: 0, e: 0, o: 0 };
  private hum = 0;
  private humTime = Infinity;
  /** How long the gate has been open without a break. */
  private openRun = 0;
  private inPhrase = false;
  private phraseTime = 0;
  private silence = 0;
  private armed = true;
  private sincePeak = Infinity;
  private peaks = 0;
  private pauses = 0;
  private wasOpen = false;

  update(block: AudioBlock, dt: number): SpeechFrame {
    const db = rmsDb(block.time);
    const active = this.gate.update(db, dt);
    const threshold = this.gate.floor + LIP_SYNC.openAbove;
    const target = active ? opennessCurve((db - threshold + 3) / LIP_SYNC.range) : 0;
    const tau = target > this.open ? LIP_SYNC.attack : LIP_SYNC.release;
    this.open = damp(this.open, target, 1 / tau, dt);
    this.level = damp(this.level, active ? 1 : 0, active ? 10 : 1.6, dt);

    // Vowel choice, only while there's a voice to read.
    this.heldFor += dt;
    if (active) {
      const { f1, f2 } = estimateFormants(block.spectrum, block.sampleRate, block.fftSize);
      const p = vowelProbabilities(f1, f2);
      let best: Vowel = this.current;
      for (const v of VOWELS) if (p[v] > p[best]) best = v;
      if (best !== this.current && p[best] > p[this.current] + LIP_SYNC.margin && this.heldFor >= LIP_SYNC.hold) {
        this.current = best;
        this.heldFor = 0;
      }
      for (const v of VOWELS) {
        const goal = (v === this.current ? 0.8 : 0) + p[v] * 0.2;
        this.shape[v] = damp(this.shape[v], goal, 1 / LIP_SYNC.shapeSmoothing, dt);
      }
    }
    let sum = 0;
    for (const v of VOWELS) sum += this.shape[v];
    const scale = sum > 0 ? Math.min(1, LIP_SYNC.mouthCap / sum) : 0;
    for (const v of VOWELS) this.vowels[v] = this.shape[v] * scale * this.open;

    // Syllable peaks: the jaw dips, then opens wide again.
    this.sincePeak += dt;
    if (this.open < 0.45) this.armed = true;
    if (this.armed && this.open > 0.6 && this.sincePeak > 0.2) {
      this.peaks++;
      this.armed = false;
      this.sincePeak = 0;
    }

    // A sustained word closes on a soft ん.
    if (this.wasOpen && !active && this.openRun > 0.3) this.humTime = 0;
    this.openRun = active ? this.openRun + dt : 0;
    this.wasOpen = active;

    // Phrases: speech with gaps under 0.3 s. A phrase of a second or so that ends is
    // a natural moment for a blink.
    if (active) {
      if (!this.inPhrase) this.phraseTime = 0;
      this.inPhrase = true;
      this.silence = 0;
    } else {
      this.silence += dt;
    }
    if (this.inPhrase) {
      this.phraseTime += dt;
      if (this.silence > 0.3) {
        this.inPhrase = false;
        if (this.phraseTime - this.silence > 0.8) this.pauses++;
      }
    }
    this.humTime += dt;
    // A smooth bump: in over ~60 ms, out by 250 ms.
    this.hum = this.humTime < 0.25 ? 0.3 * Math.sin(Math.PI * (this.humTime / 0.25) ** 0.7) ** 2 : 0;

    return {
      active,
      level: this.level,
      open: this.open,
      vowels: this.vowels,
      hum: this.hum,
      peaks: this.peaks,
      pauses: this.pauses,
      db,
      floor: this.gate.floor,
    };
  }
}
