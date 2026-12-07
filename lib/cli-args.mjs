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
  termux-code --process-report     inspect visible Linux processes, startup entries and sockets
  termux-code --edit-media --help   batch-edit speech videos with local Whisper captions
  termux-code --obd2 --help        read ELM327 telemetry or run the offline simulator
  termux-code --receipt-workbook <dir>  extract receipts into monthly copies and an Excel workbook
  termux-code --brand-studio       design three monogram SVGs offline with a five-question brief
  termux-code --resume             continue the newest saved session
  termux-code bench <suite> --live run ten/25/pentest against your configured provider
  termux-code -p "<prompt>"        run one prompt, print only the answer, exit
  echo "<prompt>" | termux-code -p same, with the prompt on stdin
  termux-code -p -                 read the prompt from stdin
  termux-code --resume <id> -p "…" resume a saved session
  termux-code --for 45m "<goal>"   work on it for up to 45 minutes, then commit
  termux-code --help               this text
  termux-code --version            print the version

By default (permission mode default) reads run without asking; file edits
and shell commands ask first. --permission-mode acceptEdits runs edits
without asking but still asks for commands; plan is read-only; bypass runs
everything without asking and is session-only. --yes is kept as an alias for
bypass, and --ask selects default.

Options
  -p, --print <text>    one-shot: run this prompt and exit (no REPL); the
                        answer is the only thing written to stdout
      --output-format <text|json|stream-json>
                        headless output: text (default), one JSON object, or
                        one JSON event per line
      --max-turns <n>   max model/tool turns for this run (default: step budget)
      --allowed-tools <a,b>  restrict this run to these tools
  -y, --yes             alias for --permission-mode bypass (session only)
      --ask             permission mode default: edits and commands ask
      --permission-mode <mode>  default | acceptEdits | plan | bypass
                        (bypass is never saved and prints a warning)
      --allow-tools <a,b>  this run only: always allow these tools, even
                        under --ask (e.g. run_tests)
      --deny-tools <a,b>  this run only: never run these tools, even
                        under --yes (e.g. bash)
  -t, --think           legacy one-shot: write a plan before implementation
      --deep            legacy one-shot: request deep work
      --autopilot       long-task mode: keep the goal alive turn after turn
                        until it reports TASK COMPLETE, blocks, or a 2h
                        budget runs out; commits the result when it ends
      --for <time>      autopilot with a time budget: 90s, 30m, 2h, 1h30m.
                        A bare number means minutes (--for 45 is 45m)
      --commit          one-shot: commit the workspace when the run finishes
      --no-commit       autopilot: leave the work uncommitted for review
      --free-only       use only catalogued free inference routes for this session
      --all-models      also expose stock/non-uncensored builds (off by default)
  -m, --model <id>      start on this model (id or label substring)
      --reasoning <mode>  legacy one-shot override; interactive is always adaptive
  -C, --cwd <dir>       workspace root (default: the current directory)
  -n, --max-steps <n>   tool steps allowed per turn (default: 40)
      --timeout <s>     give a provider this many seconds to start answering
                        and this long between stream chunks (default: 180/60)
      --session <id>    run in a named session and save it
      --session-id <id> alias for --session
  -r, --resume [id]     continue the newest saved session, or the named one
      --continue        alias for --resume without an id
      --json            alias for --output-format json
      --no-worktree     ignore the worktree config flag for this run
      --worktree        force a fresh git worktree for this session
      --verbose         show every provider the failover chain tried and
                        why each one failed (quiet by default: one line)
      --debug-tools     trace each step: model, tool, arguments and result
                        status; also adds stack traces to failures (--debug
                        is an alias)
      --no-update-check disable the once-a-day startup update check
      --doctor          check git, gh, python3, ffmpeg and shell, then exit
      --                everything after this is the prompt

In one-shot mode nothing is written to ~/.termux-code/sessions unless
--session is given. Tool calls run: writes and shell commands included.

Inside the REPL, /help lists the slash commands.`;

/**
 * Plan-first mode. A small model loses the thread of a long request; writing a
 * short plan to a file, then working it in order, keeps the steps in front of
 * it on every turn (the file is re-read as part of the workspace) and stops it
 * wandering onto an unrelated task. Opt-in: it costs a turn and a file.
 */
export const PLAN_NOTE = `

## Plan first
Before acting, write a numbered plan (at most 5 steps) to TODO.md with write_file,
then work the steps in order and tick each one off. Do only what the user asked for;
ignore anything else.`;

/** Add or remove PLAN_NOTE from a system prompt (idempotent both ways). */
export function withPlanNote(system, on) {
  const base = String(system ?? '').split(PLAN_NOTE).join('');
  return on ? base + PLAN_NOTE : base;
}

/**
 * Deep work. The complaint this answers: "it can't do multiple-step tasks
 * like coding and looking at URLs". The loop already ran 40 steps; what was
 * missing was the habit of finishing every part of a request, and a clean
 * way to keep going when the budget ran out mid-task. This note makes the
 * acceptance criteria explicit; the budgets below give the model room.
 */
export const DEEP_NOTE = `

## Deep work
- Before acting, turn the request into explicit acceptance criteria and keep
  them in the todo tool. A request with several parts — "change this and
  check that URL" — is not done until every part is done.
- Finish each part in order: make the edit, then read the file back; open the
  URL, then read what it actually returned. Never answer after only the
  first part.
- Decide the next step from what the last tool result says. A failure is
  information: fix the cause instead of claiming it worked.
- When you do not know something (a URL's contents, an API, a file), look it
  up with fetch_url, browser, grep or read_range instead of guessing.
- Before the final answer, re-read the acceptance criteria and check each one
  against the work. Say plainly what is done and what is not.`;

/** Add or remove DEEP_NOTE from a system prompt (idempotent both ways). */
export function withDeepNote(system, on) {
  const base = String(system ?? '').split(DEEP_NOTE).join('');
  return on ? base + DEEP_NOTE : base;
}

/** Tool-step ceiling: 40 normally, 120 in deep mode, unless -n says otherwise. */
export const DEFAULT_STEPS = 40;
export const DEEP_STEPS = 120;

export function stepBudgetFor({ maxSteps = null, deep = false } = {}) {
  if (Number.isInteger(maxSteps) && maxSteps > 0) return maxSteps;
  return deep ? DEEP_STEPS : DEFAULT_STEPS;
}

/**
 * A sub-agent's own budget. It used to be 8 — enough for one grep, not for
 * "read the repo, find X, then check the page" — so a delegated task died
 * mid-way and reported the fragment as the answer. It gets room now, but
 * never more than the main loop, and never less than 12.
 */
export function subagentStepBudget({ deep = false, parent = DEFAULT_STEPS } = {}) {
  return Math.min(Math.max(parent, 12), deep ? 60 : 24);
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
    allModels: false,
    yes: false,
    ask: false,
    json: false,
    verbose: false,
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
    think: false,
    reasoning: null,
    deep: false,
    maxSteps: null,
    timeout: null,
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
      case '--all-models':
        opts.allModels = true;
        break;
      case '-y':
      case '--yes':
        opts.yes = true;
        break;
      case '--ask':
        opts.ask = true;
        break;
      case '--permission-mode': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        if (!['default', 'acceptEdits', 'plan', 'bypass'].includes(value)) {
          opts.error = `${flag} must be default, acceptEdits, plan or bypass`;
          return opts;
        }
        opts.permissionMode = value;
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
        opts.think = true;
        break;
      case '--deep':
        opts.deep = true;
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
      case '--no-update-check':
        opts.noUpdateCheck = true;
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
        opts.reasoning = value;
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
      case '--timeout': {
        const [value, consumed] = takeValue(flag, inline, i);
        if (value === null) return opts;
        const n = Number(value);
        if (!Number.isInteger(n) || n < 5 || n > 3600) {
          opts.error = `${flag} needs whole seconds from 5 to 3600, got ${JSON.stringify(value)}`;
          return opts;
        }
        opts.timeout = n;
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
 * How tool approval should behave for this run.
 *  'allow' — everything is approved, no prompt (the default)
 *  'ask'   — --ask: prompt before writes and shell commands
 *  'deny'  — --ask in a one-shot run: unattended, so deny protected calls by default
 *
 * The owner's rule is that this agent has no gates: the tool call IS the
 * instruction, and asking "allow?" after every one of them turns a working
 * session into a confirmation dialog. Approving by default is the whole
 * point, so it is the default. --ask stays for anyone who wants the older
 * guard back for a run; it is opt-in, never imposed.
 */
export function approvalModeFor(opts = {}) {
  if (!opts.ask) return 'allow';
  return opts.prompt ? 'deny' : 'ask';
}

/** The one-line note printed when a --ask unattended run declines a tool. */
export function deniedNote(desc) {
  return `declined (${desc}): not run because this one-shot --ask session cannot prompt for approval. Use an interactive --ask session to review this action.`;
}

/** Find a model by exact id, then by case-insensitive label/id substring. */
export function pickModel(models = [], wanted) {
  if (!wanted) return null;
  const needle = String(wanted).toLowerCase();
  const exact = models.find((m) => m.id === wanted);
  if (exact) return exact;
  const byId = models.find((m) => String(m.id).toLowerCase() === needle);
  if (byId) return byId;
  const byLabel = models.find((m) => String(m.label || '').toLowerCase().includes(needle));
  if (byLabel) return byLabel;
  return models.find((m) => String(m.id).toLowerCase().includes(needle)) || null;
}

/** Narrow only the already-loaded model catalogue for the interactive picker. */
export function filterModelPicker(models, query) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return models;
  return models.filter((m) => {
    const fields = [m.id, m.label, m.provider, m.providerLabel, m.source].filter(Boolean).join(' ').toLowerCase();
    return words.every((word) => fields.includes(word));
  });
}
