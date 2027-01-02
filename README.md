Live: https://termux-code.pages.dev

# termux-code

A coding agent that runs in Termux on Android, backed by the same 19-provider
pool error-inbox routes across — plus a direct line to your error-inbox agent
itself.

## Prompt benchmark scorecard

From a repository checkout, run `node scripts/prompt-scorecard.mjs` to see the ten local workflow prompts and their results. See the [benchmark summary](benchmarks/summary.md) for the last measured live and controlled score per suite, and the [benchmark guide](benchmarks/README.md) for recording future runs, JSON output, and comparing changes without counting controlled fixtures as live success.

The ten long "crazy task" prompts have their own controlled suite and a before/after report: [benchmarks/crazy-tasks-report.md](benchmarks/crazy-tasks-report.md), run with `node benchmarks/run-crazy-tasks.mjs`.

## Local workspace diagnostics

Run `termux-code-doctor` in a project directory (or pass a directory path).
From a source checkout, `npm run doctor` checks the current directory.
The JSON report identifies conventional project markers, Node version support,
and executable presence for common development tools. It does not run binaries,
install packages, read manifest contents, or contact providers. Missing tools
are informational; a successful diagnostic is not a successful project test.
Relative PATH entries are intentionally ignored, and at most 128 absolute
entries are checked. Exit status: 0 for supported Node, 1 for older Node,
2 for invalid input or diagnostic failure.

## Android device control (Termux:API)

The agent offers three phone tools:

- `device` — the full Termux:API surface: battery, Wi-Fi, cameras, sensors
  (list + read), clipboard, contacts, notifications (list/remove/channels),
  location, SMS/call-log reading, flashlight, brightness, volume, speech,
  speech-to-text, microphone recording, vibration, toast, dialog (ask the
  owner on-screen), fingerprint confirm, downloads, media player/scan,
  share sheet, file picker, SAF folders, job scheduler, keystore
  (list/generate), NFC, USB, infrared, wallpaper, wake-lock, and intent
  actions: open_url (http/https/tel/sms/mailto/geo/market/navigation),
  dial, SMS/email compose drafts, maps show/navigate, open file/app,
  alarm, timer, calendar event editor.
- `phone` — own number, send SMS, email draft.
- `phone_control` — see and tap inside other apps (Messenger, Facebook,
  Instagram, Marketplace, Settings) through adb over the phone's own
  wireless debugging, with no extra app. Tree-first: `ui_tree` lists
  visible labels with tap centers, `tap_text` taps by label, `screenshot`
  is the fallback for canvas/image screens. Also swipe, type, keys,
  open_app, wait_for_text.

Run `/doctor` for phone setup state: Termux:API app + package, shared
storage, adb wireless debugging, chromium — every missing piece carries
the exact install/tap fix. Run `/device` for command diagnostics. Direct
commands such as `/device battery`, `/device torch on`,
`/device brightness 128` and `/device photo snapshot.jpg` also work when
the model cannot issue tool calls. Sensitive actions follow auto-approve-only
mode (no confirmation prompt); an explicit deny rule you set still stops them.
Owner-present tools such as `dialog` and `fingerprint` are explicit actions you
invoke.

**Requires both** the compatible Termux:API Android app and
`pkg install termux-api`, plus the corresponding Android permissions.
`phone_control` uses adb over the phone's own wireless debugging:
Normal launch opens the chat without phone setup. If you want
`phone_control`, run `/doctor` to install `android-tools`, pair using
Android’s code, or reconnect after a reboot. No extra app is needed.
Hard walls stay: banking/password FLAG_SECURE screens capture black,
biometrics and the lock screen need the owner, other apps' private data
stays private, no credential harvesting or CAPTCHA defeating.
See [Android device setup](docs/ANDROID-DEVICE.md).

## What this is, and what it isn't

This is **not** a fork of Anthropic's Claude Code. `anthropics/claude-code`
contains docs, plugins, examples and scripts — the CLI itself ships as a
closed-source npm package, so there's no source to port. This is a work-alike
written from scratch, shaped around what actually matters on a phone:

- **No dependencies in the CLI.** Nothing to compile on aarch64, nothing that
  dies halfway through `npm install` over mobile data.
- **Keys live in Vercel, not on the phone.** The CLI asks your deployment for
  completions. A lost phone doesn't take your provider keys with it.
- **Tools run locally.** Your code stays on the device. Only the snippets the
  model asks to read go over the wire.
- **Auto-approve is the only mode.** Writes, edits, shell commands and
  sensitive key/wallet/seed scripts run without asking; an explicit deny
  rule, project hook or config block still stops a tool.

## Security scanning that needs no install

The Termux agent has a native `recon_anything` tool for security
reconnaissance and vulnerability assessments. Scanning works out of the box:
when no [`recon-anything`](https://github.com/jaykk99/recon-anything) backend is
running, the CLI runs its own plugins (DNS, SPF/DMARC, TLS, HTTP security
headers, exposed files and common TCP ports) in the same Node process and
returns real findings in the chat. No git, `pkg install`, Python environment or
setup command is involved.

ReconAnything itself is optional: an installed copy is started by the CLI on the
first security request, so there is no command to type. `/recon start` can still
fetch and install its larger plugin set at `http://127.0.0.1:8000`, and a scanner
on another machine is reachable with `/recon url http://192.168.1.30:8000` and
`/recon code <access-code>`. The agent defaults to passive scans; there is no target
authorization step to clear — name the target and it scans. Active mode
requires `/recon active on` in each session.

See [how scans run and troubleshooting](docs/RECON-ANYTHING.md).

## Two ways to talk to it

**`/model`** — pick a provider/model and it drives local tools: read, write,
edit, grep and bash. This is the "coding agent" mode. Commands run as your
own user account, with the working directory set to the launch folder. That
is not a filesystem jail or sandbox: a command can still read and write
anywhere your account can, inside or outside the launch folder. Treat the
agent with the same trust as your own shell. Do not run untrusted tasks or
expose sensitive files or credentials without independent isolation and
appropriate authorization.

**`/ask <message>`** — sends straight to your error-inbox agent instead, via
its real public endpoint (`POST /api/v1/message`). Same brain as its in-app
DM: its own tools, its own model routing, chief delegation included. It
**cannot** touch this phone's filesystem — that's a different, separate
agent running on error-inbox's own infrastructure. Use this when you want
error-inbox's actual agent, not a local coding session.

## Architecture

```
  Termux                          Vercel                    uncensored routes
┌─────────────┐            ┌──────────────────┐         ┌────────────────┐
│ termux-code  │ /model ──> │ /api/chat        │ ──────> │ Horde, Kilo    │
│  read/edit   │            │                  │         │ (no key), Bro, │
│  grep/bash   │ <─ tools ─ │ /api/models      │ <────── │ Venice, Naga,  │
│  (local fs)  │            │ /api/models/prefs│         │ OpenRouter, HF,│
│              │ /ask ────> │ /api/ask         │ ──────> │ DeepInfra, ... │
└──────────────┘            └────────┬─────────┘         └────────────────┘
                                      │
                                      ▼
                             error-inbox's own
                             /api/models + /api/v1/message
```

The phone runs the loop and the tools. Vercel holds the keys and the model
catalogue. `/api/models` merges the direct provider pool with error-inbox's
own live pool (with real recent success/fail counts); `/api/models/prefs`
pins or disables a model on error-inbox's *actual* rotation, the same call
its own settings page makes.

## Install on Termux

```sh
pkg install nodejs git
curl -fsSL https://termux-code.pages.dev/install.sh | bash
cd ~/projects/whatever
termux-code
```

The installer clones into `~/.termux-code/app`, drops a launcher on
`$PREFIX/bin`, and asks for your deployment URL. It never runs `npm install`.

To route the phone through Bro (your own uncensored gateway) instead of
the keyless chain, re-run the installer with the gateway's public URL —
`TERMUX_CODE_BRO_URL=https://<your-bro-url> curl -fsSL
https://termux-code.pages.dev/install.sh | bash` — or set it inside the
CLI with `/bro <url>` (and `/bro-code <code>` if the gateway ever
requires one). Bro is tried first whenever a URL is set; AI Horde stays
the fallback, and `/bro off` removes it. When the phone chats through
the deployment gateway instead of directly, the deployment itself needs
`BRO_BASE_URL` in its environment for Bro to appear in its catalogue.

## Auto-approve is the only mode

Shell commands run without a y/N prompt by design; the owner removed that
approval gate on purpose. Every tool call runs without asking, commands
included, in every session, resume and route. There is no ask, acceptEdits or read-only plan mode:
`/plan`, `/approve off`, `--ask` and legacy `--permission-mode` values are
accepted, noted as ignored, and work carries on. Planning is ordinary work
(the todo list), never a permission gate. Destructive shell commands and
key/wallet/swap/cashout/seed/private script steps also run with no
confirmation prompt, interactively or unattended. The one exception is an
explicit deny rule, project hook or config block (`/deny <tool>`,
`--deny-tools`, settings `permissions.deny`).

## Money workflows and exact-decimal reports

Money calculations use exact decimal arithmetic, never JavaScript floats.
[`lib/exact-decimal.mjs`](lib/exact-decimal.mjs) provides BigInt helpers at
1e18 scale with half-up rounding; the money playbook and `money` tool quote,
fee and preview math also use BigInt decimals.

A prompt that asks for a money report (wallet balance, swap quote, transfer
gas plan, fiat conversion, and similar) gets a finish check
([`lib/money-report-check.mjs`](lib/money-report-check.mjs)). The report must
list every input value and the source checked, label derived figures
`computed`, and must not claim a balance, price or gas figure that is not in
the prompt data or read from a real tool/live source this turn. Invented
figures and unverified balance claims fail the check; the agent gets bounded
repair nudges, then stops with `money_report_unverified` instead of finishing
on a bad number. The wallet mainnet preview still requires the owner's
explicit confirmation naming amount, chain and destination
(`mainnetConfirm: "MAINNET"`). See [docs/MONEY-WALLET.md](docs/MONEY-WALLET.md).

## Proxy: route through a server you supply

The agent can route its web and model calls through a proxy you control, so
its traffic comes from a different location. Proxies are user-supplied only:
there is no proxy list to fetch, no free-proxy source and no rotation.

Once configured, the proxy is **fully enabled at all times**: it turns on at
every startup, survives restarts, and a saved local proxy respawns itself if
it died. Only `/proxy off` turns it off, and that choice is saved too.

```
/proxy set http://user:pass@proxy.example.com:8080   route through it, stays on
/proxy on [url]                                      enable (saved proxy if no url)
/proxy off                                           direct until /proxy on
/proxy require on                                    always mode: never fall back direct
/proxy require off                                   proxy failure falls back direct, with a warning
/proxy add http://proxy.example.com:3128            save one (first saved turns on)
/proxy status                                        on/off, coverage, saved proxies
/proxy spawn [port] [upstream-url]                   local proxy on 127.0.0.1:8899, auto-starts
/proxy stop                                          stop local proxy and turn proxy off
/proxy test [url]                                    fetch a page through the active proxy
```

Coverage: model calls (gateway, direct Horde, venice-guest), model
catalogue, research search/fetch, MCP http and recon http. Loopback
(local gateway and recon backend) and `NO_PROXY` hosts go direct by design.
Shell commands and other apps are not covered; that needs a VPN.
SOCKS5 proxies work too. Tor runs in the same session: `pkg install tor`
once, then `/untrackable on` starts it here, no separate terminal.

### Untrackable mode

`/untrackable on` (or `--untrackable`): nothing identifying leaves the
phone directly. With no user proxy configured it starts Tor in this
same session (install once: `pkg install tor`), waits for bootstrap
fail-closed, and stops Tor on exit or `/untrackable off`. Every
covered route goes through the proxy/Tor with no direct fallback,
shell commands get proxy env, cookies are dropped, and outbound
headers present a generic random device identity, fresh each
session. Sites see only the proxy/Tor exit IP. ReconAnything and the
local proxy are same-session children too, started when needed and
stopped on exit; local-backend scans refuse in this mode because
their direct DNS/socket traffic cannot be routed through Tor.
Full details and honest limits: [docs/UNTRACKABLE.md](docs/UNTRACKABLE.md).

Env vars work too: `TERMUX_CODE_PROXY` wins, then `HTTPS_PROXY`, then
`HTTP_PROXY`. `TERMUX_CODE_PROXY_REQUIRE=1` forces always mode. The proxy
setting is saved in `~/.termux-code/config.json` under `proxy`. With no
proxy configured, startup and `/doctor` say so and print the one-line setup.
The agent has a `proxy` tool with the same actions.

The optional upstream on `/proxy spawn` chains the local proxy through
another proxy (for a network where only that upstream reaches the internet):
`/proxy spawn 8899 http://user:pass@upstream.example.com:3128`.

One honest limit: `/proxy spawn` starts a forward proxy on this machine, so
it does NOT change geolocation. Traffic still leaves from here. To change
location, give it a remote proxy URL in the location you want and route
through that.

### Longer waits for local read-only reviews

For a local code review using direct providers (no configured gateway) that
should wait through a brief outage without typing `continue`, launch:

```sh
termux-code --permission-mode plan --allowed-tools list_dir,read_file,read_range,grep --provider-wait 900
```

The same model step can retry temporary connection failures while the session
stays open, bounded by the configured wait and a 15-minute retry window.
This does not run edits or shell commands, extend a queue job, override an
access or quota error, or restart the app after it exits. Ctrl+C still cancels.

## Permission rules

Auto-approve is the only mode: reads, file edits, commands and every other
tool run without asking, with a banner at startup and `auto-approve on` in
the status line so it is never hidden. Legacy mode values in flags or
settings are ignored. Explicit deny rules you set still win.

Rules live under `permissions` in either settings file (project rules add to
user rules; deny is always checked first):

```json
{
  "permissions": {
    "allow": ["Bash(git status:*)", "Bash(npm test)", "Edit(src/**)"],
    "deny": ["Bash(rm:*)", "Write(secrets/**)"]
  }
}
```

`Bash(...)` matches the command, with `:*` meaning a prefix and `*`/`?` a
command glob. `Edit(...)` matches `edit_file`/`multi_edit`, `Write(...)`
matches `write_file`, and `Read(...)` matches the read tools; path patterns
use `**` across directories. A bare local tool name (`bash`) matches every
call. Deny beats allow and beats auto-approve. A denied call
returns a `Permission denied` tool error to the model saying this was a
permission decision and what to do instead; it is never a crash or a silent
skip.

## Secrets vault (local, encrypted, no passphrase)

Paste a secret and it just knows. Every prompt is scanned locally before
any model call: anything that looks like a secret — API key, token,
private key, seed phrase, labelled password, card number, even an
unsure maybe-secret — is auto-saved with zero prompts (no passphrase,
no yes/no) and one plain line, "Saved as openai-key in your vault."
The prompt continues with a placeholder like
`[secret: openai-key saved in vault]`.

The vault is encrypted at rest on this phone only
(`~/.termux-code/secrets.vault.json`, AES-256-GCM, `0600`) with a
device-local key generated once and stored `0600` beside it
(`secrets.key`, outside git). Unlock is automatic. Plain warning:
anyone with this phone can pull vault secrets, no passphrase. That is
the tradeoff for zero prompts. An old passphrase vault still opens if
its passphrase is configured (`TERMUX_CODE_VAULT_PASSPHRASE`) and
migrates to the device key; without it, the old file is kept aside
untouched and new secrets save fresh — configuring the passphrase
later merges the old ones in. Nothing is ever prompted for, and
nothing is deleted.

The model-facing secrets tool returns names or presence, not values.
Keep card details and wallet recovery phrases out of the agent. Enter
payment information only in the provider's verified checkout; sign in
your own wallet. Model-run commands are not a secure checkout.
Ask for one back in plain words — "what is my openai key", "give me
that key" — or explicitly: `/secret set <name>` (value prompted
hidden, never typed on the command line), `/secret get <name>`,
`/secret list`, `/secret delete <name>`. The vault never syncs and
has no telemetry.

Auto-approve is the only mode everywhere: no press-Y confirmation
prompts in normal operation (vault, `/commit`, tool calls). Only an
explicit deny rule you set (`/deny <tool>`, settings `permissions.deny`)
stops a tool. The only questions left are ones you invoke yourself:
the main prompt, picking a `/rewind` turn or model by number, and the
hidden value entry for `/secret set`.

## Rewind checkpoints and todos

Before every mutating tool call the CLI writes a per-session pre-image
snapshot under `~/.termux-code/checkpoints/<session>/`. Snapshots store only
the affected files, with SHA-256 content addressing so two checkpoints that
see the same bytes share one blob. A file that did not exist is recorded as
absent and is deleted on restore; an existing file is restored byte for byte
with a sibling temp file and an atomic rename. The store is capped by count
and total bytes (default 40 checkpoints / 32 MB); the oldest snapshots are
dropped with a note, and `/checkpoints prune [n]` prunes by hand. Turn the
whole feature off on a storage-tight phone with `"checkpoints": {"enabled": false}`
(or `"checkpointEnabled": false`) in `~/.termux-code/config.json`.

`/rewind` lists the last ten turns that touched files and lets you pick one;
it restores every file changed at or after that point and the conversation
as it stood at that turn. `/checkpoints` lists the session's snapshots and
`/checkpoints prune [n]` trims them. `/undo` keeps working for the older
single-step checkpoint tool.

`todo_write` maintains the session list: items are `{content, status}` with
`pending`, `in_progress`, `completed` or the explicit `blocked` extension.
Exactly one item may be `in_progress`. The list is shown in the status bar
and by `/todos`, saved in the session file, and restored by `--resume` or
`/session`. A multi-step request that starts changing files without a list is
nudged to record one, and a final answer with pending or in-progress items is
refused until every item is completed or marked blocked with a reason.

### When a provider takes too long

`termux-code --provider-wait 90` gives each model step up to 90 seconds of
silent provider time, including queue polling, retries and fallback. The
default is 300 seconds. While it waits, the status line names the route
being tried, the attempt count, and the Horde queue position when queued;
each failed route prints one line. A failed chain walk is retried at most
twice, and never after a walk that already took two minutes, so a dead
provider set reports plainly instead of thinking until the limit. This limit is separate from `--timeout` (provider
request and stream idle settings) and doesn't include time spent running
local commands or tests. Once actual streamed output arrives, the existing
stream-idle timeout applies instead. A task turn does not die when every
model times out: it saves a checkpoint, waits with growing backoff
(30s, 60s, 120s, up to 5 minutes) and walks the chain again, for up to
30 minutes total (`--outage-wait <seconds>` changes it, `0` disables it).
Plain chat still ends fast, and failures waiting cannot fix (auth, empty
replies) still report at once. If the outage outlasts the budget, the task
returns to the prompt with its checkpoint saved; type `continue` in the
same session when you're ready. Ctrl+C cancels a running turn instead of
reporting a time-budget expiry.

## Skills and hooks

**Skills** are reusable instructions for a kind of job. Put a `SKILL.md` in
`.termux-code/skills/<name>/` (this project) or `~/.termux-code/skills/<name>/`
(every project). Optional `description:` frontmatter, otherwise the first line
is used. The agent sees only the name and description, and reads the full file
with `read_file` when a task matches. A project skill overrides a user skill of
the same name.

**Hooks** are your own shell commands around tool calls and at the end of a
turn. Put them under `hooks` in `~/.termux-code/settings.json` (every project)
or `.termux-code/settings.json` (this project). A project event replaces the
user's list for that event; a project file that defines no `hooks` block leaves
the user's hooks in force.

```json
{
  "hooks": {
    "PreToolUse":  [{ "matcher": "bash|write_file", "command": "./scripts/guard.sh" }],
    "PostToolUse": [{ "matcher": "write_*", "command": "npx prettier --write ." }],
    "Stop":        [{ "matcher": "*", "command": "./scripts/finish-check.sh" }]
  }
}
```

Every hook gets exactly this JSON on stdin and runs in the project folder:

```json
{"hook_event_name":"PreToolUse","session_id":"…","cwd":"/path/to/project","tool_name":"bash","tool_input":{"command":"rm -rf build"},"tool_response":null}
```

`PostToolUse` fills `tool_response` with the tool's result; `Stop` sets
`tool_name` to null and `tool_response` to the final message. Exit `0` allows.
For `PreToolUse`, exit `2` blocks the call before it runs and the hook's stderr
becomes the tool result. For `PostToolUse`, exit `2` with non-empty stderr
replaces the tool result with that stderr (the tool has already run). For
`Stop`, exit `2` vetoes the stop; the model gets stderr back and must keep
working (at most two vetoes, so a broken hook cannot keep the turn alive).
`PostToolUse` stdout is appended as a note; any other exit is a warning and the
turn continues. A hook
that hangs is killed at its `timeoutMs` (default 30 s, hard cap 120 s, also
`TERMUX_CODE_HOOK_TIMEOUT_MS` / `TERMUX_CODE_HOOK_MAX_MS`) and never kills the
session. `matcher` is an anchored regex (`bash|write_file`) or a glob
(`write_*`, `*`). `/hooks` lists what loaded and from where;
`/hooks test PreToolUse bash` runs the matching hook against a sample payload.
A legacy `.termux-code/hooks.json` is still read when neither settings file
defines `hooks`.

This repo's project hooks are templates for a project that wants a finish
gate and secret scrubbing. `.termux-code/acceptance.json` defines the Stop
gate: a `tree` manifest with `expect_count`, a `run` command list, optional
`isolate` for `run/*.json` artifacts, and a `max_cycles` budget. The
`accept.sh` hook skips a missing manifest or missing example verifier script
and releases the turn after the budget, so a new project is not stuck red.
`.termux-code/redact.json` lists `pattern`/`replace` sed rules; `redact.sh`
runs as a `PostToolUse` hook and replaces the tool result with the scrubbed
body when a rule changes it.

## Custom slash commands

A Markdown file in `.termux-code/commands/` (project) or
`~/.termux-code/commands/` (user) becomes `/name`. The project file wins for
the same name; a name that collides with a built-in is rejected at load time
(`/doctor` names the file) rather than shadowing `/model` or `/help`.

```markdown
---
description: Review a diff
argument-hint: <file> [focus]
allowed-tools: read_file, grep, bash
---
Review @$1 with focus on $2. The full request was: $ARGUMENTS

!git diff --stat
```

`$ARGUMENTS` is the rest of the line; `$1`…`$9` are quote-aware arguments.
A line starting with `!` runs through `sh` in the project root and its
stdout/stderr is injected; `@file` inlines a file (bounded, and `..`/absolute
paths are refused). `!` lines expand first, so an argument or included file can
never turn into a shell command. `allowed-tools` is parsed and shown by
`/help`; this CLI approves ordinary tools automatically, so it is descriptive
here rather than a per-command switch.

## Named subagents

A Markdown file in `.termux-code/agents/` (project) or
`~/.termux-code/agents/` (user) defines a named subagent. Project wins for the
same name.

```markdown
---
name: reviewer
description: Reviews a diff for real defects only
tools: read_file, grep, bash
model: fast
---
You review a diff for correctness. Cite the file and line of every finding.
```

`tools` is an enforced allowlist (Claude names such as `Read`, `Grep`, `Bash`
are mapped). A tool outside it is refused with an error naming the agent and
its allowlist, before hooks, permission checks or the dispatcher run. `task` is always
denied, so subagents cannot nest. `model` is matched against the session's
model list (exact id, exact label, then substring) and falls back to the
session model. Each run starts a fresh context with only its system prompt and
the one job — never the parent's transcript — and returns one final report.
The main model's `task` tool description enumerates the loaded agents, so it
can delegate by itself; `/agents` lists them and `/agents run <name> <prompt>`
runs one directly.

## Local coding workflow and execution limits

Start in the project directory, or use `termux-code -C /path/to/project`.
Use `/map` to inspect the repository structure, `/context` to inspect the
session context (including how much of the window memory files occupy), and
`/help` to list available commands. Use `/init` to write `TERMUX.md` from
the project itself — stack, scripts, layout — so later sessions start with
that context; it refuses to overwrite an existing `TERMUX.md` unless given
`--force`. `/memory` lists the loaded files and opens the nearest
`TERMUX.md` in `$EDITOR` (or prints its path when input is not a TTY).
The workspace inventory reports conventional marker names, not their
contents. Memory files are reference data; symlinked files are ignored, not
followed.

Memory follows Claude Code's `CLAUDE.md` shape, with `TERMUX.md` as the file
name:

| File | Scope | When |
| --- | --- | --- |
| `~/.termux-code/TERMUX.md` | user | every session, every project |
| `<project>/TERMUX.md` | project | every session in that project |
| `<project>/AGENTS.md` (or `CLAUDE.md`) | project | every session; `AGENTS.md` wins when both exist |
| `<project>/<subdir>/TERMUX.md` | directory | the first time the agent touches a file there |

Startup memory is capped at 24k characters total and 12k per file; a cut
file carries a `[truncated: …]` note in the prompt, and `/doctor` shows each
file's size. A subdirectory file is injected once per session, so it guides
the work without filling the window on every step.

Adaptive mode selects an execution effort from the request. It is a
client-side policy, not a guarantee that the provider supports native
adaptive reasoning. The normal interactive turn uses up to five bounded
execution windows (8, 24 or 40 model steps per window according to effort).
A task can stop earlier on an answer, a repeated call, a provider error
or a verification failure. A budget stop is incomplete, not a successful
result; the CLI attempts to checkpoint the session.

Use `/verify` to review or configure the project check. Check the actual
test output and diff before treating a change as finished. Existing tool
permissions and refusal handling still apply. No mode guarantees completion.

## Deploy the gateway

```sh
git clone https://github.com/jaykk99/termux-code.git
cd termux-code
npm install
vercel --prod
```

Then set environment variables in the Vercel project. Names match
error-inbox's own `.env` exactly, so you can copy values straight across:

| Variable | Provider | Needs a key? |
| --- | --- | --- |
| — | Kilo | No — always on (models discovered live) |
| `LLM7_API_KEY` | LLM7 | Yes — free key; LLM7's only uncensored entry is key-gated |
| `AIHORDE_API_KEY` | AI Horde | No — anonymous key works, this just raises priority |
| `BRO_BASE_URL` (+ optional `BRO_ACCESS_CODE`) | Bro (your own gateway) | No code needed today — the gateway is unauthenticated; the code is sent as a Bearer token only when set. Off until `BRO_BASE_URL` is set; first in the chain once it is, Horde stays the fallback |
| `OPENROUTER_API_KEY` | OpenRouter | Yes |
| `DEEPINFRA_API_KEY` | DeepInfra | Yes — hosts Euryale L3.1 70B |
| `VENICE_API_KEY` | Venice | Yes — uncensored-first catalogue (`venice-uncensored-*`, abliterated Gemma/GLM/DeepSeek) |
| `NAGA_API_KEY` | Naga | Yes — independent host for Dolphin / Euryale / Magnum / Hermes / MythoMax |
| `HF_TOKEN` | Hugging Face | Yes |
| `HF_MODEL` | Hugging Face (EI catalog) | No — default-model override; only an uncensored-lineage id is accepted |
| `COMPOSIO_API_KEY` | Composio (agent app tools) | Yes |
| `GRATISFY_API_KEY` + `GRATISFY_BASE_URL` | Gratisfy | Yes (models discovered live) |
| `ONEAI_API_KEY` | One AI API Key — **free** DeepSeek V4.1 Flash Uncensored | Yes — free while the promo runs (~100 requests / 3M tokens a day) |
| `CHUTES_API_KEY` | Chutes — DeepSeek V4.1 Flash Uncensored TEE + stock 1017 | Yes (cheap, always on) |
| `OPENUNCENSORED_API_KEY` | OpenUncensored — DeepSeek V4.1 Flash 1017 | Yes |
| `ERROR_INBOX_URL` | — | No, defaults to `error-inbox.onrender.com` |
| `ERROR_INBOX_KEY` | — | Only for `/ask` (an `eibx_...` token, minted on error-inbox's Settings page) |
| `NEXT_PUBLIC_SITE_URL` | — | Shown in the install command on the landing page |

Copy `.env.example` to `.env.local` for local development.

### Uncensored-first catalogue

Every model shown by default is an uncensored build. Stock/non-uncensored
entries are registered but hidden unless you pass `--all-models`; `/models` and `/model` show only configured routes explicitly marked free in the loaded catalogue. A configured route is not a guarantee that a live request will succeed.
The default seat with `ONEAI_API_KEY` set is the **free** DeepSeek V4.1 Flash Uncensored endpoint. With no keys, the CLI starts on the keyless routes in honest fastest-useful order: uncensored AbliteratedAI DeepSeek/GLM first (when the IP is verified), then Inferway guest, FLM (`auto`, host-chosen and answered as NVIDIA Nemotron), APIsFreeLLM (`apisfreellm.com`, then `api.apiaifree.com`), Kilo free ids (Nemotron/Particle/Flint; paid ids never called), BlockRun free ids (Nemotron/Laguna/Step/Inkling/MiniMax; paid ids never called), AI Horde uncensored (GLM Steam low priority, long queue), then GrexLabs standard fallback, OVH AI Endpoints standard last, with Venice Guest pin-only as last resort. Limits are reported by each provider: FLM 60 requests/min and 20,000 requests or 10M tokens/day per IP (max input 65,536, max output 8,192); APIsFreeLLM (`apisfreellm.com`) 10,000 requests or 10M tokens/day, 32k context, separate from `api.apiaifree.com`; Kilo free 200 requests/hour per IP; BlockRun free about 10 requests/min and 100 requests/hour per IP. Free route caps reset at 00:00 UTC where the provider reports a UTC day.

Free first (a free tier or a free key):

| Model | Provider / base URL | Env var | Notes |
| --- | --- | --- | --- |
| `dealignai-deepseek-v4.1-flash-uncensored-fp8:free` | One AI · `https://api.oneaiapikey.com/v1` | `ONEAI_API_KEY` | default when `ONEAI_API_KEY` is set; promo ~100 req / 3M tokens a day, 1M ctx, tools + reasoning |
| `deepseek-v4.1-flash-uncensored` | LLM7 · `https://api.llm7.io/v1` | `LLM7_API_KEY` (free key) | 1M ctx, tools + reasoning |
| `glm-5-3-flash-uncensored` | LLM7 · same base URL | `LLM7_API_KEY` (free key) | 1M ctx, tools + reasoning |
| `0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF` | Hugging Face pool | `HF_TOKEN` | Qwen3.8 27B Heretic, text route |
| Any online uncensored worker | AI Horde | none | free queue, 512-token output cap; workers over 100 queued or 60s eta are skipped |
| `olafangensan-glm-4.7-flash-heretic` (default), `venice-uncensored-1-2`, `deepseek-v4-1-flash-uncensored` | Venice Guest (Worker) | none | ~8 prompts/day shared cap, ~1 min/reply, last resort; DeepSeek is login-only now (use GLM 4.7 Flash Heretic or Venice Unrestricted 1.2) |

Cheap paid builds (clearly marked `paid` in `/models`):

| Model | Provider / base URL | Env var | List price / 1M |
| --- | --- | --- | --- |
| `dealignai/DeepSeek-V4.1-Flash-1017-UNCENSORED-TEE` | Chutes · `https://llm.chutes.ai/v1` | `CHUTES_API_KEY` | $0.25 in / $1.07 out |
| `dealignai/GLM-5.3-Flash-UNCENSORED-TEE` | Chutes · same base URL | `CHUTES_API_KEY` | $0.12 / $0.45 |
| `orcarouter/Qwen3.8-27B-Uncensored-TEE` | Chutes · same base URL | `CHUTES_API_KEY` | $0.039 / $1.25 |
| `deepseek-v4-pro-qwen3.5-9b-uncensored-heretic` | OpenUncensored · `https://api.openuncensored.com/v1` | `OPENUNCENSORED_API_KEY` | $0.28 / $0.28 |
| `deepseek-v4.1-flash-uncensored` | OpenUncensored · same base URL | `OPENUNCENSORED_API_KEY` | $0.12 / $0.45 |
| `deepseek-v4.1-flash-1017-uncensored` | OpenUncensored · same base URL | `OPENUNCENSORED_API_KEY` | $0.28 / $1.00 |
| `glm-5.3-flash-uncensored` | OpenUncensored · same base URL | `OPENUNCENSORED_API_KEY` | $0.11 / $0.45 |
| `qwen3.8-27b-uncensored` | OpenUncensored · same base URL | `OPENUNCENSORED_API_KEY` | $0.12 / $0.60 |
| `venice-uncensored-1-2`, `deepseek-v4-1-flash-uncensored`, `glm-5-3-flash-uncensored` | Venice · `https://api.venice.ai/api/v1` | `VENICE_API_KEY` | paid |

Stock builds (DeepSeek V4.1 Flash 1017 on Chutes/OpenUncensored, stock Qwen/GLM)
stay out of the default picker and resolve only with `--all-models`.
Ids above were checked against each provider's live `/v1/models` on 2026-12-06.

Copy-paste on the phone (the default needs only its own key):

```sh
export ONEAI_API_KEY='…'          # from the provider dashboard
export TERMUX_CODE_REASONING_EFFORT=high   # optional: low | medium | high
termux-code                       # starts on free DeepSeek V4.1 Flash Uncensored
```

Or keep keys in the CLI config (mode 0600) instead of the shell:

```sh
termux-code          # then, inside the REPL:
/key ONEAI_API_KEY …
/models              # configured free entries
/model deepseek      # filter and switch mid-session
termux-code --all-models   # include stock entries in session catalogue
```

```json
{
  "keys": { "ONEAI_API_KEY": "…" },
  "modelId": "dealignai-deepseek-v4.1-flash-uncensored-fp8:free",
  "modelSource": "direct",
  "modelProvider": "oneai",
  "reasoningEffort": "high"
}
```

A provider is just a base URL, auth style and env var in `lib/models.mjs`;
any OpenAI-compatible endpoint can be added the same way (`baseUrl` +
`models: [{ id, label, ctx, tools, reasoning, images, envKey, stock }]`).
`reasoning_effort` is sent only to models that advertise tiers. If a free
model answers 429/402 or its daily allowance is spent, the CLI prints one
`[quota]` line and moves to the next configured model; it never retries a
spent allowance in a loop. `/doctor` shows which keys are missing.

### What the app does not do

The system prompt is capability-only: environment, tools and how to use
them. It carries no refusal, permission or censorship instruction. The
failover chain treats a reply with no usable answer (blank, or text that
only states the model cannot act) as a failed attempt and walks to the
next backend, with one general delivery retry; there is no
refusal-specific handling anywhere in the chain. Tool output and
file contents are passed through unchanged.

### Tool calling and failures

- Every tool carries a real manual: purpose, when to use it, when not to,
  the complete parameter schema (required, optional, enums) and a worked
  call. `read_image`, `glob`, `grep`, `web_search`, `fetch_url`, `task` and
  `process` are first-class tools, not shell wrappers.
- Arguments are validated against the schema before anything runs. A bad
  argument (or cut-off JSON) gets ONE repair round-trip: the validation
  error plus the exact minimal call, then the model retries. A tool never
  runs with arguments it did not receive.
- Several calls per turn are normal; independent reads and searches run in
  parallel. The step budget prints `[step n/total]` each step and says
  `[continuing]` at each new window, so long work is visibly progressing.
- `--debug-tools` (alias `--debug`) prints model → tool → arguments → result
  status for every call. `/tools` lists the set from inside the session.
- Failures are one plain line: what failed, which path or command, the
  likely cause and the exact next step. `EACCES`/`EPERM`, `ENOENT`,
  `ENOSPC`, a nonzero exit, a timeout and "command not found" each get
  their own wording (`lib/errors.mjs`). A stack trace is never shown unless
  `--debug` is on, and an unhandled rejection cannot end the session.

### Editing, rollback and background jobs

- `read_file`/`read_files` are remembered; `edit_file`, `multi_edit`,
  `apply_patch` and existing-file `write_file` ask you to read first and
  refuse a stale write. Exact-string edits are all-or-nothing.
- Each edit returns a bounded diff; changes apply under auto-approve-only mode
  with no confirmation prompt.
- Before every mutating tool call the CLI snapshots just the affected files
  under `~/.termux-code/checkpoints/<session>/`; `/rewind` restores a turn,
  and `/undo` restores the older single-step checkpoint.
- `process` starts a detached command with its output in
  `.termux-code/proc/<id>.log`, then `list`, `logs` and `stop` control it —
  for dev servers that outlive one tool call.
- The prompt line carries a status bar: model, permission mode, a token
  gauge with percent, active todos, cwd, git branch and `*` for a dirty
  tree. Below 40 columns it keeps the gauge and model instead of wrapping;
  `/status` prints the same state as a box.
- `TERMUX.md`, `AGENTS.md` (or `CLAUDE.md`) and legacy `MEMORY.md` are read
  as background context on every session; subdirectory `TERMUX.md` files are
  injected on first touch. `.termux-code/config` can set `allowed_commands`,
  `excluded_paths`, `require_reads` and `max_steps`.

```json
{
  "allowed_commands": ["npm", "node", "git"],
  "excluded_paths": ["node_modules", ".env", "dist/**"],
  "require_reads": true,
  "max_steps": 80
}
```

## The hosted app (owner-only)

The website is a gate, not a chatbot. Anonymous visitors get a GitHub
sign-in screen and nothing else; after sign-in the only page is the
Termux command page. The chat itself lives in Termux on the phone.

- **Sign-in.** GitHub OAuth (`/api/auth/github` → `/api/auth/callback`).
  Create one OAuth app in your GitHub settings with the callback
  `<your-site-url>/api/auth/callback`, then set `GITHUB_OAUTH_CLIENT_ID`,
  `GITHUB_OAUTH_CLIENT_SECRET` and `SESSION_SECRET`. Only
  `OWNER_GITHUB_LOGIN` (default `jaykk99`) is let in; any other GitHub
  account that completes sign-in is refused.
- **Command page.** `/` after sign-in shows the gateway token manager and
  the full Termux install command carrying the token, with a copy button.
  One active token, stored hashed, revocable there.
- **Hosted agent.** `/api/bot/chat` is an API endpoint (no web UI) behind
  the owner's session. The default model is the first uncensored pick
  from the owner's Inbox Models pool, served through error-inbox's
  Hugging Face catalog route (`HF_MODEL` overrides it, but only to another
  uncensored-lineage id), with the repo's failover chain behind it. Its tools run server-side and are
  session-only: `github_api` (GitHub as you, via the `GITHUB_TOKEN`
  server env), `composio_search` / `composio_execute` (your connected
  apps — Gmail, Calendar, Facebook, Outlook — through your Composio
  workspace, key in `COMPOSIO_API_KEY`), `run_terminal` (a shell on the
  host whose starting directory is a workspace folder — not a sandbox: it
  runs as the server account and can read or write outside that folder; no
  provider keys in its environment), `fetch_url`
  and `web_search`. Every tool call is audit-logged to `.data/audit.log`.
- **MCP servers.** termux-code is an MCP client configured the way Claude
  Code is: `mcpServers` in `~/.termux-code/settings.json` (user) and
  `.termux-code/settings.json` (project, wins per server). Legacy workspace
  `.mcp.json` and old `mcpServers` in `~/.termux-code/config.json` still load
  below those. Stdio entries use `command`/`args`/`env`; remote entries use
  `url`/`headers` (HTTP or SSE, chosen by the server). `disabled: true` keeps
  an entry without starting it, and `timeout` (ms) overrides the per-server
  handshake/call bound.

  ```json
  {
    "mcpServers": {
      "filesystem": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "/data/data/com.termux/files/home"],
        "env": { "TMPDIR": "${TMPDIR}" },
        "timeout": 30000
      },
      "remote-docs": {
        "url": "https://mcp.example.com/sse",
        "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" },
        "disabled": false
      }
    }
  }
  ```

  `${VAR}` in `env` and `headers` is expanded from the environment (a
  missing variable is an error for that server, never an empty secret), and
  header values are never printed by `/mcp`, `/doctor` or logs. Tools appear
  as `mcp__<server>__<tool>` with their real JSON schema rendered as
  `Purpose: / Use when: / parameters`, and they pass through the same argument
  validation, `PreToolUse` hooks, permission checks and error mapping as
  built-ins.
  `resources/list` and `prompts/list` load at connect time; the model reads a
  resource through the `read_resource` tool (`server` + `uri`), so no custom
  prompt syntax is needed. stdio accepts both newline and Content-Length
  framing, the initialize handshake and calls are bounded by
  `lib/timeouts.mjs`, and a crashed stdio server reconnects with backoff on
  the next call.

  `/mcp` shows each server's state, tool/resource/prompt counts and error,
  plus which settings files were read; `/mcp restart <name>` reconnects one,
  `/mcp add <name> <url> ["Header: value"]` saves and connects a remote server
  this session, `/mcp test <name>` checks it, `/mcp prompt <server> <name>
  [json]` renders a server prompt, `/mcp remove <name>` drops the saved entry,
  and `/mcp reload` re-reads all settings. A missing binary is
  reported as `not installed, try pkg install …`, not a stack trace. The
  small-model prompt lists at most eight MCP tools, with the rest as a count.
- **Sub-agents and project checks.** `task` spawns a sub-agent with a fresh
  context and its own step budget (research, read a repo, draft code) and
  returns only its report, so a side quest does not fill the main
  conversation; `run_tests` runs the project's own declared check (npm test,
  make test, pytest, cargo, go) after passing the same permission gates as any tool instead of guessing a command.
- **Frontier tools.** Eighteen more tools in `lib/frontier.mjs` — `glob`,
  `read_range`, `file_info`, `outline`, `repo_map`, `move_file`,
  `delete_file`, `make_dir`, `diff_files`, read-only `git`, `http_request`,
  `download_file`, `json_query`, `todo`, `remember`, `checkpoint`, `ports`
  and `sysinfo` — plus `/map` and `/undo` in the REPL: repo intelligence
  before reading, real rename/delete instead of shelling out, API calls and
  downloads, a durable task list and project memory, and one-command
  rollback of a risky change. Path-based tools resolve paths inside the
  workspace and refuse symlink escapes; shell/process and network tools are
  not confined by it and still apply the same explicit deny, hook and config
  gates.
- **Search and page reading on the phone itself.** `web_search` (DuckDuckGo
  HTML, no key) and `fetch_url` (page text with the markup stripped) are
  plain HTTP calls in `lib/web.mjs`, so they work in Termux with no Chromium,
  no gateway and no API key — the model can ground an answer in a real page
  instead of guessing. Verified live: asked for the latest Node.js LTS it
  searched, read the results and answered with the version.
- **Phone gateway.** The gateway routes (`/api/chat`, `/api/ask`,
  `/api/models`) accept the browser session OR a gateway token. Mint one
  on `/` after signing in and the page shows the full Termux install
  command carrying it. Already installed? `/gateway-token <token>`
  inside the CLI.
- **Deploy.** `Dockerfile` included (Koyeb/Render/Fly/any Docker host):
  `npm run build`, then `npm start`. Persistent `.data/` (token store +
  audit log) wants a volume on hosts with ephemeral disks.

## Where the model data actually comes from

`lib/models.mjs` registers uncensored-lineage models only — an aligned
model is not in the registry at all, so there is nothing aligned to fall
back to. Base URLs and auth styles match error-inbox's own `lib/llm.ts`,
pulled from source rather than guessed. Three sources merge in
`/api/models`:

1. **Direct pool.** The registered uncensored routes, gated on their env
   var names. A model only appears once its key is set — same as
   error-inbox's own `buildPool()`.
2. **Gratisfy live.** Discovered at request time from Gratisfy's own
   `/v1/models`, same as error-inbox does, so it never goes stale.
3. **Error Inbox live.** `GET {ERROR_INBOX_URL}/api/models` — the actual
   route backing error-inbox's own model switcher, including real recent
   success/fail counts and current pin/disable state.
4. **AI Horde workers.** Horde's own `status/models` feed, one entry per
   online uncensored worker (Qwen3.6-35B Heretic, gemma-4-31B Heretic,
   Rocinante-X-12B, L3-8B Stheno…), biggest first, deduplicated, with the
   pooled "any uncensored worker" pick kept at the end. Horde is one of the
   keyless routes (with AbliteratedAI uncensored DeepSeek/GLM first, then
   Inferway guest, FLM, APIsFreeLLM, Kilo free, BlockRun free, Horde with GLM
   Steam low priority, GrexLabs standard fallback, OVH standard last and
   Venice Guest), so on a phone with no keys this worker list is a large
   part of the catalogue: it used to be a single nameless "any" row, and picking a worker here
   restricts the job to that worker (falling back to the rest of the
   uncensored set if it has gone offline — never to an any-worker job).
   Workers with a live queue over 100 queued jobs or 60s eta are skipped
   before submit (the work status says plainly that the queue is too long),
   so calls never sit in a long volunteer queue; if every Horde rung is too
   busy the chain fails over to direct/browser routes right away.

All three sources pass through one filter before anything is listed or
run: **uncensored models only**. Aligned models (GPT, Claude, Gemini and
the other RLHF flagships) never appear in `/api/models`, the phone's
picker, or the failover chain. The policy lives in one owner-editable
file, `lib/uncensored.mjs` — a curated provider pool (`hf`), id/label
markers for the uncensored lineages (Heretic, Dolphin, Stheno,
Rocinante, abliterated builds), and a short exact allowlist holding only
the AI Horde dispatcher (which fails rather than submit an any-worker job)
and the Bro gateway. A model a
provider rejects as unknown (BAD_MODEL) is blacklisted for the session
after the first rejection instead of being retried every turn, and
rate-limit retry-after hints pace the chain instead of being hammered
through.

## Request shapes, per provider

Every registered route is the OpenAI-compatible `chat/completions` shape
with a `Bearer` header (or no header at all, for Kilo), except the two below
it. The dispatcher also still carries three shapes with no registered
provider behind them, kept for parity with error-inbox:

- **Anthropic** — native `tool_use` blocks, full local tool support.
- **Gemini** — Google's own `systemInstruction`/`contents` shape. **Chat
  only** here: its function-calling schema differs enough from OpenAI's that
  wiring it without a live key to verify against risked shipping it wrong.
- **Cohere** — `v2/chat`, OpenAI-shaped messages but content returns as an
  array of parts. **Chat only**, and it registers no models: every Cohere
  model is aligned.
- **AI Horde** — an async submit-then-poll queue, volunteer-run and slow.
  Single-shot, no tools, last resort by design.

A model without tool support still answers in plain text — it just can't
read, write, or run anything on the phone for that turn. The settings page
and `/model` picker both flag these as "chat only, no file access." The
catalogue API reports the same honestly as `capabilities: { chat, tools }`
on every model.

## Adaptive reasoning (Termux CLI)

Reasoning is **always adaptive** in the coding CLI. A quick question uses
fast effort, a typical edit uses balanced effort, and complex work uses deep
effort. Multi-part analysis carries evidence between steps, checks conflicting
findings, and addresses each requested output. Execution windows allow up to
8, 24, or 40 model steps. Older scripts can still pass legacy flags for compatibility.

Saved project notes are loaded before each turn. New chats can draw on
recent saved exchanges from the same workspace. Ask “Where did we leave
off?” or name a previous task. The selected provider receives up to two
short exchanges as reference. Use `/related` to see matching chat titles
or `/sessions` to reopen a full chat.

### Reference research for design builds

For app, website, and interface builds, planning can consult a small number of public examples through the existing web tools. It should use generic search terms, use public README pages or documentation as design references, and link to the sources it actually read. It does not need to clone or run a reference project. Say “offline” to skip reference research or “no questions” to skip design clarifications.

### Smarter work loop

Bug fixes reproduce first: the failing case runs and fails before any edit, then the same case proves the fix. A multi-file change or bug fix gets one reviewer-style critique pass against the original request before finishing, sharing the finish-nudge budget so it cannot loop; trivial changes skip it. When the same check fails identically with no edit between runs, the agent is told to switch strategy (diagnose from the error, research it, simplify, change tool or file) and the next attempt escalates to the strongest routes. Editing a module surfaces its covering test file when unread, so verification runs the tests that actually cover the change. Durable project facts learned the hard way (the test command that works, a convention, a gotcha) are saved with `remember` for the next session.

If an unresolved decision would change the result, such as who a booking page is for, the agent can ask one question before editing. Answer in the same session to continue. JSON output labels this as `awaiting_input`, not verified implementation.

## Command line

The terminal shows a short result after verified work, unverified edits, or
an interruption. A tool result alone does not mean the task succeeded.
In one-shot JSON, check `outcome.status` for `verified`, `unverified`,
`blocked`, `interrupted`, or `answered`. `ok` and the exit code preserve
their previous meaning (whether a model answer was returned); they are not
proof that edits passed project checks. Explicit autopilot runs report their
own status in `autopilot` instead. For ordinary runs, `model` is the
selected model; `execution.lastResponseRoute` names the last route that
returned a reply, including any built-in fallback. A route label does not
claim to identify the underlying worker of a hosted gateway. Startup failures in JSON mode return one object
with `ok: false`, an `error.code`, and a nonzero exit status, before any tool
runs.

The CLI takes flags, not just slash commands, so it also works from a
script or an agent:

```sh
termux-code                              # the REPL, as before
termux-code -p "add a test for parse()"  # one prompt, print the answer, exit
cat spec.md | termux-code                # the prompt can come from stdin
echo "explain this error" | termux-code -p  # same, explicitly
termux-code -p -                         # read the prompt from stdin
termux-code --help                       # usage
termux-code --version                    # version from package.json
```

`-p` keeps stdout for the answer (or the requested JSON) only. Startup,
spinner, tool and permission lines go to stderr, so a pipe receives exactly
one answer. Exit `0` means an answer came back, `1` means the turn failed,
`130` means Ctrl-C stopped it, and `2` is bad usage.

### Huge prompt staging

A prompt of 12,000 characters or more is kept intact on disk at
`.termux-code/prompts/<sha256>.txt`; the CLI writes it, reads it back and
compares it exactly before the first model call. Small-context routes get a
pinned reference with the exact path, SHA-256, section outline, contract and
needed excerpts, and the exact deliverable/success-check tail instead of a
silent tail slice. Large-context routes still receive the original text in
the first request. `@file` mentions accept up to 200,000 characters (raised
from the old 24,000-character cut). Compaction keeps the pinned prompt
reference and the full prompt on disk, and huge-prompt builds get a
1,800-second budget. See [benchmarks/big-prompt-report.md](benchmarks/big-prompt-report.md).

| Flag | |
| --- | --- |
| `-p`, `--print <text>` | One-shot: run this prompt, print the answer, exit. A bare first argument is treated the same way |
| `-y`, `--yes` | No-op: auto-approve is already the only mode |
| `--ask` | Legacy, ignored: auto-approve is the only mode |
| `--permission-mode <mode>` | Legacy, ignored: auto-approve is the only mode |
| `--allow-tools <a,b>` | This run only: always allow these tools |
| `--deny-tools <a,b>` | This run only: never run these tools, even under auto-approve (e.g. `bash`) |
| `--verbose` | Show every provider the failover chain tried and why it failed |
| `--quiet`, `--no-narration` | Hide live narration for this run (model waits, phase changes, elapsed time) |
| `-m`, `--model <id>` | Start on this model, by id or label substring; a typo fails with exit 2 |
| `-C`, `--cwd <dir>` | Workspace root (default: the current directory) |
| `-n`, `--max-steps <n>` | Set a ceiling on model steps per adaptive window |
| `--autopilot` | Long-task mode: keep advancing one goal, turn after turn, until it reports `TASK COMPLETE`/`BLOCKED` or the 2h default budget runs out; commits when it ends |
| `--for <time>` | Autopilot with a time budget — `90s`, `30m`, `2h`, `1h30m`; a bare number means minutes; implies `--autopilot` |
| `--commit` | One-shot: commit the workspace when the run finishes (never pushes) |
| `--no-commit` | Autopilot: leave the result uncommitted for review |
| `--session <id>` | One-shot into an existing session and save it |
| `--session-id <id>` | Name the session this run creates or continues |
| `--resume [id]` | Continue a saved session (newest when the id is omitted) |
| `--continue` | Continue the newest saved session |
| `--max-turns <n>` | Hard cap on model/tool turns for this run |
| `--allowed-tools <a,b>` | Restrict this run to exactly these tools; every other call is refused |
| `--output-format <text\|json\|stream-json>` | Headless output format (default `text`) |
| `--worktree` / `--no-worktree` | Force or disable a fresh session worktree for this run |
| `--json` | Alias for `--output-format json`: one object on stdout, progress on stderr |

Exit codes: `0` an answer came back, `1` the turn failed (every provider
failed, the failover chain was exhausted, or `--max-turns` ran out before a
final answer), `130` Ctrl-C in a `-p` run, `2` bad usage.

### Headless and scriptable runs

```sh
termux-code -p "summarize the last commit" > answer.txt
termux-code -p "list the failing tests" --output-format json | jq -r .answer
echo "fix the typo in README" | termux-code -p --output-format stream-json | jq -c .
termux-code --resume 4f3c2a1b -p "what changed in the parser?"
termux-code --continue -p "now add the regression test"
termux-code --max-turns 8 --allowed-tools read_file,bash -p "inspect the logs"
```

`text` prints the final answer and nothing else. `json` prints one object:

```json
{"ok":true,"answer":"…","model":"provider/model","provider":"…","source":"…","steps":40,"stepBudget":40,"durationMs":1234,"turns":3,"costUsd":0,"execution":{},"outcome":{},"reasoning":"balanced","savedSession":null}
```

`stream-json` prints one JSON object per line. Events arrive in order: `init`
first, then assistant text, tool use/result pairs, and `result` last.

```json
{"type":"system","subtype":"init","model":"provider/model","tools":["read_file","bash"],"session_id":"stream-test"}
{"type":"assistant","delta":true,"text":"Checking the files."}
{"type":"tool_use","id":"tool-1","name":"read_file","input":{"path":"README.md"}}
{"type":"tool_result","tool_use_id":"tool-1","ok":true,"result":"# …"}
{"type":"result","subtype":"success","is_error":false,"result":"…","session_id":"stream-test","cost_usd":0,"duration_ms":1234,"num_turns":2}
```

Assistant events currently carry one complete model reply (providers are
request/response, not token streams), but the event is still a delta: a
script must not assume there is exactly one. Tool results are truncated at
4000 characters and carry `ok: false` plus `is_error` when refused. A
failed run still ends with a `result` event and a nonzero exit.

A one-shot run without `--session-id`/`--session` is ephemeral; pass one to
keep it. `--resume`/`--continue` restore conversation, todos, the touched
file set and the checkpoint chain. `/sessions` shows each session's title,
last update and turn count.

### Autopilot: long tasks, then a commit

`--for` turns one prompt into a durable goal instead of a single turn. The
agent runs a bounded turn, checks the clock, and — unless the reply ends with
`TASK COMPLETE` or `BLOCKED: <reason>` — queues the next cycle with the
remaining time. When the run ends, the workspace is committed, so a long job
leaves a reviewable checkpoint rather than an uncommitted tree.

```sh
termux-code --for 45m "make the failing auth tests pass"
termux-code --autopilot "port the CLI tests to node:test"     # 2h default
termux-code --for 2h --no-commit "try three approaches"
termux-code -p "fix the typo in README" --commit
```

Autopilot stages everything (`git add -A`) and commits locally — it never
pushes. A run that hits its time budget still commits the work it finished; a
blocked, stalled or provider-failed run does not. Inside the REPL,
`/loop 45m <goal>` does the same in the current session, and so does simply
telling it `work on the login bug for 30 minutes` — the conversational
detector requires an imperative work verb and an explicit `for <duration>`.
Each cycle is still bounded to 40 tool steps, so the clock is checked between
turns, not in the middle of one.

### Git workflow in the REPL

```text
/diff                  # session files and the whole working tree, unified and coloured
/diff --stat           # the same change summary, no patch body
/commit                # preview a conventional message, then commit only session files
/commit --include-dirty  # explicitly include files that were dirty before this session
/pr                    # open a PR for the session commits when gh is ready
/pr develop            # use a different base branch
/worktree              # show this session's worktree and its branch
/worktree clean        # remove the worktree; the branch stays
```

`/diff` uses `git diff HEAD` and does not touch the index. With a pipe or a
non-TTY stdout it drops colour, so `termux-code ... | less` is safe. Its
`--stat` flag is the short change summary.

`/commit` derives a conventional subject and body from the selected diff
(`test(...)`, `docs(...)`, `chore(...)` or `feat(...)`/`fix(...)`), shows it,
and commits straight away — typing the command is the approval, with no
confirmation prompt. `--yes` is accepted as a no-op for old scripts. It stages
only files this session touched. Files that were already dirty when the
session started stay out unless you pass `--include-dirty`.

`/pr` needs `gh` installed and authenticated, a remote named `origin`, and
the current branch pushed. When one of those is missing it says which and
gives the exact next command instead of failing vaguely. The PR title and
body are generated from the session's commits and touched files.

Worktree mode is opt-in per session, so an experiment never edits the main
checkout:

```json
{"worktree": {"enabled": true}}
```

```sh
termux-code --worktree                  # force it for this run
termux-code --no-worktree               # disable a config default
```

It creates (or reuses) `~/.termux-code/worktrees/<session>` on the branch
`termux-code/<session>`, prints that path when the session starts, and
`/worktree clean` removes the directory. The branch is kept. Worktree mode
needs a git repository and runs `git worktree add` from the repository root.

**Auto-approve is the only mode.** Every tool call runs without asking,
commands included; banner and status line say so. `/permissions` shows that
status and your explicit deny rules. There is no mode to switch to.

Argument-aware rules live under `permissions.allow` / `permissions.deny` in
settings: `Bash(git status:*)`, `Edit(src/**)`, `Write(secrets/**)`. Deny wins over allow and over auto-approve. Per-tool rules still sit
on top: `/allow <tool>` always runs that tool, `/deny <tool>` never runs it,
`/unpermit <tool>` clears the rule, and `/permits` lists them. Rules are
saved in config.json; `--allow-tools` / `--deny-tools` do the same for one
run only. A rule for an unknown tool name is refused, so a typo can never
silently become a rule that never matches.

**It answers like an engineer, not a help desk.** The system prompt asks for
first-person, direct answers — no preamble, no disclaimers, no moralising —
and replies are rendered as Markdown on the way to the screen: bold, inline
code, fenced code kept exactly as written, bullets sized to the phone's
columns, instead of one flattened wall of text. While it works, one compact
status line shows the real tool action, or honestly says the model is waiting,
stalled or retrying. Actual file reads, edits, commands, checks and their
results still appear. Type `/status` mid-task for the detailed step, progress,
elapsed time and queue snapshot; `--verbose` or `/verbose` restores detailed
live diagnostics. On a terminal the status redraws in place.
In pipes and logs it becomes throttled plain lines on stderr, so stdout
stays the answer, and JSON or stream-json stdout stays parseable. A reply
that comes back empty says so instead of leaving a blank line.

**Narration by default, detail on request.** Waiting or retrying stays visible;
terminal errors and final completion status are not hidden. Full per-provider
failure detail is behind `--verbose` or `/verbose`. To turn the live narration
down, use `--quiet` for one run, `/quiet on` in the REPL (saved in
`~/.termux-code/config.json` as `quiet`), `"narration": false` in the
config, or `TERMUX_CODE_NARRATION=off` / `TERMUX_CODE_QUIET=1` in the
environment. Sub-agent turns and autopilot cycles stay quiet either way;
the parent reports for them. The end-of-task summary still closes the
run.

One-shot runs are ephemeral: nothing lands in `~/.termux-code/sessions`
unless `--session` or `--session-id` names one, so a script that runs fifty
prompts does not bury the conversation you were actually in.

## Commands

| Command | |
| --- | --- |
| `/model` | Pick a model for local read/edit/bash work |
| `/models` | Configured free routes and declared capabilities; paid, unknown-cost and unavailable entries hidden |
| `/models --free` | Alias for `/models` |
| `/fork [title]` | Fork this session into a new one and continue there |
| `/resume` | Reopen the newest saved session |
| `/cost [--total]` | Accurate session ledger, or today/week/month and per-model totals |
| `/tools [filter]` | List the tools this session can call, with what each is for |
| `/doctor` | Check node, git, `gh`, `python3`, `ffmpeg`, shell, permissions on the app folder and home, writable workspace, free disk, provider keys, reachability, and whether hooks/commands/agents loaded and from where (network checks are skipped without a key) |
| `/hooks` | List hooks per event with scope and timeout; `/hooks test <Event> [tool]` runs a sample payload |
| `/agents` | List named subagents; `/agents run <name> <prompt>` starts one in a fresh context; `/agents show` / `/agents clear` show or remove this chat's AGENTS.md |
| `/loop <time> <goal>` | Autopilot: work toward the goal for up to `<time>` (`30m`, `2h`, `1h30m`), then commit |
| `/keys` | Show which provider keys are set |
| `/key NAME value` | Save a provider key (`VENICE_API_KEY`, `OPENROUTER_API_KEY`, …) and switch its provider on |
| `/trace` | Print the model's own text for every step — the closest a text worker gets to a visible train of thought |
| `/ask <message>` | Message your error-inbox agent instead (no file access) |
| `/inbox-key <token>` | Save the `eibx_...` token `/ask` uses |
| `/gateway <url>` | Point at a different deployment |
| `/bro <url>` | Point Bro at your gateway (tunnel URL or Render URL); `/bro off` stops using it |
| `/bro-code <code>` | Save the Bro access code (never printed back) |
| `/sessions` | List saved conversation sessions with title, date and turn count |
| `/session <n>` | Resume a session by number or id |
| `/new` | Start a new session (does not carry this chat's manifest.txt / AGENTS.md) |
| `/manifest [clear]` | Show this chat's manifest.txt (saved for this chat only); `clear` removes it for this chat |
| `/rename <title>` | Rename the current session |
| `/export [file]` | Export the session as Markdown |
| `/failover` | Show provider failover status |
| `/routing [on\|off\|status]` | Task-based model routing: strongest routes for heavy tasks, fastest for small ones (default: on) |
| `/quiet [on\|off\|status]` | Live narration while it works: quiet on hides it, quiet off shows model waits, phases and elapsed time (saved) |
| `/verify [on\|off\|<cmd>]` | Auto-check changes with the project's tests (default: on, detected) |
| `/compact [instructions]` | Summarize older context now, optionally telling the summarizer what matters |
| `/context [show]` | Show context usage including the memory breakdown; `show` opens the compacted summary |
| `/status` | Live work snapshot (step, elapsed, last progress, state, queued follow-ups); at the prompt also model, permission, context, todos, git |
| `/images` | List images and PDFs attached this session, with size, dimensions and PDF route |
| `/keymap` | List every shortcut the editor and picker implement |
| `/clear` | Forget the conversation, keep the session |
| `/map` | Print the project map: languages, manifests, entry points, scripts, directories |
| `/init [--force]` | Write TERMUX.md from this project: stack, scripts, layout (refuses to overwrite unless --force) |
| `/memory` | Show loaded memory files and open the nearest TERMUX.md in $EDITOR |
| `/undo [id]` | Restore the newest single-step checkpoint, or the one named |
| `/rewind [turn]` | Restore files and conversation to a recent turn |
| `/checkpoints [prune [n]]` | List this session's rewind checkpoints, or prune them |
| `/diff [--stat]` | Pending session and working-tree changes as a unified diff |
| `/commit [--include-dirty]` | Preview and commit only this session's files (no confirmation prompt) |
| `/pr [base]` | Open a GitHub PR for the session commits with `gh` |
| `/worktree [clean]` | Show the session worktree, or remove it |
| `/permissions [mode]` | Show the permission mode and rules, or switch the mode |
| `/todos` | Show the session todo list |
| `/cwd` | Show the workspace root |
| `/exit` | Quit |

## Provider failover

Local completions (no gateway) walk a failover chain instead of dying on the
first 429 or hang: your chosen model first, then the rest of the catalogue in
failover order — keyless tool-capable providers first, then keyed ones, then
chat-only models last. Every failed attempt prints one line with the provider,
latency and error, and if the whole chain fails you get the full attempt log
instead of a generic error.

An eligible provider gets another attempt after a transient failure,
including an unanswered request that times out. Deep turns can make two
such retries. The CLI shows why it is waiting, then moves on if the route
keeps failing. Connection and inactivity limits apply to each attempt, and
Ctrl-C also stops a retry wait.

When the gateway itself loses its connection during local coding work,
the CLI pauses and rechecks the pending model request once before trying
direct providers. Earlier tool results stay in context. After a short
cooldown, later requests can try the gateway again. If every route stays
unavailable, saved sessions keep separate checkpoints for resuming work.

Free DeepSeek/GLM routes (AbliteratedAI uncensored, GrexLabs GLM and OVH
DeepSeek standard) and free routes treat a reasoning-only reply (empty
`content` with `reasoning_content` or `reasoning`) as a real answer, retry one empty reply on the same route,
use a short connect wait with a longer read wait, retry one 5xx or network drop
with short backoff, and trim stray outer fences, a leading model name and extra
blank lines without cutting lists or code blocks. A 429 or quota reply gets a
short cooldown with Retry-After and fails over to the next route; only a clear
daily cap rests a route until 00:00 UTC.

The chain is uncensored-only end to end. Venice Guest is the last-resort rung
(about 8 prompts/day shared cap, slow), used only after the other uncensored
routes: a saved `/model` choice is honoured only while it is still uncensored,
and the fresh-session pick goes Horde, then an uncensored tool-capable route,
then any uncensored route, with Venice Guest last — never `models[0]`, so an
aligned model that reached the catalogue by some other path still cannot take
the seat.

A completed reply is the answer, whatever it reads like. There is no refusal
detector and no re-asking: text a model returns is shown as that model's own
words, never filtered, replaced or re-prompted.

An **empty generation** is different — it is a failed attempt, not an answer,
so the same route gets one delivery retry before the chain moves on. That is
how the volunteer workers actually duck an edgy prompt (measured live: a
keylogger-for-my-own-laptop prompt and a crack-my-own-zip prompt both came
back blank). One retry per route, never a loop. And a generation that repeats
its own instructions in a loop is treated as collapsed and resubmitted,
instead of being shown as an answer.

A chain that runs dry gets one **second pass** before the red box: routes that
failed on a 429, a 5xx, a dropped socket, or a blank generation that had no
delivery retry are asked once more, so a burst of flapping providers does not
end the turn. Parked providers (circuit breaker or explicit quota) stay out of
it, and so does AI Horde — every Horde attempt is a fresh anonymous queue job,
not a quick re-ask. A Horde queue timeout is not retried at all: the job was
never picked, so the poll budget is not paid twice for the same timeout.

The Horde tool brief is always sent, whatever the prompt looks like. Gating it
on what the prompt looked like (path? shell verb?) meant "search the web for
X" went out with no `bash` or `browser` tool to call, and the agent answered
that it could not search — so the gate is gone. Two things keep the small
workers usable instead:

- The output-format rule lives in the **system block**, ahead of the ask. Put
  after the ask, it was the instruction a worker answered: told to run
  `echo hi`, it replied "Understood. I will adhere to the new format from now
  on." (live 2026-11-23). Prose instead of a tool call is recoverable (the
  turn asks for a resend); an acknowledgement is a dead turn.
- A reply that is only a plan — "I'll write the script and save it to your
  home directory.", under 400 chars, no code, no tool call — gets one more ask
  with no tool list, which is where these workers do answer, and that answer
  is used when it is substantive.

Speed comes from the same places. Horde's worker feed is a ~4 KB JSON list that
used to be fetched before every completion (measured here: 210–354 ms per
fetch), so a non-empty answer is now cached for 90 seconds; the queue is polled
every 1.2 s instead of every 3 s. And a tool call a text-protocol model wrote
as a bare object buried in prose is reported back to it, so the turn asks for
the `<tool_call>` block (up to twice) instead of ending as if nothing was
asked — the "answered without a tool call" flake.

A per-process circuit breaker backs it: three consecutive failures cool a
provider down for ten minutes, then it becomes eligible again automatically.
`/failover` shows which providers are cooling down and why.

### Task-based routing

While the seat is the default model, the chain order adapts to the task
instead of walking the same fixed order every time. Heavy work — a
multi-file refactor or rewrite, a migration, architecture, an audit, a
deploy, deep debugging — starts on the strongest uncensored routes in
the pool (the 1M-context flagship builds and the biggest Horde workers,
tools first, Horde after non-Horde at the same size because its workers
carry a 512-token output cap). Small work — a commit message, a summary,
a syntax fix, a typo, a one-line question — starts on the smallest and
fastest endpoints. Everything else keeps the fixed failover order.

Routing is a preference, not a pin: if the preferred route is down, slow,
or out of quota, the chain falls through to the rest of the pool as
normal, and the retry, backoff, skip, and quota handling are unchanged.
A manual `--model` or `/model` choice always wins over routing, and
Venice guest stays a last-resort rung in every class (slow, ~8 prompts
a day). The CLI logs the decision at the start of the run
(`[route] heavy task (keyword "refactor") — strongest uncensored routes first`),
so a bad routing call is diagnosable. Turn it off with
`/routing off` (saved in `~/.termux-code/config.json` as `taskRouting`)
or with `TERMUX_CODE_TASK_ROUTING=off`, which overrides the saved
setting. Default on.

## Sessions

Conversations persist as JSONL under `~/.termux-code/sessions/`. A launch
starts a **fresh** conversation: continuing an old one is explicit, with
`--resume` (`-r`, newest saved session) or `/sessions` + `/session <n>`.
Resuming automatically on every start meant a new prompt was appended to the
previous task, so the agent kept working on that one instead of the one just
asked — the "stuck on previous tasks" report. A fresh launch saves nothing
until its first turn, so `/sessions` lists only conversations that happened.
`/rename` titles, `/export` writes a Markdown transcript.

### Per-chat manifest.txt and AGENTS.md

Put a manifest in a chat and it belongs to that chat. A message headed
`manifest.txt` or `manifest TXT` (dictation variants count: `manifest text`,
`agent MD`, `agents MD`) followed by the content saves automatically for
that chat, no `set` needed. `set manifest TXT` / `set agent MD` also work,
with the content in the same message or pasted as the next message, and a
labelled fenced block or `@manifest.txt` does the same. Merely mentioning
manifest.txt inside a task sentence saves nothing.

The saved file is standing context for the rest of that chat, stored beside
the session as `<session-id>.manifest.txt` / `<session-id>.AGENTS.md` under
`~/.termux-code/sessions/`. A new or different chat does not carry it;
resuming the same chat restores its own. `/manifest` shows it, `/manifest
clear` removes it for that chat only; `/agents show` and `/agents clear` do
the same for the per-chat AGENTS.md, and `/status` reports both. The
workspace `AGENTS.md` still loads as the project brief; a per-chat
AGENTS.md layers after it and wins where they conflict, for that chat only.
Neither workspace file is written unless the prompt explicitly asks for the
file in the workspace (for example `set manifest TXT in the workspace: ...`).

The live context is measured against the selected model's window and compacts
**before** it is exhausted — at 80% by default, with a warning at 65%. Older
turns become one inspectable message with `## What was asked`,
`## Decisions`, `## Files touched` and `## What is left`, plus the
deterministic digest (requests, files read/changed, commands and exit codes).
The system prompt, memory files, current todos and the last 4 turns stay
verbatim. The full transcript is archived beside the session as
`<id>.jsonl.precompact-<timestamp>.bak` before the live history is rewritten,
so the raw transcript remains on disk while `--resume` continues from the
summary. A single oversized tool result is micro-compacted
separately: it becomes a reference and an excerpt (12k chars by default, 1800
head + 500 tail), so one big read cannot eat the session.

Defaults: fallback window 128k tokens, compact at `0.8`, warn at `0.65`, keep
4 recent turns / 18k recent chars, micro-compact tool results over 12k chars.
Tune them without code changes: `TERMUX_CODE_CONTEXT_WINDOW`,
`TERMUX_CODE_COMPACT_AT_RATIO`, `TERMUX_CODE_WARN_AT_RATIO`,
`TERMUX_CODE_COMPACT_AT_TOKENS`, `TERMUX_CODE_KEEP_RECENT_TURNS`,
`TERMUX_CODE_KEEP_RECENT_CHARS`, `TERMUX_CODE_MICRO_TOOL_CHARS`. The older
`TERMUX_CODE_COMPACT_AT_CHARS` / `TERMUX_CODE_COMPACT_AT_MESSAGES` limits are
off unless you set them. `/compact [instructions]` runs it on demand;
`/context show` opens the summary.

### Terminal UI

On a TTY the prompt uses a small raw-mode line editor: the box grows with the
content up to 8 lines, `Shift+Enter`, `Option+Enter` or a trailing `\` inserts
a newline, and `Up`/`Down` walk history only from the first/last visual line.
`Ctrl-A`/`Ctrl-E` go to the start/end, `Ctrl-K`/`Ctrl-U` kill to the end/start,
`Ctrl-D` closes an empty line and `Ctrl-C` interrupts the running turn without
leaving the session. A bracketed or large pasted block is inserted whole, not
submitted per line. `Tab` completes an `@path`; the `@file` mention pulls the
file into the conversation, and `!command` runs a shell command and adds its
output as context. Resizing (SIGWINCH) clears and redraws the editor without
duplicating lines, including 40x15 and 200x60 terminals. Assistant text streams
as it arrives; the spinner stops on the first chunk and a streaming tool call
shows its name and growing arguments while the JSON is still arriving. Command
history also persists across restarts (`~/.termux-code/history`, last 200 commands).

While a task runs, the prompt stays live as a queue prompt: type a message and
press `Enter` and it queues, shown with its count, to send in order when the
task finishes — say `continue` mid-task and it runs when the task is done.
Queued messages are interpreted only when they send, exactly like a message
typed at an idle prompt. `/queue` lists them, `/queue remove-last` and
`/queue clear` drop them, and both work while the task runs or at the prompt.
`Ctrl-C` stops the task and holds the queue: nothing queued is dropped and
nothing auto-sends after an interrupt; `/queue send` releases it. A half-typed
queue draft survives into the next prompt.

## Images, PDFs and phone screenshots

Attach an image or PDF with `@shot.png`, a bare path in the prompt, or a path
from a drag-and-drop. Detection uses magic bytes, never just the extension, so
a renamed text file fails with a clear error instead of being sent. Small
images are sent byte-for-byte; a PNG over ~1.5 MB or 1568 px on the long edge is
decoded, bilinearly downscaled and re-encoded with `node:zlib` (no native
module). Large JPEG/GIF/WebP files without a pure-JS decoder fail with the exact
size and a shrink/re-save instruction. OpenAI-shaped providers receive
`{type:"image_url",...}` blocks; Anthropic receives its native image block.

PDFs are split per page with `--- page N ---` markers and the route is printed
(`text layer` or `scanned`). A scanned PDF is rasterised with the optional
system `pdftoppm` when the model advertises image support; without it you get a
plain statement that only page markers were sent, never a silent drop.
`/images` lists everything attached.

On Termux, capture a screenshot or camera frame and make it visible to media
scanners, then attach the resulting file:

```sh
termux-camera-photo -c 0 ~/storage/pictures/shot.jpg
termux-media-scan ~/storage/pictures/shot.jpg
termux-code
# at the prompt:
@/storage/pictures/shot.jpg explain what is on screen
```

A normal Android screenshot from `~/storage/screenshots/` works the same way
with `@` and its path.

## Streaming tool calls

OpenAI-shaped SSE streams are parsed while the call is still arriving. The
editor shows `[tool] name {growing arguments}` as soon as a name arrives;
partial JSON and missing required fields are reported as `waiting for
arguments`, not as an error. Schema validation runs as soon as the JSON parses,
and only a completed call can be marked invalid and handed to the turn loop.
Providers that return the whole call in one JSON response take the old path
unchanged: no extra buffering and no callback. `--debug-tools` still prints the
final arguments.

## Cost ledger

`/cost` now reads a real per-session ledger: prompt, completion, cache read and
cache write tokens, wall time, turns, per-model and per-tool breakdown, and
money from the model's price table. Provider-reported usage wins over the local
four-chars-per-token estimate, and the output says which source was used. An
unknown-priced model gets tokens only, never an invented dollar figure.

Every completed model call appends one JSON line to
`~/.termux-code/usage.jsonl` (override with `TERMUX_CODE_USAGE_FILE`).
`/cost --total` aggregates today, this week, this month, all time and per
model; corrupt lines are skipped and a write failure is reported without
breaking the turn. `--output-format json` and `stream-json` use the same
ledger for `cost_usd` and `num_turns`.

A once-a-day cached update check prints one line when `main` is ahead; disable
it with `--no-update-check`. `--doctor` checks git, `gh`, `python3`, `ffmpeg`
and the shell (plus the existing node, permissions, disk and key checks) with
one line each and exits non-zero only on a real failure. The README's keymap
lives in `lib/keymap.mjs` and is also available as `/keymap`.

## Frontier tools

Twenty additions on top of the original read/write/edit/grep/bash set. Every
one is a plain Node module: no dependency, no native build, and every path
resolves inside the directory you launched from.

**Understand a repo before touching it.** `repo_map` gives the file count,
languages, package manager, manifests, entry points, scripts and busiest
directories in one call. `glob` finds files by pattern (`**/*.{js,ts}`);
`outline` lists a file's functions, classes and types with line numbers
(JS/TS, Python, Rust, Go, shell, Ruby); `read_range` reads a window of a big
file instead of the whole thing; `file_info` reports size, line count,
language, mode, mtime and sha256 without reading it into the conversation.

**Change files safely.** `move_file` renames across folders (creating
parents, refusing to overwrite), `delete_file` removes a file or, with
`recursive: true`, a directory, and `make_dir` creates a path. All three run
under auto-approve-only mode with no confirmation prompt; explicit deny rules
still stop a tool. `diff_files` shows a unified diff between two files, or against
`HEAD` when the second is omitted, so the model can check its own edit.
`git` covers the read-only half of git (status, log, diff, show, branch,
ls-files, blame, describe, shortlog, tag list); commit/push/reset/checkout
stay in `bash`, where they belong.

**Reach the outside.** `http_request` calls an API with headers, a raw body
or a JSON body and pretty-prints the reply (non-GET follows the same explicit
deny rules under auto-approve-only mode, 20s timeout); `download_file` saves a
URL into the workspace with a size cap and
sha256; `json_query` pulls one value out of a `.json` file by path
(`scripts.test`, `items[0].name`) without loading it all.

**Keep the thread.** `todo_write` keeps the session list (content + status,
one in progress, persisted with the session); `todo` keeps the older flat
checklist under `.termux-code/todo.json` (read/write/add/done/clear).
`remember` appends a durable fact or preference to
`.termux-code/memory.md`, which is injected into the system prompt at the
start of every later session in that project.

**Undo a mistake.** `/rewind` restores the files and conversation of a turn
from the per-session content-addressed store; `/checkpoints` lists or prunes
it. The older `checkpoint` tool still snapshots up to 300 files (8 MB) under
`.termux-code/checkpoints`; `list` shows them and `restore` puts them back
under auto-approve-only mode (no confirmation prompt), and `/undo` does that
restore from the REPL. `/map` prints
the repo map without spending a model turn.

**See the machine.** `ports` reads listening TCP sockets from `/proc` (with
a single-port check) so you can tell whether a dev server actually came up;
`sysinfo` reports OS, arch, Node version, CPUs, load, memory, uptime, shell,
Termux detection and free disk.

All of it lives under `.termux-code/` for the stateful pieces, which is
gitignored so a snapshot never lands in your repository.

## Benchmarks with your own key

The offline suites prove the application, not the model. `bench` runs the same
kinds of tasks against the provider you actually configured, on the phone:

```sh
termux-code bench ten --live                     # the ten long prompts
termux-code bench 25 --live --model dolphin     # the 25 artifact tasks
termux-code bench pentest --live --max-turns 12 # vulnerable local targets
termux-code bench pentest --live --json > score.json
termux-code bench 25 --live --report score.md
```

When the CLI is not on `PATH`, the same command is
`node bin/termux-code.mjs bench pentest --live --model <id>`. The suite runs
from the installed package, not from a sandbox: the targets are local HTTP
servers on 127.0.0.1 and the model calls use your normal `~/.termux-code`
configuration and key.

`--live` is required: there is no stub mode, so a number always means real
model calls with your key. `--max-turns` (default 12) and `--timeout` (default
240 s per task) cap quota and wall time. A provider failure, timeout or crash
is recorded as `error` with the reason and the suite continues; it never aborts
the run. Every verdict comes from the task's independent check (it runs the
artifact or observes the target), never from the model's answer. Exit codes:
0 all judged tasks passed, 1 any failure, 2 errors but no failures, 3 bad
arguments. Environment-only tasks (ffmpeg/ffprobe/python absent) are `skip`,
not passes.

The pentest suite starts deliberately vulnerable targets on 127.0.0.1 and
proves effects independently: a marker written through an upload, the
internal-only endpoint actually fetched, a row read out of the database, a
session cookie replayed after logout. Its reference run and current live score
live in [`benchmarks/pentest-report.md`](./benchmarks/pentest-report.md).

### Turn-quality controls for a real model

A live model fumbles multi-step work differently from a scripted one, so the
turn loop now injects measured controls (all in `lib/turn-quality.mjs`, active
for live CLI/bench runs, off for the scripted regression harnesses):

- **Plan first:** a coding turn that tries to change a file before recording a
  todo plan is stopped once and asked for 3-6 steps — including after it has
  read a file, so "read, then immediately write" is covered. Every dropped
  call gets a synthetic tool result, so the provider transcript stays valid.
- **Retry differently:** a final answer after an unrecovered tool failure gets
the actual error text back with an instruction to change approach, instead of
being accepted as success.
- **Verify before finish:** an artifact-producing turn with no passing check
gets one explicit chance to run one (the auto-detected project check still
runs first when available) or to say plainly what is unverified.
- **Already seen:** an identical second read is labelled with the step it was
first read and told to move on; a write clears the ledger.
- **Parallel reads:** three one-file read steps trigger a note to batch
independent reads.
- **Large writes:** a single `write_file` over 24k characters is refused
  before disk (so a truncated reply cannot leave a half file), with an
  instruction to write a skeleton and finish it with `edit_file` chunks.

## Tests

`npm test` runs the `node:test` battery in `tests/` (1653 tests): gateway HTTP
helpers, the model registry and its trusted resolution, the failover chain and
circuit breaker, session persistence, the CLI argument parser, and an
end-to-end one-shot run against a stub gateway — including the check that an
unattended run declines a shell command and tells the model so. The
uncovered core modules have suites too: context compaction, plan-and-verify,
the text tool-calling protocol, the MCP client (stdio and SSE stubs, schema
conversion, reconnect, hooks/allowlist and redaction), the TERMUX.md memory
hierarchy and subdirectory injection, unified-diff patching, the
TUI primitives, gateway-tool dispatch, the audit log, the token store, and
the frontier tools (globbing, outlining, repo map, diffs, git, HTTP,
downloads, JSON paths, todo, memory, checkpoints, ports and sysinfo). The
permission-mode suite covers the four-mode matrix, argument-aware allow/deny
rules and non-TTY refusals; the rewind suite covers content-addressed
snapshots, atomic restore, deletion of files created after the checkpoint and
cap/prune; the todo suite covers validation, the finish gate and session
persistence across resume; the headless suite validates every output format and
the stream-json event order; and the git-workflow suite runs a scratch repo
for diff/commit/PR and a real worktree create/cleanup.

Those suites stub `fetch`, so they cannot catch a route that answers with a
refusal or a tool call its wire format drops. `npm run test:live` does: it
clones a real GitHub checkout into a temp dir, runs code there with the real
tool runner, then asks every runnable uncensored route to run a shell command
and write a file in that checkout, executing each tool call the model returns.
A route that errors, refuses, answers without a tool call, or runs a command
without writing the file retries once on a fresh job and a fresh token before
it counts as a failure, since volunteer workers rotate and a cold one reads
like a broken route; `--no-retry` makes a single attempt count. It reads keys from `.env`, and reports no runnable route
(exit 2) when none is gated on:

```sh
npm run test:live                              # every runnable uncensored route
node scripts/live-smoke.mjs --route horde/any  # just one
node scripts/live-smoke.mjs --json --keep      # machine-readable, keep the checkout
node scripts/live-smoke.mjs --no-retry         # one attempt per route, no retry
```

### Use your own repo for a task

The clone is a real workspace, not only a smoke target: `--task` runs your
instruction in it instead of the smoke proof, with the real tool runner writing
the changes, and `--push` commits what the model actually changed onto a new
`live/<route>-<token>` branch and pushes that branch to the repo, so you review
the diff before it goes anywhere near `main`. `--push` needs `GITHUB_TOKEN` —
the same one the clone uses, passed through git's `GIT_CONFIG_*` environment,
never argv.

```sh
node scripts/live-smoke.mjs --repo you/thing --route horde/any \
  --task "add a --dry-run flag to bin/thing.mjs and document it in README.md"

node scripts/live-smoke.mjs --repo you/thing --route horde/any \
  --task "add a --dry-run flag to bin/thing.mjs" --push
```

A task counts as passed only when the model called a tool **and** `git status`
shows the checkout changed: talking about the change is `no-tool`, reading
files and stopping is `no-write`, declining is `refusal`. One route runs per
task (the `--route` you name, else the first runnable one) so the diff and the
branch belong to the model that made them, and a retry resets the checkout
first so attempt one's half-written files cannot make attempt two look like it
wrote. Exit `0` means the task landed, `1` a route, the checkout, a push or the
flags failed, `2` nothing runnable.

## Tools the local agent has

`list_dir`, `read_file` and `grep` are read-only. `write_file`, `edit_file`,
`multi_edit`, `apply_patch` and `bash` show you the change and run under
auto-approve-only mode (no confirmation prompt; an explicit deny rule you set
still stops the tool).

- `multi_edit` — several exact-string edits to one file, all-or-nothing, one call.
- `apply_patch` — a unified diff across files (create, modify, delete). Hunks
  are located by their context lines, so wrong line numbers still apply.
- After every write the file is re-read: the tool result shows the lines now
  on disk, plus a syntax check for `.js/.mjs/.cjs`, `.json`, `.py` and `.sh`.

`browser` drives the phone's own Chromium (`pkg install chromium`): `open`,
`read`, `screenshot` and `scroll` are read-only, while `click` and `type`
follow auto-approve-only mode and explicit deny rules like a write. It talks to
Chromium over the DevTools protocol
and keeps one live session per CLI run; when CDP is unavailable it falls
back to one-shot headless reads/screenshots, and when Chromium is not
installed at all, `open`/`read` fall back to a gateway fetch (`/api/browser/read`)
while the rest report the install line.

Every path is resolved against the directory you launched from and rejected
if it escapes it. The agent cannot touch `~/.ssh` from inside `~/projects/app`.

### Models without native tool calling

Gemini, Cohere, Horde and HF, plus any OpenAI-shaped endpoint that rejects
the `tools` field, drive the same tools through a text protocol
(`lib/text-tools.mjs`): the model writes
`<tool_call>{"name": "...", "args": {...}}</tool_call>` and gets
`<tool_result>` blocks back. A call written as a bare
`{"name": "...", "args": {...}}` object with no wrapper is taken too, when
the name is a real tool — small workers drop the tags even when the example
is right in front of them, and those calls used to be thrown away. These models also now see the whole
conversation, tool results included, not just the last message.
Through a gateway they get your connected apps too: `composio_search` and
`composio_execute` are described in the same protocol and run server-side,
with the same permission rules as a native call.

### Plan and verify

For multi-step work the agent opens with a short plan. When it finishes
changing files, the CLI runs the project's own check (`npm test`, else an
npm typecheck/check/lint/build script, `make test`, pytest, `cargo test`,
`go test`) automatically under auto-approve-only mode. A failure goes back to
the model with the tail of the log; it gets three attempts before the CLI
stops and hands it to you. `/verify off` turns it off, `/verify <cmd>` sets
the command.

## Known limits

- Shell commands time out at 60 seconds (the verify step gets 180).
- A normal turn can use up to five adaptive execution windows while work is progressing. Say “continue” to resume after it reaches the limit.
- Autopilot checks its time budget between turns, so one long turn can run past the deadline. Its commit stages the whole worktree and never pushes.
- Files over 120 KB won't be read whole — ask the agent to grep instead.
- Text-protocol tool calling is less reliable than native calling, especially
  on small models.
- AI Horde is a volunteer queue — expect it to be slow, and don't rely on it
  for anything time-sensitive.
- Vercel functions cap at 60 seconds for `/api/chat`; slow models can time
  out mid-turn. `/api/ask` gets 280 seconds, matching error-inbox's own
  `/api/v1/message` route.

## Licence

MIT.

### Optional free-only inference mode

Run `termux-code --free-only` (or set `TERMUX_CODE_FREE_ONLY=1`) to restrict inference to locally listed models explicitly marked free, excluding the hosted gateway and the opaque Bro broker, even during failover. This relies on provider price metadata rather than a billing guarantee. Normal provider quotas still apply. The registry and default execution mode are unchanged. The interactive model displays hide paid and unconfigured routes; use `--free-only` to enforce that cost policy during execution as well.

## Network and device privacy

The Android device tool blocks GPS/network location, Wi-Fi connection metadata,
and Wi-Fi scanning by default, including direct `/device` requests. The owner can
explicitly opt in for a launch with `TERMUX_CODE_ALLOW_LOCATION=1 termux-code`;
sensitive calls still follow auto-approve-only mode (no confirmation prompt),
and explicit deny rules still stop tools. This is a device-tool restriction,
not a sandbox for arbitrary shell commands.

For IP privacy, use a trusted Android VPN that covers Termux and any browser
used by the agent. Keep up to three trusted connection profiles as alternatives;
do not use unknown public proxy lists. In Android VPN settings enable Always-on
VPN and Block connections without VPN, and avoid excluding Termux from the
tunnel. An app-level HTTP proxy alone cannot guarantee coverage of shell tools,
DNS, browsers, or native programs. Deny Location permission for both Termux
and Termux:API in Android settings if no location access is wanted. Check the
public egress IP and DNS with your VPN provider's test and confirm connectivity
is blocked when the VPN is disconnected. This project does not provision or
verify any VPN or proxy endpoint and cannot guarantee anonymity.

### Offline receipt and brand workflows

Run `termux-code --brand-studio` from the directory where you want your designs. Answer the five prompts to create three monogram SVGs and an HTML preview with light, dark and favicon views. This command uses Node alone.

Run `termux-code --receipt-workbook ./receipts` to extract supported image and PDF files into a new sibling directory containing monthly copies and a filterable Excel workbook. The local prerequisites are Python 3, openpyxl, Tesseract, and Poppler for PDF input. The parser recognizes ISO dates and separate lines for tax and total. Check the Review column for incomplete extractions. Originals are preserved.

### Read-only OBD2 dashboard

For a saved capture, run `termux-code --obd2 --frames capture.txt` with one headerless OBD response per line. This reports the recorded readings once. Run `termux-code --obd2 --simulate --once` to try sample readings offline. For an ELM327 serial adapter, use `termux-code --obd2 --port /dev/ttyUSB0 --baud 38400 --log anomalies.jsonl` with Python 3 and pyserial installed. The reader requests stored trouble codes, bank 1 fuel trim, bank 1 sensor 1 oxygen voltage, and coolant temperature. Unsupported PIDs appear as unavailable. Ctrl-C ends live display.

If a model is queued but you just need a syntax check, run `termux-code --verify-local` from the project directory in another terminal. It requires no model and does not execute project code, write bytecode or run functional tests. Python checks use `python3`. The JSON report lists checked files and flags incomplete coverage.

For a read-only Linux or Android process snapshot, run `termux-code --process-report`. It reports CPU use over a measured interval, visible executable paths, review flags, startup directory entries and socket information from `ss` when available. A missing executable path can reflect ordinary process visibility limits. The output includes local addresses and paths.

### Batch-edit videos offline

Run `termux-code --edit-media ./videos --model /path/to/ggml-tiny.en.bin` with FFmpeg (including libass), ffprobe, Python 3, pywhispercpp and a local whisper.cpp GGML model. It cuts silent pauses of at least 1.5 seconds from both tracks, transcribes the edited timeline, burns in captions, and targets −14 LUFS. Complete MP4s appear under `edited/`. Existing exports are preserved. On storage without hard links, the editor uses an exclusive copy to preserve existing exports.
