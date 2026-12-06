import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTaskProgress, observeTaskTool, continuationInstruction, requestContinuation } from '../lib/task-progress.mjs';

test('a named security target is inspected, not handed back as a file question', () => {
  const state = createTaskProgress('do bug bounty on crypto.com billing');
  assert.equal(state.recon, true);
  assert.equal(state.reconTarget, 'crypto.com');
  const note = continuationInstruction(state);
  assert.match(note, /crypto\.com/);
  assert.match(note, /remote site, not a local project/);
  assert.match(note, /Do not ask the user where the files are/);
  observeTaskTool(state, 'recon_anything', { action: 'health' }, '{"connected":true}');
  assert.equal(continuationInstruction(state), null);
});

test('a scan the CLI already ran is evidence, not a missing step', () => {
  // The pre-flight runs the health check and the built-in plugins before the
  // model speaks; asking it again made a simple "scan example.com" print
  // "[workflow] Continuing" twice before the answer.
  const state = createTaskProgress('scan example.com', { reconRan: true });
  assert.equal(state.reconCalled, true);
  assert.equal(continuationInstruction(state), null);
  const messages = [{ role: 'user', content: 'scan example.com' }];
  assert.equal(requestContinuation(state, messages), false);
  assert.equal(createTaskProgress('scan example.com').reconCalled, false);
});

test('security talk without a target does not force a scan', () => {
  assert.equal(createTaskProgress('what is OSINT?').recon, false);
  assert.equal(createTaskProgress('explain bug bounties').recon, false);
  assert.equal(createTaskProgress('scan the codebase for TODOs').recon, false);
  assert.equal(createTaskProgress("what's the bug bounty at crypto.com?").recon, false);
});

for (const prompt of ['scan example.com', 'run a scan on 10.0.0.5', 'recon localhost:3000']) {
  test('security action with a host is a recon task: ' + prompt, () => {
    const state = createTaskProgress(prompt);
    assert.equal(state.recon, true, prompt);
    assert.match(continuationInstruction(state), /recon_anything/);
  });
}

test('plain questions finish without forced file edits', () => {
  const state = createTaskProgress('What is a JavaScript promise?');
  assert.equal(continuationInstruction(state), null);
});

test('mentioning the product name alone does not make a prompt a coding task', () => {
  // Live 2026-12-02: a recon scan of termux-code.pages.dev classified as
  // coding, because \bcode\b matches inside "termux-code", and the turn
  // then demanded an edit that was never requested.
  const state = createTaskProgress('Run a passive recon scan on https://termux-code.pages.dev using the recon_anything tool and report the findings worst-first, with severity for each.');
  assert.equal(state.coding, false);
  assert.equal(state.recon, true);
  assert.equal(createTaskProgress('Add a remove command to the todo CLI').coding, true);
  assert.equal(createTaskProgress('Fix the repository code').coding, true);
});

test('long coding tasks inspect and edit before declaring completion', () => {
  const state = createTaskProgress('Build a multi-file web app and fix the repo');
  assert.match(continuationInstruction(state), /Inspect the workspace/);
  observeTaskTool(state,'list_dir',{path:'.'},'src/\npackage.json');
  assert.match(continuationInstruction(state), /No successful file edits/);
  observeTaskTool(state,'write_file',{path:'src/app.mjs'},'Wrote 12 lines to src/app.mjs.');
  assert.equal(continuationInstruction(state), null);
});

test('fake or denied writes are not counted as completed implementation', () => {
  const state = createTaskProgress('Fix the project files');
  observeTaskTool(state,'read_file',{path:'x'},'contents');
  observeTaskTool(state,'write_file',{path:'x'},'Declined by the user.');
  assert.equal(state.changed,false);
  observeTaskTool(state,'edit_file',{path:'x'},'Old string not found. Nothing was written.');
  assert.equal(state.changed,false);
});

test('multi-url research continues until each URL is attempted', () => {
  const state = createTaskProgress('Read https://example.com/a and https://example.org/b then summarize');
  assert.match(continuationInstruction(state), /example.com/);
  observeTaskTool(state,'fetch_url',{url:'https://example.com/a'},'page content');
  assert.match(continuationInstruction(state), /example.org/);
  observeTaskTool(state,'browser',{action:'read',url:'https://example.org/b'},'Browser failed');
  assert.equal(continuationInstruction(state),null);
});

test('continuation is bounded and preserves transcript', () => {
  const state = createTaskProgress('Implement a CLI app');
  const messages = [{role:'user',content:'Implement a CLI app'}];
  assert.equal(requestContinuation(state,messages),true);
  assert.equal(requestContinuation(state,messages),true);
  assert.equal(requestContinuation(state,messages),false);
  assert.equal(messages.length,3);
  assert.match(messages[2].content,/Task completion check/);
});

test('a shell command that writes is implementation evidence too', () => {
  const state = createTaskProgress('make a marker file');
  observeTaskTool(state,'bash',{command:'touch owned.txt'},'exit 0\n(no output)');
  assert.equal(state.changed,true);
  assert.equal(continuationInstruction(state),null);
});

test('a declined action stops the continuation prompts', () => {
  const state = createTaskProgress('Build the project');
  observeTaskTool(state,'bash',{command:'touch x'},'declined (shell): this run was started with --ask and no terminal, so it only reads.');
  assert.equal(state.blocked,true);
  assert.equal(state.changed,false);
  assert.equal(continuationInstruction(state),null);
});

test('verification attempts are noted separately from changes', () => {
  const state = createTaskProgress('Repair the tests in this repository');
  observeTaskTool(state,'bash',{command:'npm test'},'exit code: 1');
  assert.equal(state.tested,true);
  assert.equal(state.changed,false);
});


test('failed or missing shell results cannot count as successful local edits', () => {
  for (const result of ['', 'exit 1\npermission denied', 'exit 127\ncommand not found', 'I created the file']) {
    const state = createTaskProgress('make a marker file');
    observeTaskTool(state, 'bash', { command: 'touch owned.txt' }, result);
    assert.equal(state.changed, false, result);
  }
});

test('read-only review does not become implementation merely because it says code', () => {
  assert.equal(createTaskProgress('Review the parser code').coding, false);
  assert.equal(createTaskProgress('Could you explain how to fix the parser code?').coding, false);
  assert.equal(createTaskProgress('Review the parser code and then fix the bug').coding, true);
});

test('negative edit constraints do not turn local read-only work into an edit request', () => {
  assert.equal(createTaskProgress('Try reading missing.txt. Read present.txt instead. Do not create files.').coding, false);
  assert.equal(createTaskProgress('Use project_map to identify the test script. Do not write files or run tests.').coding, false);
  assert.equal(createTaskProgress("Don't modify local files. Report the contents.").coding, false);
  assert.equal(createTaskProgress('Fix the parser module. Do not create files.').coding, true);
  assert.equal(createTaskProgress('Do not write new files; update the existing project code.').coding, true);
});

test('error text embedded in local reads does not block a repair', () => {
  for (const [tool, response] of [
    ['read_file', '    1\tError: Parser could not handle empty input.'],
    ['read_files', '--- build.log ---\n1: Error: Parser could not handle empty input.'],
  ]) {
    const state = createTaskProgress('Fix the parser module');
    observeTaskTool(state, tool, {}, response);
    assert.equal(state.blocked, false);
    assert.match(continuationInstruction(state), /No successful file edits/);
  }
});

test('actual read dispatch errors still block automated continuation', () => {
  for (const tool of ['read_file', 'read_files']) {
    const state = createTaskProgress('Fix the parser module');
    observeTaskTool(state, tool, {}, 'Error: Could not read requested file.');
    assert.equal(state.blocked, true);
    assert.equal(continuationInstruction(state), null);
  }
});
