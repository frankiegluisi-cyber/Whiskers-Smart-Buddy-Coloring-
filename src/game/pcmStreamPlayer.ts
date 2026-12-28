import { getSharedAudioContext } from './audioContext';
import { computeRms } from './voiceMimicUtils';

export class PcmStreamPlayer {
  private ctx: AudioContext | null = null;
  private boundCtx: AudioContext | null = null;
  private masterGainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private readonly maxVolumeCap = 0.85;
  private activeSources = new Set<AudioBufferSourceNode>();
  private onAmplitudeCb: ((level: number) => void) | null = null;
  private onEndCb: (() => void) | null = null;
  private finishTimer: number | null = null;
  private ampRafId: number | null = null;
  private playToken = 0;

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
    if (typeof requestAnimationFrame === 'undefined' || !this.analyserNode) {
      return;
    }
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
    const shared = getSharedAudioContext();
    if (!shared) return null;
    this.ctx = shared;

    if (!this.masterGainNode || !this.analyserNode || this.boundCtx !== shared) {
      const gain = shared.createGain();
      gain.gain.value = this.maxVolumeCap;

      const analyser = shared.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.45;
      this.analyserNode = analyser;

      if (typeof shared.createDynamicsCompressor === 'function') {
        const comp = shared.createDynamicsCompressor();
        comp.threshold.value = -16;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        comp.attack.value = 0.005;
        comp.release.value = 0.14;
        gain.connect(comp);
        comp.connect(analyser);
        this.compressorNode = comp;
      } else {
        this.compressorNode = null;
        gain.connect(analyser);
      }
      analyser.connect(shared.destination);
      this.masterGainNode = gain;
      this.boundCtx = shared;
    }

    return shared;
  }

  private async resumeWithTimeout(
    ctx: AudioContext,
    timeoutMs = 600
  ): Promise<boolean> {
    if (ctx.state === 'running') return true;
    let timer: number | null = null;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise<void>((resolve) => {
          timer = window.setTimeout(resolve, timeoutMs);
        }),
      ]);
    } catch {
      return false;
    } finally {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    }
    return String(ctx.state) === 'running';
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
    const myToken = this.playToken;
    this.onAmplitudeCb = callbacks.onAmplitude ?? null;
    this.onEndCb = callbacks.onEnd ?? null;

    try {
      const running = await this.resumeWithTimeout(ctx, 600);
      if (myToken !== this.playToken) return false;
      if (!running) {
        this.stop();
        return false;
      }

      const binary = window.atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
      if (myToken !== this.playToken) return false;

      const source = ctx.createBufferSource();
      source.buffer = decoded;
      source.connect(this.masterGainNode ?? ctx.destination);

      this.activeSources.add(source);
      callbacks.onStart?.();
      this.startAmplitudeLoop();

      source.onended = () => {
        this.activeSources.delete(source);
        if (this.activeSources.size === 0 && myToken === this.playToken) {
          this.fireEndOnce();
        }
      };

      const safetyMs = Math.min(
        18000,
        Math.max(600, Math.ceil(decoded.duration * 1000) + 600)
      );
      this.finishTimer = window.setTimeout(() => {
        if (myToken !== this.playToken) return;
        this.activeSources.clear();
        this.fireEndOnce();
      }, safetyMs);

      source.start(0);
      return true;
    } catch {
      if (myToken === this.playToken) {
        this.stop();
      }
      return false;
    }
  }

  public stop(): void {
    this.playToken += 1;
    this.clearFinishTimer();
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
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
