# State, Sessions and Recovery Audit — 2026-12-27

Repository: `jaykk99/termux-code`
Audited commit: `1614611631b6af0e1c351a106fc99e196c4b6f67` (`main`, pulled before the audit)
Scope: `/split` and team mode, sessions/chat files/history/continuity, message queue/startup, checkpoints/build state/runs/heartbeat/child cleanup, hot update/build info/update lock/install.
Changed files: only this report. No product file was modified. Refusal, censorship and provider safety code was not touched.

Method: read the real modules and `bin/termux-code.mjs` wiring; ran reproductions in temporary HOME/project dirs under `/tmp` with real Node 24.22.1 and real tmux; ran focused existing tests (`node --test tests/split-sessions.test.mjs tests/quiet-startup.test.mjs tests/message-queue.test.mjs tests/sessions.test.mjs tests/build-state-79.test.mjs tests/hot-update.test.mjs tests/headless-runs.test.mjs`) = 64 pass, 0 fail. Passing tests do not cover the cases below.

---

## Findings (ranked by real impact)

### 1. Team note "not done yet" closes every owned step, and the shared finish check passes on stale files
**Files:** `lib/split.mjs:584-598` (`/\bdone\b/` / `/\bfinished\b/` match anywhere in the note; loop closes **all** open steps owned by that seat), `lib/split.mjs:626-638` (same with `wrote|writes|completed`), `lib/split.mjs:837` (deliverables checked by existence only).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"; printf 'old a\n' > "$TMP/proj/a.txt"; printf 'old b\n' > "$TMP/proj/b.txt"
node --input-type=module - "$TMP/proj" <<'EOF'
const ROOT = process.argv[2];
const m = await import('./lib/split.mjs');
const t = await m.createTeam(ROOT, { brief: 'write a.txt then write b.txt', seats: [1,2], members: [{number:1},{number:2}] });
await m.postTeamNote(ROOT, t.id, { from: 1, text: 'done: a.txt' });
await m.postTeamNote(ROOT, t.id, { from: 2, text: 'not done yet, b.txt still needs the new content' });
const team = await m.readTeam(ROOT, t.id);
console.log('plan:', team.plan.map(s => `${s.id} owner ${s.owner} ${s.status}`));
const fc = await m.runTeamFinishCheck(ROOT, t.id, { by: 1 });
console.log('finish check:', { ok: fc.ok, message: fc.finish?.report });
EOF
```
**Output:**
```
plan: [ 'step-1 owner 1 done', 'step-2 owner 2 done' ]
finish check: {
  ok: true,
  message: 'Shared finish check passed once: session 1 (steps: write a.txt); session 2 (steps: write b.txt).'
}
```
Session 2 said it was **not** done, `b.txt` is still the old file, and the finish check reported success. Any note containing "done" (including "not done", "nothing done", "done with step 1") closes all of that seat's steps.

**Fix direction:** close a step only on an explicit completion marker (for example a leading `done:` line) for that step, never on a substring; check deliverable content/change (hash or mtime) instead of existence only.

---

### 2. A failed team finish check is stored forever and can never re-run after the work is fixed
**Files:** `lib/split.mjs:828` (`if (team.finish) return { already: true, ok: team.finish.ok ... }`), `lib/split.mjs:853-863` (stores `team.finish` and `team.finishedAt` even when `ok === false`).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"
node --input-type=module - "$TMP/proj" <<'EOF'
import path from 'node:path';
import { promises as fs } from 'node:fs';
const ROOT = process.argv[2];
const m = await import('./lib/split.mjs');
const t = await m.createTeam(ROOT, { brief: 'write missing.txt', seats: [1,2], members: [{number:1},{number:2}] });
for (const s of t.plan) { s.status = 'done'; s.doneBy = 1; }
await fs.writeFile(path.join(ROOT, '.termux-code/splits/teams', t.id, 'team.json'), JSON.stringify(t));
const r1 = await m.runTeamFinishCheck(ROOT, t.id, { by: 2 });
console.log('check #1:', { ok: r1.ok, already: r1.already, missing: r1.finish?.missing });
await fs.writeFile(path.join(ROOT, 'missing.txt'), 'placeholder');
const r2 = await m.runTeamFinishCheck(ROOT, t.id, { by: 2 });
console.log('check #2 after file created:', { ok: r2.ok, already: r2.already, missing: r2.finish?.missing });
EOF
```
**Output:**
```
check #1: { ok: false, already: false, missing: [ 'missing.txt' ] }
check #2 after file created: { ok: false, already: true, missing: [ 'missing.txt' ] }
```
A missing deliverable at the first check locks the team into a permanent failed report. `finishedAt` is also stamped on failure.

**Fix direction:** store `team.finish`/`finishedAt` only when `ok === true`; let failed checks run again, or clear the stored failure when a new note/file arrives.

---

### 3. Two processes saving the same session lose messages silently
**Files:** `lib/sessions.mjs:134-143` (`append` loads the whole file, then rewrites it), `lib/sessions.mjs:145-151` (`save`), `lib/sessions.mjs:72-96` (`_writeAll` full-file rename, no lock or revision check).

**Reproduction (5 real processes, 5 appends each):**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/sess"
cat > "$TMP/child.mjs" <<'EOF'
const DIR = process.argv[2], ID = process.argv[3], TAG = process.argv[4];
const { SessionStore } = await import('./lib/sessions.mjs');
const store = new SessionStore(DIR);
for (let i = 0; i < 5; i++) await store.append(ID, [{ role: 'user', content: `${TAG}-${i}` }]);
EOF
node --input-type=module - "$TMP/sess" "$TMP/child.mjs" <<'EOF'
import { spawn } from 'node:child_process';
const DIR = process.argv[2], CHILD = process.argv[3];
const { SessionStore } = await import('./lib/sessions.mjs');
const store = new SessionStore(DIR);
const meta = await store.create('multi-process');
await Promise.all(Array.from({ length: 5 }, (_, i) => new Promise(res => {
  spawn(process.execPath, [CHILD, DIR, meta.id, 'P' + i], { stdio: 'inherit' }).on('exit', res);
})));
const loaded = await store.load(meta.id);
console.log('messages on disk:', loaded.messages.length, '(expected 25)');
console.log('tags present:', [...new Set(loaded.messages.map(m => m.content.split('-')[0]))].sort());
EOF
```
**Output:**
```
messages on disk: 6 (expected 25)
tags present: [ 'P1', 'P3', 'P4' ]
```
Two terminals resuming the same session (`--session <id>`), or a parent and a restarted process on one session, overwrite each other's turns. The atomic rename only prevents a torn file; it does not prevent lost updates.

**Fix direction:** hold a per-session lock around load-modify-write, or append single message lines with an exclusive append and compact under the same lock.

---

### 4. Normal startup restores a held queue and ignores `held` and `sessionId`, so Ctrl-C-held commands auto-send
**Files:** `lib/startup.mjs:23-27` (normal branch loads and pushes saved items without checking `saved.held` or `saved.sessionId`), `lib/message-queue.mjs:242-243` (fields loaded), `bin/termux-code.mjs:12900-12908` (calls `prepareQuietStartup`; comment at `12902-12903` says a normal launch restores no old queue items), `lib/message-queue.mjs:194-197` (same claim).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/q"
node --input-type=module - "$TMP/q" <<'EOF'
const ROOT = process.argv[2];
const mq = await import('./lib/message-queue.mjs');
const st = await import('./lib/startup.mjs');
const q = new mq.MessageQueue();
q.push('rm -rf notes'); q.held = true;
await mq.saveQueue(ROOT, q, { sessionId: 'session-OLD' });
const saved = await mq.loadQueue(ROOT);
console.log('saved:', { sessionId: saved.sessionId, held: saved.held, items: saved.items });
const fresh = new mq.MessageQueue();
const r = await st.prepareQuietStartup({ root: ROOT, queue: fresh, hotResume: false, supervisorResume: false, showUnfinished: false });
console.log('startup:', r, 'items:', fresh.list(), 'held:', fresh.held);
EOF
```
**Output:**
```
saved: { sessionId: 'session-OLD', held: true, items: [ 'rm -rf notes' ] }
startup: { notice: null, restoredItems: 1, archivedQueue: true } items: [ 'rm -rf notes' ] held: false
```
The message was explicitly held after Ctrl-C and saved with `held: true`. On the next normal launch it is restored with `held: false`, so the main loop sends it as the next prompt. The saved `sessionId` is ignored too: a queue saved for session A is restored into whatever fresh session is open in that workspace. (The item was not executed in this reproduction; the startup function only returns it in the queue.)

**Fix direction:** on normal launch, either archive without restoring (match the comment), or restore only when `saved.sessionId` matches the current session and restore `queue.held = saved.held`.

---

### 5. A dead or closed split member stalls the shared plan forever; handoff gives its step back to the dead member
**Files:** `lib/split.mjs:556-565` (`nextMemberNumber` picks any member, alive or not), `lib/split.mjs:584-640` (`postTeamNote` only touches steps owned by the calling seat), `lib/split.mjs:578-700` (closed members stay in `team.members`), `bin/termux-code.mjs:15978` (child exit only marks its record closed, never updates the team).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"
node --input-type=module - "$TMP/proj" <<'EOF'
const ROOT = process.argv[2];
const m = await import('./lib/split.mjs');
const t = await m.createTeam(ROOT, { brief: 'write a.txt then write b.txt', seats: [1,2], members: [{number:1},{number:2}] });
console.log('plan:', t.plan.map(s => `${s.id} owner ${s.owner} "${s.title}" ${s.status}`));
await m.postTeamNote(ROOT, t.id, { from: 1, text: 'done: a.txt, next is write b.txt' });
const after = await m.readTeam(ROOT, t.id);
console.log('after seat 1 note:', after.plan.map(s => `${s.id} owner ${s.owner} ${s.status}`));
const fc = await m.runTeamFinishCheck(ROOT, t.id, { by: 1 });
console.log('finish check:', { ok: fc.ok, pending: fc.pending, open: fc.open });
EOF
```
**Output:**
```
plan: [
  'step-1 owner 1 "write a.txt" open',
  'step-2 owner 2 "write b.txt" open'
]
after seat 1 note: [ 'step-1 owner 1 done', 'step-2 owner 2 open' ]
finish check: { ok: false, pending: true, open: [ 'write b.txt' ] }
```
Session 2 is assumed dead here (its record is closed); the handoff "next is write b.txt" matches step 2 and reassigns ownership to session 2 again, because `nextMemberNumber` only excludes the caller. No live session can close session 2's step except a matching handoff, which loops back to session 2. The team can never finish. Also `waitForTeamHandoff` still counts closed members as `others`, so a waiting child can sit until its 120 s timeout.

**Fix direction:** track member liveness (record closed / pid dead) and remove or flag dead members; hand off only to live members, and let any live seat claim an open step (or reassign dead-owned steps automatically).

---

### 6. `/split close` on a tmux session opened by another process reports success and marks it closed while the tmux window keeps running
**Files:** `lib/split.mjs:1086-1110` (`stopSplitSession`: only kills tmux when `owned` has the id; otherwise it ignores `record.tmuxTarget`/`tmuxSession` and sets `alive = pidAlive(pid)`, which is false because tmux records have `pid: null`).

**Reproduction (real tmux):**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"
node --input-type=module - "$TMP/proj" <<'EOF'
import { spawnSync } from 'node:child_process';
const ROOT = process.argv[2];
const m = await import('./lib/split.mjs');
const name = 'audit-close-' + process.pid;
const r = spawnSync('tmux', ['new-session','-d','-P','-F','#{window_id} #{pane_id}','-s',name,'sleep 60'], { encoding: 'utf8' });
const [target, pane] = r.stdout.trim().split(/\s+/);
const rec = { version:1, id:'split-20261227-tmux01', number:3, createdAt:new Date().toISOString(), closed:false, state:'running', backend:'tmux', pid:null, tmuxTarget:target, tmuxPane:pane, tmuxSession:name, createdTmuxSession:true, log:'x', modelId:'m', modelLabel:'m' };
await m.writeSplitRecord(ROOT, rec);
const stored = await m.readSplitRecord(ROOT, rec.id);
console.log('before:', { alive: m.isSplitRecordAlive(stored), listPanes: spawnSync('tmux',['list-panes','-t',target]).status });
const res = await m.stopSplitSession(ROOT, stored);
console.log('stop result:', { ok: res.ok, state: res.record?.state, closed: res.record?.closed });
console.log('after:', { listPanes: spawnSync('tmux',['list-panes','-t',target]).status });
spawnSync('tmux', ['kill-session','-t',name]);
EOF
```
**Output:**
```
before: { alive: true, listPanes: 0 }
stop result: { ok: true, state: 'closed', closed: true }
after: { listPanes: 0 }
```
`tmux list-panes` still exits 0 (window alive) after `/split close` said `closed`. This happens for any tmux record not in this process's in-memory `owned` map: a restart, another terminal, or the parent after a crash.

**Fix direction:** when no owned entry exists but the record has `tmuxTarget`/`tmuxSession`, verify and kill that window/session with tmux before marking the record closed; report failure if the kill fails.

---

### 7. Concurrent `/split` opens allocate the same number; both sessions share a number and the same queue file
**Files:** `lib/split.mjs:292-295` (`allocateSplitNumber` reads list and returns max+1, no reservation), `bin/termux-code.mjs:14418-14425` (number read, then record written later), `bin/termux-code.mjs:12885` (queue path is keyed by number: `split-${splitEnv.number}`).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"
node --input-type=module - "$TMP/proj" <<'EOF'
const ROOT = process.argv[2];
const m = await import('./lib/split.mjs');
const [a, b] = await Promise.all([m.allocateSplitNumber(ROOT), m.allocateSplitNumber(ROOT)]);
console.log('two concurrent allocations:', a, b);
EOF
```
**Output:**
```
two concurrent allocations: 2 2
```
Two terminals (or a mid-task `/split` and an idle one) both get number 2. `/split switch 2` and `/split close 2` then pick one arbitrarily, `listSplitRecords` returns both, and both children use `.termux-code/splits/queues/split-2/` so their saved queues collide.

**Fix direction:** allocate the next number inside the same `withLock` critical section that writes the record (reserve before launching), or key queues/selection by split id rather than number.

---

### 8. Split state lock steals a live holder after 5 s and can delete another holder's lock on release; lost notes/records
**Files:** `lib/split.mjs:102-135` (`withLock`: no pid check, only mtime; after 5 s wait at line 125 it deletes the lock regardless of the holder; `finally` at line 133 deletes the lock unconditionally).

**Reproduction (a holder keeps the lock 7 s; another session posts a note at 0.3 s):**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"
cat > "$TMP/holder.mjs" <<'EOF'
import { promises as fs } from 'node:fs';
import path from 'node:path';
const ROOT = process.argv[2], teamId = process.argv[3];
const dir = path.join(ROOT, '.termux-code/splits/teams', teamId);
const lock = path.join(dir, 'team.lock');
const fh = await fs.open(lock, 'wx', 0o600);
await fh.writeFile(`${process.pid} ${Date.now()}\n`);
const team = JSON.parse(await fs.readFile(path.join(dir, 'team.json'), 'utf8'));
await new Promise(r => setTimeout(r, 7000));
team.notes.push({ id: 'note-holder', from: 1, text: 'A slow holder note', at: new Date().toISOString() });
await fs.writeFile(path.join(dir, 'team.json'), JSON.stringify(team));
await fh.close(); await fs.rm(lock, { force: true });
EOF
node --input-type=module - "$TMP/proj" "$TMP/holder.mjs" <<'EOF'
import { spawn } from 'node:child_process';
const ROOT = process.argv[2], HOLDER = process.argv[3];
const m = await import('./lib/split.mjs');
const team = await m.createTeam(ROOT, { brief: 'lock test', seats: [1,2], members: [{number:1},{number:2}] });
const child = spawn(process.execPath, [HOLDER, ROOT, team.id], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 300));
const t0 = Date.now();
const res = await m.postTeamNote(ROOT, team.id, { from: 2, text: 'Session 2 note that should survive' });
console.log('postTeamNote returned after', Date.now() - t0, 'ms; note =', res.note.text);
await new Promise(r => child.on('exit', r));
const after = await m.readTeam(ROOT, team.id);
console.log('final notes:', after.notes.map(n => n.text));
EOF
```
**Output:**
```
postTeamNote returned after 5012 ms; note = Session 2 note that should survive
final notes: [ 'A slow holder note' ]
```
The waiter broke a live, fresh lock at 5 s. The holder then wrote its older copy of `team.json` and the session 2 note was lost. On a throttled phone or slow filesystem this affects team notes, records, and the shared file log (`filelog.lock`).

**Fix direction:** store pid+nonce in the lock, break only dead-pid locks, verify the nonce before release (rename-aside), and never delete the lock file without confirming ownership.

---

### 9. A dead split child left in state `starting` is listed as live forever; exited children are not reconciled
**Files:** `bin/termux-code.mjs:14366` (`if (r.state === 'starting' || isSplitRecordAlive(r)) live.push(r)`), `lib/split.mjs:271-289` (`listSplitRecords` returns records without liveness reconciliation), `bin/termux-code.mjs:15978` (only a graceful child exit marks its own record closed).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"
node --input-type=module - "$TMP/proj" <<'EOF'
const ROOT = process.argv[2];
const m = await import('./lib/split.mjs');
const rec = { version:1, id:'split-20261227-dead01', number:9, createdAt:new Date().toISOString(), closed:false, state:'starting', backend:'detached', pid:999999, tmuxTarget:null, tmuxSession:null, log:'x', modelId:'m', modelLabel:'m' };
await m.writeSplitRecord(ROOT, rec);
const r = (await m.listSplitRecords(ROOT, { includeClosed:false })).find(x => x.id === rec.id);
console.log('isAlive:', m.isSplitRecordAlive(r), 'state:', r.state, 'shownAsLiveByListRule:', r.state === 'starting' || m.isSplitRecordAlive(r));
EOF
```
**Output:**
```
isAlive: false state: starting shownAsLiveByListRule: true
```
If a child dies during startup (bad model, crash, OOM) before it can update its record, `/split list` keeps showing it as live; `/split switch` refuses it ("not running"), and `/split close` is the only way to clear it. A child that is killed (SIGKILL) while running also stays in an old state until `/split list` runs.

**Fix direction:** in list/switch, reconcile liveness every time (treat `starting` with a dead pid and no live tmux target as closed), and have the parent/watchdog mark dead records.

---

### 10. Main loses its team link after a restart or crash; `/split note` refuses the still-running team
**Files:** `bin/termux-code.mjs:13180-13192` (`mainTeam` starts `null`, `teamContext()` only uses it), `bin/termux-code.mjs:14440-14441` (only set when this process opens a team), `bin/termux-code.mjs:14347-14358` (`/split note` requires `ctx.teamId`). Nothing restores the team id at startup.

**Proof of wiring (command and output):**
```bash
grep -n "mainTeam" bin/termux-code.mjs
```
```
13180:  let mainTeam = null;
13188:  const splitIsolationOn = () => Boolean(splitEnv || mainTeam || splitOpenedHere);
13192:    : mainTeam);
14440:      if (!mainTeam) {
14441:        mainTeam = { teamId: team.id, seat: 1 };
```
Split records and `team.json` survive on disk (see checked-fine below), and split children keep `TERMUX_CODE_SPLIT_TEAM`, but the main terminal after a crash/restart has no team id. `/split board` shows the team from disk, then `/split note ...` answers `No shared team job yet. Start one with /split together [prompt].` The main seat also never posts its completion note or triggers `runTeamFinishCheck` after restart, so the team can stall.

**Fix direction:** persist the active `{teamId, seat}` in the workspace/session state and restore it on startup (or find the latest open team that has seat 1 when `/split` runs).

---

### 11. Team live watcher stops showing new notes and files after the 120-note / 200-file cap
**Files:** `bin/termux-code.mjs:13237-13249` (`teamSeen.noteCount` / `fileCount` compared to array length), `lib/split.mjs:648` and `lib/split.mjs:721` (`notes = notes.slice(-120)`, files sliced to 200 in `recordTeamFile`).

**Reproduction (simulates the capped arrays exactly as the watcher sees them):**
```bash
node --input-type=module <<'EOF'
const team = { notes: Array.from({length:120}, (_,i)=>({from:1,text:'old '+i})), files: Array.from({length:200},(_,i)=>({path:'f'+i,from:1})) };
const seen = { noteCount: 120, fileCount: 200 };
team.notes.push({ from: 2, text: 'new note' }); team.notes = team.notes.slice(-120);
let printed = 0;
for (let i = seen.noteCount; i < team.notes.length; i++) printed++;
console.log('notes length after 121st note:', team.notes.length, 'watcher prints:', printed);
EOF
```
**Output:**
```
notes length after 121st note: 120 watcher prints: 0
```
After 120 notes (or 200 files), array length stops growing; the watcher's count-based cursor never advances, so later notes/overlap warnings from the other session are never shown live. They stay on disk and in the brief snapshot.

**Fix direction:** track the last seen note/file id (or `updatedAt` + id), or detect that `notes.length === cap` and re-scan the tail.

---

### 12. Session prune aborts on one stray `.jsonl` file with an invalid id
**Files:** `lib/sessions.mjs:179-202` (`list` derives id from filename, pushes `(unreadable)` with that raw id on load error), `lib/sessions.mjs:283` (`delete` calls `sessionPath(id)`), `lib/sessions.mjs:50-53` (`sessionPath` throws `Bad session id.`), `lib/sessions.mjs:298-306` (`prune` calls `this.delete(s.id)`).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/sess"
node --input-type=module - "$TMP/sess" <<'EOF'
import path from 'node:path';
import { promises as fs } from 'node:fs';
const DIR = process.argv[2];
const { SessionStore } = await import('./lib/sessions.mjs');
const store = new SessionStore(DIR);
await store.create('test');
await fs.writeFile(path.join(DIR, 'bad name.jsonl'), '{"type":"msg","role":"user","content":"x"}\n');
console.log('unreadable entry:', (await store.list()).find(s => s.id === 'bad name'));
try { await store.prune({ maxAgeMs: 0, keepN: 0 }); console.log('prune ok'); }
catch (e) { console.log('prune threw:', e.message); }
EOF
```
**Output:**
```
unreadable entry: { id: 'bad name', title: '(unreadable)', created: null, updated: null, messages: 0 }
prune threw: Bad session id.
```
One stray or copied file in `~/.termux-code/sessions/` blocks all pruning for the user. `list()` also reports an id that cannot be used for resume/delete.

**Fix direction:** skip filenames that do not match the session-id pattern in `list()` (or guard `delete` for invalid ids) so prune and list only touch valid session files.

---

### 13. `/update` from a git checkout says "switching this session to it" but the hot watcher can never see the stamp
**Files:** `bin/termux-code.mjs:12382` (`running` read from `appRoot` via git fallback in checkout), `bin/termux-code.mjs:12473-12474` (poll reads `path.join(appRoot, '.build-info.json')`), `bin/termux-code.mjs:16732-16735` (`switchWillHappen` only compares commits, not whether this process can read the installed stamp).

**Reproduction:**
```bash
node --input-type=module <<'EOF'
const hu = await import('./lib/hot-update.mjs');
const ur = await import('./lib/update-run.mjs');
const bi = await import('./lib/build-info.mjs');
const info = await bi.readBuildInfo();
console.log('running:', info.source, info.commit.slice(0,7));
console.log('/update line:', ur.updateResultLine({ status: 0, before: info.commit, after: 'a'.repeat(40), switchWillHappen: true }));
EOF
ls .build-info.json 2>&1
```
**Output:**
```
running: git 1614611
/update line: Updated to aaaaaaa, switching this session to it.
ls: cannot access '.build-info.json': No such file or directory
```
In a checkout, `appRoot` is the repo root (no `.build-info.json`); `/update` installs and stamps `~/.termux-code/app/.build-info.json`. Every 3 s poll fails to read the stamp, so this session never switches, while `/update` promised a switch. (Installed copies under `~/.termux-code/app` are not affected.)

**Fix direction:** only allow `switchWillHappen` when the running process is in the installed app dir (or watch the installed app stamp and re-exec from there); otherwise print the truthful "Restart termux-code to use it."

---

### 14. Concurrent phase-checkpoint writes lose merged progress
**Files:** `lib/phase-checkpoint.mjs:83-110` (`writePhaseCheckpoint` reads prior, merges, writes with a tmp name based on `process.pid` + `Date.now()`; no lock or unique suffix).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"
node --input-type=module - "$TMP/proj" <<'EOF'
const ROOT = process.argv[2];
const pc = await import('./lib/phase-checkpoint.mjs');
const sha = 'a'.repeat(64);
await Promise.all([
  pc.writePhaseCheckpoint(ROOT, { promptSha: sha, completed: ['step-A'], files: ['a.mjs'] }, 'web'),
  pc.writePhaseCheckpoint(ROOT, { promptSha: sha, completed: ['step-B'], files: ['b.mjs'] }, 'web'),
]);
const got = await pc.readPhaseCheckpoint(ROOT, 'web');
console.log('completed:', got.completed, 'files:', got.files);
EOF
```
**Output:**
```
completed: [ 'step-B' ] files: [ 'b.mjs' ]
```
A second writer (another process, or a concurrent flush) drops the first writer's completed step and file. The function is documented as an atomic merge, but the read-modify-write is not serialized. (Within one process the phase flush chain serializes most calls; cross-process and direct callers are exposed.)

**Fix direction:** serialize merges with a lock (pid/nonce, dead-pid-safe) or append-only event log; use `randomUUID()` in the tmp name.

---

### 15. Background run record updates are read-modify-write and lose terminal state from a concurrent writer
**Files:** `lib/runs.mjs:68-80` (`updateRunRecord` reads existing, spreads patch, writes atomically with no lock), `lib/runs.mjs:203-231` (`waitForRun` marks failed; a late `finalizeRun` can race it).

**Reproduction:**
```bash
TMP=$(mktemp -d); mkdir -p "$TMP/proj"
node --input-type=module - "$TMP/proj" <<'EOF'
const ROOT = process.argv[2];
const runs = await import('./lib/runs.mjs');
const rec = await runs.createRunRecord({ root: ROOT, task: 't', pid: 12345, state: 'running' });
await Promise.all([
  runs.updateRunRecord(ROOT, rec.id, { state: 'completed', completionState: 'verified', exitCode: 0 }),
  runs.updateRunRecord(ROOT, rec.id, { pid: 999, state: 'running' }),
]);
const after = await runs.readRunRecord(ROOT, rec.id);
console.log({ state: after.state, completionState: after.completionState, exitCode: after.exitCode, pid: after.pid });
EOF
```
**Output:**
```
{ state: 'running', completionState: null, exitCode: null, pid: 999 }
```
The completed/verified terminal update was overwritten by the other writer's stale copy. `waitForRun` treats a run as failed when its pid dies; if the child is writing its final record at the same time, the terminal state can be lost or replaced by `failed`. Also, a run record with `pid: null` (before the pid patch lands) that dies is never declared failed by `waitForRun` (line 209 requires `record.pid`) and waits until the 300 s timeout.

**Fix direction:** update run records under a lock (or compare-and-merge with a revision), write the terminal record once from the child, and let `waitForRun` fail a null-pid dead child after a grace period.

---

## Checked and found sound (or no defect found)

- **Sessions load/corrupt handling:** `parseSessionText` skips bad JSON lines, keeps good lines, redacts on load and write (`lib/sessions.mjs:349-395`, `47-96`); a half-written last line does not break load. `_writeAll` uses unique tmp + rename, so a kill cannot leave a torn session file. Archives use a `.bak` suffix and are not listed as sessions.
- **Compaction/history repair:** `compact` keeps the system prompt, keeps the recent window, and strips an orphaned tool-result start; `repairToolPairing` and `cleanMessages` preserve answered tool calls and prune unanswered/orphan pairs (`lib/history.mjs`). Focused `history.test.mjs` passed.
- **Chat files:** sidecars are keyed by validated session id, read bounded with `O_NOFOLLOW`, written via unique tmp + rename, copied on fork, and deleted with the session (`lib/chat-files.mjs`). `chat-files.test.mjs` passed. Minor: `delete()` returns `false` on `ENOENT` before calling `deleteChatFiles`, so sidecars of an already-missing session file can remain.
- **Chat continuity:** excerpts are length-bounded, strip control codes, skip generated notes/URLs/secrets-shaped text, and are built from loaded (redacted) session messages (`lib/chat-continuity.mjs`).
- **Split launch/recovery:** records live under `<root>/.termux-code/splits/` with atomic writes and survive a process restart; the split default lives in `~/.termux-code/split.json` atomically. When tmux is missing or a tmux command fails, launch falls back to a detached child and the detached stop path kills its process group (reproduced with a failing fake `tmux`: backend became `detached`, record saved, stop returned `{ok:true, closed:true}`). Normal exit and SIGTERM/SIGHUP run the split/session-child exit hooks.
- **Split parser and basic `/split` commands:** `/split list|switch|close` reject bad numbers (`usage`), closed numbers are excluded from close, closing number 1 is refused, `/split note` without a team prints the guidance line; `tests/split-sessions.test.mjs` (including PTY tests) passed 64/64 with the other focused tests.
- **Queue within one process:** Ctrl-C sets `held`, `/queue send` releases, `/queue remove/remove-last/clear` work, `saveQueue` writes bounded atomic JSON, `loadQueue` rejects wrong shape/size and symlinks, and `archiveQueue` moves stale files aside. Focused `message-queue.test.mjs` and `quiet-startup.test.mjs` passed.
- **Phase checkpoint validation:** `verifyPhase` is called before a phase is recorded in `phasesCompleted` in the big-prompt loop (`bin/termux-code.mjs:3927-3948`), so a failed phase is not marked done there; prompt SHA changes drop prior completed state (`lib/phase-checkpoint.mjs:88`). Base-dir traversal is guarded. Only the concurrent merge race above was found.
- **Build state:** writes are atomic with unique tmp + fsync, size-bounded, validated on read (version/workspace), and only planned modules count as landed (`lib/build-state.mjs`). Concurrent writes are full snapshots (last-write-wins by design); no partial-record bug found. `build-state-79.test.mjs` passed.
- **Run waiting/stop basics:** detached start records pid, terminal states are detected, a dead child with a pid is marked failed without a final state, `stopRun` sends SIGTERM and waits; null-pid wait gap is noted in finding 15. `headless-runs.test.mjs` passed.
- **Heartbeat:** interval is unref'd, errors inside the tick are swallowed, and `stop()` clears it (`lib/heartbeat.mjs`).
- **Child cleanup:** spawned test/gate children are tracked as process groups; timeout path sends SIGTERM then SIGKILL to the group and sweeps leftovers; exit and signal paths sweep tracked groups (`lib/child-cleanup.mjs`). Residual risk (not reproduced): entries stay in `tracked` until sweep/exit, so a long-lived CLI could theoretically signal a reused pid at exit.
- **Hot update and `.update-lock`:** dead-pid lock is broken in ~1 ms, a live-pid lock is respected, and release with a wrong nonce leaves the live lock in place (reproduced). Ownerless locks wait out the grace window; rollback refuses to swap over a newer build and uses the same lock. `hot-update.test.mjs` passed. Installer always checks out into a fresh staging dir, verifies required files, manifest SHA-256, and runs `--version`/`--help` smoke before swapping; it keeps `app-prev` and restores parked copies after an interrupted swap (`public/install.sh:120-220`, `250-460`, `480-640`). `/details update` reads the same log path `/update` writes (`bin/termux-code.mjs:16718` vs `17205`).
- **Build info:** reads installer stamp first, falls back to git HEAD in a checkout, formats unknown builds plainly, and stale checks require two known differing commits (`lib/build-info.mjs`).

---

## Top 5 and requests

1. **Team finish check is untrustworthy:** "not done yet" closes steps and stale files pass the shared finish check (finding 1); a failed check is pinned forever (finding 2).
2. **Session saves lose messages across processes:** 5 processes × 5 appends left 6 of 25 messages (finding 3).
3. **Quiet startup auto-sends a Ctrl-C-held queue and ignores the saved session id** (finding 4).
4. **Team progress stalls on a dead/closed member:** handoff reassigns to the dead seat and its step stays open forever (finding 5).
5. **`/split close` lies about tmux sessions opened by another process** (finding 6), paired with duplicate split numbers (finding 7) and the 5 s live-lock steal that loses notes (finding 8).

What I need from you: confirm that on the phone you run the installed copy at `~/.termux-code/app` (finding 13 only affects a git checkout), and tell me whether normal startup should restore a saved queue at all (finding 4 depends on that choice). I did not test live provider turns; all reproductions are module/CLI-state tests plus the focused test suite, so a live `/split` session on the phone is still worth one manual check after fixes.
