import { computeRms } from './voiceMimicUtils';

const PCM_SAMPLE_RATE = 24000;

export class PcmStreamPlayer {
  private ctx: AudioContext | null = null;
  private masterGainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private readonly maxVolumeCap = 0.85;
  private activeSources = new Set<AudioBufferSourceNode>();
  private onAmplitudeCb: ((level: number) => void) | null = null;
  private onEndCb: (() => void) | null = null;
  private finishTimer: number | null = null;
  private ampRafId: number | null = null;

  private clearFinishTimer(): void {
    if (this.finishTimer !== null) {
      window.clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
  }

  private stopAmplitudeLoop(): void {
    if (this.ampRafId !== null) {
      cancelAnimationFrame(this.ampRafId);
      this.ampRafId = null;
    }
    this.onAmplitudeCb?.(0);
  }

  private startAmplitudeLoop(): void {
    if (typeof requestAnimationFrame === 'undefined' || !this.analyserNode) return;
    if (this.ampRafId !== null) return;
    const analyser = this.analyserNode;
    const buf = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (!this.analyserNode || this.activeSources.size === 0) {
        this.ampRafId = null;
        this.onAmplitudeCb?.(0);
        return;
      }
      analyser.getFloatTimeDomainData(buf);
      const rms = computeRms(buf);
      this.onAmplitudeCb?.(Math.min(1, rms * 4.8));
      this.ampRafId = requestAnimationFrame(tick);
    };
    this.ampRafId = requestAnimationFrame(tick);
  }

  private fireEndOnce(): void {
    this.clearFinishTimer();
    this.stopAmplitudeLoop();
    const cb = this.onEndCb;
    this.onEndCb = null;
    this.onAmplitudeCb = null;
    cb?.();
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx({ sampleRate: PCM_SAMPLE_RATE });
      } catch {
        try {
          this.ctx = new AudioCtx();
        } catch {
          return null;
        }
      }
    }
    if (!this.masterGainNode && this.ctx) {
      const gain = this.ctx.createGain();
      gain.gain.value = this.maxVolumeCap;

      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.45;
      this.analyserNode = analyser;

      if (typeof this.ctx.createDynamicsCompressor === 'function') {
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -16;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        comp.attack.value = 0.005;
        comp.release.value = 0.14;
        gain.connect(comp);
        comp.connect(analyser);
        this.compressorNode = comp;
      } else {
        gain.connect(analyser);
      }
      analyser.connect(this.ctx.destination);
      this.masterGainNode = gain;
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /** Play an encoded WAV/MP3 base64 audio clip with live mouth amplitude callbacks. */
  public async playEncodedAudioBase64(
    base64: string,
    callbacks: {
      onStart?: () => void;
      onAmplitude?: (level: number) => void;
      onEnd?: () => void;
    }
  ): Promise<boolean> {
    const ctx = this.ensureContext();
    if (!ctx || !base64) return false;

    this.stop();
    this.onAmplitudeCb = callbacks.onAmplitude ?? null;
    this.onEndCb = callbacks.onEnd ?? null;

    try {
      const binary = window.atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
      const source = ctx.createBufferSource();
      source.buffer = decoded;
      source.connect(this.masterGainNode ?? ctx.destination);

      this.activeSources.add(source);
      callbacks.onStart?.();
      this.startAmplitudeLoop();

      source.onended = () => {
        this.activeSources.delete(source);
        if (this.activeSources.size === 0) {
          this.fireEndOnce();
        }
      };

      const safetyMs = Math.min(
        18000,
        Math.max(600, Math.ceil(decoded.duration * 1000) + 600)
      );
      this.finishTimer = window.setTimeout(() => {
        this.activeSources.clear();
        this.fireEndOnce();
      }, safetyMs);

      source.start(0);
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  public stop(): void {
    this.clearFinishTimer();
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop();
      } catch {
        // Ignore already-stopped source
      }
    }
    this.activeSources.clear();
    this.stopAmplitudeLoop();
    this.onAmplitudeCb = null;
    this.onEndCb = null;
  }
}

export const pcmStreamPlayer = new PcmStreamPlayer();
