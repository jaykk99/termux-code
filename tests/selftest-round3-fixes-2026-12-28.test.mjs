/**
 * Round 3 whole-app self-test regressions (2026-12-28):
 * - live price questions leave the text-only chat lane and must use the
 *   price/search tool (or say plainly they could not fetch one);
 * - winning-route attribution uses the route that actually answered in
 *   turn metrics and the usage ledger.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { UsageLedger } from '../lib/usage-ledger.mjs';
import { classifyChatIntent, needsLivePriceTool, livePriceNote, LIVE_PRICE_CORRECTION } from '../lib/chat-intent.mjs';

const model = { id: 'fake-uncensored', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

test('round 3: live price questions leave text-only chat for the tool-bearing price lane', () => {
  for (const prompt of [
    'What is the price of Bitcoin right now?',
    'what is bitcoin price',
    'What is BTC worth today?',
    'What is the current price of Ethereum?',
  ]) {
    const r = classifyChatIntent(prompt);
    assert.equal(r.chat, true, `${prompt}: ${r.reason}`);
    assert.equal(r.toolLane, 'price', prompt);
    assert.equal(r.reason, 'live price needs a tool', prompt);
    assert.equal(needsLivePriceTool(prompt), true, prompt);
  }
  assert.equal(needsLivePriceTool('what is the latest Node.js version?'), false);
  assert.equal(needsLivePriceTool('whats the weather today'), false);
  assert.equal(needsLivePriceTool('explain the value of a closure'), false);
  const note = livePriceNote('What is the price of Bitcoin right now?');
  assert.match(note, /"action":"price","coin":"BTC"/);
  assert.match(note, /Never state a price from memory/i);
  assert.match(LIVE_PRICE_CORRECTION, /No live price tool has run yet/);
});

test('round 3: BTC price question calls money price first, then answers with the real price', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-r3-price-'));
  const metrics = {};
  const replies = [
    plain('Bitcoin is $1,000,000 right now.'),
    call('money', { action: 'price', coin: 'BTC' }),
    plain('BTC is $69,695 CAD / $48,491 USD (api.coingecko.com @ 2026-12-28T18:08:15.000Z).'),
  ];
  let calls = 0;
  const toolCalls = [];
  try {
    const messages = [{ role: 'user', content: 'What is the price of Bitcoin right now?' }];
    const { out, lines } = await captureLog(() => turn(
      model, messages, null, root,
      async () => { calls += 1; return replies.shift() ?? plain('Stopped.'); },
      {}, {
        metrics, qualityGates: true, verify: { enabled: false }, maxSteps: 8, autoContinue: false,
        toolRunner: async (name, args) => {
          toolCalls.push({ name, args });
          if (name === 'money' && args.action === 'price') {
            return 'BTC $69695 CAD / $48491 USD (api.coingecko.com @ 2026-12-28T18:08:15.000Z)';
          }
          return 'ok';
        },
      },
    ));
    assert.equal(calls, 3, 'hallucinated memory answer was not accepted; tool call then real answer');
    assert.equal(metrics.plainChat, true, 'tool-bearing price answer stays out of the task loop');
    assert.equal(metrics.livePriceChecked, true);
    assert.deepEqual(toolCalls[0], { name: 'money', args: { action: 'price', coin: 'BTC' } });
    assert.match(out, /\$69,695 CAD/);
    assert.match(out, /\$48,491 USD/);
    assert.doesNotMatch(out, /\$1,000,000/);
    assert.ok(lines.some((l) => l.includes('[live-price] No live price tool ran')), lines.join('\n'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('round 3: CLI live price lane runs the price tool directly without a model call', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-r3-price-local-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-r3-price-ledger-'));
  const usageFile = path.join(dir, 'usage.jsonl');
  const usageLedger = new UsageLedger({ file: usageFile, sessionId: 'price-local', append: true });
  const metrics = {};
  let modelCalls = 0;
  const nowSec = Math.floor(Date.now() / 1000);
  const priceFetchImpl = async () => ({
    ok: true,
    json: async () => ({ bitcoin: { cad: 69695, usd: 48491, last_updated_at: nowSec } }),
  });
  try {
    const { out } = await captureLog(() => turn(
      model, [{ role: 'user', content: 'What is the price of Bitcoin right now?' }], null, root,
      async () => { modelCalls += 1; return plain('should not run'); },
      {}, { metrics, usageLedger, priceFetchImpl, qualityGates: true, verify: { enabled: false }, maxSteps: 8, autoContinue: false },
    ));
    assert.equal(modelCalls, 0, 'price tool answer needs no model call');
    assert.match(out, /^BTC \$69,695 CAD \/ \$48,491 USD \(api\.coingecko\.com @ /);
    assert.equal(metrics.plainChat, true);
    assert.equal(metrics.livePriceChecked, true);
    assert.ok(metrics.livePriceToolUsed);
    assert.deepEqual(metrics.lastResponseRoute, { id: 'money-price', provider: 'local', source: 'local' });
    const row = JSON.parse((await readFile(usageFile, 'utf8')).trim().split('\n').at(-1));
    assert.equal(row.model.id, 'money-price');
    assert.equal(row.winning_route, 'local/money-price');
    assert.equal(row.tools[0].name, 'money');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test('round 3: CLI live price lane says plainly when the price tool cannot fetch', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-r3-price-fail-'));
  const metrics = {};
  let modelCalls = 0;
  try {
    const { out } = await captureLog(() => turn(
      model, [{ role: 'user', content: 'What is the price of Bitcoin right now?' }], null, root,
      async () => { modelCalls += 1; return plain('should not run'); },
      {}, {
        metrics, qualityGates: true, verify: { enabled: false }, maxSteps: 8, autoContinue: false,
        priceFetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
      },
    ));
    assert.equal(modelCalls, 0);
    assert.match(out, /could not fetch a live BTC price right now/i);
    assert.match(out, /No price was guessed\./);
    assert.doesNotMatch(out, /\$\d/);
    assert.equal(metrics.livePriceUnavailable, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('round 3: live price lane holds shell/curl calls and only runs price or search tools', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-r3-price-tools-'));
  const metrics = {};
  const replies = [
    call('bash', { command: 'curl -s https://api.coinbase.com/v2/prices/spot' }),
    call('money', { action: 'price', coin: 'BTC' }),
    plain('BTC is $69,695 CAD / $48,491 USD (api.coingecko.com @ 2026-12-28T18:08:15.000Z).'),
  ];
  const ran = [];
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const messages = [{ role: 'user', content: 'What is the price of Bitcoin right now?' }];
    const out = await turn(
      model, messages, null, root,
      async () => replies.shift() ?? plain('Stopped.'),
      {}, {
        metrics, qualityGates: true, verify: { enabled: false }, maxSteps: 8, autoContinue: false,
        toolRunner: async (name, args) => {
          ran.push({ name, args });
          if (name === 'money' && args.action === 'price') {
            return 'BTC $69695 CAD / $48491 USD (api.coingecko.com @ 2026-12-28T18:08:15.000Z)';
          }
          return 'ok';
        },
      },
    );
    assert.deepEqual(ran, [{ name: 'money', args: { action: 'price', coin: 'BTC' } }], 'bash curl was held, only money price ran');
    assert.match(out, /\$69,695 CAD/);
    assert.equal(metrics.livePriceChecked, true);
    assert.ok(lines.some((l) => l.includes('[live-price] Held bash')), lines.join('\n'));
  } finally {
    console.log = realLog;
    await rm(root, { recursive: true, force: true });
  }
});

test('round 3: BTC price question with no tool use gives an honest could-not-fetch line', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-r3-price-honest-'));
  const metrics = {};
  const replies = [
    plain('Bitcoin is $1,000,000 right now.'),
    plain('Bitcoin is $2,000,000 today.'),
  ];
  let calls = 0;
  try {
    const messages = [{ role: 'user', content: 'What is the price of Bitcoin right now?' }];
    const { out } = await captureLog(() => turn(
      model, messages, null, root,
      async () => { calls += 1; return replies.shift() ?? plain('Stopped.'); },
      {}, {
        metrics, qualityGates: true, verify: { enabled: false }, maxSteps: 8, autoContinue: false,
        // Keep the model lane (toolRunner set skips the CLI's direct price lane).
        toolRunner: async () => 'ok',
      },
    ));
    assert.equal(calls, 2, 'one nudge, then honest stop');
    assert.equal(metrics.plainChat, true);
    assert.equal(metrics.livePriceUnavailable, true);
    assert.match(out, /could not fetch a live price/i);
    assert.doesNotMatch(out, /\$1,000,000|\$2,000,000/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('round 3: turn metrics and usage ledger record the winning route, not the configured pin', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-r3-route-'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-r3-ledger-'));
  const configured = {
    id: 'deepseek-v4.1-flash-abliterated', provider: 'abliteratedai',
    auth: 'none', free: true, source: 'direct', label: 'configured pin',
  };
  const usageFile = path.join(dir, 'usage.jsonl');
  const usageLedger = new UsageLedger({ file: usageFile, sessionId: 'route-test', append: true });
  const metrics = {};
  try {
    const replies = [{
      ...plain('Fallback route answered.'),
      responseRoute: { id: 'auto', provider: 'vireonix', source: 'direct' },
    }];
    const { out } = await captureLog(() => turn(
      configured, [{ role: 'user', content: 'What is a manifest?' }], null, root,
      async () => replies.shift(), {}, {
        metrics, usageLedger, qualityGates: false, verify: { enabled: false }, maxSteps: 8, autoContinue: false,
      },
    ));
    assert.equal(out, 'Fallback route answered.');
    assert.deepEqual(metrics.lastResponseRoute, { id: 'auto', provider: 'vireonix', source: 'direct' });
    const snap = usageLedger.snapshot();
    assert.ok(snap.models['vireonix/auto'], 'ledger model is the answering route');
    assert.equal(snap.models['abliteratedai/deepseek-v4.1-flash-abliterated'], undefined);
    const rows = (await readFile(usageFile, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    const last = rows.at(-1);
    assert.equal(last.model.provider, 'vireonix');
    assert.equal(last.model.id, 'auto');
    assert.equal(last.winning_route, 'vireonix/auto');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});
