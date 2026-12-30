/**
 * Tool definitions are the model's manual, and argument validation is the
 * gate before anything runs. These tests keep both honest: every tool states
 * a purpose, when to use it, when not to, and a worked call; every argument
 * has a type and a description; a bad argument produces ONE repair
 * instruction containing an exact minimal valid call.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_SCHEMA } from '../lib/tools.mjs';
import {
  validateToolArgs,
  validateCall,
  minimalExample,
  exampleCall,
  looksTruncatedJson,
  toolSchema,
} from '../lib/tool-schema.mjs';

describe('every tool definition is a usable manual', () => {
  for (const tool of TOOL_SCHEMA) {
    it(`${tool.name} documents purpose, usage, avoidance and an example`, () => {
      assert.equal(typeof tool.description, 'string');
      assert.match(tool.description, /^Purpose: .+\./, tool.name);
      assert.match(tool.description, /Use when: /, tool.name);
      assert.match(tool.description, /Do not use when: /, tool.name);
      assert.ok(
        tool.description.includes(`Example: {"name":"${tool.name}","args":`),
        `${tool.name} needs a complete worked call`,
      );
      assert.ok(Array.isArray(tool.parameters.required), `${tool.name} required is an array`);
      assert.equal(tool.parameters.type, 'object');
      for (const key of tool.parameters.required) {
        assert.ok(tool.parameters.properties[key], `${tool.name}.${key} is required but not declared`);
      }
      for (const [key, prop] of Object.entries(tool.parameters.properties)) {
        assert.ok(prop.description, `${tool.name}.${key} has no description`);
        // http_request.json accepts any JSON value, so it is the one property
        // deliberately declared without a single type.
        if (!(tool.name === 'http_request' && key === 'json')) {
          assert.ok(prop.type || prop.enum, `${tool.name}.${key} has no type or enum`);
        }
      }
    });
  }

  it('ships the image reader and the first-class search tools', () => {
    for (const name of ['read_image', 'glob', 'grep', 'web_search', 'fetch_url', 'task', 'process']) {
      assert.ok(toolSchema(name), `${name} is registered`);
    }
  });
});

describe('validateToolArgs', () => {
  it('rejects a missing required argument with one repair instruction', () => {
    const got = validateToolArgs('read_file', {});
    assert.equal(got.ok, false);
    assert.match(got.errors.join(' '), /path is required \(string\)/);
    assert.match(got.instruction, /^INVALID_ARGS: read_file:/);
    assert.match(got.instruction, /Nothing ran/);
    assert.ok(got.instruction.includes(exampleCall('read_file')), got.instruction);
  });

  it('the example in the repair instruction is valid JSON that passes validation', () => {
    for (const tool of TOOL_SCHEMA) {
      const example = minimalExample(tool.name);
      const parsed = JSON.parse(JSON.stringify(example));
      const check = validateToolArgs(tool.name, parsed);
      assert.equal(check.ok, true, `${tool.name}: ${check.errors.join('; ')}`);
    }
  });

  // Rocket, 2026-12-12: a wrong-but-unambiguous argument is repaired by
  // the CLI, never bounced as INVALID_ARGS — each bounce costs a full
  // model round-trip on the free backends. Only a value with no reading
  // as the declared type still errors.
  it('coerces a number where a string belongs, rejects an object', () => {
    const got = validateToolArgs('read_file', { path: 7 });
    assert.equal(got.ok, true, got.errors.join('; '));
    assert.equal(got.value.path, '7');
    const bad = validateToolArgs('read_file', { path: { name: 'a.mjs' } });
    assert.equal(bad.ok, false);
    assert.match(bad.errors[0], /path must be a string/);
  });

  // Live 2026-12-10: the todo_write schema required object items, so the
  // validator rejected plain-string items with INVALID_ARGS before
  // validateTodos could coerce them to pending. The schema leaves items
  // open (like the todo tool); validation of each item is validateTodos'.
  it('todo_write accepts plain-string items through the schema', () => {
    const got = validateToolArgs('todo_write', {
      items: ['Create index.html', { content: 'Verify it', status: 'pending' }],
    });
    assert.equal(got.ok, true, got.errors.join('; '));
  });

  it('normalises a numeric string and truncates a fraction for an integer', () => {
    const ok = validateToolArgs('read_file', { path: 'a.mjs', start_line: '2' });
    assert.equal(ok.ok, true);
    assert.equal(ok.value.start_line, 2);
    const frac = validateToolArgs('read_file', { path: 'a.mjs', start_line: 2.5 });
    assert.equal(frac.ok, true, frac.errors.join('; '));
    assert.equal(frac.value.start_line, 2);
    // Below the minimum clamps to it instead of failing.
    const low = validateToolArgs('read_file', { path: 'a.mjs', start_line: 0 });
    assert.equal(low.ok, true, low.errors.join('; '));
    assert.equal(low.value.start_line, 1);
  });

  it('coerces unambiguous boolean spellings, rejects the rest', () => {
    for (const [sent, expected] of [['true', true], ['False', false], ['yes', true], ['no', false], [1, true], [0, false]]) {
      const got = validateToolArgs('grep', { pattern: 'x', literal: sent });
      assert.equal(got.ok, true, `${sent}: ${got.errors.join('; ')}`);
      assert.equal(got.value.literal, expected, String(sent));
    }
    const bad = validateToolArgs('grep', { pattern: 'x', literal: 'maybe' });
    assert.equal(bad.ok, false);
    assert.match(bad.errors[0], /literal must be true or false/);
  });

  it('enforces enums', () => {
    const got = validateToolArgs('todo', { action: 'delete' });
    assert.equal(got.ok, false);
    assert.match(got.errors[0], /action must be one of "read", "write", "add", "done", "clear"/);
  });

  it('maps unambiguous enum synonyms instead of rejecting them', () => {
    // Live 2026-12-16: todo action "complete" burned a correction round-trip.
    const got = validateToolArgs('todo', { action: 'complete', index: 1 });
    assert.equal(got.ok, true);
    assert.equal(got.value.action, 'done');
    const listed = validateToolArgs('todo', { action: 'list' });
    assert.equal(listed.ok, true);
    assert.equal(listed.value.action, 'read');
  });

  it('suggests the closest enum value for a near-miss', () => {
    const got = validateToolArgs('todo', { action: 'writ' });
    assert.equal(got.ok, false);
    assert.match(got.errors[0], /did you mean "write"\?/);
    const far = validateToolArgs('todo', { action: 'delete' });
    assert.doesNotMatch(far.errors[0], /did you mean/);
  });

  it('maps recon_anything alias actions to their canonical action before the enum check', () => {
    // Live 2026-12-10: a model sending action "scan" got INVALID_ARGS,
    // because validation ran before the tool's own alias mapping.
    for (const [sent, expected] of [
      ['scan', 'start_scan'], ['start', 'start_scan'], ['run', 'start_scan'],
      ['status', 'scan_status'], ['continue', 'scan_status'], ['resume', 'scan_status'],
      ['vulns', 'findings'], ['results', 'findings'],
      ['list', 'list_scans'], ['ping', 'health'],
      ['Start Scan', 'start_scan'], ['STARTSCAN', 'start_scan'],
    ]) {
      const got = validateToolArgs('recon_anything', { action: sent, targets: 'example.com' });
      assert.equal(got.ok, true, `${sent}: ${got.errors.join('; ')}`);
      assert.equal(got.value.action, expected, sent);
    }
  });

  it('leaves canonical recon_anything actions untouched', () => {
    for (const action of ['health', 'plugins', 'start_scan', 'scan_status', 'findings', 'list_scans']) {
      const got = validateToolArgs('recon_anything', { action });
      assert.equal(got.ok, true, action);
      assert.equal(got.value.action, action);
    }
  });

  it('coerces an invented recon_anything mode to passive and stashes the original', () => {
    // Live 2026-12-11: a model sending mode "cc_dump_to_crypto" got
    // INVALID_ARGS, because mode reads like "what kind of scan".
    const got = validateToolArgs('recon_anything', { action: 'start_scan', targets: 'example.com', mode: 'cc_dump_to_crypto' });
    assert.equal(got.ok, true, got.errors.join('; '));
    assert.equal(got.value.mode, 'passive');
    assert.equal(got.value._mode_coerced_from, 'cc_dump_to_crypto');
    // Canonical modes and a missing mode are untouched.
    for (const mode of ['passive', 'active']) {
      const kept = validateToolArgs('recon_anything', { action: 'start_scan', targets: 'example.com', mode });
      assert.equal(kept.ok, true, mode);
      assert.equal(kept.value.mode, mode);
      assert.equal(kept.value._mode_coerced_from, undefined);
    }
    const missing = validateToolArgs('recon_anything', { action: 'start_scan', targets: 'example.com' });
    assert.equal(missing.ok, true);
    assert.equal(missing.value.mode, undefined);
    // Case-only difference normalises without a coercion note.
    const cased = validateToolArgs('recon_anything', { action: 'start_scan', targets: 'example.com', mode: 'Passive' });
    assert.equal(cased.ok, true);
    assert.equal(cased.value.mode, 'passive');
    assert.equal(cased.value._mode_coerced_from, undefined);
  });

  it('rejects a genuinely unknown recon_anything action and names the valid ones', () => {
    const got = validateToolArgs('recon_anything', { action: 'explode' });
    assert.equal(got.ok, false);
    assert.match(got.errors[0], /action must be one of "health", "plugins", "start_scan", "scan_status", "findings", "list_scans"/);
    assert.doesNotMatch(got.errors[0], /did you mean/);
    const near = validateToolArgs('recon_anything', { action: 'heath' });
    assert.equal(near.ok, false);
    assert.match(near.errors[0], /did you mean "health"\?/);
  });

  it('wraps a bare array item, truncates past the cap, coerces item types', () => {
    const single = validateToolArgs('read_files', { paths: 'a.mjs' });
    assert.equal(single.ok, true, single.errors.join('; '));
    assert.deepEqual(single.value.paths, ['a.mjs']);

    const many = validateToolArgs('read_files', { paths: Array.from({ length: 9 }, (_, i) => `f${i}.mjs`) });
    assert.equal(many.ok, true, many.errors.join('; '));
    assert.equal(many.value.paths.length, 8);

    const wrongItem = validateToolArgs('read_files', { paths: ['a.mjs', 2] });
    assert.equal(wrongItem.ok, true, wrongItem.errors.join('; '));
    assert.deepEqual(wrongItem.value.paths, ['a.mjs', '2']);
  });

  it('drops extra keys a model invents instead of passing them through', () => {
    // An invented argument has no agreed meaning (bash {sudo:true}
    // must never reach the tool); the drop is reported, not silent.
    const got = validateToolArgs('list_dir', { path: '.', n: 4 });
    assert.equal(got.ok, true);
    assert.equal('n' in got.value, false);
    assert.deepEqual(got.dropped, ['n']);
    const bash = validateToolArgs('bash', { command: 'ls', sudo: true });
    assert.equal(bash.ok, true);
    assert.equal('sudo' in bash.value, false);
  });

  it('an unknown tool is named as such, not validated silently', () => {
    const got = validateToolArgs('mystery_tool', {});
    assert.equal(got.ok, false);
    assert.match(got.instruction, /^UNKNOWN_TOOL: mystery_tool/);
  });
});

describe('validateCall — bad JSON is repaired once, never half-run', () => {
  it('detects truncation', () => {
    assert.equal(looksTruncatedJson('{"command":"echo hi"'), true);
    assert.equal(looksTruncatedJson('{"a":[1,2'), true);
    assert.equal(looksTruncatedJson('{"a":1}'), false);
    assert.equal(looksTruncatedJson('{"a":"}"}'), false);
  });

  it('explains cut-off JSON and asks for a smaller complete call', () => {
    const got = validateCall({ name: 'write_file', args: { _invalidJson: '{"path":"a.txt","content":"line one' } });
    assert.equal(got.ok, false);
    assert.match(got.instruction, /not valid JSON \(they stop mid-value/);
    assert.match(got.instruction, /Nothing ran/);
    assert.match(got.instruction, /append_file each next chunk/);
    assert.ok(got.instruction.includes('{"name":"write_file","args":{"path":"src/app.mjs","content":"the full file text"}}'), got.instruction);
  });

  it('explains malformed-but-complete JSON without the truncation wording', () => {
    const got = validateCall({ name: 'bash', args: { _invalidJson: "{'command':'ls'}" } });
    assert.equal(got.ok, false);
    assert.match(got.instruction, /not valid JSON/);
    assert.doesNotMatch(got.instruction, /cut off/);
  });

  it('returns the normalised recon_anything action in value', () => {
    const got = validateCall({ name: 'recon_anything', args: { action: 'scan', targets: 'example.com' } });
    assert.equal(got.ok, true, got.errors.join('; '));
    assert.equal(got.value.action, 'start_scan');
  });
});

it('blocks malformed JSON for connected and schema-less tools without echoing contents', () => {
  const cases = [
    ['write_file', undefined],
    ['mcp__fixture__find_notes', [{
      name: 'mcp__fixture__find_notes', parameters: { type: 'object', properties: {query: {type:'string'}} },
    }]],
    ['connected_tool_without_local_schema', undefined],
  ];
  for (const [name, schemas] of cases) {
    const got = validateCall({ name, args: {_invalidJson: '{"query":"private-fixture-content'} }, schemas);
    assert.equal(got.ok, false, name);
    assert.match(got.instruction, /Nothing ran/);
    assert.doesNotMatch(got.instruction, /private-fixture-content/);
    assert.deepEqual(got.value, {});
  }
});
