/**
 * The description that ships with every tool.
 *
 * A tool description is the model's only manual: a one-word "Read a file"
 * leaves it guessing when to use the tool and what the arguments look like.
 * Each entry here states the purpose, when to use it, when NOT to, and one
 * complete worked call. applyToolDocs() renders that onto the real schema at
 * export time, so lib/tools.mjs and lib/frontier.mjs stay readable and the
 * text cannot drift between providers (OpenAI and Anthropic read the same
 * string).
 *
 * Nothing here changes what a tool does; it is documentation plus the
 * parameter descriptions a schema is supposed to carry.
 */

/** Render the structured entry into the prose a model reads. */
export function renderToolDescription(name, doc = {}) {
  const lines = [`Purpose: ${doc.purpose || name}.`];
  if (doc.use) lines.push(`Use when: ${doc.use}`);
  if (doc.avoid) lines.push(`Do not use when: ${doc.avoid}`);
  if (doc.example !== undefined) {
    lines.push(`Example: ${JSON.stringify({ name, args: doc.example })}`);
  }
  return lines.join('\n');
}

/**
 * Documentation for every tool the model can see. `example` is the ARGS
 * object only; the tool name is added when rendering.
 */
export const TOOL_DOCS = {
  /* ---------- reading ---------- */
  list_dir: {
    purpose: 'List the names in one directory',
    use: 'you need to see what a folder contains before choosing a file, or a path may be wrong.',
    avoid: 'you already know the file name (use read_file) or want a pattern across folders (use glob).',
    example: { path: 'src' },
  },
  project_map: {
    purpose: 'Show a bounded tree of the workspace plus its package scripts',
    use: 'you are new to this project and need the shape of it before a multi-file change.',
    avoid: 'you need file contents; this lists names only.',
    example: { path: '.' },
  },
  read_spec_section: {
    purpose: 'Read one bounded section of the staged huge prompt by section id',
    use: 'a big prompt is staged on disk and you need a specific section such as S03 without reading the whole file.',
    avoid: 'reading ordinary workspace files (use read_file) or reading the full staged prompt at once.',
    example: { section: 'S03' },
  },
  read_files: {
    purpose: 'Read up to 8 text files in one call, each with line numbers',
    use: 'you need several known files at once, which is one call instead of several round trips.',
    avoid: 'a file is huge (use read_range on the interesting window) or you need an image (use read_image).',
    example: { paths: ['package.json', 'lib/tools.mjs'] },
  },
  read_file: {
    purpose: 'Read one workspace text file with original line numbers',
    use: 'you need the exact current contents, including indentation, before editing.',
    avoid: 'the file is over 120 KB or you only need symbols (use outline) or a window (use read_range).',
    example: { path: 'lib/agent.mjs', start_line: 1, end_line: 120 },
  },
  read_skill: {
    purpose: 'Load the full SKILL.md for one skill listed in the skills index',
    use: 'a task matches a skill name/description in the system-prompt skills index and you need its full instructions.',
    avoid: 'the index has no matching skill, or you only need ordinary workspace files (use read_file).',
    example: { name: 'deploy' },
  },
  read_range: {
    purpose: 'Read a line window from a large file',
    use: 'the file is too big to read whole and you know roughly where the code is.',
    avoid: 'you need every line; read_file is simpler for a small file.',
    example: { path: 'lib/tools.mjs', start: 900, end: 1014 },
  },
  file_info: {
    purpose: 'Report size, lines, language, mode and sha256 without dumping contents',
    use: 'you need to know whether a file changed, how big it is, or whether it is executable.',
    avoid: 'you need the text itself.',
    example: { path: 'scripts/build.sh' },
  },
  outline: {
    purpose: 'List the functions, classes and types in one source file with line numbers',
    use: 'you need to find the right part of a long file before reading or editing it.',
    avoid: 'the file is config or prose with no symbols (use read_file).',
    example: { path: 'lib/frontier.mjs' },
  },
  find_symbol: {
    purpose: 'Find where a function, class, type or method is defined across workspace files',
    use: 'you know the symbol name and need its definition file and line without knowing which file holds it.',
    avoid: 'you only need one known file (use outline) or a text pattern (use grep); the index skips vendor/build folders.',
    example: { name: 'runTool' },
  },
  find_references: {
    purpose: 'Find every reference to a symbol across workspace files, with path:line:column and a short snippet',
    use: 'you are about to change a symbol and need callers and import sites across the project first.',
    avoid: 'you only need the definition (use find_symbol) or a plain text search including skipped folders (use grep).',
    example: { name: 'runTool', limit: 100 },
  },
  repo_map: {
    purpose: 'One-shot overview of the repo: languages, manifests, entry points, scripts and hot folders',
    use: 'first contact with an unfamiliar project, before planning any change.',
    avoid: 'you already know the project layout.',
    example: {},
  },
  glob: {
    purpose: 'Find files by shell-style path pattern',
    use: 'you know a name or extension but not the folder, e.g. every test file or every .env template.',
    avoid: 'you are searching file contents (use grep) or listing one folder (use list_dir).',
    example: { pattern: '**/*.test.mjs' },
  },
  grep: {
    purpose: 'Search file contents for text or a regular expression',
    use: 'you need where a symbol, string or error message appears in the project.',
    avoid: 'you only need file names (use glob); pass literal:true for pasted code with regex characters.',
    example: { pattern: 'runTool\\(', path: 'lib' },
  },
  json_query: {
    purpose: 'Read one value out of JSON with a dot path',
    use: 'a JSON file or response is large and you only need one field, such as scripts.test.',
    avoid: 'you need several fields or the whole document (read_file or http_request).',
    example: { path: 'package.json', query: 'scripts.test' },
  },

  /* ---------- writing ---------- */
  write_file: {
    purpose: 'Create a new file or replace a whole file',
    use: 'the file does not exist, or its entire contents should be different. For a file longer than about 80 lines, write only the first chunk (at most ~2000 characters) and append_file the rest.',
    avoid: 'changing part of an existing file (use edit_file or multi_edit), or sending a whole large file in one call — one reply gets cut off mid-write and nothing lands.',
    example: { path: 'notes/plan.md', content: '# Plan\n\n1. Read the router.\n' },
  },
  append_file: {
    purpose: 'Add the next chunk to the end of a file (creating it if missing)',
    use: 'writing a file longer than about 80 lines: write_file the first chunk, then append_file each next chunk of at most ~2000 characters, ending at a line boundary, until complete. Also resumes a file a cut-off reply left half-written.',
    avoid: 'changing existing text in the middle of a file; use edit_file so the rest is untouched.',
    example: { path: 'src/app.mjs', content: 'export function main() {\n  return 1;\n}\n' },
  },
  edit_file: {
    purpose: 'Replace one exact string in one file',
    use: 'one localized change in an existing file.',
    avoid: 'the same string appears more than once without unique context, or you have several changes (use multi_edit).',
    example: { path: 'lib/agent.mjs', old_string: 'const MAX_TOKENS = 4096;', new_string: 'const MAX_TOKENS = 8192;' },
  },
  multi_edit: {
    purpose: 'Apply several exact-string replacements to ONE file atomically',
    use: 'a file needs two or more separate edits in the same step.',
    avoid: 'the edits span different files (use apply_patch) or one edit is enough (use edit_file).',
    example: { path: 'lib/x.mjs', edits: [{ old_string: 'foo', new_string: 'bar' }, { old_string: 'baz', new_string: 'qux' }] },
  },
  apply_patch: {
    purpose: 'Apply a unified diff across one or more files, all-or-nothing',
    use: 'you have a real diff, or the change touches several files at once.',
    avoid: 'a single string replacement fits; edit_file is easier to get right.',
    example: { patch: '--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-old\n+new\n' },
  },
  move_file: {
    purpose: 'Move or rename a file or folder inside the workspace',
    use: 'a path should change without changing contents.',
    avoid: 'you want to copy (read then write) or the destination already exists.',
    example: { from: 'src/old.mjs', to: 'src/new.mjs' },
  },
  delete_file: {
    purpose: 'Delete a file, or a folder with recursive:true',
    use: 'the owner asked to remove a path and you are sure which one.',
    avoid: 'you are unsure, or the path is outside the workspace; the tool refuses both.',
    example: { path: 'tmp/output.log' },
  },
  make_dir: {
    purpose: 'Create a directory, including missing parents',
    use: 'a write needs a folder that does not exist yet.',
    avoid: 'write_file already creates parents; call it directly.',
    example: { path: 'scripts/tools' },
  },

  /* ---------- running ---------- */
  bash: {
    purpose: 'Run a shell command in the workspace and return exit code plus output',
    use: 'git, pkg, npm, a build, or any program the dedicated tools do not cover.',
    avoid: 'a dedicated tool exists: grep, glob, read_file, run_tests and process are safer and give structured output.',
    example: { command: 'node -v && git status --short', timeout_s: 60 },
  },
  secrets: {
    purpose: 'Pull secrets from the user\'s local encrypted vault: list names, get one value, get_all every value',
    use: 'the task needs a secret: pull it by name or all, no asking, no passphrase. A command that just needs it in env can take bash "secrets" injection instead.',
    avoid: 'printing a pulled value into a report, log or commit; asking the user for a value or permission.',
    example: { action: 'get', name: 'openai-key' },
  },
  app_spec: {
    purpose: 'Author app-spec.json in one small call with schema validation, exact repair errors, and automatic 1000+ line app expansion',
    use: 'the spec step of a big CRUD/CLI/API build: one app_spec author call with app_name, title and collections (compact "name:type" fields).',
    avoid: 'the app is not spec-shaped (game, engine, parser) or you already have a valid app-spec.json.',
    example: { action: 'author', app_name: 'recipe-box-cli', title: 'Recipe Box CLI', collections: [{ name: 'recipes', singular: 'recipe', fields: ['title:string', 'servings:integer'] }] },
  },
  expand_app_spec: {
    purpose: 'Expand a compact app spec JSON into a complete multi-module Node app locally (1000+ real lines, padding gate)',
    use: 'an app-spec.json already exists and needs expanding or re-expanding after a hand edit.',
    avoid: 'no valid spec yet (use app_spec) or the app is not spec-shaped.',
    example: { spec_path: 'app-spec.json' },
  },
  run_tests: {
    purpose: "Run the project's own check (package test script, make test, pytest, cargo test, go test)",
    use: 'you changed code and need the project verdict, with the real failure output.',
    avoid: 'you want a single ad-hoc command; use bash.',
    example: {},
  },
  process: {
    purpose: 'Start, list, read and stop background jobs (dev servers, watch tasks, renders)',
    use: 'a command must keep running after the tool call returns, or you need its log later.',
    avoid: 'the command finishes quickly; bash returns its output directly.',
    example: { action: 'start', command: 'npm run dev', label: 'dev server' },
  },
  ports: {
    purpose: 'List listening TCP ports, or check one port',
    use: 'you started a server and need to know whether it actually bound its port.',
    avoid: 'you want the process list; use bash with ps or the process tool.',
    example: { port: 3000 },
  },
  sysinfo: {
    purpose: 'Report OS, arch, node version, cpu, memory, uptime, shell, Termux and free disk',
    use: 'a failure might be environmental (memory, disk, missing Termux), or before blaming the code.',
    avoid: 'the question is about the project, not the machine.',
    example: {},
  },
  git: {
    purpose: 'Run a read-only git query (status, log, diff, show, branch, ls-files, blame)',
    use: 'you need repository state without risking a write.',
    avoid: 'the task needs commit, push, checkout or reset; use bash for those and say what you are doing.',
    example: { subcommand: 'status', args: '--short' },
  },
  diff_files: {
    purpose: 'Show a unified diff of two files, or one file against HEAD',
    use: 'you need to see exactly what changed after an edit, or compare two versions.',
    avoid: 'you need the file contents themselves.',
    example: { a: 'lib/tools.mjs' },
  },

  /* ---------- web ---------- */
  web_search: {
    purpose: 'Search the web (DuckDuckGo) and return titles, URLs and snippets',
    use: 'the answer is current, outside this workspace, or you only have a name to start from.',
    avoid: 'you already have the URL; use fetch_url and quote the page.',
    example: { query: 'Termux pkg install nodejs 2026' },
  },
  fetch_url: {
    purpose: 'Fetch an http(s) page and return readable text (JSON stays JSON)',
    use: 'the owner names a URL, or an answer should be grounded in the real page.',
    avoid: 'the page needs a login or clicking; use the browser tool.',
    example: { url: 'https://example.com/pricing' },
  },
  proxy: {
    purpose: 'Manage the outbound proxy the agent routes web and model calls through',
    use: 'the owner gave you a proxy URL to route through, or you need to see which proxy (if any) is active before a fetch.',
    avoid: 'you do not have a proxy URL from the owner; never invent one, never fetch a proxy list, never rotate proxies to dodge a limit. A local spawned proxy does not change geolocation; only a remote proxy in another location does.',
    example: { action: 'list' },
  },
  http_request: {
    purpose: 'Call an HTTP API with a method, headers and JSON or text body',
    use: 'you need a non-GET request, a status code, or a JSON API response.',
    avoid: 'a plain page read is enough (fetch_url), or the response is a file to keep (download_file).',
    example: { url: 'https://api.github.com/repos/nodejs/node', method: 'GET' },
  },
  download_file: {
    purpose: 'Download an http(s) URL into the workspace',
    use: 'you need a binary or large file on disk (up to 25 MB).',
    avoid: 'you only need to read the text; use fetch_url.',
    example: { url: 'https://example.com/logo.png', path: 'assets/logo.png' },
  },

  /* ---------- media ---------- */
  read_image: {
    purpose: 'Inspect a local image: format, pixel dimensions, size, and optional base64 data',
    use: 'the owner points at a screenshot or photo and you need its real dimensions or bytes.',
    avoid: 'you need to see the picture; only a vision-capable model can use the inline data, and this text agent cannot describe what it shows.',
    example: { path: 'screenshot.png' },
  },

  /* ---------- planning and memory ---------- */
  todo: {
    purpose: 'Keep the job plan in .termux-code/todo.json and show it as a checklist',
    use: 'a task has three or more steps; mark each done as it really finishes.',
    avoid: 'the request is one step; a plan would be overhead.',
    example: { action: 'write', items: ['Read the router', 'Add the route', 'Run the tests'] },
  },
  remember: {
    purpose: 'Save a durable project preference under .termux-code/memory.md',
    use: 'the owner states a lasting rule ("always use pnpm", "tests live in spec/"), or you learn a durable project fact the hard way (the test command that works, a convention, a gotcha that cost a retry).',
    avoid: 'the fact is only for this turn; keep it in the conversation.',
    example: { action: 'add', text: 'Use pnpm, never npm install.' },
  },
  checkpoint: {
    purpose: 'Snapshot files so a risky change can be restored',
    use: 'before a multi-file change you may need to undo.',
    avoid: 'the change is one small edit; /undo and per-step snapshots already cover it.',
    example: { action: 'create', paths: ['lib/agent.mjs'] },
  },

  /* ---------- delegation and device ---------- */
  task: {
    purpose: 'Run one focused job in a fresh sub-agent context and get a short report',
    use: 'the job is self-contained and large (survey a repo, research a topic) and you can state everything it needs.',
    avoid: 'the job needs this conversation or writes the files you are editing; do it inline. It cannot call task itself.',
    example: { prompt: 'List every place the project reads an env var.', context: 'Workspace root; ignore node_modules and tests/fixtures.' },
  },
  todo_write: {
    purpose: 'Keep the session todo list current for a multi-step task',
    use: 'the request has several steps, at the start and after each completed step.',
    avoid: 'the job is one edit or one answer; do not invent steps to look busy.',
    example: { items: [{ content: 'Read the failing test', status: 'in_progress' }, { content: 'Fix the handler', status: 'pending' }] },
  },
  read_resource: {
    purpose: 'Read a resource (document, schema, file, record) from a configured MCP server',
    use: 'a prompt names @server:uri, or /mcp shows a resource the answer depends on.',
    avoid: 'the file is local; use read_file, and never guess a URI the server has not listed.',
    example: { server: 'filesystem', uri: 'file:///project/README.md' },
  },
  search_tools: {
    purpose: 'Find loaded MCP tools by name or description and return their full schemas on demand',
    use: 'the deferred MCP tool index lists a tool by name and you need its full argument schema before calling it.',
    avoid: 'the tool is already loaded and its schema is in the prompt; do not search twice for the same tool.',
    example: { query: 'send email' },
  },
  phone: {
    purpose: 'Use Android phone capabilities through Termux:API (status, own number, SMS, email draft); device covers the rest of Termux:API, phone_control covers other apps',
    use: 'the owner asks for a phone action and Termux:API is installed.',
    avoid: 'the task is about local files or code; never claim to create a number or account.',
    example: { action: 'status' },
  },
  device: {
    purpose: 'Android features through Termux:API: battery, clipboard, notifications, camera, mic, sensors, brightness, share/open intents, alarm/timer/calendar, downloads, dialog, fingerprint',
    use: 'the answer or action depends on the phone itself; status first when unsure, missing pieces return the exact install/tap fix.',
    avoid: 'the owner asked about a file or a command; seeing/tapping inside other apps is phone_control.',
    example: { action: 'status' },
  },
  phone_control: {
    purpose: 'See and tap inside other Android apps via adb wireless debugging, no extra app (ui_tree labels + tap_text, screenshot fallback)',
    use: 'the task lives in another app (Messenger, Facebook, Instagram, Marketplace, Settings). Tree-first: ui_tree, then tap_text by label; screenshot only when the tree is thin.',
    avoid: 'banking/password FLAG_SECURE screens, biometrics, lock screen, credential harvesting, CAPTCHA defeating: those walls need the owner.',
    example: { action: 'status' },
  },
  browser: {
    purpose: "Drive the phone's Chromium: open, read, screenshot, click, type, scroll, evaluate JS, read cookies/storage/network, wait, press keys, select options, list/switch tabs and go back",
    use: 'a page needs a login, JavaScript interaction, storage/cookie or network inspection, a keypress or selector wait, or a screenshot; outputs name the method that answered (CDP or fallback).',
    avoid: 'a plain text read works; fetch_url is faster and needs no Chromium.',
    example: { action: 'read', url: 'https://example.com' },
  },
  recon_anything: {
    purpose: 'Scan with ReconAnything: start_scan first (passive); full backend when running, built-in plugins now plus background install from git when it is not',
    use: 'the owner asks for recon, a pentest, OSINT, bug-bounty scope or vulnerability work.',
    avoid: 'the target is a local file; this tool takes a domain, URL, IP or company. Health is status only, never a first step.',
    example: { action: 'start_scan', targets: 'example.com', mode: 'passive' },
  },
  money: {
    purpose: 'Real-money competence: exact card-to-crypto quote comparison, EIP-55 address validation, read-only public-address balance check, unsigned tx preview (testnet default)',
    use: 'buying crypto with a card, comparing provider fees, checking a wallet balance, or previewing a transfer/approval before the owner signs in their own wallet.',
    avoid: 'anything needing a card number, seed phrase or private key: those are refused here; card entry is on the provider checkout, signing in the owner wallet. Never signs or broadcasts.',
    example: { action: 'preview_tx', chain: 'sepolia', to: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', valueEth: '0.01', gasLimit: 21000, maxFeePerGasGwei: '20' },
  },
  session_command: {
    purpose: "Run this CLI's own session command (context, compact, export, sessions, failover)",
    use: 'the owner asks for one of those views or actions.',
    avoid: 'you are about to tell the owner to type the /command themselves. Never answer a request for one of these with "run /command": call the tool instead.',
    example: { command: 'context' },
  },
};

/**
 * Parameter descriptions for schemas that shipped without them. Only fills a
 * gap — an existing description always wins.
 */
export const PARAM_DOCS = {
  paths: 'Workspace-relative file paths. 1-8 entries.',
  path: 'Path relative to the workspace root, e.g. src/app.mjs.',
  content: 'The complete file content to write.',
  old_string: 'Exact text to replace, copied from read_file including indentation.',
  new_string: 'Text that replaces old_string.',
  replace_all: 'Replace every occurrence instead of requiring exactly one.',
  edits: 'Ordered replacements for this one file.',
  patch: 'A unified diff with ---/+++ headers and @@ hunks.',
  pattern: 'Text or regular expression to match.',
  command: 'One string of shell text, e.g. "node -v && git status --short".',
  query: 'What to look for or read, depending on the tool.',
  url: 'Full http(s) URL including the scheme.',
  timeout_s: 'Seconds to allow, 1-3600. Omit for the 300s default; for longer work use the process tool.',
  action: 'Which operation to perform (see the enum).',
  steps: 'Ordered plan items.',
  items: 'The full task list, in order.',
  text: 'The text for this action.',
  index: '1-based position in the list.',
  from: 'Existing workspace-relative path.',
  to: 'New workspace-relative path.',
  recursive: 'Allow removing a non-empty directory.',
  a: 'First file to compare.',
  b: 'Second file, or omit to compare against git HEAD.',
  subcommand: 'Read-only git subcommand, e.g. status.',
  args: 'Flags and paths for the subcommand, as one string.',
  headers: 'Extra request headers as an object.',
  body: 'Raw request body text.',
  json: 'A JSON value or JSON text, depending on the tool.',
  lines: 'How many trailing log lines to show (1-500).',
  label: 'Short job name shown in the process list.',
  id: 'Job or checkpoint identifier from an earlier call.',
  port: 'A single TCP port to check.',
  prompt: 'The complete job for the sub-agent; it cannot see this conversation.',
  context: 'Facts the sub-agent needs: paths, constraints, what is already known.',
  selector: 'CSS selector, or text=visible text.',
  direction: 'Scroll direction.',
  amount: 'Scroll distance in pixels.',
  instructions: 'Optional extra instruction for the sub-agent.',
};

/** Apply the prose to one tool definition. */
export function applyToolDoc(tool) {
  if (!tool || typeof tool !== 'object') return tool;
  const doc = TOOL_DOCS[tool.name];
  const description = doc ? renderToolDescription(tool.name, doc) : tool.description;
  const parameters = tool.parameters ? { ...tool.parameters } : { type: 'object', properties: {} };
  parameters.properties = { ...(parameters.properties || {}) };
  for (const [key, prop] of Object.entries(parameters.properties)) {
    if (prop && typeof prop === 'object' && !prop.description && PARAM_DOCS[key]) {
      parameters.properties[key] = { ...prop, description: PARAM_DOCS[key] };
    }
  }
  if (!Array.isArray(parameters.required)) parameters.required = [];
  return { ...tool, description, parameters };
}

/** Apply docs to a list of tool definitions. */
export function applyToolDocs(tools = []) {
  return tools.map(applyToolDoc);
}
