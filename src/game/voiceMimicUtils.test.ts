import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRAIN_MAX_HOLD_MS,
  BRAIN_MIN_HOLD_MS,
  computeAdaptiveThresholds,
  computeRms,
  computeSillyReplayRate,
  createAdaptiveVadState,
  createVoiceCoordinatorState,
  extractTrimmedPcm,
  findSpeechBounds,
  isBrainShortTap,
  mergePcmChunks,
  normalizeGain,
  resolveMimicPlaybackRate,
  stepAdaptiveVad,
  transitionVoiceCoordinator,
  VOICE_MIMIC_CONFIG,
  VOICE_WATCHDOG_LIMITS_MS,
  WHISKERS_ECHO_PRESET,
} from './voiceMimicUtils.ts';

test('VOICE_MIMIC_CONFIG and WHISKERS_ECHO_PRESET match Whiskers cat chirp and bandpass tuning', () => {
  assert.equal(VOICE_MIMIC_CONFIG.playbackRate, 1.38);
  assert.equal(VOICE_MIMIC_CONFIG.highPassHz, 180);
  assert.equal(VOICE_MIMIC_CONFIG.lowPassHz, 6500);
  assert.equal(VOICE_MIMIC_CONFIG.maxNoiseFloorRms, 0.012);
  assert.equal(VOICE_MIMIC_CONFIG.adaptiveMinStartRms, 0.012);
  assert.equal(VOICE_MIMIC_CONFIG.adaptiveMinStopRms, 0.007);
  assert.equal(WHISKERS_ECHO_PRESET.id, 'whiskers');
  assert.equal(WHISKERS_ECHO_PRESET.playbackRate, 1.38);
});

test('signal utilities: computeRms, mergePcmChunks, findSpeechBounds, normalizeGain, extractTrimmedPcm, and playback rate clamping', () => {
  assert.equal(computeRms(new Float32Array(0)), 0);
  const constant = new Float32Array([0.5, -0.5, 0.5, -0.5]);
  assert.ok(Math.abs(computeRms(constant) - 0.5) < 1e-6);

  const merged = mergePcmChunks([
    new Float32Array([0.1, 0.2]),
    new Float32Array([0.3]),
    new Float32Array([0.4, 0.5]),
  ]);
  assert.equal(merged.length, 5);
  assert.ok(Math.abs(merged[4] - 0.5) < 1e-6);

  const buf = new Float32Array(100);
  for (let i = 40; i <= 60; i++) buf[i] = 0.3;
  assert.deepEqual(findSpeechBounds(buf, 0.05, 5), { start: 35, end: 66 });

  const quiet = new Float32Array(400).fill(0.1);
  const normalized = normalizeGain(quiet, 0.85, 4.5);
  assert.ok(Math.abs(normalized[200] - 0.45) < 1e-4);
  assert.equal(normalized[0], 0);
  assert.equal(normalized[399], 0);

  const silence = new Float32Array(5000);
  assert.equal(extractTrimmedPcm(silence, 0.012, 50, 200), null);

  assert.equal(resolveMimicPlaybackRate(0.9), 1.15);
  assert.equal(resolveMimicPlaybackRate(2.1), 1.58);
  assert.equal(resolveMimicPlaybackRate(undefined), 1.38);
  const hopped = computeSillyReplayRate(1.38, 1.07);
  assert.ok(hopped > 1.38 && hopped <= 1.65);
});

test('noise-floor clamping under loud ambient RMS spikes prevents mic deafening', () => {
  // Quiet room clamps to child-tuned floor minimums
  const quiet = computeAdaptiveThresholds(0.002);
  assert.equal(quiet.noiseFloorRms, 0.002);
  assert.equal(quiet.wasClamped, false);
  assert.equal(quiet.startThreshold, 0.012);
  assert.equal(quiet.stopThreshold, 0.007);

  // Loud TV / blender / kitchen spikes must strictly clamp noiseFloorRms to 0.012
  for (const loudRms of [0.05, 0.25, 0.9]) {
    const clamped = computeAdaptiveThresholds(loudRms);
    assert.equal(clamped.noiseFloorRms, 0.012);
    assert.equal(clamped.wasClamped, true);
    assert.ok(Math.abs(clamped.startThreshold - 0.012 * 2.2) < 1e-6);
    assert.ok(Math.abs(clamped.stopThreshold - 0.012 * 1.4) < 1e-6);
  }

  // Calibration window hit by loud TV noise still clamps and allows soft child speech (0.035 RMS) to latch
  const tvVad = createAdaptiveVadState(0);
  stepAdaptiveVad(tvVad, 0.12, 0);
  stepAdaptiveVad(tvVad, 0.18, 90);
  stepAdaptiveVad(tvVad, 0.15, 210);
  assert.equal(tvVad.calibrating, false);
  assert.equal(tvVad.noiseFloorClamped, true);
  assert.equal(tvVad.noiseFloorRms, 0.012);
  assert.ok(tvVad.startThreshold <= 0.0265);

  // Quiet gap resets transient counter before child speaks
  assert.equal(stepAdaptiveVad(tvVad, 0.005, 230).gateChangedTo, null);

  // Soft toddler speech (0.035 RMS) over 2 frames still latches cleanly!
  assert.equal(stepAdaptiveVad(tvVad, 0.035, 260).gateChangedTo, null);
  const latched = stepAdaptiveVad(tvVad, 0.035, 300);
  assert.equal(latched.heardSpeechJustLatched, true);
  assert.equal(latched.gateChangedTo, true);
  assert.equal(tvVad.heardSpeech, true);
});

test('Echo state transitions and watchdog safety prevent listening/recording freezes', () => {
  let state = createVoiceCoordinatorState(0, true);
  assert.equal(state.phase, 'idle');
  assert.equal(state.echoEnabled, true);

  // Start Echo -> listening -> recording -> speaking -> listening
  let res = transitionVoiceCoordinator(state, {
    type: 'ECHO_START_REQUEST',
    nowMs: 100,
  });
  state = res.state;
  assert.equal(state.phase, 'echo_listening');
  assert.equal(res.effects.startEcho, true);

  res = transitionVoiceCoordinator(state, {
    type: 'ECHO_SPEECH_START',
    nowMs: 500,
  });
  state = res.state;
  assert.equal(state.phase, 'echo_recording');

  // Watchdog recovers stuck echo_recording cleanly
  res = transitionVoiceCoordinator(state, {
    type: 'WATCHDOG_TICK',
    nowMs: 500 + VOICE_WATCHDOG_LIMITS_MS.echo_recording + 10,
  });
  assert.equal(res.effects.watchdogRecovered, true);
  assert.equal(res.effects.stopEcho, true);
  assert.equal(res.effects.startEcho, true);
  assert.equal(res.state.phase, 'echo_listening');

  // Watchdog recovers stuck echo_speaking cleanly
  state = transitionVoiceCoordinator(res.state, {
    type: 'ECHO_PLAYBACK_START',
    nowMs: 12_000,
  }).state;
  assert.equal(state.phase, 'echo_speaking');
  res = transitionVoiceCoordinator(state, {
    type: 'WATCHDOG_TICK',
    nowMs: 12_000 + VOICE_WATCHDOG_LIMITS_MS.echo_speaking + 10,
  });
  assert.equal(res.effects.watchdogRecovered, true);
  assert.equal(res.effects.stopEcho, true);
  assert.equal(res.state.phase, 'echo_listening');

  // Transient soft_error (timeout) auto-recovers after watchdog limit; permission_denied waits for tap RETRY
  const timeoutErr = transitionVoiceCoordinator(state, {
    type: 'SOFT_ERROR',
    code: 'timeout',
    nowMs: 30_000,
  }).state;
  assert.equal(timeoutErr.phase, 'soft_error');
  const recoveredTimeout = transitionVoiceCoordinator(timeoutErr, {
    type: 'WATCHDOG_TICK',
    nowMs: 30_000 + VOICE_WATCHDOG_LIMITS_MS.soft_error + 10,
  });
  assert.equal(recoveredTimeout.effects.watchdogRecovered, true);
  assert.equal(recoveredTimeout.state.phase, 'echo_listening');

  const permErr = transitionVoiceCoordinator(state, {
    type: 'SOFT_ERROR',
    code: 'permission_denied',
    nowMs: 40_000,
  }).state;
  const stillWaiting = transitionVoiceCoordinator(permErr, {
    type: 'WATCHDOG_TICK',
    nowMs: 40_000 + VOICE_WATCHDOG_LIMITS_MS.soft_error + 1000,
  });
  assert.equal(stillWaiting.state.phase, 'soft_error');
  assert.equal(stillWaiting.effects.startEcho, false);

  const manualRetry = transitionVoiceCoordinator(permErr, {
    type: 'RETRY',
    nowMs: 45_000,
  });
  assert.equal(manualRetry.state.phase, 'echo_listening');
  assert.equal(manualRetry.effects.startEcho, true);
});

test('Echo vs Hold-to-Talk Brain mutual exclusion', () => {
  // Start in active echo_recording
  let state = createVoiceCoordinatorState(0, true);
  state = transitionVoiceCoordinator(state, {
    type: 'ECHO_START_REQUEST',
    nowMs: 100,
  }).state;
  state = transitionVoiceCoordinator(state, {
    type: 'ECHO_SPEECH_START',
    nowMs: 300,
  }).state;
  assert.equal(state.phase, 'echo_recording');

  // Holding Brain immediately preempts & stops Echo
  let res = transitionVoiceCoordinator(state, {
    type: 'BRAIN_HOLD_START',
    nowMs: 500,
  });
  state = res.state;
  assert.equal(state.phase, 'brain_holding');
  assert.equal(res.effects.stopEcho, true);
  assert.equal(res.effects.startEcho, false);

  // While in Brain phases, ALL Echo events are strictly ignored
  for (const echoEvt of [
    { type: 'ECHO_START_REQUEST', nowMs: 600 },
    { type: 'ECHO_MIC_READY', nowMs: 610 },
    { type: 'ECHO_SPEECH_START', nowMs: 620 },
    { type: 'ECHO_PLAYBACK_START', nowMs: 630 },
    { type: 'ECHO_PLAYBACK_END', nowMs: 640 },
    { type: 'ECHO_NO_SPEECH', nowMs: 650 },
  ] as const) {
    const ignored = transitionVoiceCoordinator(state, echoEvt);
    assert.equal(ignored.state.phase, 'brain_holding');
    assert.equal(ignored.effects.startEcho, false);
  }

  // Releasing with input enters brain_thinking, then brain_speaking
  res = transitionVoiceCoordinator(state, {
    type: 'BRAIN_HOLD_RELEASE',
    hasInput: true,
    nowMs: 1000,
  });
  state = res.state;
  assert.equal(state.phase, 'brain_thinking');

  res = transitionVoiceCoordinator(state, {
    type: 'BRAIN_REPLY_READY',
    nowMs: 1600,
  });
  state = res.state;
  assert.equal(state.phase, 'brain_speaking');

  // Echo events still ignored during brain_speaking
  assert.equal(
    transitionVoiceCoordinator(state, {
      type: 'ECHO_START_REQUEST',
      nowMs: 1700,
    }).state.phase,
    'brain_speaking'
  );

  // When Brain finishes speaking, Echo resumes automatically if echoEnabled is true
  res = transitionVoiceCoordinator(state, {
    type: 'BRAIN_SPEAK_END',
    nowMs: 3200,
  });
  state = res.state;
  assert.equal(state.phase, 'echo_listening');
  assert.equal(res.effects.startEcho, true);

  // Toggling Echo OFF mid-Brain-turn does not abort Brain playback, and prevents Echo resume afterward
  state = transitionVoiceCoordinator(state, {
    type: 'BRAIN_HOLD_START',
    nowMs: 4000,
  }).state;
  state = transitionVoiceCoordinator(state, {
    type: 'TOGGLE_ECHO',
    enabled: false,
    nowMs: 4100,
  }).state;
  assert.equal(state.phase, 'brain_holding');
  assert.equal(state.echoEnabled, false);

  res = transitionVoiceCoordinator(state, {
    type: 'BRAIN_HOLD_RELEASE',
    hasInput: false,
    nowMs: 4200,
  });
  assert.equal(res.state.phase, 'idle');
  assert.equal(res.effects.startEcho, false);
});

test('brain_holding watchdog recovers to echo_listening or idle without hanging in brain_thinking', () => {
  // With Echo enabled: stuck brain_holding returns to echo_listening and restarts Echo
  let state = createVoiceCoordinatorState(0, true);
  state = transitionVoiceCoordinator(state, {
    type: 'ECHO_START_REQUEST',
    nowMs: 100,
  }).state;
  state = transitionVoiceCoordinator(state, {
    type: 'BRAIN_HOLD_START',
    nowMs: 500,
  }).state;
  assert.equal(state.phase, 'brain_holding');

  const recoveredEcho = transitionVoiceCoordinator(state, {
    type: 'WATCHDOG_TICK',
    nowMs: 500 + VOICE_WATCHDOG_LIMITS_MS.brain_holding + 10,
  });
  assert.equal(recoveredEcho.effects.watchdogRecovered, true);
  assert.equal(recoveredEcho.state.phase, 'echo_listening');
  assert.equal(recoveredEcho.effects.startEcho, true);

  // With Echo disabled: stuck brain_holding returns cleanly to idle
  let mutedState = createVoiceCoordinatorState(0, false);
  mutedState = transitionVoiceCoordinator(mutedState, {
    type: 'BRAIN_HOLD_START',
    nowMs: 200,
  }).state;
  assert.equal(mutedState.phase, 'brain_holding');

  const recoveredIdle = transitionVoiceCoordinator(mutedState, {
    type: 'WATCHDOG_TICK',
    nowMs: 200 + VOICE_WATCHDOG_LIMITS_MS.brain_holding + 10,
  });
  assert.equal(recoveredIdle.effects.watchdogRecovered, true);
  assert.equal(recoveredIdle.state.phase, 'idle');
  assert.equal(recoveredIdle.effects.startEcho, false);
});

test('short-tap (< 350ms) Brain guard returns cleanly to echo_listening or idle', () => {
  assert.equal(BRAIN_MIN_HOLD_MS, 350);
  assert.equal(BRAIN_MAX_HOLD_MS, 8_000);
  assert.equal(isBrainShortTap(0), true);
  assert.equal(isBrainShortTap(349), true);
  assert.equal(isBrainShortTap(Number.NaN), true);
  assert.equal(isBrainShortTap(350), false);
  assert.equal(isBrainShortTap(1000), false);

  // Echo enabled: short tap releases back to echo_listening with startEcho
  let echoOn = createVoiceCoordinatorState(0, true);
  echoOn = transitionVoiceCoordinator(echoOn, {
    type: 'BRAIN_HOLD_START',
    nowMs: 100,
  }).state;
  const releasedEcho = transitionVoiceCoordinator(echoOn, {
    type: 'BRAIN_HOLD_RELEASE',
    hasInput: !isBrainShortTap(180),
    nowMs: 280,
  });
  assert.equal(releasedEcho.state.phase, 'echo_listening');
  assert.equal(releasedEcho.effects.startEcho, true);

  // Echo disabled: short tap releases cleanly to idle without starting Echo
  let echoOff = createVoiceCoordinatorState(0, false);
  echoOff = transitionVoiceCoordinator(echoOff, {
    type: 'BRAIN_HOLD_START',
    nowMs: 100,
  }).state;
  const releasedIdle = transitionVoiceCoordinator(echoOff, {
    type: 'BRAIN_HOLD_RELEASE',
    hasInput: !isBrainShortTap(180),
    nowMs: 280,
  });
  assert.equal(releasedIdle.state.phase, 'idle');
  assert.equal(releasedIdle.effects.startEcho, false);
});

test('brain_thinking watchdog and BRAIN_ABORT recover cleanly without getting stuck', () => {
  // Watchdog on brain_thinking with Echo ON -> echo_listening
  let thinking = createVoiceCoordinatorState(0, true);
  thinking = transitionVoiceCoordinator(thinking, {
    type: 'BRAIN_HOLD_START',
    nowMs: 100,
  }).state;
  thinking = transitionVoiceCoordinator(thinking, {
    type: 'BRAIN_HOLD_RELEASE',
    hasInput: true,
    nowMs: 800,
  }).state;
  assert.equal(thinking.phase, 'brain_thinking');

  const wdEcho = transitionVoiceCoordinator(thinking, {
    type: 'WATCHDOG_TICK',
    nowMs: 800 + VOICE_WATCHDOG_LIMITS_MS.brain_thinking + 10,
  });
  assert.equal(wdEcho.effects.watchdogRecovered, true);
  assert.equal(wdEcho.state.phase, 'echo_listening');
  assert.equal(wdEcho.effects.startEcho, true);

  // Watchdog on brain_thinking with Echo OFF -> idle
  let thinkingMuted = createVoiceCoordinatorState(0, false);
  thinkingMuted = transitionVoiceCoordinator(thinkingMuted, {
    type: 'BRAIN_HOLD_START',
    nowMs: 100,
  }).state;
  thinkingMuted = transitionVoiceCoordinator(thinkingMuted, {
    type: 'BRAIN_HOLD_RELEASE',
    hasInput: true,
    nowMs: 800,
  }).state;
  const wdIdle = transitionVoiceCoordinator(thinkingMuted, {
    type: 'WATCHDOG_TICK',
    nowMs: 800 + VOICE_WATCHDOG_LIMITS_MS.brain_thinking + 10,
  });
  assert.equal(wdIdle.effects.watchdogRecovered, true);
  assert.equal(wdIdle.state.phase, 'idle');
  assert.equal(wdIdle.effects.startEcho, false);

  // BRAIN_ABORT from brain_holding, brain_thinking, and brain_speaking
  const holdStart = transitionVoiceCoordinator(
    createVoiceCoordinatorState(0, true),
    { type: 'BRAIN_HOLD_START', nowMs: 10 }
  ).state;
  const abortHold = transitionVoiceCoordinator(holdStart, {
    type: 'BRAIN_ABORT',
    nowMs: 50,
    allowEchoResume: false,
  });
  assert.equal(abortHold.state.phase, 'idle');
  assert.equal(abortHold.effects.startEcho, false);

  const abortThink = transitionVoiceCoordinator(thinking, {
    type: 'BRAIN_ABORT',
    nowMs: 900,
  });
  assert.equal(abortThink.state.phase, 'echo_listening');
  assert.equal(abortThink.effects.startEcho, true);
  assert.equal(abortThink.effects.stopBrainPlayback, false);

  const speaking = transitionVoiceCoordinator(thinking, {
    type: 'BRAIN_REPLY_READY',
    nowMs: 1200,
  }).state;
  const abortSpeak = transitionVoiceCoordinator(speaking, {
    type: 'BRAIN_ABORT',
    nowMs: 1500,
  });
  assert.equal(abortSpeak.state.phase, 'echo_listening');
  assert.equal(abortSpeak.effects.startEcho, true);
  assert.equal(abortSpeak.effects.stopBrainPlayback, true);
});
