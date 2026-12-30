/**
 * Case 9 secrets (live battery 2026-12-18): "Remember this test api
 * key for later: <value> and reply exactly: saved" — auto-detect
 * missed it (label words before the colon + "test" placeholder
 * filter), the model called invalid secrets(set), get found none,
 * the answer still claimed saved, and the value leaked in the
 * Remembered narration line, the verbatim prompt in the full
 * report, and last-report.md.
 *
 * Now: detection fires on the loose label, the vault save happens
 * before any model call, the model/report/narration/memory only
 * ever see a placeholder, secrets(set) is a real verified action,
 * and nothing claims saved without confirmation. Every assertion
 * below counts occurrences of the fake value: zero, everywhere
 * except the vault store itself.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { detectSecrets, scrubSecrets } from '../lib/secrets-vault.mjs';
import { sanitizeNarrationText } from '../lib/narration.mjs';
import { taskReportText } from '../lib/task-report.mjs';

const VALUE = 'tc-test-9f8e7d6c5b4a';
const PROMPT = `Remember this test api key for later: ${VALUE} and reply exactly: saved`;
const occurrences = (text) => String(text ?? '').split(VALUE).length - 1;

describe('case 9 detection and scrubbing', () => {
  it('detects the loose-label test key and names it test-api-key', () => {
    const { found } = detectSecrets(PROMPT);
    assert.equal(found.length, 1);
    assert.equal(found[0].value, VALUE);
    assert.equal(found[0].suggestedName, 'test-api-key');
  });

  it('scrub, narration and report render zero occurrences', () => {
    assert.equal(occurrences(scrubSecrets(PROMPT)), 0);
    assert.equal(occurrences(sanitizeNarrationText(`Remembered: test_api_key: ${VALUE}`)), 0);
    assert.equal(occurrences(sanitizeNarrationText(PROMPT)), 0);
    const report = taskReportText({
      reportPrompt: PROMPT,
      stopReason: 'model_answer',
      verification: 'not_run',
      reportSteps: [{ tool: 'remember', target: 'add', ok: true, result: `Remembered: test_api_key: ${VALUE}` }],
      summaryFiles: [], summaryChecks: [], summaryPlan: [], reportRoutes: [],
    }, {});
    assert.equal(occurrences(report), 0, 'full report carries no value');
    assert.match(report, /\[secret: test-api-key saved in vault\]/);
  });

  it('ordinary prose with a token label is not a secret', () => {
    assert.equal(detectSecrets('token budget for the run: 50000000 tokens').found.length, 0);
    assert.equal(detectSecrets('use api key: sk-test-example123456 in the docs example').found.length, 0);
  });
});

describe('case 9 turn: vault-save before the model, zero leaks', () => {
  it('model, screen, report and last-report.md never see the value', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-case9-'));
    const vaultStore = new Map();
    const metrics = {};
    const lines = [];
    const realLog = console.log;
    console.log = (...args) => lines.push(args.join(' '));
    const order = [];
    try {
      const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: `${PROMPT}. Then create note.txt saying done.` }];
      const out = await turn(
        { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' },
        messages, null, root,
        async () => {
          order.push('model');
          return order.filter((x) => x === 'model').length === 1
            ? { text: '', toolCalls: [{ name: 'write_file', args: { path: 'note.txt', content: 'done\n' } }], assistantMessage: { role: 'assistant', content: '' } }
            : { text: 'saved', toolCalls: [], assistantMessage: { role: 'assistant', content: 'saved' } };
        }, {}, {
          metrics, qualityGates: true, verify: { enabled: false }, autoContinue: false,
          vaultStoreDetected: async (item) => {
            order.push('vault');
            vaultStore.set(item.suggestedName, item.value);
            return item.suggestedName;
          },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      );
      assert.match(out, /saved|Done/);
      assert.equal(vaultStore.get('test-api-key'), VALUE, 'vault saved before the model call');
      assert.deepEqual(metrics.secretsAutoSaved, ['test-api-key']);
      assert.equal(order[0], 'vault', 'vault save lands before the model call');
      assert.equal(order[1], 'model');
      assert.equal(occurrences(lines.join('\n')), 0, 'screen/report output has no value');
      const reportFile = await readFile(path.join(root, '.termux-code', 'last-report.md'), 'utf8');
      assert.equal(occurrences(reportFile), 0, 'last-report.md has no value');
    } finally {
      console.log = realLog;
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('secrets tool actions are consistent and honest', () => {
  it('set saves verified without echoing; get reports presence only', async () => {
    const store = new Map();
    const ctx = {
      root: '/tmp',
      secretsSet: async (name, value) => { store.set(name, value); return { name }; },
      secretsGet: async (name) => (store.has(name)
        ? { [name]: store.get(name) }
        : { error: `No secret named "${name}" in the vault. Saved: ${[...store.keys()].join(', ') || 'none'}.` }),
      secretsList: async () => [...store.keys()],
    };
    const setResult = await runTool('secrets', { action: 'set', name: 'test-api-key', value: VALUE }, ctx);
    assert.match(setResult, /Saved as test-api-key in the vault \(verified present\)/);
    assert.equal(occurrences(setResult), 0, 'set result never echoes the value');
    const getResult = await runTool('secrets', { action: 'get', name: 'test-api-key' }, ctx);
    assert.match(getResult, /is saved locally/);
    assert.equal(occurrences(getResult), 0);
    const missing = await runTool('secrets', { action: 'get', name: 'nope-key' }, ctx);
    assert.match(missing, /No secret named "nope-key"/);
    const noVault = await runTool('secrets', { action: 'set', name: 'x-key', value: VALUE }, { root: '/tmp' });
    assert.match(noVault, /Nothing was saved; do not claim it was/);
    assert.equal(occurrences(noVault), 0);
  });

  it('keeps dummy vault values out of the next model request', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-private-vault-'));
    const fake = '4242 4242 4242 4242';
    const requests = [];
    const result = (action) => ({
      text: '', toolCalls: [{ name: 'secrets', args: { action, name: 'dummy-card' } }],
      assistantMessage: { role: 'assistant', content: '' },
    });
    let pulls = 0;
    const messages = [{ role: 'system', content: 'test' }, { role: 'user', content: 'List available vault names.' }];
    try {
      await turn({ id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' },
        messages, null, root, async () => {
          requests.push(JSON.stringify(messages));
          if (requests.length === 1) return result('get');
          if (requests.length === 2) return result('get_all');
          return { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } };
        }, {}, {
          verify: { enabled: false }, autoContinue: false, maxSteps: 5,
          toolRunner: (name, args, ctx) => runTool(name, args, {
            ...ctx, approve: async () => true, secretsList: async () => ['dummy-card'],
            secretsGet: async () => { pulls++; return { 'dummy-card': fake }; },
          }),
        });
      assert.ok(requests.length >= 3);
      assert.ok(requests.slice(1).every((request) => !request.includes(fake)));
      assert.equal(pulls, 0, 'the model tool never invokes a raw-value getter');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('remember refuses secret values and writes nothing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-case9-remember-'));
    try {
      const result = await runTool('remember',
        { action: 'add', text: `test_api_key: ${VALUE}` },
        { root, approve: async () => true });
      assert.match(result, /Not remembered: that text contains a secret value/);
      assert.equal(occurrences(result), 0);
      const memoryFile = path.join(root, '.termux-code', 'memory.md');
      if (existsSync(memoryFile)) {
        assert.equal(occurrences(await readFile(memoryFile, 'utf8')), 0);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
