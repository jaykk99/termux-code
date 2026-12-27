# HookWatch one-file driver, output caps and live GLM rerun (2026-12-27)

## Goal

Make a real keyless model write the whole HookWatch file set for the 100k prompt, not only `hookwatch/package.json`. Measure the model calls first, fix the driver, then rerun the same GLM command.

## What changed

- `lib/agent.mjs`
  - Fetch the selected Horde worker's real `max_length` from `/api/v2/workers?type=text` (5 min cache) and send `min(maxTokensFor(opts), worker.maxLength)` as the output cap.
  - Keep enough context for the prompt without using the full 20k worker context on the slow CPU 320B worker (`min(worker.maxContext, maxLength + 4096)`).
  - Remember a Horde output cap downshift (`KudosUpfront`) so later calls do not keep asking for a cap the route will not give.
  - Return a Horde truncated partial tool call as the raw text so the continuation path can finish the same file instead of treating it as unusable or starting over.
  - Detect an unclosed tool-call JSON when Horde omits `finish_reason`, so continuation/salvage works. Guard repeated empty `git ls-remote` calls.
- `lib/prompt-input.mjs`
  - Added `buildFileFocusPrompt`: one short prompt for the current deliverable only (phase gate reason included), with the rest of the spec and later deliverables left out. No staged prompt or outline path is advertised.
  - Continuation note names the current required file only.
- `bin/termux-code.mjs`
  - Drive one required deliverable at a time: write/verify the current file, hold writes to later phases (`PHASE_ORDER`), hold reads of other workspace files while the current deliverable exists (`FOCUS_READ_HELD`), and hold bash reads of the staged prompt (`PROMPT_READ_HELD`).
  - P2 focus names `import { createServer as createHttpServer } from 'node:http'` and the dynamic `/replay` route.
  - P3 focus forbids `(stub)` placeholders; P4 focus stops telling the model to read `server.mjs` first (that caused 120-line read loops) and names the `/events/:id/replay` 404 fix.
- `lib/phase-checkpoint.mjs`
  - Stub gate rejects empty/placeholder files, a manifest without scripts, a test file with fewer than 2 cases or no assert, tiny HTML/Markdown/JS, a server with the literal `/hook/:source`, and a CLI with `(stub)`/`not implemented`.
  - Rejects `import { crypto } from 'node:crypto'` (passes `node --check`, fails at runtime) and names the default import fix. When `node --test` fails for that reason, the gate reason now points at `server.mjs` line 3.
- `lib/large-write.mjs`, `lib/prompt-path-guard.mjs`: path guard and write-size support for the above.
- Tests: new `tests/hookwatch-one-file.test.mjs`; updated `tests/horde.test.mjs` and `tests/hookwatch-lite-phases.test.mjs`. `package.json` runs the new test file.

## Measurements (TERMUX_CALL_TRACE=1)

Baseline before the fixes (`--only "horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3"`):

```
[call-trace] call=1 model=GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 prompt_chars=137192 prompt_tokens~=34328 output_limit=512 output_chars=512 truncated=false action=write_file:hookwatch/package.json(397c)
[call-trace] call=2 model=GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 prompt_chars=25124 prompt_tokens~=6303 output_limit=512 output_chars=102 truncated=false action=read_spec_section:S03|...|read_spec_section:S08
```

The old `prompt_chars` was the client context (100760 prompt + system), not the prompt sent. The first actual Horde prompt was 6271 chars (system 2905 + messages 3366). GLM got `output_limit=512` on every call, truncated at 512 chars, and spent calls re-reading `S03..S08`.

First completed after-fix run (timeout after 1800s):

```
[call-trace] call=18 model=GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 prompt_chars=10409 context_chars=27126 prompt_tokens~=6798 output_limit=713 output_chars=2814 truncated=false action=none(text=2814c)
[call-trace] call=11 model=qwen/qwen4-35b-a3b-uncensored prompt_chars=8692 context_chars=30137 output_limit=8192 output_chars=61 truncated=false action=read_file:hookwatch/server.mjs
[call-trace] call=13 model=koboldcpp/RPBizkit-Gemma4-v2-26B-A4B prompt_chars=10409 context_chars=24624 output_limit=4096 output_chars=88 truncated=false action=read_file:hookwatch/server.mjs
```

Actual sent prompt dropped to 10409 chars (short one-file prompt); output caps sent were 713 for GLM (Horde downshifted the requested cap) and 1024/4096/8192 for fallback workers. The P4 prompt still caused read loops of `server.mjs`; that was fixed after this run.

Final rerun with the same env command and `--only` (1800.3s, PARTIAL exit 143):

```
[call-trace] call=1 model=koboldcpp/RPBizkit-Gemma4-v2-26B-A4B prompt_chars=5259 context_chars=137192 output_limit=4096 output_chars=262 truncated=false action=write_file:hookwatch/package.json(113c)
[call-trace] call=2 model=koboldcpp/RPBizkit-Gemma4-v2-26B-A4B prompt_chars=10409 context_chars=18754 output_limit=3350 output_chars=4622 truncated=true action=write_file:hookwatch/server.mjs(4388c)
[call-trace] call=3 model=koboldcpp/RPBizkit-Gemma4-v2-26B-A4B prompt_chars=10409 context_chars=24308 output_limit=3350 output_chars=6489 truncated=false action=write_file:hookwatch/server.mjs(6208c)
[call-trace] call=4 model=koboldcpp/RPBizkit-Gemma4-v2-26B-A4B prompt_chars=7295 context_chars=29545 output_limit=3350 output_chars=2751 truncated=false action=write_file:hookwatch/bin/hookwatch.js(2538c)
[call-trace] call=5 model=koboldcpp/RPBizkit-Gemma4-v2-26B-A4B prompt_chars=10409 context_chars=29574 output_limit=3350 output_chars=7065 truncated=false action=write_file:hookwatch/test/hookwatch.test.mjs(6742c)
```

No GLM call was answered in this run; the Horde GLM worker was not available and every call was served by fallback workers (Gemma 26B, Qwen 35B, Qwen4). Truncation continuation worked: call 2 wrote 4388 chars of `server.mjs`, call 3 finished it at 6208 chars. File order also worked: P1→P2→P3→P4, 4 files written. The run stopped in P4 because `server.mjs` still had `import { crypto } from 'node:crypto'` and `npm test` failed on it; the model kept rewriting the test file instead of the server. The P2/P4 gate fix for that bad import was added after this run and is covered by the new test.

## Results

| Run | Files written | Core | Full | Canary | Tests | Time |
|---|---|---|---|---|---|---|
| Baseline (old driver) | 1 (`hookwatch/package.json`, 397 B) | 1/11 | 1/14 | 0/4 | not run | 1800.4 s, timeout |
| First after-fix run (`/tmp/hookwatch-live-1798329898026`) | 3 (`package.json`, `server.mjs`, `bin/hookwatch.js`) | 7/11 | 7/14 | 0/4 | test missing | 1800.4 s, timeout |
| Final rerun (`/tmp/hookwatch-live-1798337166095`) | 4 (`package.json`, `server.mjs`, `bin/hookwatch.js`, `test/hookwatch.test.mjs`) | 6/11 | 6/14 | 0/4 | exit 1 (`server.mjs` bad crypto import) | 1800.3 s, timeout |

The final rerun did **not** finish the whole file set: `index.html`, `README.md`, `RESEARCH.md`, the HTTP smoke and the canary quotes remain missing, and `server.mjs` fails import in the gate. No fake pass is claimed. The whole-set target is not verified live; the GLM worker did not answer in the final run and Horde fell back to smaller models with 1024–3350 token caps.

## Full suite

Command: `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`

Result: exit 0, tests 4650, pass 4650, fail 0, duration 513443.75 ms. Focused `node --test tests/hookwatch-one-file.test.mjs` after the last edit: 2/2 pass.
