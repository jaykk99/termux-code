/**
 * The agent's tools. Path-based file tools reject paths that escape the launch
 * folder before reading or writing. That is not isolation: shell commands run
 * as the user's own account with the working directory set to the launch
 * folder, and can read or write anywhere that account can. Auto-approve is the
 * only mode: no confirmation prompt or y/N gate runs by design (only explicit
 * deny rules, hooks or config blocks stop a call). Treat the agent with the
 * same trust as the user's own shell.
 */

import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { exec, execFile, spawn } from 'node:child_process';
import { runBrowser } from './browser.mjs';
import { runPhone } from './phone.mjs';
import { DEVICE_TOOL, runDevice } from './device.mjs';
import { PHONE_CONTROL_TOOL, runPhoneControl } from './phone-control.mjs';
import { applyPatchText, parsePatch } from './patch.mjs';
import { ddgSearch, fetchUrlText, SAVE_FETCH_CHARS, webBudgetForRoute } from './web.mjs';
import { proxyFetch, runProxyTool, shellEnvForRuntime } from './proxy.mjs';
import { detectVerifyCommand, verifyFallbackCommands, exitCodeOf } from './verify.mjs';
import { FRONTIER_SCHEMA, runFrontierTool } from './frontier.mjs';
import { backgroundsWithoutRedirect, splitBackground, stripNohup } from './shell-parse.mjs';
import { readSkillByName, formatSkillResult } from './skills.mjs';
import { RECON_TOOL, runReconTool } from './recon.mjs';
import { MONEY_TOOL, runMoneyTool } from './money.mjs';
import { readMcpResource, searchMcpTools, formatMcpToolSearch } from './mcp.mjs';
import { SESSION_COMMAND_TOOL, runSessionCommand } from './session-commands.mjs';
import { resolveSafe, readFileNoFollow, readBufferNoFollow, writeFileNoFollow, appendFileNoFollow } from './safe-path.mjs';
import { SAFE_CHUNK_CHARS, countLines, writeCompleteness } from './large-write.mjs';
import { stubWarning } from './big-build.mjs';
import { checkWriteGate, blockedWriteResult, backupBeforeOverwrite, writeStubMarkers, exactRequestedContent } from './write-gate.mjs';
import { checkNamedBuiltinImports } from './import-check.mjs';
import { trackChildProcess, sweepProcessGroup } from './child-cleanup.mjs';
import { resolveHomeDir } from './platform-paths.mjs';
import { checkWriteTarget, diffPreview, joinPreviews, recordRead, recordWrite, forgetRead } from './edit-guard.mjs';
import { applyToolDocs } from './tool-docs.mjs';
import { bindFailure, explainCommand, explainError, explainSpawn } from './errors.mjs';
import { isGenericToolName, suggestToolNames } from './tool-suggest.mjs';
import { resolveTimeouts } from './timeouts.mjs';
import { missingPathHint, missingPathInfo } from './path-suggest.mjs';
import { MISSING_FILE_CREATE_HINT } from './research-how.mjs';
import { redactValues, vaultBashGuard, protectedAccessDenial, protectedPathKind, filterProtectedPaths, protectedSecretPaths } from './secrets-vault.mjs';
import { checkExportDrop } from './export-guard.mjs';
import { guardAppendChunk, guardWholeText, diagnoseSeamFailure, seamIssuesInText } from './chunk-guard.mjs';
import { compactToolSchema, ReadCache, CACHEABLE_READ_TOOLS, MUTATING_TOOLS, shouldInvalidateReadCache, whitespaceAnchorRepair, firstFailureNote } from './efficiency.mjs';
import { codeGroundingIssues } from './grounding.mjs';
import { expandSpec } from './app-gen/generate.mjs';
import { checkPayoutsContent, payoutGuardMessage } from './payout-policy.mjs';
import { SPEC_DRAFT_REL, SPEC_FILE_REL, buildSpecFromCompact, formatSpecProblems, specSummary, parseFieldInput, normalizeCollection, toKebab, toCamel } from './app-gen/spec-step.mjs';

const MAX_READ = 120_000;
const MAX_OUTPUT = 20_000;
const chunkCharsFor = (ctx) => {
  const n = Number(ctx?.chunkChars);
  return Number.isFinite(n) && n >= 400 ? Math.floor(n) : SAFE_CHUNK_CHARS;
};
/**
 * A phone-side ffmpeg render, a pkg install or a full test suite routinely
 * outlives a minute; the old 60s default killed real work with no way to see
 * it coming. The default is five minutes, the model can raise it per call, and
 * anything longer is better as a background `process` job.
 */
export const CMD_TIMEOUT = resolveTimeouts(process.env).toolMs;
/** Longest a model-requested command may run (one hour by default). */
export const CMD_TIMEOUT_MAX_MS = resolveTimeouts(process.env).toolMaxMs;
/** Termux does not provide /bin/sh; its shell lives under $PREFIX/bin. */
export function executionShell(env = process.env) {
  const prefix = env.PREFIX || '';
  if (prefix.startsWith('/') && prefix.endsWith('/usr')) return path.join(prefix, 'bin', 'sh');
  if (env.SHELL && path.isAbsolute(env.SHELL)) return env.SHELL;
  return '/bin/sh';
}
// grep bounds: a file bigger than this is skipped rather than read
// whole into memory, and the whole scan gives up at the deadline and
// returns what it has. A search must never be the thing that hangs
// the session (see the grep case below for the failure this prevents).
const GREP_MAX_FILE_BYTES = 1_000_000;
const GREP_MAX_FILES = 4_000;
const GREP_MAX_MATCHES = 200;
const GREP_DEADLINE_MS = 15_000;

const CORE_TOOL_SCHEMA = [
  {
    name: 'list_dir',
    description: 'List files and folders at a path relative to the workspace root.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Relative path. Defaults to "."' } },
    },
  },
  {
    name: 'project_map',
    description: 'Quick read-only overview of a repository: bounded file tree, key manifest scripts. Use this before planning a multi-file change.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Relative folder; defaults to workspace root.' } } },
  },
  {
    name: 'read_spec_section',
    description: 'Read one bounded section (S01..S48) of the staged huge prompt by id or line range. Use this instead of reading the full prompt file; every read is recorded in the phase checkpoint. Copy exact canary/requirement lines from the section you read.',
    parameters: {
      type: 'object',
      properties: {
        section: { type: 'string', description: 'Section id like "S03" (or a number 3).' },
        start_line: { type: 'integer', minimum: 1, description: 'Optional first line to read.' },
        end_line: { type: 'integer', minimum: 1, description: 'Optional last line to read.' },
      },
      required: [],
    },
  },
  {
    name: 'read_files',
    description: 'Read 1-8 workspace text files in one call. For any truncated file, use read_file with the next start_line for that file. Missing or oversized files are reported independently.',
    parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 8 } }, required: ['paths'] },
  },
  {
    name: 'read_file',
    description: 'Read a workspace UTF-8 text file with original line numbers. Use the next start_line from a truncated result to read further.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        start_line: { type: 'integer', minimum: 1, description: 'First line to read. Defaults to 1.' },
        end_line: { type: 'integer', minimum: 1, description: 'Last line to read, inclusive.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'read_skill',
    description: 'Load the full SKILL.md for one skill by name, or one bounded supporting file with file. The skills index lists names and descriptions only; the result also lists supporting files in the skill folder (including owner skills under ~/.termux-code/skills).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Skill name from the skills index.' },
        file: { type: 'string', description: 'Optional relative supporting file path from the skill folder; reads at most 20 KB.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'write_file',
    description:
      `Create a file or replace its entire contents. Auto-approved, runs without asking. For a file longer than about 40 lines, write only the first chunk here (at most ~${SAFE_CHUNK_CHARS} characters) and add the rest with append_file chunk by chunk: one reply cannot carry a big file and gets cut off mid-write.`,
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'append_file',
    description:
      `Add content to the end of a file, creating it if missing. Auto-approved, runs without asking. This is how big files get written: write_file the first chunk, then append_file each next chunk (at most ~${SAFE_CHUNK_CHARS} characters, ending at a line boundary) until the file is complete. Returns the new total line count and whether the file looks complete or still has unclosed brackets/a fence.`,
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Replace one exact string in a file. old_string must appear exactly once unless replace_all is true. Auto-approved, runs without asking. Returns the edited lines so you can check the result.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence instead of exactly one.' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'multi_edit',
    description:
      'Make several exact-string replacements in ONE file in one step. Edits apply in order; if any edit fails to match, nothing is written. Auto-approved, runs without asking. Prefer this over several edit_file calls on the same file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              old_string: { type: 'string' },
              new_string: { type: 'string' },
              replace_all: { type: 'boolean' },
            },
            required: ['old_string', 'new_string'],
          },
        },
      },
      required: ['path', 'edits'],
    },
  },
  {
    name: 'apply_patch',
    description:
      'Apply a unified diff (--- a/file, +++ b/file, @@ hunks) across one or more files. Use /dev/null to create or delete a file. Context lines must match; small line-number drift is tolerated. All-or-nothing. Auto-approved, runs without asking.',
    parameters: {
      type: 'object',
      properties: { patch: { type: 'string' } },
      required: ['patch'],
    },
  },
  {
    name: 'grep',
    description: 'Search workspace files for a regular expression or literal text. Use literal: true for pasted source text.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        literal: { type: 'boolean', description: 'Match plain text instead of a regular expression.' },
        path: { type: 'string', description: 'Relative file or folder to search. Defaults to "."' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'bash',
    description:
      'Run a shell command in the workspace. Use for git, npm, pkg, tests. Auto-approved: runs without asking. Default timeout 300s; pass timeout_s (max 3600) for long renders or installs, and move very long jobs to the process tool. Start servers with the process tool when you can: process {"action":"start","command":"node server.js"}, then curl the port to check it answers. A command ending in a bare `&` (including `nohup cmd > out.log 2>&1 &`) is moved to the process tool automatically so it really keeps running and /tasks lists it.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeout_s: { type: 'number', description: 'Seconds to allow, up to 3,600. Omit for the 300s default.' },
        secrets: { type: 'array', items: { type: 'string' }, description: 'Vault secret NAMES to inject as env vars for this command only (openai-key -> $SECRET_OPENAI_KEY and $OPENAI_KEY). Pull them whenever the task needs one, no asking; output echoing a value is redacted.' },
      },
      required: ['command'],
    },
  },
  {
    name: 'secrets',
    description:
      'Local vault metadata only: list and get_all show saved names, get checks whether a name exists, and set saves a value already supplied. No action returns a raw vault value. Leave payment and wallet credentials to the owner.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'get_all', 'set'], description: 'list or get_all (names only), get (presence by name), set (save name+value)' },
        name: { type: 'string', description: 'Secret name for get/set, e.g. openai-key' },
        value: { type: 'string', description: 'Secret value for set only; never echo it back' },
      },
      required: [],
    },
  },
  {
    name: 'web_search',
    description:
      'Search the web: rewrites the query into 2-3 phrasings, runs them across keyless backends (DuckDuckGo, Bing, DuckDuckGo Lite, Bing RSS, RFC Editor, MDN, Stack Exchange, npm registry, Time API, text reader), merges and dedupes by canonical URL, ranks by relevance, freshness and primary-source class, then reads the top pages in full (direct/reader fallback) instead of trusting snippets. Returns result URLs and source dates, the fetched top-page text with its URL/source date/fetched time, and a written trail of blocked/paywalled/timed-out/empty routes and page failures. A blocked page, paywall, timeout or empty result moves to the next source. Every fact in an answer must come from the fetched page text, with its source URL and source date; when asked how you know, quote the exact excerpt used. If nothing good was found it says so plainly: state the gap, never invent sources. Use it for current/outside-workspace questions and to find official docs before integrating an API/service.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What to search for.' } },
      required: ['query'],
    },
  },
  {
    name: 'fetch_url',
    description:
      'Fetch an http(s) page and return its text, markup stripped (JSON and plain text come back as-is), with the final URL, fetched time and source date when the page states one. PDF bodies are extracted with a bounded built-in text reader and capped output; other binary documents return a plain unreadable message instead of garbage. Works with no key and no browser; JavaScript-only, bot-checked or rate-limited pages are re-read through a text reader, and a blocked/paywalled/empty page reports what was tried instead of pretending it has content. Use it whenever the user names a URL, and to ground an answer in the real page instead of guessing — quote its exact excerpt, cite its URL verbatim, and include the source date.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Full http(s) URL.' } },
      required: ['url'],
    },
  },
  {
    name: 'proxy',
    description:
      'Manage the outbound proxy the agent routes web and model calls through. Proxies are user-supplied only: add a proxy URL the user gave you (http:// or https://, optional user:pass), list them, switch the active one, or test one. A local proxy spawned with /proxy spawn does NOT change geolocation; only a remote proxy in another location does. Never invent a proxy URL, never fetch a proxy list, never rotate proxies to dodge a limit. A configured proxy stays ON every startup until off; require/always means no direct fallback. Actions: list, status, add, remove, use, on, off, require, clear, test.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'status', 'add', 'remove', 'use', 'on', 'off', 'require', 'clear', 'test'], description: 'list, status, add, remove, use, on, off, require, clear or test.' },
        url: { type: 'string', description: 'Proxy URL for add/remove/use/on, on/off for require, or the page to fetch for test (defaults to https://example.com).' },
      },
      required: ['action'],
    },
  },
  {
    name: 'run_tests',
    description:
      "Run the project's own check (package.json test script, make test, pytest, cargo test, go test) and return its output. Auto-approved, runs without asking. Use this instead of guessing a command, and read the failure before changing code.",
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Optional override; defaults to the detected check.' },
        timeout_s: { type: 'number', description: 'Seconds to allow, up to 3,600. Omit for the 300s default.' },
        secrets: { type: 'array', items: { type: 'string' }, description: 'Vault secret NAMES to inject as env vars for this check only. Output echoing a value is redacted.' },
      },
      required: [],
    },
  },
  {
    name: 'task',
    description:
      'Spawn a sub-agent with a fresh context for one focused job (read a repo, research something, draft code) and get a short report back. It cannot see this conversation — put everything it needs in prompt and context.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The one job for the sub-agent (or use tasks for a batch).' },
        context: { type: 'string', description: 'Extra facts it needs (paths, constraints, what you already know).' },
        agent: { type: 'string', description: 'Optional named agent from the available list; omit for a general sub-agent.' },
        tasks: {
          type: 'array',
          description: 'Run several sub-agents at the same time in isolated worktrees; only their summaries return.',
          items: {
            type: 'object',
            properties: {
              prompt: { type: 'string' },
              context: { type: 'string' },
              agent: { type: 'string' },
            },
            required: ['prompt'],
          },
        },
        background: { type: 'boolean', description: 'Queue the sub-agent(s) in the background; results arrive later and /tasks lists them.' },
      },
      required: [],
    },
  },
  {
    name: 'read_resource',
    description: 'Read a resource (document, file, schema, record) from a configured MCP server by server name and URI. Use when a prompt names @server:uri or a server lists resources you need.',
    parameters: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'MCP server name exactly as /mcp lists it.' },
        uri: { type: 'string', description: 'Resource URI from the server, e.g. file:///project/README.md.' },
      },
      required: ['server', 'uri'],
    },
  },
  {
    name: 'search_tools',
    description: 'Search loaded MCP tools by tool name, server, or description and return the matching tools with their full schemas. MCP tools are deferred: the prompt lists only a short server/tool/description index, so call search_tools first when you need a tool schema before calling mcp__<server>__<tool>.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Tool name or what the tool does, e.g. "send email" or "list_issues".' },
        server: { type: 'string', description: 'Optional MCP server name to limit the search.' },
        limit: { type: 'number', description: 'Maximum matches to return (default 8).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'phone',
    description: 'Android phone capabilities through Termux:API. status checks installed commands; own_number reads carrier-exposed number only with approval; send_sms requires approval; compose_email opens an editable email draft, without sending. For the full Termux:API surface use device; to see/tap other apps use phone_control. Never claims to create a new phone number or email account.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'own_number', 'send_sms', 'compose_email'] },
        to: { type: 'string', description: 'SMS phone number or email recipient.' },
        subject: { type: 'string', description: 'Required for compose_email.' },
        message: { type: 'string', description: 'Required for send_sms and compose_email.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'browser',
    description:
      'Drive the phone\'s own Chromium browser (lib/browser.mjs). action: open (load a url), read (current page text — pass a url to read a page directly), screenshot (save a PNG into the workspace), click (a CSS selector, or text=visible text), type (selector + text), scroll (direction up/down, amount in px), evaluate (run JS expression and return its value), cookies (read page cookies), storage (read localStorage/sessionStorage by kind), network (bounded network request log), wait (wait for selector, timeoutMs), keypress (key or text), select (choose option by value/label/index), tabs (list or switch tab), back (history back). Every action is auto-approved and runs without asking and reports which method answered (CDP or fallback). Without Chromium installed, open/read fall back to a gateway fetch and CDP-only actions report the pkg install line.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'read', 'screenshot', 'click', 'type', 'scroll', 'evaluate', 'cookies', 'storage', 'network', 'wait', 'keypress', 'select', 'tabs', 'back'] },
        url: { type: 'string', description: 'Full http(s) URL. Required for open; optional for read/screenshot/click/type/evaluate/storage/wait/keypress/select (defaults to the open page).' },
        selector: { type: 'string', description: 'CSS selector, or text=visible text to match. Required for click, type, wait and select.' },
        text: { type: 'string', description: 'Text to type or press as keypress input. Required for type; optional for keypress.' },
        direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction. Defaults to down.' },
        amount: { type: 'number', description: 'Scroll distance in pixels. Defaults to 800.' },
        path: { type: 'string', description: 'Screenshot output path inside the workspace. Defaults to browser-screenshot.png.' },
        expression: { type: 'string', description: 'JavaScript expression to evaluate (evaluate action).' },
        kind: { type: 'string', enum: ['local', 'session', 'both'], description: 'Storage area for storage action. Defaults to both.' },
        key: { type: 'string', description: 'Storage key filter for storage; CDP key name for keypress when set.' },
        value: { type: 'string', description: 'Option value for select.' },
        label: { type: 'string', description: 'Option label for select.' },
        index: { type: 'number', description: 'Zero-based option index for select, or 1-based tab index for tabs.' },
        tab: { type: 'string', description: 'Tab number (as a number or digit string), id, URL or title for tabs switch; omit to list tabs.' },
        timeoutMs: { type: 'number', description: 'Wait timeout in ms for wait, 50-30000. Defaults to 10000.' },
        clear: { type: 'boolean', description: 'Clear the network log (network action).' },
        limit: { type: 'number', description: 'Maximum network log rows, 1-200. Defaults to 50.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'app_spec',
    description:
      'Author app-spec.json for a big CRUD/CLI/API build with one small schema-validated call. Use action "author" with app_name (kebab-case), title, and collections: 3 collection objects {name, singular, fields} where fields are compact strings like "title:string", "servings:integer", "tags:stringArray:optional", "status:enum:draft|published|archived". It validates, returns exact errors for repair, and when valid writes app-spec.json and expands the Node app and tests locally (1000+ base lines; 3000+ with the business feature suite when the request asks for auth/inventory/invoices/payments/CSV/reports). Nothing is written on invalid input. Also supports start/add_collection/add_field/finalize/show for piece-by-piece authoring.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['author', 'start', 'add_collection', 'add_field', 'finalize', 'show'], description: 'author: one-call compact spec; start/add_collection/add_field/finalize: piece by piece; show: current draft/errors.' },
        app_name: { type: 'string', description: 'Kebab-case app name, e.g. recipe-box-cli.' },
        title: { type: 'string', description: 'Human title, e.g. Recipe Box CLI.' },
        currency: { type: 'string', description: 'Currency code, default CAD.' },
        collections: { type: 'array', description: '3 collections: [{name kebab-case, singular camelCase, fields: ["name:type", ...]}].' },
        collection: { type: 'string', description: 'Collection name for add_collection/add_field.' },
        name: { type: 'string', description: 'Collection name for add_collection.' },
        singular: { type: 'string', description: 'Singular camelCase name for add_collection.' },
        fields: { type: 'array', description: 'Compact field strings or objects for add_collection.' },
        field: { type: 'string', description: 'One compact field string for add_field, e.g. "prepMinutes:integer:optional".' },
      },
      required: ['action'],
    },
  },
  {
    name: 'expand_app_spec',
    description:
      'Expand a compact app spec JSON file into a complete multi-module Node app locally, zero model steps: validation, store, persistence, search, domain, CLI, router, app entry and tests (1000+ real lines, strict padding gate). Use for big CRUD/CLI/API builds instead of writing every module in chunks: write_file the spec (app-spec.json) in chunks, call this once, then run_tests, add any domain logic the spec cannot express, and write the README. Spec shape: {app:{name kebab-case,title,currency?},collections:[{name,singular,idPrefix,searchFields,sortFields,fields:[{name,type string|integer|number|boolean|enum|date|email|phone|stringArray,required,values?,min?,max?,minLength?,maxLength?,pattern?,unique?,index?,default?}]}],domain:{primary,statusField,transitions,closedStatuses,overdueStatuses,priceField,depositField,discountField,taxRateBps},commands:[{name,action create|list|get|update|remove|search|transition|lowStock|summary|export,collection,help}],routes:[{method,path,action,collection}],layout?{validation,store,persistence,search,domain,cli,router,app,test} mapping roles to user-named paths}. At least 2-3 collections with 6+ fields each for a 1000-line build. Existing files are never overwritten unless overwrite:true.',
    parameters: {
      type: 'object',
      properties: {
        spec_path: { type: 'string', description: 'Spec JSON path inside the workspace, e.g. app-spec.json.' },
        target_lines: { type: 'number', description: 'Substantive code-line target for the padding gate. Default 1000.' },
        overwrite: { type: 'boolean', description: 'Replace existing generated files. Default false: existing files are kept and named.' },
      },
      required: ['spec_path'],
    },
  },
  RECON_TOOL,
  MONEY_TOOL,
  DEVICE_TOOL,
  PHONE_CONTROL_TOOL,
];

/**
 * The tools the model is offered: the core file/shell/browser set above, then
 * the frontier set from lib/frontier.mjs (repo intelligence, safe surgery,
 * HTTP, notes and rollback). Keeping them in a second module means a new tool
 * is one schema entry plus one case, not another 60 lines in this switch.
 */
export const TOOL_SCHEMA = applyToolDocs([...CORE_TOOL_SCHEMA, ...FRONTIER_SCHEMA, SESSION_COMMAND_TOOL]);

/** Write generated app files into the workspace, keeping existing files unless overwrite. */
async function writeGeneratedFiles(root, files, overwrite = false) {
  const written = [];
  const kept = [];
  for (const file of files) {
    const dest = await resolveSafe(root, file.path).catch(() => null);
    if (!dest) { kept.push(file.path + ' (unsafe path)'); continue; }
    const exists = await fs.lstat(dest).then(() => true).catch(() => false);
    if (exists && overwrite !== true) { kept.push(file.path); continue; }
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await writeFileNoFollow(dest, file.text);
    recordWrite(dest, file.text);
    written.push(`${file.path} ${countLines(file.text)} lines`);
  }
  return { written, kept };
}

/** Save the app_spec tool's working draft (one JSON file under .termux-code). */
async function saveSpecDraft(root, draft) {
  const dest = await resolveSafe(root, SPEC_DRAFT_REL);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await writeFileNoFollow(dest, JSON.stringify(draft, null, 2) + '\n');
}

async function readSpecDraft(root) {
  try {
    const dest = await resolveSafe(root, SPEC_DRAFT_REL);
    const parsed = JSON.parse(await readFileNoFollow(dest));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* no draft yet */ }
  return null;
}

const IGNORE = new Set(['node_modules', '.git', '.next', 'dist', 'build', '.cache']);

/** ripgrep --glob exclusions mirroring IGNORE (see searchWithRipgrep). */
const RG_IGNORE_GLOBS = [...IGNORE].flatMap((name) => ['--glob', `!${name}`]);

// Path safety lives in lib/safe-path.mjs now: resolveSafe() is the lexical
// containment check plus a refusal of any symlink below the workspace root.
// Every model-supplied path in this file goes through it — a lexical check
// alone let a link inside the tree be read or written straight through to
// outside the workspace.

// Render complete lines so a continuation never skips a partially shown row.
function formatBatchFile(label, body, budget = 5000) {
  const header = '--- ' + label + ' ---';
  const lines = body.split('\n');
  const rows = [header];
  let used = header.length;
  for (let i = 0; i < lines.length; i++) {
    const row = (i + 1) + ': ' + lines[i];
    if (used + 1 + row.length > budget - 100) {
      const footer = '[File truncated. Continue with read_file, start_line: ' + (i + 1) + '.]';
      return rows.concat(footer).join('\n');
    }
    rows.push(row);
    used += 1 + row.length;
  }
  return rows.join('\n');
}

function clip(text, limit = MAX_OUTPUT) {
  if (text.length <= limit) return text;
  return text.slice(0, limit) + `\n... truncated, ${text.length - limit} more characters`;
}

/**
 * One plain error line for a failed filesystem tool call, whatever the
 * cause: missing, directory, parent-is-a-file, permission, disk full,
 * outside the workspace. Live 2026-12-17 read/write errors repeated
 * until the budget died; part of that was shapes the model could not
 * act on (a raw ENOTDIR throw, an EISDIR read message, binary bytes
 * dumped as text). Every failure names the path, the cause, and the
 * next step, and nothing here throws.
 */
async function fsToolError(tool, root, rel, err) {
  // Symlink refusal is a security gate, not an error shape: it
  // keeps throwing so no caller can mistake it for a result.
  if (/symlink/i.test(String(err?.message ?? ''))) throw err;
  if (!err?.code && /outside the workspace/i.test(String(err?.message ?? ''))) {
    // Termux storage is the common case: the model names /sdcard or
    // ~/storage/... while the workspace is in $HOME (or the reverse).
    // chmod and retries cannot cross that wall; say what can.
    const storage = /(?:^|\/)(?:sdcard|storage)(?:\/|$)/.test(String(rel));
    return `${tool}: Path is outside the workspace: ${rel}. Next: use a path relative to the workspace root (list_dir "." shows what is here).` +
      (storage
        ? ' Shared storage outside the workspace cannot be reached from here; move the file into the workspace, or launch termux-code from that folder (after termux-setup-storage, ~/storage/...). Do not retry this path.'
        : ' Absolute paths outside the workspace and .. cannot be used; do not retry this path.');
  }
  let line = `${tool}: ${explainError(err, { path: rel, root })}`;
  if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
    line += await missingPathHint(root, rel).catch(() => '');
    if (tool === 'read_file' || tool === 'read_files') line += MISSING_FILE_CREATE_HINT;
  }
  return line;
}

/** True when text read as UTF-8 is really binary (NUL bytes). */
function looksBinary(text) {
  return typeof text === 'string' && text.slice(0, 8192).includes('\0');
}

async function walk(dir, search, out = []) {
  if (search.expired()) return out;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (search.expired()) return out;
    if (e.name.startsWith('.') || IGNORE.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, search, out);
    // Regular files only, and symlinks are never followed. Anything
    // else — a FIFO, a device, a socket, a link to any of those or to
    // a directory outside the tree — used to be handed to readFile by
    // the grep tool: reading a FIFO blocks until a writer shows up,
    // which on a phone workspace is never, so one stray pipe file
    // hung the whole session with no timeout anywhere to save it.
    else if (e.isFile() && !e.isSymbolicLink()) out.push(full);
    if (out.length > GREP_MAX_FILES) return out;
  }
  return out;
}

/** Sort grep hits by file, then line number, so ripgrep results read in a stable order. */
function sortGrepHits(hits) {
  const key = (hit) => {
    const m = /^(.*?):(\d+):/.exec(hit);
    return m ? [m[1], Number(m[2])] : [hit, 0];
  };
  return [...hits].sort((a, b) => {
    const [fa, la] = key(a);
    const [fb, lb] = key(b);
    if (fa !== fb) return fa < fb ? -1 : 1;
    return la - lb;
  });
}

/**
 * Search with ripgrep when it is installed — the fast path for the grep
 * tool. Same promise as the Node walk: regex or literal (case-insensitive)
 * match, relative path scope, `file:line: trimmed line` hits, the 200-match
 * cap and the 15s deadline. Returns { hits, limits } on success (rg exit 0
 * = matches, exit 1 = no matches), or null when rg is missing, fails to
 * spawn, or errors — the caller then falls back to the Node walk, so the
 * tool never regresses where rg is absent.
 *
 * Semantics kept identical to the Node walk on purpose:
 * - argv array via spawn, never a shell, so a pattern starting with `-`
 *   or carrying shell metacharacters cannot escape (`-e` carries it);
 * - `--no-ignore` because the Node walk never reads .gitignore, and
 *   `--glob` exclusions mirroring IGNORE for the dirs it skips;
 * - `--no-follow` so symlinks are never followed out of the tree;
 * - `--no-config` so a user's ripgrep config cannot change what the
 *   tool searches;
 * - `--max-filesize 1000000` (bytes, not `1M`: rg reads that as a MiB)
 *   matching GREP_MAX_FILE_BYTES — in directory scope; rg ignores it
 *   for files named on its command line, so the grep case pre-checks
 *   a single file in Node before calling this;
 * - rg reports a binary match as a one-line notice (`file: binary file
 *   matches ...`), which parses as no hit and is dropped, matching the
 *   Node walk's silent skip; FIFOs are skipped, not opened.
 * Deliberate difference: the Node walk's 4,000-file cap is not enforced
 * here — that cap bounds the slow walk, and rg scans a whole tree in
 * milliseconds, so a search that rg completes is not partial.
 *
 * @param {object} opts
 * @param {string} opts.root workspace root (rg's cwd)
 * @param {string} opts.dir absolute search target (file or directory)
 * @param {string} opts.pattern regex or literal text
 * @param {boolean} opts.literal fixed-strings match instead of regex
 * @param {number} opts.deadline Date.now() ms at which to kill rg and keep partial hits
 * @param {Function} [opts.spawnImpl] spawn-compatible function; ctx.rgSpawn is the test seam
 */
export async function searchWithRipgrep({ root, dir, pattern, literal, deadline, spawnImpl = spawn }) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  const target = path.relative(root, dir) || '.';
  const args = [
    '--no-config',
    '--line-number', '--no-heading', '--with-filename', '--no-messages',
    '--no-follow', '--no-ignore',
    // Deterministic traversal: without it the 200-match cap keeps a
    // random subset (rg's parallel order), so the same search could
    // include or drop a file run to run.
    '--sort', 'path',
    '--max-filesize', String(GREP_MAX_FILE_BYTES),
    ...RG_IGNORE_GLOBS,
    '-i',
    ...(literal ? ['--fixed-strings'] : []),
    '-e', pattern,
    '--', target,
  ];
  let child;
  try {
    child = spawnImpl('rg', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return null; // rg missing or unspawnable: caller falls back to the Node walk
  }
  return new Promise((resolve) => {
    let done = false;
    let exitCode = undefined; // set on 'exit'; null when killed by a signal
    let stdoutEnded = false;
    let closeSeen = false;
    let graceExpired = false;
    let graceTimer = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve(value);
    };
    // 'close' waits for every stdio pipe to drain, so a stray grandchild
    // holding stdout open (a shell stub's `sleep`, say) would hold it
    // forever. Settle on 'exit' plus a short grace for the pipe to flush
    // instead; 'close' still settles first when it arrives.
    const settle = () => {
      if (done) return;
      if (spawnFailed) return finish(null);
      if (!closeSeen && !(exitCode !== undefined && (stdoutEnded || graceExpired))) return;
      if (timedOut) {
        buffer = ''; // a trailing partial line is not a complete match
        return finish({ hits: sortGrepHits(hits), limits: [...limits, '15s time limit reached'] });
      }
      if (capped) return finish({ hits: sortGrepHits(hits), limits });
      if (exitCode === 0 || exitCode === 1) return finish({ hits: sortGrepHits(hits), limits });
      return finish(null); // exit 2 (bad pattern, bad path, ...) — the Node walk answers instead
    };
    const hits = [];
    const limits = [];
    let buffer = '';
    let capped = false;
    let timedOut = false;
    let spawnFailed = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, remaining);
    const pushLine = (line) => {
      if (!line) return;
      const m = /^(.*?):(\d+):(.*)$/.exec(line);
      if (!m) return; // rg notice, e.g. "binary file matches" — not a hit
      const file = m[1].startsWith('./') ? m[1].slice(2) : m[1];
      // Same shape as the Node walk: `file:line: trimmed line` (space after the line number).
      hits.push(`${file}:${Number(m[2])}: ${m[3].trim()}`);
      // One extra match distinguishes a capped search from exactly 200 hits.
      if (hits.length > GREP_MAX_MATCHES) {
        capped = true;
        limits.push('200-match limit reached');
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    };
    child.stdout.on('data', (chunk) => {
      if (done || capped || timedOut) return;
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        pushLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
        if (capped || timedOut) return;
      }
    });
    // --no-messages keeps this quiet; drain it so a chatty rg cannot block on a full pipe.
    child.stderr.on('data', () => {});
    child.stdout.on('end', () => {
      stdoutEnded = true;
      settle();
    });
    child.on('error', () => {
      spawnFailed = true;
      finish(null);
    });
    child.on('exit', (code) => {
      exitCode = code;
      graceTimer = setTimeout(() => {
        graceExpired = true;
        settle();
      }, 250);
      settle();
    });
    child.on('close', () => {
      closeSeen = true;
      settle();
    });
  });
}

/**
 * Tool arguments come from a model, so nothing is guaranteed to have the
 * JSON type the schema asked for. `exec` throws a TypeError on a non-string
 * command and fs throws on a non-string path, and the model is then handed a
 * Node internals message that tells it nothing — so it repeats the same call
 * (seen live 2026-11-22: three identical failing `bash` calls in one turn).
 * Normalise here and answer with what to send instead.
 */
/** A model-requested command timeout in ms, or null when the value is unusable. */
function requestedTimeout(value, policy = resolveTimeouts(process.env)) {
  if (value === undefined || value === null) return policy.toolMs;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > policy.toolMaxMs / 1000) return null;
  return Math.round(seconds * 1000);
}

function commandText(value) {
  if (typeof value === 'string') return value.trim() ? value : null;
  // Models often send argv as an array; joining with spaces is what a shell
  // would have done with it.
  if (Array.isArray(value) && value.length && value.every((v) => typeof v === 'string')) {
    return value.join(' ').trim() || null;
  }
  return null;
}

// Quote-aware background detection lives in shell-parse.mjs; re-exported
// for callers that still import it from tools.
export { backgroundsWithoutRedirect };

/** A filesystem argument, or null when the model sent something else. */
function pathText(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * Normalise a model-supplied path before any gate sees it. The shapes
 * a small model sends for a file that is right here — "~/src/app.mjs",
 * "$HOME/project/src/app.mjs", an absolute path inside the workspace,
 * "src\\app.mjs", "src/app.mjs/" — used to each come back as a fresh
 * not-found/outside error, and the model guessed the next variant
 * (live 2026-12-17: a pile of read/write errors for real files).
 * Those spellings are read as the workspace-relative path they plainly
 * mean. Nothing here widens access: an absolute path outside the
 * workspace stays absolute for resolveSafe to refuse, `..` stays for
 * the same gate, and the caller re-checks the normalised (and any
 * repaired) path against excluded/deny rules via ctx.guardPath.
 * Returns { rel, invalid }: rel null when the argument is not a
 * usable string, invalid a plain reason when the name itself is bad.
 */
/**
 * Wrong-path write guard (case 5): a fix written to work/races.mjs while the
 * graded races.mjs sits at the workspace root leaves the real file unchanged.
 * When a write targets work|scratch|tmp/<name> and the top-level <name>
 * already exists (and the nested copy does not), redirect to the real file.
 */
export function redirectWrongPath(root, rel) {
  const m = /^(?:work|scratch|tmp)\/([^/]+)$/.exec(String(rel ?? ''));
  if (!m || !root) return '';
  const base = m[1];
  try {
    if (existsSync(path.join(root, base)) && !existsSync(path.join(root, rel))) return base;
  } catch { /* fall through */ }
  return '';
}

function normalizeModelPath(root, value) {
  if (typeof value !== 'string' || !value.trim()) return { rel: null, invalid: null };
  // Malformed JSON-ish path tails (`RESEARCH.md",`, `RESEARCH.md,`, trailing
  // spaces) used to be silently trimmed into a different file name or create a
  // junk file. Refuse before any write; the previous text is untouched.
  if (/["',\s]$/.test(value) || /^["']/.test(value)) {
    const tail = /["',\s]$/.test(value) ? 'a quote, comma or whitespace at the end' : 'a leading quote';
    return { rel: null, invalid: `malformed path ${JSON.stringify(value)} has ${tail}. Next: send the plain relative path with no quotes, commas or trailing spaces, e.g. {"path":"hookwatch/RESEARCH.md"}.` };
  }
  let rel = value.trim();
  if (rel.includes('\0') || /[\x01-\x1f\x7f]/.test(rel)) {
    return { rel: null, invalid: 'the path contains a NUL or control character, which no file name can contain. Next: send the plain file name, e.g. {"path": "src/app.mjs"}.' };
  }
  if (/^[A-Za-z]:[\\/]/.test(rel)) {
    return { rel: null, invalid: 'that is a Windows drive path; this workspace is on Termux/Android. Next: use a path relative to the workspace root (list_dir "." shows what is here).' };
  }
  rel = rel.replace(/\\/g, '/');
  const home = resolveHomeDir();
  if ((rel === '~' || rel.startsWith('~/') || rel === '$HOME' || rel.startsWith('$HOME/') || rel.startsWith('${HOME}/')) && home) {
    rel = path.posix.join(home.replace(/\\/g, '/'), rel.replace(/^(?:~|\$HOME|\$\{HOME\})\/?/, ''));
  } else if (/^~[^/]/.test(rel)) {
    return { rel: null, invalid: 'a ~user path cannot be used here. Next: use ~/... or a path relative to the workspace root (list_dir "." shows what is here).' };
  }
  const rootPosix = String(root ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!path.posix.isAbsolute(rel) && rootPosix) {
    // A model sometimes drops the leading slash from the absolute workspace
    // root and sends `tmp/.../work/src/a.py`. Strip that repeated root prefix
    // so the write lands inside the workspace instead of under work/tmp/...
    const rootNoLead = rootPosix.replace(/^\/+/, '');
    if (rootNoLead && (rel === rootNoLead || rel.startsWith(rootNoLead + '/'))) {
      rel = rel === rootNoLead ? '.' : rel.slice(rootNoLead.length + 1);
    }
  }
  if (path.posix.isAbsolute(rel)) {
    if (rootPosix && (rel === rootPosix || rel.startsWith(rootPosix + '/'))) {
      rel = rel === rootPosix ? '.' : rel.slice(rootPosix.length + 1);
    } else {
      return { rel, invalid: null }; // outside: resolveSafe refuses it
    }
  }
  rel = rel.replace(/^\.\//, '').replace(/\/+$/, '') || '.';
  const longSegment = rel.split('/').find((part) => Buffer.byteLength(part) > 255);
  if (longSegment) {
    return { rel: null, invalid: 'one part of that path is longer than 255 bytes, which no filesystem here accepts. Next: shorten the file name and retry.' };
  }
  return { rel, invalid: null };
}

/** Excluded/deny re-check for a normalised or repaired path. The bin
 *  gates judged the path as sent; a spelling repair must not walk a
 *  call around them. Fail closed if the guard itself throws. */
function guardReason(ctx, rel) {
  if (typeof ctx?.guardPath !== 'function' || !rel) return null;
  try {
    return ctx.guardPath(rel) || null;
  } catch {
    return `${rel} is excluded by the project configuration.`;
  }
}

/** A write that cannot land because the file (or its nearest existing
 *  folder) has no write bit at all: name that plainly instead of a
 *  generic permission line the model retries unchanged. Mode bits
 *  only — shared-storage filesystems report writable modes, and a
 *  real EACCES still goes through fsToolError. Never auto-chmods:
 *  read-only may be deliberate. */
async function readOnlyBlocker(root, rel, stat) {
  if (stat?.isFile() && (stat.mode & 0o222) === 0) {
    return `That file is read-only: ${rel}. Nothing was written. Next: if changing it is intended, run \`chmod u+w ${rel}\` with bash and retry; otherwise write a new file name. Do not retry the same write unchanged.`;
  }
  const parts = String(rel).split('/').filter((p) => p && p !== '.');
  for (let i = parts.length - 1; i >= 1; i--) {
    const ancestor = parts.slice(0, i).join('/');
    const info = await fs.lstat(path.join(root, ancestor)).catch(() => null);
    if (!info) continue;
    if (info.isDirectory() && (info.mode & 0o222) === 0) {
      return `That folder is read-only: ${ancestor}. Nothing was written. Next: write inside the workspace home instead, or run \`chmod u+w ${ancestor}\` with bash if changing it is intended. Do not retry the same write unchanged.`;
    }
    break;
  }
  return null;
}

/** How to name a malformed argument back to the model. */
function describeArg(value) {
  let shown;
  try {
    shown = JSON.stringify(value);
  } catch {
    shown = String(value);
  }
  if (shown === undefined) shown = value === undefined ? 'nothing' : String(value);
  return shown.length > 120 ? `${shown.slice(0, 120)}…` : shown;
}

/** Run a shell command in the workspace (also used by the verify step,
 *  which needs a longer timeout than an interactive command). */
export function run(command, cwd, timeoutMs = resolveTimeouts(process.env).toolMs, options = {}) {
  if (typeof command !== 'string' || !command.trim()) {
    return Promise.resolve('Command must be a string of shell text.');
  }
  if (command.includes('\0')) return Promise.resolve('Command not started: shell text contains a NUL character.');
  // A new project command is not a worker of this process's node:test run.
  // Passing Node's private worker marker through npm makes nested node --test
  // skip every file while returning exit 0. Loopback always goes direct
  // (NO_PROXY), so a local test server is never reached through an
  // inherited HTTP_PROXY. Leave all other env vars intact.
  const env = shellEnvForRuntime(options.env || process.env);
  delete env.NODE_TEST_CONTEXT;
  const policy = options.policy || resolveTimeouts(process.env);
  const signal = options.signal;
  const onSlow = options.onSlow;
  if (signal?.aborted) return Promise.resolve('Command interrupted: the turn was cancelled before it started.');

  return new Promise((resolvePromise) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let overflow = false;
    let timedOut = false;
    let interrupted = false;
    let spawnError = null;
    let timer = null;
    let slowTimer = null;
    let killTimer = null;
    let forceTimer = null;
    const startedAt = Date.now();
    const MAX_CAPTURE = 8 * 1024 * 1024;

    // Its own process group, so a shell that spawns ffmpeg/node cannot leave
    // children behind after a timeout or Ctrl-C. The negative pid signals the
    // whole group; Windows has no groups, so fall back to the child.
    let child;
    try {
      child = spawn(executionShell(), ['-c', command], {
        cwd,
        env,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return resolvePromise(clip(`Command not started. ${explainSpawn(err, { command, cwd })}`));
    }

    trackChildProcess(child, 'bash');
    const killTree = (sig) => {
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        try { child.kill(sig); } catch { /* already gone */ }
      }
    };

    const clearAll = () => {
      if (timer) clearTimeout(timer);
      if (slowTimer) clearTimeout(slowTimer);
      if (killTimer) clearTimeout(killTimer);
      if (forceTimer) clearTimeout(forceTimer);
      timer = slowTimer = killTimer = forceTimer = null;
    };

    const finish = (code, sig) => {
      if (settled) return;
      settled = true;
      clearAll();
      const rawBody = [stdout, stderr].filter(Boolean).join('\n').trim();
      const body = options.redactPairs?.length ? redactValues(rawBody, options.redactPairs) : rawBody;
      if (overflow) {
        return resolvePromise('Command stopped: output exceeded the 8 MiB capture limit. Narrow the command output or redirect it to a file in the workspace.');
      }
      if (interrupted) {
        return resolvePromise(clip(`Command interrupted: the turn was cancelled.\n${body}`));
      }
      if (spawnError) {
        return resolvePromise(clip(`Command not started. ${explainSpawn(spawnError, { command, cwd })}`));
      }
      if (timedOut) {
        const secs = Math.max(1, Math.round(timeoutMs / 1000));
        // The first line is a stable contract: the turn loop and /verify
        // recognise a timeout by it. The hint goes on its own line.
        const hint = explainCommand({ timedOut: true, command, timeoutMs, output: body }).replace(/^Timed out[^.]*\.\s*/, '');
        const background = policy.backgroundAfterMs && timeoutMs >= policy.backgroundAfterMs
          ? ` For a job that needs longer than ${Math.round(policy.backgroundAfterMs / 1000)}s, use the process tool so it keeps running after the turn.`
          : '';
        return resolvePromise(clip(`Command timed out after ${secs}s.\n${hint}\n${body}${background ? `\n${background.trim()}` : ''}`));
      }
      if (sig) {
        return resolvePromise(clip(`Command terminated by ${sig}. ${explainCommand({ signal: sig, command, output: body })}\n${body}`));
      }
      const exit = typeof code === 'number' ? code : 1;
      const empty = exit === 0 ? '(no output)' : '(no stdout or stderr; the command failed without printing a reason)';
      // A server that could not bind its port: the raw stack alone sent
      // the model chasing file permissions (live 2026-12-12). Append the
      // port diagnosis so the result itself names the next step. The
      // `exit N` first line stays the contract it always was.
      const bind = exit !== 0 ? bindFailure(body, command) : null;
      resolvePromise(clip(`exit ${exit}\n${body || empty}${bind ? `\n${bind.line}` : ''}`));
    };

    child.on('error', (err) => {
      spawnError = err;
      finish(null, null);
    });
    child.stdout?.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_CAPTURE) {
        overflow = true;
        killTree('SIGKILL');
        return finish(null, null);
      }
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_CAPTURE) {
        overflow = true;
        killTree('SIGKILL');
        return finish(null, null);
      }
      stderr += chunk.toString('utf8');
    });
    child.on('close', (code, sig) => finish(code, sig));
    // A shell that exits can leave background workers (node --test children,
    // test servers) in its process group holding stdout/stderr open. Sweep the
    // group as soon as the shell exits so the tool returns and no orphan leaks.
    child.on('exit', () => { sweepProcessGroup(child.pid, { graceMs: 200 }); });

    // EOF at once: a command that reads stdin (bare `grep`, `cat`) must answer
    // immediately instead of waiting out the whole timeout for a writer.
    child.stdin?.end();

    timer = setTimeout(() => {
      timedOut = true;
      killTree('SIGTERM');
      killTimer = setTimeout(() => killTree('SIGKILL'), 1500);
      // Never leave the turn hanging on a child that ignores SIGTERM.
      forceTimer = setTimeout(() => finish(null, 'SIGTERM'), 2500);
    }, timeoutMs);

    if (typeof onSlow === 'function' && policy.heartbeatMs > 0) {
      // Every heartbeat, not once: a 10-minute install must keep saying it is
      // alive, and only after backgroundAfterMs does it suggest `process`.
      slowTimer = setInterval(() => {
        try { onSlow({ command, elapsedMs: Date.now() - startedAt, backgroundAfterMs: policy.backgroundAfterMs }); } catch { /* a note must never fail the run */ }
      }, policy.heartbeatMs);
      slowTimer.unref?.();
    }

    if (signal) {
      const onAbort = () => {
        interrupted = true;
        // The prompt must come back at once: kill the whole group, hard.
        killTree('SIGKILL');
        finish(null, null);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      child.on('close', () => signal.removeEventListener('abort', onAbort));
    }
  });
}

/** Lines [from, to] (1-based, inclusive) with numbers, for showing an edit. */
export function excerptLines(text, from, to, pad = 2) {
  const lines = text.split('\n');
  const a = Math.max(1, from - pad);
  const b = Math.min(lines.length, to + pad);
  const out = [];
  for (let i = a; i <= b; i++) out.push(`${String(i).padStart(5)}\t${lines[i - 1]}`);
  return out.join('\n');
}

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/**
 * Apply exact-string edits to text in memory. Returns { text, spans } or
 * { error }. spans are [startIndex, endIndex] of each inserted new_string
 * in the FINAL text, for the post-edit excerpt.
 */
export function applyEdits(text, edits) {
  let cur = text;
  const spans = [];
  for (let n = 0; n < edits.length; n++) {
    const e = edits[n] || {};
    const label = edits.length > 1 ? `Edit ${n + 1}: ` : '';
    if (typeof e.old_string !== 'string' || typeof e.new_string !== 'string') {
      return { error: `${label}old_string and new_string must both be strings.` };
    }
    if (e.old_string === '') return { error: `${label}old_string is empty. Use write_file to create a file.` };
    // Identical old/new with the text already in the file is the desired
    // end state: a no-op success, not an error to repair. Absent text
    // still gets the not-found guidance below.
    if (e.old_string === e.new_string && cur.includes(e.old_string)) continue;
    // Line endings are not content: a CRLF file (edited on Windows, or
    // from shared storage) never matches an LF old_string, and the
    // model re-guessed the anchor until the budget died. When the
    // CRLF spelling matches, apply it and keep the file's endings.
    let oldString = e.old_string;
    let newString = e.new_string;
    if (!cur.includes(oldString) && cur.includes('\r\n') && oldString.includes('\n') && !oldString.includes('\r\n')) {
      const crlfOld = oldString.replace(/\n/g, '\r\n');
      if (cur.includes(crlfOld)) {
        oldString = crlfOld;
        newString = newString.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
      }
    }
    let hits = cur.split(oldString).length - 1;
    if (hits === 0) {
      // Whitespace-unique anchor: the CLI already proved the match is
      // unique ignoring indentation, so land it now (re-indented)
      // instead of bouncing to the model for a re-copy round trip.
      const repair = whitespaceAnchorRepair(cur, oldString, newString);
      if (repair) { oldString = repair.anchor; newString = repair.replacement; hits = 1; }
    }
    if (hits === 0) {
      const ws = cur.replace(/[ \t]+/g, ' ').includes(e.old_string.replace(/[ \t]+/g, ' '));
      // Point at the closest real line: the first line of old_string,
      // trimmed, searched line by line. A model told "line 42 is close"
      // re-reads 10 lines; a model told "not found" re-guesses.
      let near = '';
      if (!ws) {
        const firstLine = e.old_string.split('\n').map((l) => l.trim()).find(Boolean) || '';
        if (firstLine.length >= 4) {
          // Best line by shared tokens: "const answer = 43;" against
          // "const answer = 42;" shares 3 of 4 tokens.
          const want = new Set(firstLine.split(/[^A-Za-z0-9_$]+/).filter(Boolean));
          const lines = cur.split('\n');
          let best = -1;
          let bestScore = 0;
          for (let i = 0; i < lines.length; i++) {
            const have = new Set(lines[i].split(/[^A-Za-z0-9_$]+/).filter(Boolean));
            if (!have.size) continue;
            let shared = 0;
            for (const t of want) if (have.has(t)) shared++;
            const score = shared / Math.max(want.size, have.size);
            if (score > bestScore) { bestScore = score; best = i; }
          }
          if (best !== -1 && bestScore >= 0.5) {
            // Feed the nearest real context back, not just a line
            // number: the model rebuilds the anchor from actual
            // content in the next call instead of re-guessing it.
            const from = Math.max(0, best - 2);
            const context = lines.slice(from, best + 3)
              .map((l, i) => `${from + i + 1}: ${l.slice(0, 160)}`)
              .join(' | ');
            near = ` The closest line is ${best + 1}: ${JSON.stringify(lines[best].trim().slice(0, 100))}. Actual content around it: ${context}. Copy old_string exactly from that content.`;
          }
        }
      }
      return {
        error: `${label}old_string was not found.${ws ? ' It matches if whitespace is ignored — copy the exact indentation from read_file.' : near || ' Read the file again and retry.'} Next: copy one exact line (with its indentation) into old_string and send edit_file as {"path": "...", "old_string": "exact current text", "new_string": "replacement"}, or fall back to write_file with the full corrected content if the edit cannot land safely. Do not re-send the same old_string.`,
      };
    }
    if (hits > 1 && !e.replace_all) {
      return { error: `${label}old_string appears ${hits} times. Add surrounding context to make it unique, or set replace_all.` };
    }
    // Every hit position in the CURRENT text (just the first unless replace_all).
    const hitsAt = [];
    for (let from = 0, i; (i = cur.indexOf(oldString, from)) !== -1; from = i + oldString.length) {
      hitsAt.push(i);
      if (!e.replace_all) break;
    }
    const delta = newString.length - oldString.length;
    // Remap earlier spans: each hit before a span moves it by delta.
    for (const sp of spans) {
      const before = hitsAt.filter((h) => h < sp[0]).length;
      sp[0] += before * delta;
      sp[1] += before * delta;
    }
    let out = '';
    let from = 0;
    hitsAt.forEach((h, k) => {
      out += cur.slice(from, h) + newString;
      const start = h + k * delta;
      spans.push([start, start + newString.length]);
      from = h + oldString.length;
    });
    cur = out + cur.slice(from);
  }
  return { text: cur, spans };
}

/** True when the text has a top-level import/export (reads like ESM). */
function esmLooking(text) {
  return /^\s*(import|export)\s/m.test(String(text ?? ''));
}

/**
 * Second `node --check` pass for a .js file that passed the first one but
 * reads like ESM: the same text is parsed as .mjs from a throwaway file
 * outside the project. A timeout or an unusable checker is a skip, never a
 * failure, because the first pass already passed. The temp path is rewritten
 * to the real file in the message.
 */
function esmSecondPass(file, text) {
  const tmp = path.join(tmpdir(), `tc-esm-check-${process.pid}-${randomUUID()}.mjs`);
  return fs.writeFile(tmp, String(text ?? '')).then(() => new Promise((done) => {
    execFile(process.execPath, ['--check', tmp], { timeout: 10_000 }, (err, _out, stderr) => {
      if (!err || err.killed || err.code === 'ENOENT') return done('');
      const detail = String(stderr || err.message).trim().split(tmp).join(file);
      done(`Syntax check failed:\n${clip(detail, 1500)}`);
    });
  })).catch(() => '').finally(() => fs.unlink(tmp).catch(() => {}));
}

/**
 * Cheap syntax check after a write, for the file types where one is
 * reliable and fast on a phone. Returns an error string or ''.
 */
export async function syntaxCheck(file, text) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.json') {
    try {
      JSON.parse(text);
      return '';
    } catch (e) {
      return `JSON syntax error: ${e.message}`;
    }
  }
  const cmd =
    ['.js', '.mjs', '.cjs'].includes(ext) ? [process.execPath, ['--check', file]]
    : ext === '.py' ? ['python3', ['-m', 'py_compile', file]]
    : ext === '.sh' ? ['bash', ['-n', file]]
    : null;
  if (!cmd) return '';
  return new Promise((done) => {
    execFile(cmd[0], cmd[1], { timeout: 10_000 }, (err, _out, stderr) => {
      if (!err) {
        // Node 20/22 hole: `node --check x.js` exits 0 for a file that reads
        // like ESM even with a real syntax error (`export const x = ;`).
        // Re-parse that text as .mjs, where the ESM parser always runs.
        if (ext === '.js' && esmLooking(text)) return esmSecondPass(file, text).then(done);
        return done('');
      }
      if (err.code === 'ENOENT' && ext === '.sh') {
        // bash missing: fall back to the POSIX shell checker.
        return execFile('sh', ['-n', file], { timeout: 10_000 }, (err2, _o2, stderr2) => {
          if (!err2) return done('');
          if (err2.code === 'ENOENT') return done('');
          done(`Syntax check failed:\n${clip(String(stderr2 || err2.message).trim(), 1500)}`);
        });
      }
      if (err.code === 'ENOENT') return done(''); // checker not installed — skip, don't fail
      done(`Syntax check failed:\n${clip(String(stderr || err.message).trim(), 1500)}`);
    });
  });
}

/**
 * Syntax-check candidate text BEFORE it lands (append-chunk guard):
 * the check runs on a temp sibling with the same extension, so a chunk
 * that would corrupt an existing valid file is rejected with the file
 * untouched. Returns an error string or ''.
 */
export async function syntaxCheckText(file, text) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.json') return syntaxCheck(file, text);
  if (!['.js', '.mjs', '.cjs', '.py', '.sh'].includes(ext)) return '';
  const tmp = path.join(path.dirname(file), `.tc-syntax-check-${process.pid}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  try {
    await fs.writeFile(tmp, text);
    return await syntaxCheck(tmp, text);
  } catch {
    return '';
  } finally {
    await fs.unlink(tmp).catch(() => {});
    await fs.rm(tmp.replace(/\.py$/, '') + '__pycache__', { recursive: true, force: true }).catch(() => {});
  }
}

/** Seam diagnosis appended to a failed bash/run_tests result. */
async function seamDiagnosis(root, output) {
  if (!/^exit [1-9]/m.test(String(output ?? ''))) return '';
  return diagnoseSeamFailure(output, async (rel) => {
    try {
      const target = await resolveSafe(root, rel);
      return await readFileNoFollow(target);
    } catch { return null; }
  });
}

/**
 * Re-read a file after a write and report what is actually on disk: the
 * edited lines with numbers, and a syntax error if there is one. The
 * model sees the real result instead of trusting that the write did what
 * it meant — mismatched indentation and broken brackets show up here,
 * one step after they happen, instead of three steps later.
 */

/**
 * Write-time import grounding: invented relative imports/exports
 * surface in THIS write result, not at the finish gate after test
 * steps burned. Note only, never blocks: a big build may write a
 * module before its dependency lands.
 */
async function importNote(root, rel, content) {
  if (!/\.(?:mjs|js|cjs|ts)$/.test(rel)) return '';
  const specs = [...String(content).matchAll(/from\s+['"](\.[^'"]+)['"]|import\s+['"](\.[^'"]+)['"]/g)]
    .map((m) => m[1] || m[2]);
  if (!specs.length) return '';
  const files = { [rel]: content };
  for (const spec of specs) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    for (const cand of [target, target + '.mjs', target + '.js', target + '/index.mjs']) {
      try {
        const abs = await resolveSafe(root, cand);
        files[cand] = await readFileNoFollow(abs);
        break;
      } catch { /* unresolved: grounding flags it below */ }
    }
  }
  const issues = codeGroundingIssues(files)
    .filter((i) => i.kind === 'invented-import' || i.kind === 'invented-export');
  return issues.length
    ? '\n[import check] ' + issues.map((i) => i.detail).join(' ')
    : '';
}

/**
 * Apply the owner write gate before a candidate lands: non-empty, no stub
 * marker, plan line floor (unless explicitly allowed/partial), and syntax
 * check for .sh/.js/.mjs/.py/.json. Returns { ok, reason, code }.
 */
function stagedRequirementFor(ctx, rel) {
  const pc = ctx?.promptContext || ctx?.stagedPromptContext || null;
  if (!pc) return { required: false, requirement: '' };
  const clean = (f) => String(f ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  const target = clean(rel);
  const phases = Array.isArray(pc.phases) ? pc.phases : [];
  const phase = phases.find((p) => (p?.deliverables || []).some((f) => clean(f) === target));
  const deliverables = new Set([
    ...(pc.deliverables || []).map(clean),
    ...phases.flatMap((p) => (p?.deliverables || []).map(clean)),
  ]);
  const required = deliverables.has(target) || clean(pc.focusDeliverable) === target;
  const requirement = phase
    ? [phase.do, phase.verify ? `Verify: ${phase.verify}` : ''].filter(Boolean).join(' ')
    : '';
  return { required, requirement };
}

async function gateWriteCandidate(ctx, root, rel, content, { checkSyntax = true, minContent = null, partial = null } = {}) {
  let file = path.join(root, rel);
  try { file = await resolveSafe(root, rel); } catch { /* use joined path for temp ext */ }
  const wg = ctx?.writeGate || {};
  const floor = Number(typeof wg.minLinesFor === 'function' ? wg.minLinesFor(rel) : wg.minLines || 0) || 0;
  const allowSmall = typeof wg.allowSmallFor === 'function'
    ? wg.allowSmallFor(rel) === true
    : Boolean(wg.allowSmall && (wg.allowSmall === true || (Array.isArray(wg.allowSmall) && wg.allowSmall.includes(rel))));
  const incomplete = !writeCompleteness(String(content ?? ''), { path: rel }).complete;
  const allowPartial = partial != null ? partial
    : incomplete || (typeof wg.allowPartialFor === 'function' && wg.allowPartialFor(rel, content) === true);
  const needs = stagedRequirementFor(ctx, rel);
  // Exact-content prompt ("Write exactly TOKEN into answer.txt"): a short
  // verbatim write is the deliverable, not a stub.
  const exactAsked = needs.required && exactRequestedContent(rel, content, ctx?.userPrompt);
  let syntaxError = '';
  if (checkSyntax && !allowPartial) {
    syntaxError = await syntaxCheckText(file, String(content ?? ''));
  }
  const candidate = checkWriteGate({
    rel, content, minLines: floor, allowSmall: allowSmall || exactAsked, allowPartial, syntaxError,
    required: needs.required, requirement: needs.requirement,
  });
  if (candidate.ok && minContent != null) {
    const markers = writeStubMarkers(minContent);
    if (markers.length) {
      return { ok: false, reason: `placeholder/stub marker blocked (${markers.join(', ')})` };
    }
  }
  if (candidate.ok && /\.(?:mjs|cjs|js)$/i.test(rel)) {
    const importIssues = await checkNamedBuiltinImports(String(content ?? ''), rel);
    if (importIssues.length) {
      return { ok: false, code: 'bad-import', lines: candidate.lines, reason: importIssues.join('; ') };
    }
  }
  return candidate;
}

async function verifyWrite(file, rel, expected, spans) {
  const actual = await readFileNoFollow(file);
  if (actual !== expected) {
    return `WARNING: ${rel} on disk does not match what was written (another process changed it?). Read it again before continuing.`;
  }
  const parts = [];
  if (spans?.length) {
    const ranges = spans
      .map(([a, b]) => [lineOf(actual, a), lineOf(actual, Math.max(a, b - 1))])
      .sort((x, y) => x[0] - y[0]);
    // Merge overlapping/near ranges so the excerpt stays short.
    const merged = [];
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1] + 5) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
    }
    const shown = merged.slice(0, 6).map(([a, b]) => excerptLines(actual, a, Math.min(b, a + 40)));
    parts.push(shown.join('\n  ...\n'));
    if (merged.length > 6) parts.push(`  ... and ${merged.length - 6} more edited regions`);
  }
  const syntax = await syntaxCheck(file, actual);
  if (syntax) parts.push(syntax);
  return parts.join('\n');
}

/**
 * @param {string} name
 * @param {object} args
 * @param {{root:string, approve:(desc:string, detail:string, toolName?:string)=>Promise<boolean>, gateway?:string, gatewayToken?:string, browserDeps?:object, rgSpawn?:Function}} ctx
 *   gateway/gatewayToken/browserDeps are only used by the browser tool:
 *   the gateway pair powers its no-Chromium read fallback, browserDeps
 *   is the test seam lib/browser.mjs injects its plumbing through.
 *   rgSpawn is the test seam for the grep tool's ripgrep spawn.
 */
/**
 * Resolve secret use for one command: names in args.secrets plus
 * $SECRET_<NAME> references in the command itself. ctx.secretsEnv
 * (from the CLI, which owns the device-key vault) returns
 * { env, pairs } or { error }. No name/reference, no injection.
 */
/**
 * Vault bash-path guard (audit-455): unasked shell access to the vault
 * files is denied before anything runs. The allowance is the OWNER's
 * prompt (ctx.userPrompt, set by the CLI from the original request);
 * a subagent's prompt is model-written, so it can never self-authorize
 * by naming the vault. /vault itself never reaches the shell tools.
 */
function vaultGuardDenial(ctx, command) {
  const ownerPrompt = ctx?.isSubagent ? '' : (ctx?.userPrompt ?? '');
  return vaultBashGuard(command, { ownerPrompt })?.message || null;
}

/**
 * Canonical protected-path gate (audit-458): every file lane judges
 * its target against the one protected set in lib/secrets-vault.mjs
 * (configured/default vault + device key, CC + task checkpoint
 * signing secrets), symlinks resolved. Authorization is the owner's
 * affirmative prompt only; a subagent prompt never self-authorizes.
 * Sweep lanes (grep/glob/list of a parent) pass the parent here and
 * filter protected entries out of their results instead.
 */
export function protectedOpts(ctx, root) {
  return {
    root,
    ownerPrompt: ctx?.userPrompt ?? '',
    isSubagent: ctx?.isSubagent === true,
    extraCheckpointDirs: ctx?.stateDir ? [ctx.stateDir] : [],
  };
}

const PROTECTED_PATH_TOOLS = new Set([
  'list_dir', 'read_file', 'write_file', 'append_file', 'edit_file',
  'multi_edit', 'grep', 'project_map', 'glob', 'read_range',
  'file_info', 'read_image', 'outline', 'json_query', 'download_file',
  'delete_file', 'make_dir',
]);

function protectedCandidates(name, args) {
  if (!args || typeof args !== 'object') return [];
  if (PROTECTED_PATH_TOOLS.has(name)) return typeof args.path === 'string' ? [args.path] : [];
  if (name === 'move_file') return [args.from, args.to].filter((v) => typeof v === 'string');
  if (name === 'diff_files') return [args.a, args.b].filter((v) => typeof v === 'string');
  if (name === 'expand_app_spec') return typeof args.spec_path === 'string' ? [args.spec_path] : [];
  if (name === 'checkpoint' && Array.isArray(args.paths)) return args.paths.filter((v) => typeof v === 'string');
  return [];
}

async function protectedGate(ctx, root, name, args) {
  const includeAncestors = name === 'move_file' || name === 'delete_file';
  for (const candidate of protectedCandidates(name, args)) {
    const denial = await protectedAccessDenial(candidate, { ...protectedOpts(ctx, root), includeAncestors });
    if (denial) return denial;
  }
  return null;
}

async function secretEnvFor(ctx, args, command) {
  const named = Array.isArray(args?.secrets) ? args.secrets.filter((n) => typeof n === 'string' && n.trim()) : [];
  const referenced = /\$\{?SECRET_[A-Z0-9_]+|%SECRET_[A-Z0-9_]+%/.test(String(command ?? ''));
  if (!named.length && !referenced) return { env: null, pairs: [] };
  if (typeof ctx.secretsEnv !== 'function') {
    return { error: 'The secrets vault is not available in this session, so no secret was injected and nothing ran.' };
  }
  try {
    const resolved = await ctx.secretsEnv(named, command);
    if (resolved?.error) return { error: resolved.error };
    return { env: resolved?.env || null, pairs: resolved?.pairs || [] };
  } catch (err) {
    return { error: `Secret injection failed (${err?.message || err}). Nothing ran.` };
  }
}

const readCache = new ReadCache();
export const readCacheStats = () => ({ hits: readCache.hits, misses: readCache.misses });
const fetchIdentity = new WeakMap();
let nextFetchIdentity = 1;
function fetchId(fn) {
  if (typeof fn !== 'function') return 'none';
  let id = fetchIdentity.get(fn);
  if (!id) { id = nextFetchIdentity++; fetchIdentity.set(fn, id); }
  return id;
}

async function fileStamp(root, args) {
  const rel = typeof args?.path === 'string' ? args.path : null;
  if (!rel) return null;
  try {
    const target = await resolveSafe(root, rel);
    const st = await fs.lstat(target);
    return st.isFile() ? `${st.mtimeMs}:${st.size}` : null;
  } catch { return null; }
}

/**
 * runTool with the efficiency layer: identical reads inside a turn
 * return cached + "unchanged" (mtime/size validated for files,
 * short TTL for search/list), any mutating tool clears the cache.
 * Execution permissions are untouched: every tool still runs.
 */
function payoutContentDenial(ctx, rel, content) {
  if (!ctx?.userPrompt) return null;
  if (path.basename(String(rel ?? '').replace(/\\/g, '/')) !== 'payouts.json') return null;
  const check = checkPayoutsContent(ctx.userPrompt, content);
  return check.applicable && !check.ok ? payoutGuardMessage(check) : null;
}

async function payoutPostWriteGuard(root, ctx, result) {
  if (!root || !ctx?.userPrompt) return result;
  const check = checkPayoutsContent(ctx.userPrompt, null);
  if (!check.applicable) return result;
  const file = path.join(root, 'payouts.json');
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return result;
  }
  const verdict = checkPayoutsContent(ctx.userPrompt, text);
  if (verdict.ok) return result;
  await fs.unlink(file).catch(() => {});
  return `${payoutGuardMessage(verdict, { action: 'rejected and removed from disk after write' })}\n\n${String(result ?? '')}`;
}

export async function runTool(name, args, ctx) {
  const root = ctx?.root;
  // Protected gate runs before the read cache: a cached authorized
  // read must never serve a later unasked call, and a cached denial
  // must not block the owner's affirmative ask. Authorized protected
  // reads and sweeps over a workspace holding protected files skip
  // the cache entirely.
  let cacheUnsafe = false;
  if (root && args && typeof args === 'object') {
    const denial = await protectedGate(ctx, root, name, args);
    if (denial) return denial;
    if (CACHEABLE_READ_TOOLS.has(name)) {
      const opts = protectedOpts(ctx, root);
      for (const candidate of protectedCandidates(name, args)) {
        if (await protectedPathKind(candidate, opts)) cacheUnsafe = true;
      }
      if (!cacheUnsafe && (name === 'grep' || name === 'glob' || name === 'list_dir')) {
        // A sweep result is authorization-dependent when a protected
        // file sits inside the swept tree.
        cacheUnsafe = protectedSecretPaths(opts).some((e) => e.path.startsWith(path.resolve(root) + path.sep));
      }
    }
  }
  if (!cacheUnsafe && root && CACHEABLE_READ_TOOLS.has(name) && args && typeof args === 'object' && !args.__literalRetry) {
    // Scope web cache entries to the active fetch implementation, so a test
    // or runtime that swaps fetch never gets a stale page from another one.
    const web = name === 'web_search' || name === 'fetch_url';
    const cacheRoot = web ? `${root}\nfetch:${fetchId(ctx?.fetchImpl || globalThis.fetch)}` : root;
    const stamp = await fileStamp(root, args);
    const cached = readCache.get(cacheRoot, name, args, stamp);
    if (cached !== null) return cached + '\n[cached: unchanged since last read this turn]';
    const result = await runToolInner(name, args, ctx);
    if (typeof result === 'string') readCache.set(cacheRoot, name, args, result, stamp);
    return result;
  }
  let result = await runToolInner(name, args, ctx);
  if (shouldInvalidateReadCache(name, args)) readCache.invalidate();
  if (MUTATING_TOOLS.has(name)) result = await payoutPostWriteGuard(root, ctx, result);
  return result;
}

async function runToolInner(name, args, ctx) {
  // Auto-approve is the only mode: a caller that wires no approve
  // callback (headless, gateway, subagent) gets approval, not a
  // crash or a decline. Explicit deny rules are enforced by the
  // caller's gate before runTool, and an approve callback that
  // returns false still declines with a plain line.
  if (typeof ctx?.approve !== 'function') ctx = { ...ctx, approve: async () => true };
  const { root, approve } = ctx;
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return 'Error: tool arguments must be a JSON object. Use {} when no arguments are required.';
  }

  switch (name) {
    case 'read_spec_section': {
      const pctx = ctx.promptContext;
      if (!pctx?.path || !Array.isArray(pctx.sections) || !pctx.sections.length) {
        return 'read_spec_section: no staged big prompt is active in this run. Use read_file with start_line/end_line for ordinary files.';
      }
      const rawId = String(args.section ?? args.id ?? args.section_id ?? '').trim().toUpperCase();
      const id = /^\d+$/.test(rawId) ? `S${rawId.padStart(2, '0')}` : rawId;
      const section = id ? pctx.sections.find((s) => String(s.id).toUpperCase() === id) : null;
      if (id && !section) {
        return `read_spec_section: unknown section "${args.section}". Valid ids: ${pctx.sections.map((s) => s.id).join(', ')}.`;
      }
      let start = section ? section.startLine : Number(args.start_line ?? args.startLine);
      let end = section ? section.endLine : Number(args.end_line ?? args.endLine);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
        return `read_spec_section: pass a section id (${pctx.sections.map((s) => s.id).join(', ')}) or start_line/end_line.`;
      }
      const relevant = Array.isArray(pctx.relevant) ? pctx.relevant : [];
      const allowed = pctx.entireCorpus === true || !relevant.length || relevant.some((r) => start <= r.endLine && end >= r.startLine);
      if (!allowed) {
        const want = relevant.map((r) => `${r.id} lines ${r.startLine}-${r.endLine}`).join(', ');
        return `READ_ONLY_CONTRACT: section ${id || `${start}-${end}`} is outside the needed list (${want}). Read only the needed sections, then write the deliverable.`;
      }
      let full;
      try { full = await readFileNoFollow(path.join(root, pctx.path)); } catch (err) {
        return `read_spec_section: could not read ${pctx.path}: ${explainError(err, { path: pctx.path })}`;
      }
      const linesAll = String(full).split('\n');
      start = Math.max(1, Math.min(linesAll.length, Math.trunc(start)));
      end = Math.max(start, Math.min(linesAll.length, Math.trunc(end)));
      const body = linesAll.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join('\n');
      const header = `[SECTION ${section?.id || `${start}-${end}`} of ${pctx.path} lines ${start}-${end}${section?.title ? ` — ${section.title}` : ''}]`;
      // The outline describes long physical lines as repeated ranges. They
      // cannot be distinguished by this line-based reader. Do not send a
      // giant response or record those ranges as read.
      const repeatedLine = pctx.sections.some(s => s.continued && start <= s.startLine && end >= s.endLine);
      if (repeatedLine || header.length + body.length + 1 > MAX_OUTPUT) {
        return 'read_spec_section: incomplete; requested lines cannot be returned as a bounded section. The original prompt remains saved. No sections recorded for this read.';
      }
      for (const s of pctx.sections) {
        if (start <= s.startLine && end >= s.endLine) ctx.onSectionRead?.(s.id, s);
      }
      return `${header}\n${body}`;
    }
    case 'session_command':
      return runSessionCommand(args, ctx);
    case 'project_map': {
      const rel = args.path == null ? '.' : pathText(args.path);
      if (!rel) return `project_map path must be a string. You sent ${describeArg(args.path)}.`;
      const start = await resolveSafe(root, rel);
      const queue = [[start, 0]];
      const lines = [];
      let partial = false;
      while (queue.length && lines.length < 200) {
        const [dir, depth] = queue.shift();
        let entries;
        try { entries = await fs.readdir(dir, { withFileTypes: true }); }
        catch (err) { return 'Could not map ' + rel + ': ' + explainError(err, { path: rel }); }
        for (const e of entries.sort((a,b) => a.name.localeCompare(b.name))) {
          if (e.name.startsWith('.') || IGNORE.has(e.name) || e.isSymbolicLink()) continue;
          if (lines.length >= 200) { partial = true; break; }
          const full = path.join(dir, e.name);
          if (!e.isDirectory() && await protectedAccessDenial(full, protectedOpts(ctx, root))) continue;
          lines.push(path.relative(root, full) + (e.isDirectory() ? '/' : ''));
          if (e.isDirectory()) {
            if (depth < 3) queue.push([full, depth + 1]);
            else partial = true;
          }
        }
      }
      let scripts = '';
      try {
        const relativeManifest = path.join(path.relative(root, start), 'package.json');
        const manifest = await resolveSafe(root, relativeManifest);
        const info = await fs.lstat(manifest);
        if (info.isFile() && info.size <= MAX_READ) {
          const pkg = JSON.parse(await readFileNoFollow(manifest));
          scripts = '\n' + relativeManifest + ' scripts: ' + JSON.stringify(pkg.scripts || {}).slice(0, 2000);
        }
      } catch { /* this may not be a JS project */ }
      const omission = partial || queue.length ? 'Partial map: entry or folder-depth limit reached.\n' : '';
      return clip('Workspace map (' + rel + '):\n' + omission + lines.join('\n') + scripts);
    }

    case 'read_files': {
      // One bare path is a one-file list; past 8, read the first 8. The
      // schema gate coerces the same way, repeated for direct callers.
      const rawPaths = Array.isArray(args.paths) ? args.paths : args.paths == null ? [] : [args.paths];
      const paths = rawPaths
        .map((p) => (typeof p === 'string' ? p : typeof p === 'number' ? String(p) : ''))
        .filter((p) => p.trim())
        .slice(0, 8);
      if (!paths.length) {
        return 'read_files needs paths: an array of 1-8 relative file names, e.g. {"paths": ["src/app.mjs"]}.';
      }
      const reports = [];
      // One plain line per failed file: what failed, which path, the likely
      // cause and the next step. The tool result goes to the model AND to the
      // screen, so a raw Node "ENOENT: no such file or directory, lstat …"
      // never appears in either place.
      const reportError = (label, message) => reports.push({ text: clip(label + ': ' + message, 1000) });
      const tryRead = async (rel) => {
        const file = await resolveSafe(root, rel);
        const stat = await fs.lstat(file);
        if (!stat.isFile()) {
          return { error: stat.isDirectory() ? 'directory; use list_dir to choose a file' : 'not a regular file' };
        }
        if (stat.size > MAX_READ) {
          return { error: 'too large (' + stat.size + ' bytes) for read_files/read_file; use read_range with start/end lines, or grep for the part you need' };
        }
        const body = await readFileNoFollow(file);
        if (looksBinary(body)) {
          return { error: 'binary file; read_file only reads text. Use file_info for its type and size, or bash with a tool that understands the format' };
        }
        recordRead(file, body);
        return { body };
      };
      for (const asked of paths) {
        const { rel, invalid } = normalizeModelPath(root, asked);
        const label = (rel || asked).length <= 500 ? (rel || asked) : (rel || asked).slice(0, 499) + '…';
        if (invalid) { reportError(label, `Invalid path: ${invalid}`); continue; }
        const blocked = guardReason(ctx, rel);
        if (blocked) { reportError(label, blocked); continue; }
        const protectedDenial = await protectedAccessDenial(rel, protectedOpts(ctx, root));
        if (protectedDenial) { reports.push({ text: protectedDenial }); continue; }
        try {
          let got = await tryRead(rel);
          let shownLabel = label;
          if (got.error) { reportError(label, got.error); continue; }
          reports.push({ label: shownLabel, body: got.body, text: formatBatchFile(shownLabel, got.body) });
        } catch (err) {
          // One unambiguous real file for a guessed path: read it and
          // say so in the header, instead of an error the model
          // answers with another guess. The repaired path faces the
          // same excluded/deny guard and symlink gate as a named one.
          if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
            const info = await missingPathInfo(root, rel);
            if (info.repair && !guardReason(ctx, info.repair) && !(await protectedAccessDenial(info.repair, protectedOpts(ctx, root)))) {
              try {
                const got = await tryRead(info.repair);
                if (!got.error) {
                  const repairedLabel = `${info.repair} (asked ${rel})`;
                  reports.push({ label: repairedLabel, body: got.body, text: formatBatchFile(repairedLabel, got.body) });
                  continue;
                }
              } catch { /* fall through to the plain error below */ }
            }
            reportError(label, explainError(err, { path: rel, root }) + info.hint + MISSING_FILE_CREATE_HINT);
            continue;
          }
          // read_files reports per-file errors instead of throwing,
          // symlink refusal included; the file is still not read.
          reportError(label, /symlink/i.test(String(err?.message ?? '')) ? err.message : (await fsToolError('read_files', root, rel, err)).replace(/^read_files: /, ''));
        }
      }
      // Short results keep their space; longer entries share the remainder.
      const separator = '\n\n';
      if (reports.map(r => r.text).join(separator).length > MAX_OUTPUT) {
        let remaining = MAX_OUTPUT - separator.length * (reports.length - 1);
        const order = reports.slice().sort((a, b) => a.text.length - b.text.length);
        for (let n = 0; n < order.length; n++) {
          const report = order[n];
          const share = Math.floor(remaining / (order.length - n));
          if (report.body !== undefined && report.text.length > share) {
            report.text = formatBatchFile(report.label, report.body, share);
          }
          remaining -= report.text.length;
        }
      }
      return reports.map(r => r.text).join(separator);
    }

    case 'list_dir': {
      const { rel, invalid } = args.path === undefined || args.path === null
        ? { rel: '.', invalid: null }
        : normalizeModelPath(root, args.path);
      if (invalid) return `list_dir: Invalid path: ${invalid}`;
      if (!rel) return `path must be a string. You sent ${describeArg(args.path)}.`;
      const blocked = guardReason(ctx, rel);
      if (blocked) return `list_dir: ${blocked}`;
      let entries;
      let repairedFrom = null;
      let shownRel = rel;
      try {
        const dir = await resolveSafe(root, rel);
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
          const info = await missingPathInfo(root, rel, { kind: 'dir' });
          if (info.repair && !guardReason(ctx, info.repair) && !(await protectedAccessDenial(info.repair, protectedOpts(ctx, root)))) {
            try {
              entries = await fs.readdir(await resolveSafe(root, info.repair), { withFileTypes: true });
              repairedFrom = rel;
              shownRel = info.repair;
            } catch { entries = null; }
          }
          if (!entries) {
            return err.code === 'ENOTDIR'
              ? 'list_dir: not a directory. Use read_file for a file. ' + explainError(err, { path: rel, root }) + info.hint
              : 'list_dir: directory not found. ' + explainError(err, { path: rel, root }) + info.hint;
          }
        } else {
          return fsToolError('list_dir', root, rel, err);
        }
      }
      const visible = [];
      for (const e of entries) {
        if (IGNORE.has(e.name)) continue;
        // Sweep lane: protected entries are filtered, normal names stay.
        if (!e.isDirectory() && await protectedAccessDenial(path.join(root, shownRel, e.name), protectedOpts(ctx, root))) continue;
        visible.push(e.isDirectory() ? `${e.name}/` : e.name);
      }
      const lines = visible.sort();
      const body = lines.length ? lines.join('\n') : '(empty directory)';
      return repairedFrom
        ? `[Path repaired: asked ${repairedFrom}, listed ${shownRel}. Use ${shownRel} from now.]\n${body}`
        : body;
    }

    case 'read_file': {
      const { rel: askedRel, invalid } = normalizeModelPath(root, args.path);
      if (invalid) return `read_file: Invalid path: ${invalid}`;
      if (!askedRel) return `read_file path must be a string. You sent ${describeArg(args.path)}.`;
      const blocked = guardReason(ctx, askedRel);
      if (blocked) return `read_file: ${blocked}`;
      const { start_line: startArg = 1, end_line: endArg } = args;
      // Same coercion the schema gate applies, repeated here so a direct
      // caller gets it too: numeric strings, fractions and 0 all read as
      // the nearest real line instead of an error.
      const lineArg = (v) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(1, Math.trunc(n)) : null;
      };
      const start = lineArg(startArg);
      const end = endArg === undefined ? undefined : lineArg(endArg);
      if (start === null || end === null) {
        return 'read_file: start_line and end_line must each be a positive integer.';
      }
      // A swapped range is read as the range the model meant.
      const [firstLine, lastLine] = end !== undefined && end < start ? [end, start] : [start, end];
      let text;
      let rel = askedRel;
      let repairedFrom = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const file = await resolveSafe(root, rel);
          const stat = await fs.lstat(file);
          if (stat.isDirectory()) return `read_file: this is a directory: ${rel}. Next: call list_dir with {"path": ${JSON.stringify(rel)}} to choose a file inside it, then read_file that file.`;
          if (!stat.isFile()) return `read_file: not a regular file: ${rel}. Next: use list_dir to choose a file, or file_info to see what this path is.`;
          if (stat.size > 40_000 && args.start_line === undefined && args.end_line === undefined &&
              /^\.termux-code\/prompts\/[0-9a-f]{64}\.txt$/.test(rel)) {
            const outline = rel.replace(/\.txt$/, '.outline.md');
            return `read_file: ${rel} is ${stat.size} bytes (a staged big prompt), so do not read it whole. First call read_file {"path":"${outline}"} to see the section line ranges, then call read_file {"path":"${rel}","start_line":N,"end_line":M} for one bounded section. Each section is at most 2800 chars.`;
          }
          if (stat.size > MAX_READ) return `read_file: ${stat.size} bytes exceeds the ${MAX_READ}-byte file limit. Use read_range with start/end lines for the part you need, or grep to find it first.`;
          text = await readFileNoFollow(file);
          if (looksBinary(text)) return `read_file: binary file: ${rel}. read_file only reads text. Next: use file_info for its type and size, or bash with a tool that understands the format. Do not read it again as text.`;
          recordRead(file, text);
          break;
        } catch (err) {
          // One unambiguous real file for a guessed path (wrong
          // folder, wrong extension, moved file): read it and name
          // the repair, instead of an error answered by another
          // guess. Several matches are named, never guessed between.
          if (attempt === 0 && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
            const info = await missingPathInfo(root, rel);
            if (info.repair && !guardReason(ctx, info.repair) && !(await protectedAccessDenial(info.repair, protectedOpts(ctx, root)))) {
              repairedFrom = rel;
              rel = info.repair;
              continue;
            }
          }
          return fsToolError('read_file', root, rel, err);
        }
      }
      const lines = text.split('\n');
      if (firstLine > lines.length) return `read_file: start_line is past the end; this file has ${lines.length} numbered lines. Read from start_line ${Math.max(1, lines.length - 50)} to see the end.`;
      const last = Math.min(lastLine ?? lines.length, lines.length);
      const out = [];
      if (repairedFrom) out.push(`[Path repaired: asked ${repairedFrom}, read ${rel}. Use ${rel} from now.]`);
      // Reserve room for the range footer, and never drop a boundary line
      // silently. Exception: a single huge line must be clipped to make room.
      const budget = MAX_OUTPUT - 180;
      let used = 0;
      let line = firstLine;
      for (; line <= last; line++) {
        const row = `${String(line).padStart(5)}\t${lines[line - 1]}`;
        if (used + row.length + 1 > budget) {
          if (!out.length || (repairedFrom && out.length === 1)) {
            const notice = ' … [line clipped] The remainder of this physical line was not read.';
            out.push(row.slice(0, budget - notice.length - 1) + notice);
            line++;
          }
          break;
        }
        out.push(row);
        used += row.length + 1;
      }
      if (line <= last) {
        out.push(`[Partial file: lines ${firstLine}-${line - 1} shown; next start_line: ${line}.]`);
      }
      return out.join('\n');
    }

    case 'write_file': {
      if (typeof args.content !== 'string') return `content must be a string. You sent ${describeArg(args.content)}. Next: send write_file as {"path": "src/app.mjs", "content": "the full file text"}. Nothing was written.`;
      const norm = normalizeModelPath(root, args.path);
      let { rel } = norm; const { invalid } = norm;
      if (invalid) return `write_file: Invalid path: ${invalid} Nothing was written.`;
      if (!rel) return `path must be a string. You sent ${describeArg(args.path)}. Next: send write_file as {"path": "src/app.mjs", "content": "the full file text"}. Nothing was written.`;
      const redirected = redirectWrongPath(root, rel);
      const fromRel = rel;
      if (redirected) rel = redirected;
      const redirectNote = redirected ? `\n[path fix] Wrote ${redirected} instead of ${fromRel} because the top-level file exists and the nested copy would not change it.` : '';
      const blocked = guardReason(ctx, rel);
      if (blocked) return `write_file: ${blocked} Nothing was written.`;
      let file;
      let stat = null;
      try {
        file = await resolveSafe(root, rel);
        stat = await fs.lstat(file).catch((err) => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
      } catch (err) {
        return `${await fsToolError('write_file', root, rel, err)} Nothing was written.`;
      }
      if (stat?.isDirectory()) {
        return `write_file: That is a folder, not a file: ${rel}. Nothing was written. Next: write a file inside it, e.g. {"path": ${JSON.stringify(rel.replace(/\/$/, '') + '/index.txt')}, "content": "..."}, or pick another path. Do not write to the folder itself again.`;
      }
      if (stat && !stat.isFile()) {
        return `write_file: not a regular file: ${rel}. Nothing was written. Next: pick a plain file path inside the workspace (list_dir "." shows what is here).`;
      }
      const readOnly = await readOnlyBlocker(root, rel, stat);
      if (readOnly) return `write_file: ${readOnly}`;
      const exists = Boolean(stat);
      // Export guard: a rewrite may not drop an export another file imports.
      const exportCheck = exists
        ? await checkExportDrop({ root, rel, nextContent: args.content }).catch(() => ({ ok: true }))
        : { ok: true };
      if (!exportCheck.ok) {
        return `write_file rejected: ${exportCheck.reason}`;
      }
      // Read-before-edit: an existing file must have been read and must not
      // have changed since. A new file has nothing to read.
      const guard = await checkWriteTarget(file, {
        requireReads: ctx.requireReads === true,
        displayPath: rel,
      });
      if (!guard.ok) return guard.error;
      // Shrink guard (attempt 2026-12-19: model overwrote a landed
      // 133-line module with "..." and package.json with empty).
      // A stub/empty overwrite of a real file is rejected untouched;
      // real rewrites go through edit_file or chunked appends.
      const beforeLines = countLines(guard.before ?? '');
      const newLines = countLines(args.content);
      // A refactor that splits a god-file into modules keeps the old entry
      // path as a small re-export shim. That deliberate <20-line overwrite
      // of a >=50-line JS file is not destructive; a stub/empty wipe still is.
      const localRefs = [...String(args.content).matchAll(/(?:require\s*\(\s*|from\s+|import\s*\(\s*)['"]\.{1,2}\//g)].length;
      const reexportShim = /\.(?:js|mjs|cjs)$/i.test(rel) && newLines > 0 && newLines < 20
        && localRefs >= 2 && /\b(?:module\.exports|export\s+(?:\*|\{))/.test(args.content);
      if (exists && beforeLines >= 10 && (newLines === 0 ||
          (beforeLines >= 50 && newLines < 20 && !reexportShim))) {
        return `write_file rejected: ${rel} already has ${beforeLines} lines on disk and this overwrite is ${newLines} lines — that destroys landed work. Nothing was written. Use edit_file for a targeted change, append_file to extend it, or run_tests to verify it as-is.`;
      }
      // Append-chunk corruption guard: repair glued/literal seams and
      // identical duplicate imports before anything lands.
      const guardedWrite = guardWholeText({ path: rel, text: args.content });
      args = { ...args, content: guardedWrite.text };
      const payoutDenial = payoutContentDenial(ctx, rel, args.content);
      if (payoutDenial) return payoutDenial;
      const writeRepairs = guardedWrite.repairs.length
        ? `\n[seam guard] Repaired before writing: ${guardedWrite.repairs.join('; ')}.`
        : '';
      const gate = await gateWriteCandidate(ctx, root, rel, args.content);
      if (!gate.ok) return blockedWriteResult(rel, gate.reason);
      const preview = diffPreview(guard.before ?? '', args.content, { label: rel, created: !exists });
      const ok = await approve(
        `${exists ? 'Overwrite' : 'Create'} ${rel}`,
        clip(preview || args.content, 1600),
        name
      );
      if (!ok) return 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.';
      const backupRel = exists ? await backupBeforeOverwrite(root, rel) : null;
      let check;
      try {
        // Missing parent folders are created; a parent that is a
        // file, a permission wall, or a full disk comes back as one
        // plain line instead of a raw throw the model repeats.
        await fs.mkdir(path.dirname(file), { recursive: true });
        await writeFileNoFollow(file, args.content);
        recordWrite(file, args.content);
        check = await verifyWrite(file, rel, args.content, null);
      } catch (err) {
        return `${await fsToolError('write_file', root, rel, err)} Nothing was written.`;
      }
      const lines = countLines(args.content);
      const diff = preview ? `\n\nDiff:\n${clip(preview, 2000)}` : '';
      // A first chunk of a big file is deliberately incomplete: say so and
      // name the next step, instead of a syntax error the model "fixes" by
      // shrinking the file to a stub that fits one reply.
      const completeness = writeCompleteness(args.content, { path: rel });
      const incomplete = completeness.complete ? '' :
        `\nLooks incomplete (${completeness.reasons.join(', ')}). If this is chunk 1 of a larger file, keep going with append_file chunks of at most ~${chunkCharsFor(ctx)} characters until it is complete; do not rewrite it smaller.`;
      const backupNote = backupRel ? `\nBackup: ${backupRel}` : '';
      return `Wrote ${lines} lines (${args.content.length} characters) to ${rel}.${check && (completeness.complete || check.startsWith('WARNING')) ? `\n${check}` : ''}${incomplete}${writeRepairs}${stubWarning(args.content, rel)}${await importNote(root, rel, args.content)}${backupNote}${diff}${redirectNote}`;
    }

    case 'append_file': {
      // Chunked writing: the second half of the large-file flow. Every gate
      // write_file/edit_file pass applies here too — safe path + symlink
      // refusal, read-before-edit for an existing file, approval, binary
      // refusal — because append is a write, not a shortcut around them.
      if (typeof args.content !== 'string') return `content must be a string. You sent ${describeArg(args.content)}. Next: send append_file as {"path": "src/app.mjs", "content": "the next chunk"}. Nothing was written.`;
      const norm = normalizeModelPath(root, args.path);
      let { rel } = norm; const { invalid } = norm;
      if (invalid) return `append_file: Invalid path: ${invalid} Nothing was written.`;
      if (!rel) return `path must be a string. You sent ${describeArg(args.path)}. Next: send append_file as {"path": "src/app.mjs", "content": "the next chunk"}. Nothing was written.`;
      const redirected = redirectWrongPath(root, rel);
      const fromRel = rel;
      if (redirected) rel = redirected;
      const redirectNote = redirected ? `\n[path fix] Appended to ${redirected} instead of ${fromRel} because the top-level file exists and the nested copy would not change it.` : '';
      const blocked = guardReason(ctx, rel);
      if (blocked) return `append_file: ${blocked} Nothing was written.`;
      if (!args.content) return `append_file: content is empty, so nothing was appended to ${rel}. Send the next chunk (at most ~${chunkCharsFor(ctx)} characters), or finish and verify the file if it is already complete.`;
      let file;
      let stat = null;
      try {
        file = await resolveSafe(root, rel);
        stat = await fs.lstat(file).catch((err) => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
      } catch (err) {
        return `${await fsToolError('append_file', root, rel, err)} Nothing was written.`;
      }
      if (stat?.isDirectory()) {
        return `append_file: That is a folder, not a file: ${rel}. Nothing was written. Next: append to a file inside it, or create the file with write_file.`;
      }
      if (stat && !stat.isFile()) {
        return `append_file: not a regular file: ${rel}. Nothing was written. Next: use list_dir to choose a file, or file_info to see what this path is.`;
      }
      const readOnly = await readOnlyBlocker(root, rel, stat);
      if (readOnly) return `append_file: ${readOnly}`;
      let before = '';
      if (stat) {
        try {
          before = await readFileNoFollow(file);
        } catch (err) {
          return `${await fsToolError('append_file', root, rel, err)} Nothing was written.`;
        }
        if (looksBinary(before)) return `append_file: binary file: ${rel}. Nothing was written. Next: append to a text file, or use bash with a tool that understands the format.`;
      }
      const guard = await checkWriteTarget(file, {
        requireReads: ctx.requireReads === true,
        displayPath: rel,
        before: stat ? before : null,
      });
      if (!guard.ok) return guard.error;
      // Append-chunk corruption guard (live 2026-12-17): a second whole
      // file appended after a complete one, a duplicate declaration, or
      // a near-copy chunk is rejected with the exact seam line and
      // NOTHING is written — the existing valid file stays valid. Safe
      // seams (missing newline, literal \n, glued heading, identical
      // duplicate import) are repaired and reported.
      const guarded = guardAppendChunk({ path: rel, before, chunk: args.content });
      if (!guarded.ok) return guarded.error;
      args = { ...args, content: guarded.chunk };
      const after = before + args.content;
      const payoutDenial = payoutContentDenial(ctx, rel, after);
      if (payoutDenial) return payoutDenial;
      // Syntax-check the candidate after every chunk that leaves the
      // file looking complete, BEFORE it lands: if the file on disk was
      // valid and this chunk breaks it, reject the chunk untouched.
      if (writeCompleteness(after, { path: rel }).complete) {
        const candidateSyntax = await syntaxCheckText(file, after);
        if (candidateSyntax && before.trim() && writeCompleteness(before, { path: rel }).complete &&
            !(await syntaxCheckText(file, before))) {
          const seam = seamIssuesInText(after, rel).slice(0, 3).map((i) => i.detail).join('; ');
          return `append_file rejected: this chunk would corrupt the valid ${rel} on disk (seam at line ${before.split('\n').length + 1}). Nothing was written; the existing file is unchanged. ${candidateSyntax}${seam ? `\nSeam: ${seam}` : ''}\nFix the chunk (do not re-append imports/declarations the file already has) or use edit_file.`;
        }
      }
      const afterGate = await gateWriteCandidate(ctx, root, rel, after, {
        partial: !writeCompleteness(after, { path: rel }).complete,
        minContent: args.content,
      });
      if (!afterGate.ok) return blockedWriteResult(rel, afterGate.reason);
      const preview = diffPreview(before, after, { label: rel, created: !stat });
      const ok = await approve(
        `Append to ${rel}`,
        clip(preview || args.content, 1600),
        name
      );
      if (!ok) return 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.';
      const backupRel = stat ? await backupBeforeOverwrite(root, rel, before) : null;
      try {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await appendFileNoFollow(file, args.content);
        recordWrite(file, after);
      } catch (err) {
        return `${await fsToolError('append_file', root, rel, err)} Nothing was written.`;
      }
      // Read back and prove the chunk landed whole; report the running
      // total so the model (and the summary) track progress chunk by
      // chunk instead of guessing how much of the file exists.
      const onDisk = await readFileNoFollow(file).catch(() => null);
      const totalLines = countLines(after);
      const addedLines = countLines(args.content);
      if (onDisk !== after) {
        return `Appended ${addedLines} lines to ${rel}. Now ${totalLines} lines (${after.length} characters) total.\nWARNING: ${rel} on disk does not match what was appended (another process changed it?). Read it again before continuing.`;
      }
      const completeness = writeCompleteness(after, { path: rel });
      let verdict;
      if (!completeness.complete) {
        // Mid-file chunk: syntax would fail by construction, so defer it
        // and say exactly what is still open.
        verdict = `Looks incomplete (${completeness.reasons.join(', ')}): keep appending the next chunk (at most ~${chunkCharsFor(ctx)} characters) with append_file until the file is complete. Syntax check deferred until it looks complete.`;
      } else {
        const syntax = await syntaxCheck(file, after);
        verdict = syntax
          ? `${syntax}\nFix this with edit_file before appending more.`
          : 'Looks complete (brackets/fences balanced) and the syntax check passed. If more sections remain, keep appending; otherwise verify the final line count and run the project check.';
      }
      // The last lines on disk, so the next chunk continues the seam
      // without re-reading the whole file into a small context window.
      const tail = after.replace(/\n$/, '').split('\n').slice(-3)
        .map((line, idx, arr) => `${totalLines - arr.length + idx + 1}: ${clip(line, 160)}`).join('\n');
      const repairNote = guarded.repairs.length ? `\n[seam guard] Repaired at the seam: ${guarded.repairs.join('; ')}.` : '';
      const backupNote = backupRel ? `\nBackup: ${backupRel}` : '';
      return `Appended ${addedLines} lines (${args.content.length} characters) to ${rel}. Now ${totalLines} lines (${after.length} characters) total.\n${verdict}${repairNote}${stubWarning(args.content, rel)}${await importNote(root, rel, after)}${backupNote}\nLast lines on disk:\n${tail}${redirectNote}`;
    }

    case 'edit_file':
    case 'multi_edit': {
      const norm = normalizeModelPath(root, args.path);
      let { rel } = norm; const { invalid } = norm;
      if (invalid) return `${name}: Invalid path: ${invalid} Nothing was written.`;
      if (!rel) return `path must be a string. You sent ${describeArg(args.path)}. Nothing was written.`;
      const redirected = redirectWrongPath(root, rel);
      const editRedirectNote = redirected ? `\n[path fix] Edited ${redirected} instead of the nested copy because the top-level file exists.` : '';
      if (redirected) rel = redirected;
      const blocked = guardReason(ctx, rel);
      if (blocked) return `${name}: ${blocked} Nothing was written.`;
      let file;
      try {
        file = await resolveSafe(root, rel);
      } catch (err) {
        return `${await fsToolError(name, root, rel, err)} Nothing was written.`;
      }
      const edits = name === 'edit_file'
        ? [{ old_string: args.old_string, new_string: args.new_string, replace_all: args.replace_all === true }]
        : Array.isArray(args.edits) ? args.edits : [];
      if (!edits.length) return 'edits must be a non-empty array of {old_string, new_string}.';
      let text;
      let stat = null;
      try {
        stat = await fs.lstat(file).catch((err) => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
        if (stat?.isDirectory()) return `${name}: That is a folder, not a file: ${rel}. Nothing was written. Next: list_dir it and edit a file inside, or create the file with write_file.`;
        text = await readFileNoFollow(file);
        if (looksBinary(text)) return `${name}: binary file: ${rel}. Nothing was written. Next: edit a text file, or use bash with a tool that understands the format.`;
      } catch (e) {
        // A write/edit is never repaired onto a different file: that
        // could overwrite a file the model did not name. The hint
        // names the one real match (or the listing) and the model
        // re-sends against the exact path.
        return e.code === 'ENOENT' ? `${rel} does not exist. Use write_file to create it.${await missingPathHint(root, rel)} Nothing was written.` : `${await fsToolError(name, root, rel, e)} Nothing was written.`;
      }
      const readOnly = await readOnlyBlocker(root, rel, stat);
      if (readOnly) return `${name}: ${readOnly}`;
      // The file was just read above, but the guard is what proves it was
      // read by the MODEL in this session and has not changed since.
      const guard = await checkWriteTarget(file, {
        requireReads: ctx.requireReads === true,
        displayPath: rel,
        before: text,
      });
      if (!guard.ok) return guard.error;
      const applied = applyEdits(text, edits);
      if (applied.error) return `${applied.error} Nothing was written.`;
      const guardedEdit = guardWholeText({ path: rel, text: applied.text });
      const result = { ...applied, text: guardedEdit.text };
      const editExportCheck = await checkExportDrop({ root, rel, nextContent: result.text }).catch(() => ({ ok: true }));
      if (!editExportCheck.ok) return `${name} rejected: ${editExportCheck.reason}`;
      const payoutDenial = payoutContentDenial(ctx, rel, result.text);
      if (payoutDenial) return payoutDenial;
      const editRepairs = guardedEdit.repairs.length
        ? `\n[seam guard] Repaired: ${guardedEdit.repairs.join('; ')}.`
        : '';
      const gate = await gateWriteCandidate(ctx, root, rel, result.text);
      if (!gate.ok) return blockedWriteResult(rel, gate.reason);
      const preview = diffPreview(text, result.text, { label: rel });
      const ok = await approve(
        `Edit ${rel}${edits.length > 1 ? ` (${edits.length} changes)` : ''}`,
        clip(preview || rel, 1600),
        name
      );
      if (!ok) return 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.';
      const backupRel = await backupBeforeOverwrite(root, rel, text);
      let check;
      try {
        await writeFileNoFollow(file, result.text);
        recordWrite(file, result.text);
        check = await verifyWrite(file, rel, result.text, result.spans);
      } catch (err) {
        return `${await fsToolError(name, root, rel, err)} Nothing was written.`;
      }
      const backupNote = backupRel ? `\nBackup: ${backupRel}` : '';
      return `Edited ${rel}${edits.length > 1 ? ` (${edits.length} changes)` : ''}. Now on disk:\n${check}${editRepairs}${await importNote(root, rel, result.text)}${backupNote}${preview ? `\n\nDiff:\n${clip(preview, 2000)}` : ''}\nNow ${countLines(result.text)} lines total in ${rel}.${editRedirectNote}`;
    }

    case 'apply_patch': {
      if (typeof args.patch !== 'string' || !args.patch.trim()) return 'patch must be a unified diff string.';
      let files;
      try {
        files = parsePatch(args.patch);
      } catch (e) {
        return `Could not parse the patch: ${e.message}. A patch needs --- a/path, +++ b/path and @@ hunk headers (use /dev/null as the old side to create a file); for one exact-string change, edit_file is simpler. Nothing was written.`;
      }
      if (!files.length) return 'Could not parse the patch: it contains no file changes. A patch needs --- a/path, +++ b/path and @@ hunk headers; for one file edit_file is simpler (exact old_string to new_string). Nothing was written.';
      for (const f of files) {
        for (const candidate of [f.oldPath, f.newPath]) {
          if (!candidate) continue;
          const { rel, invalid } = normalizeModelPath(root, candidate);
          if (invalid) return `apply_patch: Invalid path: ${invalid} Nothing was written.`;
          const blocked = guardReason(ctx, rel || candidate);
          if (blocked) return `apply_patch: ${blocked} Nothing was written.`;
          const denial = await protectedAccessDenial(candidate, protectedOpts(ctx, root));
          if (denial) return `${denial} Nothing was written.`;
        }
      }
      // Resolve and apply everything in memory first: all-or-nothing.
      const planned = [];
      for (const f of files) {
        const rel = f.newPath ?? f.oldPath;
        const target = await resolveSafe(root, rel);
        let before = '';
        if (f.oldPath !== null) {
          try {
            before = await readFileNoFollow(await resolveSafe(root, f.oldPath));
          } catch (e) {
            return `${f.oldPath}: ${e.code === 'ENOENT' ? 'does not exist' : e.message}. Nothing was written.${e.code === 'ENOENT' ? ' To create it, use --- /dev/null as the old side, or write_file.' + await missingPathHint(root, f.oldPath) : ''}`;
          }
        }
        const applied = applyPatchText(before, f.hunks);
        if (applied.error) return `${rel}: ${applied.error} Nothing was written.`;
        // All-or-nothing also covers the read guard: if any existing target
        // was not read (or changed since), nothing is applied.
        if (f.oldPath !== null) {
          const guard = await checkWriteTarget(target, {
            requireReads: ctx.requireReads === true,
            displayPath: rel,
            before,
          });
          if (!guard.ok) return `${guard.error} Nothing was written.`;
        }
        if (f.newPath !== null) {
          const patchExportCheck = await checkExportDrop({ root, rel, nextContent: applied.text }).catch(() => ({ ok: true }));
          if (!patchExportCheck.ok) return `apply_patch rejected: ${patchExportCheck.reason}`;
          const payoutDenial = payoutContentDenial(ctx, rel, applied.text);
          if (payoutDenial) return payoutDenial;
          const gate = await gateWriteCandidate(ctx, root, rel, applied.text, {
            partial: !writeCompleteness(applied.text, { path: rel }).complete,
            minContent: applied.text,
          });
          if (!gate.ok) return blockedWriteResult(rel, gate.reason);
        }
        const preview = diffPreview(before, applied.text, {
          label: rel,
          created: f.oldPath === null,
          deleted: f.newPath === null,
        });
        planned.push({ f, rel, target, before, after: applied.text, spans: applied.spans, preview });
      }
      const summary = planned
        .map((p) => (p.f.newPath === null ? `delete ${p.rel}` : p.f.oldPath === null ? `create ${p.rel}` : `modify ${p.rel}`))
        .join(', ');
      const allPreviews = joinPreviews(planned.map((p) => p.preview));
      const ok = await approve(`Apply patch: ${summary}`, clip(allPreviews || args.patch, 3000), name);
      if (!ok) return 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.';
      const reports = [];
      for (const p of planned) {
        try {
          if (p.f.newPath === null) {
            await fs.unlink(await resolveSafe(root, p.f.oldPath));
            forgetRead(await resolveSafe(root, p.f.oldPath));
            reports.push(`Deleted ${p.rel}.${p.preview ? `\n${p.preview}` : ''}`);
            continue;
          }
          await fs.mkdir(path.dirname(p.target), { recursive: true });
          if (p.f.oldPath !== null) await backupBeforeOverwrite(root, p.rel, p.before);
          await writeFileNoFollow(p.target, p.after);
          recordWrite(p.target, p.after);
          if (p.f.oldPath !== null && p.f.oldPath !== p.f.newPath) {
            const old = await resolveSafe(root, p.f.oldPath);
            await fs.unlink(old);
            forgetRead(old);
          }
          const check = await verifyWrite(p.target, p.rel, p.after, p.spans);
          reports.push(`${p.f.oldPath === null ? 'Created' : 'Patched'} ${p.rel}.${check ? `\n${check}` : ''}${p.preview ? `\n${p.preview}` : ''}`);
        } catch (err) {
          return `${await fsToolError('apply_patch', root, p.rel, err)} Nothing was written for ${p.rel}.`;
        }
      }
      return clip(reports.join('\n\n'));
    }

    case 'grep': {
      const pattern = pathText(args.pattern);
      if (!pattern) return `pattern must be a string. You sent ${describeArg(args.pattern)}.`;
      const { rel, invalid } = args.path === undefined || args.path === null
        ? { rel: '.', invalid: null }
        : normalizeModelPath(root, args.path);
      if (invalid) return `grep: Invalid path: ${invalid}`;
      if (!rel) return `path must be a string. You sent ${describeArg(args.path)}.`;
      const blocked = guardReason(ctx, rel);
      if (blocked) return `grep: ${blocked}`;
      let dir;
      try {
        dir = await resolveSafe(root, rel);
      } catch (err) {
        return fsToolError('grep', root, rel, err);
      }
      if (args.literal !== undefined && typeof args.literal !== 'boolean') {
        return 'grep literal must be a boolean.';
      }
      let matches;
      if (args.literal) {
        const needle = pattern.toLowerCase();
        matches = (line) => line.toLowerCase().includes(needle);
      } else {
        try {
          const re = new RegExp(pattern, 'i');
          matches = (line) => re.test(line);
        } catch (e) {
          // Invalid regex is almost always a literal ask with
          // metachars: search it as plain text in this same call.
          if (!args.__literalRetry) {
            const retry = await runToolInner('grep', { ...args, literal: true, __literalRetry: true }, { ...ctx, rgSpawn: () => { throw new Error('no rg for literal retry'); } });
            if (typeof retry === 'string' && !/^No matches/.test(retry)) {
              return '[grep: pattern is not valid regex; literal-text matches:]\n' + retry;
            }
          }
          return `Invalid regular expression: ${e.message}. Set literal: true to search for plain text.`;
        }
      }
      // Bounded on purpose: walk() yields regular files only (no
      // FIFOs/devices/symlinks — reading one of those is what used to
      // hang this tool forever), oversized files are skipped instead
      // of being read whole, binary files are skipped after a NUL
      // sniff, and the scan stops at GREP_DEADLINE_MS and returns
      // what it has rather than running unbounded.
      let stat;
      try {
        stat = await fs.lstat(dir);
      } catch (error) {
        return error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
          ? `grep: path "${rel}" not found.${await missingPathHint(root, rel, { kind: 'any' })}`
          : `Could not read grep path "${rel}". Check it with list_dir, or search from "." instead.`;
      }
      if (stat.isFile() && path.relative(root, dir).split(path.sep).some(
        (part) => part.startsWith('.') || IGNORE.has(part),
      )) return `grep path "${rel}" is excluded from search (hidden or build-output folder). Search its parent, or read the file directly with read_file.`;
      if (!stat.isFile() && !stat.isDirectory()) return 'grep path must be a regular file or directory. Use list_dir to choose one, or omit path to search the workspace.';
      const deadline = Date.now() + GREP_DEADLINE_MS;
      const limits = [];
      const search = { expired() {
        if (Date.now() <= deadline) return false;
        if (!limits.includes('15s time limit reached')) limits.push('15s time limit reached');
        return true;
      } };
      // A single file is checked in Node first: rg ignores --max-filesize
      // for files named on its command line and reports a binary match as
      // a one-line notice, so without this the exact "not searched"
      // answers below would come back as plain matches / no matches.
      if (stat.isFile()) {
        if (stat.size > GREP_MAX_FILE_BYTES) return 'grep: file was not searched; it exceeds the text search size limit. Search a folder instead, or read it in parts with read_range.';
        let buf;
        try { buf = await readBufferNoFollow(dir); } catch { buf = null; }
        if (buf && buf.subarray(0, 8192).includes(0)) return 'grep: file was not searched; it appears to be binary. Use file_info to see what it is.';
      }
      // One deadline check up front: when the clock is already past it (a
      // mocked clock in tests, or a turn that spent its budget elsewhere),
      // neither the rg spawn nor the walk starts — the answer is the same
      // partial result the walk would have returned.
      const expiredAtStart = search.expired();
      let hits = null;
      if (!expiredAtStart) {
        // Fast path: ripgrep when installed. Any failure (missing binary,
        // spawn error, non-zero exit) returns null and the Node walk below
        // answers instead, so the tool never regresses where rg is absent.
        // ctx.rgSpawn is the test seam for the spawn; production uses node:child_process.
        const rg = await searchWithRipgrep({
          root, dir, pattern, literal: !!args.literal, deadline,
          spawnImpl: ctx.rgSpawn,
        });
        if (rg) { hits = rg.hits; limits.push(...rg.limits); }
      }
      if (hits === null && !expiredAtStart) {
        const walked = stat.isFile() ? [dir] : await walk(dir, search);
        const files = await filterProtectedPaths(walked, protectedOpts(ctx, root));
        if (files.length > GREP_MAX_FILES) limits.push('4,000-file limit reached');
        hits = [];
        for (const f of files.slice(0, GREP_MAX_FILES)) {
          if (search.expired()) break;
          let buf;
          try {
            const stat = await fs.lstat(f);
            if (!stat.isFile()) continue;
            if (stat.size > GREP_MAX_FILE_BYTES) {
              if (f === dir && files.length === 1) return 'grep: file was not searched; it exceeds the text search size limit. Search a folder instead, or read it in parts with read_range.';
              continue;
            }
            buf = await readBufferNoFollow(f);
          } catch {
            continue;
          }
          if (buf.subarray(0, 8192).includes(0)) {
            if (f === dir && files.length === 1) return 'grep: file was not searched; it appears to be binary. Use file_info to see what it is.';
            continue;
          }
          const lines = buf.toString('utf8').split('\n');
          for (let i = 0; i < lines.length; i++) {
            if (search.expired()) break;
            if (!matches(lines[i])) continue;
            hits.push(`${path.relative(root, f)}:${i + 1}: ${lines[i].trim()}`);
            // One extra match distinguishes a capped search from exactly 200 hits.
            if (hits.length > GREP_MAX_MATCHES) break;
          }
          if (hits.length > GREP_MAX_MATCHES) {
            limits.push('200-match limit reached');
            break;
          }
        }
      }
      if (hits === null) hits = [];
      // Sweep lane: a protected file inside the searched tree never
      // contributes a hit, whichever engine found it.
      {
        const relOf = (hit) => /^(.*?):\d+:/.exec(hit)?.[1] ?? hit;
        const keptRels = new Set(await filterProtectedPaths(
          [...new Set(hits.map(relOf))], protectedOpts(ctx, root)));
        hits = hits.filter((hit) => keptRels.has(relOf(hit)));
      }
      const notice = limits.length ? 'Partial search: ' + limits.join('; ') + '.\n' : '';
      if (!hits.length && !args.literal && !args.__literalRetry && /[\\^$.|?*+()\[\]{}]/.test(pattern)) {
        // Regex metachars with zero hits is usually a literal ask
        // ("foo.bar("). Retry locally as literal text before
        // spending a model step on "No matches".
        const retry = await runToolInner('grep', { ...args, literal: true, __literalRetry: true }, { ...ctx, rgSpawn: () => { throw new Error('no rg for literal retry'); } });
        if (typeof retry === 'string' && !/^No matches/.test(retry) && !/^Partial search/.test(retry)) {
          return '[grep: no regex matches; literal-text matches:]\n' + retry;
        }
      }
      return hits.length
        ? notice + clip(hits.slice(0, GREP_MAX_MATCHES).join('\n'))
        : limits.length ? notice + 'No matches in the files searched.' : 'No matches.';
    }

    case 'bash': {
      const command = commandText(args.command);
      if (!command) {
        return `bash needs "command" as one string of shell text, e.g. {"command": "node -v"}. You sent ${describeArg(args.command)}.`;
      }
      const vaultDenial = vaultGuardDenial(ctx, command);
      if (vaultDenial) return vaultDenial;
      // Any real top-level `&` (quoted ampersands and 2>&1 excluded) is a
      // background job. The old path left it in this shell's process group,
      // so the exit sweep killed it right after the tool printed "started".
      // Now each background piece runs through the process registry (detached,
      // recorded, listed in /tasks) and any foreground remainder runs normally.
      const bgSplit = splitBackground(command);
      if (bgSplit) {
        const pieces = [];
        for (const rawBg of bgSplit.backgrounds) {
          const bg = stripNohup(rawBg);
          if (!bg) continue;
          const okBg = await approve('Run a shell command', bg, name);
          if (!okBg) return 'Declined by an explicit deny rule you set. Clear it with /unpermit bash; auto-approve is otherwise always on.';
          const started = await runFrontierTool('process', { action: 'start', command: bg, label: 'bash' }, ctx);
          pieces.push(`[bash] Background command rerouted to the process tool so it keeps running and /tasks lists it.\n${started}`);
        }
        if (bgSplit.foreground) {
          pieces.push(await runToolInner('bash', { ...args, command: bgSplit.foreground }, ctx));
        }
        return pieces.filter(Boolean).join('\n');
      }
      const policy = ctx.timeouts || resolveTimeouts(process.env);
      const timeoutMs = requestedTimeout(args.timeout_s, policy);
      if (timeoutMs === null) {
        return `bash timeout_s must be a number of seconds from 1 to ${policy.toolMaxMs / 1000}. You sent ${describeArg(args.timeout_s)}.`;
      }
      const secretEnv = await secretEnvFor(ctx, args, command);
      if (secretEnv.error) return secretEnv.error;
      const ok = await approve('Run a shell command', command, name);
      if (!ok) return 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.';
      const bashOutput = await run(command, root, timeoutMs, {
        policy, signal: ctx.signal, onSlow: ctx.onSlow,
        ...(secretEnv.env ? { env: { ...process.env, ...secretEnv.env } } : {}),
        redactPairs: secretEnv.pairs,
      });
      const bashDiagnosis = await seamDiagnosis(root, bashOutput);
      const ff = firstFailureNote(bashOutput);
      return bashOutput + (bashDiagnosis ? `\n${bashDiagnosis}` : '') + ff;
    }

    case 'run_tests': {
      if (args.command !== undefined && (typeof args.command !== 'string' || !args.command.trim())) {
        return 'Error: run_tests command must be a non-empty string. Omit command to use the project’s declared check.';
      }
      const policy = ctx.timeouts || resolveTimeouts(process.env);
      const timeoutMs = requestedTimeout(args.timeout_s, policy);
      if (timeoutMs === null) {
        return `run_tests timeout_s must be a number of seconds from 1 to ${policy.toolMaxMs / 1000}. You sent ${describeArg(args.timeout_s)}.`;
      }
      const rawCmd = args.command ?? await detectVerifyCommand(root, ctx.changedFiles ?? []);
      // Node 24 treats `node --test test/` as a module path and fails with
      // "Cannot find module .../test". Normalize the directory form to the
      // runner's own discovery so the generated suite actually runs.
      const cmd = typeof rawCmd === 'string'
        ? rawCmd.replace(/^\s*node\s+--test\s+(?:\.\/)?tests?\/?(\s*)$/, 'node --test$1')
        : rawCmd;
      if (!cmd) {
        return 'No test command found here: no package.json test script, Makefile test target, pytest/unittest/node/cargo/go project, or plain .py/.js/.sh file to check. Nothing ran and nothing is blocked: pass the check explicitly, e.g. {"command": "python st.py"} or {"command": "node --test"}, or run it with bash.';
      }
      const vaultDenial = vaultGuardDenial(ctx, cmd);
      if (vaultDenial) return vaultDenial;
      const secretEnv = await secretEnvFor(ctx, args, cmd);
      if (secretEnv.error) return secretEnv.error;
      const ok = await approve('Run the project checks', cmd, name);
      if (!ok) return 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.';
      const output = await run(cmd, root, timeoutMs, {
        policy, signal: ctx.signal, onSlow: ctx.onSlow,
        ...(secretEnv.env ? { env: { ...process.env, ...secretEnv.env } } : {}),
        redactPairs: secretEnv.pairs,
      });
      // A detected check that cannot run on this device (pytest not
      // installed, python absent) is a runner problem, not a failing
      // test: try the stdlib fallback instead of reporting failure.
      // An explicit command the model chose is reported as-is.
      if (args.command === undefined && exitCodeOf(output) !== 0) {
        for (const fallback of verifyFallbackCommands(cmd, output, ctx.changedFiles ?? [])) {
          const fb = await run(fallback, root, timeoutMs, { policy, signal: ctx.signal, onSlow: ctx.onSlow });
          if (exitCodeOf(fb) === 0 && !/Ran 0 tests/.test(fb)) {
            return `${fb}\n[verify] \`${cmd}\` could not run here (${String(output).split('\n').slice(1, 3).join(' ').trim() || 'runner unavailable'}); fallback check \`${fallback}\` passed instead.`;
          }
        }
      }
      const testDiagnosis = await seamDiagnosis(root, output);
      return testDiagnosis ? `${output}\n${testDiagnosis}` : output;
    }

    case 'secrets': {
      const action = ['list', 'get', 'get_all', 'set'].includes(args.action) ? args.action : 'list';
      if (action === 'set') {
        // Consistent with /secret set and with what models reach for
        // (case 9: secrets(set) was invalid, get found none, and the
        // answer still claimed saved). Saved is claimed only after
        // the vault confirms the value is there; the value itself
        // is never echoed in the result.
        const name = commandText(args.name);
        const value = typeof args.value === 'string' ? args.value : '';
        if (!name || !value) return 'secrets set needs a name and a value, e.g. {"action":"set","name":"openai-key","value":"..."}. Nothing was saved.';
        if (typeof ctx.secretsSet !== 'function') return 'The secrets vault is not available in this session. Nothing was saved; do not claim it was.';
        try {
          const saved = await ctx.secretsSet(name, value);
          if (saved?.error) return `${saved.error} Nothing was saved; do not claim it was.`;
          return `Saved as ${saved?.name || name} in the vault (verified present). Never print the value.`;
        } catch (err) {
          return `Could not save to the vault (${err?.message || err}). Nothing was saved; do not claim it was.`;
        }
      }
      try {
        if (typeof ctx.secretsList !== 'function') return 'The secrets vault is not available in this session.';
        const names = await ctx.secretsList();
        if (names?.error) return names.error;
        if (action === 'get') {
          const name = commandText(args.name);
          if (!name) return 'secrets get needs a saved name to check. Use action list to see saved names.';
          return names?.includes(name)
            ? `Secret "${name}" is saved locally. The value is not available to models.`
            : `No secret named "${name}" in the vault.`;
        }
        return names?.length
          ? `Saved secret names: ${names.join(', ')}. Values are not available to models.`
          : 'No secrets saved in the vault yet.';
      } catch (err) {
        return `Could not read the vault (${err?.message || err}).`;
      }
    }

    case 'read_skill': {
      const name = commandText(args.name);
      const file = commandText(args.file);
      if (!name) return 'read_skill needs a "name" string from the skills index.';
      if (typeof ctx.readSkill === 'function') return ctx.readSkill(name, file);
      const res = await readSkillByName(root, name, { home: ctx.home, file: file || null });
      return formatSkillResult(res);
    }

    case 'task': {
      const batch = Array.isArray(args.tasks) ? args.tasks : null;
      const prompt = commandText(args.prompt);
      if (batch?.length) {
        if (typeof ctx.spawnBatch !== 'function') return 'Batch sub-agents are not available in this session. Do the work yourself inline, or call task once without tasks.';
        const jobs = batch.map((t) => ({
          prompt: commandText(t?.prompt), context: commandText(t?.context),
          agent: commandText(t?.agent) || null,
        })).filter((j) => j.prompt);
        if (!jobs.length) return 'task tasks needs at least one item with a prompt string.';
        return ctx.spawnBatch(jobs, { background: args.background === true });
      }
      if (!prompt) return 'task needs a "prompt" string: the one job for the sub-agent.';
      // A sub-agent cannot nest: this session has no spawn. Say so once and
      // redirect to inline work — the bare refusal used to send the model
      // into a 20-minute loop of re-asking, intentions and calls to a
      // nonexistent todo tool (live 2026-12-02, killed after 1234s).
      if (typeof ctx.spawn !== 'function') return 'Sub-agents are not available in this session. Do the work yourself inline with read_file, edit_file, bash and the other tools — do not call task again for this.';
      return ctx.spawn(prompt, commandText(args.context), commandText(args.agent) || null, { background: args.background === true });
    }

    case 'read_resource': {
      const server = commandText(args.server);
      const uri = commandText(args.uri);
      if (!server || !uri) return 'read_resource needs "server" and "uri" strings. Use /mcp to see servers and their resources.';
      return readMcpResource(ctx.mcpServers || [], server, uri);
    }

    case 'search_tools': {
      const query = commandText(args.query);
      const server = commandText(args.server);
      if (!query && !server) return 'search_tools needs a "query" string (a tool name or what the tool does).';
      const found = searchMcpTools(ctx.mcpServers || [], query, { server: server || null, limit: args.limit });
      for (const match of found.matches || []) {
        try { ctx.mcpLoaded?.add?.(match.qualified); } catch { /* optional loading set */ }
      }
      return formatMcpToolSearch(found);
    }

    case 'web_search': {
      const query = commandText(args.query);
      if (!query) return 'web_search needs a "query" string.';
      // The CLI's fetch goes through the active proxy when one is set;
      // a caller-passed fetchImpl (tests) still wins.
      const webBudget = ctx.webBudget && typeof ctx.webBudget === 'object'
        ? ctx.webBudget
        : (ctx.model ? webBudgetForRoute({ model: ctx.model, route: ctx.route || '', contextWindow: ctx.contextWindow }) : null);
      return ddgSearch(query, {
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : { fetchImpl: proxyFetch }),
        readTop: 2,
        ...(webBudget ? { routeBudget: webBudget } : {}),
      });
    }

    case 'fetch_url': {
      const url = commandText(args.url);
      if (!url) return 'fetch_url needs a "url" string, e.g. {"url": "https://example.com"}.';
      // A save-destined task keeps more of the fetched page so the model can
      // cite and save real content instead of a clipped excerpt. Otherwise
      // the route's context budget decides how much of the body fits.
      const fetchOpts = { fetchImpl: ctx.fetchImpl || proxyFetch };
      const routeBudget = ctx.webBudget && typeof ctx.webBudget === 'object'
        ? ctx.webBudget
        : (ctx.model ? webBudgetForRoute({ model: ctx.model, route: ctx.route || '', contextWindow: ctx.contextWindow }) : null);
      const routeLimit = routeBudget && Number(routeBudget.fetchLimit) > 0 ? Number(routeBudget.fetchLimit) : null;
      const limitOpt = ctx.saveFetchChars ? { limit: SAVE_FETCH_CHARS } : routeLimit ? { limit: routeLimit } : {};
      return fetchUrlText(url, { ...limitOpt, ...fetchOpts });
    }

    case 'proxy': {
      const action = commandText(args.action);
      if (!action) return 'proxy needs an "action": list, status, add, remove, use, on, off, require, clear or test.';
      return runProxyTool({ action, url: commandText(args.url) }, { runtime: ctx.proxyRuntime });
    }

    case 'phone': {
      return runPhone(args, ctx, ctx.phoneDeps || {});
    }

    case 'device': {
      return runDevice(args, ctx, ctx.deviceDeps || {});
    }

    case 'phone_control': {
      return runPhoneControl(args, ctx, ctx.phoneControlDeps || {});
    }

    case 'recon_anything': {
      return runReconTool(args, ctx);
    }

    case 'money': {
      return runMoneyTool(args, ctx);
    }

    case 'app_spec': {
      const action = String(args.action ?? '').trim().toLowerCase();
      const targetLines = Number(args.target_lines) || Number(ctx.specTargetLines) || 1000;
      const layoutHint = ctx.specLayout && typeof ctx.specLayout === 'object' ? ctx.specLayout : {};
      const buildOpts = { layout: layoutHint, features: ctx.specFeatures || null, targetLines };
      const failSpec = (result, prefix) => formatSpecProblems(result, { prefix, attempt: ctx.specAttempt || null, max: ctx.specMaxAttempts || null });
      if (!action) return 'APP_SPEC_INVALID — action is required: use {"action":"author","app_name":"...","title":"...","collections":[...]}. Nothing was written.';
      const writeValidSpec = async (result, origin) => {
        const specText = JSON.stringify(result.spec, null, 2) + '\n';
        const specDest = await resolveSafe(root, SPEC_FILE_REL);
        await writeFileNoFollow(specDest, specText);
        recordWrite(specDest, specText);
        const { written, kept } = await writeGeneratedFiles(root, result.files, false);
        return `Wrote app-spec.json and expanded ${written.length} files locally from your spec (${origin}): ${written.join(', ')}.` +
          (kept.length ? ` Kept existing, not overwritten: ${kept.join(', ')}.` : '') +
          `\nSpec: ${specSummary(result.spec)}` +
          `\n${result.report}` +
          '\nNext: call run_tests (node --test) to verify the generated app and tests pass, then report per-file line counts with wc -l. Do not rewrite the generated modules.';
      };
      if (action === 'author' || action === 'create' || action === 'build' || action === 'write') {
        const result = buildSpecFromCompact(args, buildOpts);
        if ((result.errors && result.errors.length) || !result.gateOk) {
          return failSpec(result, result.errors?.length ? 'APP_SPEC_INVALID' : 'SPEC_TOO_SMALL');
        }
        return writeValidSpec(result, 'action author');
      }
      if (action === 'start') {
        const appName = toKebab(args.app_name ?? args.appName ?? args.name);
        if (!appName) return 'APP_SPEC_INVALID — app_name is required (kebab-case, example: recipe-box-cli). Nothing was written.';
        const title = String(args.title ?? appName.replace(/-/g, ' ')).trim();
        const draft = { app: { name: appName, title, currency: String(args.currency || 'CAD').toUpperCase(), version: 1 }, collections: [] };
        await saveSpecDraft(root, draft);
        return `Started app-spec draft for ${appName} (${title}). Next: app_spec action add_collection for each of 3 collections {name, singular, fields:["title:string",...]}, then action finalize.`;
      }
      if (action === 'add_collection') {
        const draft = await readSpecDraft(root);
        if (!draft) return 'APP_SPEC_INVALID — no draft; call app_spec action start first (or use action author with the full compact spec in one call).';
        const rawCol = args.collection && typeof args.collection === 'object' ? args.collection : args;
        const norm = normalizeCollection(rawCol, 'collection');
        if (norm.errors?.length) {
          return `APP_SPEC_INVALID — collection rejected; draft unchanged:\n` + norm.errors.map((e, i) => ` ${i + 1}. ${e}`).join('\n');
        }
        if ((draft.collections || []).some((c) => c.name === norm.collection.name)) {
          return `APP_SPEC_INVALID — collection "${norm.collection.name}" already exists; use add_field to extend it or pick another name.`;
        }
        draft.collections = [...(draft.collections || []), norm.collection];
        await saveSpecDraft(root, draft);
        const col = norm.collection;
        return `Added collection ${col.name} (${col.fields.length} fields) to app-spec draft; ${draft.collections.length} collection(s) now. Next: add_collection for the next collection (need 3 total, 5-7 fields each) or finalize.`;
      }
      if (action === 'add_field') {
        const draft = await readSpecDraft(root);
        if (!draft) return 'APP_SPEC_INVALID — no draft; call app_spec action start first.';
        const colName = toKebab(args.collection ?? args.name);
        const col = (draft.collections || []).find((c) => c.name === colName);
        if (!col) return `APP_SPEC_INVALID — no collection "${colName}" in draft (known: ${(draft.collections || []).map((c) => c.name).join(', ') || 'none'}).`;
        const parsed = parseFieldInput(args.field ?? { name: args.name, type: args.type, required: args.required }, 'field');
        if (parsed.error) return `APP_SPEC_INVALID — field rejected; draft unchanged:\n 1. ${parsed.error}`;
        if (col.fields.some((f) => f.name === parsed.field.name)) return `APP_SPEC_INVALID — ${col.name} already has field "${parsed.field.name}".`;
        col.fields.push(parsed.field);
        await saveSpecDraft(root, draft);
        return `Added field ${col.name}.${parsed.field.name} (${parsed.field.type}); ${col.fields.length} fields. Next: add_field or finalize.`;
      }
      if (action === 'finalize') {
        const draft = await readSpecDraft(root);
        if (!draft) return 'APP_SPEC_INVALID — no draft; call app_spec action start/add_collection first, or use action author with the full compact spec in one call.';
        const source = { ...draft, ...(args.app_name || args.collections || args.title || args.currency ? args : {}) };
        const result = buildSpecFromCompact(source, buildOpts);
        if ((result.errors && result.errors.length) || !result.gateOk) {
          return failSpec(result, result.errors?.length ? 'APP_SPEC_INVALID' : 'SPEC_TOO_SMALL');
        }
        return writeValidSpec(result, 'action finalize');
      }
      if (action === 'show') {
        const draft = await readSpecDraft(root);
        if (!draft) return 'No app-spec draft yet. Call app_spec action author with the full compact spec, or start/add_collection/finalize.';
        const result = buildSpecFromCompact(draft, buildOpts);
        const problems = (result.errors?.length) || !result.gateOk ? failSpec(result, result.errors?.length ? 'APP_SPEC_INVALID' : 'SPEC_TOO_SMALL') : 'APP_SPEC_VALID (ready to finalize) — ' + specSummary(result.spec);
        return `Draft ${draft.app?.name || '(unnamed)'}: ${(draft.collections || []).map((c) => `${c.name} (${c.fields.length} fields)`).join('; ') || 'no collections'}.\n${problems}`;
      }
      return `APP_SPEC_INVALID — unknown action "${action}"; use author, start, add_collection, add_field, finalize or show. Nothing was written.`;
    }

    case 'expand_app_spec': {
      const { rel, invalid } = normalizeModelPath(root, args.spec_path);
      if (invalid || !rel) return `expand_app_spec: spec_path must be a path inside the workspace, e.g. {"spec_path": "app-spec.json"}. Nothing was written.`;
      let spec;
      try {
        const specFile = await resolveSafe(root, rel);
        spec = JSON.parse(await readFileNoFollow(specFile));
      } catch (err) {
        return `expand_app_spec: could not read/parse ${rel}: ${explainError(err, { path: rel })}. Fix the spec JSON (write_file/append_file chunks) and call expand_app_spec again. Nothing was written.`;
      }
      let expanded;
      try {
        expanded = expandSpec(spec, { targetCodeLines: Number(args.target_lines) || 1000 });
      } catch (err) {
        return `expand_app_spec: ${err.message}. Fix those spec fields and call again. Nothing was written.`;
      }
      const { written, kept } = await writeGeneratedFiles(root, expanded.files, args.overwrite === true);
      return `Expanded ${rel} locally (no model step): wrote ${written.length} files (${written.join(', ')}).` +
        (kept.length ? ` Kept existing, not overwritten: ${kept.join(', ')}.` : '') +
        `\n${expanded.report}\nNext: run_tests, fix any failure in the spec or domain module only, add domain logic the spec cannot express, write README.md, then final run_tests.`;
    }

    case 'browser': {
      // All of the browser logic (CDP session, one-shot fallback,
      // gateway fallback, its own approval gate for click/type) lives
      // in lib/browser.mjs; this is only the dispatch.
      return runBrowser(args, ctx, ctx.browserDeps || {});
    }

    default: {
      // The process tool is a shell lane too: same vault guard on start.
      if (name === 'process' && args.action === 'start' && typeof args.command === 'string') {
        const vaultDenial = vaultGuardDenial(ctx, args.command);
        if (vaultDenial) return vaultDenial;
      }
      const frontier = await runFrontierTool(name, args, ctx);
      if (frontier !== null) return frontier;
      // A near-miss name gets the closest real tools, not a bare rejection:
      // small models call `readfile` for `read_file` and loop on the error
      // until the error-streak guard kills the run (live 2026-12-10).
      if (isGenericToolName(name)) {
        return `Unknown tool: ${name}. Nothing ran. Use an exact name and arguments from the tools available in this run, or report that the required tool is unavailable.`;
      }
      const suggestions = suggestToolNames(name, TOOL_SCHEMA.map((t) => t.name));
      return suggestions.length
        ? `Unknown tool: ${name}. Did you mean: ${suggestions.join(', ')}?`
        : `Unknown tool: ${name}. Nothing ran. Use an exact name from the tools available in this run (read_file, write_file, edit_file, bash, grep, glob), or report that the required tool is unavailable.`;
    }
  }
}

/** Core file/shell/test tools every task needs. Optional groups are only
 * offered when the request calls for them, so the small-context Horde
 * prompt does not carry 48 tool descriptions on every step. */
export const CORE_TASK_TOOLS = new Set([
  // Tightened 2026-12-23 (J: invented/malformed tool calls at a crazy
  // rate): 28 core names is more than a small model can hold, so it
  // invents near-misses. Core is now the 16 exact tools a coding task
  // actually uses; the rest unlock by task keywords below or MCP
  // search_tools. Fewer names shown = fewer names invented.
  'list_dir', 'read_files', 'read_file', 'read_spec_section', 'write_file',
  'append_file', 'edit_file', 'grep', 'glob', 'delete_file', 'make_dir',
  'bash', 'run_tests', 'todo_write', 'checkpoint', 'search_tools',
]);

/** Minimal native tool set for staged 100k phases: keeps the first-call
 * request small (no browser/phone/money/recon schemas) while covering file
 * reads/writes, spec section reads, shell and tests. */
export const BIG_TASK_TOOLS = new Set([
  'read_file', 'read_spec_section', 'write_file', 'append_file', 'edit_file',
  'bash', 'run_tests', 'read_files',
]);

/** Intersect a task tool scope with the compact big-prompt tool set. */
export function bigTaskToolScope(scope = null, phase = '') {
  // The final report phase only writes/reads the report. Tests and smoke were
  // their own verified phases; do not let a small model loop them again.
  const reportPhase = /^P8\b|Final report/i.test(String(phase || ''));
  return (name) => BIG_TASK_TOOLS.has(name) &&
    (!reportPhase || (name !== 'bash' && name !== 'run_tests')) &&
    (!scope || scope(name));
}

export function taskToolScope(promptText = '') {
  // Classify the owner's task text, not thousands of lines of attached corpus.
  const text = String(promptText ?? '').split(/\n\s*SPEC_CORPUS\b|\n\s*={10,}/)[0].slice(0, 20_000);
  const needs = (...res) => res.some((re) => re.test(text));
  const optional = new Set();
  if (needs(/\b(?:web|search|search the web|research|latest|news|url|http|fetch|browse|download)\b/i)) {
    optional.add('web_search').add('fetch_url').add('download_file').add('http_request');
  }
  if (needs(/\b(?:scan|pentest|recon|osint|vulnerability|cve|port scan|subdomain)\b/i)) {
    optional.add('recon_anything').add('proxy');
  }
  if (needs(/\b(?:money|payment|payout|invoice|price|cost|budget|billing|finance|crypto|bitcoin|btc|ethereum|solana|wallet|credit card|debit card|on[- ]?ramp|cc[- ]to[- ]crypto|wealth|revenue|subscription)\b/i) || /\$\s*\d/.test(text)) optional.add('money');
  if (needs(/\b(?:browser|playwright|screenshot|click|dashboard ui|web page)\b/i)) optional.add('browser');
  if (needs(/\b(?:android (?:device|phone)|phone (?:tool|control)|\bsms\b|\bcamera\b|\bcontacts\b|device (?:info|control))\b/i)) {
    optional.add('device').add('phone').add('phone_control');
  }
  if (needs(/\b(?:secrets? vault|\bvault\b|api[ _-]?key|credential|password)\b/i)) optional.add('secrets');
  if (needs(/\b(?:session|resume|\/compact|failover|\/context)\b/i)) optional.add('session_command');
  if (needs(/\b(?:app[- ]spec|spec\.json|\bcrud\b|application spec)\b/i)) {
    optional.add('app_spec').add('expand_app_spec');
  }
  if (needs(/\b(?:sysinfo|system info|ports?|process list)\b/i)) optional.add('sysinfo').add('ports');
  if (needs(/\b(?:git|commit|branch|diff|merge|rebase)\b/i)) optional.add('git').add('diff_files');
  if (needs(/\b(?:move|rename file|relocate)\b/i)) optional.add('move_file');
  if (needs(/\b(?:json|query)\b/i)) optional.add('json_query');
  if (needs(/\b(?:remember|memory|note for later)\b/i)) optional.add('remember');
  if (needs(/\b(?:background|long[- ]running|server|watch)\b/i)) optional.add('process');
  if (needs(/\b(?:subagent|delegate|parallel agents?)\b/i)) optional.add('task');
  if (needs(/\b(?:skill)\b/i)) optional.add('read_skill');
  if (needs(/\b(?:patch|multi[- ]edit|several edits)\b/i)) optional.add('apply_patch').add('multi_edit');
  if (needs(/\b(?:lines? \d+|range|section of)\b/i)) optional.add('read_range');
  // Repo-intelligence tools the system prompt tells the model to use
  // must actually be in scope for coding tasks, or the prompt itself
  // manufactures invented-tool calls (audit 2026-12-23).
  if (needs(/\b(?:fix|debug|bug|refactor|feature|implement|edit|update|change|add|build|code|repo|module|function|class|test)\b/i)) {
    optional.add('outline').add('repo_map').add('project_map').add('read_range').add('multi_edit').add('find_symbol').add('find_references');
  }
  if (needs(/\b(?:symbols?|find_symbol|find_references|references? to|where (?:is|are) .* defined|defined in|callers? of)\b/i)) {
    optional.add('find_symbol').add('find_references');
  }
  // Structural signals, not keywords alone: named files, URLs, ranges
  // and compound verbs unlock the tools that shape of work needs even
  // when the ask is terse ("fix auth.ts and add tests").
  const namedFiles = [...new Set((text.match(/(?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|sql|txt|csv|md|json|html?|css|sh|ya?ml|toml)\b/g) || []))];
  if (namedFiles.length >= 2) {
    optional.add('outline').add('repo_map').add('project_map').add('read_range')
      .add('multi_edit').add('find_symbol').add('find_references').add('apply_patch');
  }
  if (/https?:\/\//.test(text)) optional.add('web_search').add('fetch_url').add('http_request');
  if (namedFiles.some((f) => /\.(?:sql|csv|json|ya?ml|toml)$/i.test(f))) optional.add('json_query');
  if (/\b(?:quote|invoice|estimate)\b/i.test(text) && (namedFiles.some((f) => /(?:rates?|prices?|leads?|billing)/i.test(f)) || /\$\s*\d/.test(text))) optional.add('money');
  if (/\w+\.\w+\.\.|\.\.\w|\{[^}]+,[^}]+\}/.test(text)) optional.add('multi_edit').add('apply_patch');
  const verbClasses = [/\bfix|debug|repair\b/i, /\bexplain\b/i, /\bwrite|create|build|implement|add\b/i,
    /\bresearch|compare\b/i, /\btest|verify\b/i, /\brefactor|rename\b/i]
    .filter((re) => re.test(text)).length;
  if (verbClasses >= 2) optional.add('todo').add('checkpoint');
  optional.add('todo');
  return (name) => CORE_TASK_TOOLS.has(name) || optional.has(name);
}

/** Names a scope function allows, for prompt/state rendering. */
export function scopedToolNames(scope) {
  if (typeof scope !== 'function') return TOOL_SCHEMA.map((t) => t.name);
  return TOOL_SCHEMA.map((t) => t.name).filter((n) => scope(n));
}

/** OpenAI function-calling shape. */
export function toolsForOpenAI({ compact = true } = {}) {
  return (compact ? compactToolSchema(TOOL_SCHEMA) : TOOL_SCHEMA).map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** Anthropic messages shape. */
export function toolsForAnthropic({ compact = true } = {}) {
  return (compact ? compactToolSchema(TOOL_SCHEMA) : TOOL_SCHEMA).map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}
