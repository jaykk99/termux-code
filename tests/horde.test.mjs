/**
 * Tests for the Horde uncensored route — pickHordeUncensoredModels and the
 * callHorde submit body (uncensored workers only; the route refuses an
 * any-worker job rather than let an aligned worker answer).
 * Run: node --test tests/
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { complete, pickHordeUncensoredModels, clearHordeProbeCache, hordeQueueBudgetMs, hordeResumeBudgetMs, hordeShouldAbandon, hordePollDelayMs, hordeSubmitRateDelayMs, hordePrompt, hordePromptBudgetChars, hordeRequestedMaxTokens, resetHordeOutputCaps, hordeQueueTimeoutError, SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { salvageTruncatedWrite } from '../lib/large-write.mjs';
import { clearHordeWorkerMemory, noteHordeWorkerFailure } from '../lib/models.mjs';

const HORDE_URL = 'https://aihorde.net/api/v2/generate/text/async';
const hordeModel = {
  id: 'any', provider: 'horde', providerLabel: 'AI Horde',
  source: 'direct', free: true, auth: 'horde', url: HORDE_URL,
};

const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
let responder;
let seenSubmit;
let workersResponder = null;
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('/workers?type=text')) {
      return workersResponder ? workersResponder(url, options) : jsonRes([]);
    }
    return responder(url, options);
  };
});
// The worker list is cached for 90s in-process; each test stubs its own feed,
// so the cache is cleared before every one of them (and by hand inside the
// cache test itself, which counts the probes).
beforeEach(() => { clearHordeProbeCache(); clearHordeWorkerMemory(); workersResponder = null; });
after(() => { globalThis.fetch = realFetch; });

describe('Horde prompt budget', () => {
  it('fits the prompt to the worker context, keeps the contract and newest ask, and scopes tools', () => {
    const model = { id: 'small', provider: 'horde' };
    const budget = hordePromptBudgetChars(model);
    assert.ok(budget >= 2000 && budget <= 12_000, `budget=${budget}`);
    const protocol = 'WORKER CONTRACT HEAD\n<tool_call>{"name":"TOOL","arguments":{}}</tool_call>\nWORKER CONTRACT TAIL';
    const huge = Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: `old message ${i} ` + 'x'.repeat(3000) }));
    huge.push({ role: 'user', content: 'FINAL ASK: write src/done.js' });
    const prompt = hordePrompt(huge, protocol, TEXT_SYSTEM_PROMPT, { maxPromptChars: budget });
    assert.ok(prompt.length < 20_000, `prompt length ${prompt.length}`);
    assert.match(prompt, /WORKER CONTRACT HEAD/);
    assert.match(prompt, /WORKER CONTRACT TAIL/);
    assert.match(prompt, /FINAL ASK: write src\/done\.js/);
    assert.ok(!prompt.includes('old message 20 '), 'middle turns were clipped to fit the real context');
    assert.ok(hordePromptBudgetChars({ id: 'unknown-ctx', provider: 'horde' }) <= 12_000);
  });
});

describe('pickHordeUncensoredModels()', () => {
  it('picks all online uncensored workers, including a moving long queue, idle first then warm rung', () => {
    const rows = [
      { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 1, eta: 32 },
      { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 },
      { name: 'google/gemma-4-31b', count: 4, eta: 5 },
      { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 12 },
      // A 91s moving queue is waited on now, not pre-skipped.
      { name: 'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M', count: 1, eta: 91 },
      { name: 'koboldcpp/offline-heretic', count: 0, eta: 0 },
    ];
    assert.deepEqual(pickHordeUncensoredModels(rows), [
      'koboldcpp/L3-8B-Stheno-v3.2-GGUF',
      'koboldcpp/Judas-Uncensored-3.2-1B.Q8',
      'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M',
      'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
    ]);
  });

  it('skips only extreme queues: >25,000 queued or >1,800s eta', () => {
    const rows = [
      { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0, queued: 26000 },
      { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 1900, queued: 5 },
      { name: 'koboldcpp/demigod-goliath-120b', count: 1, eta: 400, queued: 9000 },
      { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 2, eta: 0, queued: 20 },
    ];
    // demigod-goliath-120b removed from the allowlist 2026-12-26 (refused live probe).
    assert.deepEqual(pickHordeUncensoredModels(rows), [
      'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
    ]);
    assert.deepEqual(pickHordeUncensoredModels([
      { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 2000, queued: 30000 },
      { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 0, queued: 25001 },
    ]), []);
  });

  it('trims the padding the live status feed puts on worker names', () => {
    // Observed live: "name":" koboldcpp/gemma-4-31B-it-heretic". Sent back
    // with the space, a models-restricted submit names a worker Horde does
    // not know and is rejected — and there is no any-worker rung to drop to.
    assert.deepEqual(
      pickHordeUncensoredModels([{ name: ' koboldcpp/Gemma-4-E4B-it-Uncensored', count: 1, eta: 0 }]),
      ['koboldcpp/Gemma-4-E4B-it-Uncensored']
    );
  });

  it('picks the Dec 17 marker-less rungs with moving queues, IQ4 sibling probed 2026-12-24 admitted', () => {
    // Verified live 2026-12-17 by refusal probe (direct instructions,
    // no refusal). Without the allowlist entries the guest pick would
    // drop them — none of the names carries a marker. Long moving queues
    // stay usable; an unprobed sibling quant stays out.
    const rows = [
      { name: 'aphrodite/TheDrummer/Skyfall-31B-v4.2', count: 6, eta: 48 },
      { name: 'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M', count: 2, eta: 0 },
      { name: 'koboldcpp/Llama-3-Lumimaid-8B-v0.1', count: 1, eta: 84 },
      { name: 'koboldcpp/L3-Super-Nova-RP-8B', count: 1, eta: 88 },
      { name: 'koboldcpp/demigod-goliath-120b', count: 1, eta: 225 },
      { name: 'koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS', count: 1, eta: 0 },
      { name: 'google/gemma-4-35b', count: 9, eta: 0 },
    ];
    // Audit 502 warm proven large: Skyfall-31B eta48 seats
    // ahead of idle weak 8B Lunaris rungs.
    assert.deepEqual(pickHordeUncensoredModels(rows), [
      'aphrodite/TheDrummer/Skyfall-31B-v4.2',
      'koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M',
      'koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS',
      'koboldcpp/Llama-3-Lumimaid-8B-v0.1',
      'koboldcpp/L3-Super-Nova-RP-8B',
    ], 'demigod removed 2026-12-26 stays out');
  });

  it('returns [] when nothing uncensored is online or input is bad', () => {
    assert.deepEqual(pickHordeUncensoredModels([{ name: 'google/gemma-4-31b', count: 4, eta: 5 }]), []);
    assert.deepEqual(pickHordeUncensoredModels(null), []);
    assert.deepEqual(pickHordeUncensoredModels('nope'), []);
  });

  it('picks the marker-less Qwen4-35B-A3B and Cydonia-24B: allowlisted, verified uncensored live', () => {
    // Same admission rule as the CLI chain (lib/models.mjs): the shared
    // uncensored policy, not a bare marker test. Without the allowlist
    // entries these workers would never reach the guest chain either —
    // their names carry no marker. Any other marker-less name stays out.
    // The guest pick remains fastest-queue first.
    const rows = [
      { name: 'Qwen/Qwen4-35B-A3B', count: 7, eta: 30 },
      { name: 'koboldcpp/Qwen3.5-35B-A3B-heretic-v2', count: 3, eta: 40 },
      { name: 'koboldcpp/Cydonia-24B-v4zg-Q4_K_M', count: 1, eta: 20 },
      { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 1, eta: 10 },
      { name: 'google/gemma-4-35b', count: 9, eta: 0 },
    ];
    // Slice E flagship-first, audit 444 demote: Qwen/Qwen4-35B-A3B
    // (padlock partial FAIL) seats below Cydonia and the E4B depth
    // in the idle bucket. Audit 502 warm proven large: Qwen3.5-35B
    // eta40 seats ahead of idle weak E4B and idle demoted Qwen4,
    // still below idle Cydonia-24B.
    assert.deepEqual(pickHordeUncensoredModels(rows), [
      'koboldcpp/Cydonia-24B-v4zg-Q4_K_M',
      'koboldcpp/Qwen3.5-35B-A3B-heretic-v2',
      'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
      'Qwen/Qwen4-35B-A3B',
    ]);
  });
  it('prefers live generation speed/recent jobs and tries failed workers last this session', () => {
    const rows = [
      { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0, performance: 0, jobs: 0 },
      { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 20, performance: 24, jobs: 4 },
    ];
    assert.deepEqual(pickHordeUncensoredModels(rows), [
      'koboldcpp/Judas-Uncensored-3.2-1B.Q8',
      'koboldcpp/L3-8B-Stheno-v3.2-GGUF',
    ]);
    noteHordeWorkerFailure('koboldcpp/Judas-Uncensored-3.2-1B.Q8', 'empty generation');
    assert.deepEqual(pickHordeUncensoredModels(rows), [
      'koboldcpp/L3-8B-Stheno-v3.2-GGUF',
      'koboldcpp/Judas-Uncensored-3.2-1B.Q8',
    ]);
  });
});

describe('callHorde() via complete()', () => {
  it('asks the worker feed once for several completions', async () => {
    clearHordeProbeCache();
    let probes = 0;
    responder = async (url) => {
      if (url.includes('/status/models')) {
        probes += 1;
        return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      }
      if (url.endsWith('/async')) return jsonRes({ id: 'job1' });
      return jsonRes({ done: true, generations: [{ text: 'hello uncensored' }] });
    };
    await complete(hordeModel, [{ role: 'user', content: 'hi' }], {});
    await complete(hordeModel, [{ role: 'user', content: 'again' }], {});
    assert.equal(probes, 1);
  });

  it('always sends the tool brief, even for a plain question', async () => {
    // Gating the brief on what the prompt looked like meant "search the web
    // for X" went out with no browser/bash tool to call, and the agent
    // answered that it could not search.
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        seenSubmit = JSON.parse(options.body);
        return jsonRes({ id: 'job1' });
      }
      return jsonRes({ done: true, generations: [{ text: '42' }] });
    };
    await complete(hordeModel, [{ role: 'user', content: 'what is 6*7?' }], {});
    assert.match(seenSubmit.prompt, /## Tools/);
    assert.match(seenSubmit.prompt, /- (bash|browser)\(/);
  });

  it('asks again WITH tool definitions when a worker only describes a plan (even with job logging on)', async () => {
    // A stalled Horde completion must retain tool definitions on retry.
    // Dropping them made the agent chat-only at exactly the wrong moment.
    const prompts = [];
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        prompts.push(JSON.parse(options.body).prompt);
        return jsonRes({ id: `job${prompts.length}` });
      }
      const text = url.includes('job2') ? '<tool_call>{"name":"list_dir","args":{"path":"."}}</tool_call>' : "I'll write the script and save it to your home directory.";
      return jsonRes({ done: true, generations: [{ text }] });
    };
    const jobs = [];
    const reply = await complete(hordeModel, [{ role: 'user', content: 'write a zip cracker' }], {}, [], {
      onJobId: (id) => jobs.push(id),
    });
    assert.equal(prompts.length, 2);
    assert.match(prompts[0], /## Tools/);
    assert.match(prompts[1], /## Tools/);
    assert.match(prompts[1], /performed no action/);
    assert.equal(reply.toolCalls[0]?.name, 'list_dir');
  });

  it('keeps the tool brief when the prompt names a file to work on', async () => {
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        seenSubmit = JSON.parse(options.body);
        return jsonRes({ id: 'job1' });
      }
      return jsonRes({ done: true, generations: [{ text: 'ok' }] });
    };
    await complete(hordeModel, [{ role: 'user', content: 'read package.json and list its scripts' }], {});
    assert.match(seenSubmit.prompt, /## Tools/);
  });

  it('restricts the job to the worker picked from /models', async () => {
    responder = async (url, options) => {
      if (url.includes('/status/models')) {
        return jsonRes([
          { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 },
          { name: 'koboldcpp/L3-70B-Rocinante', count: 1, eta: 5 },
        ]);
      }
      if (url.endsWith('/async')) {
        seenSubmit = JSON.parse(options.body);
        return jsonRes({ id: 'job1' });
      }
      return jsonRes({ done: true, generations: [{ text: 'ok' }] });
    };
    await complete({ ...hordeModel, id: 'koboldcpp/L3-70B-Rocinante' }, [{ role: 'user', content: 'explain zip files' }], {});
    assert.deepEqual(seenSubmit.models, ['koboldcpp/L3-70B-Rocinante']);
  });

  it('falls back to the whole uncensored set when a pinned worker went offline', async () => {
    responder = async (url, options) => {
      if (url.includes('/status/models')) {
        return jsonRes([
          { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 },
          { name: 'koboldcpp/L3-70B-Rocinante', count: 1, eta: 5 },
        ]);
      }
      if (url.endsWith('/async')) {
        seenSubmit = JSON.parse(options.body);
        return jsonRes({ id: 'job1' });
      }
      return jsonRes({ done: true, generations: [{ text: 'ok' }] });
    };
    await complete({ ...hordeModel, id: 'koboldcpp/Gone-Uncensored-9B' }, [{ role: 'user', content: 'explain zip files' }], {});
    // flagship-first inside the idle bucket: 70B ahead of 8B
    assert.deepEqual(seenSubmit.models, ['koboldcpp/L3-70B-Rocinante', 'koboldcpp/L3-8B-Stheno-v3.2-GGUF']);
  });

  it('requests the uncensored workers in the submit body', async () => {
    responder = async (url, options) => {
      if (url.includes('/status/models')) {
        return jsonRes([
          { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 },
          { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 12 },
          { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 1, eta: 32 },
          { name: 'google/gemma-4-31b', count: 4, eta: 5 },
        ]);
      }
      if (url.endsWith('/async')) {
        seenSubmit = JSON.parse(options.body);
        return jsonRes({ id: 'job1' });
      }
      return jsonRes({ done: true, generations: [{ text: 'hello uncensored' }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'say hi' }], {});
    assert.deepEqual(seenSubmit.models, [
      'koboldcpp/L3-8B-Stheno-v3.2-GGUF',
      'koboldcpp/Judas-Uncensored-3.2-1B.Q8',
      'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
    ]);
    assert.equal(reply.text, 'hello uncensored');
  });

  for (const [reason, probe, expected] of [
    ['network failure', () => { throw new Error('status down'); }, /worker status unavailable/],
    ['HTTP error', () => ({ ok: false, status: 503 }), /worker status unavailable/],
    ['malformed JSON', () => ({ ok: true, json: async () => { throw new Error('invalid JSON'); } }), /worker status unavailable/],
    ['unexpected payload', () => jsonRes({ error: 'bad response' }), /worker status unavailable/],
    ['empty worker list', () => jsonRes([]), /no uncensored workers online/],
    ['all workers queued too long', () => jsonRes([
      { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 1900, queued: 26000 },
      { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 0, queued: 25001 },
    ]), /no uncensored workers online \(refusing/],
  ]) {
    it(`reports ${reason} without submitting a job`, async () => {
      const requests = [];
      responder = async (url) => {
        requests.push(url);
        return probe();
      };
      await assert.rejects(() => complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}), expected);
      assert.equal(requests.length, 1);
      assert.match(requests[0], /\/status\/models/);
    });
  }

  const errRes = (status, body) => ({
    ok: false,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => (typeof body === 'string' ? {} : body),
  });

  it('shrinks once on KudosUpfront, keeps the model restriction, then surfaces (403)', async () => {
    const submits = [];
    responder = async (url, options) => {
      if (url.includes('/status/models')) {
        return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      }
      if (url.endsWith('/async')) {
        submits.push(JSON.parse(options.body));
        return errRes(403, { message: 'This request requires upfront kudos', rc: 'KudosUpfront' });
      }
      throw new Error('poll must not happen after a failed submit');
    };
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}),
      /Horde 403 \(KudosUpfront\): This request requires upfront kudos/,
    );
    // One shrink-and-resubmit at the anonymous cap, never unrestricted.
    assert.equal(submits.length, 2);
    assert.equal(submits[0].params.max_length, 1024);
    assert.equal(submits[1].params.max_length, 512);
    assert.deepEqual(submits[0].models, ['koboldcpp/L3-8B-Stheno-v3.2-GGUF']);
    assert.deepEqual(submits[1].models, ['koboldcpp/L3-8B-Stheno-v3.2-GGUF']);
  });

  it('sends the worker declared max_length (1200) instead of the tuned 512 and keeps context inside the worker cap', async () => {
    resetHordeOutputCaps();
    const glm = {
      ...hordeModel,
      id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
    };
    let submitted = null;
    workersResponder = async () => jsonRes([{
      name: 'Idunno', online: true, models: [glm.id],
      max_length: 1200, max_context_length: 20480,
    }]);
    responder = async (url, options) => {
      if (url.includes('/status/models')) {
        return jsonRes([{ name: glm.id, count: 1, eta: 0 }]);
      }
      if (url.endsWith('/async')) {
        submitted = JSON.parse(options.body);
        return jsonRes({ id: 'job-glm' });
      }
      return jsonRes({ done: true, generations: [{ text: 'hello 1200 cap', finish_reason: 'stop' }] });
    };
    const reply = await complete(glm, [{ role: 'user', content: 'say hi' }], {}, [], { maxTokens: 8192 });
    assert.equal(submitted.params.max_length, 1200);
    assert.ok(submitted.params.max_context_length >= 4096 && submitted.params.max_context_length <= 20480);
    assert.equal(reply.maxTokensSent, 1200);
    assert.equal(hordeRequestedMaxTokens({ maxTokens: 8192 }, glm.id) >= 1200, true);
    resetHordeOutputCaps();
  });

  it('marks an unclosed Horde tool call truncated even when the status has no finish_reason', async () => {
    let submits = 0;
    const partial = '<tool_call>\n{"name":"write_file","arguments":{"path":"hookwatch/server.mjs","content":"export const x = 1;\\n';
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) { submits += 1; return jsonRes({ id: 'job-cut-noflag' }); }
      if (url.includes('/status/job-cut-noflag')) return jsonRes({ done: true, generations: [{ text: partial }] });
      return jsonRes({});
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'write server.mjs' }], {});
    assert.equal(submits, 1, 'a cut-off reply must not restart the job');
    assert.equal(reply.truncated, true);
    assert.deepEqual(reply.toolCalls, []);
    assert.match(reply.assistantMessage.content, /write_file/);
  });

  it('returns a cut-off partial tool call instead of resubmitting, so the same file continues with append_file', async () => {
    let submits = 0;
    const partial = '<tool_call>{"name":"write_file","arguments":{"path":"hookwatch/server.mjs","content":"export function createServer() {\\n  return { ok: true };\\n';
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submits += 1;
        return jsonRes({ id: 'job-cut' });
      }
      if (url.includes('/status/job-cut')) {
        return jsonRes({ done: true, generations: [{ text: partial, finish_reason: 'length' }] });
      }
      return jsonRes({});
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'write server.mjs' }], {});
    assert.equal(submits, 1, 'a cut-off reply must not restart the job');
    assert.equal(reply.truncated, true);
    assert.deepEqual(reply.toolCalls, []);
    assert.match(reply.assistantMessage.content, /write_file/);
    const salvaged = salvageTruncatedWrite(reply.assistantMessage.content);
    assert.equal(salvaged.path, 'hookwatch/server.mjs');
    assert.match(salvaged.content, /export function createServer/);
  });

  it('honours the cap named by a KudosUpfront error instead of forcing 512', async () => {
    resetHordeOutputCaps();
    const glm = { ...hordeModel, id: 'koboldcpp/Kudos-Named-Cap-31B' };
    const submits = [];
    let n = 0;
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        const body = JSON.parse(options.body);
        submits.push(body);
        n += 1;
        if (n === 1) return errRes(403, { message: 'This request requires upfront kudos; workers serve up to 768 tokens', rc: 'KudosUpfront' });
        return jsonRes({ id: 'job-kudos' });
      }
      return jsonRes({ done: true, generations: [{ text: 'ok', finish_reason: 'stop' }] });
    };
    const reply = await complete(glm, [{ role: 'user', content: 'say hi' }], {}, [], { maxTokens: 8192 });
    assert.equal(submits.length, 2);
    assert.ok(submits[0].params.max_length > 512, `first request asks large (${submits[0].params.max_length})`);
    assert.equal(submits[1].params.max_length, 768);
    assert.equal(reply.maxTokensSent, 768);
    resetHordeOutputCaps();
  });

  it('surfaces Horde\'s own rc and message when every submit rung fails', async () => {
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return errRes(403, { message: 'This request requires upfront kudos', rc: 'KudosUpfront' });
      throw new Error('poll must not happen after a failed submit');
    };
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}),
      (err) => {
        assert.match(err.message, /Horde 403 \(KudosUpfront\): This request requires upfront kudos/);
        assert.equal(err.status, 403);
        assert.equal(err.rc, 'KudosUpfront');
        return true;
      },
    );
  });

  it('retries as anonymous when a configured API key is rejected', async () => {
    const submitKeys = [];
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submitKeys.push(options.headers.apikey);
        if (options.headers.apikey !== '0000000000') {
          return errRes(401, { message: 'No user matching sent API Key.', rc: 'InvalidAPIKey' });
        }
        return jsonRes({ id: 'job4' });
      }
      return jsonRes({ done: true, generations: [{ text: 'hello anonymous' }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'say hi' }], { AIHORDE_API_KEY: 'stale-key-value' });
    assert.deepEqual(submitKeys, ['stale-key-value', '0000000000']);
    assert.equal(reply.text, 'hello anonymous');
  });


  it('does not switch identities after an account restriction or ambiguous submit error', async () => {
    for (const failure of [errRes(403, { message:'Account restricted', rc:'AccountRestricted' }), new Error('connection lost after submission')]) {
      clearHordeProbeCache();
      const submitKeys = [];
      responder = async (url, options) => {
        if (url.includes('/status/models')) return jsonRes([{ name:'koboldcpp/L3-8B-Stheno-v3.2-GGUF',count:1,eta:0 }]);
        if (url.endsWith('/async')) {
          submitKeys.push(options.headers.apikey);
          if (failure instanceof Error) throw failure;
          return failure;
        }
        throw Error('unexpected poll');
      };
      await assert.rejects(() => complete(hordeModel,[{role:'user',content:'hello'}],{AIHORDE_API_KEY:'configured-key'}));
      assert.deepEqual(submitKeys,['configured-key']);
    }
  });

  it('retains a quota rejection from the worker-status probe without submitting a job', async () => {
    const model = {...hordeModel,url:'https://quota-probe.example/api/v2/generate/text/async'};
    const calls = [];
    responder = async (url) => {
      calls.push(url);
      return {...errRes(429, {message:'Too many requests'}),headers:new Headers({'Retry-After':'60'})};
    };
    await assert.rejects(() => complete(model,[{role:'user',content:'hello'}],{}),err=>err.status===429);
    assert.equal(calls.length,1);
    assert.match(calls[0],/status\/models/);
  });

  it('does not retry a quota-rejected submission using a different identity', async () => {
    const model = {...hordeModel,url:'https://quota-submit.example/api/v2/generate/text/async'};
    const submits = [];
    responder = async (url,options) => {
      if(url.includes('/status/models')) return jsonRes([{name:'koboldcpp/L3-8B-Stheno-v3.2-GGUF',count:1,eta:0}]);
      submits.push(options.headers.apikey);
      return {...errRes(429,{message:'Too many requests'}),headers:new Headers({'Retry-After':'60'})};
    };
    await assert.rejects(() => complete(model,[{role:'user',content:'hello'}],{AIHORDE_API_KEY:'configured-key'}),err=>err.status===429);
    assert.deepEqual(submits,['configured-key']);
  });

  it('waits and retries the short 2-per-second submit rate limit with the same key and worker restriction', async () => {
    const model = {...hordeModel,url:'https://rate-submit.example/api/v2/generate/text/async'};
    const submits = [];
    let polls = 0;
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submits.push({ key: options.headers.apikey, body: JSON.parse(options.body) });
        if (submits.length === 1) return errRes(429, { message: '2 per 1 second' });
        return jsonRes({ id: 'job-after-wait' });
      }
      polls += 1;
      return jsonRes({ done: true, generations: [{ text: 'rate waited answer' }] });
    };
    const reply = await complete(model, [{ role: 'user', content: 'hello' }], {}, [], { effort: 'balanced', hordeQueueBudgetMs: 90_000 });
    assert.equal(reply.text, 'rate waited answer');
    assert.equal(submits.length, 2);
    assert.equal(submits[0].key, '0000000000');
    assert.equal(submits[1].key, '0000000000', 'same identity, no rotation');
    assert.deepEqual(submits[1].body.models, submits[0].body.models, 'same worker restriction');
    assert.equal(polls, 1);
  });

  it('computes Horde submit rate-limit waits without waiting out a long quota park', () => {
    assert.equal(hordeSubmitRateDelayMs({ status: 429, message: 'Horde 429: 2 per 1 second' }), 1_000);
    assert.equal(hordeSubmitRateDelayMs({ status: 429, message: 'Horde 429: Too many requests' }), 1_200);
    assert.equal(hordeSubmitRateDelayMs({ status: 429, message: 'Too many requests', retryAfterMs: 60_000 }), null);
    assert.equal(hordeSubmitRateDelayMs({ status: 400, message: '2 per 1 second' }), null);
  });

  it('fails fast on a faulted job instead of polling until the deadline', async () => {
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job5' });
      return jsonRes({ done: false, faulted: true, generations: [] });
    };
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}),
      /Horde: job faulted in the queue/,
    );
  });

  it('resubmits once when a job finishes with an empty generation', async () => {
    const submits = [];
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submits.push(JSON.parse(options.body));
        return jsonRes({ id: submits.length === 1 ? 'job-empty' : 'job-good' });
      }
      if (url.includes('/status/job-empty')) return jsonRes({ done: true, generations: [{ text: '   ' }] });
      return jsonRes({ done: true, generations: [{ text: 'second try answered' }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'say hi' }], {});
    assert.equal(submits.length, 2);
    assert.equal(reply.text, 'second try answered');
  });

  it('sends a short task-focused prompt, not the full Termux brief', async () => {
    // Live 2026-11-22: with the 5.3k-char prompt (Termux notes + full tool
    // descriptions) a worker answered about the browser paragraph instead of
    // the request. The brief keeps the ask salient.
    let submitted = null;
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submitted = JSON.parse(options.body).prompt;
        return jsonRes({ id: 'job-brief' });
      }
      return jsonRes({ done: true, generations: [{ text: 'ok' }] });
    };
    await complete(
      hordeModel,
      [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: 'Run node -e "console.log(6*7)"' },
      ],
      {},
    );
    assert.match(submitted, /console\.log\(6\*7\)/);
    assert.match(submitted, /<tool_call>/);
    assert.match(submitted, /- bash\(command,timeout_s\?,secrets\?\)/);
    // The format rule rides with the protocol, before the ask, so the last
    // thing the model reads is the request itself — with the rule last, a
    // worker answered the rule ("Understood. I will adhere to the new
    // format…", live 2026-11-23) instead of running the command.
    assert.match(submitted, /If a tool is needed, respond with <tool_call>/);
    assert.ok(submitted.indexOf('If a tool is needed') < submitted.indexOf('console.log'));
    assert.ok(submitted.endsWith('### Assistant:\n'));
    assert.doesNotMatch(submitted, /Chromium|Composio|pkg install|Android phone\.\n\nEnvironment/);
    // The brief is generated from TOOL_SCHEMA, so its budget moves with the
    // tool list (one line per tool): the guard is that the brief stays a
    // couple of screens of signatures, not the 5.3k wall that drowned the ask.
    // The 4-line finish checklist (save before summary, read back, search
    // first, retry differently) rides in the brief deliberately: it is what
    // makes small text-protocol models finish instead of ending on prose.
    // The no-simulation line rides there too (Dec 12: the model made
    // everything simulated instead of doing real scripts), so the budget
    // moved from 2200 to 2400 for that one deliberate line. The
    // research-first line joined it the same day (guessing instead of
    // searching was the cause behind the simulation), moving the
    // budget from 2400 to 2650 for that one deliberate line. The
    // smarter line (reproduce bugs first, switch strategy after two
    // failures) joined Dec 14, moving it from 2650 to 2750. The
    // phone_control tool line joined Dec 16 (see/tap other apps is a
    // headline capability the model must know exists), 2750 to 2900.
    // Batch-independent-calls example joined Dec 16 (one tool then
    // wait multiplied queue round trips), 2900 to 3050. Auto-approve-
    // only line joined Dec 17 (read-only allowlist bug), 3050 to 3250,
    // and the append_file signature + one-line chunk rule joined the
    // same day (big files truncated at ~100 lines without them),
    // 3250 to 3400. Money line + money tool signature also joined
    // Dec 17 (card-to-crypto and wallet hard lines must reach the
    // small uncensored routes, and the tool must be callable from the
    // text protocol), 3400 to 3800; the secrets signature plus the
    // secrets? arg on bash/run_tests joined the same day (secrets are
    // used by name, values never reach the model), summing both
    // additions: 3800 to 3850.
    assert.match(submitted, /Real work only/);
    assert.match(submitted, /Research first on complex/);
    assert.match(submitted, /Money: live price/);
    assert.match(submitted, /- money\(action/);
    // 4000 -> 4100 for find_symbol and find_references in the generated brief (round 19).
    assert.ok(submitted.length < 4100, `prompt is ${submitted.length} chars`);
  });

  it('resubmits once when a cold worker replays the prompt instead of answering', async () => {
    // Live 2026-11-22: a worker returned the prompt's own tail as its
    // "generation", which used to be handed to the user as the reply.
    const submits = [];
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submits.push(JSON.parse(options.body));
        return jsonRes({ id: submits.length === 1 ? 'job-echo' : 'job-good' });
      }
      if (url.includes('/status/job-echo')) {
        return jsonRes({ done: true, generations: [{ text: submits[0].prompt.slice(0, 400) }] });
      }
      return jsonRes({ done: true, generations: [{ text: 'second try answered' }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'say hi' }], {});
    assert.equal(submits.length, 2);
    assert.equal(reply.text, 'second try answered');
  });

  it('fails after the resubmit also replays the prompt instead of looping', async () => {
    let submits = 0;
    let lastPrompt = '';
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submits += 1;
        lastPrompt = JSON.parse(options.body).prompt;
        return jsonRes({ id: `job-echo-${submits}` });
      }
      return jsonRes({ done: true, generations: [{ text: lastPrompt.slice(0, 300) }] });
    };
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}),
      /Horde: job finished by replaying the prompt instead of answering/,
    );
    assert.equal(submits, 2);
  });

  it('retries an empty generation once on the same worker, then moves to the next eligible worker at once', async () => {
    const A = 'koboldcpp/L3-8B-Stheno-v3.2-GGUF';
    const B = 'koboldcpp/Judas-Uncensored-3.2-1B.Q8';
    const submits = [];
    const statuses = [];
    responder = async (url, options) => {
      if (url.includes('/status/models')) {
        return jsonRes([
          { name: A, count: 1, eta: 0, performance: 18, jobs: 4 },
          { name: B, count: 1, eta: 0, performance: 5, jobs: 1 },
        ]);
      }
      if (url.endsWith('/async')) {
        submits.push(JSON.parse(options.body));
        return jsonRes({ id: `job-switch-${submits.length}` });
      }
      if (url.includes('job-switch-1') || url.includes('job-switch-2')) {
        return jsonRes({ done: true, generations: [{ text: '', worker_name: 'ShizukaniMini', model: A }] });
      }
      return jsonRes({ done: true, generations: [{ text: 'second worker answered', worker_name: 'OperatorB', model: B }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}, [], {
      onProviderStatus: (info) => statuses.push(info),
    });
    assert.equal(reply.text, 'second worker answered');
    assert.equal(reply.hordeWorker, B);
    assert.deepEqual(submits.map((s) => s.models), [[A, B], [A], [B]]);
    assert.ok(statuses.some((s) => s.status === 'resubmit' && /empty/.test(s.reason || '')));
    const sw = statuses.find((s) => s.status === 'worker-switch');
    assert.ok(sw, 'worker switch is narrated');
    assert.equal(sw.worker, A);
    assert.equal(sw.nextWorker, B);
    assert.match(sw.reason || '', /empty/);
    // A worker that failed twice this session is marked bad and skipped on
    // the next pick; the healthy worker stays.
    assert.deepEqual(pickHordeUncensoredModels([
      { name: A, count: 1, eta: 0, performance: 18, jobs: 4 },
      { name: B, count: 1, eta: 0, performance: 5, jobs: 1 },
    ]), [B]);
  });

  it('treats a truncated generation as a worker failure too', async () => {
    const A = 'koboldcpp/L3-8B-Stheno-v3.2-GGUF';
    const B = 'koboldcpp/Judas-Uncensored-3.2-1B.Q8';
    const submits = [];
    responder = async (url, options) => {
      if (url.includes('/status/models')) {
        return jsonRes([
          { name: A, count: 1, eta: 0, performance: 18, jobs: 4 },
          { name: B, count: 1, eta: 0, performance: 5, jobs: 1 },
        ]);
      }
      if (url.endsWith('/async')) {
        submits.push(JSON.parse(options.body));
        return jsonRes({ id: `job-trunc-${submits.length}` });
      }
      if (url.includes('job-trunc-1') || url.includes('job-trunc-2')) {
        return jsonRes({ done: true, generations: [{ text: 'half an answer cut off', worker_name: A, finish_reason: 'length' }] });
      }
      return jsonRes({ done: true, generations: [{ text: 'full answer from B', worker_name: B }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'say hi' }], {});
    assert.equal(reply.text, 'full answer from B');
    assert.equal(reply.hordeWorker, B);
    assert.deepEqual(submits.map((s) => s.models), [[A, B], [A], [B]]);
  });

  it('salvages a long truncated generation as a partial reply, not zero', async () => {
    const long = Array.from({ length: 8 }, (_, i) => `Scene beat ${i}: the warehouse door rolled shut, crate ${i} scraped the concrete, and the argument about the missing payment started again in the cold air near bay ${i}.`).join(' ');
    responder = async (url) => {
      if (url.includes('/status/models')) {
        return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      }
      if (url.endsWith('/async')) return jsonRes({ id: 'job-trunc-long' });
      return jsonRes({ done: true, generations: [{ text: long, worker_name: 'W', finish_reason: 'length' }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'write the scene' }], {});
    assert.equal(reply.text, long);
    assert.equal(reply.truncated, true);
  });

  it('fails after the resubmit also finishes empty instead of looping', async () => {
    let submits = 0;
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submits += 1;
        return jsonRes({ id: `job-empty-${submits}` });
      }
      return jsonRes({ done: true, generations: [{ text: '' }] });
    };
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}),
      /Horde: job finished with an empty generation/,
    );
    assert.equal(submits, 2);
  });

  it('gives Horde a 55s queue budget separate from transport timeouts', () => {
    assert.equal(hordeQueueBudgetMs('fast'), 55_000);
    assert.equal(hordeQueueBudgetMs('balanced'), 55_000);
    assert.equal(hordeQueueBudgetMs('deep'), 55_000);
    assert.equal(hordePollDelayMs({ poll: 0 }), 2_000);
    assert.ok(hordePollDelayMs({ poll: 2 }) > hordePollDelayMs({ poll: 1 }));
    for (let i = 0; i < 40; i++) assert.ok(hordePollDelayMs({ poll: i }) <= 15_000);
  });

  it('keeps the Horde queue budget at the 55s keyless cap even for a long explicit route timeout', () => {
    assert.equal(hordeQueueBudgetMs('fast', { firstTokenMs: 300_000, providerWaitMs: 300_000 }), 55_000);
    assert.equal(hordeQueueBudgetMs('balanced', { firstTokenMs: 600_000, providerWaitMs: 300_000 }), 55_000);
    assert.equal(hordeQueueBudgetMs('fast', { firstTokenMs: 180_000, providerWaitMs: 300_000 }), 55_000);
    assert.equal(hordeQueueBudgetMs('fast', { firstTokenMs: 300_000, providerWaitMs: 30_000 }), 30_000);
    assert.equal(hordeResumeBudgetMs({ firstTokenMs: 300_000, providerWaitMs: 300_000 }), 55_000);
    assert.equal(hordeResumeBudgetMs(), 55_000);
  });

  it('does not abandon a queued job whose Horde ETA still fits the remaining budget', () => {
    assert.equal(hordeShouldAbandon({ waitSeconds: 213, remainingMs: 300_000 }), false, '300s route timeout waits for a 213s ETA');
    assert.equal(hordeShouldAbandon({ waitSeconds: 99, remainingMs: 122_000 }), false, '99s ETA fits 122s left (old 30s grace abandoned it)');
    assert.equal(hordeShouldAbandon({ waitSeconds: 120, remainingMs: 122_000 }), true, 'ETA plus grace past remaining abandons');
    assert.equal(hordeShouldAbandon({ waitSeconds: 264, remainingMs: 90_000 }), true);
    assert.equal(hordeShouldAbandon({ waitSeconds: 264, remainingMs: 90_000, moving: true }), false, 'a moving queue is waited on inside the budget');
    assert.equal(hordeShouldAbandon({ processing: true, waitSeconds: 500, remainingMs: 1_000 }), false, 'a generating job is never dropped');
    assert.equal(hordeShouldAbandon({ isPossible: false, processing: false, remainingMs: 90_000 }), true);
  });

  it('queue timeout text reports the real total wait and the configured budget', () => {
    const err = hordeQueueTimeoutError('job-long', 89_812, 55_000);
    assert.match(err.message, /job_id=job-long/);
    assert.match(err.message, /after 89\.8s \(queue budget 55s per job\)/);
    assert.equal(err.elapsedMs, 89_812);
    assert.equal(err.queueBudgetMs, 55_000);
    assert.equal(err.queueTimeout, true);
  });

  it('attaches the submitted job id to a queue timeout', async () => {
    let submits = 0;
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) {
        submits += 1;
        return jsonRes({ id: 'job-timeout-1' });
      }
      return jsonRes({ done: false });
    };
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], { effort: 'fast', hordeQueueBudgetMs: 10 }),
      (err) => err.queueTimeout === true && err.hordeJobId === 'job-timeout-1' && err.retryable === false && /job_id=job-timeout-1/.test(err.message) && /after [0-9.]+s/.test(err.message) && /queue budget [0-9.]+s per job/.test(err.message) && Number.isFinite(err.elapsedSeconds),
    );
    assert.equal(submits, 1, 'one submit, no resubmit on a queue timeout');
  });

  it('abandons a static queued job early when wait_time exceeds the budget, keeping its job id', async () => {
    // A queue proven static for two polls is abandoned even when the
    // snapshot wait_time cannot fit; a moving queue (next test) waits.
    let polls = 0;
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job-stuck' });
      polls += 1;
      return jsonRes({ done: false, faulted: false, wait_time: 264, queue_position: 8, processing: 0, is_possible: true });
    };
    const started = Date.now();
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], { effort: 'balanced', hordeQueueBudgetMs: 90_000 }),
      (err) => err.queueTimeout === true && err.hordeJobId === 'job-stuck',
    );
    assert.equal(polls, 3, 'two static samples prove the queue is not moving');
    assert.ok(Date.now() - started < 20_000, 'abandoned in seconds, not after the 90s budget');
  });

  it('keeps waiting when the queue is moving even if snapshot wait_time exceeds the budget', async () => {
    let polls = 0;
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job-moving' });
      polls += 1;
      if (polls === 1) return jsonRes({ done: false, faulted: false, wait_time: 500, queue_position: 10, processing: 0, is_possible: true });
      if (polls === 2) return jsonRes({ done: false, faulted: false, wait_time: 300, queue_position: 5, processing: 0, is_possible: true });
      return jsonRes({ done: true, generations: [{ text: 'moving queue answer' }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], { effort: 'balanced', hordeQueueBudgetMs: 10_000 });
    assert.equal(reply.text, 'moving queue answer');
    assert.equal(polls, 3);
  });

  it('keeps the queued job on queue timeout instead of resubmitting to another worker', async () => {
    const submits = [];
    let polls = 0;
    responder = async (url, options) => {
      if (url.includes('/status/models')) return jsonRes([
        { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 },
        { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 12 },
      ]);
      if (url.endsWith('/async')) {
        submits.push(JSON.parse(options.body));
        return jsonRes({ id: `job-${submits.length}` });
      }
      polls += 1;
      return jsonRes({ done: false, faulted: false, wait_time: 0, queue_position: 0, processing: 0, is_possible: false });
    };
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], { effort: 'balanced', hordeQueueBudgetMs: 90_000 }),
      (err) => err.queueTimeout === true && err.hordeJobId === 'job-1',
    );
    assert.equal(submits.length, 1, 'round17: one submit; the timeout keeps the original job for resume');
    assert.equal(polls, 1);
  });

  it('never abandons a job a worker is already processing, whatever wait_time says', async () => {
    let polls = 0;
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job-working' });
      polls += 1;
      if (polls === 1) return jsonRes({ done: false, faulted: false, wait_time: 999, queue_position: 0, processing: 1, is_possible: true });
      return jsonRes({ done: true, generations: [{ text: 'worked answer' }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], { effort: 'balanced', hordeQueueBudgetMs: 90_000 });
    assert.equal(reply.text, 'worked answer');
    assert.equal(polls, 2);
  });

  it('abandons at once when Horde says the job is not possible', async () => {
    let polls = 0;
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job-impossible' });
      polls += 1;
      return jsonRes({ done: false, faulted: false, wait_time: 0, queue_position: 0, processing: 0, is_possible: false });
    };
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], { effort: 'balanced', hordeQueueBudgetMs: 90_000 }),
      (err) => err.queueTimeout === true && err.hordeJobId === 'job-impossible',
    );
    assert.equal(polls, 1);
  });

  it('resumes polling the same job id instead of submitting a fresh job', async () => {
    let submits = 0;
    let probes = 0;
    const polls = [];
    responder = async (url) => {
      if (url.includes('/status/models')) {
        probes += 1;
        return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      }
      if (url.endsWith('/async')) {
        submits += 1;
        return jsonRes({ id: 'job-new' });
      }
      polls.push(url);
      return jsonRes({ done: true, generations: [{ text: 'resumed answer' }] });
    };
    const reply = await complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], { resumeHordeJobId: 'job-keep' });
    assert.equal(reply.text, 'resumed answer');
    assert.equal(submits, 0, 'no fresh submit on a resume — the job keeps its queue position');
    assert.equal(probes, 0, 'no worker-feed probe on a resume');
    assert.equal(polls.length, 1);
    assert.ok(polls[0].includes('/status/job-keep'), 'the same job id is polled');
  });

  it('reports queue state for narration, without the job id', async () => {
    let polls = 0;
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job-narrated' });
      polls += 1;
      if (polls === 1) return jsonRes({ done: false, faulted: false, wait_time: 40, queue_position: 4, processing: 0, is_possible: true });
      if (polls === 2) return jsonRes({ done: false, faulted: false, wait_time: 5, queue_position: 0, processing: 1, is_possible: true });
      return jsonRes({ done: true, generations: [{ text: 'narrated answer' }] });
    };
    const statuses = [];
    const reply = await complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], {
      effort: 'balanced',
      hordeQueueBudgetMs: 90_000,
      onProviderStatus: (info) => statuses.push(info),
    });
    assert.equal(reply.text, 'narrated answer');
    assert.ok(statuses.some((s) => s.status === 'checking-workers'));
    assert.ok(statuses.some((s) => s.status === 'submitted'));
    const queued = statuses.find((s) => s.status === 'queued');
    assert.equal(queued.queuePosition, 4);
    assert.equal(queued.waitSeconds, 40);
    assert.equal(queued.earlyAbandon, false);
    assert.ok(statuses.some((s) => s.status === 'processing' && s.processing === true));
    assert.ok(!JSON.stringify(statuses).includes('job-narrated'), 'job id never reaches narration');
  });

  it('reports early abandon with the queue facts that caused it', async () => {
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job-stuck-narrated' });
      return jsonRes({ done: false, faulted: false, wait_time: 264, queue_position: 8, processing: 0, is_possible: true });
    };
    const statuses = [];
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], {
        effort: 'balanced',
        hordeQueueBudgetMs: 90_000,
        onProviderStatus: (info) => statuses.push(info),
      }),
      (err) => err.queueTimeout === true,
    );
    const abandoned = statuses.find((s) => s.earlyAbandon === true);
    assert.ok(abandoned, 'early abandon reported');
    assert.equal(abandoned.queuePosition, 8);
    assert.equal(abandoned.waitSeconds, 264);
    assert.ok(!JSON.stringify(statuses).includes('job-stuck-narrated'));
  });

  it('reports resuming before polling a kept job', async () => {
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job-new' });
      return jsonRes({ done: true, generations: [{ text: 'resumed narrated' }] });
    };
    const statuses = [];
    const reply = await complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], {
      resumeHordeJobId: 'job-keep-narrated',
      onProviderStatus: (info) => statuses.push(info),
    });
    assert.equal(reply.text, 'resumed narrated');
    assert.ok(statuses.some((s) => s.status === 'resuming'));
    assert.ok(!JSON.stringify(statuses).includes('job-keep-narrated'));
  });

  it('delivers the job handle on the diagnostics callback without narrating it', async () => {
    responder = async (url) => {
      if (url.includes('/status/models')) return jsonRes([{ name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 }]);
      if (url.endsWith('/async')) return jsonRes({ id: 'job-diagnostic-1' });
      return jsonRes({ done: true, generations: [{ text: 'diagnostic answer' }] });
    };
    const statuses = [];
    const jobs = [];
    const reply = await complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], {
      effort: 'balanced',
      hordeQueueBudgetMs: 90_000,
      onProviderStatus: (info) => statuses.push(info),
      onHordeJob: (info) => jobs.push(info),
    });
    assert.equal(reply.text, 'diagnostic answer');
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].jobId, 'job-diagnostic-1');
    assert.equal(jobs[0].provider, 'horde');
    assert.equal(jobs[0].modelId, hordeModel.id);
    assert.equal(jobs[0].status, 'submitted');
    assert.ok(!JSON.stringify(statuses).includes('job-diagnostic-1'), 'job id never reaches narration');
  });
});

it('both compact provider requests preserve the appropriate check for each benchmark case', async () => {
  const { readFile } = await import('node:fs/promises');
  const { withReasoningNote } = await import('../lib/reasoning.mjs');
  const catalog = JSON.parse(await readFile(new URL('../benchmarks/prompt-catalog.json', import.meta.url), 'utf8'));
  const markers = ['PID', 'actual names', 'two users', 'monthly filenames', 'regression assertion',
    'recorded frames', 'edited timeline', 'sustained low health', 'stdio configuration', 'answers already in the brief'];
  const hf = { provider:'hf', id:'fixture', auth:'hf', url:'https://fixture.invalid' };
  let wire;
  responder = async (url, options) => {
    if (url.includes('/status/models')) return jsonRes([{name:'koboldcpp/L3-8B-Stheno-v3.2-GGUF',count:1}]);
    if (url.endsWith('/async')) {
      wire = JSON.parse(options.body).prompt;
      return jsonRes({id:'fixture'});
    }
    if (options?.method === 'POST') {
      wire = JSON.parse(options.body).inputs;
      return jsonRes([{generated_text:'ok'}]);
    }
    return jsonRes({done:true,generations:[{text:'ok'}]});
  };
  for (const { id, prompt } of catalog.cases) {
    const messages = [
      {role:'system',content:withReasoningNote('PRIVATE_SYSTEM_FIXTURE', 'deep', {prompt})},
      {role:'user',content:prompt},
    ];
    for (const model of [hf, hordeModel]) {
      wire = '';
      await complete(model, messages, {});
      assert.ok(wire.includes(markers[id - 1]), model.provider + ' case ' + id);
      assert.ok(wire.includes(prompt));
      assert.doesNotMatch(wire,/PRIVATE_SYSTEM_FIXTURE/);
    }
  }
});

it('reports permanent status errors and cooldowns without polling or resubmitting', async () => {
  for (const [status, rc] of [[400, 'BadRequest'], [404, 'RequestNotFound'], [429, 'TooManyPrompts']]) {
    let polls = 0;
    responder = async (url) => {
      assert.match(url, /\/status\/fixture$/);
      polls += 1;
      return new Response(JSON.stringify({ rc, message: 'Controlled status error' }), {
        status, headers: {'retry-after': '60'},
      });
    };
    const model = {...hordeModel, url: `https://fixture-${status}.invalid/api/v2/generate/text/async`};
    await assert.rejects(
      () => complete(model, [{ role: 'user', content: 'hi' }], {}, [],
        { resumeHordeJobId: 'fixture', hordeResumeBudgetMs: 1250 }),
      err => err.status === status && err.retryable === false && !err.queueTimeout
        && (status === 429 ? err.retryAfterMs === 60_000 : err.rc === rc),
    );
    assert.equal(polls, 1);
  }
});
