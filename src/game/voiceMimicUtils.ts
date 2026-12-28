// === CONFIG ===
export const VOICE_MIMIC_CONFIG = {
  /** Cute Whiskers cat-chirp pitch shift ratio. */
  playbackRate: 1.38,
  /** Child-tuned soft voice start threshold. */
  speechStartRms: 0.012,
  /** Slightly lower hysteresis RMS threshold for detecting end of speech. */
  silenceStopRms: 0.007,
  /** Short pause after speaking (ms) before Whiskers immediately echoes back. */
  silenceHoldMs: 520,
  /** Auto-reset timeout (ms) if no voice is heard after opening Echo mic. */
  noSpeechTimeoutMs: 6000,
  /** Safety cap on single recording length (ms). */
  maxRecordMs: 9000,
  /** Startup watchdog timeout (ms) so getUserMedia can never hang. */
  startTimeoutMs: 7000,
  /** Amplitude threshold used to trim leading/trailing dead air before playback. */
  trimThreshold: 0.008,
  /** Soft edge padding (samples) kept around trimmed speech so words never clip. */
  trimPadSamples: 800,
  /** Target peak level for gentle gain normalization so quiet kids' voices sound clear. */
  targetPeak: 0.85,
  /** Maximum gain multiplier to avoid amplifying pure background hiss. */
  maxGain: 4.5,
  /** Minimum speech duration (samples at 44.1kHz ~= 72ms) required to repeat back. */
  minSpeechSamples: 3200,
  /** Initial ambient noise-floor calibration window (ms) after mic opens. */
  noiseFloorSampleMs: 200,
  /** Strict upper clamp on calibrated noise floor so loud TV/kitchen noise never deafens the mic. */
  maxNoiseFloorRms: 0.012,
  /** Minimum adaptive speech start threshold (quiet room clamp). */
  adaptiveMinStartRms: 0.012,
  /** Minimum adaptive speech stop threshold (quiet room clamp). */
  adaptiveMinStopRms: 0.007,
  /** Multiplier applied to clamped noise floor for adaptive start threshold. */
  adaptiveStartMultiplier: 2.2,
  /** Multiplier applied to clamped noise floor for adaptive stop threshold. */
  adaptiveStopMultiplier: 1.4,
  /** Consecutive voiced frames required to latch speech and reject brief clicks. */
  minConsecutiveVoicedFrames: 2,
  /** High-pass vocal bandpass cutoff (Hz) to cut AC hum and table bumps. */
  highPassHz: 180,
  /** Low-pass vocal bandpass cutoff (Hz) to preserve crisp toddler sibilants while cutting hiss. */
  lowPassHz: 6500,
  /** Q factor for vocal bandpass BiquadFilter nodes. */
  filterQ: 0.7,
  /** Sustained ambient RMS considered heavy background noise. */
  heavyNoiseRms: 0.085,
} as const;

export interface AdaptiveVadThresholds {
  noiseFloorRms: number;
  startThreshold: number;
  stopThreshold: number;
  wasClamped: boolean;
}

export interface AdaptiveVadState {
  startedAtMs: number;
  calibrating: boolean;
  noiseSamples: number[];
  noiseFloorRms: number;
  noiseFloorClamped: boolean;
  startThreshold: number;
  stopThreshold: number;
  consecutiveVoicedFrames: number;
  heardSpeech: boolean;
  gateActive: boolean;
  lastSpeechAtMs: number;
}

export interface AdaptiveVadStepResult {
  heardSpeechJustLatched: boolean;
  gateChangedTo: boolean | null;
  transientRejected: boolean;
  shouldFinish: boolean;
}

export function computeAdaptiveThresholds(
  noiseFloorRms?: number
): AdaptiveVadThresholds {
  if (
    typeof noiseFloorRms !== 'number' ||
    !Number.isFinite(noiseFloorRms) ||
    noiseFloorRms < 0
  ) {
    return {
      noiseFloorRms: 0,
      startThreshold: VOICE_MIMIC_CONFIG.speechStartRms,
      stopThreshold: VOICE_MIMIC_CONFIG.silenceStopRms,
      wasClamped: false,
    };
  }

  const wasClamped = noiseFloorRms > VOICE_MIMIC_CONFIG.maxNoiseFloorRms;
  const clampedFloor = Math.min(
    noiseFloorRms,
    VOICE_MIMIC_CONFIG.maxNoiseFloorRms
  );

  return {
    noiseFloorRms: clampedFloor,
    startThreshold: Math.max(
      VOICE_MIMIC_CONFIG.adaptiveMinStartRms,
      clampedFloor * VOICE_MIMIC_CONFIG.adaptiveStartMultiplier
    ),
    stopThreshold: Math.max(
      VOICE_MIMIC_CONFIG.adaptiveMinStopRms,
      clampedFloor * VOICE_MIMIC_CONFIG.adaptiveStopMultiplier
    ),
    wasClamped,
  };
}

export function createAdaptiveVadState(
  startedAtMs: number,
  initialNoiseFloorRms?: number
): AdaptiveVadState {
  if (
    typeof initialNoiseFloorRms === 'number' &&
    Number.isFinite(initialNoiseFloorRms) &&
    initialNoiseFloorRms >= 0
  ) {
    const thresholds = computeAdaptiveThresholds(initialNoiseFloorRms);
    return {
      startedAtMs,
      calibrating: false,
      noiseSamples: [],
      noiseFloorRms: thresholds.noiseFloorRms,
      noiseFloorClamped: thresholds.wasClamped,
      startThreshold: thresholds.startThreshold,
      stopThreshold: thresholds.stopThreshold,
      consecutiveVoicedFrames: 0,
      heardSpeech: false,
      gateActive: false,
      lastSpeechAtMs: startedAtMs,
    };
  }

  return {
    startedAtMs,
    calibrating: true,
    noiseSamples: [],
    noiseFloorRms: 0,
    noiseFloorClamped: false,
    startThreshold: VOICE_MIMIC_CONFIG.adaptiveMinStartRms,
    stopThreshold: VOICE_MIMIC_CONFIG.adaptiveMinStopRms,
    consecutiveVoicedFrames: 0,
    heardSpeech: false,
    gateActive: false,
    lastSpeechAtMs: startedAtMs,
  };
}

export function stepAdaptiveVad(
  state: AdaptiveVadState,
  rms: number,
  nowMs: number,
  options?: {
    noiseFloorSampleMs?: number;
    minConsecutiveVoicedFrames?: number;
    silenceHoldMs?: number;
  }
): AdaptiveVadStepResult {
  const sampleMs =
    options?.noiseFloorSampleMs ?? VOICE_MIMIC_CONFIG.noiseFloorSampleMs;
  const minConsecutive = Math.max(
    1,
    options?.minConsecutiveVoicedFrames ??
      VOICE_MIMIC_CONFIG.minConsecutiveVoicedFrames
  );
  const silenceHoldMs =
    options?.silenceHoldMs ?? VOICE_MIMIC_CONFIG.silenceHoldMs;

  if (state.calibrating) {
    state.noiseSamples.push(Math.max(0, rms));
    if (nowMs - state.startedAtMs < sampleMs) {
      return {
        heardSpeechJustLatched: false,
        gateChangedTo: null,
        transientRejected: false,
        shouldFinish: false,
      };
    }
    const sorted = [...state.noiseSamples].sort((a, b) => a - b);
    const median = sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
    const thresholds = computeAdaptiveThresholds(median);
    state.noiseFloorRms = thresholds.noiseFloorRms;
    state.noiseFloorClamped = thresholds.wasClamped;
    state.startThreshold = thresholds.startThreshold;
    state.stopThreshold = thresholds.stopThreshold;
    state.calibrating = false;
  }

  if (!state.gateActive) {
    if (rms >= state.startThreshold) {
      state.consecutiveVoicedFrames += 1;
      if (state.consecutiveVoicedFrames >= minConsecutive) {
        const wasHeard = state.heardSpeech;
        state.heardSpeech = true;
        state.gateActive = true;
        state.lastSpeechAtMs = nowMs;
        return {
          heardSpeechJustLatched: !wasHeard,
          gateChangedTo: true,
          transientRejected: false,
          shouldFinish: false,
        };
      }
      return {
        heardSpeechJustLatched: false,
        gateChangedTo: null,
        transientRejected: false,
        shouldFinish: false,
      };
    }

    const transientRejected = state.consecutiveVoicedFrames > 0;
    state.consecutiveVoicedFrames = 0;
    return {
      heardSpeechJustLatched: false,
      gateChangedTo: null,
      transientRejected,
      shouldFinish: false,
    };
  }

  if (rms >= state.stopThreshold) {
    state.lastSpeechAtMs = nowMs;
    return {
      heardSpeechJustLatched: false,
      gateChangedTo: null,
      transientRejected: false,
      shouldFinish: false,
    };
  }

  if (nowMs - state.lastSpeechAtMs >= silenceHoldMs) {
    state.gateActive = false;
    state.consecutiveVoicedFrames = 0;
    return {
      heardSpeechJustLatched: false,
      gateChangedTo: false,
      transientRejected: false,
      shouldFinish: true,
    };
  }

  return {
    heardSpeechJustLatched: false,
    gateChangedTo: null,
    transientRejected: false,
    shouldFinish: false,
  };
}

export function resolveMimicPlaybackRate(catPlaybackRate?: number): number {
  if (typeof catPlaybackRate !== 'number' || !Number.isFinite(catPlaybackRate)) {
    return VOICE_MIMIC_CONFIG.playbackRate;
  }
  return Math.max(1.15, Math.min(1.58, catPlaybackRate));
}

export interface CatEchoPreset {
  id: 'whiskers';
  label: string;
  playbackRate: number;
  replayHopMultiplier: number;
  filterType: 'highshelf' | 'lowshelf' | 'peaking';
  filterFreqHz: number;
  filterGainDb: number;
  filterQ: number;
  echoDelayMs: number;
  echoFeedback: number;
  echoWetGain: number;
  detuneCents: number;
}

export const WHISKERS_ECHO_PRESET: CatEchoPreset = {
  id: 'whiskers',
  label: 'Whiskers Chirp',
  playbackRate: VOICE_MIMIC_CONFIG.playbackRate,
  replayHopMultiplier: 1.07,
  filterType: 'highshelf',
  filterFreqHz: 2100,
  filterGainDb: 2.2,
  filterQ: 0.7,
  echoDelayMs: 45,
  echoFeedback: 0.12,
  echoWetGain: 0.12,
  detuneCents: 18,
};

export function computeSillyReplayRate(
  baseRate: number,
  hopMultiplier = 1.07
): number {
  const safeBase = resolveMimicPlaybackRate(baseRate);
  const safeHop =
    typeof hopMultiplier === 'number' && Number.isFinite(hopMultiplier)
      ? Math.max(1.03, Math.min(1.15, hopMultiplier))
      : 1.07;
  return Math.max(
    1.22,
    Math.min(1.65, Math.round(safeBase * safeHop * 1000) / 1000)
  );
}

// === SIGNAL ANALYSIS ===
export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples.length);
}

export function mergePcmChunks(chunks: Float32Array[]): Float32Array {
  let totalLength = 0;
  for (let i = 0; i < chunks.length; i++) {
    totalLength += chunks[i].length;
  }
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  return merged;
}

// === SILENCE TRIMMING & NORMALIZATION ===
export function findSpeechBounds(
  samples: Float32Array,
  threshold: number = VOICE_MIMIC_CONFIG.trimThreshold,
  padSamples: number = VOICE_MIMIC_CONFIG.trimPadSamples
): { start: number; end: number } | null {
  const len = samples.length;
  if (len === 0) return null;

  let first = -1;
  for (let i = 0; i < len; i++) {
    if (Math.abs(samples[i]) >= threshold) {
      first = i;
      break;
    }
  }
  if (first === -1) return null;

  let last = first;
  for (let i = len - 1; i >= first; i--) {
    if (Math.abs(samples[i]) >= threshold) {
      last = i;
      break;
    }
  }

  const start = Math.max(0, first - padSamples);
  const end = Math.min(len, last + padSamples + 1);
  return { start, end };
}

export function normalizeGain(
  samples: Float32Array,
  targetPeak: number = VOICE_MIMIC_CONFIG.targetPeak,
  maxGain: number = VOICE_MIMIC_CONFIG.maxGain
): Float32Array {
  const out = new Float32Array(samples.length);
  if (samples.length === 0) return out;

  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
  }

  if (peak <= 0.0001) {
    out.set(samples);
    return out;
  }

  const gain = Math.min(maxGain, targetPeak / peak);
  const fadeSamples = Math.min(240, Math.floor(samples.length / 8));

  for (let i = 0; i < samples.length; i++) {
    let val = samples[i] * gain;
    if (fadeSamples > 0) {
      if (i < fadeSamples) {
        val *= i / fadeSamples;
      } else if (i >= samples.length - fadeSamples) {
        val *= (samples.length - 1 - i) / fadeSamples;
      }
    }
    out[i] = Math.max(-0.98, Math.min(0.98, val));
  }
  return out;
}

export function extractTrimmedPcm(
  samples: Float32Array,
  threshold: number = VOICE_MIMIC_CONFIG.trimThreshold,
  padSamples: number = VOICE_MIMIC_CONFIG.trimPadSamples,
  minSamples: number = VOICE_MIMIC_CONFIG.minSpeechSamples
): Float32Array | null {
  const bounds = findSpeechBounds(samples, threshold, padSamples);
  if (!bounds) return null;
  const sliceLen = bounds.end - bounds.start;
  if (sliceLen < minSamples) return null;
  return normalizeGain(samples.subarray(bounds.start, bounds.end));
}

// === VOICE COORDINATOR STATE MACHINE (MUTUAL EXCLUSION & WATCHDOG SAFETY) ===
export type VoicePhase =
  | 'idle'
  | 'echo_listening'
  | 'echo_recording'
  | 'echo_speaking'
  | 'brain_holding'
  | 'brain_thinking'
  | 'brain_speaking'
  | 'soft_error';

export type VoiceSoftErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'no_microphone'
  | 'timeout'
  | 'heavy_noise'
  | 'capture_failed';

export const BRAIN_MIN_HOLD_MS = 350;
export const BRAIN_MAX_HOLD_MS = 8_000;

export function isBrainShortTap(holdDurationMs: number): boolean {
  return !Number.isFinite(holdDurationMs) || holdDurationMs < BRAIN_MIN_HOLD_MS;
}

export const VOICE_WATCHDOG_LIMITS_MS: Record<VoicePhase, number> = {
  idle: Number.POSITIVE_INFINITY,
  echo_listening: 10_000,
  echo_recording: 10_500,
  echo_speaking: 14_000,
  brain_holding: 12_000,
  brain_thinking: 12_000,
  brain_speaking: 18_000,
  soft_error: 3_500,
};

export interface VoiceCoordinatorState {
  phase: VoicePhase;
  echoEnabled: boolean;
  echoResumeAfterBrain: boolean;
  phaseEnteredAtMs: number;
  errorCode: VoiceSoftErrorCode | null;
}

export type VoiceCoordinatorEvent =
  | { type: 'ECHO_START_REQUEST'; nowMs: number }
  | { type: 'ECHO_MIC_READY'; nowMs: number }
  | { type: 'ECHO_SPEECH_START'; nowMs: number }
  | { type: 'ECHO_PLAYBACK_START'; nowMs: number }
  | { type: 'ECHO_PLAYBACK_END'; nowMs: number }
  | { type: 'ECHO_NO_SPEECH'; nowMs: number }
  | { type: 'TOGGLE_ECHO'; enabled: boolean; nowMs: number }
  | { type: 'BRAIN_HOLD_START'; nowMs: number }
  | { type: 'BRAIN_HOLD_RELEASE'; hasInput: boolean; nowMs: number }
  | { type: 'BRAIN_HOLD_CANCEL'; nowMs: number }
  | { type: 'BRAIN_ABORT'; nowMs: number; allowEchoResume?: boolean }
  | { type: 'BRAIN_REPLY_READY'; nowMs: number }
  | { type: 'BRAIN_SPEAK_END'; nowMs: number }
  | { type: 'SOFT_ERROR'; code: VoiceSoftErrorCode; nowMs: number }
  | { type: 'RETRY'; nowMs: number }
  | { type: 'WATCHDOG_TICK'; nowMs: number };

export interface VoiceCoordinatorEffects {
  stopEcho: boolean;
  startEcho: boolean;
  stopBrainPlayback: boolean;
  watchdogRecovered: boolean;
}

export interface VoiceCoordinatorTransition {
  state: VoiceCoordinatorState;
  effects: VoiceCoordinatorEffects;
}

const NO_EFFECTS: VoiceCoordinatorEffects = {
  stopEcho: false,
  startEcho: false,
  stopBrainPlayback: false,
  watchdogRecovered: false,
};

export function isBrainPhase(phase: VoicePhase): boolean {
  return (
    phase === 'brain_holding' ||
    phase === 'brain_thinking' ||
    phase === 'brain_speaking'
  );
}

export function isEchoPhase(phase: VoicePhase): boolean {
  return (
    phase === 'echo_listening' ||
    phase === 'echo_recording' ||
    phase === 'echo_speaking'
  );
}

export function createVoiceCoordinatorState(
  nowMs = 0,
  echoEnabled = true
): VoiceCoordinatorState {
  return {
    phase: 'idle',
    echoEnabled,
    echoResumeAfterBrain: echoEnabled,
    phaseEnteredAtMs: nowMs,
    errorCode: null,
  };
}

function isTransientSoftError(code: VoiceSoftErrorCode | null): boolean {
  return (
    code === 'timeout' || code === 'heavy_noise' || code === 'capture_failed'
  );
}

export function transitionVoiceCoordinator(
  state: VoiceCoordinatorState,
  event: VoiceCoordinatorEvent
): VoiceCoordinatorTransition {
  const { phase, echoEnabled, echoResumeAfterBrain } = state;

  switch (event.type) {
    case 'ECHO_START_REQUEST': {
      if (isBrainPhase(phase) || !echoEnabled) {
        return { state, effects: NO_EFFECTS };
      }
      if (phase === 'echo_listening' || phase === 'echo_recording' || phase === 'echo_speaking') {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: {
          ...state,
          phase: 'echo_listening',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: { ...NO_EFFECTS, startEcho: true },
      };
    }

    case 'ECHO_MIC_READY': {
      if (isBrainPhase(phase) || !echoEnabled) {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: {
          ...state,
          phase: 'echo_listening',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: NO_EFFECTS,
      };
    }

    case 'ECHO_SPEECH_START': {
      if (isBrainPhase(phase) || !echoEnabled) {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: {
          ...state,
          phase: 'echo_recording',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: NO_EFFECTS,
      };
    }

    case 'ECHO_PLAYBACK_START': {
      if (isBrainPhase(phase)) {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: {
          ...state,
          phase: 'echo_speaking',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: NO_EFFECTS,
      };
    }

    case 'ECHO_PLAYBACK_END':
    case 'ECHO_NO_SPEECH': {
      if (isBrainPhase(phase)) {
        return { state, effects: NO_EFFECTS };
      }
      if (!echoEnabled) {
        return {
          state: {
            ...state,
            phase: 'idle',
            phaseEnteredAtMs: event.nowMs,
          },
          effects: NO_EFFECTS,
        };
      }
      return {
        state: {
          ...state,
          phase: 'echo_listening',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: { ...NO_EFFECTS, startEcho: true },
      };
    }

    case 'TOGGLE_ECHO': {
      const nextEnabled = event.enabled;
      if (isBrainPhase(phase)) {
        return {
          state: {
            ...state,
            echoEnabled: nextEnabled,
            echoResumeAfterBrain: nextEnabled,
          },
          effects: NO_EFFECTS,
        };
      }
      if (nextEnabled) {
        return {
          state: {
            ...state,
            echoEnabled: true,
            echoResumeAfterBrain: true,
            phase: 'echo_listening',
            phaseEnteredAtMs: event.nowMs,
            errorCode: null,
          },
          effects: { ...NO_EFFECTS, startEcho: true },
        };
      }
      return {
        state: {
          ...state,
          echoEnabled: false,
          echoResumeAfterBrain: false,
          phase: 'idle',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: { ...NO_EFFECTS, stopEcho: true },
      };
    }

    case 'BRAIN_HOLD_START': {
      return {
        state: {
          ...state,
          phase: 'brain_holding',
          echoResumeAfterBrain: echoEnabled,
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: {
          stopEcho: true,
          startEcho: false,
          stopBrainPlayback: phase === 'brain_speaking',
          watchdogRecovered: false,
        },
      };
    }

    case 'BRAIN_HOLD_RELEASE': {
      if (phase !== 'brain_holding') {
        return { state, effects: NO_EFFECTS };
      }
      if (event.hasInput) {
        return {
          state: {
            ...state,
            phase: 'brain_thinking',
            phaseEnteredAtMs: event.nowMs,
            errorCode: null,
          },
          effects: NO_EFFECTS,
        };
      }
      const shouldResume = echoResumeAfterBrain && echoEnabled;
      return {
        state: {
          ...state,
          phase: shouldResume ? 'echo_listening' : 'idle',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: { ...NO_EFFECTS, startEcho: shouldResume },
      };
    }

    case 'BRAIN_HOLD_CANCEL': {
      if (phase !== 'brain_holding') {
        return { state, effects: NO_EFFECTS };
      }
      const shouldResume = echoResumeAfterBrain && echoEnabled;
      return {
        state: {
          ...state,
          phase: shouldResume ? 'echo_listening' : 'idle',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: { ...NO_EFFECTS, startEcho: shouldResume },
      };
    }

    case 'BRAIN_ABORT': {
      if (!isBrainPhase(phase)) {
        return { state, effects: NO_EFFECTS };
      }
      const allowResume = event.allowEchoResume !== false;
      const shouldResume = allowResume && echoResumeAfterBrain && echoEnabled;
      return {
        state: {
          ...state,
          phase: shouldResume ? 'echo_listening' : 'idle',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: {
          stopEcho: false,
          startEcho: shouldResume,
          stopBrainPlayback: phase === 'brain_speaking',
          watchdogRecovered: false,
        },
      };
    }

    case 'BRAIN_REPLY_READY': {
      if (phase !== 'brain_thinking') {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: {
          ...state,
          phase: 'brain_speaking',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: NO_EFFECTS,
      };
    }

    case 'BRAIN_SPEAK_END': {
      if (phase !== 'brain_speaking' && phase !== 'brain_thinking') {
        return { state, effects: NO_EFFECTS };
      }
      const shouldResume = echoResumeAfterBrain && echoEnabled;
      return {
        state: {
          ...state,
          phase: shouldResume ? 'echo_listening' : 'idle',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: { ...NO_EFFECTS, startEcho: shouldResume },
      };
    }

    case 'SOFT_ERROR': {
      return {
        state: {
          ...state,
          phase: 'soft_error',
          phaseEnteredAtMs: event.nowMs,
          errorCode: event.code,
        },
        effects: {
          stopEcho: true,
          startEcho: false,
          stopBrainPlayback: phase === 'brain_speaking',
          watchdogRecovered: false,
        },
      };
    }

    case 'RETRY': {
      if (isBrainPhase(phase)) {
        return { state, effects: NO_EFFECTS };
      }
      return {
        state: {
          ...state,
          phase: echoEnabled ? 'echo_listening' : 'idle',
          phaseEnteredAtMs: event.nowMs,
          errorCode: null,
        },
        effects: { ...NO_EFFECTS, startEcho: echoEnabled },
      };
    }

    case 'WATCHDOG_TICK': {
      const limit = VOICE_WATCHDOG_LIMITS_MS[phase];
      if (!Number.isFinite(limit) || event.nowMs - state.phaseEnteredAtMs < limit) {
        return { state, effects: NO_EFFECTS };
      }

      if (phase === 'echo_listening' || phase === 'echo_recording' || phase === 'echo_speaking') {
        return {
          state: {
            ...state,
            phase: echoEnabled ? 'echo_listening' : 'idle',
            phaseEnteredAtMs: event.nowMs,
            errorCode: null,
          },
          effects: {
            stopEcho: true,
            startEcho: echoEnabled,
            stopBrainPlayback: false,
            watchdogRecovered: true,
          },
        };
      }

      if (phase === 'brain_holding') {
        const shouldResume = echoResumeAfterBrain && echoEnabled;
        return {
          state: {
            ...state,
            phase: shouldResume ? 'echo_listening' : 'idle',
            phaseEnteredAtMs: event.nowMs,
            errorCode: null,
          },
          effects: {
            stopEcho: false,
            startEcho: shouldResume,
            stopBrainPlayback: false,
            watchdogRecovered: true,
          },
        };
      }

      if (phase === 'brain_thinking') {
        const shouldResume = echoResumeAfterBrain && echoEnabled;
        return {
          state: {
            ...state,
            phase: shouldResume ? 'echo_listening' : 'idle',
            phaseEnteredAtMs: event.nowMs,
            errorCode: null,
          },
          effects: {
            stopEcho: false,
            startEcho: shouldResume,
            stopBrainPlayback: false,
            watchdogRecovered: true,
          },
        };
      }

      if (phase === 'brain_speaking') {
        const shouldResume = echoResumeAfterBrain && echoEnabled;
        return {
          state: {
            ...state,
            phase: shouldResume ? 'echo_listening' : 'idle',
            phaseEnteredAtMs: event.nowMs,
            errorCode: null,
          },
          effects: {
            stopEcho: false,
            startEcho: shouldResume,
            stopBrainPlayback: true,
            watchdogRecovered: true,
          },
        };
      }

      if (phase === 'soft_error') {
        if (!isTransientSoftError(state.errorCode)) {
          // Leave permission_denied / no_microphone / unsupported waiting peacefully for user tap
          return { state, effects: NO_EFFECTS };
        }
        return {
          state: {
            ...state,
            phase: echoEnabled ? 'echo_listening' : 'idle',
            phaseEnteredAtMs: event.nowMs,
            errorCode: null,
          },
          effects: {
            stopEcho: false,
            startEcho: echoEnabled,
            stopBrainPlayback: false,
            watchdogRecovered: true,
          },
        };
      }

      return { state, effects: NO_EFFECTS };
    }
  }
}
