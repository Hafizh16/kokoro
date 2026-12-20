import type { AudioBlock } from './lipSync';

export type MicProblem = 'insecure' | 'unsupported' | 'denied' | 'no-device' | 'busy' | 'failed';

export class MicError extends Error {
  constructor(
    readonly problem: MicProblem,
    message: string,
  ) {
    super(message);
    this.name = 'MicError';
  }
}

/** What to tell the person for each way the microphone can fail. */
export const MIC_MESSAGES: Readonly<Record<MicProblem, string>> = {
  insecure: 'The microphone needs a secure page (https). Open KOKORO from its https address.',
  unsupported: 'This browser can’t share its microphone with a web page.',
  denied: 'Microphone access is blocked. Allow it for this site in the browser’s settings, then try again.',
  'no-device': 'No microphone found. Plug one in or check that it’s enabled.',
  busy: 'Another app is using the microphone. Close it and try again.',
  failed: 'The microphone couldn’t start.',
};

function classify(error: unknown): MicError {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  const problem: MicProblem =
    name === 'NotAllowedError' || name === 'SecurityError'
      ? 'denied'
      : name === 'NotFoundError' || name === 'OverconstrainedError'
        ? 'no-device'
        : name === 'NotReadableError' || name === 'AbortError'
          ? 'busy'
          : 'failed';
  return new MicError(problem, MIC_MESSAGES[problem]);
}

const FFT_SIZE = 1024;

/**
 * The microphone, analysed in the page (DESIGN §7.10). Audio never leaves the
 * device: it goes from getUserMedia into an AnalyserNode and nowhere else, and
 * nothing is recorded.
 */
export class Microphone {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private time = new Float32Array(FFT_SIZE);
  private spectrum = new Float32Array(FFT_SIZE / 2);
  private starting: Promise<void> | null = null;

  get live(): boolean {
    return this.analyser !== null;
  }

  async start(): Promise<void> {
    if (this.live) return;
    this.starting ??= this.open().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async open(): Promise<void> {
    if (!window.isSecureContext) throw new MicError('insecure', MIC_MESSAGES.insecure);
    const media = navigator.mediaDevices as MediaDevices | undefined;
    if (typeof media?.getUserMedia !== 'function' || typeof AudioContext === 'undefined') {
      throw new MicError('unsupported', MIC_MESSAGES.unsupported);
    }
    let stream: MediaStream;
    try {
      stream = await media.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      });
    } catch (error) {
      throw classify(error);
    }
    try {
      const context = new AudioContext({ latencyHint: 'interactive' });
      if (context.state === 'suspended') await context.resume();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0.4;
      analyser.minDecibels = -110;
      analyser.maxDecibels = -10;
      source.connect(analyser);
      this.context = context;
      this.stream = stream;
      this.analyser = analyser;
      this.time = new Float32Array(analyser.fftSize);
      this.spectrum = new Float32Array(analyser.frequencyBinCount);
      // If the track ends (unplugged, revoked), stop cleanly.
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          this.stop();
          this.onEnded?.();
        });
      }
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      throw error instanceof MicError ? error : new MicError('failed', MIC_MESSAGES.failed);
    }
  }

  /** Called when the browser ends the stream on its own. */
  onEnded: (() => void) | null = null;

  /** This frame's audio, or null when off. */
  read(): AudioBlock | null {
    const analyser = this.analyser;
    const context = this.context;
    if (!analyser || !context) return null;
    analyser.getFloatTimeDomainData(this.time);
    analyser.getFloatFrequencyData(this.spectrum);
    return { time: this.time, spectrum: this.spectrum, sampleRate: context.sampleRate, fftSize: analyser.fftSize };
  }

  stop(): void {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    void this.context?.close().catch(() => undefined);
    this.stream = null;
    this.context = null;
    this.analyser = null;
  }
}
