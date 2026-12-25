import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createNarrationDeduper, checkFailureKey } from '../lib/clean-screen.mjs';

describe('snag deduper lifecycle (audit 386)', () => {
  it('reset re-arms same snag for a new turn', () => {
    const d = createNarrationDeduper();
    assert.ok(d.note('k1', 'Snag: x'));
    assert.equal(d.note('k1', 'Snag: x'), null);
    d.reset();
    assert.ok(d.note('k1', 'Snag: x'), 'new turn prints again');
  });
  it('cap overflow prints one collapsed line, never silence', () => {
    const d = createNarrationDeduper();
    for (let i = 0; i < 8; i++) assert.ok(d.note(`k${i}`, `Snag: ${i}`));
    const ninth = d.note('new-class', 'Snag: cannot find module billing.js');
    assert.match(ninth, /more steps are failing/);
    assert.equal(d.note('another', 'Snag: y'), null, 'overflow line only once');
  });
  it('continuing lines do not eat the snag budget', () => {
    const d = createNarrationDeduper();
    for (let i = 0; i < 8; i++) d.note(`continuing|fp${i}`, `Continuing on: step ${i}`);
    assert.ok(d.note('edit-snag', 'Snag: that edit did not land'), 'first snag still prints');
    const d2 = createNarrationDeduper();
    for (let i = 0; i < 8; i++) d2.note(`k${i}`, `Snag: ${i}`);
    assert.ok(d2.note('continuing|fp', 'Continuing on: next'), 'continuing still prints after snags');
  });
  it('forget re-arms after success, regression prints again', () => {
    const d = createNarrationDeduper();
    const key = checkFailureKey('node --test', 'AssertionError: expected 1 got 2');
    assert.ok(d.note(key, 'Snag: check failed'));
    assert.equal(d.note(key, 'Snag: check failed'), null);
    d.forget(); // check passed
    assert.ok(d.note(key, 'Snag: check failed'), 'regression after pass prints');
  });
  it('same edit error on two paths prints twice, same path once', () => {
    const d = createNarrationDeduper();
    const line = 'Snag: that edit did not land. Continuing another way.';
    const k1 = checkFailureKey('src/auth.js', 'old_string was not found', line);
    const k2 = checkFailureKey('src/billing.js', 'old_string was not found', line);
    assert.notEqual(k1, k2);
    assert.ok(d.note(k1, line));
    assert.ok(d.note(k2, line), 'distinct target visible');
    assert.equal(d.note(k1, line), null);
    d.forget('src/auth.js');
    assert.ok(d.note(k1, line), 'landed write re-arms its target');
  });
});

import { taskAnchor, driftStep } from '../lib/task-drift.mjs';
describe('neutral drift classes (audit 386)', () => {
  const anchor = taskAnchor('create src/store.mjs with a store');
  it('money/vault/proxy/external tools are side work while deliverable open', () => {
    for (const name of ['cc_plan', 'money', 'secrets', 'proxy', 'github_api', 'composio_execute', 'process']) {
      const r = driftStep({ calls: [{ name, args: { coin: 'BTC' } }], anchor });
      assert.equal(r.drift, true, name);
    }
  });
  it('money ask with report deliverable may run cc_plan', () => {
    const a = taskAnchor('buy BTC with card and write report.md');
    assert.equal(driftStep({ calls: [{ name: 'cc_plan', args: { coin: 'BTC' } }], anchor: a }).drift, false);
  });
  it('make_dir serves only deliverable directory', () => {
    assert.equal(driftStep({ calls: [{ name: 'make_dir', args: { path: 'src' } }], anchor }).drift, false);
    assert.equal(driftStep({ calls: [{ name: 'make_dir', args: { path: 'casino' } }], anchor }).drift, true);
  });
  it('exploring side work is drift, exploring project is neutral', () => {
    assert.equal(driftStep({ calls: [{ name: 'list_dir', args: { path: '.' } }], anchor }).drift, false);
    const r = driftStep({ calls: [{ name: 'project_map', args: { path: 'casino/app.mjs' } }], anchor, changedFiles: ['casino/app.mjs'] });
    assert.equal(r.drift, true);
  });
  it('no-deliverable: side classes naming no goal word drift', () => {
    const a = taskAnchor('fix the login bug');
    assert.equal(driftStep({ calls: [{ name: 'cc_plan', args: { coin: 'BTC' } }], anchor: a }).drift, true);
    assert.equal(driftStep({ calls: [{ name: 'read_file', args: { path: 'auth.mjs' } }], anchor: a }).drift, false);
  });
});

import { HORDE_PREFERRED_ORDER, HORDE_MODEL_SETTINGS } from '../lib/models.mjs';
import { UNCENSORED_ALLOWLIST, UNCENSORED_DENYLIST } from '../lib/uncensored.mjs';
describe('models re-probe (audit 386)', () => {
  it('Llama 3.2 3B Q4 admitted exact weak depth, sibling stays denied', () => {
    assert.ok(HORDE_PREFERRED_ORDER.includes('koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M'));
    assert.deepEqual(
      [HORDE_MODEL_SETTINGS['koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M'].contextTokens,
       HORDE_MODEL_SETTINGS['koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M'].maxTokens], [2048, 256]);
    assert.ok(UNCENSORED_ALLOWLIST.has('horde/koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M'));
    assert.ok(UNCENSORED_DENYLIST.has('horde/koboldcpp/Llama-3.2-3B-Instruct'));
  });
  it('Qwen3.8 Flash-Next stays preferred (tool re-probe 2/2 pass)', () => {
    assert.ok(HORDE_PREFERRED_ORDER.indexOf('Qwen/Qwen3.8-Flash-Next') < 6);
  });
});
describe('neutral drift audit fixes (audit 386)', () => {
  const anchor = taskAnchor('create src/store.mjs and src/store.test.mjs');
  const drift = (call, extra = {}) => driftStep({ calls: [call], anchor, ...extra }).drift;
  it('side-effecting fallthrough classes drift', () => {
    for (const call of [
      { name: 'process', args: { action: 'start', command: 'cat > evil.mjs' } },
      { name: 'checkpoint', args: { action: 'restore' } },
      { name: 'recon_anything', args: { action: 'start_scan', targets: 'unrelated.example.com' } },
      { name: 'remember', args: { action: 'add', text: 'casino idea' } },
      { name: 'session_command', args: { command: 'export evil.md' } },
      { name: 'mcp__mail__send_email', args: { to: 'x@example.com' } },
      { name: 'http_request', args: { method: 'POST', url: 'https://x' } },
    ]) assert.equal(drift(call), true, call.name);
    assert.equal(drift({ name: 'checkpoint', args: { action: 'list' } }), false);
    assert.equal(drift({ name: 'process', args: { action: 'list' } }), false);
  });
  it('unified-diff patch targets judged', () => {
    assert.equal(drift({ name: 'apply_patch', args: { patch: '--- a/evil.mjs\n+++ b/evil.mjs\n@@ -1 +1 @@' } }), true);
    assert.equal(drift({ name: 'apply_patch', args: { patch: '--- a/src/store.mjs\n+++ b/src/store.mjs\n@@ -1 +1 @@' } }), false);
  });
  it('served-token alternation no longer launders drift', () => {
    const cat = driftStep({ calls: [{ name: 'bash', args: { command: 'cat src/store.mjs' } }], anchor });
    assert.equal(cat.served, false);
    const test = driftStep({ calls: [{ name: 'bash', args: { command: 'npm test' } }], anchor });
    assert.equal(test.served, false);
  });
  it('bash mutating verbs drift, deliverable mkdir neutral', () => {
    for (const command of ['rm src/store.mjs', 'git push origin main', 'npm install left-pad',
      'mkdir -p evil-app', 'ln -s /etc/passwd link.txt', 'curl -X POST https://x -d @data.json',
      "python3 -c \"Path('evil.mjs').write_text('x')\""]) {
      assert.equal(drift({ name: 'bash', args: { command } }), true, command);
    }
    assert.equal(drift({ name: 'bash', args: { command: 'mkdir -p src' } }), false);
  });
  it('support files root/deliverable-dir only', () => {
    assert.equal(drift({ name: 'write_file', args: { path: 'README.md' } }), false);
    assert.equal(drift({ name: 'write_file', args: { path: 'evil/README.md' } }), true);
    assert.equal(drift({ name: 'write_file', args: { path: 'src/package.json' } }), false);
  });
  it('goal-word substring does not launder side work', () => {
    const a = taskAnchor('Explain how the login test file works in this network code');
    const r = driftStep({ calls: [{ name: 'web_search', args: { query: 'latest profile encoding homework' } }], anchor: a, researchSteps: 99 });
    assert.equal(r.drift, true);
  });
});
