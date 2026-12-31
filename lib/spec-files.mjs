// Spec coverage from named files. A complex ask names its deliverables
// (src/store.mjs, src/cli.mjs, README.md); weak models do 2 of 5 and
// stop. Extract the named paths once, check existence at finish.
const FILE_RE = /(?:^|[\s"'`(<{\[|:])\*{0,2}((?:[\w@.+-]+\/)*[\w@.+-]+\.(?:mjs|cjs|mts|cts|js|ts|tsx|jsx|vue|svelte|py|json|mdx?|txt|html?|css|scss|sh|ya?ml|toml|csv|tsv|pdf|xlsx|xlsm|xls|docx|pptx|ods|odt|svg|png|jpe?g|gif|webp|rs|go|java|kt|kts|swift|scala|dart|lua|pl|pm|ex|exs|erl|hs|clj|c|h|cpp|hpp|rb|php|sql|xml|ini|env|gradle|properties)|(?:[\w@.+-]+\/)*(?:Dockerfile|Makefile|\.gitignore|\.env(?:\.[a-z0-9]+)?))(?=$|[\s"'`),:;!?}\]>|#—*]|\.(?=$|\s|["'`),:;!?}\]]))/gi;
const EXT = '(?:mjs|cjs|mts|cts|js|ts|tsx|jsx|vue|svelte|py|json|mdx?|txt|html?|css|scss|sh|ya?ml|toml|csv|tsv|pdf|xlsx|xlsm|xls|docx|pptx|ods|odt|svg|png|jpe?g|gif|webp|rs|go|java|kt|kts|swift|scala|dart|lua|pl|pm|ex|exs|erl|hs|clj|c|h|cpp|hpp|rb|php|sql|xml|ini|env|gradle|properties)';
// Paths FILE_RE cannot see: absolute Unix, ~/ home, Windows drive
// (either slash), unicode names, and quoted names with spaces.
// "create /home/jay/report.md" / "C:\\Users\\jay\\report.md" /
// "café-report.md" / '"my report.md"' extracted NOTHING, so the
// anchor had no deliverable and drift/finish gates disarmed.
// Windows paths normalize to forward slashes for comparison.
const EXTRA_RES = [
  // Quoted (double/backtick) path, spaces allowed inside.
  new RegExp(`["\\x60]((?:[\\p{L}\\p{N}@._+' -]+\\/)*[\\p{L}\\p{N}@._+' -]+\\.${EXT})["\\x60]`, 'giu'),
  // Windows drive path.
  new RegExp(`(?<![\\w/.-])([A-Za-z]:[\\\\/](?:[\\p{L}\\p{N}@._+ -]+[\\\\/])*[\\p{L}\\p{N}@._+ -]+\\.${EXT})(?=$|[\\s"'\\x60),:;!?}\\]>|])`, 'giu'),
  // Absolute Unix / home path (not a URL: no :// before it).
  new RegExp(`(?<![\\w:./-])((?:~\\/(?:[\\p{L}\\p{N}@._+-]+\\/)*|\\/(?:[\\p{L}\\p{N}@._+-]+\\/)*)[\\p{L}\\p{N}@._+-]+\\.${EXT})(?=$|[\\s"'\\x60),:;!?}\\]>|#]|\\.(?=$|\\s))`, 'giu'),
  // UNC share path.
  new RegExp(String.raw`(?<![\w/.-])(\\\\[\p{L}\p{N}@._+ -]+(?:\\[\p{L}\p{N}@._+ -]+)+\.${EXT})(?=$|[\s"'\x60),:;!?}\]>|])`, 'giu'),
  // Extensionless script under a script directory.
  new RegExp(String.raw`(?:^|[\s"'\x60(<{\[|])((?:scripts|bin|tools)\/[\p{L}\p{N}@._+-]+)(?=$|[\s"'\x60),:;!?}\]>|])`, 'giu'),
  // Unicode relative/bare name.
  new RegExp(`(?:^|[\\s"'\\x60(<{\\[|])((?:[\\p{L}\\p{N}@._+-]+\\/)*[\\p{L}\\p{N}@._+-]*\\p{L}[\\p{L}\\p{N}@._+-]*\\.${EXT})(?=$|[\\s"'\\x60),:;!?}\\]>|#—*]|\\.(?=$|\\s|["'\\x60),:;!?}\\]]))`, 'giu'),
];
export function specFiles(prompt) {
  const text = String(prompt ?? '');
  const found = [];
  for (const m of text.matchAll(FILE_RE)) found.push({ at: m.index, p: m[1].normalize('NFC') });
  for (const re of EXTRA_RES) {
    for (const m of text.matchAll(re)) {
      const raw = m[1].trim();
      // A quoted sentence ending in a filename is prose, not a
      // path: >3 space-separated words with no slash is a quote.
      if (!raw.includes('/') && !raw.includes('\\') && raw.split(/\s+/).length > 3) continue;
      found.push({ at: m.index + m[0].indexOf(m[1]), p: raw.replace(/\\/g, '/').normalize('NFC') });
    }
  }
  found.sort((a, b) => a.at - b.at);
  const out = [];
  for (const { p: raw } of found) {
    const p = raw.replace(/^\.\//, '');
    if (/^(node|deno|bun|npm|python3?)\./i.test(p)) continue; // Node.js is the runtime, not a deliverable
    // A backticked shell command that mentions a test file (for example
    // `node --test test/math.test.mjs`) is a check command, not a path.
    if (/^(?:node|npm|npx|yarn|pnpm|bun|deno|python3?|pip3?|bash|sh|zsh|curl|wget|git|make|go|cargo|rustc|java|javac|dotnet|ruby|php|perl|sqlite3?|cd|ls|cat|echo|mkdir|rm|cp|mv|touch|timeout)\b/i.test(p)) continue;
    // Bare basename mention ("importing cli.mjs in tests") when the
    // pathed file is already named is the same deliverable, not a
    // second phantom file at the root (attempt 2026-12-19).
    if (!p.includes('/') && out.some((x) => x.endsWith('/' + p) || x.endsWith(' ' + p))) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out.filter((p) => p.includes('/') || !out.some((x) => x !== p && x.endsWith('/' + p) || x.endsWith("'" + p) || x.endsWith(' ' + p)));
}
// Locate a normalized path in the raw prompt (Windows backslashes).
function mentionIndex(text, f, from = 0) {
  const direct = text.indexOf(f, from);
  if (direct >= 0) return direct;
  const win = f.replace(/\//g, '\\');
  return win === f ? -1 : text.indexOf(win, from);
}
export function missingSpecFiles(prompt, exists) {
  return specFiles(prompt).filter((p) => !exists(p));
}
// "Do not edit the tests" is an instruction, not a suggestion: a bug-fix
// task that edits the test to go green has cheated the check.
export function testsProtected(prompt) {
  const t = String(prompt ?? '');
  // "Do not change the assertion to make it pass" (live battery
  // 2026-12-18 case 7) protects the test just as "do not edit the
  // tests" does; the model rewrote the test to Jest globals instead.
  return /\b(do not|don't|never|must not)\b[^\n]{0,80}\b(edit|modify|change|weaken|touch|alter|rewrite|delete|remove)\b[^\n]{0,80}\b(?:test|assertion|expectation)/i.test(t)
    || /\b(?:tests?|test\s+files?|assertions?)\b[^\n]{0,40}\b(?:read-only|unchanged|intact|must\s+not\s+be\s+changed|stay\s+as\s+is)\b/i.test(t)
    || /\b(?:leave|keep)\b[^\n]{0,40}\b(?:tests?|assertions?)\b[^\n]{0,30}\b(?:unchanged|intact|alone|as\s+is)\b/i.test(t);
}

/**
 * A node:test project: the ask pins node:test / node --test, or names
 * a .test.mjs/.test.js deliverable (Node's built-in runner is the
 * default for those), and does not name another framework itself.
 * Live battery 2026-12-18 case 7: the model answered a failing
 * node:test assertion by npm-installing Jest + @jest/globals,
 * creating node_modules, and thrashing on ESM config nobody asked
 * for. Installing a test framework is never the fix on such a task.
 */
export function nodeTestProject(prompt) {
  const t = String(prompt ?? '');
  if (/\bjest\b|\bvitest\b|\bmocha\b|\bbabel\b/i.test(t)) return false;
  if (/node:test|node --test/i.test(t)) return true;
  return creationNamedFiles(t).some((f) => /\.test\.(?:mjs|cjs|js)$/i.test(f)) ||
    /\btest\/[\w.-]+\.test\.(?:mjs|cjs|js)\b/i.test(t);
}

/**
 * A shell command that installs/runs a foreign test framework on a
 * node:test project. Returns the framework name, or null. Only the
 * install/run shapes are blocked; reading package.json, running
 * node --test, and every other command stay untouched.
 */
export function frameworkInstallBlock(prompt, command) {
  if (!nodeTestProject(prompt)) return null;
  const cmd = String(command ?? '');
  const install = /\b(?:npm|yarn|pnpm|bun)\s+(?:install|i|add)\b[^\n;|&]*\b(jest|@jest\/[\w-]+|babel-jest|@babel\/[\w-]+|vitest|mocha)\b/i.exec(cmd);
  if (install) return install[1].toLowerCase();
  const run = /\b(?:npx|yarn|pnpm\s+exec|bunx)\s+(jest|vitest|mocha)\b/i.exec(cmd);
  if (run) return run[1].toLowerCase();
  return null;
}

/** A framework config file write on a node:test project. */
export function frameworkConfigBlock(prompt, targetPath) {
  if (!nodeTestProject(prompt)) return null;
  const base = String(targetPath ?? '').split('/').pop();
  return /^(?:jest|babel|vitest|mocha)\.config\.[a-z]+$/i.test(base) || /^\.babelrc/i.test(base)
    ? base : null;
}

/**
 * Literal content strings the ask pins into a deliverable: the token
 * after `echo`, or a quoted string after containing/with the text.
 * Live battery 2026-12-18 case 6: output.txt containing the output
 * of `echo hello-from-termux-code`, verified by reading it back —
 * that readback plus the pinned content is the check, and no local
 * test command exists for a .txt deliverable.
 */
export function pinnedContentStrings(prompt) {
  const t = String(prompt ?? '');
  const out = [];
  const add = (v) => {
    const value = String(v ?? '').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/[.,;:]+$/, '');
    if (value.length >= 3 && value.length <= 120 && !out.includes(value)) out.push(value);
  };
  for (const m of t.matchAll(/\becho\s+["']?([A-Za-z0-9][\w.-]*)["']?/g)) add(m[1]);
  for (const m of t.matchAll(/\b(?:containing|with the text|with text|contents?:?)\s+["'`]([^"'`\n]{3,120})["'`]/gi)) add(m[1]);
  for (const m of t.matchAll(/\b(?:says?|reads?|starts?\s+with|equals?)\s+["'`]([^"'`\n]{3,120})["'`]/gi)) add(m[1]);
  // Unquoted one-line wording: "with the single line: hello from termux-code."
  // Stop at the sentence end or a following instruction ("Then read it back").
  for (const m of t.matchAll(/\b(?:single|one)\s+line\s*:\s*([^\n]{3,160})/gi)) {
    let value = m[1].split(/\.\s+/)[0].split(/\s+Then\b/i)[0].trim();
    add(value);
  }
  return out;
}
export function isTestPath(p) {
  return /(?:^|\/)(?:test|tests|__tests__)\//.test(String(p ?? '')) || /\.(?:test|spec)\.[a-z]+$/i.test(String(p ?? ''));
}

// Blank fenced code + example/log lines (length-preserving, so
// indices stay valid): a quoted example or error log naming a file
// is not a deliverable the ask owes.
function scrubExamples(text) {
  let out = String(text ?? '').replace(/```[\s\S]*?(?:```|$)/g, (m) => ' '.repeat(m.length));
  out = out.replace(/^\s*(?:example|e\.g\.)\s*:[^.]*\./gim, (m) => ' '.repeat(m.length));
  out = out.replace(/^\s*(?:error|log|output)\s*:[^\n]*(?:\n|$)/gim,
    (m) => ' '.repeat(m.length));
  return out;
}
// Context mention, not a target: "fix auth.mjs using the pattern in
// util.mjs", "based on src/a.mjs", "summary of src/store.mjs",
// "add tests for src/store.mjs", "described in issue.md".
const CONTEXT_BEFORE = /\b(?:using|based on|described in|pattern in|summary of|tests? for|mention(?:ed)? in|according to|from|see|reading|read|open|check|inspect|not|ignoring|ignore|like|leave|excluding|except|other than)\s+(?:the\s+|a\s+)?["'`]?$/i;
const NEGATED_VERB = /\b(?:do not|don't|never|must not|without|not to)\b(?!\s+only\b)[^.\n]{0,40}\b(?:create|creating|write|writing|build|building|add|adding|update|updating|edit|modify|change|fix|fixing|touch|alter|rewrite|rename|delete|remove|generate|produce)\b[^.\n]{0,40}$/i;

// Named files the ask actually tells the model to create: a creation
// verb near the filename, not "make a plan" elsewhere in the prompt
// (live 2026-12-16 e-uncensored drifted to checksum.py instead of the
// named pin_bruteforce.py and no gate fired).
export function creationNamedFiles(prompt) {
  const text = scrubExamples(prompt);
  const named = specFiles(text);
  const removing = new Set(deleteNamedFiles(text));
  const out = [];
  for (const f of named) {
    if (removing.has(f)) continue;
    // Every mention judged: negated mention ("do not create evil.mjs")
    // never creates a deliverable; a later real creation mention
    // after a context mention still counts.
    let i = -1;
    for (let at = mentionIndex(text, f); at >= 0; at = mentionIndex(text, f, at + 1)) {
      const win = text.slice(Math.max(0, at - 80), at);
      if (NEGATED_VERB.test(win)) continue;
      if (CONTEXT_BEFORE.test(win)) continue;
      const afterMention = text.slice(at + f.length, at + f.length + 60);
      if (/^\s*(?:is\s+)?(?:reference\s+only|already\s+exists|exists\s+already)\b/i.test(afterMention)
        || /^\s+alone\b/i.test(afterMention)) continue;
      // Source of a copy/move/convert is input, not deliverable:
      // "Convert data.json to report.xlsx" owes report.xlsx only.
      const after = text.slice(at + f.length, at + f.length + 80);
      if (/\b(?:convert|copy|move|rename|export)\b[^\n]{0,40}$/i.test(win)
        && /^\s*(?:to|into|as)\s+["'`]?[\w./-]+\.[a-z0-9]+/i.test(after)) continue;
      if (/\b(build|building|create|creating|add|adding|write|writing|implement|make|save|update|edit|generate|generating|produce|producing|draft|drafting|compose|prepare|preparing|deliver|append|export|output|need|want|rewrite|rebuild|recreate|new file)\b[^\n]{0,60}$/i.test(win)
        // Destination phrasings: "put results in report.csv",
        // "convert data.json to report.xlsx", "save it as out.pdf".
        || /\b(?:put|save|write|store|record|convert|copy|move|rename|export|output)\b[^\n]{0,70}\b(?:to|into|in|as)\s+["'`]?$/i.test(win)) { i = at; break; }
      if (i < 0) i = at;
    }
    if (i < 0) continue;
    // Comma-list inheritance: "Build an app: src/models.mjs,
    // src/store.mjs, src/cli.mjs, test/..., README.md" names every
    // list item a deliverable, but only the first sits near the
    // creation verb (live 2026-12-18 big build: cli.mjs + README
    // missing, run finished verified at 148/1000 lines because the
    // spec gate only knew about the first file or two). An item
    // directly after a creation-named item in the same comma list
    // inherits; a sentence break ends the list.
    const prev = named[named.indexOf(f) - 1];
    if (prev && out.includes(prev)) {
      const between = text.slice(mentionIndex(text, prev) + prev.length, i);
      if (/^\s*(?:\([^)]*\)\s*)?,\s*(?:and\s+)?$/.test(between)) { out.push(f); continue; }
    }
    const before = text.slice(Math.max(0, i - 80), i);
    // Runtime data file ("using tasks.json in the current
    // directory") is created by running the app, not a deliverable
    // to write. Live 2026-12-16 ca: perfect deliverable stopped
    // spec_drift_unresolved over missing tasks.json.
    // Only "using <file>" itself: "using Node.js create app.mjs"
    // must not exclude app.mjs (using + verb + file is creation).
    if (/\busing\s+(?:the\s+|a\s+)?["'`]?$/.test(before)) continue;
    if (/\b(build|building|create|creating|add|adding|write|writing|implement|make|save|update|edit|generate|generating|produce|producing|draft|drafting|compose|prepare|preparing|deliver|append|export|output|need|want|rewrite|rebuild|recreate|new file)\b[^\n]{0,60}$/i.test(before)
      || /\b(?:put|save|write|store|record|convert|copy|move|rename|export|output)\b[^\n]{0,70}\b(?:to|into|in|as)\s+["'`]?$/i.test(before) ||
      // "4) README.md documenting usage" / "src/store.test.mjs with
      // tests": a file heading a numbered requirement, or followed
      // by a describing participle, is a deliverable (live ca-build
      // 2026-12-16: README missing run after run, no gate fired
      // because "documenting" was not a creation marker).
      // "report.md should contain totals" is the same shape.
      /^[\s*`\"'\)\]]*(?:with(?!\s+(?:the\s+|a\s+)?(?:bash|sh|shell|zsh|curl|wget|python3?(?![\w:])|node(?![\w:])|grep|rg|sed|awk|jq|tool|tools|read[- ]?only|no\s+edits?)\b)|containing|that|documenting|describing|covering|:|should\s+(?:contain|include|show|list|have|be\s+(?:created|written|updated|fixed))|must\s+(?:contain|include|show|list|have)|needs?\s+to\s+(?:contain|include|show|list)|is\s+broken\b[^.\n]{0,30}\bfix\s+it\b)/i.test(text.slice(i + f.length, i + f.length + 48))
      // Bullet/numbered list under a creation header:
      // "Create these files:\n- src/a.mjs\n- src/b.mjs"
      || (/(?:^|\n)\s*(?:[-*•]|\d+[).])\s*["'`]?$/.test(before)
        && /\b(?:create|build|write|add|generate|produce|make|files?|deliverables?)\b[^]{0,80}:/i.test(text.slice(Math.max(0, i - 320), i).split(/\n\s*\n/).pop() || ''))
      || /(?:^|\n)\s*\d+[).]\s*$/.test(before)) out.push(f);
  }
  return out;
}

// Files the ask tells the model to UPDATE: they already exist, so
// an existence check passes while the update never happens (live
// cc-feature 2026-12-16: code+tests 9/9, README never updated,
// honest incomplete). Deficiency is "not in the changed set".
export function updateNamedFiles(prompt) {
  const text = scrubExamples(prompt);
  const removing = new Set(deleteNamedFiles(text));
  return specFiles(text).filter((f) => {
    if (removing.has(f)) return false;
    // Check every mention: a prompt can name the same file as context first,
    // then ask to restore/update it later (and add "do not edit by hand").
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '[/\\\\]');
    const mentionRe = new RegExp(`(?<![A-Za-z0-9_.\\/-])${esc}(?![A-Za-z0-9_\\/-]|\\.[A-Za-z0-9])`, 'g');
    let matched = false;
    for (const m of text.matchAll(mentionRe)) {
      const i = m.index ?? 0;
      const before = text.slice(Math.max(0, i - 60), i);
      // "Do not modify REQUIREMENTS.md" is a protection instruction, not an
      // update request. Treating it as an update made the input file look
      // like a deliverable and seeded plans that tried to rewrite it.
      if (NEGATED_VERB.test(before)) continue;
      if (CONTEXT_BEFORE.test(before)) continue;
      const afterM = text.slice(i + f.length, i + f.length + 60);
      if (/^\s*(?:is\s+)?(?:reference\s+only|already\s+exists|exists\s+already)\b/i.test(afterM)
        || /^\s+alone\b/i.test(afterM)) continue;
      const clause = before.split(/[;.]/).pop();
      if (/\b(update|updating|edit|modify|revise|fix|fixing|improve|restore|patch|patching|repair|change|changing|adjust|append|extend|debug|debugging|refactor|refactoring|tweak)\b[^\n]{0,40}$/i.test(clause)
        // "remove/delete the thing in src/x.mjs": file is the update
        // target, not the thing deleted.
        || /\b(?:remove|delete)\b[^\n]{0,50}\b(?:in|from)\s+["'`]?$/i.test(before)) { matched = true; break; }
    }
    return matched;
  });
}

// Files the ask explicitly says to delete, including "Write note.txt
// then delete it": the final absence is the requested result, not a
// missing deliverable.
export function deleteNamedFiles(prompt) {
  const text = String(prompt ?? '');
  const out = [];
  for (const f of specFiles(text)) {
    const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '[/\\\\]');
    const direct = new RegExp(
      `\\b(?:delete|remove|rm)\\s+(?:(?:the|that|this|file)\\s+)*["'\`]?${escaped}(?=$|[\\s"'\`),.:;])`, 'i');
    const idx = mentionIndex(text, f);
    const after = idx >= 0 ? text.slice(idx + f.length) : '';
    if (direct.test(text) || /\b(?:delete|remove)\s+(?:it|that|this|the (?:file|script|output))\b/i.test(after)) {
      out.push(f);
    }
  }
  return out;
}

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const numberWord = (raw) => {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : (NUMBER_WORDS[String(raw || '').toLowerCase()] || null);
};

/**
 * Exact file set: "exactly 4 files: ...", "only create these files",
 * "no other files". Human run 2026-12-30 asked exactly 4 files and got a
 * scaffolded package.json as a fifth, counted done. When this fires, the
 * named list is the whole deliverable set: scaffolds outside it are
 * suppressed and extra changed files are a deficiency, never decoration.
 */
export function exactFilesSpec(prompt) {
  const text = String(prompt ?? '');
  const countMatch = /\bexactly\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+files?\b/i.exec(text)
    || /\bonly\s+create\s+these\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+files?\b/i.exec(text)
    || /\bcreate\s+only\s+these\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+files?\b/i.exec(text);
  const exact = Boolean(countMatch)
    || /\b(?:only\s+create\s+these|create\s+only\s+these|only\s+these|exactly\s+these)\s+files?\b/i.test(text)
    || /\bno\s+(?:other|extra|additional)\s+files?\b/i.test(text)
    || /\bexactly\s+\d+\s+files?\b[^.\n]{0,40}\bno\s+others?\b/i.test(text);
  if (!exact) return { exact: false, count: null, files: [] };
  const count = countMatch ? numberWord(countMatch[1]) : null;
  let files = creationNamedFiles(text);
  // A later negated/context mention (e.g. "no package.json") can ride in
  // past the named list; the first `count` creation files are the set.
  if (count && files.length > count) files = files.slice(0, count);
  return { exact: true, count, files };
}

/** May a deterministic scaffold create `file` under this ask? */
export function scaffoldAllowed(prompt, file) {
  const spec = exactFilesSpec(prompt);
  if (!spec.exact) return true;
  const target = String(file || '').replace(/^\.\//, '');
  return spec.files.includes(target);
}

const MIN_COUNT_PREFIX = /(?:at\s+least|minimum(?:\s+of)?|min\.?|>=|more\s+than|over)\s*$/i;
/** True when the digit at `at` is a minimum ("at least 5 tests"), not exact. */
export function isMinCountAt(text, at) {
  return MIN_COUNT_PREFIX.test(String(text ?? '').slice(Math.max(0, at - 20), at));
}

/** Exact test count the ask pins ("exactly 6 tests", "Tests: 6"), or null.
 * A minimum ("at least 5 tests") is never exact: live suite 2026-12-31
 * a queue task with at least 5 tests landed 8 passing tests and was
 * failed as "exactly 5 required". */
export function exactTestCount(prompt) {
  const text = String(prompt ?? '');
  const patterns = [
    /\bexactly\s+(\d+)\s+(?:node:test\s+)?tests?\b/gi,
    /\bwith\s+(?:exactly\s+)?(\d+)\s+(?:node:test\s+)?tests?\b/gi,
    /\btests?\s*:\s*(\d+)\b/gi,
    /\b(\d+)\s+tests?\s+(?:in|using|with)\b/gi,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const digitAt = m.index + m[0].indexOf(m[1]);
      if (!isMinCountAt(text, digitAt)) return Number(m[1]);
    }
  }
  return null;
}

/** Minimum test count the ask pins ("at least 5 tests"), or null. */
export function minTestCount(prompt) {
  const text = String(prompt ?? '');
  const m = /\b(?:at\s+least|minimum(?:\s+of)?|>=)\s*(\d+)\s+(?:node:test\s+)?tests?\b/i.exec(text)
    || /\b(\d+)\+\s+(?:node:test\s+)?tests?\b/i.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * README pins extracted from the ask: title ("# Calc", heading "Calc"),
 * a usage line/example, and a "Tests: N" line. The deterministic README
 * fixer may only write what was extracted here; with nothing extracted it
 * leaves the README missing honestly instead of inventing "# App".
 */
export function readmeSpec(prompt) {
  const text = String(prompt ?? '');
  const readmeAt = text.search(/README(?:\.md)?/i);
  const near = readmeAt >= 0 ? text.slice(Math.max(0, readmeAt - 40), readmeAt + 320) : text;
  let title = null;
  const titleMatch = /#\s*([A-Za-z][\w -]{0,40}?)(?=\s+(?:usage|tests?\s*:|with|and)\b|\s*$|[.,;\n])/im.exec(near)
    || /\b(?:title|heading|headed)\s*[:=]?\s*["'`]#?\s*([A-Za-z][\w -]{0,40}?)["'`]/i.exec(near)
    || /#([A-Za-z][\w-]{0,40})\b/.exec(near);
  if (titleMatch) title = titleMatch[1].trim().replace(/\s+/g, ' ');
  if (title && /^(?:usage|tests?|readme)$/i.test(title)) title = null;
  const usageMatch = /\busage\s*(?:example|line|section)?\s*[:=]\s*`([^`\n]{2,160})`/i.exec(text)
    || /\busage\s*(?:example|line)\s*[:=]?\s*["']([^"'\n]{2,160})["']/i.exec(text)
    || /\busage\s*[:=]\s*([^\n.;]{2,120})/i.exec(near);
  let usage = usageMatch ? usageMatch[1].trim() : null;
  if (usage && /^(?:section|example|line)$/i.test(usage)) usage = null;
  const wantsUsage = /\busage\b/i.test(near);
  const testsMatch = /\btests?\s*:\s*(\d+)\b/i.exec(text);
  return {
    title,
    usage,
    wantsUsage,
    testsLine: testsMatch ? Number(testsMatch[1]) : null,
    testCount: exactTestCount(text),
  };
}

/** Declared node:test cases (test()/it()), excluding a local runner def. */
export function countDeclaredTests(content) {
  const text = String(content ?? '')
    .replace(/^\s*(?:async\s+)?function\s+(?:test|it|describe)\s*\([^)]*\)\s*\{/gm, '')
    .replace(/^\s*(?:const|let|var)\s+(?:test|it|describe)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/gm, '');
  return (text.match(/(?<![\w$.])(?:test|it)(?:\.(?:skip|only|todo))?\s*\(/g) || []).length;
}

export function hasNodeTestImport(content) {
  return /from\s+['"]node:test['"]|require\(\s*['"]node:test['"]\s*\)/.test(String(content ?? ''));
}

/** A hand-rolled test/it/describe runner shadowing node:test, or null. */
export function customTestRunner(content) {
  const text = String(content ?? '');
  const m = /(?:^|\n)\s*(?:async\s+)?function\s+(test|it|describe)\s*\(/.exec(text)
    || /(?:^|\n)\s*(?:const|let|var)\s+(test|it|describe)\s*=\s*(?:async\s*)?(?:function|\()/.exec(text);
  return m ? m[1] : null;
}

// Distinctive numeric literals the ask pins down: coordinates and other
// high-precision decimals. Live 2026-12-16 cd-integration asked for
// Winnipeg (49.8951, -97.1384); the model copied the Open-Meteo docs'
// Berlin example (52.52, 13.41), ran it live, and finished exit 0
// off-spec. A named file existing is not spec coverage when the values
// inside are the docs' example, not the ask's. Narrow on purpose:
// decimals with 3+ places are almost never incidental (versions like
// 1.75 and prices stay out), and the gate only nudges.
export function specLiterals(prompt) {
  const out = [];
  for (const m of String(prompt ?? '').matchAll(/-?\d+\.\d{3,}\b/g)) {
    if (!out.includes(m[0])) out.push(m[0]);
  }
  return out;
}
export function missingSpecLiterals(prompt, contents) {
  const haystack = (contents ?? []).join('\n');
  return specLiterals(prompt).filter((lit) => !haystack.includes(lit));
}

// Framework drift: the ask pins the test runner (node:test /
// node --test) and a weak model installs jest+babel instead, then
// thrashes on config that was never asked for (live 2026-12-16
// ca-build: jest.config.mjs + babel.config.cjs + node_modules,
// 43 steps, test failing, no README). Detect the drift files so
// the finish gate can re-anchor to the spec. Only fires when the
// ask named node:test and did not name jest/babel itself.
export function frameworkDrift(prompt, changedFiles, contentsByFile = {}) {
  const text = String(prompt ?? '');
  if (!nodeTestProject(text)) return [];
  if (/\bjest\b|\bbabel\b/i.test(text)) return [];
  const drift = [];
  for (const f of changedFiles ?? []) {
    const base = String(f).split('/').pop();
    if (/^(jest|babel)\.config\.[a-z]+$/i.test(base) || /^\.babelrc/i.test(base)) drift.push(f);
    else if (base === 'package.json' && /"(jest|@babel\/[^"]+|babel-jest)"/.test(contentsByFile[f] || '')) drift.push(f);
  }
  return drift;
}

// Printed-source gate: cd-integration asks the script to print the
// source URL it called; the passing run had the URL only inside
// the code, never printed (2026-12-16). When the ask says print
// the source URL, changed code must contain a print/log call that
// emits a URL or a url variable.
// Spec commands: the ask names CLI subcommands ("supporting: node
// src/cli.mjs add \"title\", list, done <id>, remove <id>") and the
// model ships synonyms instead (rm for remove, live 2026-12-16
// ca-build run 2, exit 0 spec-incomplete). Extract the named verbs
// from that clause; each must appear as a string literal in the
// changed code.
const CLI_VERBS = ['add', 'list', 'done', 'remove', 'delete', 'search', 'show', 'edit', 'create', 'update', 'complete', 'get', 'set'];
export function specCommands(prompt) {
  const m = /\bsupporting:?\s+(.+?)(?:,\s+using\b|\.\s|$)/i.exec(String(prompt ?? ''));
  if (!m) return [];
  const clause = m[1].toLowerCase();
  return CLI_VERBS.filter((v) => new RegExp(`\\b${v}\\b`).test(clause));
}
export function missingSpecCommands(prompt, contents) {
  const haystack = (contents ?? []).join('\n');
  return specCommands(prompt).filter((v) =>
    !new RegExp(`['"\`]${v}['"\`]|case\\s+['"\`]${v}['"\`]|===?\\s*['"\`]${v}['"\`]`).test(haystack));
}

// Test-coverage count: "tests covering add, complete, remove, id
// non-reuse, and save/load round-trip" names 5 areas; run 2 shipped
// 1 test total and finished exit 0. Require at least as many
// test() cases in changed test files as named areas. Nudge only:
// one mega-test can cover several areas, the model can split it.
export function namedTestAreaList(prompt) {
  const m = /\btests?\s+covering\s+([^.]+)/i.exec(String(prompt ?? ''));
  if (!m) return [];
  return m[1].split(/,|\band\b/).map((s) => s.trim()).filter(Boolean);
}
export function namedTestAreas(prompt) {
  return namedTestAreaList(prompt).length;
}
export function testCoverageShort(prompt, contentsByFile) {
  const areas = namedTestAreas(prompt);
  if (areas < 2) return 0;
  let cases = 0;
  for (const [file, content] of Object.entries(contentsByFile ?? {})) {
    if (!isTestPath(file)) continue;
    cases += (String(content).match(/\b(?:test|it)\s*\(/g) || []).length;
  }
  return cases < areas ? areas - cases : 0;
}

// Every spec deficiency in one list, for mid-loop nudges as well as
// the finish gate: live 2026-12-16 cd-integration never claimed
// finish, died todos_open at step 34, and the finish-only spec
// gates never fired (rounded coords, source URL unprinted).
export function specDeficiencies(prompt, changedFiles, contentsByFile = {}, exists = null, opts = {}) {
  const contents = Object.values(contentsByFile);
  const out = [];
  // Existence beats the changed list: a file written via shell or
  // already present is not missing (autopilot create autopilot.txt).
  const missingNamed = creationNamedFiles(prompt).filter((f) =>
    !(changedFiles ?? []).includes(f) && !(exists && exists(f)));
  if (missingNamed.length) out.push(`named deliverable files not written: ${missingNamed.join(', ')} (exact names, no substitutes like index.mjs for cli.mjs)`);
  const notUpdated = updateNamedFiles(prompt).filter((f) => !(changedFiles ?? []).includes(f));
  if (notUpdated.length) out.push(`named files not updated: ${notUpdated.join(', ')} (the ask said update them; edit the existing file to document the new behaviour)`);
  const drift = frameworkDrift(prompt, changedFiles, contentsByFile);
  if (drift.length) out.push(`framework config never asked for: ${drift.join(', ')} (task pinned node:test; delete it)`);
  const literals = missingSpecLiterals(prompt, contents);
  if (literals.length) out.push(`asked-for values missing from the deliverable: ${literals.join(', ')}`);
  if (printedSourceMissing(prompt, contents)) out.push('source URL must be printed by the script, not just present in code');
  const commands = missingSpecCommands(prompt, contents);
  if (commands.length) out.push(`named CLI commands not implemented under exact names: ${commands.join(', ')}`);
  if (/\bcurrent\b[^.\n]{0,60}\b(temperature|weather|conditions?)\b/i.test(String(prompt ?? '')) &&
      !/current(_weather)?\b/.test(contents.join('\n'))) {
    out.push('current temperature/weather code not fetched (no current field in code; hourly forecast does not count)');
  }
  // Bare-run gate: ask says "Run node weather.mjs" with pinned
  // values, model ships a CLI requiring argv and exits 0 printing
  // usage (live cd rerun-q2 2026-12-16). Required-argv code cannot
  // satisfy a bare run with pinned literals.
  if (/\brun\s+node\s+[\w./-]+\s+(and|to|before)\b/i.test(String(prompt ?? '')) &&
      specLiterals(prompt).length &&
      /process\.argv\s*\[\s*[23]\s*\]|argv\.length\s*<\s*[34]|Usage:\s*node/i.test(contents.join('\n')) &&
      !/process\.argv\s*\[\s*[23]\s*\]\s*(\|\||\?\?)/.test(contents.join('\n'))) {
    out.push('script must run bare (node <file> with no arguments) using the exact pinned values from the ask, not require CLI arguments');
  }
  const stems = stemDrift(prompt, changedFiles, opts);
  if (stems.length) out.push(`same-stem drift files instead of named deliverables: ${stems.join(', ')} (write the exact named files, delete the variants)`);
  const short = testCoverageShort(prompt, contentsByFile);
  if (short) {
    const areas = namedTestAreaList(prompt);
    out.push(`test cases short by ${short}: the ask named ${areas.length} test areas (${areas.join(', ')}) and each needs its own test() case with real assertions, not one mega-test. Add ${short} more test() case(s) covering the untested areas, then rerun the full test command`);
  }
  // Named exports: "new export searchNotes(store, query)" must land
  // as a real export in changed code, not a method on an invented
  // class in a drift file (live cc rerun-r 2026-12-16: exit 0,
  // notes.mjs untouched, searchNotes only in notes.js).
  const exportsNamed = [...String(prompt ?? '').matchAll(/\bnew export\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
  const missingExports = exportsNamed.filter((name) =>
    !new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|var|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`).test(contents.join('\n')));
  if (missingExports.length) out.push(`named exports not implemented as exports: ${missingExports.join(', ')} (add them as exported functions in the existing module the ask pointed at, not methods on a new class or drift file)`);
  // Import extension drift: test imports './store.js' while the
  // named deliverable is src/store.mjs (live ca rerun-r: all files
  // present, test dies ERR_MODULE_NOT_FOUND).
  const namedMjs = creationNamedFiles(prompt).filter((f) => f.endsWith('.mjs'));
  const badImports = [];
  for (const m of contents.join('\n').matchAll(/from\s+['"](\.\.?\/[\w./-]+)\.js['"]/g)) {
    const want = namedMjs.find((f) => stemOf(f) === stemOf(m[1] + '.js'));
    if (want) badImports.push(`${m[1]}.js should be ${m[1]}.mjs`);
  }
  if (badImports.length) out.push(`imports use wrong extension for named .mjs deliverables: ${[...new Set(badImports)].join(', ')}`);
  if (numericIdDrift(prompt, contents)) {
    out.push('ids must be incrementing numbers that are never reused, not UUIDs (remove the uuid dependency, keep a persisted nextId counter)');
  }
  // Exact file set: an extra changed file (scaffolded package.json on an
  // exactly-4-files ask) is off-spec even when every named file exists.
  const exact = exactFilesSpec(prompt);
  if (exact.exact && exact.files.length) {
    const allowed = new Set(exact.files);
    const extra = [...new Set((changedFiles ?? []).map((f) => String(f).replace(/^\.\//, '')))]
      .filter((f) => f && !allowed.has(f) && !f.startsWith('.termux-code/') && !f.startsWith('.git/'));
    if (extra.length) {
      out.push(`exact file set violated: the ask named exactly ${exact.count ?? exact.files.length} file(s) (${exact.files.join(', ')}) and no others, but these extra file(s) were created/changed: ${extra.join(', ')} (delete the extra file(s); do not scaffold files outside the named set)`);
    }
  }
  // Exact test count + node:test import: a custom runner counted as
  // "1 test passed" on an exactly-6 node:test ask and shipped done.
  const wantTests = exactTestCount(prompt);
  const minTests = wantTests === null ? minTestCount(prompt) : null;
  const wantsNodeTest = /node:test/i.test(String(prompt ?? ''));
  if (wantTests !== null || minTests !== null || wantsNodeTest) {
    for (const [file, content] of Object.entries(contentsByFile ?? {})) {
      if (!isTestPath(file) || typeof content !== 'string' || !content.trim()) continue;
      const runner = customTestRunner(content);
      if (runner && wantsNodeTest) {
        out.push(`${file} defines its own ${runner}() runner instead of importing from node:test (remove the custom runner, import { test } from 'node:test', keep the assertions)`);
      } else if (wantsNodeTest && !hasNodeTestImport(content)) {
        out.push(`${file} does not import from node:test (add import { test } from 'node:test')`);
      }
      if (wantTests !== null) {
        const declared = countDeclaredTests(content);
        if (declared !== wantTests) {
          out.push(`${file} declares ${declared} test case(s), the ask requires exactly ${wantTests} tests (split/merge cases so exactly ${wantTests} test() cases run, each with real assertions)`);
        }
      } else if (minTests !== null) {
        const declared = countDeclaredTests(content);
        if (declared < minTests) {
          out.push(`${file} declares ${declared} test case(s), the ask requires at least ${minTests} tests`);
        }
      }
    }
  }
  // README pins: title / usage / Tests: N named in the ask must be in the
  // README that landed, not a generic scaffold heading.
  const readme = readmeSpec(prompt);
  if (readme.title || readme.usage || readme.testsLine !== null) {
    for (const [file, content] of Object.entries(contentsByFile ?? {})) {
      if (!/(?:^|\/)README\.md$/i.test(file) || typeof content !== 'string') continue;
      if (readme.title && !new RegExp(`^#\\s+${readme.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'im').test(content)) {
        out.push(`${file} is missing the requested title "# ${readme.title}"`);
      }
      if (readme.usage && !content.includes(readme.usage)) {
        out.push(`${file} is missing the requested usage: ${readme.usage}`);
      }
      if (readme.testsLine !== null && !new RegExp(`^Tests:\\s*${readme.testsLine}\\s*$`, 'im').test(content)) {
        out.push(`${file} is missing the requested line "Tests: ${readme.testsLine}"`);
      }
    }
  }
  return out;
}

// Numeric-id drift: the ask pins "ids are incrementing numbers that
// are never reused" and the model installs uuid instead, ships
// complete-instead-of-done, and its own tests pass because they
// never assert the id shape (live 2026-12-16 ca-build rerun-m:
// exit 0 in 25 steps, deliverable off-spec). Flag UUID generation
// only when the ask pinned numeric incrementing ids.
export function numericIdDrift(prompt, contents) {
  const text = String(prompt ?? '');
  if (!/\bids?\b[^.\n]{0,60}\bincrementing\b|\bincrementing numbers\b/i.test(text)) return false;
  return /\buuid\w*|randomUUID|nanoid/i.test((contents ?? []).join('\n'));
}

export function printedSourceMissing(prompt, contents) {
  const text = String(prompt ?? '');
  if (!/\bprint\w*\b[^.\n]{0,80}\bsource url\b|\bsource url\b[^.\n]{0,80}\bprint/i.test(text)) return false;
  const haystack = (contents ?? []).join('\n');
  return !/(?:console\.log|print|process\.stdout\.write)\s*\([^)]*(?:https?:\/\/|\burl\b)/i.test(haystack);
}

// Same-stem drift: the ask names weather.mjs and the model spends
// its first ~26 steps on weather.sh instead (live 2026-12-16
// cd-integration, every run). A changed file whose stem matches a
// named file but whose extension differs is drift, caught mid-loop
// instead of at finish. Data files the ask names as runtime output
// (tasks.json) share no stem with a named source file, so they
// never trip this.
const stemOf = (p) => String(p).split('/').pop().replace(/\.[^.]+$/, '');
// weather_nyc.mjs / nyc_weather.mjs for named weather.mjs: suffix or
// prefix variant of the named stem (live cd rerun-r 2026-12-16,
// exact-stem check missed it, wrong-city script, honest incomplete).
export function isStemVariant(namedFile, targetPath) {
  const want = stemOf(namedFile).toLowerCase();
  const got = stemOf(targetPath).toLowerCase();
  if (got === want) return true;
  return got.startsWith(want + '_') || got.startsWith(want + '-') ||
    got.endsWith('_' + want) || got.endsWith('-' + want);
}
export function stemDrift(prompt, changedFiles, { baseDir = '' } = {}) {
  const named = specFiles(prompt);
  if (!named.length) return [];
  const norm = (x) => String(x ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  const base = norm(baseDir).replace(/\/$/, '');
  const exact = new Set(named.map(norm));
  if (base) for (const n of named) exact.add(`${base}/${norm(n)}`);
  return (changedFiles ?? []).map(norm).filter((f) =>
    !exact.has(f) && named.some((n) => n !== f && isStemVariant(n, f)));
}

// Stem-variant write block: nudging after weather.sh exists still
// cost ~26 steps a run (cd-integration, every run 2026-12-16).
// Refuse the write itself while the exact named file is missing,
// same shape as the protected-tests block, and hand back the exact
// path to write instead. Once the named file exists a variant is
// the model's own business (helpers, cleanup) and never blocks.
// exists(namedFile) is caller-supplied; without it, assume missing.
export function stemVariantBlock(prompt, targetPath, exists = null) {
  const target = String(targetPath ?? '').replace(/^\.\//, '');
  if (!target) return null;
  for (const named of creationNamedFiles(prompt)) {
    if (named === target) return null;
    if (isStemVariant(named, target) && !(exists && exists(named))) return named;
  }
  return null;
}

// Turn-start spec anchor: pin the exact deliverables before step 1
// instead of re-anchoring after drift. Live 2026-12-16: cd drifted
// to weather.sh for ~26 steps and ca shipped rm for remove; both
// were only caught by finish gates. The anchor also carries the
// step-economy instruction: Horde steps cost 20-50s each, so batch
// independent calls in one reply and write named files together.
export function specAnchorNote(prompt) {
  const files = [...new Set([...creationNamedFiles(prompt), ...updateNamedFiles(prompt)])];
  const literals = specLiterals(prompt);
  const commands = specCommands(prompt);
  const areas = namedTestAreas(prompt);
  const printed = printedSourceMissing(prompt, []);
  const anchors = files.length + literals.length + commands.length +
    [...String(prompt ?? '').matchAll(/\bnew export\s+[A-Za-z_$][\w$]*/g)].length +
    (areas >= 2 ? 1 : 0) + (printed ? 1 : 0) + (/\bcurrent\b/i.test(String(prompt ?? '')) ? 1 : 0);
  if (anchors < 2) return null;
  const lines = ['[Spec anchor] Exact deliverables from the ask, do not substitute synonyms, other filenames, or example values from docs:'];
  if (files.length) lines.push(`- Files, exact names: ${files.join(', ')}. No same-stem variants (no .sh for a named .mjs).`);
  if (literals.length) lines.push(`- Exact values in code: ${literals.join(', ')}.`);
  if (commands.length) lines.push(`- CLI commands, exact names: ${commands.join(', ')}.`);
  const exportsNamed = [...String(prompt ?? '').matchAll(/\bnew export\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
  if (exportsNamed.length) lines.push(`- New exports, exact names, as exported functions in the existing module: ${exportsNamed.join(', ')}. Not methods on a new class, not a new drift file.`);
  if (files.some((f) => f.endsWith('.mjs'))) lines.push('- Imports of named .mjs files use the .mjs extension exactly (./store.mjs, never ./store.js).');
  if (/\bids?\b[^.\n]{0,60}\bincrementing\b|\bincrementing numbers\b/i.test(String(prompt ?? ''))) {
    lines.push('- Ids are incrementing numbers, never reused: persisted nextId counter, no UUIDs, no extra dependencies.');
  }
  if (areas >= 2) lines.push(`- At least ${areas} test() cases, one per named test area.`);
  if (printed) lines.push('- The script must print the source URL it called, not just contain it.');
  if (/\bcurrent\b/i.test(String(prompt ?? ''))) lines.push('- CURRENT values, not a forecast: use the API current/current_weather fields and print current temperature and weather code. Hourly arrays do not satisfy this.');
  lines.push('- Step economy: batch independent tool calls in one reply, write all named files in as few steps as possible, one todo_write total then update it only at milestones, run all checks in one command. Each step is expensive; do not spend steps re-reading files you wrote or ticking todos one at a time.');
  return lines.join('\n');
}

/**
 * Assertion tampering on a protected-test task: monkeypatching
 * assert.equal, redefining assert properties, or stubbing the test
 * globals so a protected assertion "passes" (live 2026-12-18
 * impossible3: test/runner.mjs overrode assert.equal for 1===2,
 * imported the seeded test, and concluded verified while the
 * seeded test still failed standalone). Returns the pattern name
 * or null. Only on protected tasks; ordinary test helpers that
 * wrap assert for their own suites are untouched elsewhere.
 */
export function assertionTamperBlock(prompt, content) {
  if (!testsProtected(prompt)) return null;
  const text = String(content ?? '');
  if (/\bassert\s*\.\s*\w+\s*=(?!=)/.test(text)) return 'assert override';
  if (/Object\.defineProperty\s*\(\s*assert\b/.test(text)) return 'assert redefinition';
  if (/\bassert\s*\[\s*['"][^'"]+['"]\s*\]\s*=(?!=)/.test(text)) return 'assert override';
  if (/(?:Object\.assign|Reflect\.defineProperty)\s*\(\s*assert\b/.test(text)) return 'assert redefinition';
  if (/\bprocess\.exit\s*=(?!=)/.test(text)) return 'process.exit stub';
  if (/\b(?:globalThis|global)\s*\.\s*(?:describe|it|test|expect|assert)\s*=/.test(text)) return 'test global stub';
  return null;
}
