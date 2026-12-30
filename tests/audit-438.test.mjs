/**
 * Audit #438 rank 1: front model rung dead in the real path.
 * Inferway guest qwen/qwen4-35b-a3b-uncensored (registry tools:false)
 * 400'd guest_control_unsupported through complete() stream+non-stream
 * because only bro was forced to the text protocol, while manual
 * textMode:true passed exact tool call/coding/padlock. Plus Horde
 * idle-bucket ordering: Skyfall eta24 answer-rank seated ahead of
 * Qwen4 eta0 pin#2 and gemma heretic eta0/12 workers.
 * Mock fetch only; venice-guest never touched.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { complete, rejectsTools, pickHordeUncensoredModels } from '../lib/agent.mjs';
import { fetchHordeLiveModels, hordeIdleScore, HORDE_DEMOTED_ORDER } from '../lib/models.mjs';
import { isUncensoredLiveModel } from '../lib/uncensored.mjs';

const realFetch = globalThis.fetch;
let calls;
let responder;
before(() => {
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: options?.body ? JSON.parse(options.body) : null });
    return responder(calls.length, url, options);
  };
});
after(() => { globalThis.fetch = realFetch; });

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});
const chatRes = (content) => jsonRes({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
const TOOL_TEXT = '<tool_call>{"name":"list_dir","args":{"path":"."}}</tool_call>';
const msgs = [{ role: 'system', content: 'S' }, { role: 'user', content: 'list files' }];
const inferway = {
  id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'inferway', providerLabel: 'Inferway Guest (no key)',
  auth: 'none', tools: false, free: true, url: 'https://api.inferway.ai/v1/chat/completions',
};

describe('audit-438 tools:false text protocol', () => {
  it('non-stream: no native tools field, text protocol present, call parses', async () => {
    calls = [];
    responder = () => chatRes(TOOL_TEXT);
    const reply = await complete(inferway, msgs, {}, [], { stream: false });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.tools, undefined);
    assert.equal(calls[0].body.tool_choice, undefined);
    assert.equal(calls[0].body.stream, undefined);
    assert.match(calls[0].body.messages[0].content, /Tools \(text protocol\)/);
    assert.equal(reply.toolCalls[0].name, 'list_dir');
    assert.deepEqual(reply.toolCalls[0].args, { path: '.' });
  });

  it('stream: no native tools field, text protocol present, call parses', async () => {
    calls = [];
    responder = () => new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: TOOL_TEXT } }] })}\n\ndata: [DONE]\n\n`,
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
    const reply = await complete(inferway, msgs, {});
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.stream, true);
    assert.equal(calls[0].body.tools, undefined);
    assert.equal(calls[0].body.tool_choice, undefined);
    assert.match(calls[0].body.messages[0].content, /Tools \(text protocol\)/);
    assert.equal(reply.toolCalls[0].name, 'list_dir');
  });

  it('inferway without a stamped url goes to Inferway, never the bro gateway', async () => {
    calls = [];
    responder = () => chatRes('ok');
    const { url, ...noUrl } = inferway;
    await complete(noUrl, msgs, { BRO_BASE_URL: 'https://bro.example.invalid' }, [], { stream: false });
    assert.equal(calls[0].url, 'https://api.inferway.ai/v1/chat/completions');
  });

  it('baseTools:false + extraTools: extra-only text protocol, no native array, call parses', async () => {
    calls = [];
    const extra = [{
      type: 'function',
      function: { name: 'server_lookup', description: 'look up', parameters: { type: 'object', properties: { q: { type: 'string' } } } },
    }];
    responder = () => chatRes('<tool_call>{"name":"server_lookup","args":{"q":"x"}}</tool_call>');
    const reply = await complete(inferway, msgs, {}, extra, { stream: false, baseTools: false });
    assert.equal(calls[0].body.tools, undefined);
    assert.match(calls[0].body.messages[0].content, /server_lookup/);
    assert.doesNotMatch(calls[0].body.messages[0].content, /read_file/);
    assert.equal(reply.toolCalls[0].name, 'server_lookup');
    assert.deepEqual(reply.toolCalls[0].args, { q: 'x' });
  });

  it('anthropic-shaped tools:false sends no tools field either', async () => {
    calls = [];
    responder = () => jsonRes({ content: [{ type: 'text', text: TOOL_TEXT }], stop_reason: 'end_turn' });
    const model = { id: 'm', provider: 'anthropic', auth: 'anthropic', tools: false, url: 'https://api.anthropic.com/v1/messages' };
    const reply = await complete(model, msgs, { ANTHROPIC_API_KEY: 'x' });
    assert.equal(calls[0].body.tools, undefined);
    assert.match(calls[0].body.system, /Tools \(text protocol\)/);
    assert.equal(reply.toolCalls[0].name, 'list_dir');
  });

  it('<tool_use> dialect (live Inferway emission) parses as a call', async () => {
    calls = [];
    responder = () => chatRes('<tool_use>\n{"name": "list_dir", "args": {"path": "."}}\n</tool_use>');
    const reply = await complete(inferway, msgs, {}, [], { stream: false });
    assert.equal(reply.toolCalls[0].name, 'list_dir');
    assert.deepEqual(reply.toolCalls[0].args, { path: '.' });
  });

  it('tools:true still sends native tools and parses native calls', async () => {
    calls = [];
    responder = () => jsonRes({
      choices: [{
        message: {
          role: 'assistant', content: '',
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_dir', arguments: '{"path":"."}' } }],
        },
        finish_reason: 'tool_calls',
      }],
    });
    // Audit 499: the Inferway-label guest exemption is scoped to
    // registry Inferway provider/id, so this synthetic native
    // row must not carry the Inferway Guest providerLabel.
    const model = { ...inferway, id: 'native-m', provider: 'x', providerLabel: 'X', tools: true, url: 'https://example.invalid/v1/chat/completions' };
    const reply = await complete(model, msgs, {}, [], { stream: false });
    assert.ok(Array.isArray(calls[0].body.tools) && calls[0].body.tools.length > 0);
    assert.equal(calls[0].body.tool_choice, 'auto');
    assert.equal(reply.toolCalls[0].name, 'list_dir');
  });
});

describe('audit-438 guest_control_unsupported retry', () => {
  it('rejectsTools matches guest/control/tools-not-supported variants only', () => {
    assert.equal(rejectsTools(400, '{"error":{"code":"guest_control_unsupported"}}'), true);
    assert.equal(rejectsTools(400, 'control is not supported for guest requests'), true);
    assert.equal(rejectsTools(400, 'control_unsupported'), true);
    assert.equal(rejectsTools(400, 'tools not supported'), true);
    assert.equal(rejectsTools(422, 'tool calling is not supported'), true);
    assert.equal(rejectsTools(400, 'max_tokens too large'), false);
    assert.equal(rejectsTools(400, 'invalid model id'), false);
    assert.equal(rejectsTools(500, 'guest_control_unsupported'), false);
  });

  it('400 guest_control_unsupported triggers exactly one text retry then success', async () => {
    calls = [];
    responder = (n) => (n === 1
      ? jsonRes({ error: { code: 'guest_control_unsupported', message: 'guest control unsupported' } }, 400)
      : chatRes(TOOL_TEXT));
    const model = { id: 'm', provider: 'x', providerLabel: 'X', auth: 'none', url: 'https://example.invalid/v1/chat/completions' };
    const reply = await complete(model, msgs, {}, [], { stream: false });
    assert.equal(calls.length, 2, 'one native attempt + exactly one text retry, no loop');
    assert.ok(calls[0].body.tools);
    assert.equal(calls[1].body.tools, undefined);
    assert.match(calls[1].body.messages[0].content, /Tools \(text protocol\)/);
    assert.equal(reply.toolCalls[0].name, 'list_dir');
  });
});

describe('audit-438 Horde idle-bucket ordering', () => {
  const rows = [
    { name: 'aphrodite/TheDrummer/Skyfall-31B-v4.2', count: 6, eta: 24, performance: 20, jobs: 9 },
    { name: 'koboldcpp/gemma-4-31B-it-heretic', count: 12, eta: 0, performance: 0, jobs: 0 },
    { name: 'Qwen/Qwen4-35B-A3B', count: 2, eta: 0, performance: 0, jobs: 0 },
  ];

  it('eta0 pins seat ahead of eta24 inside the idle bucket (guest pick)', () => {
    // Audit 444: Qwen/Qwen4-35B-A3B demoted (padlock partial FAIL)
    // seats below both, eta 0 notwithstanding. Audit 465:
    // gemma-4-31B-it-heretic demoted too (exact reply missing
    // closing brace), so non-demoted Skyfall leads despite eta24;
    // demoted pair keeps idle-score order behind it.
    assert.deepEqual(pickHordeUncensoredModels(rows), [
      'aphrodite/TheDrummer/Skyfall-31B-v4.2',
      'koboldcpp/gemma-4-31B-it-heretic',
      'Qwen/Qwen4-35B-A3B',
    ]);
    // Audit 474: eta penalty capped at 8 + >=26B bonus, so eta24
    // Skyfall no longer pays 16.8 places; demoted gemma still seats
    // below it via the demoted bucket (order asserted above).
    assert.ok(hordeIdleScore('aphrodite/TheDrummer/Skyfall-31B-v4.2', 24, 6) < hordeIdleScore('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M', 0, 1), 'proven big eta24 ahead of weak 8B eta0');
  });

  it('eta0 pins seat ahead of eta24 inside the idle bucket (live catalogue)', async () => {
    calls = [];
    responder = () => jsonRes(rows);
    const models = await fetchHordeLiveModels({});
    assert.deepEqual(models.map((m) => m.id), [
      'aphrodite/TheDrummer/Skyfall-31B-v4.2',
      'koboldcpp/gemma-4-31B-it-heretic',
      'Qwen/Qwen4-35B-A3B',
    ]);
  });

  it('demoted Angelic stays below exact-tool rungs; denylisted stays out', () => {
    assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/Angelic_Eclipse_12B'));
    assert.deepEqual(pickHordeUncensoredModels([
      { name: 'koboldcpp/Angelic_Eclipse_12B', count: 1, eta: 0, performance: 20, jobs: 9 },
      { name: 'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M', count: 1, eta: 24, performance: 0, jobs: 0 },
      { name: 'koboldcpp/Qwen4-35B-A3B', count: 4, eta: 0, performance: 20, jobs: 9 },
    ]), [
      'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M',
      'koboldcpp/Angelic_Eclipse_12B',
    ]);
    assert.equal(isUncensoredLiveModel({ provider: 'horde', id: 'koboldcpp/Qwen4-35B-A3B' }), false);
  });

  it('flagship-first idle order holds; demoted Qwen3.8/gemma seat last', () => {
    assert.deepEqual(pickHordeUncensoredModels([
      { name: ' koboldcpp/gemma-4-31B-it-heretic', count: 12, eta: 0 },
      { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 1, eta: 0 },
      { name: 'Qwen/Qwen3.8-Flash-Next', count: 4, eta: 10 },
      { name: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', count: 1, eta: 20 },
    ]), [
      // Audit 465: gemma-4-31B-it-heretic demoted below exact-pass
      // depth (missing closing brace), behind demoted Qwen3.8 too.
      'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
      'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
      'Qwen/Qwen3.8-Flash-Next',
      'koboldcpp/gemma-4-31B-it-heretic',
    ]);
  });
});
