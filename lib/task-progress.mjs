/**
 * Evidence-based continuation for long tasks. A model's statement "I'll do it"
 * is not evidence that it inspected files, visited URLs or made changes.
 * This guard is bounded; it never turns a failed provider into an endless loop.
 */
import { isReconIntent } from './recon.mjs';

// After this many research calls without the deliverable, stop gathering
// sources and write with what is already on hand.
export const RESEARCH_TURNS_BEFORE_SAVE = 6;

const IMPLEMENT = /\b(?:build|implement|create|code|write|fix|repair|refactor|split|modularize|decompose|extract|upgrade|integrate|wire|modify|change|complete|finish|add|make|update|edit|delete|remove|rename|move|replace)\b/i;
// A question about an action is not the action: "How do I delete
// old.txt?" must stay answerable in prose, while "Delete old.txt"
// demands tool evidence before a prose "Done" can end the turn.
const QUESTION_REQUEST = /^\s*(?:please\s+)?(?:how|what|why|when|where|which|who)\b/i;
// Scope the edit heuristic to affirmative requests. A negative constraint
// such as "do not create files" must not produce a request for an edit.
const NEGATED_EDIT_CLAUSE = /\b(?:do\s+not|don['’]t|never|without)\s+(?:build|implement|create|code|write|fix|repair|refactor|split|modularize|decompose|extract|upgrade|integrate|wire|modify|change|complete|finish|add|make|edit|patch|remove|save|update|delete|rename|move|replace)\b[^.!?;\r\n,]*/gi;
// A remote target the model can act on by itself. Kept to real hosts so a
// filename (package.json, app.mjs) is not mistaken for a domain.
const TARGET = /\b(?:localhost(?::\d+)?|(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|io|dev|app|co|xyz|ai|me|info|biz|us|uk|de|fr|in|au|ca|nl|se|no|es|it|ch|ru|jp|cn|br|za|online|site|tech|store|cloud|gov|edu))\b/i;
// "what is the bug bounty at crypto.com?" is a question, not a scan order.
const RECON_ACTION = /\b(?:do|run|start|scan|recon|check|test|assess|audit|hunt|look\s+for|find|pentest|probe)\b/i;
// "Review the parser code" uses code as a noun. Never turn that
// read-only request into an automatic request for an edit.
const READ_ONLY_REQUEST = /^(?:please\s+)?(?:can you\s+|could you\s+)?(?:review|inspect|explain|summari[sz]e|compare|diagnose|analy[sz]e)\b/i;
const FOLLOWUP_EDIT = /(?:\band\s+(?:then\s+)?|[.;]\s*(?:then\s+)?)(?:edit|fix|patch|change|update|implement|refactor|remove|add|write)\b/i;
const ARTIFACT = /\b(?:repo|repository|project|app|website|site|script|file|files|code|bug|test|feature|frontend|backend|api|module|component|program|cli)\b/i;
const WRITE = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch', 'app_spec']);
// Shell commands that really write. `touch owned.txt` is implementation
// evidence too; without this a successful one-shot run was nagged twice and
// then reported as incomplete (exit 1) even though the file existed.
const WRITE_COMMAND = /\b(?:touch|mkdir|cp|mv|rm|rmdir|ln|tee|truncate|chmod|chown|dd|install)\b|sed\s+-i\b|\bgit\s+(?:add|apply|am|commit|checkout|switch|restore|merge|rebase|reset|clean|stash)\b|(?:^|[^>])>{1,2}\s*[^\s&|]/;
const READ = new Set(['read_file', 'read_files', 'project_map', 'list_dir', 'grep', 'repo_map', 'glob', 'outline', 'read_range']);
// Not named URL: a module-scope `const URL = /.../` shadows the global URL
// constructor, so every normalizeUrl() call threw and the URL-coverage check
// silently saw zero URLs.
const URL_PATTERN = /https?:\/\/[^\s<>\])"'\x60]+/gi;

// Named-output patterns: "Save it as <file>", "save ... as <file>",
// "write ... to <file>", "save ... to <file>". Each pattern is tried
// against every occurrence (global) and the earliest valid filename wins,
// so "write ... to research.md and save it as backup.md" reports the
// first file the prompt actually names.
const SAVE_AS_PATTERNS = [
  /\bsave\s+(?:it\s+)?as\s+(?:\.\/)?["'`]?([A-Za-z0-9_][A-Za-z0-9_.\-\/]*)/gi,
  /\bsave\s+(?:[^.;\n]{0,80}?)\s+as\s+(?:\.\/)?["'`]?([A-Za-z0-9_][A-Za-z0-9_.\-\/]*)/gi,
  /\bsave\s+(?:[^.;\n]{0,80}?)\s+to\s+(?:\.\/)?["'`]?([A-Za-z0-9_][A-Za-z0-9_.\-\/]*)/gi,
  /\bwrite\s+(?:[^.;\n]{0,80}?)\s+to\s+(?:\.\/)?["'`]?([A-Za-z0-9_][A-Za-z0-9_.\-\/]*)/gi,
  // "write the version string into version.txt" (live 2026-12-15: the
  // into/in phrasing named no output file, so no completion gate
  // fired and a placeholder reply ended the run exit 0, nothing done).
  /\b(?:write|save|put|store)\s+(?:[^.;\n]{0,80}?)\s+(?:into|in)\s+(?:\.\/)?["'`]?([A-Za-z0-9_][A-Za-z0-9_.\-\/]*\.[A-Za-z0-9]{1,10})\b/gi,
  // Deliberately no create-<file> pattern: "create autopilot.txt" is
  // ordinary implementation, and arming the research-output gates
  // (artifact, citations, coding) on every named file broke finished
  // autopilot/narration runs in the full suite. The coding classifier
  // and the placeholder-reply check cover those tasks.
];
// A negated save ("do not save it as ...", "without saving to ...") must
// never name an output file. The negated-edit strip in createTaskProgress
// already covers "do not save"; this covers the "saving" form.
const NEGATED_SAVE_CLAUSE = /\b(?:do\s+not|don['’]t|never|without)\s+sav(?:e|ing)\b[^.!?;\r\n,]*/gi;

function normalizeOutputFile(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/[.,;:)\]]+$/, '').replace(/^\.\//, '').trim();
  if (!value || /\s/.test(value) || value.length > 200) return null;
  // A bare noun ("save it as a summary", "write ... to the URLs") is not a
  // file. A real filename has an extension or a directory in it.
  if (!/[./]/.test(value)) return null;
  return value;
}

export function parseOutputFile(text) {
  const value = String(text ?? '').replace(NEGATED_SAVE_CLAUSE, ' ');
  const found = [];
  for (const pattern of SAVE_AS_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of value.matchAll(pattern)) {
      const cleaned = normalizeOutputFile(match[1]);
      if (cleaned) found.push({ index: match.index ?? 0, value: cleaned });
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => a.index - b.index);
  return found[0].value;
}

function targetsOutputFile(outputFile, targetPath) {
  const wanted = normalizeOutputFile(outputFile);
  const target = normalizeOutputFile(targetPath);
  if (!wanted || !target) return false;
  if (target === wanted) return true;
  // An absolute workspace path ends with the named relative path.
  if (target.endsWith('/' + wanted)) return true;
  // Basename match is allowed only when the prompt gave a bare filename.
  if (!wanted.includes('/')) return target.split('/').pop() === wanted;
  return false;
}

function normalizeUrl(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.href.replace(/\/$/, '');
  } catch { return null; }
}

export function createTaskProgress(prompt = '', { reconRan = false } = {}) {
  const value = String(prompt);
  const urls = [...new Set((value.match(URL_PATTERN) || []).map(normalizeUrl).filter(Boolean))];
  const reconTarget = value.match(TARGET)?.[0] || '';
  // The product name itself contains "code": a prompt that only mentions
  // termux-code (a recon scan of the site, a question about the CLI) must
  // not classify as a coding task, or a recon turn gets implementation
  // nudges ("asking once more for the edit itself") for an edit that was
  // never requested (live 2026-12-02). Strip it before the keyword tests.
  const forCoding = value.replace(/termux-code/gi, ' ').replace(NEGATED_EDIT_CLAUSE, ' ');
  // A task that names a file to create counts as coding, even when no
  // ARTIFACT keyword is present ("Research the Node.js event loop...
  // Save it as research.md" has "write" but no artifact word, so the
  // old classification disarmed every coding-only gate). Parsing from
  // forCoding keeps the termux-code strip and the negated-edit guards:
  // "do not create files" yields no output file and stays non-coding.
  const outputFile = parseOutputFile(forCoding);
  return {
    // A named file to create/write is coding even with no ARTIFACT
    // noun ("Create autopilot.txt with hello" classified non-coding,
    // so no gate fired and a prose "Done" ended exit 0, nothing
    // written). This arms coding gates only; outputFile stays null,
    // so the research-output gates stay out of it.
    // The filename arm covers every edit verb, not just create/write:
    // "Fix the typo in README.md", "Delete old.txt", "Rename a.js to
    // b.js" classified non-coding, so no evidence gate fired and a
    // prose-only "Done" ended the turn as success with nothing done.
    coding: (IMPLEMENT.test(forCoding) && (ARTIFACT.test(forCoding) ||
        /\b(?:create|write|make|add|save|fix|change|update|edit|delete|remove|rename|move|replace|modify|repair|refactor)\b[^.!?\n]{0,80}?\b[\w./-]+\.[A-Za-z0-9]{1,10}\b/i.test(forCoding)) &&
      ((!READ_ONLY_REQUEST.test(forCoding.trim()) && !QUESTION_REQUEST.test(forCoding)) ||
        FOLLOWUP_EDIT.test(forCoding))) ||
      Boolean(outputFile),
    outputFile,
    outputWritten: false,
    researchTurns: 0,
    researchWrites: 0,
    // A named remote target plus security intent: the model must look at the
    // site, not ask the user where its files live.
    recon: Boolean(reconTarget) && isReconIntent(value) && RECON_ACTION.test(value),
    reconTarget,
    // The CLI's recon pre-flight can run the health check (and the built-in
    // scan) before the model speaks. That is recon evidence already on the
    // table: without it the recon continuation below asked for the same scan
    // again, twice, on a request the first reply had answered.
    reconCalled: Boolean(reconRan),
    urls,
    visitedUrls: new Set(),
    inspected: false,
    changed: false,
    tested: false,
    blocked: false,
    nudges: 0,
  };
}

export function observeTaskTool(state, name, args = {}, result = '') {
  if (!state) return;
  // Research turns are counted on the call, not the result: a search that
  // returns nothing still burned a turn that could have been spent writing.
  if (name === 'web_search' || name === 'fetch_url'
    || (name === 'http_request' && !/^(?:post|put|patch|delete)$/i.test(String(args?.method || 'GET')))) {
    state.researchTurns = (state.researchTurns ?? 0) + 1;
  }
  const response = String(result ?? '');
  // The CLI's --ask denial is lower-case "declined (shell): …", so matching
  // only "Declined by the user" missed every unattended refusal.
  // Successful reads include numbered records containing raw workspace text.
  // Error messages *inside* those records are evidence to debug, not an
  // approval/dispatch failure. Keep unnumbered tool errors and denials intact.
  let outcomeText = response;
  if (!state.recon && name === 'read_file' && /^ *\d+\t/.test(response)) {
    outcomeText = '';
  } else if (!state.recon && name === 'read_files') {
    outcomeText = response.split('\n').filter(line => !/^\d+: |^--- .* ---$/.test(line)).join('\n');
  }
  // "does not exist" is deliberately NOT in this list: a read of a file
  // that is not there yet is routine exploration, not a denial. Live
  // 2026-12-10 the T9 run read http/http.js before creating it, the
  // ENOENT ("The path does not exist, or a parent folder is missing")
  // latched blocked for the rest of the turn, and the verify nudge never
  // fired because it requires !blocked — the run ended todos_open with
  // no check ever run. A real dispatch failure still matches ("could
  // not", "Error:"); a missing file just means the work is not done yet.
  // A write that succeeded is not a denial even when the write-time
  // syntax report appended to its result contains "Error:" (live
  // 2026-12-11: a model writing a file with a syntax error latched
  // blocked for the rest of the turn, so the verify nudge never fired
  // and the run ended todos_open with no check ever run — the same
  // failure the Dec 10 "does not exist" fix addressed for reads). The
  // success word is the same signal the change recorder below uses.
  const writeSucceeded = WRITE.has(name) && /\b(?:Wrote|Appended|Edited|Patched|Created|Deleted)\b/.test(response.slice(0, 200));
  // A failed search/fetch is recoverable research, not a denial:
  // "Could not read https://…" matched /could not/ and latched
  // blocked for the rest of the turn (live 2026-12-12 stub probe,
  // same shape as the Dec 10 ENOENT latch), which disarmed every
  // finish gate that requires !blocked — so after one blocked page
  // the model could guess, fake a key and finish unchallenged.
  // Research tools are read-only and never ask, so their failures
  // never latch; the fallback chain and the gates handle them.
  const researchTool = name === 'web_search' || name === 'fetch_url';
  // Only a true denial latches blocked: the user declining, a
  // permission rule, or a hook block. Everything else that used to
  // match here — a bash "Error: Cannot find module" mid-debug, a
  // failed edit ("Nothing was written"), an unknown tool, any
  // "could not" — is recoverable work, and latching on it disarmed
  // every finish gate that requires !blocked for the rest of the
  // turn (the Dec 10/11/12 incidents above were this same latch
  // carved out one tool at a time; this is the root fix). A failed
  // write still does not count as a change: the success word below
  // is absent either way.
  const denied = !writeSucceeded && !researchTool &&
    /Declined by the user|declined\s*\(|Permission denied|\[hook [^\]]* blocked:/i.test(outcomeText.slice(0, 250));
  // A declined action cannot be completed by asking again: stop nudging.
  if (denied) state.blocked = true;
  // Later successful work re-arms the gates: one declined action
  // early in a turn must not disarm verification for everything
  // the model goes on to do.
  if (!denied && (writeSucceeded ||
      (name === 'bash' && /^exit 0(?:\r?\n|$)/.test(response)))) {
    state.blocked = false;
  }
  if (READ.has(name)) state.inspected = true;
  if (name === 'bash') {
    const cmd = String(args.command || '');
    if (/\b(?:ls|find|cat|sed|rg|grep|git status|git ls-files)\b/.test(cmd)) state.inspected = true;
    if (/\b(?:npm test|pytest|cargo test|go test|make test|npm run build|node --test)\b/.test(cmd)) state.tested = true;
    // The shell adapter emits an explicit exit status. A failed command,
    // missing result or model prose must never count as a successful edit.
    if (WRITE_COMMAND.test(cmd) && !denied && /^exit 0(?:\r?\n|$)/.test(response)) state.changed = true;
  }
  if (name === 'recon_anything') state.reconCalled = true;
  if (name === 'run_tests') state.tested = true;
  if (WRITE.has(name) && !denied && /\b(?:Wrote|Appended|Edited|Patched|Created|Deleted)\b/.test(response.slice(0, 200))) {
    // The --think plan file is scaffolding, not implementation: a turn
    // that only wrote TODO.md and claims the work is done has done no
    // implementation, so it must not count as a change (live 2026-12-02:
    // a --think run wrote only TODO.md, claimed step 1 done, and ended
    // "unverified" instead of failing plainly).
    const target = String(args.path || args.file || '');
    // The named output file is the deliverable even when it is TODO.md:
    // a successful write to that exact path (or its basename, when the
    // prompt gave a bare filename) marks it written. A denied or failed
    // write never reaches here: `denied` is true and the success word
    // above is absent, so outputWritten stays false.
    if (state.outputFile && targetsOutputFile(state.outputFile, target)) state.outputWritten = true;
    if (target.split('/').pop() !== 'TODO.md') {
      state.changed = true;
      state.researchWrites = (state.researchWrites ?? 0) + 1;
    }
  }
  if ((name === 'fetch_url' || name === 'browser') && (name !== 'browser' || ['open','read'].includes(args.action))) {
    const normalized = normalizeUrl(args.url || '');
    if (normalized) state.visitedUrls.add(normalized);
  }
}

export function continuationInstruction(state) {
  if (!state || state.nudges >= 2) return null;
  // Some evidence of work is enough: demand inspection only from a task that
  // has done nothing yet, and a change only from one that only looked.
  if (state.blocked) return null;
  const missing = state.urls.filter(url => !state.visitedUrls.has(url));
  if (missing.length) {
    return 'You have not yet attempted these URL(s): ' + missing.slice(0, 5).join(', ') +
      '. Use fetch_url or browser to inspect them before answering; if access fails, say so and do not invent their contents.';
  }
  if (state.recon && !state.reconCalled) {
    return 'This is a security task against ' + state.reconTarget + '. Do not ask the user where the files are or for a clue: the target is a remote site, not a local project. Call recon_anything with action "start_scan", mode "passive", on the in-scope host (health is status only, never first; built-in plugins run now while the full backend installs from git in the background). web_search for the public bug-bounty scope and read it with fetch_url: a published in-scope program is authorization, and you stay inside it. Ask only when no target is named — and then ask about the target, not about files.';
  }
  // Output-artifact gate, before the existing coding demands. The research
  // cap is checked first: once enough sources are gathered, writing with
  // what is on hand outranks the plain save reminder.
  const researchTurns = state.researchTurns ?? 0;
  const researchWrites = state.researchWrites ?? 0;
  if (researchTurns >= RESEARCH_TURNS_BEFORE_SAVE &&
      ((state.outputFile && !state.outputWritten) || (state.coding && researchWrites === 0))) {
    return 'You have gathered enough sources. Write ' + (state.outputFile || 'the deliverable') +
      ' now with what you have, then summarize. Do not run more searches first.';
  }
  if (state.outputFile && !state.outputWritten) {
    return 'The task asked you to save ' + state.outputFile +
      ' but it does not exist yet. Call write_file for it now (first chunk only if it is long, then append_file the rest chunk by chunk), then summarize. Do not end with only a summary.';
  }
  if (state.coding && !state.inspected && !state.changed) {
    return 'The user requested actual project implementation, not a proposed plan. Inspect the workspace with list_dir/read_file/grep or bash, then implement the necessary files. On text-only models issue a real call, e.g. <tool_call>{"name":"list_dir","args":{"path":"."}}</tool_call> and wait for its result. Do not just say you will inspect. If access is unavailable, report that accurately.';
  }
  if (state.coding && !state.changed) {
    return 'No successful file edits have been observed for this implementation request. Continue with write_file (then append_file chunks for a long file), edit_file, multi_edit or apply_patch as appropriate, then run project checks. On text-only models you must emit a <tool_call> block for the actual edit and wait for the result, not describe a proposed edit. If no change is required, justify that using inspected evidence.';
  }
  return null;
}

export function requestContinuation(state, messages) {
  const note = continuationInstruction(state);
  if (!note) return false;
  state.nudges++;
  messages.push({ role: 'user', content: '[Task completion check] ' + note });
  return true;
}
