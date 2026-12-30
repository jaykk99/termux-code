# Only two uncensored models (round 2) — 2026-12-29

Owner brief: `briefs/termux-code-only-two-models-round2.md` (the file was not in the
repo checkout; the work follows the owner message text for this round).
Base `main`: `9e71295ccc027be99142de8c281bde9e8a1d7c76`.

## What changed

- `lib/only-two-models.mjs` (new): defines the two default rows in order
  **DeepSeek V4.1 Flash (uncensored)** then **GLM 5.3 Flash (uncensored)**. Each
  row carries its real uncensored sources and today's honest count from the
  uncensored-only counters in `lib/model-capacity.mjs`, formatted as
  `"N/200 used, M left today"`. Normal routes (GrexLabs, freeseek, OVH,
  vireonix/auto) are never used as these rows or as their sources.
- `app/api/models/route.js`:
  - default `GET /api/models` returns exactly 2 rows (`count: 2`, `all: false`)
    with `sources`, `uncensoredSources`, `usage` and `capacity`.
  - all other routes stay in the response's `failover` array, which the CLI
    merges into its internal failover pool; they are never displayed as the
    two models.
  - `GET /api/models?all=1` returns the complete list (`all: true`, every
    route and provider unchanged).
- `bin/termux-code.mjs`:
  - `/models` and the `/model` picker default to the same two rows; `/models all`
    and `/model all` list every visible route; `/models --json` stays complete.
  - `--list-models` prints the two rows and exits; `--list-models all` lists
    every route; `--list-models --json` prints the complete catalogue plus
    capacity counters.
  - The lazy/remote catalogue keeps the hidden failover routes in the internal
    pool, so failover still walks them.
- `lib/models.mjs`: `resolveModel()` accepts the app's uncensored model ids as
  strings or minimal `{id}` refs:
  - `deepseek-v4.1-flash-abliterated` → AbliteratedAI direct uncensored route
  - `glm-5.3-flash-abliterated` → AbliteratedAI direct uncensored route
  - `GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3` (also `horde/...`) → live
    AI Horde uncensored worker feed; resolves only while that worker is listed.
  - Unknown ids, aligned ids and provider-mismatched refs return `null`; the
    endpoint reports `400 BAD_MODEL` instead of falling through to another
    model.
- `lib/cli-args.mjs`: parses `--list-models` / `--list-models all`.
- Tests: new `tests/only-two-models-2026-12-29.test.mjs` (5 tests) covers
  default two rows and ordering, counts from temp per-model counters only,
  `/api/models` default vs `?all=1`, hidden failover routes in the failover
  plan, `all` listing, unique `--json` completeness, id resolution (including
  Horde live stub and unknown id `BAD_MODEL`), and unchanged refusal policy.
  Updated `tests/gateway-routes.test.mjs` and `tests/cli-args.test.mjs`.

No route or provider was removed. No refusal, censorship, safety or
provider-guardrail logic changed (`lib/uncensored.mjs` and refusal logic are
untouched). No API keys, signup, local weights, IP rotation or cap bypass were
added; the venice-guest rotation/cap-bypass commits remain reverted.

## Real command output

### `node bin/termux-code.mjs --list-models` (default, 15:59 UTC)

```text
free  DeepSeek V4.1 Flash (uncensored): 0/200 used, 200 left today · uncensored sources: AbliteratedAI public trial (uncensored) 0 today
free  GLM 5.3 Flash (uncensored): 187/200 used, 13 left today · uncensored sources: AbliteratedAI public trial (uncensored) 3 today + AI Horde GLM Steam 320B (horde-glm-steam, uncensored) 184 today
```

The command also prints the existing `Keyless daily capacity · ...` line below
the two rows; normal fallback routes are not counted (normal used 0 today for
both models).

### `/models` (interactive REPL, piped `/models` then `/models all`, 15:41 UTC snapshot)

The box shows exactly `DeepSeek V4.1 Flash (uncensored)` then
`GLM 5.3 Flash (uncensored)` with counts and sources; `/models all` shows
`all configured free models`, including the normal routes
(`GLM 5.3 standard — normal, not uncensored (GrexLabs ...)`, OVH and
`DeepSeek Flash — normal, not uncensored (freeseek ...)`), each under its own
label, never as the two uncensored models. That snapshot read
`GLM 5.3 Flash (uncensored): 178/200 used, 22 left today`.

### `--list-models --json` (complete catalogue)

```json
{"scope":"complete","count":50,"glm":187,"glmLeft":13,"ds":0,"dsLeft":200,"normalNames":9}
```

`normalNames` is the number of visible GrexLabs/OVH/freeseek rows present in
`models`; they stay in the complete JSON and in the internal failover pool.

### `/api/models` handler (tested with gateway token, stubbed network)

- default: `200`, `all: false`, `count: 2`, `models` = DeepSeek then GLM rows;
  `failover` contains GrexLabs, OVH, freeseek and Horde rows.
- `?all=1`: `200`, `all: true`, `count === models.length > 2`, includes
  `grexlabs/zhipu/glm-5.3:free`, `ovh/DeepSeek-V4.1-Flash-1017`,
  `freeseek/deepseek-flash` and Horde rows.
- hidden routes still enter `buildFailoverPlan([...models, ...failover])`.

## Honest uncensored counts (snapshot 2026-12-29 15:59 UTC)

| Model | Uncensored used | Left today | Uncensored sources today | Normal routes (not counted) |
|---|---|---|---|---|
| DeepSeek V4.1 Flash (uncensored) | 0/200 | 200 | AbliteratedAI trial 0 | GrexLabs 0, freeseek 0, OVH 0 |
| GLM 5.3 Flash (uncensored) | 187/200 | 13 | AbliteratedAI trial 3 + AI Horde GLM Steam filler 184 | GrexLabs 0; vireonix/auto 1 attempt never counted |

The GLM Horde filler was still running at snapshot time; its real answers
increment the GLM count. AbliteratedAI remains at HTTP 403 trial
verification/cap for the day, so DeepSeek uncensored is 0/200 and its only
uncensored keyless source is capped at 20/day.

## Tests

New test file focused run:

```text
$ node --test tests/only-two-models-2026-12-29.test.mjs tests/gateway-routes.test.mjs tests/cli-args.test.mjs
ℹ tests 82
ℹ suites 17
ℹ pass 82
ℹ fail 0
```

Full suite command (exact round-9 command):

```text
$ env -u TMUX -u TMUX_PANE TMUX_TMPDIR=/tmp/tmux-hw VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 TEST_CONCURRENCY=1 npm test
ℹ tests 5004
ℹ suites 631
ℹ pass 5004
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 913484.211798
```

The suite runner isolates every test child with a temp `HOME`, so tests do not
write `~/.termux-code`.

## Main commit and owner needs

Code and tests are in commit `52dcd52`; the report-only follow-up commit is the
final `main` tip before push. `git ls-remote origin refs/heads/main` confirms
the pushed tip.

Owner needs:

- Verify the AbliteratedAI trial in its Playground (or with a personal key
  outside this keyless run) to unlock its shared 20/day pool. Without that,
  DeepSeek V4.1 Flash (uncensored) stays at 0/200 and GLM relies on the slow
  single-worker Horde filler.
- No API key is needed from the owner for this round.
