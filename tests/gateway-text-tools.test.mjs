/**
 * Tool-call/JSON validity through the gateway.
 *
 * Horde/HF models have no native function calling: they write
 * `<tool_call>{"name":…,"args":…}</tool_call>` in the reply text. The direct
 * path parsed that in complete(); the gateway path returned it as prose, so a
 * long task through the recommended deployment ended with "no implementation"
 * and zero tool calls (found running the legacy-repo benchmark prompt against
 * a text-protocol model).
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { completeViaGateway } from '../bin/termux-code.mjs';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const model = { id: 'text-only', provider: 'horde', auth: 'horde', source: 'gateway', label: 'Text only' };
const messages = [{ role: 'user', content: 'map this repository' }];

function gatewayReply(body) {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => body,
  });
}

test('a gateway reply with a <tool_call> block becomes a real tool call', async () => {
  gatewayReply({ text: '<tool_call>{"name":"read_file","args":{"path":"README.md"}}</tool_call>' });
  const reply = await completeViaGateway('https://gw.example.com', model, messages, null);
  assert.equal(reply.toolCalls.length, 1);
  assert.equal(reply.toolCalls[0].name, 'read_file');
  assert.deepEqual(reply.toolCalls[0].args, { path: 'README.md' });
  assert.equal(reply.text, '', 'the protocol markup must not survive as prose');
});

test('an invalid tool-call body is reported, never executed', async () => {
  gatewayReply({ text: '<tool_call>{"name":"read_file","args":</tool_call}' });
  const reply = await completeViaGateway('https://gw.example.com', model, messages, null);
  assert.equal(reply.toolCalls.length, 0);
  assert.ok(reply.textProtocolErrors?.length, 'the malformed request is surfaced for a retry');
});

test('native tool calls and ordinary prose are left alone', async () => {
  gatewayReply({ text: 'All done.', toolCalls: [{ name: 'read_file', args: { path: 'a.txt' } }] });
  const native = await completeViaGateway('https://gw.example.com', model, messages, null);
  assert.equal(native.toolCalls.length, 1);
  assert.equal(native.text, 'All done.');

  gatewayReply({ text: 'The parser lives in src/index.js.' });
  const prose = await completeViaGateway('https://gw.example.com', model, messages, null);
  assert.equal(prose.toolCalls.length, 0);
  assert.match(prose.text, /parser lives/);
});
