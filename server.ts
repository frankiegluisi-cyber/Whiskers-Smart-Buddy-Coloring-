import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const BRAIN_MODEL = 'gemini-3.5-flash-lite';
const TTS_MODEL = 'gemini-3.8-flash-lite-tts';

const apiKey = process.env.GEMINI_API_KEY?.trim() || '';

const ai = apiKey
  ? new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 8000,
      },
    })
  : null;

const audioAi = apiKey
  ? new GoogleGenAI({
      apiKey,
      httpOptions: {
        apiVersion: 'v1beta',
        timeout: 8000,
      },
    })
  : null;

const WHISKERS_SYSTEM_PROMPT = [
  'You are Whiskers, a gentle, joyful cartoon cat buddy playing a drawing and letter-tracing game with a toddler named Ev.',
  'Reply in 1 to 2 very short, simple, warm sentences (under 22 words total).',
  'Use easy toddler-friendly words. Be encouraging, playful, and kind.',
  'Never use emojis, markdown, bullet points, or scary or adult topics.',
].join(' ');

const FALLBACK_REPLIES = [
  'Meow! I love drawing with you. Let us pick a bright color!',
  'Purr-fect! Can you trace a big happy line with me?',
  'Mrrrow! You are doing a super job, Ev!',
  'Meow! That sounds fun. Which color is your favorite today?',
];

function pickFallbackReply(): string {
  return FALLBACK_REPLIES[Math.floor(Math.random() * FALLBACK_REPLIES.length)];
}

function sanitizeToddlerReply(rawText: string): string {
  const cleaned = rawText
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return pickFallbackReply();
  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const two = sentences.slice(0, 2).join(' ');
  return two.slice(0, 180) || pickFallbackReply();
}

let ttsCooldownUntil = 0;
const ttsCache = new Map<string, { audioBase64: string; mimeType: string }>();
const MAX_TTS_CACHE = 40;

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('rate limit') ||
    msg.toLowerCase().includes('quota')
  );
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
      model: BRAIN_MODEL,
      ttsModel: TTS_MODEL,
    });
  });

  app.post('/api/brain/ask', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = (req.body ?? {}) as {
      audioBase64?: unknown;
      mimeType?: unknown;
      transcript?: unknown;
    };

    const transcript =
      typeof body.transcript === 'string'
        ? body.transcript.trim().slice(0, 300)
        : '';
    const audioBase64 =
      typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    const mimeType =
      typeof body.mimeType === 'string' && body.mimeType.startsWith('audio/')
        ? body.mimeType.split(';')[0].trim()
        : 'audio/webm';

    if (!ai) {
      res.status(503).json({
        ok: false,
        offline: true,
        reason: 'missing_api_key',
        replyText: pickFallbackReply(),
      });
      return;
    }

    try {
      const promptHint = transcript
        ? `Ev said: "${transcript}". Reply warmly as Whiskers the cat.`
        : 'Listen to Ev and reply warmly as Whiskers the cat.';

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
                text: promptHint,
              },
            ]
          : promptHint;

      const interaction = await ai.interactions.create({
        model: BRAIN_MODEL,
        system_instruction: WHISKERS_SYSTEM_PROMPT,
        input,
        store: false,
        generation_config: {
          thinking_level: 'minimal',
          max_output_tokens: 110,
          temperature: 0.85,
        },
      });

      const replyText = sanitizeToddlerReply(interaction.output_text ?? '');
      res.json({
        ok: true,
        offline: false,
        replyText,
        model: BRAIN_MODEL,
        latencyMs: Date.now() - startedAt,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to reach Gemini right now.';
      console.warn('[api/brain/ask] fallback:', message);
      res.status(isRateLimitError(err) ? 429 : 502).json({
        ok: false,
        offline: true,
        reason: isRateLimitError(err) ? 'rate_limited' : 'ai_error',
        replyText: pickFallbackReply(),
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

    const cached = ttsCache.get(text);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      const interaction = await audioAi.interactions.create({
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
      });

      const audio = interaction.output_audio;
      if (audio?.data) {
        const payload = {
          audioBase64: audio.data,
          mimeType: audio.mime_type || 'audio/wav',
        };
        if (ttsCache.size >= MAX_TTS_CACHE) {
          const oldest = ttsCache.keys().next().value;
          if (oldest) ttsCache.delete(oldest);
        }
        ttsCache.set(text, payload);
        res.json(payload);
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
      `Whiskers Talk & Trace server listening on http://localhost:${PORT}`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
