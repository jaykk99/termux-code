# Capability audit: termux-code vs a top coding agent

Date: 2026-12-29. Read-only audit of current `main` (`origin/main` fetched).
Focus: multi-file builds, crypto/money tasks, pentest/recon on the owner's own
targets, and long multi-step jobs on Termux. No approval prompts or safety
filters proposed.

Marking: **[seen]** = read in code on main; **[guessed]** = inference about
runtime impact or effort, not measured on a live phone.

## Ranked gaps

### 1. Isolated subagent changes are detected, then deleted (never merged)
- Where: `lib/subagent-runner.mjs:223-234`; `bin/termux-code.mjs:16708-16820`.
- Missing now: a batch job runs in an isolated git worktree or temp copy.
  `detectWorktreeChanges()` lists changed files, then `finally` calls
  `cleanupIsolatedWorktree()` which removes the worktree. The warning text says
  "Copy them from the subagent", but the files are gone. Only a 4000-char
  summary returns (`bin/termux-code.mjs:16803`). [seen]
- Build: apply the worktree diff to the parent workspace with conflict
  detection, or keep the worktree/branch and return its path and diffstat; let
  the parent selectively merge. Also clean orphan worktrees on startup.
- Why: parallel multi-file builds are the main use, and delegated file edits
  are currently discarded. [guessed impact]
- Size: medium.

### 2. Browser tool cannot run JS, read cookies/storage, watch network, or wait
- Where: `lib/browser.mjs:52` (`BROWSER_ACTIONS = open/read/screenshot/click/type/scroll`);
  CDP `Runtime.evaluate` already used internally at `lib/browser.mjs:443`.
- Missing now: no `eval`, cookie/localStorage read/write, network request log,
  wait-for-selector/navigation, keypress/select, tabs/back, or download. [seen]
- Build: add CDP-backed actions (`eval`, `cookies`, `storage`, `wait`,
  `network`, `key`, `select`, `tab`), keeping the existing rung fallback and
  stating which rung answered. [seen/guessed]
- Why: pentest of the owner's own web apps needs authenticated sessions, JS
  execution, token inspection and form flows; multi-file app testing needs
  it too. [guessed]
- Size: medium-large.

### 3. On-device recon depth is shallow; full power depends on external backend
- Where: `lib/recon-local.mjs:18-45` (six passive plugins: dns, email, tls,
  headers, exposure, ports); port list only 10 ports at `lib/recon-local.mjs:50-61`;
  backend installs from git in background at `lib/recon.mjs:239-267`.
- Missing now: no subdomain enumeration (crt.sh etc.), path/dir discovery,
  HTTP method/OPTIONS checks, TLS protocol/cipher detail, banner grabbing,
  larger port ranges, or adaptive follow-up on findings. Local mode stops at
  six checks until the remote backend installs and runs. [seen]
- Build: richer built-in plugins that use installed tools when present
  (nmap/nuclei/curl) and pure-Node fallbacks otherwise; persist findings and
  let `findings` filter by severity/plugin; make active mode work from the
  local engine, not only the backend.
- Why: `recon_anything` is the main pentest entry point; on a phone the
  backend may be missing or slow, leaving shallow results. [guessed]
- Size: medium-large.

### 4. Money reads cover EVM native balance only; token/tx/BTC/SOL reads missing
- Where: `lib/money.mjs:634-676` (EVM chains + RPC allowlist),
  `lib/money.mjs:880-935` (`checkAddress`: chainId, native balance, nonce,
  gasPrice, block only), schema at `lib/money.mjs:937-948`.
- Missing now: ERC-20/SPL token balances, transaction receipt/status lookup,
  pending tx/nonce history, BTC and SOL balance reads, testnet RPCs for
  base/arbitrum/optimism, and owner-configured RPC override: the `rpcUrl`
  argument is overwritten by `DEFAULT_RPC[chain]` at `lib/money.mjs:884`. [seen]
- Build: add `money` actions `token_balance`, `tx_status`, `btc_balance`,
  `sol_balance`, `rpc_call` (read-only allowlist), and honor an owner-set RPC
  map from env/config instead of ignoring `rpcUrl`. Optional: local signing
  and broadcast with an owner env key, no prompts, as a separate module.
- Why: balance checks, transaction tracking and scripts on multiple chains
  are a stated use. [guessed]
- Size: medium.

### 5. MCP has no OAuth or token refresh; only static headers work
- Where: `lib/mcp.mjs:115-125` (headers passed once per request),
  `lib/mcp-manager.mjs:63-93` (`/mcp add` takes URL + literal headers);
  no OAuth flow found in `lib/mcp*.mjs`. [seen]
- Missing now: hosted MCP servers that use OAuth 2.1 (most remote servers)
  cannot authenticate; expired tokens have no refresh; MCP image/structured
  content is flattened to `[image]` at `lib/mcp.mjs:477-495`. [seen]
- Build: device-code or loopback callback OAuth flow with token storage in the
  existing vault/settings (secret, never printed), automatic refresh, and
  image content passthrough to vision models.
- Why: remote MCP is how a phone agent reaches many hosted tools without more
  local code. [guessed]
- Size: medium.

### 6. Auto-memory topic files are listed but not readable by the model
- Where: `lib/auto-memory.mjs:263-266` lists "Topic files (read on demand)";
  only the user command `/memory topic <name>` reads them (`bin/termux-code.mjs:19100`);
  the `remember` tool writes `.termux-code/memory.md` (`lib/frontier.mjs:1138`),
  and auto-memory is only appended by `/memory remember` or the tool. [seen]
- Missing now: no tool to read a topic file, no topic path in the prompt, and
  no automatic save of durable facts after a completed task. [seen]
- Build: add `read_memory` / `remember` topic actions (with the project key
  resolved server-side), and optionally an end-of-turn capture of confirmed
  facts into auto-memory.
- Why: long multi-step jobs on a phone need project facts to survive between
  sessions and compactions. [guessed]
- Size: small-medium.

### 7. Skills cannot ship supporting scripts or references; only SKILL.md text
- Where: `lib/skills.mjs:37-65` (parses only name/description/body),
  `lib/skills.mjs:206-238` (`read_skill` returns the single file's text);
  `read_file` refuses paths outside the workspace (`lib/tools.mjs:1820`). [seen]
- Missing now: a skill folder with helper scripts/assets (under
  `~/.termux-code/skills/<name>/`) cannot be listed or read through tools; no
  skill creation/versioning command and no slash invocation; only the first
  30 skills are indexed. [seen]
- Build: let `read_skill` list and return bounded supporting files, expose
  the skill directory as an allowed read/bash base (owner-only), and add a
  `/skill <name>` / capture command to save a verified workflow.
- Why: repeated money and recon workflows benefit from saved, runnable steps
  instead of re-describing them each session. [guessed]
- Size: medium.

### 8. No cross-file symbol or reference index for multi-file work
- Where: `lib/frontier.mjs:1552-1564` (`outline` is one file, `repo_map` is
  counts/busy directories); `grep` is regex text search (`lib/tools.mjs:2280`). [seen]
- Missing now: no "find definition", "find references", import graph or
  dependency-aware file selection; each edit requires manual grep/read loops. [seen]
- Build: a bounded workspace symbol index built on first use (JS/TS via
  regex/tree-sitter-free scanner or installed `ctags`/`rg`), tools
  `find_symbol` and `find_references`, refreshed when files change.
- Why: large multi-file builds need targeted edits without scanning whole
  repos into context on a phone. [guessed]
- Size: medium-large.

### 9. Long phone jobs: no automatic wake lock, completion notification, or
durable background subagent tasks
- Where: `lib/device.mjs:40,85-86` exposes wake_lock/wake_unlock and
  `lib/device.mjs:64` notify as model-callable actions only; no caller in
  `bin/` or `lib/` outside `device.mjs`. Background subagents live in an
  in-memory `Map` (`lib/subagent-runner.mjs:262-263`). [seen]
- Missing now: a long agent turn does not hold a Termux wake lock or notify on
  finish, so Android can sleep/kill it unattended; queued background subagents
  disappear on process restart and their worktrees can be orphaned. [seen/guessed]
- Build: config-gated auto `termux-wake-lock` during long turns (release on
  exit), a completion notification with result summary, and a disk-backed task
  registry with cancel/resume and orphan-worktree cleanup.
- Why: long multi-step jobs are meant to run on the phone; this keeps them
  alive and visible without adding prompts. [guessed]
- Size: small-medium.

### 10. Hooks cannot rewrite tool input or inject context
- Where: `lib/hooks.mjs:434` turns PreToolUse stdout into a note only;
  `lib/hooks.mjs:443-451` returns blocked/reason/notes with no `updatedArgs`
  or `additionalContext`. PostToolUse can replace a result only via exit 2. [seen]
- Missing now: Claude Code style `updatedInput` and `additionalContext` are
  absent; PreToolUse can block or add a note, nothing else. [seen]
- Build: parse structured hook JSON output for `updatedInput` (validated
  against the tool schema) and context injection; keep exit-2 block behavior.
- Why: hooks are how power users auto-run formatters, inject env, or enrich
  tool output without approval prompts. [guessed]
- Size: small-medium.

## Smaller gap worth noting
- `fetch_url` has no PDF/binary document extraction (`lib/web.mjs` only checks
  HTML content-type at line 347); crypto/tax/policy PDFs need shell tools. [seen]

## What was checked
- Read the tool schemas and dispatch (`lib/tools.mjs`, `lib/frontier.mjs`),
  subagents (`lib/subagent-runner.mjs`, `lib/agents.mjs`,
  `lib/subagent-config.mjs`, bin runSubagent), sessions/checkpoints
  (`lib/sessions.mjs`, `lib/task-checkpoint.mjs`, bin `/resume` and startup
  adoption), skills (`lib/skills.mjs`), memory (`lib/memory.mjs`,
  `lib/auto-memory.mjs`), MCP (`lib/mcp.mjs`, `lib/mcp-manager.mjs`), hooks
  (`lib/hooks.mjs`, `lib/hooks-events.mjs`), web (`lib/web.mjs`), browser
  (`lib/browser.mjs`), recon (`lib/recon.mjs`, `lib/recon-local.mjs`), money
  (`lib/money.mjs`, `lib/cc-crypto.mjs`, `lib/cc-script.mjs`), background
  (`lib/background.mjs`), device (`lib/device.mjs`), split (`lib/split.mjs`).
- Did not run the CLI, tests, or a live phone/Termux session; runtime impact
  and sizes are guesses.
