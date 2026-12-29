// Gentle Web Audio SFX engine for Whiskers Talk & Trace (zero external assets)

class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private enabled = true;
  private ducked = false;
  private maxVolumeCap = 0.72;

  private computeTargetGain(): number {
    if (!this.enabled) return 0.0001;
    return this.ducked ? 0.0001 : this.maxVolumeCap;
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (!this.masterGain && this.ctx) {
      const gain = this.ctx.createGain();
      gain.gain.value = this.computeTargetGain();
      if (typeof this.ctx.createDynamicsCompressor === 'function') {
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -16;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        comp.attack.value = 0.005;
        comp.release.value = 0.12;
        gain.connect(comp);
        comp.connect(this.ctx.destination);
      } else {
        gain.connect(this.ctx.destination);
      }
      this.masterGain = gain;
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.ctx && this.masterGain) {
      try {
        const now = this.ctx.currentTime;
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(
          this.computeTargetGain(),
          now,
          0.03
        );
      } catch {
        this.masterGain.gain.value = this.computeTargetGain();
      }
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setDucked(ducked: boolean): void {
    this.ducked = ducked;
    if (!this.ctx || !this.masterGain) return;
    try {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(
        this.computeTargetGain(),
        now,
        ducked ? 0.02 : 0.08
      );
    } catch {
      this.masterGain.gain.value = this.computeTargetGain();
    }
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    delaySec = 0,
    type: OscillatorType = 'sine',
    peakGain = 0.16
  ): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || this.ducked) return;
    try {
      const start = ctx.currentTime + delaySec;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, start);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(40, freqEnd),
          start + durationSec
        );
      }
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(peakGain, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + durationSec + 0.02);
    } catch {
      // Ignore audio scheduling error
    }
  }

  public playPop(): void {
    this.playTone(420, 680, 0.085, 0, 'sine', 0.16);
  }

  public playChime(): void {
    this.playTone(587.33, 587.33, 0.14, 0, 'triangle', 0.14);
    this.playTone(880, 880, 0.22, 0.08, 'triangle', 0.14);
  }

  public playEchoReady(): void {
    this.playTone(523.25, 659.25, 0.12, 0, 'sine', 0.11);
  }

  public playBrainStart(): void {
    this.playTone(440, 587.33, 0.1, 0, 'triangle', 0.13);
    this.playTone(659.25, 783.99, 0.12, 0.07, 'triangle', 0.12);
  }

  public playBrainReply(): void {
    this.playTone(659.25, 659.25, 0.12, 0, 'sine', 0.12);
    this.playTone(783.99, 783.99, 0.16, 0.08, 'sine', 0.12);
    this.playTone(1046.5, 1046.5, 0.22, 0.16, 'sine', 0.11);
  }

  public playCatPurr(): void {
    this.playTone(520, 740, 0.12, 0, 'sine', 0.13);
    this.playTone(660, 880, 0.14, 0.09, 'sine', 0.12);
  }

  public playSoftNudge(): void {
    this.playTone(392, 349.23, 0.16, 0, 'sine', 0.1);
  }
}

export const soundEngine = new SoundEngine();
