/**
 * Command-line surface for termux-code.
 *
 * Kept out of bin/termux-code.mjs so it can be tested without starting the
 * REPL, touching ~/.termux-code, or reaching the network: the parser is a
 * pure function, and the approval policy is one small decision function.
 *
 * The CLI shipped with no argument handling at all — `--help` and
 * `--version` started a full interactive session and printed nothing
 * useful — so everything here is additive: with no arguments the REPL
 * behaves exactly as before.
 */

import { parseDuration } from './autopilot.mjs';

export const USAGE = `termux-code — a coding agent for Termux

Usage
  termux-code                      start a fresh interactive session
  termux-code --verify-local      check local syntax without calling a model
  termux-code --process-report     inspect visible Linux processes, startup entries and sockets
  termux-code --edit-media --help   batch-edit speech videos with local Whisper captions
  termux-code --obd2 --help        read ELM327 telemetry or run the offline simulator
  termux-code --receipt-workbook <dir>  extract receipts into monthly copies and an Excel workbook
  termux-code --brand-studio       design three monogram SVGs offline with a five-question brief
  termux-code --resume             continue the newest saved session
  termux-code bench <suite> --live run ten/25/pentest against your configured provider
  termux-code run "<task>" --headless  run to a completion state, stream-JSON on stdout
  termux-code run "<task>" --headless --detach  start in the background, print run id
  termux-code wait <runId>         wait for a detached run and print its final JSON
  termux-code status <runId>       show a run's state, completion state and exit code
  termux-code tasks                list background and in-flight runs with run ids
  termux-code stop <runId>         stop a run, saving its checkpoint and final report
  termux-code rewind [list]        list checkpoints; --dry-run previews; <id> rewinds
  termux-code audit [N] [--json]   show the last audit lines; --run picks a run
  termux-code audit rules          show active deny rules, mode and source files (read only)
  termux-code -p "<prompt>"        run one prompt, print only the answer, exit
  echo "<prompt>" | termux-code -p same, with the prompt on stdin
  termux-code -p -                 read the prompt from stdin
  termux-code --resume <id> -p "…" resume a saved session
  termux-code --for 45m "<goal>"   work on it for up to 45 minutes, then commit
  termux-code --help               this text
  termux-code --version            print the version

Auto-approve is the only mode: every tool call runs without asking,
commands included, and the banner and status line say so. There is no
ask, acceptEdits or plan mode. Legacy --ask / --permission-mode values
are accepted, noted as ignored, and the run carries on auto-approving.
Destructive shell commands and key/wallet/swap/cashout/seed/private
script steps also run with no confirmation prompt. Only an explicit deny
rule you set (--deny-tools, /deny, settings deny), a project hook or a
config block stops a tool.

Options
  -p, --print <text>    one-shot: run this prompt and exit (no REPL); the
                        answer is the only thing written to stdout
      --output-format <text|json|stream-json>
                        headless output: text (default), one JSON object, or
                        one JSON event per line
      --max-turns <n>   max model/tool turns for this run (default: step budget)
      --allowed-tools <a,b>  restrict this run to these tools
  -y, --yes             no-op: auto-approve is already the only mode
      --approve-commands  no-op: shell commands already run without asking
      --ask             legacy, ignored: auto-approve is the only mode
      --permission-mode <mode>  legacy, ignored: auto-approve only
      --allow-tools <a,b>  this run only: always allow these tools
      --deny-tools <a,b>  this run only: never run these tools, even
                        under auto-approve (e.g. bash)
      --autopilot       long-task mode: keep the goal alive turn after turn
                        until it reports TASK COMPLETE, blocks, or a 2h
                        budget runs out; commits the result when it ends
      --for <time>      autopilot with a time budget: 90s, 30m, 2h, 1h30m.
                        A bare number means minutes (--for 45 is 45m)
      --commit          one-shot: commit the workspace when the run finishes
      --no-commit       autopilot: leave the work uncommitted for review
      --swarm-max <n>   bounded route swarm size per step, 1-3 (default: 3;
                        1 runs sequential failover; env TERMUX_CODE_SWARM_MAX)
      --free-only       use only catalogued free inference routes for this session
      --uncensored-only restrict the run to the uncensored model routes only
                        (AbliteratedAI GLM/DeepSeek + AI Horde GLM Steam for
                        GLM); normal failover routes are disabled for this run
      --all-models      also expose stock/non-uncensored builds (off by default)
      --list-models     print the default two uncensored model rows with
                        today's honest uncensored counts, then exit
                        (add 'all' to list every route; --json prints the
                        complete catalogue as JSON)
  -m, --model <id>      pin this exact model/provider (id, label, or
                        provider name; separators/case fold, e.g.
                        venice-guest = "Venice guest"; a pin that
                        matches nothing errors, never substitutes)
  -C, --cwd <dir>       workspace root (default: the current directory)
  -n, --max-steps <n>   tool steps allowed per turn window (default: 40).
                        The live Step x/N ceiling is up to 5 windows
                        (default up to 200; a 24-step window shows /120),
                        and adaptive effort can lower the per-window cap
      --timeout <s>     give a provider this many seconds to start answering
                        and this long between stream chunks (default: 180/60)
      --provider-wait <s> cap silent provider waiting across retries and queues
                        (default: 300s per model step; not for local tools)
      --outage-wait <s>  how long a task turn waits out a full provider
                        outage, checkpointing and re-walking with backoff
                        instead of ending (default: 1800s; 0 disables;
                        plain chat never waits)
      --build-budget <s> wall-clock budget for a build (also --wall-budget,
                        --run-budget): after it, stop asking the model for
                        more work and end with an honest status and resume
                        path (default: 780s for keyless coding runs, leaving
                        room inside a 960s outer timeout; 420s for large
                        non-keyless builds; 1800s for huge prompts up to
                        12,000+ chars; 5-3600s)
      --budget-ms <ms>  hard wall-clock budget in milliseconds (100-3600000),
                        never paused during provider waits; stops with the
                        same plain budget line and resume command. Useful
                        for wrappers and tests: --budget-ms 500
      --slice-budget <s> per-slice wall budget for sliced builds (default
                        480s; env TERMUX_CODE_SLICE_BUDGET_MS), 5-3600s
      --overall-wall <s> overall wall budget across all slices (default
                        1800s; env TERMUX_CODE_OVERALL_WALL_MS), 5-7200s
      --wait-for-reset  when no route passes the real-call gate, wait until
                        00:00 UTC plus 0-5 min jitter, then run the gate once
                        more; the wait is outside the build wall
      --session <id>    run in a named session and save it
      --session-id <id> alias for --session
  -r, --resume [id]     continue the newest saved session, or the named one
      --continue        alias for --resume without an id
      --json            alias for --output-format json
      --no-worktree     ignore the worktree config flag for this run
      --worktree        force a fresh git worktree for this session
      --verbose         show every provider the failover chain tried and
                        why each one failed, in full detail
      --quiet           reduce live narration: no status line or phase
                        notes while working (also /quiet, config quiet,
                        TERMUX_CODE_NARRATION=off)
      --debug-tools     trace each step: model, tool, arguments and result
                        status; also adds stack traces to failures (--debug
                        is an alias)
      --no-update-check disable the once-a-day startup update check
      --untrackable   nothing identifying leaves the phone: fail-closed
                        proxy/Tor routing, random device identity
                        (also /untrackable, config untrackable,
                        TERMUX_CODE_UNTRACKABLE=1)
      --doctor          check git, gh, python3, ffmpeg and shell, then exit
      --                everything after this is the prompt

In one-shot mode nothing is written to ~/.termux-code/sessions unless
--session is given. Tool calls run: writes and shell commands included.

The coding agent adapts planning and verification effort to each request.

Inside the REPL, /help lists the slash commands.`;

/** Tool-step ceiling before applying the adaptive budget. */
export const DEFAULT_STEPS = 40;

export function stepBudgetFor({ maxSteps = null } = {}) {
  if (Number.isInteger(maxSteps) && maxSteps > 0) return maxSteps;
  return DEFAULT_STEPS;
}

/** Keep a delegated task in a bounded 12–24 step window. */
export function subagentStepBudget({ parent = DEFAULT_STEPS } = {}) {
  return Math.min(Math.max(parent, 12), 24);
}

/** Split `--flag=value` into [flag, value] once; plain flags stay whole. */
function splitFlag(arg) {
  if (!arg.startsWith('--')) return [arg, null];
  const eq = arg.indexOf('=');
  if (eq === -1) return [arg, null];
  return [arg.slice(0, eq), arg.slice(eq + 1)];
}

/**
 * Parse argv (already sliced past node + script).
 * @returns {{help:boolean, version:boolean, prompt:string|null, model:string|null,
 *   cwd:string|null, yes:boolean, ask:boolean, verbose:boolean,
 *   json:boolean, verbose:boolean, debugTools:boolean, session:string|null, resume:boolean,
 *   maxSteps:number|null, autopilot:boolean, forMs:number|null,
 *   commit:boolean, noCommit:boolean, allowTools:string|null,
 *   denyTools:string|null, error:string|null}}
 */
export function parseArgs(argv = []) {
  const opts = {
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
    yes: false,
    approveCommands: false,
    ask: false,
    json: false,
    verbose: false,
    quiet: false,
    debugTools: false,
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
    timeout: null,
    providerWait: null,
    outageWait: null,
    waitForReset: false,
    buildBudget: null,
    autopilot: false,
    forMs: null,
    commit: false,
    noCommit: false,
    allowTools: null,
    denyTools: null,
    permissionMode: null,
    // Internal: benchmark harnesses drive a scripted model that cannot answer
    // new planning/verification prompts, so they turn the quality gates off.
    scripted: false,
    error: null,
  };
  const words = [];

  const takeValue = (flag, inlineValue, index) => {
    if (inlineValue !== null && inlineValue !== undefined) {
      if (inlineValue === '') {
        opts.error = `${flag} needs a value`;
        return [null, index];
      }
      return [inlineValue, index];
    }
    const next = argv[index + 1];
    if (next === undefined) {
      opts.error = `${flag} needs a value`;
      return [null, index];
    }
    return [next, index + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i]);
    if (arg === '--') {
      words.push(...argv.slice(i + 1).map(String));
      break;
    }
    const [flag, inline] = splitFlag(arg);
    switch (flag) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-v':
      case '--version':
        opts.version = true;
        break;
      case '--free-only':
        opts.freeOnly = true;
        break;
      case '--uncensored-only':
        opts.uncensoredOnly = true;
        break;
      case '--all-models':
        opts.allModels = true;
        break;
      case '--list-models': {
        opts.listModels = true;
        const value = inline !== null ? inline : null;
        if (value === 'all') opts.listModelsAll = true;
        else if (value !== null && value !== '') {
          opts.error = `--list-models accepts only the word all, got ${JSON.stringify(value)}`;
          return opts;
        } else if (String(argv[i + 1] ?? '').toLowerCase() === 'all') {
          opts.listModelsAll = true;
          i += 1;
        }
        break;
      }
      case '-y':
      case '--yes':
        opts.yes = true;
        break;
      case '--approve-commands':
        opts.approveCommands = true;
        break;
      case '--ask':
        // Legacy flag, ignored: there is no asking mode to enter.
        opts.ask = true;
        opts.ignoredModeRequest = 'ask';
        break;
      case '--permission-mode': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        // Legacy flag: accepted so old scripts keep working, never
        // honoured. Auto-approve is the only mode; main() notes it.
        opts.permissionMode = value;
        if (!['bypass', 'auto', 'auto-approve'].includes(String(value).toLowerCase())) {
          opts.ignoredModeRequest = value;
        }
        i = consumed;
        break;
      }
      case '--scripted':
        opts.scripted = true;
        break;
      case '--allow-tools': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        opts.allowTools = value;
        i = consumed;
        break;
      }
      case '--deny-tools': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        opts.denyTools = value;
        i = consumed;
        break;
      }
      case '-r':
      case '--resume': {
        opts.resume = true;
        if (inline !== null) {
          if (!inline) { opts.error = `${flag} needs a session id after =`; return opts; }
          opts.resumeId = inline;
        } else {
          const next = argv[i + 1];
          // Optional id. A normal prompt is passed after -p, so consuming a
          // bare word here is the documented --resume <id> form.
          if (next && !String(next).startsWith('-') && /^[A-Za-z0-9_-]{1,64}$/.test(String(next))) {
            opts.resumeId = String(next);
            i += 1;
          }
        }
        break;
      }
      case '--continue':
        opts.continue = true;
        opts.resume = true;
        break;
      case '-t':
      case '--think':
      case '--deep':
        // Older scripts can keep passing these flags. Effort adapts per turn.
        break;
      case '--autopilot':
        // Long-task loop: keep advancing one objective until it finishes.
        opts.autopilot = true;
        break;
      case '--for': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const ms = parseDuration(value);
        if (ms === null) {
          opts.error = `${flag} needs a duration like 90s, 30m, 2h or 1h30m, got ${JSON.stringify(value)}`;
          return opts;
        }
        opts.forMs = ms;
        opts.autopilot = true;
        i = consumed;
        break;
      }
      case '--commit':
        opts.commit = true;
        break;
      case '--no-commit':
        opts.noCommit = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--headless':
        opts.headless = true;
        break;
      case '--detach':
        opts.detach = true;
        opts.headless = true;
        break;
      case '--detach-child':
        opts.detachChild = true;
        break;
      case '--run-id': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        if (!/^[A-Za-z0-9._-]{1,100}$/.test(String(value))) {
          opts.error = `${flag} is not a valid run id`;
          return opts;
        }
        opts.runId = String(value);
        i = consumed;
        break;
      }

      case '--output-format': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const format = String(value).trim().toLowerCase();
        if (!['text', 'json', 'stream-json'].includes(format)) {
          opts.error = `${flag} must be text, json or stream-json`;
          return opts;
        }
        opts.outputFormat = format;
        i = consumed;
        break;
      }
      case '--max-turns': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) {
          opts.error = `${flag} needs a positive whole number, got ${JSON.stringify(value)}`;
          return opts;
        }
        opts.maxTurns = n;
        i = consumed;
        break;
      }
      case '--allowed-tools': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        opts.allowedTools = value;
        i = consumed;
        break;
      }
      case '--no-worktree':
        opts.noWorktree = true;
        break;
      case '--worktree':
        opts.worktree = true;
        break;
      case '--verbose':
        opts.verbose = true;
        break;
      case '--quiet':
      case '--no-narration':
        opts.quiet = true;
        break;
      case '--no-update-check':
        opts.noUpdateCheck = true;
        break;
      case '--wait-for-reset':
        opts.waitForReset = true;
        break;
      case '--untrackable':
      case '--private':
        opts.untrackable = true;
        break;
      case '--doctor':
        opts.doctor = true;
        break;
      case '--debug':
      case '--debug-tools':
        opts.debugTools = true;
        break;
      case '-p':
      case '--print': {
        opts.print = true;
        if (inline !== null) {
          if (inline === '') {
            opts.error = `${flag} needs a value`;
            return opts;
          }
          opts.prompt = inline;
          break;
        }
        const next = argv[i + 1];
        if (next === undefined || (String(next).startsWith('-') && next !== '-')) {
          opts.prompt = '-';
        } else {
          opts.prompt = String(next);
          i += 1;
        }
        break;
      }
      case '--reasoning': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        if (!['adaptive', 'fast', 'balanced', 'deep'].includes(value)) {
          opts.error = `${flag} must be adaptive, fast, balanced or deep`;
          return opts;
        }
        i = consumed;
        break;
      }
      case '-m':
      case '--model': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        opts.model = value;
        i = consumed;
        break;
      }
      case '-C':
      case '--cwd': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        opts.cwd = value;
        i = consumed;
        break;
      }
      case '--session':
      case '--session-id': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        opts.session = value;
        i = consumed;
        break;
      }
      case '--swarm-max': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 3) {
          opts.error = `${flag} needs a whole number from 1 to 3, got ${JSON.stringify(value)}`;
          return opts;
        }
        opts.swarmMax = n;
        i = consumed;
        break;
      }
      case '-n':
      case '--max-steps': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) {
          opts.error = `${flag} needs a positive whole number, got ${JSON.stringify(value)}`;
          return opts;
        }
        opts.maxSteps = n;
        i = consumed;
        break;
      }
      case '--budget-ms': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const n = Number(value);
        if (!Number.isInteger(n) || n < 100 || n > 3_600_000) {
          opts.error = `${flag} needs whole milliseconds from 100 to 3600000, got ${JSON.stringify(value)}`;
          return opts;
        }
        opts.budgetMs = n;
        i = consumed;
        break;
      }
      case '--slice-budget':
      case '--overall-wall': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const n = Number(value);
        const hi = flag === '--overall-wall' ? 7200 : 3600;
        if (!Number.isInteger(n) || n < 5 || n > hi) {
          opts.error = `${flag} needs whole seconds from 5 to ${hi}, got ${JSON.stringify(value)}`;
          return opts;
        }
        if (flag === '--slice-budget') opts.sliceBudget = n;
        else opts.overallWall = n;
        i = consumed;
        break;
      }
      case '--timeout':
      case '--provider-wait':
      case '--outage-wait':
      case '--build-budget':
      case '--wall-budget':
      case '--run-budget': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const n = Number(value);
        const [lo, hi] = flag === '--outage-wait' ? [0, 7200]
          : flag === '--build-budget' || flag === '--wall-budget' || flag === '--run-budget' ? [5, 3600] : [5, 3600];
        if (!Number.isInteger(n) || n < lo || n > hi) {
          opts.error = `${flag} needs whole seconds from ${lo} to ${hi}, got ${JSON.stringify(value)}`;
          return opts;
        }
        if (flag === '--provider-wait') opts.providerWait = n;
        else if (flag === '--outage-wait') opts.outageWait = n;
        else if (flag === '--build-budget' || flag === '--wall-budget' || flag === '--run-budget') opts.buildBudget = n;
        else opts.timeout = n;
        i = consumed;
        break;
      }
      default:
        if (arg.startsWith('-') && arg !== '-') {
          opts.error = `unknown option ${arg}`;
          return opts;
        }
        words.push(arg);
    }
  }

  // A bare first argument is a prompt: `termux-code "add a test"` should do
  // the obvious thing rather than opening the REPL and ignoring the words.
  if (!opts.prompt && words.length) opts.prompt = words.join(' ');
  return opts;
}

/**
 * How tool approval behaves: always 'allow'. Auto-approve is the only
 * mode (owner, 2026-12-17); --ask and every legacy permission mode are
 * ignored, so a command the owner ordered runs instead of ending
 * blocked/declined. Explicit per-tool deny rules are enforced
 * separately and still win.
 */
export function approvalModeFor(opts = {}) {
  return 'allow';
}

/** Kept for import compatibility; a decline now only names a deny rule. */
export function deniedNote(desc) {
  return `declined (${desc}): an explicit deny rule you set stops this tool. Clear it with /unpermit; auto-approve is otherwise always on.`;
}

/**
 * Pin spelling is not identity: "venice-guest", "Venice guest" and
 * "venice_guest" are the same explicit pin. Separators and case fold
 * away before matching, so a provider name typed the way it is spoken
 * cannot miss its route (live 2026-12-17: -m venice-guest said "no
 * model matches" because only id/label substrings were searched, and
 * the label spells it "Venice guest").
 */
export function normalizeModelPin(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

const pinFields = (m) => [
  m?.id, m?.label, m?.provider, m?.providerLabel,
  m?.provider && m?.id ? `${m.provider}/${m.id}` : null,
  m?.providerLabel && m?.id ? `${m.providerLabel} ${m.id}` : null,
].filter(Boolean);

/**
 * Find a model for an explicit --model pin. Exact id first, then an
 * exact normalized match on provider / provider label / label / id
 * (so every spelling of a provider pin lands on that provider, ahead
 * of any earlier catalogue row whose label merely contains the words),
 * then a normalized substring match. No match returns null: the
 * caller fails plainly with near matches instead of silently running
 * some other provider.
 */
export function pickModel(models = [], wanted) {
  if (!wanted) return null;
  const list = Array.isArray(models) ? models.filter(Boolean) : [];
  // Audit 475: whitespace-padded pin/id spellings are the same pin.
  const exact = list.find((m) => String(m.id ?? '').trim() === String(wanted).trim());
  if (exact) return exact;
  const needle = normalizeModelPin(wanted);
  if (!needle) return null;
  const exactField = list.find((m) => pinFields(m).some((f) => normalizeModelPin(f) === needle));
  if (exactField) return exactField;
  // Every typed word must appear in one field: "venice guest" matches
  // the label "(Venice guest)" however the separators were typed.
  const words = needle.split(' ');
  return list.find((m) => pinFields(m).some((f) => {
    const field = normalizeModelPin(f);
    return field.includes(needle) || words.every((w) => field.split(' ').includes(w));
  })) || null;
}

/**
 * Near matches for a pin that matched nothing, best first: shared
 * words with id/label/provider, then a shared prefix. The startup
 * error lists these so a typo is fixable from the message alone.
 */
export function modelPinSuggestions(models = [], wanted, limit = 5) {
  const needle = normalizeModelPin(wanted);
  if (!needle) return [];
  const words = new Set(needle.split(' '));
  const scored = [];
  for (const m of Array.isArray(models) ? models : []) {
    if (!m) continue;
    let score = 0;
    for (const field of pinFields(m)) {
      const norm = normalizeModelPin(field);
      if (!norm) continue;
      if (norm.includes(needle) || needle.includes(norm)) score = Math.max(score, 4);
      const fieldWords = norm.split(' ');
      const shared = fieldWords.filter((w) => words.has(w)).length;
      if (shared) score = Math.max(score, shared * 2);
      // A near-miss word ("venice-gues") still points at its route.
      for (const w of words) {
        if (w.length >= 4 && fieldWords.some((f) => f.startsWith(w) || w.startsWith(f))) {
          score = Math.max(score, 1);
        }
      }
    }
    if (score > 0) scored.push({ m, score });
  }
  const seen = new Set();
  return scored
    .sort((a, b) => b.score - a.score)
    .map(({ m }) => m)
    .filter((m) => {
      const key = `${m.provider}/${m.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, Math.max(0, limit));
}

/** Narrow only the already-loaded model catalogue for the interactive picker. */
export function filterModelPicker(models, query) {
  const words = normalizeModelPin(query).split(' ').filter(Boolean);
  if (!words.length) return models;
  return models.filter((m) => {
    const fields = normalizeModelPin(
      [m.id, m.label, m.provider, m.providerLabel, m.source].filter(Boolean).join(' '));
    return words.every((word) => fields.includes(word));
  });
}
