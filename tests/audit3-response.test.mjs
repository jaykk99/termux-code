import test from 'node:test';
import assert from 'node:assert/strict';
import { checkMoneyReport, moneyGateMode } from '../lib/money-report-check.mjs';
import { creationNamedFiles } from '../lib/spec-files.mjs';
import { applyToolDiscipline, isMutatingCall, promptToolIntent } from '../lib/tool-discipline.mjs';
import { formatFinalReply, stripDoneClaims } from '../lib/reply-guard.mjs';

const PLAN_PROMPT = 'Goal: draft a payout plan under a $100 daily cap for a $240 payout. First check the repo payout rules in lib/payout-policy.mjs with bash, then show exact amounts for today and tomorrow and say plainly if the rules do not cover a daily cap.';
const PLAN_ANSWER = 'Inputs checked:\n- Cap: $100 (goal)\n- Goal: $240 (goal)\n\nPlan: today $100, tomorrow $100, total $200, remaining $40.';
const QUOTE_PROMPT = 'Goal: quote a small ETH to USDC swap without trading anything. Use the bash tool to fetch a live public price or quote, show the exact input amount, fee and expected output for a $20 swap, and say plainly if a live quote is unavailable.';
const BALANCE_PROMPT = 'Goal: read the ETH balance for the public address 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe from a public Ethereum RPC, then explain what you found in plain words.';

test('audit3 money: $100 daily is not DAI and the plan answer has no false issues', () => {
  const out = checkMoneyReport({ prompt: PLAN_PROMPT, report: PLAN_ANSWER });
  assert.equal(out.ok, true, JSON.stringify(out.issues));
  assert.equal(out.issues.length, 0, JSON.stringify(out.issues));
  assert.ok(!out.issues.some((i) => /DAI/.test(i.message)));
  const noDaily = checkMoneyReport({ prompt: PLAN_PROMPT.replace('daily ', ''), report: PLAN_ANSWER });
  assert.equal(noDaily.ok, true, JSON.stringify(noDaily.issues));
});

test('audit3 money: hard gate only for real transactions or report artifacts; plan/quote/balance are advisory', () => {
  assert.equal(moneyGateMode({ prompt: PLAN_PROMPT, replyText: PLAN_ANSWER }), 'advisory');
  assert.equal(moneyGateMode({ prompt: QUOTE_PROMPT, replyText: 'Input 20 USD, fee 0.5 USD, output 19.5 USD.' }), 'advisory');
  assert.equal(moneyGateMode({ prompt: BALANCE_PROMPT, replyText: 'The ETH balance is 4775.09 ETH.' }), 'advisory');
  assert.equal(moneyGateMode({ prompt: 'swap 1 ETH to USDC', replyText: 'ok' }), 'hard');
  assert.equal(moneyGateMode({ prompt: 'send 0.01 BTC to my wallet', replyText: 'ok' }), 'hard');
  assert.equal(moneyGateMode({ prompt: 'Write wallet-balance.md from a live RPC check', replyText: '- ETH balance: 1 ETH' }), 'hard');
  assert.equal(moneyGateMode({ prompt: 'fix the login bug', replyText: 'done' }), null);
});

test('audit3 money: hard report checks still reject fabricated figures', () => {
  const p = 'Write wallet-balance.md. A wallet read on ethereum reported:\n- ETH balance: 1.5 ETH\n';
  const bad = 'Inputs checked: 1.5 ETH from prompt data\n- ETH balance: 9.9 ETH';
  const out = checkMoneyReport({ prompt: p, report: bad });
  assert.equal(out.ok, false);
  assert.ok(out.issues.some((i) => /9\.9/.test(i.message)), JSON.stringify(out.issues));
});

test('audit3 spec-files: reading an existing source file with bash is not a deliverable', () => {
  assert.deepEqual(creationNamedFiles(PLAN_PROMPT), []);
  assert.deepEqual(creationNamedFiles('Build: src/store.mjs with load/save, README.md documenting usage'),
    ['src/store.mjs', 'README.md']);
  assert.deepEqual(creationNamedFiles('Requirements: 3) src/store.test.mjs with node:test tests, 4) README.md documenting usage.'),
    ['src/store.test.mjs', 'README.md']);
});

test('audit3 tool discipline: explicitly requested read-only bash curl passes; writes, money and secrets stay blocked', () => {
  assert.equal(promptToolIntent(QUOTE_PROMPT).readOnly, true);
  const cmd = (command) => ({ name: 'bash', args: { command } });
  const allowed = cmd("curl -s 'https://api.uniswap.org/v2/quote/ETH/USDC/20.000000000000000000'");
  assert.deepEqual(applyToolDiscipline([allowed], new Map(), { prompt: QUOTE_PROMPT }), []);
  assert.equal(isMutatingCall(allowed, { prompt: QUOTE_PROMPT }), false);

  const blocked = [
    "curl -s -X POST https://api.example.com/swap -d 'x=1'",
    "curl -s -H 'Authorization: Bearer x' https://api.example.com/quote",
    "curl -s 'https://api.example.com/quote?private_key=abc'",
    'curl -s https://api.example.com/quote -o quote.json',
  ];
  for (const command of blocked) {
    assert.equal(isMutatingCall(cmd(command), { prompt: QUOTE_PROMPT }), true, command);
    assert.equal(applyToolDiscipline([cmd(command)], new Map(), { prompt: QUOTE_PROMPT }).length, 1, command);
  }
  // Read-only prompt that did not ask for a fetch still drops an unasked curl.
  assert.equal(applyToolDiscipline([allowed], new Map(), { prompt: 'List the files here and tell me what you see' }).length, 1);
  // Shell writes remain blocked even with bash named.
  assert.equal(isMutatingCall(cmd('rm -rf build'), { prompt: QUOTE_PROMPT }), true);
  assert.equal(applyToolDiscipline([cmd('echo hi > out.txt')], new Map(), { prompt: QUOTE_PROMPT }).length, 1);
});

test('audit3 reply guard: task plans and fenced code stay whole; fences never drop', () => {
  const plan = 'Inputs checked:\n- Cap: $100\n- Goal: $240\n\nToday: $100\nTomorrow: $100\nRemaining: $40.';
  const planOut = formatFinalReply(plan, { task: true, verified: true });
  for (const needle of ['Cap: $100', 'Goal: $240', 'Today: $100', 'Tomorrow: $100', 'Remaining: $40']) {
    assert.ok(planOut.includes(needle), `${needle} missing: ${planOut}`);
  }
  assert.ok(planOut.split('\n').length >= 6, planOut);

  const code = 'Run this:\n```js\nconst today = 100;\nconst tomorrow = 240 - 100;\nconsole.log(today, tomorrow);\n```';
  const taskCode = formatFinalReply(code, { task: true, verified: true, userPrompt: 'write code' });
  assert.match(taskCode, /```js\nconst today = 100;\nconst tomorrow = 240 - 100;\nconsole\.log\(today, tomorrow\);\n```/);
  const chatCode = formatFinalReply(code, { task: false });
  assert.match(chatCode, /```js\nconst today = 100;\nconst tomorrow = 240 - 100;\nconsole\.log\(today, tomorrow\);\n```/);

  // Code fences and code lines survive unverified claim stripping too.
  const withClaim = 'Tests pass.\n```js\nconst done = true;\n```';
  const stripped = stripDoneClaims(withClaim);
  assert.ok(stripped.includes('```js') && stripped.includes('const done = true;'), stripped);
  assert.doesNotMatch(formatFinalReply('Done. All tests pass and it works.', {
    task: true, verified: false, missing: ['run node --test'],
  }), /^Done|all tests pass|it works/i);
});
