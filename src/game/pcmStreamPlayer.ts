import { computeRms } from './voiceMimicUtils';

const PCM_SAMPLE_RATE = 24000;

export class PcmStreamPlayer {
  private ctx: AudioContext | null = null;
  private masterGainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private maxVolumeCap = 0.85;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private leftoverByte: number | null = null;
  private streamDone = false;
  private hasPlayedAny = false;
  private onStartCb: (() => void) | null = null;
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

  public setMaxVolumeCap(cap: number): void {
    const safeCap = Number.isFinite(cap)
      ? Math.max(0.2, Math.min(1, cap))
      : 0.85;
    this.maxVolumeCap = safeCap;
    if (this.masterGainNode && this.ctx) {
      try {
        this.masterGainNode.gain.setTargetAtTime(
          safeCap,
          this.ctx.currentTime,
          0.03
        );
      } catch {
        this.masterGainNode.gain.value = safeCap;
      }
    }
  }

  public unlock(): void {
    this.ensureContext();
  }

  public beginStream(callbacks: {
    onStart?: () => void;
    onAmplitude?: (level: number) => void;
    onEnd?: () => void;
  }): void {
    this.stop();
    this.onStartCb = callbacks.onStart ?? null;
    this.onAmplitudeCb = callbacks.onAmplitude ?? null;
    this.onEndCb = callbacks.onEnd ?? null;
    this.streamDone = false;
    this.hasPlayedAny = false;
    this.leftoverByte = null;
    const ctx = this.ensureContext();
    this.nextStartTime = ctx ? ctx.currentTime + 0.02 : 0;
  }

  public pushBase64Pcm(base64: string): void {
    const ctx = this.ensureContext();
    if (!ctx || !base64) return;

    const binary = window.atob(base64);
    const rawLen = binary.length;
    const totalBytes = rawLen + (this.leftoverByte !== null ? 1 : 0);
    if (totalBytes < 2) {
      if (rawLen === 1) this.leftoverByte = binary.charCodeAt(0);
      return;
    }

    const usableBytes = totalBytes - (totalBytes % 2);
    const buf = new Uint8Array(usableBytes);
    let offset = 0;
    if (this.leftoverByte !== null) {
      buf[0] = this.leftoverByte;
      offset = 1;
      this.leftoverByte = null;
    }

    const copyCount = usableBytes - offset;
    for (let i = 0; i < copyCount; i++) {
      buf[offset + i] = binary.charCodeAt(i);
    }
    if (copyCount < rawLen) {
      this.leftoverByte = binary.charCodeAt(rawLen - 1);
    }

    const sampleCount = usableBytes / 2;
    const floatSamples = new Float32Array(sampleCount);
    const view = new DataView(buf.buffer);
    for (let i = 0; i < sampleCount; i++) {
      floatSamples[i] = view.getInt16(i * 2, true) / 32768;
    }

    const audioBuffer = ctx.createBuffer(1, sampleCount, PCM_SAMPLE_RATE);
    audioBuffer.copyToChannel(floatSamples, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.masterGainNode ?? ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.015, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;
    this.activeSources.add(source);

    if (!this.hasPlayedAny) {
      this.hasPlayedAny = true;
      this.onStartCb?.();
      this.startAmplitudeLoop();
    }

    source.onended = () => {
      this.activeSources.delete(source);
      if (this.streamDone && this.activeSources.size === 0) {
        this.fireEndOnce();
      }
    };

    source.start(startAt);
  }

  public finishStream(): boolean {
    this.streamDone = true;
    if (this.activeSources.size === 0) {
      this.fireEndOnce();
    } else if (typeof window !== 'undefined') {
      this.clearFinishTimer();
      const remainingSec = this.ctx
        ? Math.max(0, this.nextStartTime - this.ctx.currentTime)
        : 0;
      const safetyMs = Math.min(
        18000,
        Math.max(500, Math.ceil(remainingSec * 1000) + 600)
      );
      this.finishTimer = window.setTimeout(() => {
        this.activeSources.clear();
        this.fireEndOnce();
      }, safetyMs);
    }
    return this.hasPlayedAny;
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
    this.onStartCb = callbacks.onStart ?? null;
    this.onAmplitudeCb = callbacks.onAmplitude ?? null;
    this.onEndCb = callbacks.onEnd ?? null;
    this.streamDone = true;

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
      this.hasPlayedAny = true;
      this.onStartCb?.();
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
    this.streamDone = true;
    this.leftoverByte = null;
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
    this.onStartCb = null;
    this.onAmplitudeCb = null;
    this.onEndCb = null;
  }
}

export const pcmStreamPlayer = new PcmStreamPlayer();
