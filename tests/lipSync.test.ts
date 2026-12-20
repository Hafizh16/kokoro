import { describe, expect, it } from 'vitest';
import { Rng } from '../src/motion/rng';
import {
  estimateFormants,
  LIP_SYNC,
  LipSync,
  MOUTH_CAP,
  opennessCurve,
  rmsDb,
  VOWEL_FORMANTS,
  VOWELS,
  VoiceGate,
  vowelProbabilities,
  type Vowel,
} from '../src/voice/lipSync';

const RATE = 48000;
const FFT = 1024;
const DT = 1 / 60;

/** An analyser-style dB spectrum with resonances at f1 and f2 over a harmonic voice. */
function spectrum(f1: number, f2: number, level = -30): Float32Array {
  const out = new Float32Array(FFT / 2);
  const bin = RATE / FFT;
  for (let i = 0; i < out.length; i++) {
    const f = i * bin;
    const envelope = 34 * Math.exp(-(((f - f1) / 140) ** 2)) + 26 * Math.exp(-(((f - f2) / 200) ** 2));
    // Pitch harmonics at 220 Hz ripple the spectrum, as a real voice does.
    const ripple = 6 * Math.cos((2 * Math.PI * f) / 220);
    out[i] = level - 50 + envelope + ripple - f / 400;
  }
  return out;
}

function sine(amplitude: number, n = FFT): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE);
  return out;
}

/** Samples at roughly `db` dBFS RMS. */
function atDb(db: number): Float32Array {
  return sine(Math.SQRT2 * 10 ** (db / 20));
}

describe('levels', () => {
  it('measures RMS in dBFS', () => {
    expect(Math.abs(rmsDb(atDb(-20)) + 20)).toBeLessThan(0.2);
    expect(Math.abs(rmsDb(atDb(-45)) + 45)).toBeLessThan(0.2);
    expect(rmsDb(new Float32Array(64))).toBe(-100);
  });

  it('opens the mouth with a gentle knee, then proportionally', () => {
    expect(opennessCurve(0)).toBe(0);
    expect(opennessCurve(1)).toBeCloseTo(1, 6);
    expect(opennessCurve(0.05)).toBeLessThan(0.05);
    for (let x = 0; x < 1; x += 0.01) expect(opennessCurve(x + 0.01)).toBeGreaterThan(opennessCurve(x));
  });
});

describe('VoiceGate', () => {
  it('stays shut on room noise, opens on speech, and holds through dips', () => {
    const gate = new VoiceGate();
    const rng = new Rng(4);
    for (let i = 0; i < 180; i++) expect(gate.update(-55 + rng.range(-2.5, 2.5), DT)).toBe(false);
    expect(gate.floor).toBeGreaterThan(-60);
    expect(gate.floor).toBeLessThan(-53);

    let opened = -1;
    for (let i = 0; i < 10; i++) if (gate.update(-30, DT) && opened < 0) opened = i;
    expect(opened).toBeGreaterThanOrEqual(1);
    expect(opened).toBeLessThanOrEqual(3);

    // A soft syllable between the close and open thresholds keeps it open.
    const floor = gate.floor;
    for (let i = 0; i < 20; i++) expect(gate.update(floor + (LIP_SYNC.openAbove + LIP_SYNC.closeAbove) / 2, DT)).toBe(true);
    expect(gate.update(floor + 1, DT)).toBe(false);
  });

  it('does not flicker on a level wavering around the threshold', () => {
    const gate = new VoiceGate();
    for (let i = 0; i < 120; i++) gate.update(-60, DT);
    const threshold = gate.floor + LIP_SYNC.openAbove;
    let changes = 0;
    let was = gate.open;
    for (let i = 0; i < 300; i++) {
      gate.update(threshold + (i % 2 === 0 ? 1.5 : -1.5), DT);
      if (gate.open !== was) changes++;
      was = gate.open;
    }
    expect(changes).toBeLessThanOrEqual(1);
  });

  it('keeps its floor through a long sentence', () => {
    const gate = new VoiceGate();
    for (let i = 0; i < 120; i++) gate.update(-58, DT);
    const before = gate.floor;
    for (let i = 0; i < 420; i++) gate.update(-28 + 6 * Math.sin(i / 5), DT);
    expect(gate.open).toBe(true);
    expect(gate.floor - before).toBeLessThan(4);
  });

  it('gives up on a level that never pauses, so new room noise stops moving her lips', () => {
    const gate = new VoiceGate();
    for (let i = 0; i < 120; i++) gate.update(-60, DT);
    for (let i = 0; i < 3; i++) gate.update(-40, DT);
    expect(gate.open).toBe(true);
    let closedAt = -1;
    for (let i = 0; i < 60 * 40 && closedAt < 0; i++) if (!gate.update(-40, DT)) closedAt = i * DT;
    expect(closedAt).toBeGreaterThan(8);
    expect(closedAt).toBeLessThan(30);
  });
});

describe('vowels', () => {
  it('recognises each vowel from its formants', () => {
    for (const v of VOWELS) {
      const [f1, f2] = VOWEL_FORMANTS[v];
      const est = estimateFormants(spectrum(f1, f2), RATE, FFT);
      expect(Math.abs(est.f1 - f1) / f1).toBeLessThan(0.15);
      expect(Math.abs(est.f2 - f2) / f2).toBeLessThan(0.15);
      const p = vowelProbabilities(est.f1, est.f2);
      const best = VOWELS.reduce((a, b) => (p[b] > p[a] ? b : a));
      expect(best).toBe(v);
    }
  });

  it('settles on the spoken vowel, with the mouth sum capped', () => {
    for (const v of VOWELS) {
      const sync = new LipSync();
      for (let i = 0; i < 60; i++) sync.update({ time: atDb(-60), spectrum: spectrum(300, 1500, -80), sampleRate: RATE, fftSize: FFT }, DT);
      const [f1, f2] = VOWEL_FORMANTS[v];
      let frame = sync.update({ time: atDb(-22), spectrum: spectrum(f1, f2), sampleRate: RATE, fftSize: FFT }, DT);
      for (let i = 0; i < 30; i++) frame = sync.update({ time: atDb(-22), spectrum: spectrum(f1, f2), sampleRate: RATE, fftSize: FFT }, DT);
      const sum = VOWELS.reduce((s, x) => s + frame.vowels[x], 0);
      expect(frame.active).toBe(true);
      expect(sum).toBeLessThanOrEqual(MOUTH_CAP + 1e-6);
      expect(sum).toBeGreaterThan(0.5);
      const best = VOWELS.reduce((a, b) => (frame.vowels[b] > frame.vowels[a] ? b : a));
      expect(best).toBe(v);
    }
  });

  it('does not chatter between neighbouring vowels', () => {
    const sync = new LipSync();
    for (let i = 0; i < 60; i++) sync.update({ time: atDb(-60), spectrum: spectrum(300, 1500, -80), sampleRate: RATE, fftSize: FFT }, DT);
    // Halfway between え and い, nudged either way every frame.
    let switches = 0;
    let last: Vowel | null = null;
    for (let i = 0; i < 120; i++) {
      const f1 = i % 2 === 0 ? 390 : 420;
      const f2 = i % 2 === 0 ? 2150 : 2050;
      const frame = sync.update({ time: atDb(-24), spectrum: spectrum(f1, f2), sampleRate: RATE, fftSize: FFT }, DT);
      const best = VOWELS.reduce((a, b) => (frame.vowels[b] > frame.vowels[a] ? b : a));
      if (i > 10 && last !== null && best !== last) switches++;
      last = best;
    }
    expect(switches).toBeLessThanOrEqual(1);
  });
});

describe('LipSync', () => {
  it('opens fast and closes a little slower, counting syllables', () => {
    const sync = new LipSync();
    const quiet = { time: atDb(-62), spectrum: spectrum(300, 1500, -80), sampleRate: RATE, fftSize: FFT };
    const loud = { time: atDb(-20), spectrum: spectrum(850, 1250), sampleRate: RATE, fftSize: FFT };
    for (let i = 0; i < 60; i++) sync.update(quiet, DT);
    // Four syllables, ~4 per second.
    let frame = sync.update(quiet, DT);
    const opens: number[] = [];
    for (let s = 0; s < 4; s++) {
      for (let i = 0; i < 8; i++) opens.push((frame = sync.update(loud, DT)).open);
      for (let i = 0; i < 7; i++) frame = sync.update(quiet, DT);
    }
    expect(Math.max(...opens)).toBeGreaterThan(0.8);
    expect(frame.peaks).toBe(4);
    // Attack: most of the way open within 4 frames (~67 ms).
    expect(opens[3]).toBeGreaterThan(0.6);
    expect(frame.pauses).toBe(0);
    // A sustained last word, then quiet: the mouth closes on a hum, and the phrase ends.
    for (let i = 0; i < 30; i++) frame = sync.update(loud, DT);
    expect(frame.peaks).toBe(5);
    let hum = 0;
    for (let i = 0; i < 40; i++) {
      frame = sync.update(quiet, DT);
      hum = Math.max(hum, frame.hum);
    }
    expect(frame.open).toBeLessThan(0.01);
    expect(hum).toBeGreaterThan(0.2);
    expect(frame.pauses).toBe(1);
    expect(frame.level).toBeLessThan(0.6);
  });
});
