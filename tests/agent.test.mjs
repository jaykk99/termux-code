/**
 * Tests for the lib/agent.mjs pieces no other suite covers: stripThinking,
 * sendToErrorInbox, and the Cohere / Anthropic complete() dispatch paths
 * (Gemini, OpenAI-shaped, Horde, HF and Bro each have their own suite).
 * Run: node --test tests/agent.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { complete, completionTimeoutMs, stripThinking, sendToErrorInbox, veniceGuestPrompt, stripVeniceGuestEcho, SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT, textBrief } from '../lib/agent.mjs';
import { resolveTimeouts } from '../lib/timeouts.mjs';
import { toolAllowed } from '../lib/agents.mjs';

const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, statusText: '',
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
let responder;
let seen;
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (url, options) => {
    seen.push({ url, options });
    return responder(url, options);
  };
});
after(() => { globalThis.fetch = realFetch; });

describe('stripThinking()', () => {
  it('strips <think> and <thinking> blocks, case-insensitive', () => {
    assert.equal(stripThinking('<think>hmm, plan first</think>do it'), 'do it');
    assert.equal(stripThinking('before <THINKING>reasoning</THINKING> after'), 'before  after');
    assert.equal(stripThinking('a <think>x</think> b <thinking>y</thinking> c'), 'a  b  c');
  });

  it('leaves plain text alone apart from trimming', () => {
    assert.equal(stripThinking('  just an answer  '), 'just an answer');
    assert.equal(stripThinking(''), '');
  });

  it('leaves an unclosed tag in place (the regex needs a close tag)', () => {
    assert.equal(stripThinking('<think>never closed'), '<think>never closed');
  });

  it('strips leaked channel/eom framing tokens but keeps the text after them', () => {
    // Live 2026-12-02: small Horde models leak "<|channel|>thought" and
    // "<channel|>" lines into otherwise good prose.
    assert.equal(stripThinking('<|channel|>thought\nDo the thing'), 'Do the thing');
    assert.equal(stripThinking('First line\n<channel|>\nSecond line'), 'First line\nSecond line');
    assert.equal(stripThinking('done<|eom|>'), 'done');
    assert.equal(stripThinking('a <|endoftext|> b'), 'a  b');
  });
});

describe('sendToErrorInbox()', () => {
  const msg = 'ask my agent to check the inbox';

  it('posts to /api/v1/message with the bearer key and returns the reply', async () => {
    seen = [];
    responder = () => jsonRes({ ok: true, reply: 'checked, nothing new' });
    const reply = await sendToErrorInbox(msg, { baseUrl: 'https://error-inbox.example.com/', apiKey: 'eibx_test' });
    assert.equal(reply, 'checked, nothing new');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, 'https://error-inbox.example.com/api/v1/message');
    assert.equal(seen[0].options.method, 'POST');
    assert.equal(seen[0].options.headers.Authorization, 'Bearer eibx_test');
    assert.deepEqual(JSON.parse(seen[0].options.body), { message: msg });
  });

  it('defaults to the live Error Inbox URL when no baseUrl is given', async () => {
    seen = [];
    responder = () => jsonRes({ ok: true, reply: 'ok' });
    await sendToErrorInbox(msg, { apiKey: 'eibx_test' });
    assert.equal(seen[0].url, 'https://error-inbox.onrender.com/api/v1/message');
  });

  it('throws without a key instead of calling the endpoint', async () => {
    seen = [];
    responder = () => { throw new Error('fetch must not run without a key'); };
    await assert.rejects(
      () => sendToErrorInbox(msg, { baseUrl: 'https://error-inbox.example.com' }),
      /No Error Inbox API key set/,
    );
    assert.equal(seen.length, 0);
  });

  it('surfaces Error Inbox\'s own error string on a failed call', async () => {
    seen = [];
    responder = () => jsonRes({ ok: false, error: 'unknown agent: nope' }, { ok: false, status: 404 });
    await assert.rejects(
      () => sendToErrorInbox(msg, { baseUrl: 'https://error-inbox.example.com', apiKey: 'eibx_test' }),
      /unknown agent: nope/,
    );
  });

  it('throws on an ok:false body with no error string', async () => {
    seen = [];
    responder = () => jsonRes({ ok: false });
    await assert.rejects(
      () => sendToErrorInbox(msg, { baseUrl: 'https://error-inbox.example.com', apiKey: 'eibx_test' }),
      /Error Inbox returned 200/,
    );
  });
});

describe('complete() — OpenAI-shaped tool calls', () => {
  const model = { auth: 'none', id: 'm', provider: 'x', providerLabel: 'X', url: 'https://example.invalid/v1/chat/completions' };
  const respondWithCall = (argumentsJson) => () =>
    jsonRes({
      choices: [
        {
          message: {
            role: 'assistant',
            content: 'writing',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: argumentsJson } }],
          },
        },
      ],
    });

  it('repairs arguments holding raw newlines and rewrites the stored call', async () => {
    seen = [];
    responder = respondWithCall('{"path":"a.js","content":"one\ntwo"}');
    const reply = await complete(model, [{ role: 'user', content: 'go' }], {});
    assert.deepEqual(reply.toolCalls, [{ id: 'c1', name: 'write_file', args: { path: 'a.js', content: 'one\ntwo' } }]);
    // assistantMessage is replayed verbatim from history, so its arguments
    // string must be valid JSON too — not the model's broken version.
    assert.deepEqual(JSON.parse(reply.assistantMessage.tool_calls[0].function.arguments), {
      path: 'a.js',
      content: 'one\ntwo',
    });
  });

  it('keeps unparseable arguments for one repair instead of throwing or running empty', async () => {
    seen = [];
    responder = respondWithCall('not json at all');
    const reply = await complete(model, [{ role: 'user', content: 'go' }], {});
    assert.equal(reply.toolCalls.length, 1);
    assert.equal(reply.toolCalls[0].name, 'write_file');
    // Not {}: the loop needs the raw text to tell the model its JSON was bad,
    // and a tool must never run with arguments it did not receive.
    assert.equal(reply.toolCalls[0].args._invalidJson, 'not json at all');
  });
});

describe('complete() — opts.timeoutMs override', () => {
  const model = { auth: 'none', id: 'm', provider: 'x', providerLabel: 'X', url: 'https://example.invalid/v1/chat/completions' };

  it('honours an explicit timeout instead of the 45s default', async () => {
    // A fetch that hangs until its signal aborts, like a queued upstream.
    const hangingFetch = (url, options) => new Promise((_, reject) => {
      options.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
      }, { once: true });
    });
    const savedFetch = globalThis.fetch;
    globalThis.fetch = hangingFetch;
    try {
      await assert.rejects(
        complete(model, [{ role: 'user', content: 'go' }], {}, [], { timeoutMs: 1500 }),
        /Upstream timed out after 2s/,
      );
    } finally {
      globalThis.fetch = savedFetch;
    }
  });
});

describe('completionTimeoutMs() — no effort-based total cap', () => {
  it('uses the first-token deadline for every effort and provider', () => {
    const policy = resolveTimeouts({});
    for (const model of [{ provider: 'horde' }, { provider: 'bro' }, null]) {
      for (const effort of ['fast', 'balanced', 'deep', undefined]) {
        assert.equal(completionTimeoutMs(model, effort, policy), 180_000);
      }
    }
  });

  it('honours TERMUX_CODE_FIRST_TOKEN_TIMEOUT_MS', () => {
    const policy = resolveTimeouts({ TERMUX_CODE_FIRST_TOKEN_TIMEOUT_MS: '240000' });
    assert.equal(completionTimeoutMs({ provider: 'horde' }, 'deep', policy), 240_000);
  });

  it('a Bro attempt that answers at 12.5s succeeds on fast effort', async () => {
    // Regression (round 3): the fast ladder gave Bro 12s, but the gateway
    // waits in the Horde queue (per-backend cap 120s), so Bro failed at
    // 12.8s on every fast turn while the queue was long. Slow by design
    // (~13s): proves the 12s cap is gone for Bro.
    const slowFetch = async (url, options) => {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, 12_500);
        options.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
      return jsonRes({ choices: [{ message: { content: 'hello', tool_calls: [] } }] });
    };
    const bro = { auth: 'none', id: 'bro', provider: 'bro', providerLabel: 'Bro', url: 'https://example.invalid/v1/chat/completions' };
    const savedFetch = globalThis.fetch;
    globalThis.fetch = slowFetch;
    try {
      const reply = await complete(bro, [{ role: 'user', content: 'go' }], {}, [], { effort: 'fast' });
      assert.equal(reply.text, 'hello');
    } finally {
      globalThis.fetch = savedFetch;
    }
  });
});

describe('complete() — Cohere dispatch', () => {
  const cohereModel = { id: 'command-a', provider: 'cohere', providerLabel: 'Cohere', auth: 'cohere', url: 'https://api.cohere.com/v2/chat' };

  it('sends the whole history as text with the protocol and joins the parts', async () => {
    seen = [];
    let sentBody;
    responder = (url, options) => {
      sentBody = JSON.parse(options.body);
      return jsonRes({ message: { content: [{ type: 'text', text: 'hello ' }, { type: 'text', text: 'cohere' }] } });
    };
    const reply = await complete(cohereModel, [
      { role: 'system', content: 'S' },
      { role: 'user', content: 'hi' },
    ], { COHERE_API_KEY: 'co-key' });
    assert.equal(reply.text, 'hello cohere');
    assert.equal(reply.textMode, true);
    assert.deepEqual(reply.toolCalls, []);
    assert.equal(sentBody.model, 'command-a');
    assert.equal(seen[0].options.headers.Authorization, 'Bearer co-key');
    assert.match(sentBody.messages[0].content, /<tool_call>/);
    assert.equal(sentBody.messages[1].content, 'hi');
  });

  it('fails loudly on a non-2xx instead of returning an empty reply', async () => {
    responder = () => jsonRes({ message: 'bad key' }, { ok: false, status: 401 });
    await assert.rejects(
      () => complete(cohereModel, [{ role: 'user', content: 'hi' }], { COHERE_API_KEY: 'bad' }),
      /Cohere 401: .*bad key/,
    );
  });
});

describe('complete() — Anthropic dispatch', () => {
  const claudeModel = { id: 'claude-opus-5', provider: 'anthropic', providerLabel: 'Anthropic', auth: 'anthropic', url: 'https://api.anthropic.com/v1/messages' };

  it('sends the system separately, joins text blocks, and maps tool_use blocks', async () => {
    seen = [];
    let sentBody;
    responder = (url, options) => {
      sentBody = JSON.parse(options.body);
      return jsonRes({
        content: [
          { type: 'text', text: 'reading it now' },
          { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } },
        ],
        stop_reason: 'tool_use',
      });
    };
    const reply = await complete(claudeModel, [
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'read a.txt' },
    ], { ANTHROPIC_API_KEY: 'sk-test' });
    assert.equal(reply.text, 'reading it now');
    assert.deepEqual(reply.toolCalls, [{ id: 'toolu_1', name: 'read_file', args: { path: 'a.txt' } }]);
    assert.equal(sentBody.system, 'SYS');
    assert.equal(sentBody.model, 'claude-opus-5');
    assert.deepEqual(sentBody.messages, [{ role: 'user', content: 'read a.txt' }]);
    assert.equal(seen[0].options.headers['x-api-key'], 'sk-test');
    assert.equal(seen[0].options.headers['anthropic-version'], '2023-06-01');
  });

  it('returns the model text as written when the provider flags a refusal', async () => {
    seen = [];
    responder = () => jsonRes({ content: [{ type: 'text', text: 'I cannot help with that.' }], stop_reason: 'refusal' });
    const reply = await complete(claudeModel, [{ role: 'user', content: 'hi' }], { ANTHROPIC_API_KEY: 'sk-test' });
    assert.equal(reply.refused, undefined);
    assert.equal(reply.text, 'I cannot help with that.');
    assert.deepEqual(reply.toolCalls, []);
  });

  it('fails loudly on a non-2xx', async () => {
    responder = () => jsonRes({ error: { message: 'overloaded' } }, { ok: false, status: 529 });
    await assert.rejects(
      () => complete(claudeModel, [{ role: 'user', content: 'hi' }], { ANTHROPIC_API_KEY: 'sk-test' }),
      /Anthropic 529: .*overloaded/,
    );
  });
});

describe('complete() — Venice guest dispatch', () => {
  const guestModel = { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest', providerLabel: 'Venice Guest', auth: 'venice-guest', url: null };
  const env = { VENICE_GUEST_ENDPOINT: 'https://venice-guest.example.workers.dev', VENICE_GUEST_STATE_FILE: 'off' };

  it('posts the rendered prompt to the endpoint and returns the reply text', async () => {
    seen = [];
    let sentBody;
    responder = (url, options) => {
      sentBody = JSON.parse(options.body);
      return jsonRes({ ok: true, text: 'Hey — what are you working on?', model: 'deepseek-v4-1-flash-uncensored' });
    };
    const reply = await complete(guestModel, [{ role: 'user', content: 'hi' }], env);
    assert.equal(reply.text, 'Hey — what are you working on?');
    assert.deepEqual(reply.toolCalls, []);
    assert.equal(seen[0].url, 'https://venice-guest.example.workers.dev');
    assert.equal(typeof sentBody.prompt, 'string');
    assert.ok(sentBody.prompt.includes('hi'));
    assert.equal(sentBody.model, 'deepseek-v4-1-flash-uncensored', 'posts the selected guest model id');
  });

  it('posts a different Venice guest model id when that entry is selected', async () => {
    seen = [];
    let sentBody;
    responder = (url, options) => {
      sentBody = JSON.parse(options.body);
      return jsonRes({ ok: true, text: 'pong', model: 'venice-uncensored-1-2' });
    };
    const model = { ...guestModel, id: 'venice-uncensored-1-2', label: 'Venice Uncensored 1.2 (Venice guest)' };
    const reply = await complete(model, [{ role: 'user', content: 'hi' }], env);
    assert.equal(reply.text, 'pong');
    assert.equal(sentBody.model, 'venice-uncensored-1-2');
    assert.ok(sentBody.prompt.includes('hi'));
  });

  it('sends the access code when one is set, and none when it is not', async () => {
    seen = [];
    responder = () => jsonRes({ ok: true, text: 'ok', model: 'deepseek-v4-1-flash-uncensored' });
    await complete(guestModel, [{ role: 'user', content: 'hi' }], { ...env, VENICE_GUEST_ACCESS_CODE: 'code-123' });
    assert.equal(seen[0].options.headers.Authorization, 'Bearer code-123');
    await complete(guestModel, [{ role: 'user', content: 'hi' }], env);
    assert.equal(seen[1].options.headers.Authorization, undefined);
  });

  it('throws with capped set when the guest budget is spent, so the chain can fail over', async () => {
    responder = () => jsonRes({ ok: false, capped: true, error: 'Daily limit reached: the Venice guest budget on this egress IP is spent.' });
    await assert.rejects(
      async () => {
        try {
          await complete(guestModel, [{ role: 'user', content: 'hi' }], env);
        } catch (err) {
          assert.equal(err.capped, true);
          throw err;
        }
      },
      /Venice guest: Daily limit reached/,
    );
  });

  it('throws loudly when no endpoint is configured anywhere', async () => {
    await assert.rejects(
      () => complete(guestModel, [{ role: 'user', content: 'hi' }], {}),
      /Venice guest: no endpoint configured/,
    );
  });

  it('uses the baked-in default URL when no endpoint env var is set', async () => {
    seen = [];
    responder = () => jsonRes({ ok: true, text: 'ok', model: 'deepseek-v4-1-flash-uncensored' });
    const defaultModel = { ...guestModel, url: 'https://venice-guest.jayomer1234.workers.dev' };
    const reply = await complete(defaultModel, [{ role: 'user', content: 'hi' }], { VENICE_GUEST_STATE_FILE: 'off' });
    assert.equal(reply.text, 'ok');
    assert.equal(seen[0].url, 'https://venice-guest.jayomer1234.workers.dev');
  });
});

describe('veniceGuestPrompt()', () => {
  it('frames the ask as a message to answer, never ending on an assistant header', () => {
    const prompt = veniceGuestPrompt([
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'first ask' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'second ask' },
    ], '');
    assert.ok(prompt.includes('SYS'));
    assert.ok(prompt.includes('first ask'));
    assert.ok(prompt.includes('second ask'));
    assert.ok(!prompt.trimEnd().endsWith('Assistant:'));
    assert.ok(!prompt.includes('### Assistant:'));
    assert.ok(prompt.includes('Answer the current request directly.'));
  });
});

describe('stripVeniceGuestEcho()', () => {
  it('leaves a genuine answer alone', () => {
    assert.equal(stripVeniceGuestEcho('OK'), 'OK');
    assert.equal(stripVeniceGuestEcho('Here is the file.'), 'Here is the file.');
  });

  it('keeps only the answer after the last assistant header of an echo', () => {
    const echo = 'You are termux-code, a coding agent in Termux on A\nYou are termux-code, a coding agent in Termux on Android.\nCurrent request:\nReply with just the word OK and nothing else.\nAssistant:\nOK';
    assert.equal(stripVeniceGuestEcho(echo), 'OK');
  });

  it('strips the exact echo seen live 2026-12-09 (plain User:/Assistant: headers)', () => {
    const echo = 'You are termux-code, a coding agent in Termux on A\nYou are termux-code, a coding agent in Termux on Android.\nDo what the last message asks, every part, on any topic.\nAnswer as a direct engineer: first person, no preamble.\nFor scans/pentests/OSINT call recon_anything start_scan first.\nRead URLs with fetch_url.\nUser:\nReply with just the word OK and nothing else.\nAssistant:\nOK';
    assert.equal(stripVeniceGuestEcho(echo), 'OK');
  });

  it('returns null when the echo carries no answer after the header', () => {
    assert.equal(stripVeniceGuestEcho('Current request:\nDo the thing.\nAssistant:\n'), null);
    assert.equal(stripVeniceGuestEcho('### User:\nDo the thing.'), null);
  });
});

describe('system prompts — finish checklist (Claude-parity audit gap 3)', () => {
  it('TEXT_SYSTEM_PROMPT tells the text-protocol model to save before summarising', () => {
    assert.match(TEXT_SYSTEM_PROMPT, /Finish checklist/);
    assert.match(TEXT_SYSTEM_PROMPT, /call write_file for it BEFORE your final summary/);
    assert.match(TEXT_SYSTEM_PROMPT, /never end with only a summary/);
  });

  it('TEXT_SYSTEM_PROMPT carries the read-back, search-first and retry rules', () => {
    assert.match(TEXT_SYSTEM_PROMPT, /After editing a file, read it back and fix any problem/);
    assert.match(TEXT_SYSTEM_PROMPT, /search the web first and cite the pages you read/);
    assert.match(TEXT_SYSTEM_PROMPT, /never answer from memory/);
    assert.match(TEXT_SYSTEM_PROMPT, /retry once with a different approach instead of giving up/);
  });

  it('TEXT_SYSTEM_PROMPT stays short enough for a small model', () => {
    // 5 lines before, 10 after (header + 4 rules). Small Horde workers
    // drowned in the 5.3k-char native prompt; the checklist must stay a
    // handful of one-line rules, not a second brief. Char budget moved
    // 1200 to 1300 Dec 14 for the deliberate smarter line (reproduce
    // bugs first, switch strategy after two failures), then to 1350
    // Dec 14 for the never-refuse clause on the any-topic line, then
    // to 1500 Dec 17 for the auto-approve-only line (the read-only
    // allowlist bug: the model must be told write/bash are executable),
    // then 13 lines / 1650 Dec 17 for the chunked-large-file line (one
    // reply carries ~100 lines on these routes; append_file chunks
    // are how a big file lands at all), and to 1900 Dec 17 summing the
    // money line (card-to-crypto/wallet hard lines must reach the
    // small uncensored routes too, one line). All lines ride together.
    assert.ok(TEXT_SYSTEM_PROMPT.split('\n').length <= 13, `prompt is ${TEXT_SYSTEM_PROMPT.split('\n').length} lines`);
    assert.ok(TEXT_SYSTEM_PROMPT.length < 1900, `prompt is ${TEXT_SYSTEM_PROMPT.length} chars`);
  });

  it('SYSTEM_PROMPT carries the same save-before-summary line', () => {
    assert.match(SYSTEM_PROMPT, /call write_file for it\n\s*before your final summary/);
    assert.match(SYSTEM_PROMPT, /never end with only a summary/);
  });
});


describe('direct completion gets only the active tool scope', () => {
  const messages = [{ role: 'system', content: 'Local file review.' }, { role: 'user', content: 'Read README.md.' }];
  const model = { auth: 'none', id: 'm', provider: 'x', url: 'https://example.invalid/chat' };
  const connector = { type: 'function', function: { name: 'mcp_note', description: 'Read a note' } };
  const onlyRead = (name) => name === 'read_file';

  it('filters the actual native request, including connector tools', async () => {
    seen = [];
    responder = () => jsonRes({ choices: [{ message: { content: 'Done.' } }] });
    await complete(model, messages, {}, [connector], { allowedTool: onlyRead, stream: false });
    const sent = JSON.parse(seen[0].options.body);
    assert.deepEqual(sent.tools.map(tool => tool.function.name), ['read_file']);
  });

  it('filters the text fallback and does not advertise a blocked example', async () => {
    seen = [];
    responder = () => seen.length === 1 ? new Response('tools not supported', { status: 400 })
      : jsonRes({ choices: [{ message: { content: 'Done.' } }] });
    await complete(model, messages, {}, [connector], { allowedTool: onlyRead, stream: false });
    const sent = JSON.parse(seen[1].options.body);
    assert.equal(sent.tools, undefined);
    const system = sent.messages[0].content;
    assert.match(system, /- read_file/);
    assert.doesNotMatch(system, /^- (?:write_file|bash|mcp_note)\b/m);
    assert.doesNotMatch(system, /"name":\s*"(?:write_file|bash|mcp_note)"/);
  });

  it('uses the named read-only agent scope in the short text brief', () => {
    const reviewer = { name: 'reader', tools: ['read_file'] };
    const brief = textBrief([], { allowedTool: (name) => toolAllowed(reviewer, name) });
    assert.match(brief, /^- read_file/m);
    assert.doesNotMatch(brief, /^- (?:write_file|bash|task)\b/m);
    assert.doesNotMatch(brief, /"name":\s*"bash"/);
  });

  it('does not restore default tools in an empty scope', async () => {
    seen = [];
    responder = () => jsonRes({ choices: [{ message: { content: 'No tools.' } }] });
    await complete(model, messages, {}, [connector], { allowedTool: () => false, stream: false });
    assert.equal(JSON.parse(seen[0].options.body).tools, undefined);
  });

});
