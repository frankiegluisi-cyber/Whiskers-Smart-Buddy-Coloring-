import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  ensurePlayableWavBuffer,
  LruCache,
  normalizeTtsCacheKey,
} from './src/game/wavUtils';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const TEXT_MODEL = process.env.GEMINI_TEXT_MODEL?.trim() || 'gemini-helium';
const TTS_MODEL =
  process.env.GEMINI_TTS_MODEL?.trim() || 'gemini-3.8-flash-lite-tts';
const REQUEST_TIMEOUT_MS = 8_000;

const apiKey = process.env.GEMINI_API_KEY?.trim() || '';

let ai: GoogleGenAI | null = null;
let audioAi: GoogleGenAI | null = null;

if (apiKey.length > 0) {
  try {
    ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: REQUEST_TIMEOUT_MS,
      },
    });
    audioAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        apiVersion: 'v1beta',
        timeout: REQUEST_TIMEOUT_MS,
      },
    });
  } catch (err: unknown) {
    console.warn(
      '[Whiskers] Failed to initialize Gemini SDK, falling back to Offline Mode:',
      err instanceof Error ? err.message : String(err)
    );
    ai = null;
    audioAi = null;
  }
}

interface CurrentItemContext {
  label: string;
  type: 'letter' | 'shape';
}

const SUPPORTED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/m4a',
  'audio/ogg',
  'audio/wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/aac',
  'audio/opus',
  'audio/flac',
]);

function normalizeAudioMimeType(raw: unknown): string {
  if (typeof raw !== 'string') return 'audio/webm';
  const base = raw.split(';')[0].trim().toLowerCase();
  if (base === 'audio/mp4' || base === 'audio/x-m4a') {
    return 'audio/m4a';
  }
  if (SUPPORTED_AUDIO_MIMES.has(base)) {
    return base;
  }
  return 'audio/webm';
}

function sanitizeCurrentItem(raw: unknown): CurrentItemContext | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as { label?: unknown; type?: unknown };
  const label =
    typeof candidate.label === 'string'
      ? candidate.label.trim().slice(0, 32)
      : '';
  const type = candidate.type;
  if (!label || (type !== 'letter' && type !== 'shape')) {
    return null;
  }
  return { label, type };
}

const WHISKERS_SYSTEM_PROMPT = [
  'You are Whiskers, a warm, playful, encouraging cartoon cat talking to a 4-year-old toddler who is tracing letters and shapes.',
  'Reply in 1 to 2 very short, simple, joyful sentences (max 25 words total).',
  'Use easy toddler-friendly words. No markdown, no emojis, no bullet points, and no scary or complex topics.',
  'If the child asks about what they are tracing, or pauses or giggles, gently tie your reply back to the current letter or shape (for example: "That is the letter B, like a bouncy blue ball!").',
].join(' ');

const GENERAL_FALLBACK_REPLIES = [
  'Meow! I love drawing with you. Let us pick a bright color!',
  'Purr-fect! Can you trace a big happy line with me?',
  'Mrrrow! You are doing a super job, friend!',
  'Meow! That sounds fun. Which color is your favorite today?',
];

function pickFallbackReply(currentItem: CurrentItemContext | null): string {
  const pool = [...GENERAL_FALLBACK_REPLIES];
  if (currentItem) {
    pool.push(
      `Meow! Look at that awesome ${currentItem.type} ${currentItem.label}. Can you trace it with me?`,
      `Purr-fect! Let us draw the ${currentItem.type} ${currentItem.label} together!`
    );
  }
  return pool[Math.floor(Math.random() * pool.length)];
}

function sanitizeToddlerReply(
  rawText: string,
  currentItem: CurrentItemContext | null
): string {
  const cleaned = rawText
    .replace(/[*_`#>~]/g, '')
    .replace(/\p{Extended_Pictographic}|\uFE0F/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return pickFallbackReply(currentItem);

  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  let text = sentences.slice(0, 2).join(' ');

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > 25) {
    text = words.slice(0, 25).join(' ').replace(/[,;:\s]+$/, '');
    if (!/[.!?]$/.test(text)) {
      text += '!';
    }
  }

  return text.slice(0, 180) || pickFallbackReply(currentItem);
}

let ttsCooldownUntil = 0;
const ttsCache = new LruCache<
  string,
  { audioBase64: string; mimeType: 'audio/wav' }
>(50);

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('rate limit') ||
    msg.toLowerCase().includes('quota')
  );
}

function isTimeoutOrAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error) {
    const name = err.name.toLowerCase();
    const msg = err.message.toLowerCase();
    if (
      name === 'aborterror' ||
      name === 'requesttimeouterror' ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('abort')
    ) {
      return true;
    }
  }
  return String(err).toLowerCase().includes('timeout');
}

async function runWithTimeout<T>(
  timeoutMs: number,
  fn: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
      timeoutErr.name = 'AbortError';
      controller.abort(timeoutErr);
      reject(timeoutErr);
    }, timeoutMs);
  });

  try {
    return await Promise.race([fn(controller.signal), timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function isAllowedCorsOrigin(
  origin: string | undefined,
  req: Request,
  allowedOrigins: Set<string>
): boolean {
  if (!origin) return false;
  const normalized = origin.trim().replace(/\/+$/, '');
  if (allowedOrigins.has(normalized)) return true;
  try {
    const parsedOrigin = new URL(normalized);
    const reqHost = String(
      req.headers['x-forwarded-host'] || req.headers.host || ''
    )
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (reqHost && parsedOrigin.host.toLowerCase() === reqHost) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  const allowedOrigins = new Set<string>([
    'http://localhost:3000',
    'http://localhost:3001',
    `http://localhost:${PORT}`,
    'http://localhost:5173',
    'http://localhost:8080',
  ]);
  for (const envVar of [process.env.ALLOWED_ORIGIN, process.env.APP_URL]) {
    if (!envVar) continue;
    for (const entry of envVar.split(',')) {
      const normalized = entry.trim().replace(/\/+$/, '');
      if (normalized) allowedOrigins.add(normalized);
    }
  }

  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && isAllowedCorsOrigin(origin, req, allowedOrigins)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Accept');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      app: 'whiskers-talk-and-trace',
      aiConfigured: Boolean(ai),
      textModel: TEXT_MODEL,
      ttsModel: TTS_MODEL,
    });
  });

  app.post('/api/brain/ask', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = (req.body ?? {}) as {
      audioBase64?: unknown;
      mimeType?: unknown;
      currentItem?: unknown;
      transcript?: unknown;
    };

    const transcript =
      typeof body.transcript === 'string'
        ? body.transcript.trim().slice(0, 300)
        : '';
    const audioBase64 =
      typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const mimeType = normalizeAudioMimeType(body.mimeType);
    const currentItem = sanitizeCurrentItem(body.currentItem);

    if (!ai) {
      res.json({
        ok: false,
        fallback: true,
        offline: true,
        reason: 'missing_api_key',
        replyText: pickFallbackReply(currentItem),
      });
      return;
    }

    try {
      const contextLine = currentItem
        ? `The child is currently tracing the ${currentItem.type} "${currentItem.label}". If they ask about it, giggle, or pause, gently tie your short reply to "${currentItem.label}".`
        : 'The child is tracing letters and shapes with Whiskers.';

      const promptText = transcript
        ? `${contextLine} The child said: "${transcript}". Reply warmly as Whiskers the cat.`
        : `${contextLine} Listen to the child and reply warmly as Whiskers the cat.`;

      const input =
        audioBase64.length > 0
          ? [
              {
                type: 'audio' as const,
                data: audioBase64,
                mime_type: mimeType,
              },
              {
                type: 'text' as const,
                text: promptText,
              },
            ]
          : promptText;

      const geminiClient = ai;
      const interaction = await runWithTimeout(
        REQUEST_TIMEOUT_MS,
        (signal) =>
          geminiClient.interactions.create(
            {
              model: TEXT_MODEL,
              system_instruction: WHISKERS_SYSTEM_PROMPT,
              input,
              store: false,
              generation_config: {
                thinking_level: 'minimal',
                max_output_tokens: 100,
                temperature: 0.85,
              },
            },
            { signal, timeout_ms: REQUEST_TIMEOUT_MS }
          )
      );

      const replyText = sanitizeToddlerReply(
        interaction.output_text ?? '',
        currentItem
      );
      res.json({
        ok: true,
        fallback: false,
        offline: false,
        replyText,
        model: TEXT_MODEL,
        latencyMs: Date.now() - startedAt,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to reach Gemini right now.';
      console.warn('[api/brain/ask] fallback:', message);
      const reason = isTimeoutOrAbortError(err)
        ? 'timeout'
        : isRateLimitError(err)
          ? 'rate_limited'
          : 'ai_error';
      res.json({
        ok: false,
        fallback: true,
        offline: true,
        reason,
        replyText: pickFallbackReply(currentItem),
      });
    }
  });

  app.post('/api/brain/tts', async (req: Request, res: Response) => {
    const text =
      typeof req.body?.text === 'string'
        ? req.body.text.trim().slice(0, 220)
        : '';

    if (!text) {
      res.status(400).json({ error: 'Missing text for speech.' });
      return;
    }

    const cacheKey = normalizeTtsCacheKey(text);
    const cached = ttsCache.get(cacheKey);
    if (cached) {
      res.json({ ...cached, cached: true });
      return;
    }

    if (!audioAi) {
      res.json({
        fallback: 'browser_speech',
        reason: 'missing_api_key',
      });
      return;
    }

    if (Date.now() < ttsCooldownUntil) {
      res.json({
        fallback: 'browser_speech',
        reason: 'rate_limited',
      });
      return;
    }

    try {
      const ttsClient = audioAi;
      const interaction = await runWithTimeout(
        REQUEST_TIMEOUT_MS,
        (signal) =>
          ttsClient.interactions.create(
            {
              model: TTS_MODEL,
              input: [
                {
                  type: 'user_input',
                  content: [
                    {
                      type: 'text',
                      text,
                      annotations: [
                        {
                          type: 'speech_metadata',
                          style:
                            'Warm, cheerful, playful little cartoon cat speaking gently and clearly to a toddler',
                        },
                      ],
                    },
                  ],
                },
              ],
              response_format: { type: 'audio' },
              generation_config: {
                speech_config: [
                  {
                    language: 'en-US',
                    voice: 'Kore',
                  },
                ],
              },
              store: false,
            },
            { signal, timeout_ms: REQUEST_TIMEOUT_MS }
          )
      );

      const audio = interaction.output_audio;
      if (audio?.data) {
        const rawBytes = new Uint8Array(Buffer.from(audio.data, 'base64'));
        const wavBytes = ensurePlayableWavBuffer(rawBytes, audio.mime_type);
        const payload = {
          audioBase64: Buffer.from(wavBytes).toString('base64'),
          mimeType: 'audio/wav' as const,
        };
        ttsCache.set(cacheKey, payload);
        res.json({ ...payload, cached: false });
        return;
      }
    } catch (err: unknown) {
      if (isRateLimitError(err)) {
        ttsCooldownUntil = Date.now() + 90_000;
      }
      console.warn(
        '[api/brain/tts] fallback:',
        err instanceof Error ? err.message : String(err)
      );
      res.json({
        fallback: 'browser_speech',
        reason: isTimeoutOrAbortError(err) ? 'timeout' : 'tts_unavailable',
      });
      return;
    }

    res.json({
      fallback: 'browser_speech',
      reason: 'tts_unavailable',
    });
  });

  if (isProduction) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[Whiskers] Server listening on http://localhost:${PORT}`
    );
    if (ai) {
      console.log(
        `[Whiskers] Live Gemini Mode active (textModel=${TEXT_MODEL}, ttsModel=${TTS_MODEL})`
      );
    } else {
      console.log(
        '[Whiskers] Offline Fallback Mode active (GEMINI_API_KEY not configured)'
      );
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
