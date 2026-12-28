import {
  getSharedAudioContext,
  unlockSharedAudioContext,
} from './audioContext';
import {
  computeRms,
  computeSillyReplayRate,
  createAdaptiveVadState,
  extractTrimmedPcm,
  mergePcmChunks,
  resolveMimicPlaybackRate,
  stepAdaptiveVad,
  VOICE_MIMIC_CONFIG,
  WHISKERS_ECHO_PRESET,
  type AdaptiveVadState,
} from './voiceMimicUtils';

export type VoiceMimicErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'no_microphone'
  | 'timeout'
  | 'heavy_noise'
  | 'capture_failed';

export interface VoiceMimicStartOptions {
  playbackRate?: number;
}

export interface VoiceMimicCallbacks {
  playbackRate?: number;
  onListeningStart?: () => void;
  onVoiceActivity?: (level: number) => void;
  onSpeechGateChange?: (active: boolean) => void;
  onNoiseRejected?: (heavyNoise: boolean) => void;
  onPlaybackStart?: () => void;
  onPlaybackAmplitude?: (level: number) => void;
  onPlaybackEnd?: () => void;
  onNoSpeech?: () => void;
  onError?: (code: VoiceMimicErrorCode, friendlyMessage: string) => void;
}

const LAST_RECORDING_TTL_MS = 45_000;

// === INLINE AUDIOWORKLET PROCESSOR ===
const WORKLET_PROCESSOR_NAME = 'whiskers-voice-copy-processor';
const WORKLET_SOURCE = `
class WhiskersVoiceCopyProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(1024);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    let i = 0;
    while (i < channel.length) {
      const space = this._buffer.length - this._offset;
      const copyCount = Math.min(space, channel.length - i);
      this._buffer.set(channel.subarray(i, i + copyCount), this._offset);
      this._offset += copyCount;
      i += copyCount;
      if (this._offset >= this._buffer.length) {
        const chunk = this._buffer;
        this.port.postMessage(chunk, [chunk.buffer]);
        this._buffer = new Float32Array(1024);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', WhiskersVoiceCopyProcessor);
`;

// === DIRECT VOICE-COPY ENGINE (ZERO AI CALLS, INSTANT PITCH-SHIFTED CAT ECHO) ===
export class VoiceMimicEngine {
  private ctx: AudioContext | null = null;
  private workletLoadedCtx: WeakSet<AudioContext> = new WeakSet();
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highPassFilter: BiquadFilterNode | null = null;
  private lowPassFilter: BiquadFilterNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private fallbackProcessor: ScriptProcessorNode | null = null;
  private silentGainNode: GainNode | null = null;

  private playbackRate: number = VOICE_MIMIC_CONFIG.playbackRate;
  private readonly maxVolumeCap = 0.85;

  private playbackSource: AudioBufferSourceNode | null = null;
  private playbackNodes: AudioNode[] = [];
  private playbackCompressor: DynamicsCompressorNode | null = null;
  private playbackAnalyser: AnalyserNode | null = null;
  private playbackAmplitudeCb: ((level: number) => void) | null = null;
  private playbackRafId: number | null = null;
  private playbackTimer: number | null = null;

  private startTimeoutTimer: number | null = null;
  private noSpeechTimer: number | null = null;
  private maxRecordTimer: number | null = null;

  private vadState: AdaptiveVadState | null = null;
  private chunks: Float32Array[] = [];
  private isStarting = false;
  private isRecording = false;
  private heardSpeech = false;
  private sawHeavyNoise = false;
  private sessionToken = 0;
  private activeCallbacks: VoiceMimicCallbacks | null = null;
  private lastAudioBuffer: AudioBuffer | null = null;
  private lastRecordingExpiresAt = 0;

  public setPlaybackRate(rate?: number): void {
    this.playbackRate = resolveMimicPlaybackRate(rate);
  }

  private ensureContext(): AudioContext | null {
    const shared = getSharedAudioContext();
    if (!shared) return null;
    this.ctx = shared;
    if (shared.state === 'suspended') {
      shared.resume().catch(() => {});
    }
    return shared;
  }

  private async ensureWorkletLoaded(ctx: AudioContext): Promise<boolean> {
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      return false;
    }
    if (this.workletLoadedCtx.has(ctx)) return true;
    try {
      const blob = new Blob([WORKLET_SOURCE], {
        type: 'application/javascript',
      });
      const url = URL.createObjectURL(blob);
      try {
        await ctx.audioWorklet.addModule(url);
        this.workletLoadedCtx.add(ctx);
        return true;
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      return false;
    }
  }

  public isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia)
    );
  }

  public hasLastRecording(): boolean {
    return (
      this.lastAudioBuffer !== null && Date.now() < this.lastRecordingExpiresAt
    );
  }

  public unlock(): void {
    void unlockSharedAudioContext();
    this.ensureContext();
  }

  private clearStartTimer(): void {
    if (this.startTimeoutTimer !== null) {
      window.clearTimeout(this.startTimeoutTimer);
      this.startTimeoutTimer = null;
    }
  }

  private clearRecordTimers(): void {
    this.clearStartTimer();
    if (this.noSpeechTimer !== null) {
      window.clearTimeout(this.noSpeechTimer);
      this.noSpeechTimer = null;
    }
    if (this.maxRecordTimer !== null) {
      window.clearTimeout(this.maxRecordTimer);
      this.maxRecordTimer = null;
    }
  }

  private clearPlaybackTimer(): void {
    if (this.playbackTimer !== null) {
      window.clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  private stopPlaybackAmplitudeLoop(): void {
    if (this.playbackRafId !== null) {
      cancelAnimationFrame(this.playbackRafId);
      this.playbackRafId = null;
    }
  }

  private teardownCaptureNodes(): void {
    this.clearRecordTimers();
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.workletNode = null;
    }
    if (this.fallbackProcessor) {
      this.fallbackProcessor.onaudioprocess = null;
      try {
        this.fallbackProcessor.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.fallbackProcessor = null;
    }
    if (this.lowPassFilter) {
      try {
        this.lowPassFilter.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.lowPassFilter = null;
    }
    if (this.highPassFilter) {
      try {
        this.highPassFilter.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.highPassFilter = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.sourceNode = null;
    }
    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.silentGainNode = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop error
        }
      }
      this.mediaStream = null;
    }
  }

  public stopPlayback(): void {
    this.clearPlaybackTimer();
    this.stopPlaybackAmplitudeLoop();
    if (this.playbackSource) {
      try {
        this.playbackSource.onended = null;
        this.playbackSource.stop();
        this.playbackSource.disconnect();
      } catch {
        // Ignore already-stopped source
      }
      this.playbackSource = null;
    }
    if (this.playbackNodes.length > 0) {
      for (const node of this.playbackNodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect error
        }
      }
      this.playbackNodes = [];
    }
    if (this.playbackCompressor) {
      try {
        this.playbackCompressor.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.playbackCompressor = null;
    }
    if (this.playbackAnalyser) {
      try {
        this.playbackAnalyser.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.playbackAnalyser = null;
    }
    const ampCb = this.playbackAmplitudeCb;
    this.playbackAmplitudeCb = null;
    ampCb?.(0);
  }

  public cancelAll(): void {
    this.sessionToken += 1;
    this.isStarting = false;
    this.isRecording = false;
    this.heardSpeech = false;
    this.sawHeavyNoise = false;
    this.vadState = null;
    this.chunks = [];
    this.teardownCaptureNodes();
    this.stopPlayback();
    this.activeCallbacks = null;
  }

  private handleCapturedFrame(frame: Float32Array): void {
    if (!this.isRecording) return;
    this.chunks.push(frame);

    const rms = computeRms(frame);
    if (rms >= VOICE_MIMIC_CONFIG.heavyNoiseRms) {
      this.sawHeavyNoise = true;
    }
    const level = Math.min(1, rms * 9);
    this.activeCallbacks?.onVoiceActivity?.(level);

    const now = performance.now();
    const vad = this.vadState ?? (this.vadState = createAdaptiveVadState(now));
    const step = stepAdaptiveVad(vad, rms, now);
    this.heardSpeech = vad.heardSpeech;

    if (step.transientRejected) {
      this.activeCallbacks?.onNoiseRejected?.(
        Boolean(vad.noiseFloorClamped || this.sawHeavyNoise)
      );
    }
    if (step.gateChangedTo !== null) {
      this.activeCallbacks?.onSpeechGateChange?.(step.gateChangedTo);
    }
    if (step.shouldFinish) {
      this.finishAndRepeat();
    }
  }

  public async startListening(
    callbacks: VoiceMimicCallbacks,
    options?: VoiceMimicStartOptions
  ): Promise<boolean> {
    this.cancelAll();
    const myToken = this.sessionToken;
    const requestedRate = options?.playbackRate ?? callbacks.playbackRate;
    if (requestedRate !== undefined) {
      this.setPlaybackRate(requestedRate);
    } else {
      this.setPlaybackRate(WHISKERS_ECHO_PRESET.playbackRate);
    }

    this.isStarting = true;
    this.activeCallbacks = callbacks;

    if (!this.isSupported()) {
      this.isStarting = false;
      callbacks.onError?.(
        'unsupported',
        'Tap Whiskers or pick a color to play!'
      );
      return false;
    }

    const ctx = this.ensureContext();
    if (!ctx) {
      this.isStarting = false;
      callbacks.onError?.(
        'unsupported',
        'Tap Whiskers or pick a color to play!'
      );
      return false;
    }

    this.startTimeoutTimer = window.setTimeout(() => {
      if (myToken === this.sessionToken && this.isStarting) {
        const cb = this.activeCallbacks;
        this.cancelAll();
        cb?.onError?.('timeout', 'Mic took a little nap — tap Echo to try again!');
      }
    }, VOICE_MIMIC_CONFIG.startTimeoutMs);

    try {
      const [stream, hasWorklet] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: false,
            autoGainControl: true,
          },
        }),
        this.ensureWorkletLoaded(ctx),
      ]);

      this.clearStartTimer();

      if (myToken !== this.sessionToken) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore
          }
        }
        return false;
      }

      if (ctx.state !== 'running') {
        await ctx.resume().catch(() => {});
      }

      if (myToken !== this.sessionToken) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore
          }
        }
        return false;
      }

      const startedAt = performance.now();
      this.mediaStream = stream;
      this.chunks = [];
      this.isStarting = false;
      this.isRecording = true;
      this.heardSpeech = false;
      this.sawHeavyNoise = false;
      this.vadState = createAdaptiveVadState(startedAt);

      const source = ctx.createMediaStreamSource(stream);
      const highPass = ctx.createBiquadFilter();
      highPass.type = 'highpass';
      highPass.frequency.value = VOICE_MIMIC_CONFIG.highPassHz;
      highPass.Q.value = VOICE_MIMIC_CONFIG.filterQ;

      const lowPass = ctx.createBiquadFilter();
      lowPass.type = 'lowpass';
      lowPass.frequency.value = VOICE_MIMIC_CONFIG.lowPassHz;
      lowPass.Q.value = VOICE_MIMIC_CONFIG.filterQ;

      source.connect(highPass);
      highPass.connect(lowPass);

      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      if (hasWorklet) {
        const worklet = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME);
        worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array) {
            this.handleCapturedFrame(event.data);
          }
        };
        lowPass.connect(worklet);
        worklet.connect(silentGain);
        silentGain.connect(ctx.destination);
        this.workletNode = worklet;
      } else {
        const processor = ctx.createScriptProcessor(2048, 1, 1);
        processor.onaudioprocess = (event: AudioProcessingEvent) => {
          const input = event.inputBuffer.getChannelData(0);
          const copy = new Float32Array(input.length);
          copy.set(input);
          this.handleCapturedFrame(copy);
        };
        lowPass.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(ctx.destination);
        this.fallbackProcessor = processor;
      }

      this.sourceNode = source;
      this.highPassFilter = highPass;
      this.lowPassFilter = lowPass;
      this.silentGainNode = silentGain;

      callbacks.onListeningStart?.();

      this.noSpeechTimer = window.setTimeout(() => {
        if (this.isRecording && !this.heardSpeech) {
          this.finishAndRepeat();
        }
      }, VOICE_MIMIC_CONFIG.noSpeechTimeoutMs);

      this.maxRecordTimer = window.setTimeout(() => {
        if (this.isRecording) {
          this.finishAndRepeat();
        }
      }, VOICE_MIMIC_CONFIG.maxRecordMs);

      return true;
    } catch (err: unknown) {
      this.clearStartTimer();
      this.isStarting = false;
      this.teardownCaptureNodes();
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        callbacks.onError?.(
          'permission_denied',
          'Ask a grown-up to allow the mic, then tap Echo!'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        callbacks.onError?.(
          'no_microphone',
          'No mic found right now — tap Whiskers to play!'
        );
      } else {
        callbacks.onError?.(
          'capture_failed',
          'Mic hiccup! Tap Echo to try again.'
        );
      }
      return false;
    }
  }

  public finishAndRepeat(): void {
    if (!this.isRecording) {
      if (this.isStarting) {
        const cb = this.activeCallbacks;
        this.cancelAll();
        cb?.onNoSpeech?.();
      }
      return;
    }
    this.isRecording = false;
    const capturedChunks = this.chunks;
    this.chunks = [];
    const vad = this.vadState;
    const heardSpeech = this.heardSpeech;
    const heavyNoise = Boolean(vad?.noiseFloorClamped || this.sawHeavyNoise);
    this.teardownCaptureNodes();

    const callbacks = this.activeCallbacks;
    const ctx = this.ensureContext();
    if (!ctx || capturedChunks.length === 0) {
      callbacks?.onNoSpeech?.();
      return;
    }

    const merged = mergePcmChunks(capturedChunks);
    const trimThreshold = Math.max(
      VOICE_MIMIC_CONFIG.trimThreshold,
      vad ? vad.stopThreshold : 0
    );
    const trimmed = extractTrimmedPcm(
      merged,
      trimThreshold,
      VOICE_MIMIC_CONFIG.trimPadSamples,
      Math.max(1600, Math.floor(ctx.sampleRate * 0.08))
    );

    if (!trimmed) {
      if (!heardSpeech && capturedChunks.length > 0) {
        callbacks?.onNoiseRejected?.(heavyNoise);
      }
      callbacks?.onNoSpeech?.();
      return;
    }

    const buffer = ctx.createBuffer(1, trimmed.length, ctx.sampleRate);
    buffer.getChannelData(0).set(trimmed);
    this.lastAudioBuffer = buffer;
    this.lastRecordingExpiresAt = Date.now() + LAST_RECORDING_TTL_MS;
    this.playBufferInCatVoice(buffer, callbacks ?? undefined);
  }

  public replayLast(
    callbacks?: {
      onPlaybackStart?: () => void;
      onPlaybackAmplitude?: (level: number) => void;
      onPlaybackEnd?: () => void;
    },
    options?: { sillyPitchHop?: boolean }
  ): boolean {
    if (!this.hasLastRecording() || !this.lastAudioBuffer) return false;
    this.playBufferInCatVoice(this.lastAudioBuffer, callbacks, {
      sillyHop: options?.sillyPitchHop ?? true,
    });
    return true;
  }

  private playBufferInCatVoice(
    buffer: AudioBuffer,
    callbacks?: {
      onPlaybackStart?: () => void;
      onPlaybackAmplitude?: (level: number) => void;
      onPlaybackEnd?: () => void;
    },
    options?: { sillyHop?: boolean }
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      callbacks?.onPlaybackAmplitude?.(0);
      callbacks?.onPlaybackEnd?.();
      return;
    }

    this.stopPlayback();

    const preset = WHISKERS_ECHO_PRESET;
    const effectiveRate = options?.sillyHop
      ? computeSillyReplayRate(this.playbackRate, preset.replayHopMultiplier)
      : this.playbackRate;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = effectiveRate;
    if (preset.detuneCents !== 0 && 'detune' in source) {
      try {
        source.detune.value = preset.detuneCents;
      } catch {
        // Ignore detune unsupported
      }
    }

    const toneFilter = ctx.createBiquadFilter();
    toneFilter.type = preset.filterType;
    toneFilter.frequency.value = preset.filterFreqHz;
    toneFilter.gain.value = preset.filterGainDb;
    toneFilter.Q.value = preset.filterQ;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 1.05;

    const masterOut = ctx.createGain();
    masterOut.gain.value = this.maxVolumeCap;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.45;

    source.connect(toneFilter);
    toneFilter.connect(dryGain);
    dryGain.connect(masterOut);

    const createdNodes: AudioNode[] = [toneFilter, dryGain, masterOut];

    let echoTailMs = 0;
    if (preset.echoDelayMs > 0 && preset.echoWetGain > 0) {
      const delay = ctx.createDelay(0.5);
      delay.delayTime.value = preset.echoDelayMs / 1000;

      const feedback = ctx.createGain();
      feedback.gain.value = Math.min(0.35, Math.max(0, preset.echoFeedback));

      const wetGain = ctx.createGain();
      wetGain.gain.value = Math.min(0.45, Math.max(0, preset.echoWetGain));

      toneFilter.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(wetGain);
      wetGain.connect(masterOut);

      createdNodes.push(delay, feedback, wetGain);
      echoTailMs = Math.round(preset.echoDelayMs * 1.8);
    }

    let postMaster: AudioNode = masterOut;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.12;
      masterOut.connect(compressor);
      postMaster = compressor;
      this.playbackCompressor = compressor;
    }

    postMaster.connect(analyser);
    analyser.connect(ctx.destination);

    this.playbackNodes = createdNodes;
    this.playbackAnalyser = analyser;
    this.playbackSource = source;
    this.playbackAmplitudeCb = callbacks?.onPlaybackAmplitude ?? null;

    let finished = false;
    const sampleBuf = new Float32Array(analyser.fftSize);
    const pumpAmplitude = () => {
      if (!this.playbackAnalyser || finished) return;
      this.playbackAnalyser.getFloatTimeDomainData(sampleBuf);
      const rms = computeRms(sampleBuf);
      const level = Math.min(1, rms * 4.8);
      callbacks?.onPlaybackAmplitude?.(level);
      this.playbackRafId = requestAnimationFrame(pumpAmplitude);
    };

    const handleFinish = () => {
      if (finished) return;
      finished = true;
      this.clearPlaybackTimer();
      this.stopPlaybackAmplitudeLoop();
      callbacks?.onPlaybackAmplitude?.(0);
      this.stopPlayback();
      callbacks?.onPlaybackEnd?.();
    };

    source.onended = handleFinish;

    callbacks?.onPlaybackStart?.();
    source.start(0);
    if (typeof requestAnimationFrame !== 'undefined') {
      this.playbackRafId = requestAnimationFrame(pumpAmplitude);
    }

    const expectedMs = Math.ceil((buffer.duration / effectiveRate) * 1000);
    this.playbackTimer = window.setTimeout(
      handleFinish,
      Math.max(450, expectedMs + 350 + echoTailMs)
    );
  }
}

export const voiceMimic = new VoiceMimicEngine();
