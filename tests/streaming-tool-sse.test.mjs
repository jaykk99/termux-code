import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { complete } from '../lib/agent.mjs';

test('SSE tool-call deltas report waiting then complete and produce one call', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"path":"a' } }] } }] });
    send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '.mjs"}' } }] } }] });
    send({ choices: [{ finish_reason: 'tool_calls' }] });
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const seen = [];
  try {
    const reply = await complete(
      { id: 'stub', provider: 'stub', providerLabel: 'Stub', auth: 'none', url: `http://127.0.0.1:${port}/v1/chat/completions` },
      [{ role: 'user', content: 'read it' }],
      {},
      [],
      { onToolDelta: (d) => seen.push(d), stream: true }
    );
    assert.equal(reply.toolCalls.length, 1);
    assert.deepEqual(reply.toolCalls[0].args, { path: 'a.mjs' });
    assert.ok(seen.some((d) => d.complete === false && d.waiting === true));
    assert.ok(seen.some((d) => d.complete === false && d.status === 'ready'));
    assert.ok(seen.some((d) => d.complete === true && d.status === 'ready'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
