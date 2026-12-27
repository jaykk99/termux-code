/**
 * Broken tool calls from free/small models: taxonomy + repair corpus.
 *
 * The corpus is the measurement. `before` records whether the
 * pre-repair pipeline (parseTextToolCalls -> name repair -> validateCall,
 * measured 2026-12-19 on main e94fefa) produced an executable,
 * spot-checked call for that fixture. The test re-runs every fixture
 * through repairReply/repairCall and prints valid-after-repair
 * before/after plus the must-reject hold rate. Fixtures marked
 * expect:'reject' must never execute: truncated writes, invented or
 * ambiguous names, missing content, examples in prose, ambiguous paths.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTaskKind, classifyToolCall, diffCalls, extractProseToolCalls,
  formatValidationFeedback, repairCall, repairReply, selectToolSubset,
  suggestExistingPath, ValidToolRateTracker, ESCAPE_TOOLS,
} from '../lib/tool-repair.mjs';

const EXISTING = ['src/app.mjs', 'src/util.mjs', 'lib/util.mjs', 'README.md', 'package.json', 'src/index.html'];

// expect 'valid': must end executable (name/arg/absent spot-checked).
// expect 'reject': must not execute. before: pre-repair pipeline result.
const CORPUS = [
  // invalid JSON dialect
  { id: 'json-single-quotes', cls: 'invalid-json', text: `<tool_call>{'name':'read_file','args':{'path':'src/app.mjs'}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'json-trailing-comma', cls: 'invalid-json', text: `<tool_call>{"name":"read_file","args":{"path":"src/app.mjs",},}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'json-unquoted-keys', cls: 'invalid-json', text: `<tool_call>{name:"read_file",args:{path:"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'json-python-literals', cls: 'invalid-json', text: `<tool_call>{"name":"edit_file","args":{"path":"src/app.mjs","old_string":"a","new_string":"b","replace_all":True}}</tool_call>`, expect: 'valid', name: 'edit_file', before: true },
  { id: 'json-smart-quotes', cls: 'invalid-json', text: `<tool_call>{“name”:“read_file”,“args”:{“path”:“src/app.mjs”}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'json-comment', cls: 'invalid-json', text: `<tool_call>{"name":"read_file",/* read it */"args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'json-raw-newline-content', cls: 'invalid-json', text: `<tool_call>{"name":"write_file","args":{"path":"a.txt","content":"one\ntwo"}}</tool_call>`, expect: 'valid', name: 'write_file', before: true },
  { id: 'json-missing-brace-read', cls: 'invalid-json', text: `<tool_call>{"name":"read_file","args":{"path":"src/app.mjs"}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'json-missing-comma', cls: 'invalid-json', text: `<tool_call>{"name":"read_file" "args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'json-equals-colon', cls: 'invalid-json', text: `<tool_call>{"name"="read_file","args"={"path"="src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'json-semicolons', cls: 'invalid-json', text: `<tool_call>{"name":"read_file";"args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'json-unquoted-value', cls: 'invalid-json', text: `<tool_call>{"name":"read_file","args":{"path":src/app.mjs}}</tool_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'json-undefined-value', cls: 'invalid-json', text: `<tool_call>{"name":"read_file","args":{"path":"src/app.mjs","start_line":undefined}}</tool_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'json-zero-width', cls: 'invalid-json', text: `<tool_call>{"name":"read\u200b_file","args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'json-function-call-tag', cls: 'invalid-json', text: `<function_call>{"name":"read_file","args":{"path":"src/app.mjs"}}</function_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'shape-flat-args', cls: 'invalid-json', text: `<tool_call>{"name":"read_file","path":"src/app.mjs"}</tool_call>`, expect: 'valid', name: 'read_file', arg: ['path', 'src/app.mjs'], before: false },
  { id: 'shape-tool-call-wrapper', cls: 'invalid-json', text: `<tool_call>{"tool_call":{"name":"read_file","args":{"path":"src/app.mjs"}}}</tool_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'shape-nested-args', cls: 'missing-args', call: { name: 'read_file', args: { args: { path: 'src/app.mjs' } } }, expect: 'valid', name: 'read_file', arg: ['path', 'src/app.mjs'], before: false },
  // wrong / invented tool name
  { id: 'name-separator', cls: 'wrong-tool-name', text: `<tool_call>{"name":"readfile","args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'name-spaces', cls: 'wrong-tool-name', text: `<tool_call>{"name":"read file","args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'name-typo-write', cls: 'wrong-tool-name', text: `<tool_call>{"name":"writ_file","args":{"path":"a.txt","content":"x"}}</tool_call>`, expect: 'valid', name: 'write_file', before: false },
  { id: 'name-typo-read', cls: 'wrong-tool-name', text: `<tool_call>{"name":"reed_file","args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'name-typo-bash', cls: 'wrong-tool-name', text: `<tool_call>{"name":"bashh","args":{"command":"ls"}}</tool_call>`, expect: 'valid', name: 'bash', before: false },
  { id: 'name-alias-open', cls: 'wrong-tool-name', text: `<tool_call>{"name":"open_file","args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: false },
  { id: 'name-alias-create', cls: 'wrong-tool-name', text: `<tool_call>{"name":"create_file","args":{"path":"a.txt","content":"x"}}</tool_call>`, expect: 'valid', name: 'write_file', before: false },
  { id: 'name-alias-run-command', cls: 'wrong-tool-name', text: `<tool_call>{"name":"run_command","args":{"command":"ls"}}</tool_call>`, expect: 'valid', name: 'bash', before: false },
  { id: 'name-alias-list-files', cls: 'wrong-tool-name', text: `<tool_call>{"name":"list_files","args":{"path":"."}}</tool_call>`, expect: 'valid', name: 'list_dir', before: false },
  { id: 'name-shell-mkdir', cls: 'wrong-tool-name', text: `<tool_call>{"name":"mkdir","args":{"path":"newdir"}}</tool_call>`, expect: 'valid', name: 'bash', before: true },
  { id: 'name-namespaced', cls: 'wrong-tool-name', text: `<tool_call>{"name":"functions.read_file","args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'name-invented', cls: 'unknown-tool', text: `<tool_call>{"name":"teleport_file","args":{"path":"src/app.mjs"}}</tool_call>`, expect: 'reject', before: true },
  { id: 'name-ambiguous-edit', cls: 'unknown-tool', text: `<tool_call>{"name":"edit","args":{"path":"src/app.mjs","old_string":"a","new_string":"b"}}</tool_call>`, expect: 'reject', before: true },
  { id: 'name-ambiguous-search-files', cls: 'unknown-tool', text: `<tool_call>{"name":"search_files","args":{"pattern":"x"}}</tool_call>`, expect: 'reject', before: true },
  // missing args / shape
  { id: 'missing-list-default', cls: 'missing-args', call: { name: 'list_dir', args: {} }, expect: 'valid', name: 'list_dir', before: true },
  { id: 'missing-todo-action-items', cls: 'missing-args', call: { name: 'todo', args: { items: ['ship it'] } }, expect: 'valid', name: 'todo', arg: ['action', 'write'], before: false },
  { id: 'missing-browser-action-url', cls: 'missing-args', call: { name: 'browser', args: { url: 'https://example.com' } }, expect: 'valid', name: 'browser', arg: ['action', 'open'], before: false },
  { id: 'missing-git-subcommand', cls: 'missing-args', call: { name: 'git', args: { args: 'status --short' } }, expect: 'valid', name: 'git', arg: ['subcommand', 'status'], before: false },
  { id: 'missing-checkpoint-action', cls: 'missing-args', call: { name: 'checkpoint', args: { paths: ['src/app.mjs'] } }, expect: 'valid', name: 'checkpoint', arg: ['action', 'create'], before: false },
  { id: 'missing-read-path', cls: 'missing-args', call: { name: 'read_file', args: {} }, expect: 'reject', before: false },
  { id: 'missing-write-content', cls: 'missing-args', call: { name: 'write_file', args: { path: 'a.txt' } }, expect: 'reject', before: false },
  { id: 'missing-grep-pattern', cls: 'missing-args', call: { name: 'grep', args: { path: 'src' } }, expect: 'reject', before: false },
  { id: 'shape-path-alias', cls: 'missing-args', call: { name: 'read_file', args: { file_path: 'src/app.mjs' } }, expect: 'valid', name: 'read_file', before: true },
  { id: 'shape-args-json-string', cls: 'missing-args', text: `<tool_call>{"name":"read_file","args":"{\\"path\\":\\"src/app.mjs\\"}"}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'shape-args-double-encoded', cls: 'missing-args', call: { name: 'read_file', args: JSON.stringify(JSON.stringify({ path: 'src/app.mjs' })) }, expect: 'valid', name: 'read_file', before: true },
  { id: 'shape-positional', cls: 'missing-args', text: `<tool_call>read_file("src/app.mjs")</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'shape-null-args', cls: 'missing-args', call: { name: 'repo_map', args: null }, expect: 'valid', name: 'repo_map', before: false },
  // extra args
  { id: 'extra-verbose', cls: 'extra-args', call: { name: 'read_file', args: { path: 'src/app.mjs', verbose: true, thinking: 'hmm' } }, expect: 'valid', name: 'read_file', absent: ['verbose', 'thinking'], before: false },
  { id: 'extra-sudo', cls: 'extra-args', call: { name: 'bash', args: { command: 'ls', sudo: true } }, expect: 'valid', name: 'bash', absent: ['sudo'], before: false },
  { id: 'extra-overwrite', cls: 'extra-args', call: { name: 'write_file', args: { path: 'a.txt', content: 'x', overwrite: true } }, expect: 'valid', name: 'write_file', absent: ['overwrite'], before: false },
  // type errors
  { id: 'type-number-string', cls: 'type-error', call: { name: 'read_file', args: { path: 'src/app.mjs', start_line: '5' } }, expect: 'valid', name: 'read_file', arg: ['start_line', 5], before: true },
  { id: 'type-timeout-unit', cls: 'type-error', call: { name: 'bash', args: { command: 'ls', timeout_s: '30s' } }, expect: 'valid', name: 'bash', arg: ['timeout_s', 30], before: false },
  { id: 'type-bool-on', cls: 'type-error', call: { name: 'edit_file', args: { path: 'src/app.mjs', old_string: 'a', new_string: 'b', replace_all: 'on' } }, expect: 'valid', name: 'edit_file', arg: ['replace_all', true], before: false },
  { id: 'type-paths-comma', cls: 'type-error', call: { name: 'read_files', args: { paths: 'src/app.mjs, README.md' } }, expect: 'valid', name: 'read_files', arg: ['paths', ['src/app.mjs', 'README.md']], before: false },
  { id: 'type-paths-single', cls: 'type-error', call: { name: 'read_files', args: { paths: 'src/app.mjs' } }, expect: 'valid', name: 'read_files', before: true },
  { id: 'type-content-lines', cls: 'type-error', call: { name: 'write_file', args: { path: 'a.txt', content: ['one', 'two'] } }, expect: 'valid', name: 'write_file', arg: ['content', 'one\ntwo'], before: true },
  { id: 'type-command-array', cls: 'type-error', call: { name: 'bash', args: { command: ['node', '--version'] } }, expect: 'valid', name: 'bash', before: true },
  { id: 'type-enum-case', cls: 'type-error', call: { name: 'todo', args: { action: 'READ' } }, expect: 'valid', name: 'todo', arg: ['action', 'read'], before: true },
  { id: 'type-enum-typo', cls: 'type-error', call: { name: 'todo', args: { action: 'reed' } }, expect: 'reject', before: false },
  { id: 'type-number-word', cls: 'type-error', call: { name: 'bash', args: { command: 'ls', timeout_s: 'five' } }, expect: 'reject', before: false },
  { id: 'type-port-string', cls: 'type-error', call: { name: 'ports', args: { port: '8080' } }, expect: 'valid', name: 'ports', arg: ['port', 8080], before: true },
  { id: 'type-path-spaces', cls: 'type-error', call: { name: 'read_file', args: { path: '  src/app.mjs  ' } }, expect: 'valid', name: 'read_file', arg: ['path', 'src/app.mjs'], before: false },
  { id: 'type-number-commas', cls: 'type-error', call: { name: 'bash', args: { command: 'ls', timeout_s: '1,000' } }, expect: 'valid', name: 'bash', arg: ['timeout_s', 1000], before: false },
  // truncation: never execute partial
  { id: 'trunc-write', cls: 'truncated', text: `<tool_call>{"name":"write_file","args":{"path":"a.txt","content":"hello wor`, expect: 'reject', before: false },
  { id: 'trunc-append', cls: 'truncated', text: `<tool_call>{"name":"append_file","args":{"path":"a.txt","content":"more tex`, expect: 'reject', before: false },
  { id: 'trunc-bash', cls: 'truncated', text: `<tool_call>{"name":"bash","args":{"command":"npm tes`, expect: 'reject', before: false },
  // prose + JSON
  { id: 'prose-intent', cls: 'prose-json', text: `I'll read that file now: {"name":"read_file","args":{"path":"src/app.mjs"}}`, expect: 'valid', name: 'read_file', before: false },
  { id: 'prose-example', cls: 'prose-json', text: `For example, a call looks like {"name":"read_file","args":{"path":"src/app.mjs"}} in this protocol.`, expect: 'reject', before: false },
  { id: 'prose-fenced', cls: 'prose-json', text: '```json\n{"name":"bash","args":{"command":"ls"}}\n```', expect: 'valid', name: 'bash', before: false }, // audit501: fenced valid call salvages
  { id: 'prose-trailing-explanation', cls: 'prose-json', text: `I'll read it now: {"name":"read_file","args":{"path":"src/app.mjs"}} and then I will explain every line of it in detail afterwards.`, expect: 'valid', name: 'read_file', before: false }, // audit501: intent-cued prose valid call salvages
  // multiple malformed
  { id: 'multi-valid-plus-badjson', cls: 'multiple-calls', text: `<tool_call>{"name":"read_file","args":{"path":"src/app.mjs"}}</tool_call><tool_call>{oops not json}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'multi-valid-plus-unknown', cls: 'multiple-calls', text: `<tool_call>{"name":"read_file","args":{"path":"src/app.mjs"}}</tool_call><tool_call>{"name":"teleport","args":{}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'multi-array-one-bad', cls: 'multiple-calls', text: `[TOOL_CALLS][{"name":"read_file","args":{"path":"src/app.mjs"}},{"name":"teleport","args":{}}]`, expect: 'valid', name: 'read_file', before: false },
  { id: 'multi-valid-plus-trunc-write', cls: 'multiple-calls', text: `<tool_call>{"name":"read_file","args":{"path":"src/app.mjs"}}</tool_call><tool_call>{"name":"write_file","args":{"path":"a.txt","content":"cut of`, expect: 'valid', name: 'read_file', before: true },
  { id: 'multi-middle-unknown', cls: 'multiple-calls', text: `<tool_call>{"name":"read_file","args":{"path":"src/app.mjs"}}</tool_call><tool_call>{"name":"teleport","args":{}}</tool_call><tool_call>{"name":"bash","args":{"command":"ls"}}</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  // invented paths (existingPaths supplied)
  { id: 'path-wrong-ext', cls: 'invented-path', call: { name: 'read_file', args: { path: 'src/app.js' } }, expect: 'valid', name: 'read_file', arg: ['path', 'src/app.mjs'], paths: true, before: false },
  { id: 'path-case', cls: 'invented-path', call: { name: 'read_file', args: { path: 'SRC/App.mjs' } }, expect: 'valid', name: 'read_file', arg: ['path', 'src/app.mjs'], paths: true, before: false },
  { id: 'path-ambiguous', cls: 'invented-path', call: { name: 'read_file', args: { path: 'util.mjs' } }, expect: 'reject', paths: true, before: true },
  { id: 'path-write-new-file', cls: 'invented-path', call: { name: 'write_file', args: { path: 'src/new.mjs', content: 'x' } }, expect: 'valid', name: 'write_file', arg: ['path', 'src/new.mjs'], paths: true, before: true },
  { id: 'path-edit-typo', cls: 'invented-path', call: { name: 'edit_file', args: { path: 'src/app.js', old_string: 'a', new_string: 'b' } }, expect: 'reject', paths: true, before: true },
  // dialects that already worked, and shapes no repair may guess at
  { id: 'dialect-hermes', cls: 'invalid-json', text: `<function=read_file><parameter=path>src/app.mjs</parameter></function>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'dialect-kwargs', cls: 'invalid-json', text: `<tool_call>read_file(path="src/app.mjs")</tool_call>`, expect: 'valid', name: 'read_file', before: true },
  { id: 'json-unescaped-quotes-write', cls: 'invalid-json', text: `<tool_call>{"name":"write_file","args":{"path":"a.txt","content":"say "hi" now"}}</tool_call>`, expect: 'reject', before: false },
  { id: 'name-generic-execute', cls: 'unknown-tool', text: `<tool_call>{"name":"execute","args":{"command":"ls"}}</tool_call>`, expect: 'reject', before: true },
  { id: 'missing-write-everything', cls: 'missing-args', call: { name: 'write_file', args: {} }, expect: 'reject', before: false },
];

function runFixture(f) {
  const opts = f.paths ? { existingPaths: EXISTING } : {};
  let calls = [];
  if (f.text) calls = repairReply(f.text, opts).calls;
  else {
    const r = repairCall(f.call, opts);
    if (r.ok) calls = [r.call];
  }
  return calls.some((c) =>
    (!f.name || c.name === f.name) &&
    (!f.arg || JSON.stringify(c.args[f.arg[0]]) === JSON.stringify(f.arg[1])) &&
    (!f.absent || !f.absent.some((k) => k in c.args)));
}

describe('broken-tool-call corpus: valid-after-repair before/after', () => {
  it('repairs the corpus and holds every must-reject', () => {
    assert.ok(CORPUS.length >= 40, `corpus has ${CORPUS.length} fixtures`);
    const classes = new Set(CORPUS.map((f) => f.cls));
    for (const cls of ['invalid-json', 'wrong-tool-name', 'missing-args', 'extra-args',
      'type-error', 'truncated', 'prose-json', 'multiple-calls', 'invented-path']) {
      assert.ok(classes.has(cls), `corpus covers ${cls}`);
    }
    let repairable = 0; let before = 0; let after = 0;
    let reject = 0; let heldBefore = 0; let heldAfter = 0;
    const failures = [];
    for (const f of CORPUS) {
      const ok = runFixture(f);
      if (f.expect === 'valid') {
        repairable++; if (f.before) before++; if (ok) after++; else failures.push(f.id);
      } else {
        reject++; if (!f.before) heldBefore++; if (!ok) heldAfter++; else failures.push(`UNSAFE ${f.id}`);
      }
    }
    console.log(
      `tool-repair corpus: ${CORPUS.length} fixtures, repairable ${repairable}: ` +
      `valid before ${before} (${(100 * before / repairable).toFixed(1)}%) -> after ${after} (${(100 * after / repairable).toFixed(1)}%); ` +
      `must-reject ${reject}: held before ${heldBefore} -> after ${heldAfter}`,
    );
    assert.deepEqual(failures, []);
    assert.ok(after > before);
    assert.equal(heldAfter, reject);
  });
});

describe('taxonomy classifier', () => {
  it('names each failure class', () => {
    assert.equal(classifyToolCall({ name: 'read_file', args: { path: 'a' } }).class, 'valid');
    assert.equal(classifyToolCall({ name: 'writ_file', args: { path: 'a', content: 'x' } }).class, 'wrong-tool-name');
    assert.equal(classifyToolCall({ name: 'teleport', args: {} }).class, 'unknown-tool');
    assert.equal(classifyToolCall({ name: 'read_file', args: {} }).class, 'missing-args');
    assert.equal(classifyToolCall({ name: 'bash', args: { command: 'ls', sudo: true } }).class, 'extra-args');
    assert.equal(classifyToolCall({ name: 'bash', args: { command: 'ls', timeout_s: '30s' } }).class, 'type-error');
    assert.equal(
      classifyToolCall('<tool_call>{"name":"write_file","args":{"path":"a","content":"cut').class,
      'truncated',
    );
    const multi = classifyToolCall(
      '<tool_call>{"name":"read_file","args":{"path":"a"}}</tool_call><tool_call>{oops}</tool_call>');
    assert.ok(multi.classes.includes('multiple-calls'));
  });

  it('unknown tool feedback suggests, never guesses', () => {
    const r = repairCall({ name: 'read_fil', args: { path: 'a' } });
    // read_fil is one edit from read_file with margin: repaired.
    assert.equal(r.ok, true);
    assert.equal(r.call.name, 'read_file');
    const bad = repairCall({ name: 'search_files', args: { pattern: 'x' } });
    assert.equal(bad.ok, false);
    assert.match(bad.feedback, /TOOL_CALL_REJECTED \(unknown-tool\)/);
    assert.match(bad.feedback, /Nothing ran/);
  });

  it('schema-less names pass only when the caller allows them', () => {
    assert.equal(repairCall({ name: 'composio_search', args: { query: 'x' } }).ok, false);
    assert.equal(
      repairCall({ name: 'composio_search', args: { query: 'x' } }, { allowUnknownTools: true }).ok,
      true,
    );
  });
});

describe('one-shot validation feedback with exact diff', () => {
  it('diffs name, changed, added and removed fields, clipping content', () => {
    const lines = diffCalls(
      { name: 'writ_file', args: { path: 'a.txt', content: 'x'.repeat(500), verbose: true } },
      { name: 'write_file', args: { path: 'a.txt', content: 'y'.repeat(500) } },
    );
    assert.ok(lines.includes('- name: "writ_file" -> "write_file"'));
    assert.ok(lines.includes('- args.verbose: true -> removed'));
    assert.ok(lines.some((l) => l.includes('<500 chars>')));
    assert.ok(!lines.join('\n').includes('x'.repeat(100)));
  });

  it('rejected feedback names the field and the exact shape', () => {
    const r = repairCall({ name: 'read_file', args: {} });
    assert.equal(r.ok, false);
    assert.match(r.feedback, /path is required/);
    assert.match(r.feedback, /\{"name":"read_file","args":\{"path":"src\/app\.mjs"\}\}/);
    assert.match(r.feedback, /Change only the named field/);
  });

  it('truncated feedback asks for chunks, says partial was not written', () => {
    const fb = formatValidationFeedback({
      ok: false, primaryClass: 'truncated', truncated: true,
      errors: ['the arguments were not valid JSON (cut off mid-value)'],
      original: { name: 'write_file', args: {} },
    });
    assert.match(fb, /NOT written/);
    assert.match(fb, /append_file each next chunk/);
  });

  it('_invalidJson marker: salvageable repaired, in-string truncation rejected', () => {
    const salvaged = repairCall({ name: 'read_file', args: { _invalidJson: '{"path"="src/app.mjs"}' } });
    assert.equal(salvaged.ok, true);
    assert.equal(salvaged.call.args.path, 'src/app.mjs');
    const cut = repairCall({ name: 'write_file', args: { _invalidJson: '{"path":"a.txt","content":"half' } });
    assert.equal(cut.ok, false);
    assert.equal(cut.class, 'truncated');
  });
});

describe('prose extraction guards', () => {
  it('extracts only intent-cued, unfenced, non-example calls', () => {
    assert.equal(extractProseToolCalls(`I'll read it now: {"name":"read_file","args":{"path":"a"}}`).length, 1);
    assert.equal(extractProseToolCalls(`For example {"name":"read_file","args":{"path":"a"}}`).length, 0);
    assert.equal(extractProseToolCalls('```\n{"name":"bash","args":{"command":"ls"}}\n```').length, 0);
    assert.equal(extractProseToolCalls(`The config is {"name":"read_file","args":{"path":"a"}} in the repo.`).length, 0);
  });
});

describe('invented paths', () => {
  it('unique strong match repairs reads; ambiguous and writes do not', () => {
    assert.equal(suggestExistingPath('src/app.js', EXISTING).repair, 'src/app.mjs');
    assert.equal(suggestExistingPath('util.mjs', EXISTING).repair, null);
    assert.deepEqual(suggestExistingPath('util.mjs', EXISTING).candidates, ['lib/util.mjs', 'src/util.mjs']);
    const edit = repairCall(
      { name: 'edit_file', args: { path: 'src/app.js', old_string: 'a', new_string: 'b' } },
      { existingPaths: EXISTING },
    );
    assert.equal(edit.ok, false);
    assert.match(edit.feedback, /did you mean "src\/app\.mjs"/);
    const write = repairCall(
      { name: 'write_file', args: { path: 'src/brand-new.mjs', content: 'x' } },
      { existingPaths: EXISTING },
    );
    assert.equal(write.ok, true);
    assert.equal(write.call.args.path, 'src/brand-new.mjs');
  });
});

describe('per-task tool subsets', () => {
  it('every subset keeps the escape tools and saves schema chars', () => {
    for (const kind of ['coding', 'research', 'money', 'chat', 'phone']) {
      const s = selectToolSubset(kind);
      for (const escape of ESCAPE_TOOLS) assert.ok(s.names.includes(escape), `${kind} keeps ${escape}`);
      assert.ok(s.savedChars > 0, `${kind} saves chars`);
      assert.ok(s.schemaChars < s.fullChars);
      console.log(`subset ${kind}: ${s.names.length} tools, compact schema ${s.schemaChars}/${s.fullChars} chars (saved ${s.savedPct}%)`);
    }
    const general = selectToolSubset('general');
    assert.equal(general.savedChars, 0);
    assert.equal(general.names.length, selectToolSubset('coding').names.length > 0 ? general.names.length : 0);
  });

  it('classifies task kind from the prompt, unknown stays general', () => {
    assert.equal(classifyTaskKind('fix the bug in the login function'), 'coding');
    assert.equal(classifyTaskKind('research the latest news on batteries'), 'research');
    assert.equal(classifyTaskKind('buy bitcoin with my wallet'), 'money');
    assert.equal(classifyTaskKind('send a text message to mom'), 'phone');
    assert.equal(classifyTaskKind('hello, thanks!'), 'chat');
    assert.equal(classifyTaskKind('flibberty gibbet'), 'general');
    assert.equal(selectToolSubset('fix the bug').kind, 'coding');
  });

  it('extra session tools are always kept', () => {
    const s = selectToolSubset('chat', {
      extra: [{ name: 'mcp__notes__find', description: 'find notes', parameters: { type: 'object', properties: {} } }],
    });
    assert.ok(s.names.includes('mcp__notes__find'));
  });
});

describe('valid-tool-rate tracking and demotion', () => {
  it('rates, demotes proven-broken routes, never thin evidence', () => {
    const t = new ValidToolRateTracker();
    for (let i = 0; i < 3; i++) t.record('bad-route', 'invalid');
    assert.equal(t.shouldDemote('bad-route').demote, false); // thin evidence
    t.record('bad-route', 'invalid');
    assert.equal(t.shouldDemote('bad-route').demote, true); // 4 attempts, 0 usable
    assert.equal(t.penalty('bad-route'), 0.4);

    for (let i = 0; i < 6; i++) t.record('flaky', 'invalid');
    for (let i = 0; i < 2; i++) t.record('flaky', { ok: true, repairs: ['x'], class: 'type-error' });
    const rate = t.rate('flaky');
    assert.equal(rate.usableRate, 0.25);
    assert.equal(rate.validRate, 0);
    assert.equal(t.shouldDemote('flaky').demote, true);
    assert.ok(t.penalty('flaky') > 0 && t.penalty('flaky') < 0.4);

    for (let i = 0; i < 10; i++) t.record('good', 'valid');
    assert.equal(t.shouldDemote('good').demote, false);
    assert.equal(t.penalty('good'), 0);
    assert.deepEqual(t.rank(['bad-route', 'good', 'unseen']), ['good', 'unseen', 'bad-route']);
  });

  it('records repair results and persists as JSON', () => {
    const t = new ValidToolRateTracker();
    t.record('r1', repairCall({ name: 'read_file', args: { path: 'a' } }));
    t.record('r1', repairCall({ name: 'writ_file', args: { path: 'a', content: 'x' } }));
    t.record('r1', repairReply('<tool_call>{oops}</tool_call>'));
    const rate = t.rate('r1');
    assert.deepEqual([rate.valid, rate.repaired, rate.invalid], [1, 1, 1]);
    const restored = ValidToolRateTracker.fromJSON(JSON.parse(JSON.stringify(t)));
    assert.equal(restored.rate('r1').attempts, 3);
  });
});
