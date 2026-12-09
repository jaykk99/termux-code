import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ddgSearch, readPageText } from '../lib/web.mjs';

test('bounds slow web response bodies after headers arrive', async () => {
  const fetchImpl = async (_url, { signal }) => ({
    status: 200, ok: true,
    text: () => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await assert.rejects(readPageText('https://example.com', { fetchImpl, timeoutMs: 20 }), /timed out/i);
  assert.match(await ddgSearch('sample documentation', { fetchImpl, timeoutMs: 20 }), /failed.*timed out/i);
});

test('reports search verification and rate limits as failures, not empty results', async () => {
  let count = 0;
  const fetchImpl = async () => {
    count++;
    return new Response('<form class="anomaly-modal">Verify you are human</form>', { status: 202 });
  };
  assert.match(await ddgSearch('sample documentation', { fetchImpl }), /failed.*verification page.*HTTP 202/i);
  assert.equal(count, 1);
  const throttled = async () => new Response('retry later', { status: 429 });
  assert.match(await ddgSearch('sample documentation', { fetchImpl: throttled }), /failed.*HTTP 429/i);
});

test('keeps ordinary public search results working', async () => {
  const fetchImpl = async () => new Response(
    '<a class="result__a" href="https://example.com/docs">Example documentation</a>' +
    '<a class="result__snippet">Reference summary</a>',
  );
  assert.match(await ddgSearch('sample documentation', { fetchImpl }), /Example documentation[\s\S]*https:\/\/example.com\/docs/);
});
