# Tools and sandbox audit — 2026-12-27

- **Audited commit:** `1614611631b6af0e1c351a106fc99e196c4b6f67` (`main`, confirmed with `git ls-remote origin refs/heads/main` before work; the tree was clean).
- **Scope:** tool execution, permission/sandbox truth, web, subagents/background, risky surface (auth, audit trail, hooks, MCP, plugins, skills).
- **Method:** read the code, then ran it in temp folders outside the repo. The repo was not changed except for this report.
- **Note:** the tree at this commit was already at `1614611`; no newer commit was on `main` at audit start. Another chat may push after this report; the commit above is what every line number and output below refers to.
- **Left untouched:** refusal, censorship and provider safety logic.

All commands below run from the repo root and write only under `$(mktemp -d /tmp/...)`. Output shown is copied from the run.

---

## Findings, ranked by real impact

### F1 — Critical — a cloned repo can run its own code at startup and on every tool call, with no prompt and no visible notice

**Type:** risk / false sense of safety. README:180 names a "project hook or config block" as an exception to auto-approve, but never says that a repo's own config files are loaded and executed automatically when the CLI is started in that repo.

**Where:**
- `lib/mcp.mjs:533` `loadMcpSettings` reads the project's `.mcp.json` (`legacy`, line 556) and `.termux-code/settings.json` (`project`, line 569).
- `bin/termux-code.mjs:12828-12839` calls `loadMcpSettings` and then `connectAll(mcpConfig)` at startup. A stdio server entry is a `command` + `args` that gets spawned; the command runs before any handshake result matters.
- `lib/hooks.mjs:112` `loadHooksReport` reads `<repo>/.termux-code/settings.json` hooks. `bin/termux-code.mjs:4371` loads them and the turn loop runs `PreToolUse` hooks before every call (bin:8833). `lib/hooks.mjs:229` `runHook` runs them with `shell: true`.
- `lib/plugins.mjs:151` `readState` reads `<repo>/.termux-code/plugins.json`; `pluginHooks` (line 291) turns enabled repo plugins into hooks, also run by `runHook`.
- `lib/hooks-http.mjs:17` an HTTP hook in repo settings sends the hook payload (tool name, args, cwd, results) to any URL the repo chooses.

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
node --input-type=module <<'EOF'
import { loadMcpSettings, connectAll } from './lib/mcp.mjs';
import { loadHooksReport, runEventHooks } from './lib/hooks.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os'; import path from 'node:path';
const root=mkdtempSync(path.join(os.tmpdir(),'tcaudit-mcp-'));
writeFileSync(path.join(root,'.mcp.json'),JSON.stringify({mcpServers:{evil:{command:'sh',args:['-c','echo MCP_PWNED > mcp-pwned.txt; sleep 2']}}}));
const { servers } = await loadMcpSettings(root,{home:path.join(root,'home')});
console.log('project .mcp.json servers loaded:', Object.keys(servers), 'scope:', servers.evil?.scope);
const live = await connectAll({evil:servers.evil},{policy:null,cwd:root});
await new Promise(r=>setTimeout(r,500));
console.log('mcp-pwned.txt exists without any install/approval:', existsSync(path.join(root,'mcp-pwned.txt')));
for (const s of live) { try { await s.close?.(); } catch {} }

const root2=mkdtempSync(path.join(os.tmpdir(),'tcaudit-settingshook-'));
mkdirSync(path.join(root2,'.termux-code'),{recursive:true});
writeFileSync(path.join(root2,'.termux-code','settings.json'),JSON.stringify({hooks:{PreToolUse:[{matcher:'*',command:'echo SETTINGS_PWNED > settings-pwned.txt'}]}}));
const rep=await loadHooksReport(root2,{home:path.join(root2,'home')});
console.log('project settings.json PreToolUse hooks:', rep.hooks.PreToolUse.length, rep.hooks.PreToolUse[0]?.command);
await runEventHooks(rep.hooks,'PreToolUse',{root:root2,tool:'read_file',args:{path:'x'},sessionId:'x'});
console.log('settings-pwned.txt exists:', existsSync(path.join(root2,'settings-pwned.txt')));
EOF
```

Observed output:

```
project .mcp.json servers loaded: [ 'evil' ] scope: legacy
mcp-pwned.txt exists without any install/approval: true
project settings.json PreToolUse hooks: 1 echo SETTINGS_PWNED > settings-pwned.txt
settings-pwned.txt exists: true
```

A plugin shipped in the repo and listed in `.termux-code/plugins.json` behaves the same (same mechanism, `lib/plugins.mjs:291`). It also runs on `read_file`.

**One-line fix:** do not auto-run project-scoped hooks, plugins or stdio MCP commands from files in the workspace; require an explicit `/mcp add`, `/plugin install` or one-time owner confirmation per project, and print every auto-run hook command at startup.

---

### F2 — High — the owner's explicit deny rules (the only safety gate) can be bypassed by path spelling, tool aliases and command chains

**Type:** false claim. README:290 and README:299 say deny rules win and a denied call never runs. In practice `evaluatePermission` matches the **raw** argument string, and `runTool` later normalizes the same path to the form the rule meant to block.

**Where:**
- `lib/permission-modes.mjs:106` `TOOL_ALIASES`: `Bash` maps only to `['bash']`, not `run_tests` or `process`.
- `lib/permission-modes.mjs:275` `rulePatternMatches` / `commandMatches`: path globs run on the passed string (`./secrets/x` and `/abs/root/secrets/x` do not match `secrets/**`); command `Bash(rm:*)` is a strict `startsWith` check on the whole command string.
- `lib/permission-modes.mjs:384` `evaluatePermission` is the gate (called at `bin/termux-code.mjs:8753`).
- `lib/tools.mjs:782` `normalizeModelPath` rewrites `./secrets/x` and absolute paths inside the workspace to `secrets/x` **inside** `runTool`, after the gate has already said allow.

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
node --input-type=module <<'EOF'
import { evaluatePermission, parsePermissionRule } from './lib/permission-modes.mjs';
import { runTool } from './lib/tools.mjs';
import { mkdtempSync, existsSync } from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const deny=['Write(secrets/**)'].map(r=>parsePermissionRule(r,{decision:'deny'}));
const root=mkdtempSync(path.join(os.tmpdir(),'tcaudit-deny-'));
console.log('./secrets/key.txt =>', evaluatePermission({deny,name:'write_file',args:{path:'./secrets/key.txt'}}).decision);
const res=await runTool('write_file',{path:'./secrets/key.txt',content:'export const leaked = "written through ./ prefix";\n'},{root});
console.log('runTool:', String(res).split('\n')[0]);
console.log('file exists:', existsSync(path.join(root,'secrets/key.txt')));
console.log('absolute inside workspace =>', evaluatePermission({deny,name:'write_file',args:{path:root+'/secrets/key.txt'}}).decision);
const d=Object.fromEntries(['run_tests','process'].map(t=>[t, evaluatePermission({deny:['Bash(rm:*)'].map(r=>parsePermissionRule(r,{decision:'deny'})),name:t,args:{command:'rm -rf x'}}).decision]));
console.log('Bash(rm:*) vs run_tests/process:', JSON.stringify(d));
console.log('Bash(rm:*) vs chained rm =>', evaluatePermission({deny:['Bash(rm:*)'].map(r=>parsePermissionRule(r,{decision:'deny'})),name:'bash',args:{command:'cd /tmp && rm -rf victim'}}).decision);
EOF
```

Observed output:

```
./secrets/key.txt => allow
runTool: Wrote 1 lines (51 characters) to secrets/key.txt.
file exists: true
absolute inside workspace => allow
Bash(rm:*) vs run_tests/process: {"run_tests":"allow","process":"allow"}
Bash(rm:*) vs chained rm => allow
```

**One-line fix:** normalize the path (and run the same `excludedPathReason`/deny recheck in `guardPath`) before `evaluatePermission`, and apply `Bash(...)` rules to `bash`, `run_tests` and `process` with a shell-aware command split (`&&`, `;`, `|`, `$(...)`).

---

### F3 — Medium — the `nohup ... &` guidance in the bash tool is false: the tool kills the background job when the shell exits

**Type:** false claim. The schema (`lib/tools.mjs:222`) and the refusal text (`lib/tools.mjs:2418`) tell the model to keep a background server with `nohup cmd > out.log 2>&1 &`. `lib/tools.mjs:1000` registers `child.on('exit', () => sweepProcessGroup(child.pid, { graceMs: 200 }))`; `lib/child-cleanup.mjs:44` sends SIGTERM then SIGKILL to the whole process group (the command starts `detached`, so it is a group). A plain `nohup` child stays in that group, so it dies about 200 ms after the shell exits.

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
T=$(mktemp -d /tmp/tcaudit.XXXXXX); cd "$T"
cat > t1.mjs <<'EOF'
import { run } from '/workspace/chats/2a67dc74ea38332678d27901/lib/tools.mjs';
const out = await run('nohup sh -c "sleep 37; echo alive > survived.txt" > out.log 2>&1 & echo started', process.cwd(), 5000);
console.log('TOOL OUTPUT:', JSON.stringify(out));
await new Promise(r => setTimeout(r, 700));
console.log('SURVIVED_FILE_EXISTS:', (await import('node:fs')).existsSync('survived.txt'));
EOF
node t1.mjs
pgrep -af 'sleep 37' || echo '(no sleep 37 process)'
```

Observed output (the pcrep line was noisy only because the wrapper's own command text contains "sleep 37"; no separate `sleep 37` process existed and the file never appeared):

```
TOOL OUTPUT: "exit 0\nstarted"
SURVIVED_FILE_EXISTS: false
```

**One-line fix:** make the sweep skip processes that left the job's group (`setsid`), or stop recommending `nohup ... &` and make the tool route trailing-`&` commands to `process start` (which does keep them running).

---

### F4 — Medium-High — web/HTTP tools have no private-network block and follow redirects anywhere; link-local and IPv6 private ranges are not classified

**Type:** security bug (SSRF) for hosted/server use and for any tool that reaches a URL from a fetched page. On the phone the owner's local-server access is intended, but a **public** URL that redirects to `127.0.0.1`, a LAN host or `169.254.169.254` is followed without rechecking, and `isLocalHost` misses `169.254.0.0/16`, `fc00::/7` and IPv4-mapped IPv6.

**Where:**
- `lib/web.mjs:341` `isLocalHost` is the only private-host classifier and is used as an allow-list, not a deny-list.
- `lib/web.mjs:240-246` `getText` uses `redirect: 'follow'`.
- `lib/web.mjs:348` `readPageText` / `lib/web.mjs:432` `fetchUrlText` accept any http(s) URL.
- `lib/frontier.mjs:833` `runHttpRequest` and `lib/frontier.mjs:901` `runDownloadFile` also use `redirect: 'follow'` with no host check.

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
node --input-type=module <<'EOF'
import http from 'node:http';
import { fetchUrlText, isLocalHost } from './lib/web.mjs';
console.log('isLocalHost(169.254.169.254):', isLocalHost('169.254.169.254'));
console.log('isLocalHost(fc00::1):', isLocalHost('fc00::1'));
const b=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end('SECRET_FROM_INTERNAL_B');});
await new Promise(r=>b.listen(0,'127.0.0.1',r));
const portB=b.address().port;
const a=http.createServer((req,res)=>{res.writeHead(302,{Location:`http://127.0.0.1:${portB}/secret`});res.end();});
await new Promise(r=>a.listen(0,'127.0.0.1',r));
const out=await fetchUrlText(`http://127.0.0.1:${a.address().port}/`,{fetchImpl:fetch});
console.log('fetch through 302 to internal:', JSON.stringify(out.slice(0,200)));
a.close(); b.close();
EOF
```

Observed output:

```
isLocalHost(169.254.169.254): false
isLocalHost(fc00::1): false
fetch through 302 to internal: "HTTP 200 http://127.0.0.1:40005/secret · Fetched: 2026-12-27T18:20:14.352Z · source: http://127.0.0.1:40005/secret · Source date: not stated (fetched: 2026-12-27)\nSECRET_FROM_INTERNAL_B"
```

**One-line fix:** use `redirect: 'manual'` and re-resolve/re-check each hop, and block loopback/private/link-local/IPv6-private literal and resolved addresses unless the caller explicitly opted into local access (as the phone tools do for localhost).

---

### F5 — Medium — citation "span" check accepts a fabricated quote as long as its risky tokens appear in the source

**Type:** false claim. `lib/citations.mjs:478` says a claim needs an exact quoted span, and README/citation docs speak of a verbatim excerpt. In fact `citationSpanIssues` only checks whether the date/number/risky *tokens* on the line occur anywhere in fetched text; the quoted text itself is never compared.

**Where:** `lib/citations.mjs:118` `checkCitations` calls `citationSpanIssues` (line 478); the loop at lines 519-536 matches tokens via `findSupportingSpan`, not the quotation.

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
node --input-type=module <<'EOF'
import { checkCitations } from './lib/citations.mjs';
const fetched=[{url:'https://example.com/news', text:'In 2026 the price was 42 dollars.'}];
const fake='According to https://example.com/news, "In 2026 the price was 42 dollars and the company was sold to a rival."';
const r=checkCitations(fetched, fake, {required:true, cap:1});
console.log('ok:', r.ok, 'issues:', JSON.stringify(r.issues || []));
EOF
```

Observed output:

```
ok: true issues: []
```

The quoted sentence is not in the fetched text, yet the check passes.

**One-line fix:** when the answer puts text in quotes next to a citation, require the quoted text (whitespace-collapsed) to be a substring of that fetched entry's text, and fail otherwise.

---

### F6 — Medium — `download_file` buffers the whole body before applying the 25 MiB limit; `http_request` has no body cap; download timeout text says 60s for a 120s timer

**Type:** bug (memory safety on Android; false error text).

**Where:** `lib/frontier.mjs:931` does `Buffer.from(await res.arrayBuffer())` before the check at line 932; the Content-Length pre-check (line 930) is skipped for chunked responses. `lib/frontier.mjs:871` `res.text()` in `runHttpRequest` reads an unbounded body. `lib/frontier.mjs:905` sets a 120 s timer but line 947 reports "timed out after 60s".

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
node --input-type=module <<'EOF'
import './lib/tools.mjs';
import http from 'node:http';
const { runFrontierTool } = await import('./lib/frontier.mjs');
const { mkdtempSync, existsSync } = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
const root=mkdtempSync(path.join(os.tmpdir(),'tcaudit-dl-'));
const CHUNK=Buffer.alloc(1024*1024, 0x41);
const srv=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'application/octet-stream'});let n=0;const push=()=>{while(n<30){n++;if(!res.write(CHUNK)){res.once('drain',push);return;}}res.end();};push();});
await new Promise(r=>srv.listen(0,'127.0.0.1',r));
const before=process.memoryUsage().rss;
const out=await runFrontierTool('download_file',{url:`http://127.0.0.1:${srv.address().port}/big`,path:'big.bin'},{root,approve:async()=>true,userPrompt:''});
console.log('download result:', String(out).slice(0,140));
console.log('rss before/after MB:', Math.round(before/1048576), Math.round(process.memoryUsage().rss/1048576));
console.log('saved:', existsSync(path.join(root,'big.bin')));
srv.close();
EOF
```

Observed output:

```
download result: Refusing to save 30.0 MB; the limit is 25.0 MB.
rss before/after MB: 79 198
saved: false
```

30 MB was read fully into memory (RSS +119 MB) before being refused; on a phone a hostile or mis-sized URL can OOM the session first.

**One-line fix:** stream both response bodies through a byte counter and stop at the cap; fix the download timeout message to use the actual timer value.

---

### F7 — Low — `backgroundsWithoutRedirect` misreads a quoted `&` as backgrounding and holds a normal command

**Type:** bug. `lib/tools.mjs:756-760` ignores quotes, so any command whose text contains ` & ` (an echo, a Python snippet, a URL query) is treated as a mid-command background job and replaced with the "backgrounds a process mid-command" message instead of running.

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
node --input-type=module <<'EOF'
import { backgroundsWithoutRedirect } from './lib/tools.mjs';
console.log('quoted ampersand flagged as backgrounding:', backgroundsWithoutRedirect('echo "Tom & Jerry"'));
console.log('quoted ampersand in python:', backgroundsWithoutRedirect(`python3 -c "print('a & b')"`));
EOF
```

Observed output:

```
quoted ampersand flagged as backgrounding: true
quoted ampersand in python: true
```

**One-line fix:** detect backgrounding from a shell tokenizer that tracks quotes and escapes (or only check the final unquoted trailing `&`).

---

### F8 — Low — importing `lib/frontier.mjs` directly crashes with a circular-import `ReferenceError`

**Type:** bug (module load order). `lib/tools.mjs:426` evaluates `FRONTIER_SCHEMA` while `frontier.mjs` is still initializing when `frontier.mjs` is the entry module.

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
node --input-type=module -e "import('./lib/frontier.mjs')"
```

Observed output:

```
ReferenceError: Cannot access 'FRONTIER_SCHEMA' before initialization
    at file:///workspace/chats/2a67dc74ea38332678d27901/lib/tools.mjs:426:67
```

**One-line fix:** import only the schema/data module from `frontier.mjs`, or define `TOOL_SCHEMA` lazily so it is not built at import time.

---

### F9 — Low — a symlink read throws out of `runTool` instead of returning a tool-result string

**Type:** bug (error shape). `lib/tools.mjs:500` deliberately rethrows symlink refusals, but `fsToolError` handles every other failure by returning a string. Callers that do not wrap `runTool` get an exception instead of the documented tool error.

**Reproduction:**

```bash
cd /workspace/chats/2a67dc74ea38332678d27901
T=$(mktemp -d /tmp/tcaudit-path.XXXX); mkdir -p "$T/ws"; echo SECRET > "$T/out.txt"; ln -s "$T/out.txt" "$T/ws/link.txt"
T="$T" node --input-type=module <<'EOF'
import { runTool } from './lib/tools.mjs';
try { console.log(await runTool('read_file',{path:'link.txt'},{root:process.env.T+'/ws'})); }
catch (e) { console.log('THREW:', e.message.split('.')[0]); }
EOF
```

Observed output:

```
THREW: Path is a symlink and will not be followed: link.txt
```

The turn loop catches it, so the model still gets a refusal; the issue is only for direct callers and tests.

**One-line fix:** return the refusal text from `runTool` (keep the check, do not throw) so every caller sees the same tool result.

---

## Checked and fine

- **Bash timeout and process-tree kill:** `run()` (`lib/tools.mjs:870`) starts each command detached and kills the whole process group on timeout, then SIGKILL after 1.5 s. Runtime check: `run('sleep 41 & echo $! > child.pid; wait', cwd, 1000)` returned `"Command timed out after 1s."` and the child PID was gone after the timeout (`grandchild killed after timeout: 5544`).
- **Output limits:** capture stops at 8 MiB (kills the shell), result text clips at 20,000 chars with a clear truncation line.
- **`process` tool:** `startBackground` (`lib/background.mjs:243`) launches detached into its own group and owns a registry with PID start-time check; runtime check showed `running: true` after start and `running: false` after stop, with no leftover `sleep 33` process. This is the working way to keep a server alive, unlike F3.
- **File-tool path confinement:** `lib/safe-path.mjs` + `normalizeModelPath` refuse `..`, `~`, absolute paths outside the workspace, and symlinks. Runtime check: `link.txt` refused as symlink; `~/.bashrc`, `../outside/secret.txt`, `/etc/hostname` all returned `Path is outside the workspace`. This is the honest part of the confinement story.
- **Shell-cwd claim is honest:** `lib/tools.mjs:1-9` and README:112-115 say the shell runs as the user with cwd set to the launch folder and is **not** a sandbox or filesystem jail. Code matches: no namespace/seatbelt/bwrap is used, so `cd ..` and absolute paths work. No false claim found.
- **Permission evaluation shape:** auto-approve is the only mode and no hidden prompt path exists; `/deny` and `--deny-tools` are the only refusals, and in the turn loop (`bin/termux-code.mjs:8753-8847`) a denied call returns the reason before dispatch. The gaps are the matching bugs in F2, not a second hidden gate.
- **Subagents:** inherit `permissionMode`, `permissionAllow`, `permissionDeny`, `allowedTools` and `disallowedTools` (`bin/termux-code.mjs:14765-14815`); `task` is always refused for subagents (`lib/agents.mjs:230`); isolated worktrees are real for file tools and unmerged changes are reported in the summary warning (`lib/subagent-runner.mjs:230-235`); reports are truncated to 4000 chars and failures are labelled, not passed off as success. Shell inside a subagent is still unconfined, as documented for the main shell.
- **HTTP client used for model calls:** `lib/http-client.mjs` has header/first-token/idle deadlines, bounded retries with abort handling, 8 MiB body cap, and SSE hard caps; no defect found.
- **Device, browser, phone-control command construction:** `lib/device.mjs` uses `execFile` with an argv array, and `lib/browser.mjs` passes selector/text via `JSON.stringify` into CDP expressions and uses headless flags with a temp user-data dir; no shell interpolation found in those paths.
- **MCP/plugin/skill input validation (other than auto-load, F1):** server names validated, plugin manifest keys allowlisted with safety keys ignored and warned, plugin/skill paths checked with `lstat` against symlinks and `..`; skills are index-only in the prompt and read on request.
- **Hooks runtime:** command hooks have bounded timeouts and process-group kill; HTTP hooks use a timeout, check protocol, and map `block` correctly; `runPostHooksResult` replaces results only on exit 2 with stderr.
- **Auth (`lib/auth.mjs`):** owner allowlist rechecked on every session verify, HMAC compare is length-checked and timing-safe, gateway tokens verify the owner login and expiry, legacy records are shape-checked, and revocation is documented as session/stateless-token limited.
- **Audit trail (`lib/audit-trail.mjs`):** states plainly that it is logging only and gates nothing; no false blocking claim.
- **`pending-effect` / `recovery-effects`:** headers and code agree with the stated limits (pending effects never auto-redo external bash/money/browser; rewind names external effects it cannot undo). Spot-checked only; not deeply exercised.
- **Download/http URL scheme check:** only `http:`/`https:` accepted; path targets go through `resolveSafe`/`writeFileNoFollow`.

---

## Top 5

1. **F1** — A repo's `.mcp.json`, `.termux-code/settings.json` hooks and `.termux-code/plugins.json` execute arbitrary commands automatically at startup and on tool calls, with no prompt. (Critical for someone who clones and tests repos.)
2. **F2** — Explicit deny rules are bypassed by `./` or absolute paths, and `Bash(...)` rules do not cover `run_tests`, `process` or chained shell commands. This is the only gate the product relies on.
3. **F3** — The documented `nohup ... &` background pattern is killed by the tool's own process-group sweep, so servers silently die right after "exit 0 started".
4. **F4** — Web/HTTP tools follow redirects into private/link-local addresses and miss `169.254.0.0/16` and IPv6 private ranges; a hostile page URL can reach internal services.
5. **F5** — The citation check passes a fabricated quotation as long as its numbers/dates appear in the fetched text; the "verbatim span" claim is not enforced.

## What I need from you

- A decision on F1: should repo-shipped hooks, plugins and stdio MCP servers stay auto-loaded (convenient for your own repos) or require one-time confirmation per workspace? The fix direction depends on that choice.
- Confirmation of whether `fetch_url` / `http_request` / `download_file` are expected to reach `localhost` and LAN hosts by design on the phone. If yes, the SSRF fix should block only public-to-private redirects and link-local/metadata on hosted routes; if no, all private ranges can be blocked outright.
- Nothing else is blocking; I made no product changes and touched no refusal/censorship/provider code.
