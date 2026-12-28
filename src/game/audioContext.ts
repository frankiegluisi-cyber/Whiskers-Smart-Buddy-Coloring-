// Shared Web Audio AudioContext singleton + one-time tablet/mobile gesture unlock

let sharedAudioCtx: AudioContext | null = null;
let silentPulsePlayed = false;

function resolveAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext ||
    null
  );
}

/** Returns the lazily-created shared AudioContext across SFX, Echo, and Brain TTS. */
export function getSharedAudioContext(): AudioContext | null {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    return sharedAudioCtx;
  }
  const AudioCtx = resolveAudioContextCtor();
  if (!AudioCtx) return null;
  try {
    sharedAudioCtx = new AudioCtx();
    silentPulsePlayed = false;
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/** Resumes the shared AudioContext and plays a 1-sample silent pulse for iPadOS/Safari unlock. */
export async function unlockSharedAudioContext(): Promise<AudioContext | null> {
  const ctx = getSharedAudioContext();
  if (!ctx) return null;

  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      // Browser may require another user gesture
    }
  }

  if (!silentPulsePlayed) {
    try {
      const buffer = ctx.createBuffer(1, 1, ctx.sampleRate || 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
      silentPulsePlayed = true;
    } catch {
      // Ignore silent pulse failure
    }
  }

  return ctx;
}

/**
 * Installs one-time-until-running window gesture listeners so iPadOS/Android
 * never silently blocks Echo or Brain TTS playback.
 */
export function installGlobalAudioUnlock(): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  let active = true;

  const removeListeners = () => {
    window.removeEventListener('pointerdown', handleGesture, true);
    window.removeEventListener('touchstart', handleGesture, true);
    window.removeEventListener('keydown', handleGesture, true);
  };

  const handleGesture = () => {
    if (!active) return;
    void unlockSharedAudioContext().then((ctx) => {
      if (!active) return;
      if (ctx && ctx.state === 'running') {
        removeListeners();
      }
    });
  };

  window.addEventListener('pointerdown', handleGesture, {
    capture: true,
    passive: true,
  });
  window.addEventListener('touchstart', handleGesture, {
    capture: true,
    passive: true,
  });
  window.addEventListener('keydown', handleGesture, {
    capture: true,
    passive: true,
  });

  return () => {
    active = false;
    removeListeners();
  };
}
