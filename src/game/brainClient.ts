import { soundEngine } from './audio';
import { pcmStreamPlayer } from './pcmStreamPlayer';

export interface BrainCaptureResult {
  audioBase64?: string;
  mimeType?: string;
  transcript?: string;
  durationMs: number;
  hasInput: boolean;
}

export interface BrainAskResponse {
  ok: boolean;
  replyText: string;
  offline: boolean;
  reason?: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

const OFFLINE_REPLIES = [
  'Meow! I love drawing with you. Pick a bright color!',
  'Purr-fect! Let us trace a big happy letter together.',
  'Whiskers is so happy! What color shall we use next?',
  'Mrrrow! You are doing a super job, friend!',
];

function pickOfflineReply(): string {
  return OFFLINE_REPLIES[Math.floor(Math.random() * OFFLINE_REPLIES.length)];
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

function pickSupportedRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

export class HoldToTalkRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private recognition: SpeechRecognitionLike | null = null;
  private transcript = '';
  private startedAt = 0;
  private active = false;

  public async start(): Promise<boolean> {
    this.cancel();
    if (
      typeof window === 'undefined' ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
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
      this.stream = stream;
      this.chunks = [];
      this.transcript = '';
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
      }

      const SpeechRecCtor =
        (
          window as unknown as {
            SpeechRecognition?: new () => SpeechRecognitionLike;
            webkitSpeechRecognition?: new () => SpeechRecognitionLike;
          }
        ).SpeechRecognition ||
        (
          window as unknown as {
            webkitSpeechRecognition?: new () => SpeechRecognitionLike;
          }
        ).webkitSpeechRecognition;

      if (SpeechRecCtor) {
        try {
          const rec = new SpeechRecCtor();
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = 'en-US';
          rec.onresult = (event: SpeechRecognitionEventLike) => {
            const parts: string[] = [];
            for (let i = 0; i < event.results.length; i++) {
              const item = event.results[i]?.[0]?.transcript;
              if (item) parts.push(item);
            }
            this.transcript = parts.join(' ').trim();
          };
          rec.onerror = () => {};
          rec.start();
          this.recognition = rec;
        } catch {
          // SpeechRecognition optional
        }
      }

      return true;
    } catch {
      this.cancel();
      return false;
    }
  }

  public async stop(): Promise<BrainCaptureResult> {
    if (!this.active) {
      return { durationMs: 0, hasInput: false };
    }
    this.active = false;
    const durationMs = Math.max(0, Date.now() - this.startedAt);

    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // Ignore
      }
      this.recognition = null;
    }

    let audioBase64: string | undefined;
    let mimeType: string | undefined;

    if (this.recorder && this.recorder.state !== 'inactive') {
      const rec = this.recorder;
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
    this.recorder = null;

    if (this.chunks.length > 0 && durationMs >= 220) {
      const firstType = this.chunks[0]?.type || 'audio/webm';
      const blob = new Blob(this.chunks, { type: firstType });
      if (blob.size > 400) {
        try {
          audioBase64 = await blobToBase64(blob);
          mimeType = blob.type || 'audio/webm';
        } catch {
          // Fallback to transcript only
        }
      }
    }
    this.chunks = [];

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      this.stream = null;
    }

    const transcript = this.transcript.trim() || undefined;
    const hasInput = Boolean(
      transcript || (audioBase64 && durationMs >= 260)
    );

    return {
      audioBase64,
      mimeType,
      transcript,
      durationMs,
      hasInput,
    };
  }

  public cancel(): void {
    this.active = false;
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {
        // Ignore
      }
      this.recognition = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore
      }
    }
    this.recorder = null;
    this.chunks = [];
    this.transcript = '';
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      this.stream = null;
    }
  }
}

export async function askWhiskersBrain(payload: {
  audioBase64?: string;
  mimeType?: string;
  transcript?: string;
}): Promise<BrainAskResponse> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch('/api/brain/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      replyText?: string;
      offline?: boolean;
      reason?: string;
    } | null;

    if (data?.replyText) {
      return {
        ok: Boolean(data.ok && response.ok),
        replyText: data.replyText,
        offline: Boolean(data.offline || !response.ok),
        reason: data.reason,
      };
    }
    return {
      ok: false,
      replyText: pickOfflineReply(),
      offline: true,
      reason: 'empty_response',
    };
  } catch {
    return {
      ok: false,
      replyText: pickOfflineReply(),
      offline: true,
      reason: 'network_offline',
    };
  } finally {
    window.clearTimeout(timeout);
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

  // 1. Try Gemini TTS endpoint first
  try {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 5000);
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
    // Fall through cleanly to Web Speech API
  }

  if (myToken !== activeSpeechToken) return;

  // 2. Clean Web Speech API fallback with synthetic mouth animation + watchdog
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.pitch = 1.22;
      utterance.rate = 0.96;
      utterance.volume = 0.95;

      let finished = false;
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

      utterance.onstart = () => {
        if (myToken !== activeSpeechToken) return;
        callbacks.onStart?.();
        startMouth();
      };
      utterance.onend = finish;
      utterance.onerror = finish;

      callbacks.onStart?.();
      startMouth();
      window.speechSynthesis.speak(utterance);

      // Watchdog in case browser speechSynthesis never fires onend
      const estMs = Math.min(9000, Math.max(2400, text.length * 85));
      activeSpeechTimer = window.setTimeout(finish, estMs);
      return;
    } catch {
      // Fall through to gentle chime
    }
  }

  // 3. Offline/headless chime + timed bubble fallback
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
