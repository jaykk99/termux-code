# Audit fixes closed (2026-12-25)

Scope: the two 2026-12-21 read-only audits for `jaykk99/termux-code`, plus the
owner's chat-reply shape and first-progress-line timing request.

Source note: neither `audit/hookwatch-100k-audit.md` nor
`audit/quality-audit.md` is present on `main`, in local git branches/history, or
in git objects. The checklist below was re-derived from the attached brief
`termux-code-finish-audit-fixes.md`, which lists every item. Each item was
checked against current `main` (`d11fcc2`) with code searches and the existing
tests before any edit; fixed work was not redone.

## Status table

Status is "on main" before this pass, then what changed. Commit `ba36fa4` is
the code/test commit for this pass. Earlier fixed items were already on `main`
at `d11fcc2` (or earlier) and were left untouched.

| Item | Status on main | Fix commit | Test / evidence |
| --- | --- | --- | --- |
| H1 Horde request clips the 100k contract out | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:35` — real 100k first call is compact, phase-specific, keeps full index on disk |
| H2 deliverables/plan point at workspace root instead of `project/hookwatch/` | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:365`, finish gate at `:379`; `lib/big-prompt-contract.mjs` uses `hookwatch` base dir |
| H3 runner timeout vs build budget | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:211` adaptive chunk + wait clamp; `tests/app-gen.test.mjs:129` |
| H4 no per-phase checkpoints/resume | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:164`, `tests/hookwatch-lite-phases.test.mjs` |
| H5 no section index / bounded `read_spec_section` | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:141`; `read_spec_section` in `lib/tools.mjs` |
| H6 local checks not in CLI finish gate | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:379`, `tests/cli-once.test.mjs` not-done local check |
| Q1 keep task anchor/thinking notes/plan in Horde prompt | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:35` asserts task anchor, thinking notes, delivery plan |
| Q2 stop clipping original request to 1,600 chars | Fixed | already on main (`d11fcc2`) | `lib/agent.mjs` keeps the full pinned ask; `tests/hookwatch-100k.test.mjs:121` |
| Q3 fix Horde 12k cap and tail-slicing | Partly fixed → fixed now | `ba36fa4` | Head+tail clipping and pinned ask already fixed; removed the fixed 12k cap in `hordePromptBudgetChars`/`hordePrompt`; `tests/audit-fixes-closed.test.mjs` "Horde uses the real worker context budget…" |
| Q4 give Horde a real context budget | Partly fixed → fixed now | `ba36fa4` | `hordePromptBudgetChars` now reads `contextWindowFor(model)` (fallback 4096 still ≤12k); `max_context_length` follows declared context up to 32768; same new test + `tests/horde.test.mjs` (54 pass) |
| Q5 scope the 48-tool list per task by default | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:188` tool scope keeps core tools, drops unrelated groups |
| Q6 stop cutting native tool descriptions to 100 chars | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:188` compact schema ≤400 chars and keeps action phrases |
| Q7 never count syntax-only as verified done | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:246`, `tests/cli-turn.test.mjs:1793,1821`, `tests/honesty-regression.test.mjs:48` |
| Q8 fit `web_search` output to route budget | Fixed | already on main (`d11fcc2`) | `tests/web-search-quality.test.mjs:310` (passes) |
| Q9 cut ungated diagnostic chatter | Fixed | already on main (`d11fcc2`) | Clean-screen/verbose gating in `bin/termux-code.mjs` + `lib/clean-screen.mjs`; `tests/clean-screen.test.mjs`, `tests/cli-once.test.mjs:1542-1555`, `tests/work-status.test.mjs`; remaining tagged lines are real-tx/task/worktree user notices, not verbose diagnostics |
| Q10 wire `adaptiveChunk` into the turn loop | Fixed | already on main (`d11fcc2`) | `tests/hookwatch-100k.test.mjs:211`, `tests/app-gen.test.mjs:129` |
| Q11 read cache cleared by read-only shell calls | Fixed | already on main (`d11fcc2`) | `tests/efficiency.test.mjs:31,65`; `shouldInvalidateReadCache` |
| Q12 parallel prefetch skipped on mixed replies | Fixed | already on main (`d11fcc2`) | `tests/parallel-tools.test.mjs:38,54`; `lib/parallel-tools.mjs` |
| Chat: answer-first 1–2 plain lines, no headings/jargon/promises, honest done/not done | Partly fixed → fixed now | `ba36fa4` | `lib/reply-guard.mjs` skips heading-only labels, fences and preamble lines; `tests/audit-fixes-closed.test.mjs` reply-shape and honesty tests; existing `tests/error-handling-replies.test.mjs` |
| Chat: first plain progress line before first model call | Open → fixed now | `ba36fa4` | `narration.start(..., { immediate: true })`, clean mode set before planning; `tests/audit-fixes-closed.test.mjs` unit + turn-loop timing tests; manual stub-gateway CLI run saw `Working on it...` on stderr before `/api/chat` arrived |

## What changed in `ba36fa4`

- `lib/agent.mjs`: `hordePromptBudgetChars` uses the worker's real context
  (`contextWindowFor`) with no fixed 12k ceiling; unknown context still falls
  back to 4096 → ≤12k. `hordePrompt` accepts `opts.maxPromptChars` above 12k,
  and `max_context_length` follows the declared context up to 32768.
- `lib/narration.mjs`: `start(..., { immediate: true })` prints the first wait
  line synchronously; `hasPrinted()` reports whether a line was printed. Default
  beating-timer behavior is unchanged for existing callers.
- `bin/termux-code.mjs`: clean narration mode is set before planning, planning
  starts with `immediate: true`, and the turn wait prints immediately when
  nothing has been printed yet.
- `lib/reply-guard.mjs`: drops markdown heading labels, fence/table-rule lines
  and short preambles, so the answer is the first line; existing promise/done
  filtering and still-missing honesty remain.
- `tests/audit-fixes-closed.test.mjs`: regression tests for the Horde budget,
  reply shape/honesty, and first-line timing before the first model call.

## Verification

- Focused: `tests/audit-fixes-closed.test.mjs tests/narration.test.mjs tests/error-handling-replies.test.mjs tests/clean-screen.test.mjs tests/work-status.test.mjs tests/hookwatch-100k.test.mjs` → 70 pass, 0 fail.
- `tests/cli-once.test.mjs` → 53 pass, 0 fail.
- `tests/horde.test.mjs` → 54 pass, 0 fail.
- Related audit run (`horde`, `web-search-quality`, `efficiency`, `parallel-tools`, `error-handling-replies`, `clean-screen`, `work-status`) → exit 0.
- Manual stub-gateway one-shot CLI run: stderr showed `Working on it... (0s)` before the stub received `/api/chat`.
- Full suite on the merged tree (`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`): 4312 tests, 4312 pass, 0 fail, exit 0 (314.4s). An earlier pre-merge run on `ba36fa4` was 4306 tests, 4306 pass, 0 fail.

## Stayed open

None of the brief's audit items remain open. The two audit markdown files were
not in the repo, so the brief is the source of the checklist; items already
fixed on `main` were verified and not redone.
