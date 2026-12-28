import { useEffect, useState } from 'react';
import type { VoicePhase } from '../game/voiceMimicUtils';

export interface CatBuddyProps {
  phase: VoicePhase;
  mouthAmplitude: number;
  micLevel: number;
  pointerTarget: { x: number; y: number };
  bounceKey: number;
  accentHex?: string;
  onTap?: () => void;
}

export function CatBuddy({
  phase,
  mouthAmplitude,
  micLevel,
  pointerTarget,
  bounceKey,
  accentHex = '#FF5D8F',
  onTap,
}: CatBuddyProps) {
  const [isBlinking, setIsBlinking] = useState(false);
  const [isBouncing, setIsBouncing] = useState(false);

  // Natural randomized eye blink
  useEffect(() => {
    let blinkTimeout: number | null = null;
    let openTimeout: number | null = null;

    const scheduleBlink = () => {
      const delay = 2600 + Math.random() * 2600;
      blinkTimeout = window.setTimeout(() => {
        setIsBlinking(true);
        openTimeout = window.setTimeout(() => {
          setIsBlinking(false);
          scheduleBlink();
        }, 145);
      }, delay);
    };

    scheduleBlink();
    return () => {
      if (blinkTimeout !== null) window.clearTimeout(blinkTimeout);
      if (openTimeout !== null) window.clearTimeout(openTimeout);
    };
  }, []);

  // Happy tail/paw bounce trigger
  useEffect(() => {
    if (bounceKey === 0) return;
    setIsBouncing(true);
    const timer = window.setTimeout(() => setIsBouncing(false), 580);
    return () => window.clearTimeout(timer);
  }, [bounceKey]);

  const clampedAmp = Math.max(0, Math.min(1, mouthAmplitude));
  const isSpeaking =
    phase === 'echo_speaking' || phase === 'brain_speaking' || clampedAmp > 0.08;
  const isListening =
    phase === 'echo_listening' ||
    phase === 'echo_recording' ||
    phase === 'brain_holding';
  const isThinking = phase === 'brain_thinking';

  // Smooth clamped pupil offset toward pointer/finger
  const gazeX = Math.max(-1, Math.min(1, pointerTarget.x)) * 4.5;
  const gazeY = Math.max(-1, Math.min(1, pointerTarget.y)) * 3.5;

  // Live mouth geometry driven by playback amplitude
  const mouthOpenHeight = isSpeaking ? 4 + clampedAmp * 15 : 0;
  const earPerkDeg = isListening ? -4 : 0;
  const auraColor =
    phase === 'brain_holding' || phase === 'brain_thinking'
      ? 'rgba(155, 114, 255, 0.28)'
      : phase === 'brain_speaking' || phase === 'echo_speaking'
        ? 'rgba(255, 140, 66, 0.28)'
        : phase === 'echo_recording'
          ? 'rgba(56, 211, 153, 0.34)'
          : phase === 'echo_listening'
            ? 'rgba(56, 211, 153, 0.18)'
            : phase === 'soft_error'
              ? 'rgba(251, 191, 36, 0.26)'
              : 'rgba(255, 196, 130, 0.16)';

  const auraScale =
    1 +
    (phase === 'echo_recording' || phase === 'brain_holding'
      ? Math.min(0.1, micLevel * 0.12)
      : isSpeaking
        ? clampedAmp * 0.08
        : 0);

  return (
    <button
      type="button"
      onClick={onTap}
      aria-label="Tap Whiskers the cat"
      className="relative flex items-center justify-center rounded-full p-1 transition-transform active:scale-95 focus-visible:outline-4 focus-visible:outline-amber-400 cursor-pointer"
    >
      {/* Soft status aura */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-2 rounded-full transition-all duration-200"
        style={{
          background: `radial-gradient(circle, ${auraColor} 0%, rgba(255,255,255,0) 72%)`,
          transform: `scale(${auraScale.toFixed(3)})`,
        }}
      />

      <svg
        viewBox="0 0 220 220"
        className={`relative z-10 h-36 w-36 sm:h-44 sm:w-44 md:h-52 md:w-52 drop-shadow-[0_10px_18px_rgba(140,88,42,0.16)] ${
          isBouncing ? 'animate-whiskers-body-hop' : 'animate-whiskers-float'
        }`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="catFurGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFB878" />
            <stop offset="100%" stopColor="#F5934C" />
          </linearGradient>
          <linearGradient id="catBellyGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFF7EB" />
            <stop offset="100%" stopColor="#FFE8CC" />
          </linearGradient>
        </defs>

        {/* Swishing Tail */}
        <g className="animate-whiskers-tail">
          <path
            d="M 148 182 Q 196 172 192 132 Q 190 118 178 122 Q 168 126 172 142 Q 174 162 144 168 Z"
            fill="url(#catFurGrad)"
            stroke="#D97430"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <circle cx="182" cy="126" r="7" fill="#FFF7EB" />
        </g>

        {/* Chubby Body */}
        <ellipse
          cx="110"
          cy="168"
          rx="48"
          ry="38"
          fill="url(#catFurGrad)"
          stroke="#D97430"
          strokeWidth="3"
        />
        {/* Cream Belly */}
        <ellipse cx="110" cy="172" rx="30" ry="26" fill="url(#catBellyGrad)" />

        {/* Collar & Charm */}
        <path
          d="M 74 142 Q 110 156 146 142"
          fill="none"
          stroke={accentHex}
          strokeWidth="8"
          strokeLinecap="round"
        />
        <circle
          cx="110"
          cy="152"
          r="7.5"
          fill="#FFD166"
          stroke="#B45309"
          strokeWidth="2.5"
        />

        {/* Left Ear */}
        <g
          style={{
            transform: `rotate(${earPerkDeg}deg)`,
            transformOrigin: '70px 72px',
            transition: 'transform 180ms ease-out',
          }}
        >
          <path
            d="M 52 86 L 44 34 Q 44 26 54 30 L 90 54 Z"
            fill="url(#catFurGrad)"
            stroke="#D97430"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <path d="M 56 76 L 52 43 L 80 58 Z" fill="#FFACC5" />
        </g>

        {/* Right Ear (perky twitch) */}
        <g className="animate-whiskers-ear-right">
          <path
            d="M 168 86 L 176 34 Q 176 26 166 30 L 130 54 Z"
            fill="url(#catFurGrad)"
            stroke="#D97430"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <path d="M 164 76 L 168 43 L 140 58 Z" fill="#FFACC5" />
        </g>

        {/* Head */}
        <ellipse
          cx="110"
          cy="98"
          rx="62"
          ry="52"
          fill="url(#catFurGrad)"
          stroke="#D97430"
          strokeWidth="3"
        />

        {/* Cute Forehead Tabby Stripes */}
        <path
          d="M 110 49 L 110 62 M 96 52 L 99 63 M 124 52 L 121 63"
          stroke="#D97430"
          strokeWidth="4"
          strokeLinecap="round"
        />

        {/* Rounded Cheeks & Muzzle */}
        <ellipse cx="95" cy="116" rx="18" ry="14" fill="#FFF7EB" />
        <ellipse cx="125" cy="116" rx="18" ry="14" fill="#FFF7EB" />
        <ellipse cx="64" cy="110" rx="11" ry="7" fill="#FF8FA3" opacity="0.55" />
        <ellipse cx="156" cy="110" rx="11" ry="7" fill="#FF8FA3" opacity="0.55" />

        {/* Big Sparkling Eyes */}
        {isBlinking || isBouncing ? (
          <>
            <path
              d="M 71 92 Q 83 80 95 92"
              fill="none"
              stroke="#4A2C18"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
            <path
              d="M 125 92 Q 137 80 149 92"
              fill="none"
              stroke="#4A2C18"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
          </>
        ) : (
          <>
            {/* Left Eye */}
            <ellipse cx="83" cy="91" rx="14" ry="15" fill="#FFFFFF" stroke="#4A2C18" strokeWidth="2.5" />
            <g
              style={{
                transform: `translate(${gazeX.toFixed(2)}px, ${gazeY.toFixed(2)}px)`,
                transition: 'transform 80ms ease-out',
              }}
            >
              <circle cx="83" cy="92" r="9.5" fill="#2D1B12" />
              <circle cx="80" cy="87" r="3.8" fill="#FFFFFF" />
              <circle cx="87" cy="96" r="1.9" fill="#FFFFFF" />
            </g>

            {/* Right Eye */}
            <ellipse cx="137" cy="91" rx="14" ry="15" fill="#FFFFFF" stroke="#4A2C18" strokeWidth="2.5" />
            <g
              style={{
                transform: `translate(${gazeX.toFixed(2)}px, ${gazeY.toFixed(2)}px)`,
                transition: 'transform 80ms ease-out',
              }}
            >
              <circle cx="137" cy="92" r="9.5" fill="#2D1B12" />
              <circle cx="134" cy="87" r="3.8" fill="#FFFFFF" />
              <circle cx="141" cy="96" r="1.9" fill="#FFFFFF" />
            </g>
          </>
        )}

        {/* Thinking Sparkle Brow */}
        {isThinking && (
          <circle cx="164" cy="54" r="5" fill="#9B72FF" opacity="0.85" />
        )}

        {/* Pink Triangle Nose */}
        <path
          d="M 103 107 Q 110 104 117 107 L 111.5 114 Q 110 116 108.5 114 Z"
          fill="#FF6B9A"
        />

        {/* Whiskers */}
        <g stroke="#8C4A22" strokeWidth="2.4" strokeLinecap="round" opacity="0.8">
          <line x1="40" y1="102" x2="64" y2="106" />
          <line x1="36" y1="112" x2="63" y2="112" />
          <line x1="42" y1="122" x2="65" y2="118" />
          <line x1="180" y1="102" x2="156" y2="106" />
          <line x1="184" y1="112" x2="157" y2="112" />
          <line x1="178" y1="122" x2="155" y2="118" />
        </g>

        {/* Live Amplitude-Driven Mouth */}
        {isSpeaking ? (
          <g>
            <ellipse
              cx="110"
              cy={120 + mouthOpenHeight * 0.28}
              rx={8 + clampedAmp * 4.5}
              ry={Math.max(3.5, mouthOpenHeight * 0.55)}
              fill="#7A2135"
              stroke="#4A2C18"
              strokeWidth="2.4"
            />
            <ellipse
              cx="110"
              cy={121 + mouthOpenHeight * 0.48}
              rx={5.5 + clampedAmp * 2}
              ry={Math.max(2, mouthOpenHeight * 0.26)}
              fill="#FF7AA2"
            />
          </g>
        ) : (
          <path
            d="M 97 119 Q 103.5 126 110 118 Q 116.5 126 123 119"
            fill="none"
            stroke="#4A2C18"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Front Paws (bounce on trigger) */}
        <g className={isBouncing ? 'animate-whiskers-paw-bounce' : ''}>
          <ellipse
            cx="84"
            cy="196"
            rx="16"
            ry="11"
            fill="#FFF7EB"
            stroke="#D97430"
            strokeWidth="3"
          />
          <ellipse
            cx="136"
            cy="196"
            rx="16"
            ry="11"
            fill="#FFF7EB"
            stroke="#D97430"
            strokeWidth="3"
          />
        </g>
      </svg>
    </button>
  );
}
