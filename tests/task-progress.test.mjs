import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTaskProgress, observeTaskTool, continuationInstruction, requestContinuation, RESEARCH_TURNS_BEFORE_SAVE, parseOutputFile } from '../lib/task-progress.mjs';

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

test('a god-file split request is a coding task even without the word refactor', () => {
  const state = createTaskProgress('Take a 1200-line file with tangled responsibilities, split it into modules with clear boundaries, keep the public API identical, and prove it with the existing test suite plus a coverage comparison before and after.');
  assert.equal(state.coding, true);
  assert.match(continuationInstruction(state), /Inspect the workspace/);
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

test('recoverable tool errors do not latch blocked; only true denials do', () => {
  // One bash Error: mid-debug, a failed edit, or a read dispatch
  // error used to latch blocked forever and disarm every finish
  // gate. Those are recoverable work, not denials.
  for (const [tool, args, response] of [
    ['read_file', {}, 'Error: Could not read requested file.'],
    ['bash', { command: 'node app.js' }, 'exit 1\nError: Cannot find module ./app.js'],
    ['edit_file', { path: 'a.js' }, 'old_string not found in a.js. Nothing was written.'],
    ['bash', { command: 'node x.js' }, 'Unknown tool "x". Available: bash.'],
  ]) {
    const state = createTaskProgress('Fix the parser module');
    observeTaskTool(state, tool, args, response);
    assert.equal(state.blocked, false, `${tool} error must not latch blocked`);
  }
  for (const response of [
    'Declined by the user. Ask what they would prefer instead.',
    'Permission denied by rule bash(rm *): bash is on the deny list. Nothing ran.',
    '[hook ./guard.sh blocked: no edits on main]',
  ]) {
    const state = createTaskProgress('Fix the parser module');
    observeTaskTool(state, 'bash', { command: 'touch x' }, response);
    assert.equal(state.blocked, true, response);
  }
  // A decline followed by successful work re-arms the gates.
  const state = createTaskProgress('Fix the parser module');
  observeTaskTool(state, 'bash', { command: 'touch x' }, 'declined (shell): cannot prompt.');
  assert.equal(state.blocked, true);
  observeTaskTool(state, 'write_file', { path: 'a.js' }, 'Wrote 3 lines to a.js.');
  assert.equal(state.blocked, false);
  assert.equal(state.changed, true);
});

test('create-a-named-file is coding; inspection tools all count', () => {
  assert.equal(createTaskProgress('Create autopilot.txt with hello').coding, true);
  assert.equal(createTaskProgress('Write a poem about the sea').coding, false);
  // Edit/action phrasings against a named file are coding too: they
  // classified non-coding, so a prose-only "Done" ended as success.
  for (const prompt of [
    'Fix the typo in README.md',
    'Update config.json port to 3000',
    'Delete old.txt',
    'Rename a.js to b.js',
    'Remove the unused import from app.mjs',
    'Change the title in index.html',
  ]) assert.equal(createTaskProgress(prompt).coding, true, prompt);
  // Questions and negations about the same actions stay prose-answerable.
  for (const prompt of [
    'How do I delete old.txt?',
    'Explain how to update config.json',
    'What does app.mjs do?',
    'do not delete old.txt',
  ]) assert.equal(createTaskProgress(prompt).coding, false, prompt);
  // And the gate actually fires for a prose-only finish.
  const del = createTaskProgress('Delete old.txt');
  assert.ok(continuationInstruction(del));
  for (const tool of ['repo_map', 'glob', 'outline', 'read_range']) {
    const state = createTaskProgress('Fix the parser module');
    observeTaskTool(state, tool, {}, 'ok');
    assert.equal(state.inspected, true, tool);
  }
});

test('reading a file that does not exist yet does not block the turn', () => {
  // Live 2026-12-10: the T9 run read http/http.js before creating it,
  // the ENOENT ("The path does not exist...") latched blocked for the
  // rest of the turn, and the verify nudge never fired because it
  // requires !blocked — the run ended todos_open with no check ever run.
  // A missing file is routine exploration, not a denial: the model can
  // still create it, and the turn must still ask for verification.
  for (const [tool, args, response] of [
    ['read_file', { path: 'http/http.js' }, 'read_file: File not found (ENOENT): http/http.js. The path does not exist, or a parent folder is missing. Next: list what is in the workspace.'],
    ['list_dir', { path: 'http' }, 'list_dir: directory not found. File not found (ENOENT): http. The path does not exist, or a parent folder is missing.'],
  ]) {
    const state = createTaskProgress('Build a minimal HTTP server from scratch using only the node:net module');
    observeTaskTool(state, tool, args, response);
    assert.equal(state.blocked, false, `${tool} must not latch blocked`);
    assert.equal(state.inspected, true);
  }
  // And a write that fails the same way is still not counted as a change.
  const state = createTaskProgress('Build a minimal HTTP server from scratch using only the node:net module');
  observeTaskTool(state, 'write_file', { path: 'http/http.js' }, 'write_file: The path does not exist, or a parent folder is missing.');
  assert.equal(state.blocked, false);
  assert.equal(state.changed, false);
});

test('a failed search or fetch does not block the turn', () => {
  // Live 2026-12-12: fetch_url "Could not read https://…" matched
  // /could not/ and latched blocked, disarming every finish gate
  // that requires !blocked — after one blocked page the model
  // could guess and finish unchallenged (the Dec 11 T4 shape).
  for (const [tool, args, response] of [
    ['fetch_url', { url: 'https://openweathermap.org/current' }, 'Could not read https://openweathermap.org/current: socket hang up. The text reader could not get it either.'],
    ['web_search', { query: 'docs' }, 'web_search failed on every backend (DuckDuckGo: HTTP 429). No search results were retrieved.'],
  ]) {
    const state = createTaskProgress('Create weather.js using the OpenWeatherMap API');
    observeTaskTool(state, tool, args, response);
    assert.equal(state.blocked, false, `${tool} failure must not latch blocked`);
  }
});

test('a write that succeeds but reports a syntax error does not block the turn', () => {
  // Live 2026-12-11: the write tool appends its syntax report to a
  // successful write, and the "SyntaxError:" in it latched blocked, so
  // the verify nudge never fired and the run ended todos_open with no
  // check ever run — the same failure the Dec 10 read fix addressed.
  // The file is on disk, so the write still counts as a change.
  const state = createTaskProgress('Add a remove command to the todo CLI');
  observeTaskTool(state, 'write_file', { path: 'server.js' },
    'Wrote 2 lines (18 characters) to server.js.\nSyntax check failed:\nserver.js:1\nexport const x = ;\nSyntaxError: Unexpected token \';\'');
  assert.equal(state.blocked, false);
  assert.equal(state.changed, true);
});

// --- Output-artifact gate (research.md bug, 2026-12-09) ---

const RESEARCH_PROMPT = 'Research the Node.js event loop. Use web_search to find sources, open the official Node.js guide, and write a short summary with citations to the URLs you used. Save it as research.md in this folder.';

test('SAVE_AS parsing covers every phrasing variant', () => {
  const cases = [
    ['Save it as research.md', 'research.md'],
    ['save the summary as notes.md', 'notes.md'],
    ['write a short summary to research.md', 'research.md'],
    ['save the findings to docs/guide.md', 'docs/guide.md'],
    ['Save it as ./research.md in this folder.', 'research.md'],
    ['Please save it as "report.md".', 'report.md'],
    // Live 2026-12-15: the into/in phrasing named no output file, so
    // no completion gate fired on a nothing-done run.
    ['Run node --version. Then write the exact version string it printed into version.txt', 'version.txt'],
    ['put the results in results.json', 'results.json'],
  ];
  for (const [prompt, expected] of cases) {
    assert.equal(parseOutputFile(prompt), expected, prompt);
    assert.equal(createTaskProgress(prompt).outputFile, expected, prompt);
  }
});

test('SAVE_AS parsing has no false positive on negated or file-less prompts', () => {
  for (const prompt of [
    'Try reading missing.txt. Read present.txt instead. Do not create files.',
    'Do not save it as research.md, just summarize in chat.',
    'What is a JavaScript promise?',
    'Research the Node.js event loop and summarize it.',
    'write a short summary with citations to the URLs you used',
    'Save it as a summary',
  ]) {
    assert.equal(createTaskProgress(prompt).outputFile, null, prompt);
    assert.equal(parseOutputFile(prompt), null, prompt);
  }
  // The negated prompt stays non-coding too: no file was ever requested.
  assert.equal(createTaskProgress('Do not create files.').coding, false);
});

test('the exact Dec 9 research prompt is coding with research.md as its output file', () => {
  const state = createTaskProgress(RESEARCH_PROMPT);
  assert.equal(state.outputFile, 'research.md');
  assert.equal(state.outputWritten, false);
  assert.equal(state.researchTurns, 0);
  assert.equal(state.researchWrites, 0);
  assert.equal(state.coding, true);
});

test('continuation demands the named save before any coding demand', () => {
  const state = createTaskProgress(RESEARCH_PROMPT);
  const note = continuationInstruction(state);
  assert.match(note, /The task asked you to save research\.md but it does not exist yet/);
  assert.match(note, /Call write_file for it now \(first chunk only if it is long, then append_file/);
  assert.match(note, /Do not end with only a summary/);
});

test('outputWritten is set only by a successful write to the named file', () => {
  const state = createTaskProgress(RESEARCH_PROMPT);
  // A write to a different file does not satisfy the gate.
  observeTaskTool(state, 'write_file', { path: 'other.md' }, 'Wrote 3 lines to other.md.');
  assert.equal(state.outputWritten, false);
  assert.equal(state.researchWrites, 1);
  // A denied write does not satisfy it either.
  observeTaskTool(state, 'write_file', { path: 'research.md' }, 'Declined by the user.');
  assert.equal(state.outputWritten, false);
  // Nor does a failed write.
  observeTaskTool(state, 'edit_file', { path: 'research.md' }, 'Error: could not write file.');
  assert.equal(state.outputWritten, false);
  // A successful write to the bare filename does.
  observeTaskTool(state, 'write_file', { path: 'research.md' }, 'Wrote 12 lines to research.md.');
  assert.equal(state.outputWritten, true);
  assert.equal(continuationInstruction(state), null);
});

test('outputWritten accepts a basename match for a bare filename and an exact subdir path', () => {
  const bare = createTaskProgress('Save it as research.md');
  observeTaskTool(bare, 'write_file', { path: 'src/research.md' }, 'Wrote 5 lines to src/research.md.');
  assert.equal(bare.outputWritten, true);

  const nested = createTaskProgress('Save the guide to docs/guide.md');
  assert.equal(nested.outputFile, 'docs/guide.md');
  observeTaskTool(nested, 'edit_file', { path: 'guide.md' }, 'Edited guide.md.');
  assert.equal(nested.outputWritten, false, 'a bare basename must not satisfy a subdir output path');
  observeTaskTool(nested, 'multi_edit', { path: 'docs/guide.md' }, 'Edited docs/guide.md.');
  assert.equal(nested.outputWritten, true);
  // Absolute workspace paths ending in the named relative path also count.
  const absolute = createTaskProgress('Save the guide to docs/guide.md');
  observeTaskTool(absolute, 'apply_patch', { path: '/home/user/project/docs/guide.md' }, 'Patched /home/user/project/docs/guide.md.');
  assert.equal(absolute.outputWritten, true);
});

test('research turns are counted and the cap nudge fires only at the threshold', () => {
  assert.equal(RESEARCH_TURNS_BEFORE_SAVE, 6);
  const state = createTaskProgress(RESEARCH_PROMPT);
  for (let i = 0; i < RESEARCH_TURNS_BEFORE_SAVE - 1; i++) {
    observeTaskTool(state, i % 2 ? 'fetch_url' : 'web_search', { url: 'https://example.com/' + i }, 'page');
    assert.equal(state.researchTurns, i + 1);
    assert.match(
      continuationInstruction(state),
      /The task asked you to save research\.md/,
      'below the cap the save demand, not the cap nudge, fires',
    );
  }
  observeTaskTool(state, 'web_search', {}, 'results');
  assert.equal(state.researchTurns, RESEARCH_TURNS_BEFORE_SAVE);
  const note = continuationInstruction(state);
  assert.match(note, /You have gathered enough sources/);
  assert.match(note, /Write research\.md now with what you have/);
  assert.match(note, /Do not run more searches first/);
  // Once the file is written, neither nudge fires.
  observeTaskTool(state, 'write_file', { path: 'research.md' }, 'Wrote 12 lines to research.md.');
  assert.equal(continuationInstruction(state), null);
});

test('research-turn cap also fires for a coding task with no writes and no named file', () => {
  const state = createTaskProgress('Build a multi-file web app and fix the repo');
  for (let i = 0; i < RESEARCH_TURNS_BEFORE_SAVE; i++) {
    observeTaskTool(state, 'web_search', {}, 'results');
  }
  assert.equal(state.outputFile, null);
  assert.equal(state.researchWrites, 0);
  assert.match(continuationInstruction(state), /You have gathered enough sources/);
  assert.match(continuationInstruction(state), /Write the deliverable now with what you have/);
  // A successful write before the cap means the cap nudge does not fire.
  const written = createTaskProgress('Build a multi-file web app and fix the repo');
  observeTaskTool(written, 'write_file', { path: 'src/app.mjs' }, 'Wrote 12 lines to src/app.mjs.');
  for (let i = 0; i < RESEARCH_TURNS_BEFORE_SAVE; i++) {
    observeTaskTool(written, 'web_search', {}, 'results');
  }
  assert.equal(written.researchWrites, 1);
  assert.doesNotMatch(continuationInstruction(written) ?? '', /gathered enough sources/);
});
