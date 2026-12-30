import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { requestWithRetry } from '../lib/http-client.mjs';

for (const status of [429, 503]) {
  test(`HTTP ${status} honors a Retry-After beyond the local wait budget`, async t => {
    let requests = 0;
    const server = createServer((_req, res) => {
      requests++;
      res.writeHead(status, { 'Retry-After': '120' });
      res.end();
    });
    t.after(() => {
      server.closeAllConnections();
      return new Promise(resolve => server.close(resolve));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const delays = [];
    const url = `http://127.0.0.1:${server.address().port}`;
    await assert.rejects(
      requestWithRetry(url, {}, {
        policy: { maxAttempts: 3, retryMaxMs: 2_000 },
        sleep: ms => { delays.push(ms); },
      }),
      { status, retryAfterMs: 120_000, retryable: false },
    );
    assert.equal(requests, 1);
    assert.deepEqual(delays, []);
  });
}
