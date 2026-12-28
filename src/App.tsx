import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Mic,
  MicOff,
  Star,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { CatBuddy } from './components/CatBuddy';
import { TraceCanvas } from './components/TraceCanvas';
import { soundEngine } from './game/audio';
import { installGlobalAudioUnlock } from './game/audioContext';
import {
  askWhiskersBrain,
  HoldToTalkRecorder,
  speakWhiskersReply,
  stopBrainSpeech,
} from './game/brainClient';
import { getPaletteColorById, PALETTE_COLORS } from './game/palette';
import { loadSaveState, updateSaveState, type WhiskersSaveState } from './game/storage';
import {
  getNextTraceIndex,
  TRACE_LETTERS,
  TRACE_SHAPES,
  type TraceCategory,
  type TraceItem,
} from './game/traceShapes';
import { voiceMimic } from './game/voiceMimic';
import {
  BRAIN_MAX_HOLD_MS,
  createVoiceCoordinatorState,
  isBrainPhase,
  isBrainShortTap,
  transitionVoiceCoordinator,
  type VoiceCoordinatorEvent,
  type VoiceCoordinatorState,
  type VoiceSoftErrorCode,
} from './game/voiceMimicUtils';

function getSoftErrorCue(code: VoiceSoftErrorCode | null): string {
  switch (code) {
    case 'permission_denied':
      return 'Tap Echo to turn on mic!';
    case 'no_microphone':
      return 'No mic found — tap Whiskers!';
    case 'heavy_noise':
      return 'Room is noisy! Tap Echo to retry.';
    case 'timeout':
      return 'Tap Echo to try again!';
    case 'unsupported':
      return 'Tap Whiskers or pick a color!';
    default:
      return 'Tap Echo to try again!';
  }
}

export default function App() {
  const [saveState, setSaveState] = useState<WhiskersSaveState>(() =>
    loadSaveState()
  );
  const [voiceState, setVoiceState] = useState<VoiceCoordinatorState>(() =>
    createVoiceCoordinatorState(Date.now(), loadSaveState().echoEnabled)
  );
  const [mouthAmplitude, setMouthAmplitude] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [pointerTarget, setPointerTarget] = useState({ x: 0, y: 0 });
  const [bounceKey, setBounceKey] = useState(0);
  const [speechBubble, setSpeechBubble] = useState<string>(
    'Meow! Say hi or hold my Brain!'
  );
  const [traceCategory, setTraceCategory] = useState<TraceCategory>('abc');
  const [letterIndex, setLetterIndex] = useState(0);
  const [shapeIndex, setShapeIndex] = useState(0);
  const [clearSignal, setClearSignal] = useState(0);

  const voiceStateRef = useRef<VoiceCoordinatorState>(voiceState);
  voiceStateRef.current = voiceState;

  const saveStateRef = useRef<WhiskersSaveState>(saveState);
  saveStateRef.current = saveState;

  const brainRecorderRef = useRef<HoldToTalkRecorder | null>(null);
  const activeBrainHoldRef = useRef(false);
  const activeBrainPointerIdRef = useRef<number | null>(null);
  const brainPressStartedAtRef = useRef(0);
  const brainMaxHoldTimerRef = useRef<number | null>(null);
  const brainAskAbortRef = useRef<AbortController | null>(null);
  const brainTurnIdRef = useRef(0);
  const echoRearmTimerRef = useRef<number | null>(null);
  const unlockedRef = useRef(false);

  const items = traceCategory === 'abc' ? TRACE_LETTERS : TRACE_SHAPES;
  const currentIndex = traceCategory === 'abc' ? letterIndex : shapeIndex;
  const activeItem = items[currentIndex] ?? items[0];
  const activeItemRef = useRef<TraceItem>(activeItem);
  activeItemRef.current = activeItem;

  const clearEchoRearmTimer = useCallback(() => {
    if (echoRearmTimerRef.current !== null) {
      window.clearTimeout(echoRearmTimerRef.current);
      echoRearmTimerRef.current = null;
    }
  }, []);

  const clearBrainMaxHoldTimer = useCallback(() => {
    if (brainMaxHoldTimerRef.current !== null) {
      window.clearTimeout(brainMaxHoldTimerRef.current);
      brainMaxHoldTimerRef.current = null;
    }
  }, []);

  const triggerBounce = useCallback(() => {
    setBounceKey((k) => k + 1);
  }, []);

  // One-time global AudioContext unlock for iPadOS/Android tablets
  useEffect(() => {
    return installGlobalAudioUnlock();
  }, []);

  // Sync sound engine with persisted preference
  useEffect(() => {
    soundEngine.setEnabled(saveState.soundEnabled);
  }, [saveState.soundEnabled]);

  const startEchoSession = useCallback(() => {
    clearEchoRearmTimer();
    const cur = voiceStateRef.current;
    if (!cur.echoEnabled || isBrainPhase(cur.phase)) return;

    void voiceMimic.startListening({
      onListeningStart: () => {
        dispatchVoiceRef.current({ type: 'ECHO_MIC_READY', nowMs: Date.now() });
      },
      onVoiceActivity: (level) => {
        setMicLevel(level);
      },
      onSpeechGateChange: (active) => {
        if (active) {
          dispatchVoiceRef.current({
            type: 'ECHO_SPEECH_START',
            nowMs: Date.now(),
          });
        }
      },
      onNoiseRejected: (heavyNoise) => {
        if (heavyNoise && voiceStateRef.current.phase === 'echo_listening') {
          dispatchVoiceRef.current({
            type: 'SOFT_ERROR',
            code: 'heavy_noise',
            nowMs: Date.now(),
          });
          setSpeechBubble(getSoftErrorCue('heavy_noise'));
          soundEngine.playSoftNudge();
        }
      },
      onPlaybackStart: () => {
        setMicLevel(0);
        soundEngine.setDucked(true);
        dispatchVoiceRef.current({
          type: 'ECHO_PLAYBACK_START',
          nowMs: Date.now(),
        });
        triggerBounce();
      },
      onPlaybackAmplitude: (level) => {
        setMouthAmplitude(level);
      },
      onPlaybackEnd: () => {
        soundEngine.setDucked(false);
        setMouthAmplitude(0);
        dispatchVoiceRef.current({
          type: 'ECHO_PLAYBACK_END',
          nowMs: Date.now(),
        });
      },
      onNoSpeech: () => {
        setMicLevel(0);
        dispatchVoiceRef.current({
          type: 'ECHO_NO_SPEECH',
          nowMs: Date.now(),
        });
      },
      onError: (code, friendlyMessage) => {
        setMicLevel(0);
        setMouthAmplitude(0);
        soundEngine.setDucked(false);
        dispatchVoiceRef.current({
          type: 'SOFT_ERROR',
          code,
          nowMs: Date.now(),
        });
        setSpeechBubble(friendlyMessage);
        soundEngine.playSoftNudge();
      },
    });
  }, [clearEchoRearmTimer, triggerBounce]);

  const applyCoordinatorEffects = useCallback(
    (
      effects: ReturnType<typeof transitionVoiceCoordinator>['effects'],
      nextState: VoiceCoordinatorState
    ) => {
      if (effects.stopEcho) {
        clearEchoRearmTimer();
        voiceMimic.cancelAll();
        setMicLevel(0);
        setMouthAmplitude(0);
        soundEngine.setDucked(false);
      }
      if (effects.stopBrainPlayback) {
        stopBrainSpeech();
        setMouthAmplitude(0);
        soundEngine.setDucked(false);
      }
      if (effects.startEcho && nextState.echoEnabled && !isBrainPhase(nextState.phase)) {
        clearEchoRearmTimer();
        echoRearmTimerRef.current = window.setTimeout(() => {
          if (
            voiceStateRef.current.echoEnabled &&
            !isBrainPhase(voiceStateRef.current.phase)
          ) {
            startEchoSession();
          }
        }, 280);
      }
    },
    [clearEchoRearmTimer, startEchoSession]
  );

  const dispatchVoice = useCallback(
    (event: VoiceCoordinatorEvent) => {
      const prev = voiceStateRef.current;
      const { state: next, effects } = transitionVoiceCoordinator(prev, event);
      voiceStateRef.current = next;
      setVoiceState(next);
      applyCoordinatorEffects(effects, next);
      return next;
    },
    [applyCoordinatorEffects]
  );

  const dispatchVoiceRef = useRef(dispatchVoice);
  dispatchVoiceRef.current = dispatchVoice;

  // Watchdog interval prevents any listening/recording/thinking/speaking freeze
  useEffect(() => {
    const timer = window.setInterval(() => {
      const cur = voiceStateRef.current;
      const { state: next, effects } = transitionVoiceCoordinator(cur, {
        type: 'WATCHDOG_TICK',
        nowMs: Date.now(),
      });
      if (effects.watchdogRecovered || next.phase !== cur.phase) {
        if (isBrainPhase(cur.phase) && effects.watchdogRecovered) {
          brainTurnIdRef.current += 1;
          activeBrainHoldRef.current = false;
          activeBrainPointerIdRef.current = null;
          clearBrainMaxHoldTimer();
          brainRecorderRef.current?.cancel();
          brainRecorderRef.current = null;
          brainAskAbortRef.current?.abort();
          brainAskAbortRef.current = null;
          setMouthAmplitude(0);
          soundEngine.setDucked(false);
          setSpeechBubble('Oops, let us try again!');
        }
        voiceStateRef.current = next;
        setVoiceState(next);
        applyCoordinatorEffects(effects, next);
        if (next.phase === 'soft_error') {
          setSpeechBubble(getSoftErrorCue(next.errorCode));
        }
      }
    }, 500);

    return () => {
      window.clearInterval(timer);
    };
  }, [applyCoordinatorEffects, clearBrainMaxHoldTimer]);

  // Dedicated unmount cleanup safe for React 19 StrictMode double-mount
  useEffect(() => {
    return () => {
      brainTurnIdRef.current += 1;
      activeBrainHoldRef.current = false;
      activeBrainPointerIdRef.current = null;
      clearEchoRearmTimer();
      clearBrainMaxHoldTimer();
      brainAskAbortRef.current?.abort();
      brainAskAbortRef.current = null;
      brainRecorderRef.current?.cancel();
      brainRecorderRef.current = null;
      voiceMimic.cancelAll();
      stopBrainSpeech();
      soundEngine.setDucked(false);
      voiceStateRef.current = createVoiceCoordinatorState(
        Date.now(),
        saveStateRef.current.echoEnabled
      );
    };
  }, [clearBrainMaxHoldTimer, clearEchoRearmTimer]);

  // Auto-ready Echo Mode on mount if mic permission is already granted
  useEffect(() => {
    if (!saveStateRef.current.echoEnabled) return;
    let cancelled = false;

    const tryAutoArm = async () => {
      if (
        typeof navigator !== 'undefined' &&
        navigator.permissions?.query
      ) {
        try {
          const status = await navigator.permissions.query({
            name: 'microphone' as PermissionName,
          });
          if (!cancelled && status.state === 'granted') {
            dispatchVoice({ type: 'ECHO_START_REQUEST', nowMs: Date.now() });
          }
        } catch {
          // Permissions query unsupported — first tap will auto-arm
        }
      }
    };

    void tryAutoArm();
    return () => {
      cancelled = true;
    };
  }, [dispatchVoice]);

  const unlockAndAutoArmEcho = useCallback(() => {
    if (!unlockedRef.current) {
      unlockedRef.current = true;
      soundEngine.unlock();
      voiceMimic.unlock();
      if (
        saveStateRef.current.echoEnabled &&
        voiceStateRef.current.phase === 'idle'
      ) {
        dispatchVoice({ type: 'ECHO_START_REQUEST', nowMs: Date.now() });
      }
    }
  }, [dispatchVoice]);

  const handleGlobalPointer = useCallback(
    (clientX: number, clientY: number) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      const x = (clientX / w) * 2 - 1;
      const y = (clientY / h) * 2 - 1;
      setPointerTarget({ x, y });
    },
    []
  );

  const handleToggleEcho = useCallback(() => {
    soundEngine.unlock();
    voiceMimic.unlock();
    unlockedRef.current = true;

    const cur = voiceStateRef.current;
    if (cur.phase === 'soft_error') {
      soundEngine.playEchoReady();
      setSpeechBubble('Listening for your voice!');
      dispatchVoice({ type: 'RETRY', nowMs: Date.now() });
      return;
    }

    const nextEnabled = !cur.echoEnabled;
    const updated = updateSaveState({ echoEnabled: nextEnabled });
    setSaveState(updated);
    if (nextEnabled) {
      soundEngine.playEchoReady();
      setSpeechBubble('Echo is on! Talk to me!');
    } else {
      soundEngine.playPop();
      setSpeechBubble('Echo paused. Hold Brain to ask!');
    }
    dispatchVoice({
      type: 'TOGGLE_ECHO',
      enabled: nextEnabled,
      nowMs: Date.now(),
    });
  }, [dispatchVoice]);

  const handleToggleSound = useCallback(() => {
    const nextSound = !saveStateRef.current.soundEnabled;
    soundEngine.setEnabled(nextSound);
    if (nextSound) {
      soundEngine.unlock();
      soundEngine.playPop();
    } else {
      stopBrainSpeech();
      voiceMimic.stopPlayback();
      setMouthAmplitude(0);
    }
    const updated = updateSaveState({ soundEnabled: nextSound });
    setSaveState(updated);
  }, []);

  const handleCatTap = useCallback(() => {
    unlockAndAutoArmEcho();
    triggerBounce();
    soundEngine.playCatPurr();
    if (
      !isBrainPhase(voiceStateRef.current.phase) &&
      voiceMimic.hasLastRecording()
    ) {
      voiceMimic.replayLast(
        {
          onPlaybackStart: () => {
            soundEngine.setDucked(true);
            dispatchVoice({ type: 'ECHO_PLAYBACK_START', nowMs: Date.now() });
          },
          onPlaybackAmplitude: (level) => setMouthAmplitude(level),
          onPlaybackEnd: () => {
            soundEngine.setDucked(false);
            setMouthAmplitude(0);
            dispatchVoice({ type: 'ECHO_PLAYBACK_END', nowMs: Date.now() });
          },
        },
        { sillyPitchHop: true }
      );
    } else {
      setSpeechBubble('Purr! Hold my Brain to ask a question!');
    }
  }, [dispatchVoice, triggerBounce, unlockAndAutoArmEcho]);

  const handleBrainHoldEnd = useCallback(async () => {
    if (!activeBrainHoldRef.current) return;
    activeBrainHoldRef.current = false;
    activeBrainPointerIdRef.current = null;
    clearBrainMaxHoldTimer();

    const turnId = brainTurnIdRef.current;
    const holdDurationMs = Math.max(0, Date.now() - brainPressStartedAtRef.current);
    const recorder = brainRecorderRef.current;
    brainRecorderRef.current = null;

    // Short-tap guard (< 350ms): never send an empty audio clip to Gemini
    if (isBrainShortTap(holdDurationMs)) {
      recorder?.cancel();
      if (turnId === brainTurnIdRef.current) {
        soundEngine.playSoftNudge();
        setSpeechBubble('Hold me down to talk!');
        dispatchVoice({
          type: 'BRAIN_HOLD_RELEASE',
          hasInput: false,
          nowMs: Date.now(),
        });
      }
      return;
    }

    try {
      const capture = recorder
        ? await recorder.stop()
        : { durationMs: holdDurationMs, hasInput: false };

      if (turnId !== brainTurnIdRef.current) return;

      if (!capture.hasInput) {
        soundEngine.playSoftNudge();
        dispatchVoice({
          type: 'BRAIN_HOLD_RELEASE',
          hasInput: false,
          nowMs: Date.now(),
        });
        setSpeechBubble('Hold me down to talk!');
        return;
      }

      dispatchVoice({
        type: 'BRAIN_HOLD_RELEASE',
        hasInput: true,
        nowMs: Date.now(),
      });
      setSpeechBubble('Whiskers is thinking...');

      const abortController = new AbortController();
      brainAskAbortRef.current?.abort();
      brainAskAbortRef.current = abortController;

      const currentTrace = activeItemRef.current;
      const answer = await askWhiskersBrain({
        audioBase64: capture.audioBase64,
        mimeType: capture.mimeType,
        currentItem: {
          label: currentTrace.label,
          type: currentTrace.category === 'abc' ? 'letter' : 'shape',
        },
        signal: abortController.signal,
      });

      if (brainAskAbortRef.current === abortController) {
        brainAskAbortRef.current = null;
      }

      if (
        turnId !== brainTurnIdRef.current ||
        voiceStateRef.current.phase !== 'brain_thinking'
      ) {
        return;
      }

      dispatchVoice({ type: 'BRAIN_REPLY_READY', nowMs: Date.now() });
      setSpeechBubble(answer.replyText);
      triggerBounce();

      await speakWhiskersReply(answer.replyText, {
        soundEnabled: saveStateRef.current.soundEnabled,
        onStart: () => {
          if (turnId !== brainTurnIdRef.current) return;
          soundEngine.setDucked(true);
        },
        onAmplitude: (level) => {
          if (turnId !== brainTurnIdRef.current) return;
          setMouthAmplitude(level);
        },
        onEnd: () => {
          if (turnId !== brainTurnIdRef.current) return;
          soundEngine.setDucked(false);
          setMouthAmplitude(0);
          dispatchVoice({ type: 'BRAIN_SPEAK_END', nowMs: Date.now() });
        },
      });
    } catch {
      if (turnId === brainTurnIdRef.current) {
        brainAskAbortRef.current = null;
        soundEngine.setDucked(false);
        setMouthAmplitude(0);
        setSpeechBubble('Meow! Let us try that again!');
        dispatchVoice({ type: 'BRAIN_ABORT', nowMs: Date.now() });
      }
    }
  }, [clearBrainMaxHoldTimer, dispatchVoice, triggerBounce]);

  const handleBrainHoldStart = useCallback(async () => {
    if (activeBrainHoldRef.current) return;
    activeBrainHoldRef.current = true;
    brainTurnIdRef.current += 1;
    const turnId = brainTurnIdRef.current;
    brainPressStartedAtRef.current = Date.now();
    unlockedRef.current = true;

    clearBrainMaxHoldTimer();
    brainAskAbortRef.current?.abort();
    brainAskAbortRef.current = null;
    soundEngine.unlock();
    soundEngine.playBrainStart();

    dispatchVoice({ type: 'BRAIN_HOLD_START', nowMs: Date.now() });
    setSpeechBubble('Listening... ask Whiskers!');

    const recorder = new HoldToTalkRecorder();
    brainRecorderRef.current = recorder;

    // Hard 8s safety auto-stop timer even if recorder start takes a beat
    brainMaxHoldTimerRef.current = window.setTimeout(() => {
      if (turnId === brainTurnIdRef.current && activeBrainHoldRef.current) {
        void handleBrainHoldEnd();
      }
    }, BRAIN_MAX_HOLD_MS);

    const started = await recorder.start({
      maxDurationMs: BRAIN_MAX_HOLD_MS,
      onMaxDuration: () => {
        if (turnId === brainTurnIdRef.current && activeBrainHoldRef.current) {
          void handleBrainHoldEnd();
        }
      },
    });

    if (turnId !== brainTurnIdRef.current || !activeBrainHoldRef.current) {
      recorder.cancel();
      return;
    }

    if (!started) {
      activeBrainHoldRef.current = false;
      activeBrainPointerIdRef.current = null;
      clearBrainMaxHoldTimer();
      brainRecorderRef.current = null;
      const errCode = recorder.lastErrorCode ?? 'permission_denied';
      soundEngine.playSoftNudge();
      if (errCode === 'permission_denied' || errCode === 'no_microphone' || errCode === 'unsupported') {
        setSpeechBubble(getSoftErrorCue(errCode));
        dispatchVoice({
          type: 'BRAIN_ABORT',
          nowMs: Date.now(),
          allowEchoResume: false,
        });
      } else {
        setSpeechBubble('Hold me down to talk!');
        dispatchVoice({
          type: 'BRAIN_ABORT',
          nowMs: Date.now(),
          allowEchoResume: true,
        });
      }
    }
  }, [clearBrainMaxHoldTimer, dispatchVoice, handleBrainHoldEnd]);

  const handleSelectColor = useCallback(
    (colorId: string) => {
      unlockAndAutoArmEcho();
      soundEngine.playPop();
      triggerBounce();
      const updated = updateSaveState({ selectedColorId: colorId });
      setSaveState(updated);
    },
    [triggerBounce, unlockAndAutoArmEcho]
  );

  const handleSelectCategory = useCallback(
    (cat: TraceCategory) => {
      unlockAndAutoArmEcho();
      soundEngine.playPop();
      setTraceCategory(cat);
      setClearSignal((n) => n + 1);
    },
    [unlockAndAutoArmEcho]
  );

  const handleStepTrace = useCallback(
    (dir: 1 | -1) => {
      unlockAndAutoArmEcho();
      soundEngine.playPop();
      if (traceCategory === 'abc') {
        setLetterIndex((prev) =>
          getNextTraceIndex(prev, TRACE_LETTERS.length, dir)
        );
      } else {
        setShapeIndex((prev) =>
          getNextTraceIndex(prev, TRACE_SHAPES.length, dir)
        );
      }
      setClearSignal((n) => n + 1);
    },
    [traceCategory, unlockAndAutoArmEcho]
  );

  const handleClearTrace = useCallback(() => {
    unlockAndAutoArmEcho();
    soundEngine.playPop();
    setClearSignal((n) => n + 1);
  }, [unlockAndAutoArmEcho]);

  const handleTraceComplete = useCallback(
    (item: TraceItem) => {
      const cur = saveStateRef.current;
      const nextLetters =
        item.category === 'abc' && !cur.completedLetters.includes(item.id)
          ? [...cur.completedLetters, item.id]
          : cur.completedLetters;
      const nextShapes =
        item.category === 'shapes' && !cur.completedShapes.includes(item.id)
          ? [...cur.completedShapes, item.id]
          : cur.completedShapes;
      const updated = updateSaveState({
        stars: cur.stars + 1,
        completedLetters: nextLetters,
        completedShapes: nextShapes,
      });
      setSaveState(updated);
      soundEngine.playChime();
      triggerBounce();
      setSpeechBubble(`Yay, Ev! You traced ${item.label}!`);
    },
    [triggerBounce]
  );

  const handleTraceClose = useCallback(() => {
    soundEngine.playSoftNudge();
    setSpeechBubble('So close! Try a little more!');
  }, []);

  const isCurrentCompleted =
    traceCategory === 'abc'
      ? saveState.completedLetters.includes(activeItem.id)
      : saveState.completedShapes.includes(activeItem.id);

  const selectedColor = getPaletteColorById(saveState.selectedColorId);
  const { phase, echoEnabled } = voiceState;
  const isBrainHolding = phase === 'brain_holding';
  const isBrainThinking = phase === 'brain_thinking';
  const isBrainSpeaking = phase === 'brain_speaking';
  const isSoftError = phase === 'soft_error';

  const echoPillLabel = isSoftError
    ? 'Retry'
    : echoEnabled
      ? phase === 'echo_recording'
        ? 'Hearing'
        : phase === 'echo_speaking'
          ? 'Echoing'
          : 'Echo On'
      : 'Echo Off';

  const brainLabel = isBrainHolding
    ? 'Listening'
    : isBrainThinking
      ? 'Thinking'
      : isBrainSpeaking
        ? 'Talking'
        : 'Hold';

  return (
    <div
      onPointerMove={(e) => handleGlobalPointer(e.clientX, e.clientY)}
      onPointerDown={(e) => {
        handleGlobalPointer(e.clientX, e.clientY);
        unlockAndAutoArmEcho();
      }}
      className="h-[100dvh] w-full overflow-hidden flex flex-col bg-gradient-to-b from-[#FFF8EC] via-[#FFFDF7] to-[#EEF8FF] text-slate-800"
      style={{
        paddingTop: 'max(0.6rem, env(safe-area-inset-top, 0px))',
        paddingBottom: 'max(0.6rem, env(safe-area-inset-bottom, 0px))',
        paddingLeft: 'max(0.75rem, env(safe-area-inset-left, 0px))',
        paddingRight: 'max(0.75rem, env(safe-area-inset-right, 0px))',
      }}
    >
      {/* Top Bar */}
      <header className="shrink-0 flex items-center justify-between gap-3 px-2 py-1.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-12 items-center gap-2 rounded-full bg-white/95 px-4 shadow-sm ring-2 ring-amber-200/80">
            <span className="font-display text-lg sm:text-xl font-bold tracking-tight text-amber-700 truncate">
              Whiskers
            </span>
          </div>
          <div
            className="flex h-12 items-center gap-1.5 rounded-full bg-amber-100/90 px-3.5 shadow-sm ring-2 ring-amber-300/70"
            aria-label={`${saveState.stars} stars`}
          >
            <Star
              className="h-5 w-5 fill-amber-400 text-amber-500"
              aria-hidden="true"
            />
            <span className="font-display text-lg font-bold text-amber-800">
              {saveState.stars}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {/* Echo Toggle Pill */}
          <button
            type="button"
            onClick={handleToggleEcho}
            aria-pressed={echoEnabled}
            aria-label={
              isSoftError
                ? 'Retry Echo microphone'
                : echoEnabled
                  ? 'Turn Echo mode off'
                  : 'Turn Echo mode on'
            }
            className={`flex min-h-[52px] items-center gap-2 rounded-full px-4 sm:px-5 font-display text-base sm:text-lg font-bold shadow-md transition-all active:scale-95 cursor-pointer ${
              isSoftError
                ? 'bg-amber-400 text-amber-950 ring-2 ring-amber-500'
                : echoEnabled
                  ? 'bg-emerald-500 text-white ring-2 ring-emerald-300 shadow-emerald-500/25'
                  : 'bg-white text-slate-600 ring-2 ring-slate-200'
            }`}
          >
            {echoEnabled && !isSoftError ? (
              <Mic
                className={`h-5 w-5 ${
                  phase === 'echo_listening' || phase === 'echo_recording'
                    ? 'animate-pulse'
                    : ''
                }`}
                aria-hidden="true"
              />
            ) : (
              <MicOff className="h-5 w-5" aria-hidden="true" />
            )}
            <span>{echoPillLabel}</span>
          </button>

          {/* Sound Toggle */}
          <button
            type="button"
            onClick={handleToggleSound}
            aria-pressed={saveState.soundEnabled}
            aria-label={
              saveState.soundEnabled ? 'Mute sound' : 'Unmute sound'
            }
            className="flex h-[52px] w-[52px] items-center justify-center rounded-full bg-white text-slate-700 shadow-md ring-2 ring-slate-200 transition-transform active:scale-95 cursor-pointer"
          >
            {saveState.soundEnabled ? (
              <Volume2 className="h-6 w-6 text-sky-600" aria-hidden="true" />
            ) : (
              <VolumeX className="h-6 w-6 text-slate-400" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {/* Main Play Area (Zero Scroll) */}
      <main className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[minmax(250px,34%)_1fr] gap-3 sm:gap-4 p-1.5 sm:p-2">
        {/* Companion + Big Brain Hold-to-Talk Column */}
        <section
          aria-label="Whiskers companion"
          className="flex flex-row md:flex-col items-center justify-between md:justify-center gap-2 sm:gap-3 rounded-[2rem] bg-white/80 p-3 sm:p-4 shadow-sm ring-2 ring-amber-200/70 min-h-0"
        >
          <div className="flex flex-col items-center justify-center min-w-0 flex-1 md:flex-none">
            {/* Speech Bubble */}
            <div
              role="status"
              aria-live="polite"
              className="mb-1.5 max-w-[260px] rounded-2xl bg-amber-50 px-3.5 py-2 text-center font-display text-sm sm:text-base font-semibold text-amber-900 shadow-xs ring-1 ring-amber-200 line-clamp-2"
            >
              {speechBubble}
            </div>

            <CatBuddy
              phase={phase}
              mouthAmplitude={mouthAmplitude}
              micLevel={micLevel}
              pointerTarget={pointerTarget}
              bounceKey={bounceKey}
              accentHex={selectedColor.hex}
              onTap={handleCatTap}
            />
          </div>

          {/* Chunky Big Brain Hold-to-Talk Button */}
          <div className="shrink-0 flex flex-col items-center gap-1.5">
            <button
              type="button"
              aria-label="Hold to ask Whiskers Brain"
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (activeBrainPointerIdRef.current !== null) return;
                e.preventDefault();
                activeBrainPointerIdRef.current = e.pointerId;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore unsupported pointer capture
                }
                void handleBrainHoldStart();
              }}
              onPointerUp={(e) => {
                if (activeBrainPointerIdRef.current !== e.pointerId) return;
                e.preventDefault();
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // Ignore
                  }
                }
                void handleBrainHoldEnd();
              }}
              onPointerCancel={(e) => {
                if (activeBrainPointerIdRef.current !== e.pointerId) return;
                void handleBrainHoldEnd();
              }}
              onLostPointerCapture={(e) => {
                if (activeBrainPointerIdRef.current !== e.pointerId) return;
                void handleBrainHoldEnd();
              }}
              onKeyDown={(e) => {
                if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                  e.preventDefault();
                  void handleBrainHoldStart();
                }
              }}
              onKeyUp={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault();
                  void handleBrainHoldEnd();
                }
              }}
              style={{
                touchAction: 'none',
                WebkitTouchCallout: 'none',
                WebkitUserSelect: 'none',
              }}
              className={`flex h-24 w-24 sm:h-28 sm:w-28 flex-col items-center justify-center gap-1 rounded-[2rem] font-display text-sm sm:text-base font-bold text-white shadow-lg transition-all cursor-pointer select-none touch-none ${
                isBrainHolding
                  ? 'scale-105 bg-gradient-to-br from-violet-500 to-fuchsia-500 ring-4 ring-violet-300 shadow-violet-500/40'
                  : isBrainThinking
                    ? 'bg-gradient-to-br from-indigo-500 to-violet-500 ring-4 ring-indigo-200 animate-pulse'
                    : isBrainSpeaking
                      ? 'bg-gradient-to-br from-amber-500 to-pink-500 ring-4 ring-amber-200'
                      : 'bg-gradient-to-br from-violet-500 to-purple-600 hover:brightness-105 active:scale-95 ring-4 ring-violet-200/80'
              }`}
            >
              <Brain className="h-10 w-10 sm:h-11 sm:w-11" aria-hidden="true" />
              <span>{brainLabel}</span>
            </button>
          </div>
        </section>

        {/* Interactive Tracing Canvas Panel */}
        <section
          aria-label="Tracing board"
          className="flex flex-col min-h-0 rounded-[2rem] bg-white/90 p-2.5 sm:p-4 shadow-sm ring-2 ring-sky-200/80"
        >
          {/* Chunky Toddler Tracing Toolbar */}
          <div className="shrink-0 flex items-center justify-between gap-2 pb-2 sm:pb-2.5 flex-wrap">
            {/* Mode Pills */}
            <div
              role="group"
              aria-label="Tracing mode"
              className="flex items-center gap-1.5"
            >
              <button
                type="button"
                aria-pressed={traceCategory === 'abc'}
                onClick={() => handleSelectCategory('abc')}
                className={`min-h-[44px] sm:min-h-[48px] rounded-full px-3.5 sm:px-4 font-display text-sm sm:text-base font-bold transition-all active:scale-95 cursor-pointer ${
                  traceCategory === 'abc'
                    ? 'bg-sky-500 text-white shadow-sm ring-2 ring-sky-300'
                    : 'bg-sky-50 text-sky-800 ring-2 ring-sky-200/80 hover:bg-sky-100'
                }`}
              >
                ABC
              </button>
              <button
                type="button"
                aria-pressed={traceCategory === 'shapes'}
                onClick={() => handleSelectCategory('shapes')}
                className={`min-h-[44px] sm:min-h-[48px] rounded-full px-3.5 sm:px-4 font-display text-sm sm:text-base font-bold transition-all active:scale-95 cursor-pointer ${
                  traceCategory === 'shapes'
                    ? 'bg-pink-500 text-white shadow-sm ring-2 ring-pink-300'
                    : 'bg-pink-50 text-pink-800 ring-2 ring-pink-200/80 hover:bg-pink-100'
                }`}
              >
                Shapes
              </button>
            </div>

            {/* Prev / Active Item Badge / Next */}
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                aria-label="Previous item"
                onClick={() => handleStepTrace(-1)}
                className="flex h-[44px] w-[44px] sm:h-[48px] sm:w-[48px] items-center justify-center rounded-full bg-amber-100 text-amber-900 shadow-xs ring-2 ring-amber-300/80 transition-transform active:scale-95 cursor-pointer"
              >
                <ChevronLeft className="h-6 w-6 stroke-[2.8]" aria-hidden="true" />
              </button>

              <div
                className="flex min-h-[44px] sm:min-h-[48px] min-w-[74px] sm:min-w-[88px] items-center justify-center gap-1.5 rounded-full bg-white px-3.5 font-display text-lg sm:text-xl font-bold text-slate-800 shadow-xs ring-2"
                style={{ borderColor: selectedColor.hex, color: selectedColor.ringHex }}
                aria-live="polite"
              >
                <span>{activeItem.label}</span>
                {isCurrentCompleted && (
                  <span
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-400 text-amber-950"
                    aria-label="Completed"
                  >
                    <Check className="h-3.5 w-3.5 stroke-[3.2]" aria-hidden="true" />
                  </span>
                )}
              </div>

              <button
                type="button"
                aria-label="Next item"
                onClick={() => handleStepTrace(1)}
                className="flex h-[44px] w-[44px] sm:h-[48px] sm:w-[48px] items-center justify-center rounded-full bg-amber-100 text-amber-900 shadow-xs ring-2 ring-amber-300/80 transition-transform active:scale-95 cursor-pointer"
              >
                <ChevronRight className="h-6 w-6 stroke-[2.8]" aria-hidden="true" />
              </button>
            </div>

            {/* Clear / Eraser Button */}
            <button
              type="button"
              aria-label="Clear drawing"
              onClick={handleClearTrace}
              className="flex h-[44px] w-[44px] sm:h-[48px] sm:w-[48px] items-center justify-center rounded-full bg-rose-50 text-rose-700 shadow-xs ring-2 ring-rose-200 transition-transform active:scale-95 cursor-pointer"
            >
              <Eraser className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
            </button>
          </div>

          <TraceCanvas
            item={activeItem}
            strokeColor={selectedColor.hex}
            softBg={selectedColor.softBg}
            clearSignal={clearSignal}
            onInteract={unlockAndAutoArmEcho}
            onComplete={handleTraceComplete}
            onClose={handleTraceClose}
          />

          {/* Interactive Color Swatch Tray */}
          <div
            role="radiogroup"
            aria-label="Pick a crayon color"
            className="shrink-0 pt-2.5 flex items-center justify-center gap-2 sm:gap-3 flex-wrap"
          >
            {PALETTE_COLORS.map((color) => {
              const selected = color.id === selectedColor.id;
              return (
                <button
                  key={color.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={color.name}
                  onClick={() => handleSelectColor(color.id)}
                  className={`h-11 w-11 sm:h-13 sm:w-13 rounded-full transition-transform cursor-pointer ${
                    selected
                      ? 'scale-110 ring-4 ring-offset-2'
                      : 'hover:scale-105 active:scale-95 ring-2 ring-white shadow-sm'
                  }`}
                  style={{
                    backgroundColor: color.hex,
                    boxShadow: selected
                      ? `0 0 0 3px ${color.ringHex}`
                      : undefined,
                  }}
                />
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
