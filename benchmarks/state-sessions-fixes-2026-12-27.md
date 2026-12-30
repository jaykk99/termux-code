# State, sessions, split and recovery fixes (2026-12-27)

Audit: `audit/state-sessions-audit-2026-12-27.md` (findings 1-8 and 13).
Regression file: `tests/state-sessions-fixes.test.mjs` (9 tests).

## Fixes

1. **Team finish check stale/partial work** — A note closes a step only with a leading `done:` / `finished:` / `completed:` marker bound to that step (no substring match, so “not done yet” closes nothing). `createTeam` records SHA-256 baselines for brief-named files. Finish requires each brief file to differ from its baseline, requires changed old brief files to be recorded in `team.files`, and accepts new files absent at baseline.
2. **Failed finish check retry** — `team.finish` and `finishedAt` are stored only on success. Failed checks stay retryable, carry attempt number/report, and `team.finishAttempts` keeps each attempt's report. Success after failure reports “passed on attempt N”.
3. **Lost session messages** — `lib/file-lock.mjs` adds a cross-process lock with pid+nonce owner, dead-owner break by rename-aside, and nonce-checked release. `SessionStore.append`, `save` and `rename` hold a per-session lock across load-modify-write. 5 processes x 5 concurrent appends keep all 25 messages.
4. **Held queue on normal startup** — Saved queue items restore `held: true`, tied to the saved `sessionId`, and print one short notice. The app never auto-sends a saved queue; explicit `/queue send` or `/queue clear` controls it. Updated outdated `audit-2026-12-27-truth-money` expectation to the new owner decision.
5. **Dead/closed split member** — Team liveness checks split records (closed/dead/pid/tmux) plus member state. Open steps owned by a dead seat move to a live seat and return one plain notice line (`session N is not running; moved open step ... to session M.`). Handoffs skip dead seats, and `waitForTeamHandoff` ignores dead members. Seat 1 (main) is always live.
6. **`/split close` tmux truth** — For tmux records not in this process's `owned` map, `stopSplitSession` kills the real `tmuxTarget` window and created session, verifies with `tmux list-panes` / `has-session`, and returns `ok:false` (record stays open/failed) if it is still alive.
7. **Duplicate `/split` numbers** — `allocateSplitNumber` runs inside the split state lock, checks all records (including closed), queue dirs `queues/split-N`, and a reservations file; concurrent calls return distinct reserved numbers (2 and 3 on an empty root).
8. **Lock steal / lost team note** — Split state uses the shared lock: a live owner lock is never stolen after 5 s (default wait 30 s), dead-owner locks are broken safely, and release only removes its own nonce. A 7 s legacy plain lock holder and a waiting note both survive.
9. **`/update` on a git checkout** — Added `hotSwitchAvailable` in `lib/hot-update.mjs` (requires a readable valid `.build-info.json` stamp in the running app dir, allowed hot update env). `/update` only sets `switchWillHappen` when true; a real git checkout without the stamp prints `Updated to <7>. Restart termux-code to use it.` while an installed stamped app prints `Updated to <7>, switching this session to it.`

## Verification

- `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 node --test tests/state-sessions-fixes.test.mjs` — 9 pass, 0 fail.
- Focused split/team PTY tests (including forced together default) — pass.
- Real tmux test in fix 6 created a real tmux window and verified it was gone after close.
- Full suite `VENICE_GUEST_ENDPOINT=http://127.0.0.1:9 npm test`:
  - tests 4778, suites 622, pass 4778, fail 0, cancelled 0, skipped 0, todo 0
  - duration 577423.4 ms
  - EXIT=0
