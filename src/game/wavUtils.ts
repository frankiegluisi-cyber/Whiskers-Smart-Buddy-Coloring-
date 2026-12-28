// Pure WAV packaging and LRU cache helpers (shared between server TTS and tests)

export interface WavFormatOptions {
  sampleRate?: number;
  numChannels?: number;
  bitsPerSample?: number;
}

const DEFAULT_SAMPLE_RATE = 24000;
const DEFAULT_NUM_CHANNELS = 1;
const DEFAULT_BITS_PER_SAMPLE = 16;

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/** Checks whether a byte array already begins with a valid 44+ byte RIFF/WAVE header. */
export function isWavBuffer(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44) return false;
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

/** Extracts an optional `;rate=<Hz>` parameter from a PCM/L16 MIME type string. */
export function parseSampleRateFromMimeType(
  mimeType?: string,
  defaultRate = DEFAULT_SAMPLE_RATE
): number {
  if (!mimeType) return defaultRate;
  const match = /(?:^|[;\s])rate=(\d+)/i.exec(mimeType);
  if (!match) return defaultRate;
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed)) return defaultRate;
  return Math.max(8000, Math.min(96000, parsed));
}

/** Wraps raw little-endian PCM bytes in a standard 44-byte RIFF/WAVE header. */
export function wrapPcmAsWav(
  pcmBytes: Uint8Array,
  options: WavFormatOptions = {}
): Uint8Array {
  const sampleRate = Math.max(
    8000,
    Math.min(96000, Math.round(options.sampleRate ?? DEFAULT_SAMPLE_RATE))
  );
  const numChannels = Math.max(
    1,
    Math.min(2, Math.round(options.numChannels ?? DEFAULT_NUM_CHANNELS))
  );
  const bitsPerSample =
    options.bitsPerSample === 8 ||
    options.bitsPerSample === 16 ||
    options.bitsPerSample === 24 ||
    options.bitsPerSample === 32
      ? options.bitsPerSample
      : DEFAULT_BITS_PER_SAMPLE;

  const dataSize = pcmBytes.byteLength;
  const blockAlign = numChannels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;

  const output = new Uint8Array(44 + dataSize);
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength);

  // RIFF chunk descriptor
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');

  // fmt sub-chunk (PCM = 1)
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // data sub-chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  output.set(pcmBytes, 44);
  return output;
}

/** Ensures TTS output bytes are a playable RIFF/WAVE buffer without double-wrapping existing WAVs. */
export function ensurePlayableWavBuffer(
  audioBytes: Uint8Array,
  mimeType?: string
): Uint8Array {
  if (isWavBuffer(audioBytes)) {
    return audioBytes;
  }
  const sampleRate = parseSampleRateFromMimeType(mimeType, DEFAULT_SAMPLE_RATE);
  return wrapPcmAsWav(audioBytes, {
    sampleRate,
    numChannels: DEFAULT_NUM_CHANNELS,
    bitsPerSample: DEFAULT_BITS_PER_SAMPLE,
  });
}

/** Normalizes text into a canonical cache key for TTS deduplication. */
export function normalizeTtsCacheKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Bounded in-memory Least-Recently-Used cache backed by JS Map insertion order. */
export class LruCache<K, V> {
  private readonly store = new Map<K, V>();
  private readonly maxEntries: number;

  constructor(maxEntries = 50) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  public get size(): number {
    return this.store.size;
  }

  public has(key: K): boolean {
    return this.store.has(key);
  }

  public get(key: K): V | undefined {
    if (!this.store.has(key)) return undefined;
    const value = this.store.get(key) as V;
    this.store.delete(key);
    this.store.set(key, value);
    return value;
  }

  public set(key: K, value: V): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
    this.store.set(key, value);
  }

  public clear(): void {
    this.store.clear();
  }
}
