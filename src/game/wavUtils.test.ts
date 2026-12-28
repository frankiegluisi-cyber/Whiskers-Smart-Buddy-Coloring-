import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensurePlayableWavBuffer,
  isWavBuffer,
  LruCache,
  normalizeTtsCacheKey,
  parseSampleRateFromMimeType,
  wrapPcmAsWav,
} from './wavUtils.ts';

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

test('wrapPcmAsWav builds a valid 44-byte RIFF/WAVE PCM header and preserves payload', () => {
  const pcm = new Uint8Array([0x01, 0x02, 0xfe, 0xff, 0x10, 0x20]);
  const wav = wrapPcmAsWav(pcm, {
    sampleRate: 24000,
    numChannels: 1,
    bitsPerSample: 16,
  });

  assert.equal(isWavBuffer(wav), true);
  assert.equal(wav.byteLength, 44 + pcm.byteLength);
  assert.equal(readAscii(wav, 0, 4), 'RIFF');
  assert.equal(readAscii(wav, 8, 4), 'WAVE');
  assert.equal(readAscii(wav, 12, 4), 'fmt ');
  assert.equal(readAscii(wav, 36, 4), 'data');

  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint32(4, true), 36 + pcm.byteLength);
  assert.equal(view.getUint32(16, true), 16); // PCM fmt chunk size
  assert.equal(view.getUint16(20, true), 1); // PCM format tag
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 24000); // sample rate
  assert.equal(view.getUint32(28, true), 48000); // byte rate = 24000 * 1 * 2
  assert.equal(view.getUint16(32, true), 2); // block align = 1 * 2
  assert.equal(view.getUint16(34, true), 16); // bits per sample
  assert.equal(view.getUint32(40, true), pcm.byteLength);
  assert.deepEqual(Array.from(wav.slice(44)), Array.from(pcm));
});

test('ensurePlayableWavBuffer avoids double-wrapping WAV and parses MIME sample rates', () => {
  const raw = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
  assert.equal(isWavBuffer(raw), false);
  assert.equal(parseSampleRateFromMimeType('audio/l16;rate=16000'), 16000);
  assert.equal(parseSampleRateFromMimeType('audio/l16', 24000), 24000);

  const wrapped = ensurePlayableWavBuffer(raw, 'audio/l16;rate=16000');
  assert.equal(isWavBuffer(wrapped), true);
  assert.equal(wrapped.byteLength, 48);
  const view = new DataView(wrapped.buffer, wrapped.byteOffset, wrapped.byteLength);
  assert.equal(view.getUint32(24, true), 16000);

  const passedThrough = ensurePlayableWavBuffer(wrapped, 'audio/wav');
  assert.equal(passedThrough.byteLength, wrapped.byteLength);
  assert.equal(isWavBuffer(passedThrough), true);
});

test('LruCache normalizes TTS keys, refreshes recency on get, and evicts oldest at capacity 50', () => {
  assert.equal(
    normalizeTtsCacheKey('  Hello   Whiskers!  '),
    'hello whiskers!'
  );

  const cache = new LruCache<string, string>(50);
  for (let i = 0; i < 50; i++) {
    cache.set(normalizeTtsCacheKey(`Phrase ${i}`), `audio-${i}`);
  }
  assert.equal(cache.size, 50);

  // Access phrase 0 so it becomes most-recently-used; phrase 1 is now oldest
  assert.equal(cache.get('phrase 0'), 'audio-0');

  cache.set(normalizeTtsCacheKey('Phrase 50'), 'audio-50');
  assert.equal(cache.size, 50);
  assert.equal(cache.has('phrase 0'), true);
  assert.equal(cache.has('phrase 1'), false);
  assert.equal(cache.get('phrase 50'), 'audio-50');
});
