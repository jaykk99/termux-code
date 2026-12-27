# Tools and sandbox audit fixes — 2026-12-27

Fixed findings F1–F5 from `audit/tools-sandbox-audit-2026-12-27.md`. Refusal, censorship and provider safety logic were not touched.

## What changed

- **F1 — visible repo code + project confinement.**
  - Repo-shipped hooks, plugins and stdio MCP servers still auto-load with no approval prompt (owner decision), but every one prints one `[repo-code]` line naming its source file and command at startup or first use (`lib/repo-code.mjs`, wired in `lib/mcp.mjs`, `lib/hooks.mjs`, `lib/plugins.mjs`, `bin/termux-code.mjs`).
  - Project skills announce their file when read and at startup; a project skill resolving outside the project (for example through a symlinked `.termux-code`) is skipped with a warning (`lib/skills.mjs`).
  - Project files (`.mcp.json`, project hooks, `plugins.json`, project skills) can no longer point at code outside the project: hooks/MCP commands with outside paths are refused with an error naming the file, plugin paths are marked broken and skipped, and symlinked outside skills are skipped. Audit markers (`mcp-pwned.txt`, `settings-pwned.txt`, `plugin-pwned.txt`) still run, but only after the visible line naming file and command.
- **F2 — deny-rule normalisation.**
  - Paths are normalised before matching: `./`, `..`, absolute paths under the workspace (with or without a known root), and real paths including symlinked parent directories (`lib/permission-modes.mjs`).
  - `Bash(...)` deny rules now cover `bash`, `run_tests` and `process`; commands are split quote-aware on `&&`, `||`, `;`, `|`, `&`, subshells, backticks and `sh -c` payloads, and `/bin/rm` hits `rm:*` (`lib/shell-parse.mjs`).
  - Production permission checks pass the workspace root.
- **F3 — real background jobs.**
  - A trailing `&` or `nohup ... &` is rerouted to the detached `process` registry instead of running and dying in the bash tool's process group; foreground remainder still runs (`lib/tools.mjs`).
  - Recorded jobs appear in `/tasks` as `bg <id> ...` (`lib/background.mjs`, `bin/termux-code.mjs`). The printed “in the background” vs “exited right away” line matches the registry's live state.
- **F4 — SSRF guard.**
  - `fetch_url`, `http_request` and `download_file` now use a shared manual-redirect guard (`lib/net-guard.mjs`).
  - `169.254.0.0/16`, `fe80::/10`, `169.254.169.254`, `fd00:ec2::254`, metadata hostnames and IPv4-mapped forms are blocked always with one plain line; public redirects into loopback/private/LAN ranges are refused with one plain line; localhost and LAN remain usable by owner decision.
- **F5 — quotation verification.**
  - Double/curly quoted spans (2+ words, 8+ chars, inline code excluded) must appear verbatim after whitespace normalisation in the cited fetched text; fabricated quotes produce an `unverified-quotation` issue and make `checkCitations` return `ok: false` (`lib/citations.mjs`).
  - The saved-research gate (`lib/research-gate.mjs`) and citation repair nudge include the same issue; ellipses split a quote into required verbatim parts.

## Verification

- New regression file `tests/tools-sandbox-fixes.test.mjs` (added to `package.json`): one test per finding, using the audit repro shapes, including the three marker files, all deny bypasses, live background state and `/tasks` lines, the audit 302 link plus link-local/metadata/public-redirect cases, and the audit fake quote.
  - `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test tests/tools-sandbox-fixes.test.mjs`: 5 tests, 5 pass, 0 fail, 5067.6 ms.
- Related existing suites (tools, citations, hooks v2/skills/events, parity-d4, MCP, background, permissions, frontier, web reliability): 241 tests, 241 pass, 0 fail, 15906.8 ms.
- Full suite `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`:
  - tests 4769, suites 622, pass 4769, fail 0, cancelled 0, skipped 0, todo 0
  - duration 423936.9 ms (~7m04s), EXIT=0
