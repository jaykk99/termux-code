# Simple answers and plain progress (2026-12-27)

Base: `main` `715bd0c`.

## What changed

- `lib/chat-intent.mjs`: direct answer lane. A short prompt with no workspace/file ref, URL, output file, code ask or real shell command is chat, including write/make/give/list/say/generate/translate asks ("write me a haiku about rain", "give me 5 names for a cat", "list 3 facts about cats"). Greetings with extras are chat ("yo whats up"). Small current-fact asks ("what is bitcoin price", "whats the weather today") answer directly, never a build task. Code/file/work prompts stay tasks ("write a script ...", "write ... save as poem.txt", "fix src/x.mjs").
- `lib/reply-guard.mjs`: `isPromiseOnlyReply()` detects promise-only replies ("I'll work on it", "let me ...", "I'll get started"). Refusals like "I can't answer that" are not promises.
- `bin/termux-code.mjs`: promise-only chat reply is rejected once with a plain "Answer now" instruction (no plan, no tools); the promise is never printed or accepted. A second promise stops with `promise_only` and a plain no-answer line. Chat direct answers skip citation, grounding and money-report gates so the answer itself is returned. Direct chat keeps all answer lines (haiku lines, 5-name list) instead of cutting at 2 lines.
- `lib/clean-screen.mjs` + `bin/termux-code.mjs`: plain progress lines for step start ("Step n/budget: ... · file ..."), file write and check result. The no-answer line names routes tried and why each gave nothing (queue full, timeout, no reply, requested fit lack/tool/network), the current step and file, and next step (next route or stop).
- Tests: every classifier example, task counterexamples, promise retry + double promise, multiline direct answer, clean-screen no-answer line with route reasons/step/file/next, and plain route reason mapping.

## Live keyless check (final code)

Model route: `horde/lmstudio/devstral-small-2-24b-instruct-2512` via `--free-only` (`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9`, fresh temp workspace, `--max-turns 4`). No promise text, no files written, exit code 0.

| Prompt | Time | Answer |
| --- | ---: | --- |
| `write me a haiku about rain` | 4.217 s | 3-line haiku ("rain falls softly / on the quiet forest floor / nature's gentle touch") |
| `give me 5 names for a cat` | 6.667 s | intro line + 5 names (Whiskers, Mochi, Luna, Oliver, Bella) |

## Full suite

`VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test` -> 4746 tests, 4746 pass, 0 fail, duration 396.9 s.
