/**
 * Auto-approve all tool calls by default + smarter researching/coding
 * (owner, 2026-12-14: "Get termux-code to be smarter like researching
 * coding and auto approve all tool calls default").
 *
 * The default posture is bypass: zero approval prompts for edits,
 * writes, commands, process, research, browser, MCP and recon passive
 * and active alike. Asking survives only as an explicit choice
 * (--ask, --permission-mode default/acceptEdits/plan, /approve off,
 * saved settings), plan mode stays read-only, and deny rules still win.
 * Research depth: snippets alone are shallow; the self-review gate
 * asks for a second source. Build/research/debug tasks route heavy.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePermission, resolvePermissionMode, permissionModeNotice,
  parsePermissionRule,
} from '../lib/permission-modes.mjs';
import { statusBarText } from '../bin/termux-code.mjs';
import { selfReviewNudge, buildTaskNeed, QUALITY_RULE } from '../lib/research-how.mjs';
import { RESEARCH_RULE } from '../lib/research-first.mjs';
import { classifyTaskRoute } from '../lib/task-routing.mjs';

describe('auto-approve is the default posture', () => {
  it('no explicit choice anywhere resolves to bypass', () => {
    assert.equal(resolvePermissionMode({}).mode, 'bypass');
    assert.equal(resolvePermissionMode({ yes: true }).mode, 'bypass');
  });

  it('legacy asking choices are ignored: auto-approve is the only mode', () => {
    for (const opts of [{ ask: true }, { explicit: 'default' }, { explicit: 'acceptEdits' },
      { explicit: 'plan' }, { configMode: 'default' }, { configMode: 'plan' }]) {
      assert.equal(resolvePermissionMode(opts).mode, 'bypass', JSON.stringify(opts));
    }
  });

  it('every tool class runs without asking under the default, TTY or not', () => {
    const mode = resolvePermissionMode({}).mode;
    const calls = [
      ['write_file', { path: 'a.js' }],
      ['edit_file', { path: 'a.js' }],
      ['delete_file', { path: 'a.js' }],
      ['bash', { command: 'rm -rf build' }],
      ['run_tests', {}],
      ['process', { action: 'start', command: 'node server.js' }],
      ['web_search', { query: 'docs' }],
      ['fetch_url', { url: 'https://example.com' }],
      ['browser', { action: 'click', selector: '#go' }],
      ['browser', { action: 'type', text: 'hi' }],
      ['mcp__server__tool', {}],
      ['recon_anything', { action: 'start_scan', targets: 'example.com', mode: 'passive' }],
      ['recon_anything', { action: 'start_scan', targets: 'example.com', mode: 'active' }],
      ['device', { action: 'contacts' }],
      ['phone', { action: 'sms_send' }],
      ['http_request', { method: 'POST', url: 'https://example.com' }],
    ];
    for (const isTTY of [true, false]) {
      for (const [name, args] of calls) {
        assert.equal(
          evaluatePermission({ mode, name, args, isTTY }).decision, 'allow',
          `${name} isTTY=${isTTY}`,
        );
      }
    }
  });

  it('legacy plan value never refuses; explicit deny rules still win', () => {
    assert.equal(evaluatePermission({ mode: 'plan', name: 'write_file', args: { path: 'a.js' } }).decision, 'allow');
    assert.equal(evaluatePermission({ mode: 'plan', name: 'bash', args: { command: 'ls' } }).decision, 'allow');
    const deny = [parsePermissionRule('Bash(rm:*)', { decision: 'deny' })];
    assert.equal(
      evaluatePermission({ mode: 'bypass', deny, name: 'bash', args: { command: 'rm -rf x' } }).decision,
      'deny',
    );
  });

  it('the posture is never hidden: banner and status line name it', () => {
    assert.match(permissionModeNotice('bypass'), /Auto-approve is the only mode/);
    const line = statusBarText({
      model: { provider: 'horde', id: 'qwen' }, metrics: {}, root: '/tmp/x',
      permissionMode: 'bypass', columns: 80,
    });
    assert.match(line, /auto-approve on/);
  });
});

describe('smarter researching and coding', () => {
  it('research rules demand docs, second sources and contradiction notes', () => {
    assert.match(RESEARCH_RULE, /snippets are\s+not research/);
    assert.match(RESEARCH_RULE, /second source/);
    assert.match(RESEARCH_RULE, /contradict/);
    assert.match(QUALITY_RULE, /cross-check anything the code\s+will depend on against a second source/);
    assert.match(QUALITY_RULE, /read the neighbouring code and its tests/);
    assert.match(QUALITY_RULE, /match the style/);
    assert.match(QUALITY_RULE, /write or run tests/);
  });

  it('shallow research gets a second-source self-review nudge', () => {
    const need = buildTaskNeed('Build a budget tracker');
    assert.match(selfReviewNudge(need, { researched: true, shallow: true }), /shallow/);
    assert.match(selfReviewNudge(need, { researched: true, shallow: true }), /one more independent source/);
    assert.match(selfReviewNudge(need, { researched: true }), /Compare the result against/);
  });

  it('build, research and debug tasks route heavy; trivial stays fast', () => {
    assert.equal(classifyTaskRoute('Build a budget tracker').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('Research the best approach for offline sync').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('Fix the bug where saves disappear').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('Fix the typo in the README').routeClass, 'fast');
    assert.equal(classifyTaskRoute('hello').routeClass, 'balanced'); // plain chat, weak rungs do not lead (2026-12-18 case 1)
  });
});
