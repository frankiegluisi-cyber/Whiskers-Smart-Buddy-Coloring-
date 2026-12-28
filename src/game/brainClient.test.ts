import test from 'node:test';
import assert from 'node:assert/strict';
import { askWhiskersBrain } from './brainClient.ts';

test('askWhiskersBrain sends audioBase64, mimeType, and currentItem and parses live reply', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> | null = null;

  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    return new Response(
      JSON.stringify({
        ok: true,
        fallback: false,
        offline: false,
        replyText: 'That is the letter B, like a bouncy blue ball!',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const result = await askWhiskersBrain({
      audioBase64: 'AAAA',
      mimeType: 'audio/webm;codecs=opus',
      currentItem: { label: 'B', type: 'letter' },
    });

    assert.equal(capturedUrl, '/api/brain/ask');
    assert.deepEqual(capturedBody, {
      audioBase64: 'AAAA',
      mimeType: 'audio/webm;codecs=opus',
      currentItem: { label: 'B', type: 'letter' },
    });
    assert.equal(result.ok, true);
    assert.equal(result.fallback, false);
    assert.equal(result.offline, false);
    assert.equal(
      result.replyText,
      'That is the letter B, like a bouncy blue ball!'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('askWhiskersBrain recovers cleanly on network failure, HTTP 500, and timeout', async () => {
  const originalFetch = globalThis.fetch;

  try {
    // 1. Network error
    globalThis.fetch = (async () => {
      throw new TypeError('Network unavailable');
    }) as typeof fetch;
    const netErr = await askWhiskersBrain({
      currentItem: { label: 'Circle', type: 'shape' },
    });
    assert.equal(netErr.ok, false);
    assert.equal(netErr.fallback, true);
    assert.equal(netErr.offline, true);
    assert.equal(netErr.reason, 'network_offline');
    assert.ok(netErr.replyText.length > 0);

    // 2. HTTP 500 with empty/non-JSON body
    globalThis.fetch = (async () =>
      new Response('boom', { status: 500 })) as typeof fetch;
    const serverErr = await askWhiskersBrain({
      currentItem: { label: 'A', type: 'letter' },
    });
    assert.equal(serverErr.ok, false);
    assert.equal(serverErr.fallback, true);
    assert.equal(serverErr.offline, true);
    assert.equal(serverErr.reason, 'empty_response');
    assert.ok(serverErr.replyText.length > 0);

    // 3. AbortController timeout
    globalThis.fetch = ((_input: URL | RequestInfo, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })) as typeof fetch;

    const timedOut = await askWhiskersBrain({
      currentItem: { label: 'Star', type: 'shape' },
      timeoutMs: 30,
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.fallback, true);
    assert.equal(timedOut.offline, true);
    assert.equal(timedOut.reason, 'timeout_or_aborted');
    assert.ok(timedOut.replyText.length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
