import { soundEngine } from './audio';
import { pcmStreamPlayer } from './pcmStreamPlayer';
import {
  BRAIN_MAX_HOLD_MS,
  BRAIN_MIN_HOLD_MS,
  isBrainShortTap,
} from './voiceMimicUtils';

export interface CurrentTraceContext {
  label: string;
  type: 'letter' | 'shape';
}

export interface BrainCaptureResult {
  audioBase64?: string;
  mimeType?: string;
  durationMs: number;
  hasInput: boolean;
  tooShort?: boolean;
}

export interface BrainAskResponse {
  ok: boolean;
  replyText: string;
  fallback: boolean;
  offline: boolean;
  reason?: string;
}

export type BrainRecorderErrorCode =
  | 'permission_denied'
  | 'no_microphone'
  | 'unsupported'
  | 'capture_failed';

const OFFLINE_REPLIES = [
  'Meow! I love drawing with you. Pick a bright color!',
  'Purr-fect! Let us trace a big happy letter together.',
  'Whiskers is so happy! What color shall we use next?',
  'Mrrrow! You are doing a super job, friend!',
];

export function pickOfflineReply(currentItem?: CurrentTraceContext): string {
  const pool = [...OFFLINE_REPLIES];
  if (currentItem?.label) {
    pool.push(
      `Meow! That is the ${currentItem.type} ${currentItem.label}. Let us trace it together!`
    );
  }
  return pool[Math.floor(Math.random() * pool.length)];
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode audio.'));
    reader.readAsDataURL(blob);
  });
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track
    }
  }
}

export function pickSupportedRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  if (typeof MediaRecorder.isTypeSupported !== 'function') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

export interface HoldToTalkStartOptions {
  maxDurationMs?: number;
  onMaxDuration?: () => void;
}

export class HoldToTalkRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private active = false;
  private runToken = 0;
  private maxDurationTimer: number | null = null;
  public lastErrorCode: BrainRecorderErrorCode | null = null;

  private clearMaxDurationTimer(): void {
    if (this.maxDurationTimer !== null) {
      window.clearTimeout(this.maxDurationTimer);
      this.maxDurationTimer = null;
    }
  }

  public async start(options: HoldToTalkStartOptions = {}): Promise<boolean> {
    this.cancel();
    const myToken = this.runToken;
    this.lastErrorCode = null;

    if (
      typeof window === 'undefined' ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      this.lastErrorCode = 'unsupported';
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: true,
        },
      });

      // Guard against cancel() / React StrictMode unmount while getUserMedia was pending
      if (myToken !== this.runToken) {
        stopStreamTracks(stream);
        return false;
      }

      this.stream = stream;
      this.chunks = [];
      this.startedAt = Date.now();
      this.active = true;

      if (typeof MediaRecorder !== 'undefined') {
        const mimeType = pickSupportedRecorderMime();
        const rec = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        rec.ondataavailable = (event: BlobEvent) => {
          if (event.data && event.data.size > 0) {
            this.chunks.push(event.data);
          }
        };
        rec.start(150);
        this.recorder = rec;
      } else {
        this.cancel();
        this.lastErrorCode = 'unsupported';
        return false;
      }

      const maxMs = Math.max(
        BRAIN_MIN_HOLD_MS + 250,
        options.maxDurationMs ?? BRAIN_MAX_HOLD_MS
      );
      if (options.onMaxDuration) {
        this.maxDurationTimer = window.setTimeout(() => {
          if (myToken === this.runToken && this.active) {
            options.onMaxDuration?.();
          }
        }, maxMs);
      }

      return true;
    } catch (err: unknown) {
      if (myToken === this.runToken) {
        this.cancel();
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          this.lastErrorCode = 'permission_denied';
        } else if (
          name === 'NotFoundError' ||
          name === 'DevicesNotFoundError'
        ) {
          this.lastErrorCode = 'no_microphone';
        } else {
          this.lastErrorCode = 'capture_failed';
        }
      }
      return false;
    }
  }

  public async stop(): Promise<BrainCaptureResult> {
    this.clearMaxDurationTimer();
    if (!this.active) {
      return { durationMs: 0, hasInput: false };
    }
    this.active = false;
    const durationMs = Math.max(0, Date.now() - this.startedAt);
    const tooShort = isBrainShortTap(durationMs);

    const rec = this.recorder;
    this.recorder = null;
    if (rec && rec.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 600);
        rec.onstop = () => {
          window.clearTimeout(timer);
          resolve();
        };
        try {
          rec.stop();
        } catch {
          window.clearTimeout(timer);
          resolve();
        }
      });
    }

    let audioBase64: string | undefined;
    let mimeType: string | undefined;

    if (!tooShort && this.chunks.length > 0) {
      const firstType =
        this.chunks[0]?.type ||
        rec?.mimeType ||
        pickSupportedRecorderMime() ||
        'audio/webm';
      const blob = new Blob(this.chunks, { type: firstType });
      if (blob.size > 300) {
        try {
          audioBase64 = await blobToBase64(blob);
          mimeType = blob.type || firstType;
        } catch {
          // Leave audioBase64 undefined so caller falls back gracefully
        }
      }
    }
    this.chunks = [];

    stopStreamTracks(this.stream);
    this.stream = null;

    if (tooShort) {
      return {
        durationMs,
        hasInput: false,
        tooShort: true,
      };
    }

    const hasInput = Boolean(audioBase64);
    return {
      audioBase64,
      mimeType,
      durationMs,
      hasInput,
    };
  }

  public cancel(): void {
    this.runToken += 1;
    this.active = false;
    this.clearMaxDurationTimer();
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.onstop = null;
        this.recorder.stop();
      } catch {
        // Ignore
      }
    }
    this.recorder = null;
    this.chunks = [];
    stopStreamTracks(this.stream);
    this.stream = null;
  }
}

export async function askWhiskersBrain(payload: {
  audioBase64?: string;
  mimeType?: string;
  currentItem?: CurrentTraceContext;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<BrainAskResponse> {
  const controller = new AbortController();
  const timeoutMs = Math.max(10, payload.timeoutMs ?? 8_500);
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (payload.signal) {
    if (payload.signal.aborted) {
      controller.abort();
    } else {
      payload.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  try {
    const response = await fetch('/api/brain/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioBase64: payload.audioBase64,
        mimeType: payload.mimeType,
        currentItem: payload.currentItem,
      }),
      signal: controller.signal,
    });
    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      replyText?: string;
      fallback?: boolean;
      offline?: boolean;
      reason?: string;
    } | null;

    if (data?.replyText) {
      const isFallback = Boolean(
        data.fallback ?? (data.offline || !response.ok || !data.ok)
      );
      return {
        ok: Boolean(data.ok && response.ok && !isFallback),
        replyText: data.replyText,
        fallback: isFallback,
        offline: Boolean(data.offline ?? isFallback),
        reason: data.reason,
      };
    }
    return {
      ok: false,
      replyText: pickOfflineReply(payload.currentItem),
      fallback: true,
      offline: true,
      reason: 'empty_response',
    };
  } catch (err: unknown) {
    const isAbort =
      err instanceof Error &&
      (err.name === 'AbortError' ||
        err.message.toLowerCase().includes('abort'));
    return {
      ok: false,
      replyText: pickOfflineReply(payload.currentItem),
      fallback: true,
      offline: true,
      reason: isAbort ? 'timeout_or_aborted' : 'network_offline',
    };
  } finally {
    globalThis.clearTimeout(timeout);
    if (payload.signal) {
      payload.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

let activeSpeechToken = 0;
let activeSpeechTimer: number | null = null;
let activeAmpInterval: number | null = null;

export function stopBrainSpeech(): void {
  activeSpeechToken += 1;
  if (activeSpeechTimer !== null) {
    window.clearTimeout(activeSpeechTimer);
    activeSpeechTimer = null;
  }
  if (activeAmpInterval !== null) {
    window.clearInterval(activeAmpInterval);
    activeAmpInterval = null;
  }
  pcmStreamPlayer.stop();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
}

export async function speakWhiskersReply(
  text: string,
  callbacks: {
    soundEnabled: boolean;
    onStart?: () => void;
    onAmplitude?: (level: number) => void;
    onEnd?: () => void;
  }
): Promise<void> {
  stopBrainSpeech();
  const myToken = activeSpeechToken;

  if (!callbacks.soundEnabled) {
    callbacks.onStart?.();
    callbacks.onAmplitude?.(0);
    activeSpeechTimer = window.setTimeout(() => {
      if (myToken !== activeSpeechToken) return;
      callbacks.onEnd?.();
    }, 2200);
    return;
  }

  // Tier 1: Server TTS (/api/brain/tts) routed through Web Audio AnalyserNode for real-time lip-sync
  try {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6500);
    const ttsRes = await fetch('/api/brain/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    }).finally(() => window.clearTimeout(timeout));

    if (myToken !== activeSpeechToken) return;

    if (ttsRes.ok) {
      const data = (await ttsRes.json().catch(() => null)) as {
        audioBase64?: string;
        fallback?: string;
      } | null;

      if (data?.audioBase64) {
        const played = await pcmStreamPlayer.playEncodedAudioBase64(
          data.audioBase64,
          {
            onStart: callbacks.onStart,
            onAmplitude: callbacks.onAmplitude,
            onEnd: () => {
              if (myToken === activeSpeechToken) {
                callbacks.onAmplitude?.(0);
                callbacks.onEnd?.();
              }
            },
          }
        );
        if (played) return;
      }
    }
  } catch {
    // Fall through cleanly to browser speechSynthesis
  }

  if (myToken !== activeSpeechToken) return;

  // Tier 2: Browser speechSynthesis fallback (playful ~1.25 pitch) with single-fire start & watchdog
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.pitch = 1.25;
      utterance.rate = 0.96;
      utterance.volume = 0.95;

      let started = false;
      let finished = false;
      const fireStart = () => {
        if (started || finished || myToken !== activeSpeechToken) return;
        started = true;
        callbacks.onStart?.();
        startMouth();
      };

      const finish = () => {
        if (finished || myToken !== activeSpeechToken) return;
        finished = true;
        if (activeSpeechTimer !== null) {
          window.clearTimeout(activeSpeechTimer);
          activeSpeechTimer = null;
        }
        if (activeAmpInterval !== null) {
          window.clearInterval(activeAmpInterval);
          activeAmpInterval = null;
        }
        callbacks.onAmplitude?.(0);
        callbacks.onEnd?.();
      };

      let phase = 0;
      const startMouth = () => {
        if (activeAmpInterval !== null) return;
        activeAmpInterval = window.setInterval(() => {
          if (myToken !== activeSpeechToken) return;
          phase += 0.45;
          const amp = 0.28 + Math.abs(Math.sin(phase)) * 0.55;
          callbacks.onAmplitude?.(amp);
        }, 70);
      };

      utterance.onstart = fireStart;
      utterance.onend = finish;
      utterance.onerror = finish;

      fireStart();
      window.speechSynthesis.speak(utterance);

      // Watchdog in case browser speechSynthesis never fires onend
      const estMs = Math.min(9000, Math.max(2400, text.length * 85));
      activeSpeechTimer = window.setTimeout(finish, estMs);
      return;
    } catch {
      // Fall through to gentle chime
    }
  }

  // Tier 3: Gentle chime + timed speech bubble fallback
  soundEngine.playBrainReply();
  callbacks.onStart?.();
  let step = 0;
  activeAmpInterval = window.setInterval(() => {
    if (myToken !== activeSpeechToken) return;
    step += 1;
    callbacks.onAmplitude?.(step % 2 === 0 ? 0.55 : 0.25);
  }, 180);
  activeSpeechTimer = window.setTimeout(() => {
    if (myToken !== activeSpeechToken) return;
    if (activeAmpInterval !== null) {
      window.clearInterval(activeAmpInterval);
      activeAmpInterval = null;
    }
    callbacks.onAmplitude?.(0);
    callbacks.onEnd?.();
  }, 2400);
}
