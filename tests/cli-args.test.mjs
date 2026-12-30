/**
 * Tests for lib/cli-args.mjs — the pure argument parser and the approval
 * policy that decides whether an unattended run may write.
 * Run: node --test tests/
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, approvalModeFor, pickModel, modelPinSuggestions, filterModelPicker, deniedNote, DEFAULT_STEPS, stepBudgetFor, subagentStepBudget, USAGE } from '../lib/cli-args.mjs';

describe('parseArgs()', () => {
  it('accepts free-only for interactive and one-shot inference', () => {
    assert.equal(parseArgs([]).freeOnly, false);
    assert.equal(parseArgs(['--free-only']).freeOnly, true);
    const opts = parseArgs(['--free-only', '-p', 'check my receipts']);
    assert.equal(opts.freeOnly, true);
    assert.equal(opts.prompt, 'check my receipts');
  });

  it('accepts --uncensored-only to disable normal failover routes for the run', () => {
    assert.equal(parseArgs([]).uncensoredOnly, false);
    assert.equal(parseArgs(['--uncensored-only']).uncensoredOnly, true);
    assert.match(USAGE, /--uncensored-only/);
  });

  it('leaves the interactive default alone when there are no arguments', () => {
    const opts = parseArgs([]);
    assert.deepEqual(
      { ...opts, error: undefined },
      {
        help: false,
        version: false,
        prompt: null,
        model: null,
        cwd: null,
        freeOnly: false,
        uncensoredOnly: false,
        allModels: false,
        listModels: false,
        listModelsAll: false,
        debugTools: false,
        yes: false,
        approveCommands: false,
        ask: false,
        json: false,
        verbose: false,
        quiet: false,
        session: null,
        resume: false,
        resumeId: null,
        continue: false,
        maxTurns: null,
        allowedTools: null,
        outputFormat: null,
        print: false,
        noWorktree: false,
        worktree: false,
        maxSteps: null,
        timeout: null, providerWait: null, outageWait: null,
        waitForReset: false,
        buildBudget: null,
        autopilot: false,
        forMs: null,
        commit: false,
        noCommit: false,
        allowTools: null,
        denyTools: null,
        permissionMode: null,
        scripted: false,
        error: undefined,
      }
    );
    assert.equal(opts.error, null);
  });

  it('reads --allow-tools / --deny-tools as run-only tool lists', () => {
    assert.equal(parseArgs(['--allow-tools', 'run_tests']).allowTools, 'run_tests');
    assert.equal(parseArgs(['--deny-tools=bash,write_file']).denyTools, 'bash,write_file');
    assert.equal(parseArgs([]).allowTools, null);
    assert.equal(parseArgs([]).denyTools, null);
    assert.match(USAGE, /--allow-tools/);
    assert.match(USAGE, /--deny-tools/);
  });

  it('reads --approve-commands as a run-only shell approval', () => {
    assert.equal(parseArgs(['--approve-commands']).approveCommands, true);
    assert.equal(parseArgs([]).approveCommands, false);
    assert.match(USAGE, /--approve-commands/);
  });

  it('reads --resume / -r, and starts fresh without it', () => {
    // Fresh is the default: resuming the newest session on every start made a
    // new prompt continue the previous task instead of starting one.
    assert.equal(parseArgs(['--resume']).resume, true);
    assert.equal(parseArgs(['-r']).resume, true);
    assert.equal(parseArgs([]).resume, false);
    assert.match(USAGE, /--resume/);
  });

  it('accepts legacy reasoning flags and documents adaptive planning', () => {
    const opts = parseArgs(['-t', '--think', '--deep', '--reasoning=deep', '-p', 'review this']);
    assert.equal(opts.error, null);
    assert.deepEqual(opts, parseArgs(['-p', 'review this']));
    assert.match(USAGE, /adapts planning and verification effort/);
    assert.doesNotMatch(USAGE, /--(?:think|deep|reasoning)\b/);
  });

  it('stepBudgetFor() uses the default ceiling or the explicit -n', () => {
    assert.equal(stepBudgetFor({}), DEFAULT_STEPS);
    assert.equal(stepBudgetFor(parseArgs(['--deep'])), DEFAULT_STEPS);
    assert.equal(stepBudgetFor(parseArgs(['-n', '7'])), 7);
    assert.equal(stepBudgetFor({ maxSteps: 0 }), DEFAULT_STEPS);
  });

  it('help explains the live Step x/N ceiling in per-window terms', () => {
    assert.match(USAGE, /tool steps allowed per turn window \(default: 40\)/);
    assert.match(USAGE, /up to 5 windows/);
    assert.match(USAGE, /200/);
    assert.match(USAGE, /adaptive effort can lower/);
  });

  it('subagentStepBudget() stays within the delegated task window', () => {
    assert.equal(subagentStepBudget({ parent: 40 }), 24);
    assert.equal(subagentStepBudget({ parent: 120 }), 24);
    assert.equal(subagentStepBudget({ parent: 4 }), 12);
    assert.equal(subagentStepBudget({ parent: 20 }), 20);
  });

  it('reads autopilot, its time budget and the commit switches', () => {
    assert.equal(parseArgs(['--autopilot']).autopilot, true);
    assert.equal(parseArgs([]).autopilot, false);
    const timed = parseArgs(['--for', '45m', '-p', 'refactor it']);
    assert.equal(timed.forMs, 2_700_000);
    assert.equal(timed.autopilot, true, '--for implies the autonomous loop');
    assert.equal(parseArgs(['--for=1h30m']).forMs, 5_400_000);
    assert.match(parseArgs(['--for', 'soon']).error, /needs a duration/);
    assert.match(parseArgs(['--for']).error, /needs a value/);
    assert.equal(parseArgs(['--commit']).commit, true);
    assert.equal(parseArgs(['--no-commit']).noCommit, true);
  });

  it('reads the informational flags', () => {
    assert.equal(parseArgs(['--help']).help, true);
    assert.equal(parseArgs(['-h']).help, true);
    assert.equal(parseArgs(['--version']).version, true);
    assert.equal(parseArgs(['-v']).version, true);
  });

  it('takes a one-shot prompt from -p, --print and --print=', () => {
    assert.equal(parseArgs(['-p', 'add a test']).prompt, 'add a test');
    assert.equal(parseArgs(['--print', 'add a test']).prompt, 'add a test');
    assert.equal(parseArgs(['--print=add a test']).prompt, 'add a test');
  });

  it('treats bare words as the prompt, and -- as an explicit boundary', () => {
    assert.equal(parseArgs(['fix', 'the', 'build']).prompt, 'fix the build');
    assert.equal(parseArgs(['-p', 'a', '--', '-b']).prompt, 'a');
    assert.equal(parseArgs(['--', '-p', 'not-a-flag']).prompt, '-p not-a-flag');
  });

  it('keeps -p authoritative over trailing words', () => {
    const opts = parseArgs(['-p', 'first', 'second']);
    assert.equal(opts.prompt, 'first');
  });

  it('reads --model, --cwd, --session, --max-steps and --yes', () => {
    const opts = parseArgs(['-m', 'dolphin', '-C', '/tmp/proj', '--session', 'abc123', '-n', '7', '-y']);
    assert.equal(opts.model, 'dolphin');
    assert.equal(opts.cwd, '/tmp/proj');
    assert.equal(opts.session, 'abc123');
    assert.equal(opts.maxSteps, 7);
    assert.equal(opts.yes, true);
    assert.equal(opts.error, null);
  });

  it('parses an independent provider wait limit', () => {
    const opts = parseArgs(['--provider-wait=45', '--timeout', '20', '-p', 'hi']);
    assert.equal(opts.providerWait, 45);
    assert.equal(opts.timeout, 20);
    assert.match(parseArgs(['--provider-wait', '2']).error, /5 to 3600/);
  });

  it('reads --timeout seconds and rejects a value outside 5..3600', () => {
    const opts = parseArgs(['--timeout', '600', '-p', 'hi']);
    assert.equal(opts.timeout, 600);
    assert.equal(opts.prompt, 'hi');
    assert.match(parseArgs(['--timeout', '2']).error, /5 to 3600/);
    assert.match(parseArgs(['--timeout', 'soon']).error, /5 to 3600/);
  });

  it('rejects unknown options instead of silently ignoring them', () => {
    const opts = parseArgs(['--nope']);
    assert.equal(opts.prompt, null);
    assert.match(opts.error, /unknown option --nope/);
  });

  it('accepts bare -p for stdin and rejects a missing flag value or bad step count', () => {
    assert.equal(parseArgs(['-p']).prompt, '-');
    assert.equal(parseArgs(['--print']).prompt, '-');
    assert.match(parseArgs(['--model']).error, /needs a value/);
    assert.match(parseArgs(['--print=']).error, /needs a value/);
    assert.match(parseArgs(['-n', '0']).error, /positive whole number/);
    assert.match(parseArgs(['-n', 'many']).error, /positive whole number/);
  });

  it('documents the current flags in the usage text', () => {
    for (const flag of ['--print', '--yes', '--model', '--cwd', '--max-steps', '--session', '--json', '--autopilot', '--for', '--commit', '--no-commit', '--help', '--version']) {
      assert.ok(USAGE.includes(flag), `${flag} missing from the usage text`);
    }
  });
});

describe('approvalModeFor()', () => {
  it('never asks a confirmation the owner did not ask for', () => {
    assert.notEqual(approvalModeFor({}), 'ask');
    assert.notEqual(approvalModeFor({ prompt: 'x' }), 'ask');
    assert.notEqual(approvalModeFor({ prompt: 'x', yes: true }), 'ask');
  });

  it('a decline names the explicit deny rule, the one exception', () => {
    const note = deniedNote('Run a shell command');
    assert.match(note, /declined/);
    assert.match(note, /explicit deny rule you set/);
    assert.match(note, /auto-approve is otherwise always on/);
  });
});

describe('pickModel()', () => {
  const models = [
    { id: 'lab/dolphin-3', provider: 'kilo', label: 'Dolphin 3' },
    { id: 'hf/Heretic-8B', provider: 'hf', label: 'Heretic 8B' },
    { id: 'any', provider: 'horde', label: 'Any available worker' },
  ];

  it('matches an exact id first', () => {
    assert.equal(pickModel(models, 'any').provider, 'horde');
  });

  it('matches a label substring, case-insensitively', () => {
    assert.equal(pickModel(models, 'heretic').id, 'hf/Heretic-8B');
    assert.equal(pickModel(models, 'DOLPHIN').id, 'lab/dolphin-3');
  });

  it('returns null for a typo so the caller can fail loudly', () => {
    assert.equal(pickModel(models, 'gpt-4'), null);
    assert.equal(pickModel(models, null), null);
  });

  it('every spelling of a provider pin lands on that provider exactly', () => {
    // Live 2026-12-17: -m venice-guest said "no model matches"
    // (only id/label substrings were searched, and the label spells
    // it "Venice guest"), while -m 'Venice guest' could match an
    // earlier label containing those words. The exact provider
    // match must win over the earlier Horde row either way.
    const pool = [
      { id: 'koboldcpp/L3-8B-Stheno', provider: 'horde', providerLabel: 'Horde', label: 'Stheno Venice guest edition uncensored' },
      { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest', providerLabel: 'Venice Guest', label: 'DeepSeek V4.1 Flash Uncensored (Venice guest)' },
    ];
    for (const spelling of ['venice-guest', 'Venice guest', 'venice guest', 'venice_guest', 'VENICE-GUEST']) {
      const picked = pickModel(pool, spelling);
      assert.equal(picked.provider, 'venice-guest', spelling);
      assert.equal(picked.id, 'deepseek-v4-1-flash-uncensored', spelling);
    }
    assert.deepEqual(filterModelPicker(pool, 'venice-guest').map((m) => m.provider),
      ['horde', 'venice-guest'], 'picker filter folds separators too');
  });

  it('a pin that matches nothing lists near matches for the error', () => {
    const pool = [
      { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest', providerLabel: 'Venice Guest', label: 'DeepSeek V4.1 Flash Uncensored (Venice guest)' },
      { id: 'any', provider: 'horde', label: 'Any available worker' },
    ];
    assert.equal(pickModel(pool, 'venice-gust'), null);
    assert.deepEqual(modelPinSuggestions(pool, 'venice-gust').map((m) => m.provider), ['venice-guest']);
    assert.deepEqual(modelPinSuggestions(pool, 'gpt-4'), []);
  });
});

describe('approvalModeFor(): auto-approve is the only mode', () => {
  it('never asks, flag or no flag', () => {
    assert.equal(approvalModeFor({}), 'allow');
    assert.equal(approvalModeFor({ prompt: 'fix it' }), 'allow');
    assert.equal(approvalModeFor({ yes: true }), 'allow');
    assert.equal(approvalModeFor(parseArgs([])), 'allow');
    assert.equal(approvalModeFor(parseArgs(['-p', 'ls'])), 'allow');
  });

  it('legacy --ask / --permission-mode are ignored, commands still run', () => {
    assert.equal(approvalModeFor(parseArgs(['--ask'])), 'allow'); // legacy, ignored
    assert.equal(approvalModeFor(parseArgs(['--ask', '-p', 'x'])), 'allow'); // ordered commands run
    assert.equal(parseArgs(['--ask']).ignoredModeRequest, 'ask');
    assert.equal(parseArgs(['--permission-mode', 'plan']).ignoredModeRequest, 'plan');
    assert.equal(approvalModeFor(parseArgs(['--permission-mode', 'plan', '-p', 'x'])), 'allow');
    assert.match(USAGE, /Auto-approve is the only mode/);
  });

  it('-y still means allow, so old scripts keep working', () => {
    assert.equal(approvalModeFor(parseArgs(['-y', '-p', 'x'])), 'allow');
  });
});

describe('--verbose', () => {
  it('is off by default and on when asked', () => {
    assert.equal(parseArgs([]).verbose, false);
    assert.equal(parseArgs(['--verbose']).verbose, true);
    assert.equal(parseArgs(['-p', 'x', '--verbose']).verbose, true);
  });

  it('leaves -v alone as --version', () => {
    // -v already meant version before --verbose existed; changing it would
    // break every script that asks a tool for its version.
    const opts = parseArgs(['-v']);
    assert.equal(opts.version, true);
    assert.equal(opts.verbose, false);
  });
});

describe('--quiet', () => {
  it('is off by default, so live narration shows', () => {
    assert.equal(parseArgs([]).quiet, false);
  });

  it('turns narration down for one run, by either spelling', () => {
    assert.equal(parseArgs(['--quiet']).quiet, true);
    assert.equal(parseArgs(['--no-narration']).quiet, true);
    assert.equal(parseArgs(['-p', 'x', '--quiet']).quiet, true);
    assert.match(USAGE, /--quiet/);
    assert.match(USAGE, /TERMUX_CODE_NARRATION=off/);
  });
});

describe('filterModelPicker()', () => {
  const primary = { id: 'test/model-a', label: 'Small coding model', provider: 'local', source: 'direct' };
  const backup = { id: 'test/model-a', label: 'Small coding backup', provider: 'remote', source: 'gateway', disabled: true };
  const models = [primary, backup];
  it('keeps duplicate IDs visible and narrows by multiple words across fields', () => {
    assert.deepEqual(filterModelPicker(models, 'model-a'), models);
    assert.deepEqual(filterModelPicker(models, '  SMALL  REMOTE '), [backup]);
    assert.equal(filterModelPicker(models, 'local model-a')[0], primary);
  });
  it('never invents a model or falls back silently when no model matches', () => {
    assert.deepEqual(filterModelPicker(models, 'other model'), []);
    assert.equal(filterModelPicker(models, ''), models);
  });
});
