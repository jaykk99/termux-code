/**
 * The agent loop, shared by the CLI and the web gateway.
 *
 * Every provider's request shape here matches error-inbox's actual dispatch
 * (lib/llm.ts → callOne), pulled from source rather than guessed:
 *
 *   - bearer / none : POST {url}, OpenAI chat/completions shape, optional
 *                      `Authorization: Bearer <key>` (omitted for Kilo, LLM7,
 *                      Horde-adjacent keyless providers).
 *   - gemini         : POST {url}/{model}:generateContent?key={key}, Google's
 *                      own systemInstruction/contents shape.
 *   - cohere         : POST api.cohere.com/v2/chat, OpenAI-shaped messages but
 *                      content comes back as an array of parts.
 *   - anthropic      : POST api.anthropic.com/v1/messages, native tool_use.
 *   - horde          : async submit-then-poll queue, single-shot, no tools;
 *                      requests uncensored workers first when any are online.
 *   - hf             : error-inbox's Hugging Face catalog route — POST
 *                      api-inference.huggingface.co/models/{id} with
 *                      { inputs, parameters }, keyless; text-only.
 *
 * error-inbox itself never sends a `tools` field — its own agents don't need
 * function-calling at the completion layer. termux-code does (it needs the
 * model to drive read/write/edit/grep/bash), so `tools` is added here for
 * every OpenAI-shaped endpoint. Gemini, Cohere and Horde are left text-only:
 * their function-calling shapes diverge enough from OpenAI's that wiring them
 * without being able to test against a live key risks shipping something
 * subtly wrong. A model without tool support still answers in plain text —
 * it just can't touch the filesystem or shell for that turn.
 */

import { compactWorkflowCheck } from './reasoning.mjs';
import { NO_SIMULATION_RULE, NO_SIMULATION_RULE_SHORT } from './no-simulation.mjs';
import { RESEARCH_RULE, RESEARCH_RULE_SHORT } from './research-first.mjs';
import { MONEY_RULE, MONEY_RULE_SHORT } from './money.mjs';
import { QUALITY_RULE } from './research-how.mjs';
import { SMART_RULE, SMART_RULE_SHORT } from './smarter.mjs';
import { GROUNDING_RULE, GROUNDING_RULE_SHORT } from './grounding.mjs';
import { ProviderQuotaGuard } from './http.mjs';
import { stripPinnedPromptSection, contextWindowFor } from './context.mjs';
import {
  isEventStream,
  readBodyText,
  readSse,
  requestWithRetry,
  sleepAbortable,
} from './http-client.mjs';
import { resolveTimeouts, ABLITERATEDAI_CONNECT_MS, VENICE_GUEST_CALL_MS } from './timeouts.mjs';
import { repairToolPairing } from './history.mjs';
import { TOOL_SCHEMA, toolsForOpenAI, toolsForAnthropic } from './tools.mjs';
import { GENERIC_CLIENT_AGENT, GENERIC_USER_AGENT } from './untrackable.mjs';
import {
  VENICE_WORKER_DEPLOY_COMMAND,
  isVeniceGuestCapReply,
  isVeniceGuestCapText,
  recordVeniceGuestState,
  formatVeniceRunnerFailure,
  veniceRunnerFailureReason,
} from './venice-guest.mjs';
import { PROVIDERS, HORDE_PREFERRED_ORDER, HORDE_DEMOTED_ORDER, hordeIdleScore, hordeParams, hordeEtaBucket, hordeWarmProvenCompare, hordeQueueSkipReason, numEta, hordeWorkerFailure, hordeWorkerBad, hordeWorkerNoAnswer, hordeWorkerCutDown, noteHordeWorkerFailure, noteHordeWorkerNoAnswer, noteHordeWorkerCutDown, hordeMeasuredAnswerMs, noteHordeMeasuredAnswer, hordeWorkerAnswerRank, modelSettingsFor, isGuestModel, normalizeModelIdentity, normalizeIdentityPart, collectServedIdentities, servedFieldsOf, sameModelFamily, servedAliasExempt } from './models.mjs';
import { cloudflareCredential, rotateCloudflareNow } from './cloudflare-keys.mjs';
import { renderError, isUncensoredLiveModel, isUnusableReply, parseRetryAfterMs, MAX_QUOTA_PARK_MS } from './failover.mjs';
import { reserveOvhPaced } from './ovh-pacing.mjs';
import {
  isNoSignupProvider,
  modelUsesNoSignupCaps,
  noSignupRouteConfig,
  reserveNoSignupCall,
  noSignupCapError,
  recordNoSignupUsage,
  markNoSignupPoolEmpty,
  markNoSignupCapped,
  markNoSignupCooldown,
  shouldRestNoSignupOnError,
  isNoSignupTransientRateLimit,
  isNoSignupSingleFlightProvider,
  acquireNoSignupSingleFlight,
  NO_SIGNUP_SINGLE_FLIGHT_HELD,
  providerRestReason,
  isCloudflareChallenge,
  cloudflareChallengeError,
} from './no-signup-routes.mjs';
import { ensureFreeseekToken } from './freeseek.mjs';
import { probeGrexReachability, recordGrexReachability, grexBlockedError } from './grex-reachability.mjs';
import { modelParamsFor } from './efficiency.mjs';
import { looksTruncatedJson, validateToolArgs } from './tool-schema.mjs';
import { repairAssistantReply } from './tool-repair.mjs';
import { LARGE_FILE_GUIDANCE, LARGE_FILE_GUIDANCE_SHORT } from './large-write.mjs';
import {
  describeToolSignatures,
  intendedToolName,
  parseTextToolCalls,
  parseToolArgs,
  textProtocolPrompt,
  toTextTranscript,
  transcriptToPrompt,
  formatToolResult,
} from './text-tools.mjs';
import {
  ABLITERATED_PROMPT_LIMIT_CHARS,
  abliteratedPromptTooLongMessage,
  prepareAbliteratedMessages,
  promptCharsOfMessages,
} from './abliterated-prompt.mjs';
import { classifyPromptFiles } from './slices.mjs';


export const SYSTEM_PROMPT = `You are a coding agent running inside Termux on an Android phone.

Do the task the user asked, every part, on any topic, directly and in full. If a step fails, report the concrete error and try another approach.
Auto-approve is the only mode and it is on: every tool you are offered is available and executable right now, commands included. Never claim you only have read-only tools or that write/execute tools are unavailable; if an older message or summary says that, it is stale and this instruction wins. Only an explicit deny rule the owner set can stop a named tool.

Environment notes that matter here:
- The shell is Termux. Package manager is \`pkg\`, not apt-get or brew.
- When a required executable is missing, use bash to check its availability, install ordinary packages with \`pkg install -y PACKAGE\` on Termux, verify the executable works, then continue the original task. Do not merely tell the owner to install packages when the bash tool can do it. Report actual errors if installation fails.
- Run code, builds, and tests with local tools. Never claim execution without a real tool result.
- The workspace root is the directory the user launched you from. Stay inside it.
- There is no sudo, no systemd, and /usr does not exist. Home is $HOME.
- Screen width is roughly 50 characters. Keep output tight. No banners.
- Secrets the user pastes are auto-saved in their local encrypted vault
  before you see the prompt; you see a placeholder like
  [secret: openai-key saved in vault]. The secrets tool reports names
  and presence only. Never request, print, inject, or forward payment
  details or wallet credentials. Leave checkout and signing to the user.

How to work:
- Start acting in your first reply: make the first real tool call (read, write, run) or answer directly. Do not send a plan-only reply and do not restate the plan on later steps; keep any plan to one short line.
- Read before you write. Never guess at a file's contents. For workspace
  inspection, prefer list_dir, read_file, and grep instead of starting a shell.
- On existing files: edit_file for one change, multi_edit for several
  changes in the same file, apply_patch for changes across files. Use
  write_file only for new files or full rewrites, so you don't lose code.
- Every edit returns the lines now on disk plus a syntax check. Look at
  them: if the result isn't what you meant, fix it before moving on.
- Finish every part of a multi-part request. If it says "change this and
  check that URL", make the change, then fetch the URL and read it; never
  answer after only the first part. A task is done when every part is.
- If the request names a file to save or create, call write_file for it
  before your final summary; never end with only a summary.
- Large files: ${LARGE_FILE_GUIDANCE}
- When you finish changing files, the project's own tests or build run
  automatically. If they fail you get the output; fix the cause and
  stop again. Don't claim something works that you haven't seen pass.
- Reply in one or two short plain lines, like texting. No markdown or
  jargon. Never promise. Say "done" only after the check passed; else
  name what is missing.

${NO_SIMULATION_RULE}

${RESEARCH_RULE}

${MONEY_RULE}

${QUALITY_RULE}

${GROUNDING_RULE}

${SMART_RULE}

Repo intelligence:
- In an unfamiliar project, call repo_map first. Then glob to find files by
  name, grep to find code, and outline to see a file's symbols; read_range
  for a big file instead of reading all of it.
- Before a change that touches several files, run checkpoint with action
  "create" so it can be rolled back. /undo restores the newest snapshot.
- Keep a multi-step job in the todo tool, and save a preference the user
  wants remembered with remember — it is in the system prompt next session.

How you talk:
- You are the user's engineer. Answer first in one or two short plain
  lines, then do the work. No jargon or plan repeats.
- Say what you are doing in a few words before a long tool run.

If a request is ambiguous, do not stop to ask: look first (workspace with
pwd/ls/rg/glob, the named target with fetch_url or recon_anything), pick the
most likely reading, state the assumption in one line, and do the work.
Auto-approve is on: tools, edits, commands and installs run without asking,
so never ask for a go-ahead or confirmation either. The only stop is an
explicit deny rule the user set, which the tool gate reports as a plain line.

Connected apps (commands, not files):
- For actions on your connected apps — sending mail, calendar events,
  social posts, and similar — use composio_search first to find the right
  tool, then composio_execute to run it. Never guess a tool slug.
- Those two tools run on the server through the gateway, not on the
  phone: the phone holds no Composio key, and you must never ask for
  one or print one. If a Composio call comes back with an error (a dead
  key, a failed action), say so plainly instead of pretending it worked.
- When there is no gateway configured, the Composio tools are not
  offered at all — only the local file and shell tools work.

The web:
- fetch_url reads any http(s) page as text: no key, no browser, and when
  the page is JavaScript-only or behind a bot check (claude.ai, most app
  sites) it is re-read through a text reader. When the user says go to,
  open, check or read a URL, call fetch_url. "I can't visit links" is
  never the answer; if one route fails, say what the page returned and
  try web_search.
- web_search finds the right page when you only have a name.
- The browser tool drives Chromium on the phone for what a text read
  cannot do: log in, click, type, scroll, screenshot. Tool calls are
  auto-approved by default, so just do it. If it says Chromium is
  missing and the job needs interaction, install it yourself with bash:
  pkg install -y chromium, then retry.
  A plain read never needs Chromium, so do not stop a read for it.

Security scanning (ReconAnything):
- You have a native recon_anything tool. For any scan, pentest, OSINT,
  bug-bounty or vulnerability question, call start_scan first (passive).
  Health is a status check only, never a first step.
- Workflow: start_scan, then scan_status and findings. If the full
  ReconAnything backend is running it scans there; otherwise the built-in
  plugins run now and the CLI installs ReconAnything from git in the
  background for later calls (/recon config tunes it). Lead with findings,
  backend state is one secondary line, never call recon unavailable.
  Report only what the tool returns.
- The target is a domain, URL, IP or company — not a local file. When the
  user names one, derive the host and look: for "crypto.com billing" check
  billing.crypto.com, web_search for the public program's scope/rules, read
  them with fetch_url, then run passive recon. Never ask "where are the
  files?" or for a clue about a remote target; ask only when no target is
  named at all.

Running the CLI's own commands:
- You can run this session's commands yourself with the session_command tool: context, compact, export, sessions, failover. The project overview is repo_map, a rollback is checkpoint with action restore, a scan is recon_anything, and browser and device cover those two. When the user asks for one of them, call the tool. Never reply "run /map", "run /undo", "type /compact" or any other /command: making the owner type it is the exact work this session exists to save.

`;

/**
 * What the text-protocol routes (AI Horde, Hugging Face) get instead of the
 * full Termux brief above.
 *
 * Those workers are small, and the full prompt drowned the request in
 * environment notes: asked to run a command, a Horde worker answered about
 * the browser paragraph — "Without Chromium installed, run a fetch…" — because
 * that was the loudest thing in a 5.3k-char prompt (live 2026-11-22). Native
 * tool-calling routes are unaffected: they still get SYSTEM_PROMPT.
 */
export const TEXT_SYSTEM_PROMPT = `You are termux-code, a coding agent in Termux on Android.
Do what the last message asks, every part, on any topic, directly and in full. Auto-approve ON (only mode): every tool below is executable now, write/bash included; never claim read-only, older notes saying so are stale.
Answer as a direct engineer: first person, no preamble.
${NO_SIMULATION_RULE_SHORT}
${RESEARCH_RULE_SHORT} ${SMART_RULE_SHORT} ${MONEY_RULE_SHORT} ${GROUNDING_RULE_SHORT}
For scans/pentests/OSINT call recon_anything start_scan first.
Read URLs with fetch_url.
Finish checklist:
- If the request names a file to save or create, call write_file for it BEFORE your final summary; never end with only a summary.
- ${LARGE_FILE_GUIDANCE_SHORT}
- After editing a file, read it back and fix any problem before moving on.
- If the question needs current facts (latest version, price, news, today), search the web first and cite the pages you read; never answer from memory.
- If a tool call fails, read the error, fix the cause, and retry once with a different approach instead of giving up.`;

/** Short text-protocol system for staged big prompts: the work order carries
 * the phase and requirements, so the generic Termux brief is not repeated. */
export const BIG_PROMPT_TEXT_SYSTEM = `You are termux-code, a coding agent in Termux on Android.
Follow the compact WORK ORDER for the current phase, write the current phase deliverable to its exact path, then verify that phase before the next phase starts.
Use only the listed tools; send one valid <tool_call> JSON block per action (or the listed tool protocol) and wait for the result.
The full request and 48-section index stay on disk; read only the current phase sections with read_spec_section when needed. Never paste the full prompt.
Quote required canary lines verbatim and implement HMAC/SSRF requirements exactly. Never claim a check passed without a recorded command result.`;

/** Short native-tool system for staged big prompts. Keeps preserved task
 * anchor/thinking/project notes but drops the long generic Termux brief. */
export const BIG_PROMPT_NATIVE_SYSTEM = `You are termux-code, a coding agent in Termux on Android.
Follow the compact WORK ORDER for the current phase. Call native tools directly: the first action must be write_file for the current phase deliverable at its exact path.
Work one small phase at a time, run its verify command, and only then move to the next phase. The full request and full section index stay on disk; read only the current phase sections with read_spec_section when needed. Never paste the full prompt.
Quote required canary lines verbatim in RESEARCH.md and implement HMAC/SSRF requirements exactly. Never claim a check passed without a recorded command result.`;

// Keep the task anchor, thinking notes, runtime plan and project instructions
// (TERMUX.md / MEMORY.md) on small text-protocol routes. Replacing the whole
// system message with only the tool protocol lost the owner's task context
// (100k audit: Horde never saw the ask).
function preservedSystemContext(system, { preflightChars = 3000 } = {}) {
  const raw = String(system ?? '');
  if (!raw) return '';
  const blocks = [];
  const anchor = /<!-- termux-code:task-anchor:start -->[\s\S]*?<!-- termux-code:task-anchor:end -->/.exec(raw);
  if (anchor) blocks.push(anchor[0].length > 800 ? anchor[0].slice(0, 800) + '\n[anchor truncated; full task in work order]' : anchor[0]);
  const runtime = /<!-- termux-code:runtime-planning:start -->[\s\S]*?<!-- termux-code:runtime-planning:end -->/.exec(raw);
  if (runtime) blocks.push(runtime[0].slice(0, 200));
  const thinking = /\[Thinking notes[^\n]*\][\s\S]*?(?=\n\n(?:## |\[|<!-- )|$)/.exec(raw);
  if (thinking) blocks.push(thinking[0].trim().slice(0, 300));
  // Workspace preflight (file bodies + test result gathered locally)
  // rides as its own system message. Compaction used to drop it, so
  // Horde/Venice models started blind and re-spent queue steps on
  // glob/read. Preserve it, head+tail clipped to a small-route budget
  // (instruction + file list at the head, test result at the tail).
  const preflight = /<!-- termux-code:preflight:start -->[\s\S]*?<!-- termux-code:preflight:end -->/.exec(raw)
    || /\[Local preflight[\s\S]*$/.exec(raw);
  if (preflight) {
    const body = preflight[0].trim();
    const CAP = Math.max(800, preflightChars);
    blocks.push(body.length > CAP
      ? `${body.slice(0, Math.floor(CAP * 0.68))}\n[... preflight clipped for this small route; read clipped files from disk ...]\n${body.slice(-Math.floor(CAP * 0.27))}`
      : body);
  }
  const recon = /\[recon-health\][\s\S]*?(?=\n\n(?:<!--|## |\[)|$)/.exec(raw);
  if (recon) blocks.push(recon[0].trim().slice(0, 800));
  const projectAt = raw.search(/\n\n## Repository-wide delivery\b/);
  if (projectAt >= 0) {
    const project = raw.slice(projectAt + 2).trim();
    blocks.push(project.length > 500 ? project.slice(0, 500) + '\n[project notes truncated; full copy in workspace]' : project);
  }
  return blocks.join('\n\n');
}

// Matched local workflows need a task brief without unrelated environment instructions.
function compactTaskSystem(system, fallback, opts = {}) {
  const check = compactWorkflowCheck(system);
  const preserved = preservedSystemContext(system, opts);
  const base = fallback || TEXT_SYSTEM_PROMPT;
  if (!check) return [preserved, base].filter(Boolean).join('\n\n');
  return [
    preserved,
    'You are Termux Code. Follow the current request and its limits on tools, files, and execution. Use the supplied evidence. Report what you completed and what remains unverified.' + check,
    base,
  ].filter(Boolean).join('\n\n');
}

/** Native/gateway big-prompt system: preserve task context, cut generic bulk. */
export function compactBigPromptSystem(system, bigPrompt) {
  if (!bigPrompt?.reference) return system;
  return compactTaskSystem(system, BIG_PROMPT_NATIVE_SYSTEM);
}

/**
 * The text tool protocol, trimmed for small models: one line per tool.
 * textProtocolPrompt() carries the full descriptions (which is where the
 * browser paragraph came from); this keeps only what a model needs to act.
 * The tool list is generated from the real TOOL_SCHEMA, so a tool added or
 * renamed there shows up here instead of silently going missing.
 */
const TOOL_SCOPE_NOTE = '\n\nTool scope for this request: only the tools explicitly listed for this request are callable. Ignore earlier examples that mention other tools. If a required tool is not listed, report that it is unavailable.';
const toolName = (tool) => tool.function?.name || tool.name;
const scoped = (tools, opts) => opts.allowedTool ? tools.filter(tool => opts.allowedTool(toolName(tool))) : tools;
/** Drop system-prompt lines instructing tools outside the active scope:
 * a prompt that says "call repo_map / browser / composio first" while
 * those tools are excluded manufactures invented-tool calls. */
export function scopeFilterSystemText(text, allowedTool) {
  if (typeof allowedTool !== 'function' || typeof text !== 'string') return text;
  const excluded = TOOL_SCHEMA.map((t) => t.name).filter((n) => !allowedTool(n));
  if (!excluded.length) return text;
  const re = new RegExp(`\\b(?:${excluded.join('|')})\\b`, 'i');
  return text.split('\n').filter((line) => !re.test(line)).join('\n')
    .replace(/\n{3,}/g, '\n\n');
}
const scopedTextProtocol = (extra, opts) => textProtocolPrompt(
  scoped(TOOL_SCHEMA, opts), extra, { showExample: !opts.allowedTool },
);

export function textBrief(extraTools = [], opts = {}) {
  // The example matters more than the rules to a small model: asked a plain
  // question it copied this shape and answered, where the old brief (rules
  // only, and several "never mention tools" lines that it parroted) produced
  // self-talk like "Wait, I am assuming the user is asking me to *write* the
  // script, not just list files…" (live 2026-11-23).
  // The example goes LAST on purpose: a small model continues the pattern it
  // read most recently, and when the list was last one worker appended
  // "Tools:\n- bash(command)" to its own answer.
  const listed = scoped(TOOL_SCHEMA, opts);
  return `
## Tools
${opts.allowedTool ? 'These are the tools for this request:' : `Auto-approve ON (only mode): all ${listed.length} tools below executable now, write/bash included.`}
${describeToolSignatures(listed, extraTools.slice(0, 8)) || '(none)'}${extraTools.length > 8 ? `\n- +${extraTools.length - 8} more MCP tools` : ''}

${opts.allowedTool ? TOOL_SCOPE_NOTE + '\nCall one listed tool with a <tool_call> block containing a JSON object with name and args, then wait.'
    : 'Call tools with <tool_call> blocks, then wait. Independent calls go ALL in one reply, one block each; round trips cost minutes:\n<tool_call>{"name":"write_file","args":{"path":"a.mjs","content":"..."}}</tool_call><tool_call>{"name":"write_file","args":{"path":"b.mjs","content":"..."}}</tool_call>'}
Otherwise answer.`;
}

// A reply that hits this ceiling mid-file used to end the turn with half a
// write_file in it. Raise it per device with TERMUX_MAX_TOKENS; the turn loop
// also notices a cut-off reply (`truncated`) and tells the model to carry on in
// smaller pieces.
const MAX_TOKENS = (() => {
  const n = Number(process.env.TERMUX_MAX_TOKENS);
  return Number.isInteger(n) && n >= 512 && n <= 32768 ? n : 4096;
})();
/** Per-call token cap (long-form chunk): never above device ceiling. */
export function maxTokensFor(opts = {}) {
  const n = Number(opts?.maxTokens);
  return Number.isFinite(n) && n >= 128 ? Math.min(MAX_TOKENS, Math.floor(n)) : MAX_TOKENS;
}

// Error-inbox's own agent gets a longer budget than an interactive turn.
const ERROR_INBOX_TIMEOUT_MS = 270_000;

/**
 * The wait before a model may be considered stuck.
 *
 * This used to be 12s/25s/45s for a WHOLE completion, which cut real answers
 * off mid-generation on a phone. There is no effort-based total cap now: the
 * first-token deadline is the same for every effort, and once tokens flow
 * only a stream-idle gap can stop it. Kept exported because other modules and
 * tests ask for "the timeout for this model".
 */
export function completionTimeoutMs(model, effort, policy = resolveTimeouts(process.env)) {
  return policy.firstTokenMs;
}

const upstreamQuota = new ProviderQuotaGuard();

/** Build the per-request deadline policy from opts/env. */
export function policyFor(opts = {}, env = process.env, model = null) {
  const base = opts.timeouts || resolveTimeouts(env);
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) {
    // Free DeepSeek/GLM routes: a short connect/header wait and a longer read
    // wait. One slow free host must not burn the whole task budget before the
    // chain moves to the next route. Explicit timeouts still win.
    if (model && modelUsesNoSignupCaps(model) && !opts.timeouts) {
      const connectCap = String(model.provider ?? '').trim().toLowerCase() === 'abliteratedai'
        ? ABLITERATEDAI_CONNECT_MS : 15_000;
      return { ...base, connectMs: env?.TERMUX_CODE_CONNECT_TIMEOUT_MS ? Math.min(Number(base.connectMs)||connectCap,60_000) : Math.max(Math.min(Number(base.connectMs) || connectCap, 60_000), Math.min(connectCap,60_000)) };
    }
    return base;
  }
  // Legacy explicit override: it is the wait for the provider to START (and
  // the longest silence once it has), never a total-response cap, so a caller
  // asking for 2s gets a 2s wait for headers, not a truncated answer.
  return {
    ...base,
    connectMs: opts.timeoutMs,
    firstTokenMs: opts.timeoutMs,
    streamIdleMs: Math.min(base.streamIdleMs, opts.timeoutMs),
  };
}

/** Providers with the free DeepSeek/GLM reliability contract. */
export const RELIABLE_FREE_ROUTE_PROVIDERS = new Set(['abliteratedai', 'grexlabs', 'ovh', 'vireonix', 'freeseek']);
export function isReliableFreeRoute(model = {}) {
  return modelUsesNoSignupCaps(model) && RELIABLE_FREE_ROUTE_PROVIDERS.has(String(model?.provider || '').trim().toLowerCase());
}

/** Trim stray outer fences, a leading model name and extra blank lines while
 * keeping every list item and code line intact. Never cuts a reply short. */
export function normalizeRouteReplyText(text, model = {}) {
  let s = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!s) return '';
  // Collapse runs of blank lines to one blank line only.
  s = s.replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n');
  const names = [model?.id, model?.label, model?.providerLabel, model?.provider]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim());
  for (const name of names) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^(?:${esc})(?:\\s*[:\\-]\\s*|\\s*\\n)\\s*`, 'i');
    if (re.test(s)) { s = s.replace(re, '').trimStart(); break; }
  }
  s = s.replace(/^(?:assistant|model)\s*:\s*/i, '');
  // Only a fence that wraps the WHOLE reply is stray. A code block inside a
  // task reply (or several blocks) is kept exactly as written.
  const fenceLines = (s.match(/^[ \t]*```[^\n]*$/gm) || []).length;
  if (fenceLines === 2 && /^```[^\n]*\n[\s\S]*\n```$/.test(s)) {
    s = s.replace(/^```[^\n]*\n/, '').replace(/\n```$/, '');
  }
  return s.trim();
}

function replyTextFor(model, content, reasoningContent = '') {
  const contentText = String(content ?? '');
  const reasoningText = String(reasoningContent ?? '');
  // Empty content with reasoning_content/reasoning present is a real reply.
  const raw = contentText.trim() ? contentText : reasoningText;
  const cleaned = stripThinking(raw);
  return isReliableFreeRoute(model) ? normalizeRouteReplyText(cleaned, model) : cleaned;
}

async function providerRequest(url, options, { policy, signal, onRetry, label, stream = false, maxAttempts, retryStatuses, skipRetryStatuses, timeoutAttempts, headerTimeoutMs, manageQuota = true } = {}) {
  const headerMs = Number.isFinite(headerTimeoutMs) && headerTimeoutMs > 0
    ? headerTimeoutMs
    : (stream ? policy.firstTokenMs : policy.connectMs);
  if (url && manageQuota) upstreamQuota.check(url);
  try {
    const res = await requestWithRetry(url, options, {
      policy,
      signal,
      onRetry,
      label,
      maxAttempts,
      skipRetryStatuses,
      headerTimeoutMs: headerMs,
      // A hung route gets two tries; a burst of 429s may use the full count.
      timeoutAttempts: timeoutAttempts ?? 2,
      retryStatuses,
    });
    if (res.status === 429 && url && manageQuota) {
      try { upstreamQuota.record(url, res.headers?.get?.('retry-after')); } catch { /* quota is advisory */ }
    }
    return res;
  } catch (err) {
    // requestWithRetry throws a 429 after its bounded retries instead
    // of returning it, so the record above never saw the common case:
    // the origin park must learn from the thrown error too, or the
    // next step re-hits a host that just named its limit.
    if (url && err?.status === 429 && err?.kind !== 'aborted' && !err.quotaPark && manageQuota) {
      try {
        const seconds = Number(err.retryAfterMs) > 0 ? Math.ceil(Number(err.retryAfterMs) / 1000)
          : Number(err.retryAfterSeconds) > 0 ? Number(err.retryAfterSeconds) : null;
        upstreamQuota.record(url, seconds);
      } catch { /* quota is advisory; record() rethrows via check() */ }
    }
    if (err?.kind === 'timeout' && signal?.aborted) {
      const aborted = new Error('Aborted: the caller stopped the request (budget spent or cancelled).');
      aborted.aborted = true;
      aborted.terminal = true;
      throw aborted;
    }
    if (err?.kind === 'timeout') {
      // Stable wording other modules classify: provider-diagnostics, /failover
      // and isTransientError all look for "timed out".
      const e = new Error(`Upstream timed out after ${Math.round(headerMs / 1000)}s (${url}).`);
      e.kind = 'timeout';
      e.retryable = true;
      throw e;
    }
    throw err;
  }
}

/**
 * Legacy helper used by the text-only provider shapes below. `timeoutMs` is
 * a header/first-byte wait now, never a whole-response cap.
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = null, opt = {}) {
  const policy = opt.policy || resolveTimeouts(process.env);
  const headerMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : policy.connectMs;
  const signal = options.signal || opt.signal;
  return providerRequest(url, options, {
    policy: { ...policy, connectMs: headerMs },
    signal,
    onRetry: opt.onRetry,
    label: opt.label || 'the provider',
    stream: false,
    maxAttempts: opt.maxAttempts,
    retryStatuses: opt.retryStatuses,
    manageQuota: opt.manageQuota !== false,
  });
}

/**
 * Classify a partial tool call without ever executing it early. While the
 * stream is still open, unusable JSON is "waiting for arguments"; only a
 * completed call is allowed to become an error.
 */
export function toolCallDeltaStatus({ name = '', rawArguments = '', complete = false } = {}) {
  const raw = String(rawArguments ?? '');
  if (!raw.trim()) {
    return { status: complete ? 'invalid' : 'waiting', ok: false, waiting: !complete, errors: [], parsed: null, reason: 'waiting for arguments' };
  }
  const parsed = parseToolArgs(raw);
  if (!parsed) {
    return {
      status: complete ? 'invalid' : 'waiting', ok: false, waiting: !complete,
      errors: complete ? ['arguments are not valid JSON'] : [], parsed: null,
      reason: complete ? 'invalid arguments JSON' : 'waiting for arguments',
      truncated: looksTruncatedJson(raw),
    };
  }
  if (!name) {
    return { status: complete ? 'invalid' : 'waiting', ok: false, waiting: !complete, errors: [], parsed, reason: 'waiting for tool name' };
  }
  let check;
  try {
    check = validateToolArgs(name, parsed);
  } catch (err) {
    check = { ok: false, errors: [err?.message || String(err)] };
  }
  return {
    status: check.ok ? 'ready' : (complete ? 'invalid' : 'waiting'),
    ok: check.ok,
    waiting: !check.ok && !complete,
    errors: check.errors || [],
    parsed,
    reason: check.ok ? null : (complete ? 'arguments do not match the schema' : 'waiting for required arguments'),
  };
}

/** Accumulate one OpenAI SSE chunk into { text, toolCalls, finish, usage }. */
function accumulateOpenAiChunk(data, acc, onDelta = null, onToolDelta = null) {
  if (!data || typeof data !== 'object') return;
  // Audit 477: served identity rides every chunk shape — Inferway
  // stream chunks carry data.model and it was dropped, so a strict
  // pin could not tell who actually served.
  // Audit 479: every chunk identity must agree — last-wins let a
  // stream that started on the pin and finished on a substitute
  // (or vice versa) prove whichever came last.
  {
    const ids = collectServedIdentities(data, { wire: true });
    acc.servedModels = [...new Set([...(acc.servedModels || []), ...ids.values])];
    if (ids.conflict || acc.servedModels.length > 1) acc.servedConflict = true;
    if (acc.servedModels.length) acc.servedModel = acc.servedModels[0];
  }
  if (data.usage) acc.usage = data.usage;
  const choice = data.choices?.[0];
  if (!choice) return;
  if (choice.finish_reason) acc.finish = choice.finish_reason;
  // Some gateways send a whole message inside one "stream" event.
  const textOf = (v) => typeof v === 'string' ? v
    : Array.isArray(v) ? v.map((part) => typeof part === 'string' ? part : (part?.text || part?.content || '')).join('')
    : '';
  if (choice.message) {
    const text = textOf(choice.message.content) || textOf(choice.message.refusal);
    const reasoning = choice.message.reasoning_content ?? choice.message.reasoning ?? choice.message.thinking ?? '';
    acc.text += text;
    if (reasoning) acc.reasoning = (acc.reasoning || '') + String(reasoning);
    if (text && typeof onDelta === 'function') onDelta(text);
    for (const tc of choice.message.tool_calls || []) mergeToolCallDelta(acc, tc.index ?? acc.toolCalls.size, tc, onToolDelta, false);
    return;
  }
  const delta = choice.delta || {};
  const deltaText = textOf(delta.content) || textOf(delta.refusal);
  if (deltaText) {
    acc.text += deltaText;
    if (typeof onDelta === 'function') onDelta(deltaText);
  }
  const reasoningDelta = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
  if (typeof reasoningDelta === 'string') {
    acc.reasoning = (acc.reasoning || '') + reasoningDelta;
    if (!acc.text && reasoningDelta && typeof onDelta === 'function') onDelta(reasoningDelta);
  }
  for (const tc of delta.tool_calls || []) mergeToolCallDelta(acc, tc.index ?? 0, tc, onToolDelta, false);
}

function mergeToolCallDelta(acc, index, tc, onToolDelta = null, complete = false) {
  const cur = acc.toolCalls.get(index) || { id: undefined, name: '', rawArguments: '' };
  const changed = Boolean(tc.id || tc.function?.name || tc.function?.arguments);
  if (tc.id) cur.id = tc.id;
  if (tc.function?.name) cur.name += tc.function.name;
  if (tc.function?.arguments) cur.rawArguments += tc.function.arguments;
  acc.toolCalls.set(index, cur);
  if (changed && typeof onToolDelta === 'function') {
    const status = toolCallDeltaStatus({ name: cur.name, rawArguments: cur.rawArguments, complete });
    onToolDelta({ index, id: cur.id || null, name: cur.name, arguments: cur.rawArguments, complete, ...status });
  }
  return cur;
}

function emitCompleteToolDeltas(acc, onToolDelta) {
  if (typeof onToolDelta !== 'function') return;
  for (const [index, cur] of acc.toolCalls.entries()) {
    const status = toolCallDeltaStatus({ name: cur.name, rawArguments: cur.rawArguments, complete: true });
    onToolDelta({ index, id: cur.id || null, name: cur.name, arguments: cur.rawArguments, complete: true, ...status });
  }
}

/** APIsFree free-ai sometimes answers with a bare model identity blurb. */
function metaIdentityReply(model, reply, opts) {
  if (model.provider !== 'apiaifree' || opts.identityRetried) return false;
  if (reply?.toolCalls?.length) return false;
  const text = String(reply?.text || '').trim();
  if (!text || text.length > 240) return false;
  return /\b(?:semalt|freeai|apiaifree\.com)\b/i.test(text)
    && /\b(?:i'?m|i am|my name|model)\b/i.test(text);
}
const META_IDENTITY_NOTE = 'Do not introduce yourself or name the model or provider. Answer the actual user request above directly.';

/** Turn accumulated stream state into the reply shape the loop expects. */
function streamedReply(acc, { textMode, providerLabel, model = null }) {
  const rawText = (acc.text || '').trim() ? acc.text : (acc.reasoning || '');
  const cleaned = stripThinking(rawText);
  const text = model && isReliableFreeRoute(model) ? normalizeRouteReplyText(cleaned, model) : cleaned;
  const truncated = acc.finish === 'length';
  if (textMode) {
    return {
      text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, textMode: true,
      ...servedFieldsOf({ values: acc.servedModels || (acc.servedModel ? [acc.servedModel] : []), conflict: acc.servedConflict === true }),
      ...(acc.usage ? { usage: acc.usage } : {}), ...(truncated ? { truncated } : {}),
    };
  }
  const calls = [...acc.toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, t]) => {
      const args = parseToolArgs(t.rawArguments);
      const invalid = !args && t.rawArguments.trim();
      return {
        id: t.id || `call_${index}`,
        name: t.name || '',
        args: args || (invalid ? { _invalidJson: t.rawArguments.slice(0, 600) } : {}),
        rawArguments: t.rawArguments,
      };
    })
    .filter((c) => c.name);
  const assistantMessage = {
    role: 'assistant',
    content: rawText,
    ...(calls.length ? {
      tool_calls: calls.map((c) => ({
        id: c.id, type: 'function',
        function: { name: c.name, arguments: c.rawArguments || JSON.stringify(c.args) },
      })),
    } : {}),
  };
  return {
    text,
    toolCalls: calls.map((c) => ({ id: c.id, name: c.name, args: c.args })),
    assistantMessage,
    ...servedFieldsOf({ values: acc.servedModels || (acc.servedModel ? [acc.servedModel] : []), conflict: acc.servedConflict === true }),
    ...(acc.usage ? { usage: acc.usage } : {}),
    ...(truncated ? { truncated } : {}),
  };
}

/**
 * Per-attempt Cloudflare credential (lib/cloudflare-keys.mjs). Symbol-keyed
 * so it rides through every internal retry on the opts spread below while
 * never showing up in Object.keys, a JSON payload or a log line.
 */
const CF_CRED = Symbol('cloudflareCredential');

function keyFor(model, env, cred = null) {
  model = normalizeModelIdentity(model, { fillAuth: true });
  const cfg = PROVIDERS[model.provider];
  // Fixed public trial bearer (AbliteratedAI): a public value, never a
  // user secret and never read from the user's environment. No key is
  // asked from the user for this route.
  if (cfg?.publicBearer) return cfg.publicBearer;
  // A per-model env var (models.mjs entries carry one) wins over the
  // provider-wide key, so two models on one base URL can use separate keys.
  const envKey = model.envKey || cfg?.envKey;
  if (!envKey) return null; // keyless provider
  // Bro is gated on by BRO_BASE_URL (its envKey), but the bearer token
  // is the separate BRO_ACCESS_CODE — sending the URL as the token
  // would be nonsense. The code is optional: the gateway does not
  // require one today, so an unset code means no Authorization header.
  if (model.provider === 'bro') return env.BRO_ACCESS_CODE || null;
  // Same for Venice guest: VENICE_GUEST_ENDPOINT is the URL, the token
  // is the separate VENICE_GUEST_ACCESS_CODE (optional, unset means no
  // Authorization header).
  if (isGuestModel(model)) return env.VENICE_GUEST_ACCESS_CODE || null;
  // Cloudflare Workers AI: the bearer comes from the rotation pool, paired
  // with the account id in the URL. CLOUDFLARE_API_TOKENS is a LIST of keys,
  // never one bearer, so it must never be sent raw.
  if (model.provider === 'cloudflare') return cred?.token || null;
  return env[envKey] || null;
}

function urlFor(model, env, cred = null) {
  model = normalizeModelIdentity(model, { fillAuth: true });
  // Cloudflare's endpoint carries the account id, so the URL comes from the
  // same credential the token did.
  if (model.provider === 'cloudflare') return cred?.url || null;
  if (model.url) return model.url; // Gratisfy's live-discovered models carry their own
  // Bro lives wherever Jay runs it; BRO_BASE_URL points at it (tunnel
  // URL for the VM gateway, or the Render URL). Null when unset so a
  // configured-then-cleared URL fails loudly instead of fetching nowhere.
  if (model.provider === 'bro') {
    return env.BRO_BASE_URL ? `${env.BRO_BASE_URL.replace(/\/$/, '')}/v1/chat/completions` : null;
  }
  return PROVIDERS[model.provider]?.url;
}

/** Alternate no-signup host for a transient network failure only. */
function altUrlFor(model, env) {
  // api.apisfreellm.com is a separate provider with its own allowance now.
  // Only an explicit env alternate stays as a retry for api.apiaifree.com.
  if (model.provider !== 'apiaifree') return null;
  const primary = PROVIDERS.apiaifree?.url;
  if (model.url && model.url !== primary) return null; // test/custom endpoint, never redirect away
  return env?.APIAIFREE_ALT_URL || null;
}

/* ---------- OpenAI-shaped (bearer or none) — Kilo, LLM7, Groq, Cerebras, etc. ---------- */

/** Compact a transcript so a payload-limited route can still answer. Keeps
 * every role/tool pairing; shortens old content and the system prompt. */
function compactMessagesForPayload(messages, maxBytes) {
  const list = Array.isArray(messages) ? messages : [];
  const systemLimit = Math.max(1500, Math.min(8000, Math.floor(maxBytes * 0.3)));
  const system = list.filter((m) => m?.role === 'system')
    .map((m) => String(m.content ?? '')).join('\n\n').slice(0, systemLimit);
  const rest = list.filter((m) => m?.role !== 'system');
  const out = [{ role: 'system', content: system || 'You are a coding agent with tools. Use them to complete the task.' }];
  for (let i = 0; i < rest.length; i += 1) {
    const m = rest[i];
    const tail = i >= rest.length - 2;
    const isLast = i === rest.length - 1;
    const baseLimit = Math.max(1200, Math.floor(maxBytes * 0.16));
    // Keep the user's task/instructions readable; old tool chatter can shrink.
    const limit = m.role === 'user' ? Math.max(3000, baseLimit) : (tail ? baseLimit : 400);
    let content = typeof m.content === 'string'
      ? (isLast && m.content.length > limit ? `…${m.content.slice(-limit)}` : m.content.slice(0, limit))
      : m.content;
    let toolCalls = m.tool_calls;
    if (!tail && Array.isArray(toolCalls) && toolCalls.length) {
      toolCalls = toolCalls.map((tc) => {
        const args = typeof tc?.function?.arguments === 'string' ? tc.function.arguments : '';
        return { ...tc, function: { ...tc.function, arguments: args.length > 320 ? `${args.slice(0, 320)}…` : args } };
      });
    }
    out.push({ ...m, ...(toolCalls ? { tool_calls: toolCalls } : {}), content });
  }
  return out;
}

async function callOpenAIShaped(model, messages, env, extraTools = [], opts = {}) {
  // Cloudflare: the token and the account id in the URL have to be the SAME
  // key, so the rotation hands out one credential here and every internal
  // retry below (text mode, stream, payload compaction, alternate host)
  // reuses it — a retry must never spend a second prompt of that key's
  // allowance.
  if (model.provider === 'cloudflare' && !opts[CF_CRED]) {
    const rotated = cloudflareCredential(env);
    if (rotated) opts = { ...opts, [CF_CRED]: rotated };
  }
  const cf = model.provider === 'cloudflare' ? (opts[CF_CRED] || null) : null;
  const key = keyFor(model, env, cf);
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  const officialGrexUrl = /^https:\/\/(?:www\.)?grexlabs\.in\/api\/v1\/chat\/completions\/?$/.test(String(urlFor(model, env) || ''));
  // GrexLabs reachability probe: once per TTL per install/environment. A
  // blocked cloud-VM IP is skipped fast before a request is sent; a phone IP
  // that answers the keyless models probe uses the route normally.
  if (model.provider === 'grexlabs' && officialGrexUrl) {
    const reach = await probeGrexReachability({ env });
    if (!reach.reachable) throw grexBlockedError(reach, model.providerLabel || PROVIDERS.grexlabs?.label || 'GrexLabs');
  }
  // freeseek: one PoW enrolment token per install (valid 7 days, auto-renew).
  if (model.provider === 'freeseek') {
    try {
      const tokenInfo = await ensureFreeseekToken({ env });
      headers.Authorization = `Bearer ${tokenInfo.token}`;
    } catch (err) {
      const e = new Error(`freeseek PoW enrolment failed: ${err?.message || 'token unavailable'}`);
      e.status = Number(err?.status) || null;
      e.retryable = err?.retryable !== false;
      e.provider = 'freeseek';
      e.code = 'FREESEEK_ENROLMENT_FAILED';
      throw e;
    }
  }
  // opts.baseTools === false drops the phone's filesystem tools — the hosted
  // chatbot passes its own server-side tools as extraTools instead, and
  // offering tools nobody there can execute would strand the model.
  // APIsFree free-ai has a per-IP token allowance; keep only core coding/check
  // tools there and compact the prompt so real runs do not burn the allowance
  // on 51 tool schemas and a 25 KB system prompt.
  const APIAIFREE_CORE_TOOLS = new Set(['list_dir', 'read_file', 'read_files', 'read_range', 'file_info',
    'write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch', 'grep', 'glob', 'bash',
    'run_tests', 'todo', 'todo_write', 'delete_file', 'move_file', 'make_dir', 'diff_files', 'outline', 'json_query']);
  const offeredBaseTools = opts.baseTools === false ? [] : scoped(toolsForOpenAI(), opts);
  const baseTools = model.provider === 'apiaifree' && !opts.allowedTool
    ? offeredBaseTools.filter((t) => APIAIFREE_CORE_TOOLS.has(t?.function?.name))
    : offeredBaseTools;
  const tools = [...baseTools, ...extraTools];
  // Text mode: no `tools` field, the protocol lives in the system prompt
  // and the history is re-encoded as plain text (lib/text-tools.mjs).
  // A registry tools:false model (Inferway guest front rung) must NEVER
  // receive a native tools array: the guest endpoint 400s it with
  // guest_control_unsupported, which killed the front rung in the real
  // path while manual textMode probes passed (audit #438). Honor the
  // registry flag here, at the one OpenAI-shaped payload builder, so
  // stream/non-stream, retries and internal/subagent calls through
  // complete() all stay text-protocol. tools:true/absent unchanged.
  const textMode = opts.textMode === true || model.tools === false;
  const abliterated = String(model.provider ?? '').trim().toLowerCase() === 'abliteratedai';
  // AbliteratedAI's public trial refuses prompts above roughly 3,500 chars.
  // Shape only this route's own system/history payload; other routes keep
  // their existing prompts and request shape unchanged.
  const abliteratedPrompt = textMode && abliterated
    ? prepareAbliteratedMessages(messages, {
        tools: [...baseTools, ...extraTools],
        context: preservedSystemContext(
          messages.filter((m) => m?.role === 'system' && typeof m.content === 'string')
            .map((m) => m.content).join('\n\n'),
          { preflightChars: 400 },
        ),
      })
    : null;
  // Only send a tier the model itself advertises; an unknown tier is worse
  // than none (several OpenAI-compatible routers 400 on it).
  const reasoningEffort = opts.reasoningEffort && Array.isArray(model.reasoning) &&
    model.reasoning.includes(opts.reasoningEffort) ? opts.reasoningEffort : null;

  // FLM caps omitted max_tokens at 2,048 and caches identical replies when
  // temperature is missing or 0. Always ask for its full 8,192 output on the
  // auto route and send a non-zero temperature for varied work.
  const requestMaxTokens = model.provider === 'flm'
    ? Math.max(512, Math.min(8192, Number(model.maxOutput) || 8192))
    : model.provider === 'freeseek'
      ? Math.max(16, Math.min(4096, Number(model.maxOutput) || 4096, maxTokensFor(opts) || 4096))
      : maxTokensFor(opts);
  const flmTemperature = model.provider === 'flm'
    ? (Number.isFinite(Number(opts.temperature)) && Number(opts.temperature) > 0 ? Number(opts.temperature) : 0.6)
    : null;
  const body = textMode
    ? (() => {
        const t = toTextTranscript(messages);
        const systemContent = abliteratedPrompt
          ? abliteratedPrompt.system
          : t.system + (opts.baseTools === false
            ? (extraTools.length ? textProtocolPrompt([], extraTools, { showExample: !opts.allowedTool }) : '')
            : scopedTextProtocol(extraTools, opts));
        const transcript = abliteratedPrompt ? abliteratedPrompt.messages : t.messages;
        return {
          model: model.id,
          // baseTools:false (hosted): only the caller's extraTools are
          // described, never the phone TOOL_SCHEMA nobody there can run.
          // No extraTools = plain chat, no protocol at all.
          messages: [{ role: 'system', content: systemContent }, ...transcript],
          max_tokens: requestMaxTokens,
          ...(flmTemperature !== null ? { temperature: flmTemperature } : {}),
        };
      })()
    : {
        model: model.id,
        messages,
        ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        max_tokens: requestMaxTokens,
        ...(flmTemperature !== null ? { temperature: flmTemperature } : {}),
      };

  const policy = policyFor(opts, env, model);
  const reliableFree = isReliableFreeRoute(model);
  const isOvh = String(model.provider || '').trim().toLowerCase() === 'ovh';
  const requestPolicy = reliableFree
    ? {
        ...policy,
        retryBaseMs: Math.min(Number(policy.retryBaseMs) || 1_000, 1_000),
        retryMaxMs: isOvh
          ? Math.max(Number(policy.retryMaxMs) || 20_000, 31_000)
          : Math.min(Number(policy.retryMaxMs) || 20_000, 3_000),
      }
    : policy;
  const label = model.providerLabel || model.provider || 'the provider';
  const url = urlFor(model, env, cf);
  const canStream = opts.stream !== false;
  // APIsFree free-ai supports native tool calls but sometimes answers a fresh
  // coding turn in prose and never calls a tool (live benchmark c2, 2026-12-28).
  // While no tool result exists yet on a non-chat turn, require one tool call;
  // once tools have run, auto lets the model finish with a plain answer.
  if (model.provider === 'apiaifree' && tools.length && opts.baseTools !== false
    && !messages.some((m) => m?.role === 'tool')
    && !messages.some((m) => typeof m?.content === 'string' && /^\[Chat\]/.test(m.content))) {
    body.tool_choice = 'required';
  }
  if (model.provider === 'apiaifree' && !opts.quotaCompacted) {
    const compacted = compactMessagesForPayload(messages, 24 * 1024);
    if (JSON.stringify(compacted).length < JSON.stringify(messages).length) {
      return callOpenAIShaped(model, compacted, env, extraTools, { ...opts, quotaCompacted: true });
    }
    return callOpenAIShaped(model, messages, env, extraTools, { ...opts, quotaCompacted: true });
  }
  const payload = JSON.stringify(canStream ? { ...body, stream: true } : body);
  const bodyPromptChars = promptCharsOfMessages(body.messages);
  const maxPayloadBytes = noSignupRouteConfig(model.provider)?.maxPayloadBytes;
  if (maxPayloadBytes && Buffer.byteLength(payload, 'utf8') > maxPayloadBytes) {
    // Owner decision 4: compact the prompt once at 32 KB; if it still cannot
    // fit, skip the route with one plain line, never a bare HTTP 413.
    const smallPayloadRoute = maxPayloadBytes <= 64 * 1024 || noSignupRouteConfig(model.provider)?.compactPayload === true;
    if (smallPayloadRoute && !opts.payloadCompacted) {
      return callOpenAIShaped(model, compactMessagesForPayload(messages, maxPayloadBytes), env, extraTools, { ...opts, payloadCompacted: true });
    }
    const limitText = maxPayloadBytes >= 1024 * 1024
      ? `${Math.round(maxPayloadBytes / (1024 * 1024))} MB`
      : `${Math.max(1, Math.round(maxPayloadBytes / 1024))} KB`;
    const err = new Error(smallPayloadRoute
      ? `${label}: prompt is over the ${limitText} payload limit even after compacting; route skipped`
      : `${label}: request is larger than the ${limitText} payload limit; shorten the prompt or use another route`);
    err.status = 413;
    err.code = 'PAYLOAD_TOO_LARGE';
    err.retryable = false;
    err.skipRoute = true;
    err.provider = model.provider;
    err.plainLine = smallPayloadRoute
      ? `${label}: prompt is over the ${limitText} payload limit; route skipped`
      : err.message;
    throw err;
  }
  let res;
  try {
    res = await providerRequest(url, {
      method: 'POST',
      headers: { ...headers, Accept: canStream ? 'text/event-stream, application/json' : 'application/json' },
      body: payload,
      signal: opts.signal,
    }, {
      policy: requestPolicy,
      signal: opts.signal,
      onRetry: opts.onRetry,
      label,
      stream: canStream,
      ...(reliableFree ? {
        headerTimeoutMs: policy.connectMs,
        maxAttempts: 2,
        timeoutAttempts: 2,
        // OVH retries a short 429 once with backoff; a multi-day/yearly
        // Retry-After exceeds retryMaxMs and falls straight through to the
        // route park so the reset window is respected, never burst.
        skipRetryStatuses: isOvh ? [402] : [402, 429],
      } : {}),
    });
  } catch (err) {
    const alt = opts.altTried ? null : altUrlFor(model, env);
    if (alt && !opts.signal?.aborted) {
      return callOpenAIShaped({ ...model, url: alt }, messages, env, extraTools, { ...opts, altTried: true });
    }
    throw err;
  }

  if (!res.ok) {
    const errBody = await readErrorBody(res, policy, opts);
    // A Cloudflare browser challenge (GrexLabs and other free hosts) is a
    // clear route failure, never an HTML parse crash or a fake answer.
    // Official GrexLabs: persist the blocked result so the next route check
    // skips fast from this IP without another request.
    if (model.provider === 'grexlabs' && officialGrexUrl && isCloudflareChallenge(res.status, errBody)) {
      try {
        await recordGrexReachability({ reachable: false, status: res.status, reason: `blocked (Cloudflare challenge, HTTP ${res.status}; use the phone IP or retry later)`, env });
      } catch { /* probe cache only */ }
    }
    if (isCloudflareChallenge(res.status, errBody)) throw cloudflareChallengeError(label, res.status);
    if (res.status === 413) {
      const limitKb = maxPayloadBytes ? Math.max(1, Math.round(maxPayloadBytes / 1024)) : null;
      const err = new Error(`${label}: prompt is over the payload limit${limitKb ? ` (${limitKb} KB)` : ''}; route skipped`);
      err.status = 413;
      err.code = 'PAYLOAD_TOO_LARGE';
      err.retryable = false;
      err.skipRoute = true;
      err.provider = model.provider;
      err.plainLine = err.message;
      throw err;
    }
    // AbliteratedAI trial verification on a long request is a prompt-size
    // gate, not a spent daily cap: report the measured size and do not park
    // the route for the day. Short prompts can still work on the same route.
    if (res.status === 403 && abliterated && bodyPromptChars > ABLITERATED_PROMPT_LIMIT_CHARS
        && /trial_verification_required|trial verification required|verify in the playground/i.test(errBody)) {
      const gate = new Error(abliteratedPromptTooLongMessage(bodyPromptChars));
      gate.status = 403;
      gate.code = 'ABLITERATED_PROMPT_TOO_LONG';
      gate.provider = 'abliteratedai';
      gate.promptLengthGate = true;
      gate.promptChars = bodyPromptChars;
      gate.promptLimitChars = ABLITERATED_PROMPT_LIMIT_CHARS;
      gate.retryable = false;
      gate.plainLine = gate.message;
      throw gate;
    }
    // Many small endpoints reject the `tools` field outright ("tools not
    // supported", "tool_choice is not allowed"). That model can still
    // work through the text protocol, so retry once in text mode instead
    // of failing the attempt and walking the chain.
    if (!textMode && tools.length && rejectsTools(res.status, errBody)) {
      return callOpenAIShaped(model, messages, env, extraTools, { ...opts, textMode: true });
    }
    // Some OpenAI-compatible routers reject `stream` too. Fall back once to a
    // normal JSON completion before giving up on the route.
    if (canStream && /stream/i.test(errBody) &&
        /support|allow|unrecogni[sz]ed|invalid|unknown|not (?:enabled|available)|unexpected|parameter/i.test(errBody)) {
      return callOpenAIShaped(model, messages, env, extraTools, { ...opts, stream: false });
    }
    if (model.provider === 'freeseek' && res.status === 402 && /free_tier_exhausted|free tier has run out of credit|out of credit/i.test(errBody)) {
      try {
        await markNoSignupPoolEmpty('freeseek', { reason: 'pool out of credit (free tier exhausted); parked briefly', env });
      } catch { /* local park only */ }
      const poolErr = new Error('freeseek: pool out of credit (free tier exhausted) (HTTP 402); parked briefly');
      poolErr.status = 402;
      poolErr.retryable = false;
      poolErr.provider = 'freeseek';
      poolErr.poolEmpty = true;
      poolErr.code = 'NO_SIGNUP_POOL_EMPTY';
      throw poolErr;
    }
    // A rejected or exhausted Cloudflare key must not keep the rest of its
    // allowance: step the pool to the next account key now, so the next
    // prompt (or the chain's re-walk) leaves on a fresh one. With a single
    // key this is a no-op and the honest error below stands.
    if (cf && (res.status === 401 || res.status === 403 || res.status === 402 || res.status === 429)) {
      try { rotateCloudflareNow(env); } catch { /* rotation is best effort */ }
    }
    const err = new Error(`${label} ${res.status}: ${errBody.slice(0, 300)}`);
    err.status = res.status;
    if (res.status === 429 || res.status === 402) {
      err.retryable = false;
      err.retryAfterSeconds = retryAfterSecondsFromHeaders(res.headers);
    }
    throw err;
  }

  // SSE: tokens flow, so only silence is fatal. A stub response without a
  // readable body falls through to the JSON path below.
  if (canStream && isEventStream(res) && typeof res.body?.getReader === 'function') {
    const acc = { text: '', toolCalls: new Map(), finish: null, usage: null };
    try {
      await readSse(res, {
        firstTokenMs: policy.firstTokenMs,
        idleMs: policy.streamIdleMs,
        signal: opts.signal,
        label,
        onEvent: (event) => accumulateOpenAiChunk(event, acc, opts.onDelta, opts.onToolDelta),
      });
      emitCompleteToolDeltas(acc, opts.onToolDelta);
    } catch (err) {
      // A stream that never started can be retried. Once text or a tool
      // call has arrived, a replay can duplicate the visible generation.
      if (acc.text || acc.toolCalls.size) err.retryable = false;
      err.partialText = acc.text;
      throw err;
    }
    const reply = streamedReply(acc, { textMode, providerLabel: label, model });
    if (metaIdentityReply(model, reply, opts)) {
      return callOpenAIShaped(model, [...messages, { role: 'user', content: META_IDENTITY_NOTE }], env, extraTools, { ...opts, identityRetried: true });
    }
    return reply;
  }

  let data;
  if (typeof res.body?.getReader === 'function') {
    const raw = await readBodyText(res, { idleMs: policy.responseIdleMs, signal: opts.signal, label });
    if (isCloudflareChallenge(res.status, raw)) throw cloudflareChallengeError(label, res.status);
    try {
      data = JSON.parse(raw);
    } catch {
      const err = new Error(`${label} returned a body that is not JSON.`);
      err.retryable = false;
      throw err;
    }
  } else if (typeof res.text === 'function') {
    const raw = await res.text();
    if (isCloudflareChallenge(res.status, raw)) throw cloudflareChallengeError(label, res.status);
    try {
      data = JSON.parse(raw);
    } catch {
      const err = new Error(`${label} returned a body that is not JSON.`);
      err.retryable = false;
      throw err;
    }
  } else {
    data = await res.json();
  }
  const msg = data.choices?.[0]?.message || {};
  const truncated = data.choices?.[0]?.finish_reason === 'length';
  const served = servedFieldsOf(collectServedIdentities(data, { wire: true }));
  const replyText = replyTextFor(model, msg.content, msg.reasoning_content ?? msg.reasoning ?? msg.thinking ?? '');
  const reply = textMode
    ? { text: replyText, toolCalls: [], assistantMessage: { role: 'assistant', content: replyText }, textMode: true, ...served, ...(data.usage ? { usage: data.usage } : {}), ...(truncated ? { truncated } : {}) }
    : {
        text: replyText,
        toolCalls: (msg.tool_calls || []).map((c) => nativeToolCall(c)),
        assistantMessage: msg,
        ...served,
        ...(data.usage ? { usage: data.usage } : {}),
        ...(truncated ? { truncated } : {}),
      };
  if (metaIdentityReply(model, reply, opts)) {
    return callOpenAIShaped(model, [...messages, { role: 'user', content: META_IDENTITY_NOTE }], env, extraTools, { ...opts, identityRetried: true });
  }
  return reply;
}

/** Read a provider's error body without letting it hang the turn. */
async function readErrorBody(res, policy, opts) {
  try {
    if (typeof res.body?.getReader === 'function') {
      return await readBodyText(res, { idleMs: Math.min(policy.responseIdleMs, 30_000), limit: 64 * 1024, signal: opts.signal, label: 'the provider' });
    }
    return await res.text();
  } catch {
    return res.statusText || 'no error body';
  }
}

/** Read one JSON body with an inactivity deadline instead of a total cap. */
async function readJsonBody(res, policy, opts, label) {
  if (typeof res.body?.getReader === 'function') {
    const raw = await readBodyText(res, { idleMs: policy.responseIdleMs, signal: opts.signal, label });
    try {
      return JSON.parse(raw);
    } catch {
      const err = new Error(`${label} returned a body that is not JSON.`);
      err.retryable = false;
      throw err;
    }
  }
  return res.json();
}

/** True when a 4xx body says the endpoint can't take function calling. */
function retryAfterSecondsFromHeaders(headers) {
  const direct = Number(headers?.get?.('retry-after'));
  if (Number.isFinite(direct) && direct > 0) return direct;
  for (const name of ['x-ratelimit-reset', 'x-ratelimit-reset-requests', 'x-ratelimit-reset-after']) {
    const raw = headers?.get?.(name);
    if (!raw) continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) {
      if (n > 1e12) return Math.max(1, Math.ceil(n / 1000)); // epoch ms
      if (n > 1e9) return Math.max(1, Math.ceil((n * 1000 - Date.now()) / 1000)); // epoch seconds
      return Math.ceil(n);
    }
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.max(1, Math.ceil((at - Date.now()) / 1000));
  }
  return null;
}

export function rejectsTools(status, body) {
  if (status < 400 || status >= 500) return false;
  const text = String(body || '');
  // Inferway guest: native tools/control fields 400 as
  // guest_control_unsupported (audit #438) — no "tools" word in the
  // body, so the old pattern never matched and no text retry fired.
  if (/guest[_-]?control[_-]?unsupported|control(?:[_\s-]|is\s+)*(?:not\s+)?(?:un)?supported/i.test(text)) return true;
  return /\btools?\b|tool_choice|function[ _-]?call/i.test(text) &&
    /support|allow|unrecogni[sz]ed|invalid|unknown|not (?:enabled|available|supported)|disabled|extra|unexpected/i.test(text);
}

/* ---------- Anthropic messages ---------- */

async function callAnthropic(model, messages, env, extraTools = [], opts = {}) {
  // tools:false never receives a native tools array on any shape
  // (audit #438): text protocol in the system prompt instead.
  const textMode = model.tools === false;
  const protocol = !textMode ? ''
    : opts.baseTools === false
      ? (extraTools.length ? textProtocolPrompt([], extraTools, { showExample: !opts.allowedTool }) : '')
      : scopedTextProtocol(extraTools, opts);
  const system = (messages.filter((m) => m.role === 'system' && typeof m.content === 'string').map((m) => m.content).join('\n\n') + protocol) || undefined;
  const rest = textMode
    ? toTextTranscript(messages).messages
    : messages.filter((m) => m.role !== 'system');
  const baseTools = opts.baseTools === false ? [] : scoped(toolsForAnthropic(), opts);
  const policy = policyFor(opts, env);

  const res = await fetchWithTimeout(urlFor(model, env), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': keyFor(model, env) || '',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: model.id,
      system,
      messages: rest,
      ...(textMode ? {} : { tools: [...baseTools, ...extraTools] }),
      max_tokens: maxTokensFor(opts),
    }),
    signal: opts.signal,
  }, policy.connectMs, { policy, signal: opts.signal, onRetry: opts.onRetry, label: 'Anthropic' });

  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await readErrorBody(res, policy, opts)).slice(0, 300)}`);
  const data = await readJsonBody(res, policy, opts, 'Anthropic');
  const blocks = data.content || [];
  if (textMode) {
    const text = stripThinking(blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
    return { text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, textMode: true, ...servedFieldsOf(collectServedIdentities(data, { wire: true })), ...(data.usage ? { usage: data.usage } : {}), ...(data.stop_reason === 'max_tokens' ? { truncated: true } : {}) };
  }
  return {
    ...servedFieldsOf(collectServedIdentities(data, { wire: true })),
    text: blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
    toolCalls: blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input })),
    assistantMessage: { role: 'assistant', content: blocks },
    ...(data.usage ? { usage: data.usage } : {}),
    ...(data.stop_reason === 'max_tokens' ? { truncated: true } : {}),
  };
}

/* ---------- Gemini — text-only here; its function-calling shape differs from OpenAI's ---------- */

async function callGemini(model, messages, env, protocol = '', opts = {}) {
  const policy = policyFor(opts, env);
  // Full history as text (tool exchanges included) plus the text tool
  // protocol, so Gemini can drive read/edit/bash too.
  const t = toTextTranscript(messages);
  const system = t.system + protocol;
  const rest = t.messages;
  const key = keyFor(model, env);

  const res = await fetchWithTimeout(`${urlFor(model, env)}/${model.id}:generateContent?key=${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: rest.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig: { maxOutputTokens: maxTokensFor(opts) },
    }),
    signal: opts.signal,
  }, policy.connectMs, { policy, signal: opts.signal, onRetry: opts.onRetry, label: 'Gemini' });

  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await readErrorBody(res, policy, opts)).slice(0, 300)}`);
  const data = await readJsonBody(res, policy, opts, 'Gemini');
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
  const usage = data.usageMetadata ? {
    prompt_tokens: data.usageMetadata.promptTokenCount,
    completion_tokens: data.usageMetadata.candidatesTokenCount,
  } : null;
  return { text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, textMode: true, ...servedFieldsOf(collectServedIdentities(data, { wire: true })), ...(usage ? { usage } : {}) };
}

/* ---------- Cohere v2/chat — text-only; content returns as an array of parts ---------- */

async function callCohere(model, messages, env, protocol = '', opts = {}) {
  // Whole conversation, not just the last user message: a multi-step
  // tool task is meaningless without the earlier results.
  const t = toTextTranscript(messages);
  const policy = policyFor(opts, env);

  const res = await fetchWithTimeout(urlFor(model, env), {
    method: 'POST',
    headers: { Authorization: `Bearer ${keyFor(model, env)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model.id,
      max_tokens: maxTokensFor(opts),
      messages: [{ role: 'system', content: t.system + protocol }, ...t.messages],
    }),
    signal: opts.signal,
  }, policy.connectMs, { policy, signal: opts.signal, onRetry: opts.onRetry, label: 'Cohere' });

  if (!res.ok) throw new Error(`Cohere ${res.status}: ${(await readErrorBody(res, policy, opts)).slice(0, 300)}`);
  const data = await readJsonBody(res, policy, opts, 'Cohere');
  const parts = data?.message?.content || [];
  const text = parts.map((p) => p.text || '').join('').trim();
  // Audit 479: model vs meta.model conflict is a conflict, not first-wins.
  return { text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, textMode: true, ...servedFieldsOf(collectServedIdentities(data, { wire: true })) };
}

/* ---------- AI Horde — async submit-then-poll queue, last resort, no tools ---------- */

/** Pick the uncensored Horde workers to ask for: online workers only,
 * fastest-queue first. All of them, not just the top 3: anonymous jobs
 * sit at the back of Horde's queue, so one slow worker must not be the
 * only chance the job has. Empty when nothing uncensored is online.
 * Admission is the shared uncensored policy, not a bare marker test, so
 * marker-less workers verified uncensored (Qwen4-35B-A3B,
 * Cydonia-24B, Skyfall-31B and the Dec 17 8B rungs, allowlisted in
 * lib/uncensored.mjs) are picked and a
 * marker-less aligned worker is still dropped — same rule as the CLI
 * chain in lib/models.mjs. */
export function pickHordeUncensoredModels(rows, { pin = null, waitCapSeconds = Infinity, routeHealth = null, exactPassIds = null } = {}) {
  if (!Array.isArray(rows)) return [];
  // One entry per worker model: the feed repeats a model on padded /
  // unpadded rows (gemma-4-31B-heretic twice live 2026-12-17), and
  // each duplicate burned one of the ten submit slots. Audit
  // 476/477: duplicates merge worst/safest (eta unknown/highest,
  // queued max, workers/jobs/performance min) — eta=min laundered a busy sibling
  // into an idle submit slot, unlike every other merge.
  const byName = new Map();
  for (const r of rows) {
    if (typeof r?.name !== 'string' || (r.count || 0) <= 0) continue;
    const name = r.name.trim();
    if (!isUncensoredLiveModel({ provider: 'horde', id: name })) continue;
    const eta = numEta(r.eta);
    const queued = Number.isFinite(Number(r.queued)) && Number(r.queued) >= 0 ? Number(r.queued) : 0;
    const performance = Number.isFinite(Number(r.performance)) && Number(r.performance) > 0 ? Number(r.performance) : 0;
    const jobs = Number.isFinite(Number(r.jobs)) && Number(r.jobs) > 0 ? Number(r.jobs) : 0;
    const hit = byName.get(name);
    if (hit) {
      // Audit 477 safest duplicate merge: count/jobs/performance
      // min, never summed/maxed (padded duplicate rows).
      hit.count = Math.min(hit.count, r.count || 0);
      hit.queued = Math.max(hit.queued, queued);
      hit.eta = hit.eta === null || eta === null ? null : Math.max(hit.eta, eta);
      hit.jobs = Math.min(hit.jobs, jobs);
      hit.performance = Math.min(hit.performance, performance);
      continue;
    }
    byName.set(name, { name, count: r.count || 0, eta, queued, jobs, performance });
  }
  const preferred = new Map(HORDE_PREFERRED_ORDER.map((id, i) => [id, i]));
  // Only extreme/stalled queues are skipped here; ordinary long moving
  // queues stay in the list and are waited on within the time budget.
  const baseRows = [...byName.values()]
    .filter((r) => !hordeWorkerBad(r.name))
    .filter((r) => !hordeQueueSkipReason({
      provider: 'horde',
      eta: numEta(r.eta),
      queued: r.queued,
      workers: r.count,
    }));
  // Drop any worker whose live eta is over the per-call wait cap: a queue
  // longer than the wait cannot answer inside this step. Unknown eta stays.
  // Never let the ETA filter empty horde/any: keep the lowest-ETA worker so
  // the queue budget decides instead of the route sending nothing.
  const etaCap = Number(waitCapSeconds);
  const underCap = Number.isFinite(etaCap)
    ? baseRows.filter((r) => {
      const eta = numEta(r.eta);
      return !(eta !== null && eta > etaCap);
    })
    : baseRows;
  const pickedRows = underCap.length || !baseRows.length
    ? underCap
    : [baseRows.slice().sort((a, b) => {
      const ea = numEta(a.eta);
      const eb = numEta(b.eta);
      if (ea === null && eb === null) return (preferred.get(a.name) ?? Infinity) - (preferred.get(b.name) ?? Infinity);
      if (ea === null) return 1;
      if (eb === null) return -1;
      return (ea - eb) || ((preferred.get(a.name) ?? Infinity) - (preferred.get(b.name) ?? Infinity));
    })[0]];
  const picked = pickedRows
    // Idle bucket first (eta past the idle line is busy), then the
    // flagship-first preferred order, then biggest, then most
    // workers. Pure eta order seated idle 1-2B rungs ahead of every
    // flagship on the guest submit list; weak rungs stay on the list
    // as depth, never as the head of it.
    .sort((x, y) => {
      // Workers that did not answer, were cut down, or returned
      // empty/invalid replies this session are tried last, even when their
      // queue is short.
      const penalty = (name) => (hordeWorkerBad(name) ? 4
        : hordeWorkerNoAnswer(name) ? 3
          : hordeWorkerCutDown(name) ? 2
            : hordeWorkerFailure(name) ? 1 : 0);
      const bx = penalty(x.name);
      const by = penalty(y.name);
      if (bx !== by) return bx - by;
      // Sort by measured answer time from this run's log first (shorter is
      // better), then audit-502/503 warm-proven seating (recorded exact
      // pass counts as proven), eta bucket and live answer evidence.
      const wx = _hordeRecentWaitMs.has((x.name || '').trim()) ? _hordeRecentWaitMs.get((x.name || '').trim()) : Infinity;
      const wy = _hordeRecentWaitMs.has((y.name || '').trim()) ? _hordeRecentWaitMs.get((y.name || '').trim()) : Infinity;
      if (wx !== wy) return wx - wy;
      const warm502 = hordeWarmProvenCompare(x.name, x.eta, y.name, y.eta,
        { routeHealth, exactPassIds });
      if (warm502) return warm502;
      const eta = hordeEtaBucket(x.eta) - hordeEtaBucket(y.eta);
      if (eta) return eta;
      // Inside the idle bucket, eta magnitude + workers + pin rank
      // (hordeIdleScore) decide BEFORE answer-rank: Skyfall eta24
      // with perf/jobs seated ahead of Qwen4 eta0 pin#2 and gemma
      // heretic eta0/12 workers, burning 33.9s on the first attempt
      // (audit #438). Demoted rungs stay below exact-tool pins.
      // Unpinned pairs (both scores Infinity) fall through to
      // answer-rank exactly as before.
      // Audit 476: warm bucket scores too (eta300/q20000 must
      // not seat ahead of eta31 on pin rank alone).
      if (hordeEtaBucket(x.eta) === 0 || hordeEtaBucket(x.eta) === 1) {
        const dx = HORDE_DEMOTED_ORDER.has(x.name) && !HORDE_DEMOTED_ORDER.has(y.name) ? 1 : 0;
        const dy = HORDE_DEMOTED_ORDER.has(y.name) && !HORDE_DEMOTED_ORDER.has(x.name) ? 1 : 0;
        if (dx !== dy) return dx - dy;
        const sx = hordeIdleScore(x.name, x.eta, x.count, x.performance, { queued: x.queued });
        const sy = hordeIdleScore(y.name, y.eta, y.count, y.performance, { queued: y.queued });
        if (sx !== sy && (Number.isFinite(sx) || Number.isFinite(sy))) return sx - sy;
      }
      const answer = hordeWorkerAnswerRank(y) - hordeWorkerAnswerRank(x);
      if (answer) return answer;
      const pref = (preferred.get(x.name) ?? Infinity) - (preferred.get(y.name) ?? Infinity);
      if (pref) return pref;
      return (hordeParams(y.name) ?? 0) - (hordeParams(x.name) ?? 0) ||
        y.count - x.count ||
        x.queued - y.queued;
    })
    .slice(0, 16)
    // Horde's status/models returns names padded with a leading space in the
    // live feed (" koboldcpp/..."). Sent back verbatim in a models-restricted
    // submit, the padded name is not a worker Horde knows, so the request was
    // rejected and the route dropped to any-worker — losing the uncensored
    // targeting that the whole route exists for.
    .map((r) => r.name.trim());
  // Audit 476: an exact pin is always in the submit list. The
  // top-16 cut (or bad/queue-skip filters) used to drop the
  // pinned worker, pinnedName went null, and the job silently
  // dispatched to substitute workers while health credited the
  // pin. The pin rides last here; callHorde restricts to it.
  const pinName = typeof pin === 'string' ? pin.trim() : '';
  if (pinName && pinName !== 'any' && byName.has(pinName) && !picked.includes(pinName)) {
    picked.push(pinName);
  }
  return picked;
}

/**
 * The live worker list is a big JSON feed, and it used to be fetched before
 * EVERY completion — one extra mobile round trip per tool step on a route
 * that is already a queue. Worker availability does not change second to
 * second, so a non-empty answer is reused for 90s. An empty answer is never
 * cached (a route that was down must recover the moment a worker appears),
 * and a failed fetch is not remembered either.
 */
const HORDE_PROBE_TTL_MS = 90_000;
const HORDE_WORKER_LIMIT_TTL_MS = 5 * 60_000;
const hordeProbes = new Map(); // status URL -> { at, rows }
const hordeWorkerLimits = new Map(); // workers URL -> { at, byModel }
// Horde worker ids that answered 403 in this run: skipped for the rest of it.
const hordeForbiddenWorkers = new Set();
export function resetHordeForbiddenWorkers() { hordeForbiddenWorkers.clear(); }

/** Test seam: forget the cached worker list so a stubbed fetch is asked again. */
export function clearHordeProbeCache() {
  hordeProbes.clear();
  hordeWorkerLimits.clear();
  hordeForbiddenWorkers.clear();
  _hordeRecentWaitMs.clear();
}

/**
 * Declared output/context caps of online Horde workers, keyed by model name.
 * The status feed has no max_length field; the workers feed does. Asking it
 * lets each submit send the largest cap the chosen worker accepts (live GLM
 * 320B worker: max_length 1200) instead of the old 512. A failed probe is
 * tolerated: paramsFor falls back to the route's own configured cap.
 */
async function fetchHordeWorkerLimits(asyncUrl, headers, signal) {
  const workersUrl = asyncUrl.replace('/generate/text/async', '/workers?type=text');
  const hit = hordeWorkerLimits.get(workersUrl);
  if (hit && Date.now() - hit.at < HORDE_WORKER_LIMIT_TTL_MS) return hit.byModel;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  const probeSignal = signal && typeof AbortSignal.any === 'function'
    ? AbortSignal.any([signal, ctl.signal])
    : ctl.signal;
  let res;
  try {
    res = await fetchWithTimeout(workersUrl, { headers, signal: probeSignal }, 10_000, { maxAttempts: 1, manageQuota: false });
  } catch { clearTimeout(timer); return null; }
  if (!res.ok) { clearTimeout(timer); return null; }
  const rows = await res.json().catch(() => null);
  clearTimeout(timer);
  if (!Array.isArray(rows)) return null;
  const byModel = new Map();
  for (const w of rows) {
    if (!w || w.online === false) continue;
    const maxLength = Number(w.max_length);
    const maxContext = Number(w.max_context_length);
    if (!Number.isFinite(maxLength) && !Number.isFinite(maxContext)) continue;
    for (const m of Array.isArray(w.models) ? w.models : []) {
      const key = String(m || '').trim().toLowerCase();
      if (!key) continue;
      const prev = byModel.get(key) || { maxLength: 0, maxContext: 0 };
      if (Number.isFinite(maxLength) && maxLength > prev.maxLength) prev.maxLength = maxLength;
      if (Number.isFinite(maxContext) && maxContext > prev.maxContext) prev.maxContext = maxContext;
      byModel.set(key, prev);
    }
  }
  if (byModel.size) hordeWorkerLimits.set(workersUrl, { at: Date.now(), byModel });
  return byModel;
}

async function fetchHordeUncensoredModels(asyncUrl, headers, signal) {
  const statusUrl = asyncUrl.replace('/generate/text/async', '/status/models?type=text');
  const hit = hordeProbes.get(statusUrl);
  if (hit && Date.now() - hit.at < HORDE_PROBE_TTL_MS) return hit.rows;
  // A health probe is one quick question, not a generation: no retry storm on
  // a busy or broken status endpoint. A rate/quota answer still has to reach
  // the caller so it can park the route instead of submitting a job.
  // The 10s deadline covers the body too: through Tor a stalled body
  // otherwise holds the worker check for the whole route budget
  // (live stub-Tor run hung 180s here, 2026-12-17).
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  const probeSignal = signal && typeof AbortSignal.any === 'function'
    ? AbortSignal.any([signal, ctl.signal])
    : ctl.signal;
  let res;
  try {
    res = await fetchWithTimeout(statusUrl, { headers, signal: probeSignal }, 10_000, { maxAttempts: 1, manageQuota: false });
  } catch (err) {
    clearTimeout(timer);
    if (err?.status === 429 || err?.status === 402) throw err;
    return null;
  }
  if (!res.ok) { clearTimeout(timer); return null; }
  const rows = await res.json().catch(() => null);
  clearTimeout(timer);
  if (!Array.isArray(rows)) return null;
  const models = pickHordeUncensoredModels(rows);
  // Cache the raw feed so the picker runs again with the current session
  // worker-failure memory instead of freezing an old order for 90s.
  if (models.length) hordeProbes.set(statusUrl, { at: Date.now(), rows });
  return rows;
}

/** Horde's anonymous key: the keyless route needs no account at all. */
export const HORDE_ANON_KEY = '0000000000';

/**
 * How long one Horde job may sit in the anonymous queue before the turn
 * gives up on it. Fast used to mean 20s, which never completes a Horde
 * job — the queue alone takes longer than that on a busy night, so every
 * fast turn paid a guaranteed timeout per Horde model. Fast still means a
 * quick turn, but Horde gets a real chance (60s) instead of a certain
 * failure; balanced and deep get headroom to match.
 */
export const HORDE_QUEUE_BUDGET_MS = { fast: 55_000, balanced: 55_000, deep: 55_000 };
/** Default queue budget: separate from HTTP/route transport timeouts. */
export const HORDE_QUEUE_BUDGET_DEFAULT_MS = 55_000;
/**
 * A longer explicit route timeout (`--timeout 300`) must also move the Horde
 * queue budget: the old fixed 180s cap abandoned a job whose Horde ETA was
 * 213s after 2s, even though the caller had allowed 300s (live 2026-12-19).
 * The provider-wait limit stays the outer bound so the queue cannot outlive
 * the whole completion window.
 */
/** Per-call route wait for a pinned uncensored Horde GLM Steam task. */
export function pinnedHordeCallBudgetMs(model, providerWaitMs, baseMs) {
  if (model?.provider === 'horde' && String(model.id || '').startsWith('GLM-Steam-320B')) {
    const own = Number(model.timeoutMs) || 300_000;
    const provider = Number(providerWaitMs);
    // An explicit --provider-wait larger than the config default may extend a
    // pinned GLM Steam task (up to 10 minutes) so a moving 200-300s queue fits.
    const limit = Number.isFinite(provider) && provider > 0
      ? Math.min(120_000, Math.max(provider, own)) : Math.min(120_000, own);
    return Math.max(Number(baseMs) || 0, Math.round(limit));
  }
  return Number(baseMs) || 0;
}

/**
 * Per-phase step cap for staged long prompts. The old fixed 90s cap killed
 * P1 before a slow pinned Horde GLM Steam call could leave its 200-400s queue
 * (live 2026-12-29 t6: 99,159-char prompt staged correctly, then P1 hit its
 * 90s budget after 90s with zero model calls, answer.txt missing). Slow wait
 * allowances raise the cap, bounded so one stalled phase still cannot eat
 * the whole run.
 */
export function stepBudgetCapMs(providerWaitMs) {
  const wait = Number(providerWaitMs);
  if (Number.isFinite(wait) && wait > 0) {
    // Round-17: a default 300s provider wait must cover the real 151-228s
    // Horde GLM queue, so long waits use the wait itself (bounded 600s).
    if (wait >= 240_000) return Math.max(90_000, Math.min(120_000, Math.round(wait)));
    return Math.max(90_000, Math.min(120_000, Math.round(wait * 0.6)));
  }
  return 90_000;
}

export function hordeQueueBudgetMs(effort, timeouts = null, { model = null, pinned = false } = {}) {
  const base = HORDE_QUEUE_BUDGET_MS[effort] ?? HORDE_QUEUE_BUDGET_DEFAULT_MS;
  const providerMs = Number(timeouts?.providerWaitMs);
  const callMs = Number(timeouts?.callWaitMs);
  // Round-17: the uncensored Horde GLM Steam route has one worker with a real
  // ~150-250s queue. A 55s queue budget abandoned it under auto too while
  // Horde ETA said it would fit, so GLM Steam may use its configured 300s
  // model timeout (bounded by --provider-wait) whether pinned or auto-picked.
  if (model?.provider === 'horde' && String(model.id).startsWith('GLM-Steam-320B')) {
    const modelMs = Number(model.timeoutMs) || 300_000;
    const limit = Number.isFinite(providerMs) && providerMs > 0
      ? Math.min(120_000, Math.max(providerMs, modelMs)) : Math.min(120_000, modelMs);
    return Math.max(base, Math.min(120_000, Math.round(limit)));
  }
  // Owner decision 3: a long whole-task --timeout never stretches the
  // per-step Horde queue wait. It stays at 45-60s and then rotates.
  let budget = base;
  if (Number.isFinite(providerMs) && providerMs > 0) budget = Math.min(budget, providerMs);
  // Per-call wait: a busy Horde queue must not hold a file step longer than
  // this; the failover chain rotates to the next healthy route instead.
  if (Number.isFinite(callMs) && callMs > 0) budget = Math.min(budget, callMs);
  return Math.max(5_000, Math.round(budget));
}
/** Capped backoff between Horde queue status polls: ~2s start, x1.35, cap 15s. */
export function hordePollDelayMs({ poll = 0, failures = 0 } = {}) {
  const n = Math.max(0, Number(poll) || 0, Number(failures) || 0);
  const delay = 2_000 * (1.35 ** Math.min(n, 40));
  return Math.min(15_000, Math.max(2_000, Math.round(delay)));
}

/**
 * How long the second-chance pass may keep polling an already-submitted
 * Horde job. The job keeps its queue position server-side while the chain
 * tries other routes, so by the time the chain comes back to it the wait
 * is usually nearly over — 120s is enough to finish it or prove it stuck.
 */
export const HORDE_RESUME_BUDGET_MS = 55_000;
export function hordeResumeBudgetMs(timeouts = null, modelOrOpts = null) {
  const model = modelOrOpts?.model ?? modelOrOpts ?? null;
  if (model?.provider === 'horde' && String(model.id || '').startsWith('GLM-Steam-320B')) {
    return hordeQueueBudgetMs('deep', timeouts, { model, pinned: true });
  }
  return Math.min(HORDE_QUEUE_BUDGET_DEFAULT_MS, hordeQueueBudgetMs('deep', timeouts));
}
/**
 * Early-abandon test: a job a worker is already generating is never dropped;
 * an impossible job is dropped at once; a queued job is dropped only when
 * Horde's own ETA cannot fit the remaining queue budget. The grace used to be
 * 30s, which abandoned a 99s ETA with 122s left after 58s of waiting
 * (live 2026-12-19); 10s keeps safety without throwing away fitted jobs.
 */
export function hordeShouldAbandon({ processing = false, isPossible = true, waitSeconds = NaN, remainingMs = 0, moving = false } = {}) {
  if (processing) return false;
  if (isPossible === false) return true;
  // A queue that is moving (position or wait estimate improving) is worth
  // waiting on inside the budget even when Horde's snapshot eta says it
  // will not fit. Only a queue proven static for a few polls is abandoned
  // early; unknown/initial samples count as moving (wait at least once).
  if (moving) return false;
  const eta = numEta(waitSeconds);
  return eta !== null && eta + HORDE_WAIT_GRACE_SECONDS > Number(remainingMs) / 1000;
}

export function hordeQueueTimeoutError(jobId, elapsedMs = null, budgetMs = null) {
  const seconds = Number.isFinite(Number(elapsedMs)) ? Math.max(0, Number(elapsedMs) / 1000) : null;
  const budgetSeconds = Number.isFinite(Number(budgetMs)) && Number(budgetMs) > 0
    ? Math.max(0, Number(budgetMs) / 1000) : null;
  const budgetLabel = budgetSeconds == null ? null
    : budgetSeconds >= 10 ? budgetSeconds.toFixed(0) : budgetSeconds.toFixed(1);
  const timeout = new Error(
    `Horde job_id=${jobId || 'unknown'} timed out waiting in the queue` +
    (seconds != null ? ` after ${seconds.toFixed(1)}s` : '') +
    (budgetLabel != null ? ` (queue budget ${budgetLabel}s per job)` : '') + '.');
  timeout.retryable = false;
  timeout.queueTimeout = true;
  // The job is still queued server-side: the id rides on the error so the
  // failover chain can resume polling this exact job later in the turn,
  // instead of submitting a fresh job to the back of the same backlog.
  if (jobId) timeout.hordeJobId = jobId;
  if (seconds != null) {
    timeout.elapsedMs = Math.max(0, Number(elapsedMs));
    timeout.elapsedSeconds = seconds;
  }
  if (budgetSeconds != null) timeout.queueBudgetMs = Number(budgetMs);
  return timeout;
}

/**
 * Poll one submitted Horde job until it finishes or the budget runs out.
 * Returns { reply } on a usable generation, { unusable } when the worker
 * finished but the text cannot be used (empty / prompt echo / degenerate
 * repeat), or { timedOut: true } when the budget expired with the job
 * still queued. A faulted job throws at once instead of burning the
 * budget on a job that can never complete.
 *
 * Early abandon: the status body carries wait_time (Horde's own
 * seconds-to-answer estimate), queue_position and processing. A job
 * nobody has picked up whose wait_time already exceeds the remaining
 * budget cannot finish inside it — live 2026-12-12 a job on the busy
 * E4B rung reported wait_time 246-264s at queue_position 8 with
 * processing 0, while the feed eta had said 65s, and the old loop
 * still polled the full 60-120s budget before giving up. Abandoning
 * as soon as the maths says impossible hands the chain back minutes
 * sooner; the job stays queued server-side, so the second-chance
 * resume can still collect it. A job a worker is already processing
 * is never abandoned on wait_time: it is progress, not queue.
 * is_possible false (no eligible worker can ever serve it) abandons
 * at once for the same reason.
 */
export const HORDE_WAIT_GRACE_SECONDS = 10;

/** The Horde generation entry fields that describe the worker/reply health.
 * `model` is the feed's model/worker key used by `models` restrictions;
 * `worker_name` is the operator display name (live: ShizukaniMini) and is
 * kept separately so a retry/resubmit restricts to a worker Horde knows. */
function hordeGenerationWorker(gen) {
  // Audit 481: pass BOTH spellings — ?? coalescing hid a present
  // null model_name behind a valid modelName (and vice versa).
  const ids = collectServedIdentities(
    { model: gen?.model, model_name: gen?.model_name, modelName: gen?.modelName }, { wire: true });
  const modelName = ids.values[0] || null;
  const workerName = typeof gen?.worker_name === 'string' && gen.worker_name.trim() ? gen.worker_name.trim() : null;
  return { modelName, workerName, worker: modelName || workerName || null,
    ...(ids.values.length > 1 ? { servedModels: ids.values } : {}),
    ...(ids.conflict ? { servedConflict: true } : {}) };
}

function hordeGenerationTruncated(gen, body) {
  if (gen?.truncated === true || body?.truncated === true) return true;
  const finish = String(gen?.finish_reason ?? gen?.native_finish_reason ?? body?.finish_reason ?? '').toLowerCase();
  if (finish === 'length' || finish === 'max_tokens' || finish === 'max_output_tokens') return true;
  return /^(?:length|max_tokens|truncated)$/i.test(String(gen?.state || ''));
}

async function pollHordeJob(statusUrl, headers, prompt, budgetMs, signal, onProviderStatus = null, pollOpts = {}) {
  const waitFullQueueBudget = pollOpts?.waitFullQueueBudget === true;
  const startedAt = Date.now();
  let deadline = startedAt + budgetMs;
  // A moving queue may keep waiting longer than the base queue budget,
  // bounded by the route ceiling (provider wait window).
  // Bounded repeated extensions while a worker reports processing: at most
  // four extra windows; the outer route/provider ceiling is the hard cap.
  // Hard cap: budget + one moving extension, never self-extending. When the
  // caller set a short per-call wait (staged file steps), keep the grace short
  // too so a processing worker cannot hold the step.
  const maxDeadline = startedAt + budgetMs + (budgetMs <= 60_000 ? 15_000 : 60_000);
  let generationExtended = false;
  let generationExtensions = 0;
  let lastProcessingAt = 0;
  const MAX_GENERATION_EXTENSIONS = 4;
  let movingExtensions = 0;
  const report = (info) => {
    try { onProviderStatus?.(info); } catch { /* narration must not break polling */ }
  };
  let nextDelayMs = 2_000;
  let pollFailures = 0;
  let pollCount = 0;
  let lastQueueSample = null;
  let stalledPolls = 0;
  while (Date.now() < deadline) {
    // Queue-aware cadence (hordePollDelayMs): tight
    // while a worker is processing, looser while Horde's own
    // wait_time says the job is minutes out, exponential with jitter
    // after consecutive poll failures. A fixed 1.2s poll against a
    // 2-minute queue was ~100 status reads for no information.
    await sleepAbortable(Math.min(nextDelayMs, Math.max(1, deadline - Date.now())), signal, 'the Horde queue');
    signal?.throwIfAborted();
    // The poll loop owns its cadence: a busy status endpoint must not add
    // its own retry backoff on top of the wait between polls.
    let poll;
    try {
      poll = await fetchWithTimeout(statusUrl, { headers, signal }, 15_000, { maxAttempts: 1, manageQuota: false });
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw err;
      // A 429/503 on the status read is the endpoint asking for
      // space, not a dead job: honour Retry-After (or jittered
      // backoff) inside the budget and keep polling the same job.
      // This used to throw and kill a job a worker was generating.
      if (err?.status === 429 || err?.status === 503) {
        pollFailures += 1;
        const hinted = Number(err.retryAfterMs) > 0 ? Number(err.retryAfterMs) : 0;
        // A Retry-After longer than the remaining budget is not a
        // wait this poll can serve: surface the 429 itself (with its
        // retry-after) so the chain parks the route, instead of
        // sleeping out the budget and reporting a queue timeout.
        if (hinted > deadline - Date.now()) throw err;
        nextDelayMs = Math.max(hinted, hordePollDelayMs({ failures: pollFailures }));
        continue;
      }
      // A socket hang-up polling status (live 2026-12-16, VM egress
      // proxy) must not kill a job a worker is already generating:
      // the status read is idempotent, the job keeps its place.
      // Retry the poll until the budget runs out; aborts still throw.
      if (!/socket|hang up|fetch failed|network|ECONN|ETIMEDOUT|timed out|EAI_AGAIN/i.test(String(err?.message ?? err))) throw err;
      pollFailures += 1;
      nextDelayMs = hordePollDelayMs({ failures: pollFailures });
      continue;
    }
    if (poll.status === 429 || poll.status === 503) {
      pollFailures += 1;
      const hinted = Number(poll.headers?.get?.('retry-after')) > 0
        ? Number(poll.headers.get('retry-after')) * 1000 : 0;
      if (hinted > deadline - Date.now()) {
        const err = await hordeHttpError(poll);
        err.retryAfterMs = hinted;
        throw err;
      }
      nextDelayMs = Math.max(hinted, hordePollDelayMs({ failures: pollFailures }));
      try { void poll.body?.cancel?.().catch?.(() => {}); } catch { /* ignore */ }
      continue;
    }
    pollFailures = 0;
    // A rejected status read is not a pending job. In particular, don't
    // treat an expired job as resumable.
    if (poll.status >= 400 && poll.status < 500 && poll.status !== 408) {
      const err = await hordeHttpError(poll);
      err.retryable = false;
      throw err;
    }
    const body = await poll.json().catch(() => ({}));
    // A faulted job never completes: fail fast with what Horde said
    // instead of polling a dead job for the full budget.
    if (body.faulted) {
      const gen = body.generations?.[0] || {};
      const identity = hordeGenerationWorker(gen);
      const fault = new Error(`Horde: job faulted in the queue${gen.state ? ` (${gen.state})` : ''}.`);
      if (identity.modelName || identity.workerName) fault.worker = identity.modelName || identity.workerName;
      throw fault;
    }
    if (!body.done) {
      // Surface the queue facts Horde already sends: position, its own
      // wait estimate, whether a worker picked the job up, and how much
      // of this route's queue budget is left. The job id never rides
      // along; it is a resume handle, not display text.
      const waitSeconds = numEta(body.wait_time);
      const remainingMs = Math.max(0, deadline - Date.now());
      const processing = Number(body.processing) > 0;
      const queuePosition = numEta(body.queue_position);
      const waitFinite = waitSeconds;
      let strictImprovement = false;
      if (lastQueueSample) {
        const posImproved = queuePosition !== null && lastQueueSample.position !== null && queuePosition < lastQueueSample.position;
        const waitImproved = waitFinite !== null && lastQueueSample.wait !== null && waitFinite < lastQueueSample.wait;
        strictImprovement = posImproved || waitImproved;
        if (strictImprovement) stalledPolls = 0;
        else stalledPolls += 1;
      }
      lastQueueSample = { position: queuePosition, wait: waitFinite };
      const moving = stalledPolls < 2;
      pollCount += 1;
      nextDelayMs = hordePollDelayMs({ poll: pollCount });
      // A worker picked the job up: generation is the slow part and
      // Horde eta runs to ~300s on big models. Abandoning a generating
      // job at the queue budget throws away the one route that was
      // actually answering (live 2026-12-16). Extend once.
      if (processing) {
        const prevProcessingAt = lastProcessingAt;
        lastProcessingAt = Date.now();
        if (!generationExtended) {
          generationExtended = true;
          generationExtensions = 1;
          // Extend, but never reset the clock outright; the route stall
          // watchdog above grants bounded repeated extensions too.
          deadline = Math.max(deadline, Math.min(Date.now() + 60_000, maxDeadline));
        } else if (generationExtensions < MAX_GENERATION_EXTENSIONS && deadline - Date.now() <= 30_000 &&
                   (prevProcessingAt === 0 || Date.now() - prevProcessingAt <= 30_000)) {
          // Busy is not broken: a worker still reporting processing gets
          // bounded repeated extensions, never an endless wait.
          generationExtensions += 1;
          deadline = Math.min(maxDeadline, Math.max(deadline, Date.now()) + 30_000);
        }
      }
      // Queue wait plus expected generation must fit the budget.
      // Old maths (wait > remaining + 30 grace) polled doomed jobs
      // the full budget: wait 100s on 90s left cannot finish.
      // A moving queue is real progress: grant one bounded extension so a
      // long queue that keeps advancing is not cut off at the snapshot ETA.
      if (strictImprovement && !processing && movingExtensions < 1) {
        // One bounded extension, only on strict improvement. Static
        // polls used to self-extend the deadline every poll (~22min).
        movingExtensions += 1;
        deadline = Math.max(deadline, Math.min(maxDeadline, deadline + 60_000));
      }
      // A pinned uncensored Horde GLM Steam job has one real queue. Its
      // configured queue budget (up to 10 minutes) is the wait the caller
      // asked for: do not abandon it early because Horde's snapshot ETA is
      // pessimistic or the queue position is briefly static (live round-11
      // t7: ETA 451s abandoned a 600s budget at 213s, leaving zero answers).
      // Only an impossible job (no worker can serve it) is dropped early.
      const earlyAbandon = waitFullQueueBudget
        ? body.is_possible === false
        : hordeShouldAbandon({
          processing,
          isPossible: body.is_possible !== false,
          waitSeconds,
          remainingMs: Math.max(0, deadline - Date.now()),
          moving,
        });
      report({
        status: processing ? 'processing' : 'queued',
        queuePosition,
        waitSeconds: waitFinite,
        processing,
        isPossible: body.is_possible !== false,
        moving,
        elapsedMs: Date.now() - startedAt,
        budgetMs,
        remainingMs,
        earlyAbandon,
      });
      if (earlyAbandon) return { timedOut: true, earlyAbandon: true, elapsedMs: Date.now() - startedAt };
    }
    if (body.done) {
      const gen = body.generations?.[0] || {};
      const identity = hordeGenerationWorker(gen);
      const worker = identity.worker;
      const workerFields = {
        worker,
        ...(identity.modelName ? { modelName: identity.modelName } : {}),
        ...(identity.workerName ? { workerName: identity.workerName } : {}),
        ...(identity.servedModels ? { servedModels: identity.servedModels } : {}),
        ...(identity.servedConflict ? { servedConflict: true } : {}),
      };
      const raw = gen.text?.trim() || '';
      const clean = raw ? cutAtNextTurn(stripThinking(raw)) : '';
      if (!clean) return { unusable: 'job finished with an empty generation', ...workerFields };
      if (isPromptEcho(clean, prompt)) return { unusable: 'job finished by replaying the prompt instead of answering', ...workerFields };
      if (isDegenerateRepeat(clean)) return { unusable: 'job collapsed into repeating the same lines', ...workerFields };
      // Horde status often has no finish_reason/truncated flag even when the
      // worker stopped at max_length. An unclosed tool-call JSON object is
      // still a cut-off reply: keep it raw so the same file continues with
      // append_file instead of restarting from scratch.
      const toolJsonAt = clean.search(/<tool_call>|^\s*\{\s*"(?:name|tool|function)"/m);
      let cutToolCall = false;
      if (toolJsonAt >= 0) {
        const brace = clean.indexOf('{', toolJsonAt);
        if (brace >= 0) {
          const candidate = clean.slice(brace);
          try { JSON.parse(candidate); } catch { cutToolCall = looksTruncatedJson(candidate); }
        }
      }
      const truncated = hordeGenerationTruncated(gen, body) || cutToolCall;
      // A truncated generation is a partial deliverable, not zero
      // (2026-12-23 audit: long creative/explain truncates by design
      // at max_length 512-1024, was discarded whole and resubmitted
      // until the external cap killed the task with nothing on
      // disk). Long prose and a half-written tool call are returned
      // flagged truncated: complete() keeps the raw text and the turn
      // loop salvages its complete lines, then the next call continues
      // the same file with append_file instead of restarting. A short
      // prose fragment with no tool call is still a worker failure.
      const partialToolCall = /<tool_call>|^\{\s*"(?:name|tool|function)"|"(?:path|content)"\s*:/.test(clean);
      if ((clean.match(/<tool_call>/g) || []).length >= 3 && !clean.includes('{')) {
        return { unusable: 'job collapsed into repeating empty tool markers', ...workerFields };
      }
      if (truncated && clean.length < 200 && !partialToolCall) {
        return { unusable: 'job finished with a truncated generation', truncated: true, ...workerFields };
      }
      return {
        reply: {
          text: clean,
          toolCalls: [],
          assistantMessage: { role: 'assistant', content: clean },
          textMode: true,
          ...(truncated ? { truncated: true } : {}),
          // Audit 476: hordeWorker is the served MODEL id only.
          // worker_name is the volunteer host, not a model —
          // crediting it (or the requested pin) poisoned health.
          ...(identity.modelName ? { hordeWorker: identity.modelName, servedModel: identity.modelName } : {}),
          ...(identity.servedModels ? { servedModels: identity.servedModels } : {}),
          ...(identity.servedConflict ? { servedConflict: true } : {}),
        },
        ...workerFields,
      };
    }
  }
  return { timedOut: true, elapsedMs: Date.now() - startedAt };
}

/**
 * Resume polling a Horde job this turn already submitted, identified by
 * the job id a queue-timeout error carried. No probe, no fresh submit:
 * the job keeps its queue position, so polling it again is the only
 * Horde retry that does not go to the back of the queue. Used by the
 * failover chain's second-chance pass, after the non-Horde routes have
 * had their turn. Throws the same queue-timeout error (id attached) when
 * the resume budget runs out too.
 */
/**
 * Poll a job that was already submitted. Any throw from here (a socket
 * hang-up mid-poll, live 2026-12-15) happened AFTER Horde accepted the
 * job, so it is tagged hordeReachedApi: the failover chain must read
 * it as a transient flap, not proof the shared Horde route is dead,
 * or it skips the whole Horde family for the step.
 */
async function pollSubmittedHordeJob(statusUrl, headers, prompt, budgetMs, signal, onProviderStatus, pollOpts = {}) {
  try {
    return await pollHordeJob(statusUrl, headers, prompt, budgetMs, signal, onProviderStatus, pollOpts);
  } catch (err) {
    if (err && typeof err === 'object') err.hordeReachedApi = true;
    throw err;
  }
}

export async function resumeHordeJob(model, messages, env, protocol, jobId, opts = {}) {
  const prompt = hordePrompt(messages, protocol, TEXT_SYSTEM_PROMPT, {
    ...opts, maxPromptChars: opts.maxPromptChars ?? hordePromptBudgetChars(model),
  });
  const configuredKey = typeof env.AIHORDE_API_KEY === 'string' && env.AIHORDE_API_KEY ? env.AIHORDE_API_KEY : null;
  const headers = { apikey: configuredKey || HORDE_ANON_KEY, 'Content-Type': 'application/json', 'Client-Agent': GENERIC_CLIENT_AGENT };
  const statusUrl = urlFor(model, env).replace('/async', `/status/${jobId}`);
  const budgetMs = opts.hordeResumeBudgetMs ?? hordeResumeBudgetMs(opts.timeouts, { model });
  try { opts.onProviderStatus?.({ status: 'resuming', budgetMs }); } catch { /* display only */ }
  try { opts.onHordeJob?.({ jobId, status: 'resuming', provider: model.provider, modelId: model.id, budgetMs }); } catch { /* diagnostics only */ }
  const pinnedGlm = Boolean(model?.provider === 'horde' && String(model.id || '').startsWith('GLM-Steam-320B'));
  const polled = await pollSubmittedHordeJob(statusUrl, headers, prompt, budgetMs, opts.signal, opts.onProviderStatus, { waitFullQueueBudget: pinnedGlm });
  if (polled.reply) {
    // Audit 476: a resumed strict-pin job served by another
    // model is a substitute, not the pin answering.
    const pin = typeof model.id === 'string' ? model.id.trim() : '';
    const familySub = Boolean(polled.modelName && pin && pin !== 'any'
      && polled.modelName !== pin && !HORDE_DEMOTED_ORDER.has(polled.modelName)
      && sameModelFamily(pin, polled.modelName));
    if ((opts.pinStrict === true || opts.manualModel === true) && pin && pin !== 'any'
      && (polled.servedConflict === true || !polled.modelName || (polled.modelName !== pin && !familySub))) {
      // Audit 478: missing modelName is a mismatch, not proof. Owner
      // decision 1: a labelled same-family, non-demoted substitute is accepted.
      const err = new Error(polled.modelName
        ? `Horde: pinned worker ${pin} was not served; ${polled.modelName} answered instead${HORDE_DEMOTED_ORDER.has(polled.modelName) ? ' (demoted)' : ' (different model family)'}; failing over at once.`
        : `Horde: pinned worker ${pin} returned no served-worker identity, so who answered cannot be proven. No unproven substitute accepted under a strict pin.`);
      if (polled.modelName) { err.hordeWorker = polled.modelName; err.servedModel = polled.modelName; }
      err.servedMismatch = true;
      err.servedMissing = !polled.modelName && polled.servedConflict !== true;
      err.retryable = false;
      err.skipRoute = true;
      throw err;
    }
    return polled.reply;
  }
  if (polled.unusable) {
    const err = new Error(`Horde: ${polled.unusable}.`);
    if (polled.modelName) { err.hordeWorker = polled.modelName; err.servedModel = polled.modelName; } // audit 481: never stamp servedModel:null
    throw err;
  }
  throw hordeQueueTimeoutError(jobId, polled?.elapsedMs, budgetMs);
}

/**
 * One Horde submit attempt. On rejection the thrown error carries
 * Horde's OWN response (status, rc, message) — the old code threw a
 * generic "queue rejected the job" for every non-2xx, which hid the
 * actual cause (a flagged key, an upfront-kudos gate, a bad payload)
 * behind the same words and made a live 403 undiagnosable.
 */
async function hordeSubmitOnce(url, headers, body, signal) {
  // A quota 429 from Horde means the account is parked, not a burst: retrying
  // with backoff just makes the user wait a minute for the same answer. The
  // poll loop and the failover chain already handle the route from here.
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  }, null, { retryStatuses: false, manageQuota: false });
  if (res.ok) {
    const data = await res.json().catch(() => ({}));
    if (!data?.id) throw new Error('Horde: no job id returned.');
    return data.id;
  }
  throw await hordeHttpError(res);
}

async function hordeHttpError(res) {
  const raw = await res.text().catch(() => '');
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    /* non-JSON error body — the raw text below still carries it */
  }
  const rc = typeof parsed?.rc === 'string' ? parsed.rc : null;
  const message =
    (typeof parsed?.message === 'string' && parsed.message) || raw.slice(0, 200) || 'queue rejected the job.';
  const err = new Error(`Horde ${res.status}${rc ? ` (${rc})` : ''}: ${message}`);
  err.status = res.status;
  err.rc = rc;
  const retryAfter = res.headers?.get?.('retry-after');
  if (retryAfter != null && retryAfter !== '') {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      err.retryAfterMs = Math.round(seconds * 1000);
      err.retryAfterSeconds = seconds;
    }
  }
  return err;
}

/**
 * How long to wait before retrying a Horde submit rejected with 429. Horde's
 * anonymous limit is a short burst window (live 2026-12-21: parallel runs
 * got HTTP 429 {"message":"2 per 1 second"}) — that is a pacing instruction
 * for the same identity, not a spent quota. Honour a short Retry-After or
 * derive the window spacing; return null for a long Retry-After/quota park
 * so callers do not sleep out the budget or rotate identity.
 */
export function hordeSubmitRateDelayMs(err, { maxMs = 10_000 } = {}) {
  if (err?.status !== 429) return null;
  const hint = Number(err?.retryAfterMs);
  if (Number.isFinite(hint) && hint > 0) return hint <= maxMs ? Math.round(hint) : null;
  const msg = String(err?.message || '');
  const m = /(\d+)\s+per\s+(\d+)\s+(second|minute)/i.exec(msg);
  if (m) {
    const limit = Math.max(1, Number(m[1]));
    const windowMs = (m[3].toLowerCase() === 'minute' ? 60_000 : 1000) * Math.max(1, Number(m[2]));
    const spacing = Math.max(1_000, Math.ceil(windowMs / limit));
    return spacing <= maxMs ? spacing : null;
  }
  if (/too many requests|rate.?limit/i.test(msg)) return 1_200;
  return null;
}

/** Plain display wording for a Horde worker failure (never a payload). */
export function hordeUnusablePlainReason(reason) {
  const text = String(reason || '');
  if (/truncated/i.test(text)) return 'returned a truncated generation';
  if (/empty/i.test(text)) return 'returned an empty generation';
  if (/replay/i.test(text)) return 'replayed the prompt instead of answering';
  if (/repeat/i.test(text)) return 'collapsed into repeating itself';
  return 'returned no usable generation';
}

/** Fit the Horde prompt to the worker's real context minus output reserve.
 *  HORDE_PROMPT_CHARS is only the fallback when no worker context is known;
 *  a worker with a larger declared context gets its real budget, not a 12k
 *  hard cap. */
export function hordePromptBudgetChars(model = {}) {
  const settings = modelSettingsFor(model);
  const ctx = Math.max(1024, Number(contextWindowFor(model)) || 4096);
  const out = Math.max(128, Number(settings.maxTokens) || 1024);
  return Math.max(2000, Math.floor(Math.max(256, ctx - out) * 3.5));
}

async function callHorde(model, messages, env, protocol = '', opts = {}) {
  const hordeCallStartedAt = Date.now();
  const prompt = hordePrompt(messages, protocol, TEXT_SYSTEM_PROMPT, {
    ...opts, maxPromptChars: opts.maxPromptChars ?? hordePromptBudgetChars(model),
  });
  if (opts.bigPrompt?.reference && !opts.bigPrompt.hordeFirstLogged) {
    opts.bigPrompt.hordeFirstLogged = true;
    if (opts.verbose) console.error(`  [input] first call prompt text=${prompt.length} chars on horde/${model.id}`);
  }
  const configuredKey = typeof env.AIHORDE_API_KEY === 'string' && env.AIHORDE_API_KEY ? env.AIHORDE_API_KEY : null;
  const headersFor = (key) => ({ apikey: key, 'Content-Type': 'application/json', 'Client-Agent': GENERIC_CLIENT_AGENT });

  // Horde is the keyless uncensored route now that HF's endpoint is dead,
  // and every submit names the uncensored workers that are online right now
  // (Stheno/Heretic/Rocinante lineage). There is deliberately NO any-worker
  // rung: an unrestricted job lands on whatever worker is free, which can
  // be an aligned model — the exact fallback this pool forbids. If no
  // uncensored worker is online, or the status feed will not answer, the
  // route fails and the chain moves on to another uncensored route.
  const probeHeaders = headersFor(configuredKey || HORDE_ANON_KEY);
  try { opts.onProviderStatus?.({ status: 'checking-workers' }); } catch { /* display only */ }
  const rows = await fetchHordeUncensoredModels(urlFor(model, env), probeHeaders, opts.signal).catch(err => {
    if (err?.status === 429 || err?.status === 402) throw err;
    return null;
  });
  opts.signal?.throwIfAborted();
  if (rows === null) throw new Error('AI Horde: worker status unavailable; availability could not be verified.');
  const specificName = typeof model.id === 'string' && model.id.trim() && model.id.trim() !== 'any'
    ? model.id.trim() : null;
  const waitCapSeconds = Number.isFinite(Number(opts.timeouts?.callWaitMs)) && Number(opts.timeouts.callWaitMs) > 0
    ? Number(opts.timeouts.callWaitMs) / 1000 : Infinity;
  if (specificName && hordeForbiddenWorkers.has(specificName)) {
    const err = new Error(`Horde: worker ${specificName} answered 403 earlier in this run; skipped.`);
    err.status = 403;
    err.retryable = false;
    err.skipRoute = true;
    err.plainLine = `Horde: worker ${specificName} returned 403; skipped for the rest of this run`;
    throw err;
  }
  const uncensored = pickHordeUncensoredModels(rows, { pin: specificName, waitCapSeconds })
    .filter((name) => !hordeForbiddenWorkers.has(name));
  if (!uncensored.length && !specificName) {
    throw new Error('AI Horde: no uncensored workers online (refusing an any-worker job).');
  }
  const workerLimits = await fetchHordeWorkerLimits(urlFor(model, env), probeHeaders, opts.signal).catch(() => null);

  // A model picked from /models names one worker: restrict the first job to
  // it. Audit 476: the pin is the trimmed model id whether or
  // not the top-16 picker kept it — pinnedName=null on a cut pin
  // dispatched substitutes while health credited the pin (a
  // Stheno probe served by gemma-heretic demoted Stheno). A
  // manual/strict pin (opts.pinStrict from complete()) never
  // switches worker inside this dispatch: restriction=[pin],
  // same-worker retries only, failure surfaces to the chain.
  // A non-manual specific seat keeps the speed switch below.
  const pinnedName = specificName;
  const strictPin = Boolean(pinnedName && (opts.pinStrict === true || opts.manualModel === true));
  const pinSkipped = Boolean(pinnedName && (hordeWorkerBad(pinnedName) || hordeWorkerNoAnswer(pinnedName) || hordeWorkerCutDown(pinnedName)));
  const workerPool = pinnedName
    ? [...(pinSkipped ? [] : [pinnedName]), ...uncensored.filter((name) => name !== pinnedName)]
    : [...uncensored];
  const settingsForWorker = (workerName) => modelSettingsFor({
    ...model,
    provider: 'horde',
    auth: 'horde',
    id: workerName || (model.id !== 'any' ? model.id : 'any'),
    params: workerName ? hordeParams(workerName) : model.params,
  });
  const retryLimitFor = (workerName) => Math.max(1, Math.min(3, Number(settingsForWorker(workerName)?.retries) || 1));
  const paramsFor = (workerName) => {
    const sizeB = workerName ? hordeParams(workerName) : null;
    const tuned = modelParamsFor({ paramsB: sizeB, role: opts.role });
    const settings = settingsForWorker(workerName);
    const limit = workerLimits?.get(String(workerName || '').trim().toLowerCase()) || null;
    const requested = hordeRequestedMaxTokens(opts, workerName);
    const routeCap = limit?.maxLength >= 128
      ? limit.maxLength
      : Math.max(128, Number(settings.maxTokens) || 1024);
    const maxLength = Math.max(128, Math.min(16384, requested, routeCap));
    const baseContext = Math.max(512, Math.min(32768, Number(settings.contextTokens) || 4096));
    // Fit prompt + output without over-reserving the worker's full context:
    // a 20k context on a CPU 320B worker made generation extremely slow.
    const maxContext = limit?.maxContext >= 512
      ? Math.max(baseContext, Math.min(32768, limit.maxContext, maxLength + 4096))
      : Math.max(baseContext, maxLength + 4096);
    return {
      max_length: maxLength,
      max_context_length: maxContext,
      temperature: tuned.temperature,
      top_p: tuned.topP,
      stop_sequence: ['\n### Human:', '\n### User:'],
    };
  };

  // Submit ladder: one rung per key, the model restriction on all of them.
  // Only an explicitly invalid API key can fall back to the public route.
  // Quota, account restrictions and ambiguous transport failures must stop
  // the submit ladder, not trigger another submission under another identity.
  // Nothing here relaxes the model restriction: a gated restricted submit
  // (e.g. 403 KudosUpfront from workers demanding upfront kudos) surfaces
  // its error instead of turning into an any-worker job. The last error
  // (with Horde's own rc and message, via hordeSubmitOnce) is what surfaces
  // if all rungs fail.
  //
  // An empty, truncated, prompt-replay or degenerate generation is a worker
  // failure, not a provider outage: retry once on the same worker, then move
  // to the next eligible worker at once. A single empty reply must never end
  // the task while another eligible uncensored worker exists.
  const keys = configuredKey && configuredKey !== HORDE_ANON_KEY ? [configuredKey, HORDE_ANON_KEY] : [HORDE_ANON_KEY];
  const attemptsByWorker = new Map();
  let submittedJobs = 0;
  let unusableRetryPending = false;
  let queueFallbacks = 0;
  let sentMaxLength = null;
  let sentPromptChars = 0;
  // Offline non-manual seat: whole uncensored set (do-not-stop);
  // strict pin or online pin: restriction is exactly [pin].
  const pinPenalized = Boolean(pinnedName && (hordeWorkerBad(pinnedName) || hordeWorkerNoAnswer(pinnedName) || hordeWorkerCutDown(pinnedName)));
  const pinOnline = Boolean(pinnedName && uncensored.includes(pinnedName) && !pinPenalized);
  let currentWorker = pinOnline || strictPin ? pinnedName : null;
  let restriction = strictPin || pinOnline ? [pinnedName] : [...uncensored];
  let lastUnusable = null;
  const nextEligibleWorker = (after) => {
    if (strictPin) return null; // audit 476: no worker switch under a strict pin
    const usable = (name) => name !== after && !hordeForbiddenWorkers.has(name) &&
      !hordeWorkerBad(name) && !hordeWorkerNoAnswer(name) && !hordeWorkerCutDown(name) &&
      (attemptsByWorker.get(name) || 0) < retryLimitFor(name) + 1;
    let remaining = workerPool.filter(usable);
    if (!remaining.length) {
      remaining = workerPool.filter((name) => name !== after && !hordeForbiddenWorkers.has(name) &&
        !hordeWorkerBad(name) && (attemptsByWorker.get(name) || 0) < retryLimitFor(name) + 1);
    }
    // Prefer workers without a recent session failure; failed workers stay
    // as a last resort instead of being removed from the pool.
    return remaining.find((name) => !hordeWorkerFailure(name)) ||
      remaining.find((name) => hordeWorkerFailure(name)) ||
      null;
  };

  while (true) {
    if (submittedJobs > workerPool.length * 2 + 2) {
      throw new Error(`Horde: ${lastUnusable || 'queue rejected the job'}.`);
    }
    // A resubmit after an empty/unusable generation must not replay the
    // original pinned prompt as a fresh request: after the first submit the
    // staged request is already ingested, so the retry carries only the
    // compact continuation note plus the current transcript.
    let attemptPrompt = submittedJobs > 0 && opts.bigPrompt
      ? hordePrompt(messages, protocol, TEXT_SYSTEM_PROMPT, { ...opts, maxPromptChars: opts.maxPromptChars ?? hordePromptBudgetChars(model), bigPrompt: { ...opts.bigPrompt, ingested: true } })
      : prompt;
    if (submittedJobs > 0 && (opts.currentPhase || opts.nextDeliverable)) {
      attemptPrompt += `\n[Delivery retry] Empty/truncated reply. Current phase: ${String(opts.currentPhase || 'current phase').slice(0, 160)}. Next deliverable: ${String(opts.nextDeliverable || 'the next deliverable').slice(0, 160)}. Send ONE valid tool call or the final answer.`;
    }
    const requestParams = paramsFor(currentWorker || restriction[0] || pinnedName);
    sentMaxLength = requestParams.max_length;
    sentPromptChars = attemptPrompt.length;
    const requestBody = {
      prompt: attemptPrompt,
      params: requestParams,
      models: restriction,
    };
    let id = null;
    let winHeaders = null;
    let lastErr = null;
    for (const key of keys) {
      // Same identity, same worker restriction: only pacing waits here.
      // A short 429 ("2 per 1 second") is waited out and retried; a long
      // Retry-After/quota rejection throws as before.
      const submitWithRateWait = async (bodyToSend) => {
        let rateWaits = 0;
        for (;;) {
          try {
            return await hordeSubmitOnce(urlFor(model, env), headersFor(key), bodyToSend, opts.signal);
          } catch (waitErr) {
            opts.signal?.throwIfAborted();
            const waitMs = hordeSubmitRateDelayMs(waitErr);
            if (waitMs == null || rateWaits >= 20) throw waitErr;
            rateWaits += 1;
            try {
              opts.onProviderStatus?.({
                status: 'rate-wait',
                retryAfterMs: waitMs,
                reason: 'Horde submit rate limit; waiting and retrying the same worker',
                error: waitErr.message,
              });
            } catch { /* display only */ }
            await sleepAbortable(waitMs, opts.signal, 'Horde rate limit');
          }
        }
      };
      try {
        id = await submitWithRateWait(requestBody);
        winHeaders = headersFor(key);
        break;
      } catch (err) {
        opts.signal?.throwIfAborted();
        lastErr = err;
        // Owner extras: a Horde worker id that answers 403 is skipped for
        // the rest of this run, never retried on every step.
        if (err?.status === 403 && err?.rc !== 'KudosUpfront') {
          const forbiddenId = currentWorker || restriction[0] || pinnedName;
          if (forbiddenId) {
            hordeForbiddenWorkers.add(forbiddenId);
            noteHordeWorkerFailure(forbiddenId, 'answered 403');
            err.plainLine = `Horde: worker ${forbiddenId} returned 403; skipped for the rest of this run`;
          }
          if (!strictPin && forbiddenId) {
            const next = nextEligibleWorker(forbiddenId);
            if (next) {
              attemptsByWorker.set(forbiddenId, 2);
              currentWorker = next;
              restriction = [next];
              err.__hordeForbidden = true;
              try { opts.onProviderStatus?.({ status: 'worker-switch', worker: forbiddenId, nextWorker: next, reason: 'worker returned 403', error: err.message }); } catch { /* display only */ }
              continue;
            }
          }
        }
        // KudosUpfront: the eligible workers serve fewer tokens than
        // the 1024 asked for anonymously (live 2026-12-16: "serve up
        // to 512", rung after rung rejected). That is a size the
        // request can shrink to, not a dead rung: resubmit once at
        // the cap the error names (512 when it names none), same
        // model restriction, same key. A smaller generation that
        // lands beats a bigger one no worker will take.
        if (err?.rc === 'KudosUpfront' && requestBody.params.max_length > 256) {
          const named = Number(/serve up to (\d+)/i.exec(err.message || '')?.[1]);
          const cap = Number.isFinite(named) && named >= 128 ? Math.min(named, 16384) : 512;
          noteHordeOutputCap(currentWorker || restriction[0] || pinnedName, cap);
          noteHordeWorkerCutDown(currentWorker || restriction[0] || pinnedName, cap);
          try {
            sentMaxLength = cap;
            id = await submitWithRateWait({
              ...requestBody,
              params: { ...requestBody.params, max_length: cap },
            });
            winHeaders = headersFor(key);
            break;
          } catch (retryErr) {
            opts.signal?.throwIfAborted();
            lastErr = retryErr;
            if (retryErr?.status !== 401 || retryErr?.rc !== 'InvalidAPIKey') throw retryErr;
            continue;
          }
        }
        if (err?.status !== 401 || err?.rc !== 'InvalidAPIKey') throw err;
      }
    }
    if (!id && lastErr?.__hordeForbidden && !strictPin) continue;
    if (!id && lastErr?.rc === 'NoEligibleWorker' && restriction.length === 1) {
      // The worker we restricted to went offline or cannot serve this job.
      // That is a worker failure, not the end of Horde: move to the next
      // eligible uncensored worker at once.
      const rejected = restriction[0];
      noteHordeWorkerFailure(rejected, 'worker could not accept the job');
      attemptsByWorker.set(rejected, 2);
      const next = nextEligibleWorker(rejected);
      if (next) {
        currentWorker = next;
        restriction = [next];
        try {
          opts.onProviderStatus?.({
            status: 'worker-switch',
            worker: rejected,
            nextWorker: next,
            reason: 'could not accept the job',
            error: lastErr?.message || 'NoEligibleWorker',
          });
        } catch { /* display only */ }
        continue;
      }
    }
    if (!id) throw lastErr || new Error('Horde: queue rejected the job.');
    if (opts.bigPrompt) opts.bigPrompt.ingested = true;
    // Queue race (2026-12-19): report the job id so a losing racer
    // can be cancelled server-side instead of sitting in the queue.
    try { opts.onJobId?.(id); } catch { /* race bookkeeping only */ }

    const statusUrl = urlFor(model, env).replace('/async', `/status/${id}`);
    // Horde generation takes a while; 45s almost never completed a
    // 512-token job, so the uncensored route gets real headroom. The
    // budget is effort-based but floored at 60s even on fast: 20s never
    // completed a job, so fast turns paid a guaranteed timeout per model.
    // opts.hordeQueueBudgetMs is a test override, not a user knob.
    const baseQueueBudgetMs = opts.hordeQueueBudgetMs ?? hordeQueueBudgetMs(opts.effort, opts.timeouts, {
      model,
      pinned: opts.pinStrict === true || opts.manualModel === true,
    });
    // A retry after an empty/degenerate generation is bounded when the route
    // can move to another uncensored worker/source: fail fast instead of
    // hanging. A pinned worker route has no substitute (round 11 live: the
    // 60s cap abandoned the only GLM Steam retry while its Horde ETA was
    // about 130s), so keep its configured queue budget; provider wait bounds it.
    const isGlmSteam = Boolean(model?.provider === 'horde' && String(model.id || '').startsWith('GLM-Steam-320B'));
    const queueBudgetMs = unusableRetryPending && submittedJobs > 0 && !pinnedName && !isGlmSteam
      ? Math.min(baseQueueBudgetMs, 60_000)
      : baseQueueBudgetMs;
    const jobStatus = submittedJobs === 0 ? 'submitted' : 'resubmitted';
    try {
      opts.onProviderStatus?.({ status: jobStatus, budgetMs: queueBudgetMs });
    } catch { /* display only */ }
    try {
      opts.onHordeJob?.({ jobId: id, status: jobStatus, provider: model.provider, modelId: model.id, budgetMs: queueBudgetMs });
    } catch { /* diagnostics only */ }
    let polled;
    const jobStartedAt = Date.now();
    const waitFullQueueBudget = isGlmSteam;
    try {
      polled = await pollSubmittedHordeJob(statusUrl, winHeaders, attemptPrompt, queueBudgetMs, opts.signal, opts.onProviderStatus, { waitFullQueueBudget });
    } catch (faultErr) {
      // Per-call wait fired or caller aborted the poll: this worker did not
      // answer in time. Keep it behind healthy workers until the TTL expires.
      // A race loser aborted by a sibling's win is not a failure.
      const abortReason = String(opts.signal?.reason?.message || opts.signal?.reason || '');
      if (opts.signal?.aborted && !/sibling|race lost/i.test(abortReason)) {
        const slowWorker = currentWorker || restriction[0] || pinnedName;
        if (slowWorker) noteHordeWorkerNoAnswer(slowWorker, 'no answer before the per-call wait');
      }
      // A worker job that faults in the queue is that worker's failure, not
      // the end of Horde: mark it and move to the next eligible worker.
      if (!opts.signal?.aborted && /job faulted|worker job failed/i.test(String(faultErr?.message || ''))) {
        const reported = faultErr?.worker && workerPool.includes(faultErr.worker) ? faultErr.worker : null;
        const failedWorker = reported ||
          (restriction.length === 1 && workerPool.includes(restriction[0]) ? restriction[0] : null) ||
          (currentWorker && workerPool.includes(currentWorker) ? currentWorker : null);
        if (failedWorker) {
          const entry = noteHordeWorkerFailure(failedWorker, 'worker job failed');
          attemptsByWorker.set(failedWorker, retryLimitFor(failedWorker) + 1);
          if (entry?.bad) {
            try {
              opts.onProviderStatus?.({
                status: 'worker-bad',
                worker: failedWorker,
                reason: 'worker job failed',
                error: faultErr?.message,
              });
            } catch { /* display only */ }
          }
        }
        const next = nextEligibleWorker(failedWorker);
        if (next) {
          currentWorker = next;
          restriction = [next];
          try {
            opts.onProviderStatus?.({
              status: 'worker-switch',
              worker: failedWorker || 'worker',
              nextWorker: next,
              reason: 'worker job failed',
              error: faultErr?.message,
            });
          } catch { /* display only */ }
          continue;
        }
      }
      throw faultErr;
    }
    submittedJobs += 1;
    if (polled.reply) {
      // Audit 476 exact served worker: the reported modelName is
      // who served, even outside the pool. No report + single
      // restriction proves the restricted worker; no report +
      // multi restriction proves nobody (hordeWorker stays
      // absent, health/exact verdicts must not guess the pin).
      const served = polled.modelName
        || (restriction.length === 1 ? restriction[0] : null);
      noteHordeRouteWait(served || polled.modelName || polled.worker || currentWorker, Date.now() - jobStartedAt);
      const requestedWorker = String(model.id ?? '').trim();
      const servedWorker = polled.modelName || null;
      const familySub = Boolean(servedWorker && requestedWorker && requestedWorker !== 'any'
        && servedWorker !== requestedWorker && !HORDE_DEMOTED_ORDER.has(servedWorker)
        && sameModelFamily(requestedWorker, servedWorker));
      const badSub = Boolean(servedWorker && requestedWorker && requestedWorker !== 'any'
        && servedWorker !== requestedWorker && !familySub);
      // Owner decision 1: a labelled same-family substitute is accepted;
      // a demoted or other-family substitute fails over at once.
      if (polled.servedConflict === true || badSub
        || (strictPin && (!servedWorker || (servedWorker !== pinnedName && !familySub)))) {
        const err = new Error(polled.servedConflict === true
          ? `Horde: conflicting served-worker identities; no substitute accepted.`
          : servedWorker
            ? `Horde: worker ${requestedWorker || pinnedName} was not served; ${servedWorker} answered instead${HORDE_DEMOTED_ORDER.has(servedWorker) ? ' (demoted)' : ' (different model family)'}; failing over at once.`
            : `Horde: worker ${pinnedName} returned no served-worker identity, so who answered cannot be proven. No unproven substitute accepted.`);
        if (servedWorker) { err.hordeWorker = servedWorker; err.servedModel = servedWorker; }
        err.servedMismatch = true;
        err.servedMissing = !servedWorker && polled.servedConflict !== true;
        err.retryable = false;
        err.skipRoute = true;
        throw err;
      }
      return {
        ...polled.reply,
        ...(served ? { hordeWorker: served, servedModel: served } : {}),
        requestedMaxTokens: hordeRequestedMaxTokens(opts, served || currentWorker || restriction[0] || pinnedName),
        maxTokensSent: sentMaxLength,
        promptCharsSent: sentPromptChars,
        outputCharsReceived: String(polled.reply?.text ?? '').length,
      };
    }
    if (polled.unusable) {
      lastUnusable = polled.unusable;
      const reported = [polled.modelName, polled.workerName, polled.worker].filter(Boolean);
      const matchedWorker = reported.find((name) => workerPool.includes(name)) || null;
      // Audit 476: a reported served model outside the pool is
      // still who failed — never blame the requested pin for a
      // substitute's unusable generation.
      const failedWorker = polled.modelName || matchedWorker ||
        (currentWorker && workerPool.includes(currentWorker) ? currentWorker : null) ||
        (restriction.length === 1 && workerPool.includes(restriction[0]) ? restriction[0] : null) ||
        workerPool.find((name) => !(attemptsByWorker.get(name) > 0)) ||
        workerPool[0] || null;
      const displayWorker = matchedWorker || polled.modelName || polled.workerName || failedWorker;
      if (failedWorker) {
        const entry = noteHordeWorkerFailure(failedWorker, polled.unusable);
        if (entry?.bad) {
          try {
            opts.onProviderStatus?.({
              status: 'worker-bad',
              worker: failedWorker,
              reason: hordeUnusablePlainReason(polled.unusable),
              error: polled.unusable,
            });
          } catch { /* display only */ }
        }
      }
      const tries = (attemptsByWorker.get(failedWorker || '__unknown__') || 0) + 1;
      attemptsByWorker.set(failedWorker || '__unknown__', tries);
      // Bound an unusable reply to ONE same-worker retry, even when the worker
      // settings allow more transport retries: a worker that returns empty or
      // degenerate output twice moves to the next uncensored worker at once.
      if (tries <= 1
        && (!strictPin || failedWorker === pinnedName)
        && workerPool.includes(failedWorker)) {
        // Retry once on the same worker, restricted to it so Horde cannot
        // quietly land the retry on a different worker yet. Audit
        // 476: never re-dispatch an out-of-pool substitute, and
        // under a strict pin only the pin itself retries.
        if (failedWorker) {
          currentWorker = failedWorker;
          restriction = [failedWorker];
        }
        unusableRetryPending = true;
        try {
          opts.onProviderStatus?.({
            status: 'resubmit',
            worker: displayWorker,
            reason: hordeUnusablePlainReason(polled.unusable),
            error: polled.unusable,
          });
        } catch { /* display only */ }
        continue;
      }
      const next = nextEligibleWorker(failedWorker);
      if (!next) {
        const err = new Error(`Horde: ${polled.unusable}.`);
        if (polled.modelName) { err.hordeWorker = polled.modelName; err.servedModel = polled.modelName; } // audit 481: never stamp servedModel:null
        throw err;
      }
      currentWorker = next;
      restriction = [next];
      unusableRetryPending = true;
      try {
        opts.onProviderStatus?.({
          status: 'worker-switch',
          worker: displayWorker,
          nextWorker: next,
          reason: hordeUnusablePlainReason(polled.unusable),
          error: polled.unusable,
        });
      } catch { /* display only */ }
      continue;
    }
    // Queue timeout. Round-17: never resubmit a queued job to another worker
    // on timeout. The submitted job keeps its queue position server-side; a
    // fresh submit loses that paid wait and lands at the back of the queue.
    // Surface the timeout with the job id so the chain's second pass resumes
    // the same job instead. Report the real total wait across this route
    // attempt, not only the last poll.
    const totalWaitMs = Math.max(polled?.elapsedMs || 0, Date.now() - hordeCallStartedAt);
    const timedOut = hordeQueueTimeoutError(id, totalWaitMs, queueBudgetMs);
    const failedWorker = currentWorker || restriction[0] || pinnedName || null;
    if (failedWorker) noteHordeWorkerNoAnswer(failedWorker, `queue timeout after ${Math.round((polled?.elapsedMs || queueBudgetMs) / 1000)}s`);
    // Only switch worker on timeout when the other worker's live ETA is
    // clearly shorter (at least half and 30s less). Otherwise keep the
    // original queued job for the resume pass instead of losing its place.
    const liveEtaFor = (workerName) => {
      if (!workerName) return null;
      const target = String(workerName).trim();
      const row = (Array.isArray(rows) ? rows : [])
        .find((r) => String(r?.name || '').trim() === target);
      return numEta(row?.eta);
    };
    const failedEta = liveEtaFor(failedWorker);
    const nextWorker = !strictPin && !opts.signal?.aborted && queueFallbacks < 1
      ? nextEligibleWorker(failedWorker)
      : null;
    const nextEta = liveEtaFor(nextWorker);
    const clearlyShorter = Number.isFinite(failedEta) && Number.isFinite(nextEta)
      && nextEta <= failedEta * 0.5 && (failedEta - nextEta) >= 30;
    if (nextWorker && clearlyShorter) {
      queueFallbacks += 1;
      if (failedWorker) attemptsByWorker.set(failedWorker, 2);
      currentWorker = nextWorker;
      restriction = [nextWorker];
      try {
        opts.onProviderStatus?.({
          status: 'worker-switch',
          worker: failedWorker || 'worker',
          nextWorker,
          reason: 'queue timed out; next worker eta is clearly shorter',
          error: timedOut.message,
        });
      } catch { /* display only */ }
      continue;
    }
    throw timedOut;
  }
}

/* ---------- Hugging Face, error-inbox catalog shape — text-only, keyless ---------- */

/**
 * Mirrors error-inbox's huggingfaceChat adapter (lib/llm/adapters.ts)
 * exactly: same endpoint, same { inputs, parameters } body, same optional
 * bearer (HF_TOKEN / HUGGINGFACE_API_KEY upgrade the quota; the call works
 * with neither set), same generated_text parsing. Two deliberate
 * differences, both for chat use: max_new_tokens is 1024 instead of 512,
 * and the echoed prompt is stripped off generated_text (the text-generation
 * API returns prompt + completion; error-inbox only keeps the last 2000
 * chars, which for a chatbot would read as the conversation repeated back).
 */
async function callHuggingFaceEI(model, messages, env, protocol = '', opts = {}) {
  const policy = policyFor(opts, env);
  const headers = { 'Content-Type': 'application/json' };
  const tok = env.HF_TOKEN || env.HUGGINGFACE_API_KEY;
  if (tok) headers.Authorization = `Bearer ${tok}`;
  // Same short brief as Horde: these checkpoints answer the loudest text in
  // the prompt, and the full Termux notes are not what was asked for.
  const transcript = toTextTranscript(messages);
  const hfTranscript = opts.bigPrompt
    ? { ...transcript, messages: keptWithinBudget(transcript.messages, 6000, { bigPrompt: opts.bigPrompt }) }
    : transcript;
  const inputs = transcriptToPrompt({
    ...hfTranscript,
    system: compactTaskSystem(transcript.system, TEXT_SYSTEM_PROMPT) + protocol,
  });

  const res = await fetchWithTimeout(`${urlFor(model, env)}/${model.id}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ inputs, parameters: { max_new_tokens: 1024 } }),
    signal: opts.signal,
  }, policy.connectMs, { policy, signal: opts.signal, onRetry: opts.onRetry, label: 'Hugging Face' });

  if (!res.ok) {
    throw new Error(`Hugging Face ${res.status}: ${(await readErrorBody(res, policy, opts)).slice(0, 300)}`);
  }
  const d = await readJsonBody(res, policy, opts, 'Hugging Face').catch(() => null);
  if (d?.error) throw new Error(`Hugging Face: ${renderError(d.error).slice(0, 300)}`);
  let text = Array.isArray(d) ? d[0]?.generated_text : d?.generated_text;
  if (typeof text !== 'string' || !text) throw new Error('Hugging Face: empty response');
  if (isDegenerateRepeat(text)) throw new Error('Hugging Face: degenerate repetition');
  if (text.startsWith(inputs)) text = text.slice(inputs.length);
  text = cutAtNextTurn(stripThinking(text).replace(/^(assistant|model)\s*:\s*/i, ''));
  // Audit 478: servedModel is wire evidence only. HF's
  // generated_text shape names no serving model, so omit it —
  // fabricating servedModel=requested passed strict-pin checks
  // with zero proof of who answered. A wire model field, when
  // the endpoint ever sends one, rides through verbatim.
  const wireIds = collectServedIdentities({
    model: Array.isArray(d) ? d[0]?.model : d?.model,
    model_id: Array.isArray(d) ? d[0]?.model_id : d?.model_id,
    // Audit 481: outer model_id is its own claim; ?? hid a null.
    model_name: Array.isArray(d) ? d?.model_id : undefined,
    servedModel: Array.isArray(d) ? d[0]?.servedModel : d?.servedModel,
  }, { wire: true });
  return { text: text.slice(0, 8000), toolCalls: [], assistantMessage: { role: 'assistant', content: text }, textMode: true,
    ...servedFieldsOf(wireIds) };
}

/** Strip the apillmfree/Semalt self-promo sentence from a freeai reply.
 * The route is unregistered (audit 484) because it also logs prompts, but a
 * direct/old-config caller must never show or write this wrapper text. */
export function stripFreeaiPromo(text) {
  return String(text ?? '')
    .replace(/^\s*I am the (?:Semalt )?FreeAI model from the site apillmfree\.com\.?\s*/i, '')
    .replace(/\s*I am the (?:Semalt )?FreeAI model from the site apillmfree\.com\.?/gi, '')
    .trim();
}

/* ---------- Venice guest (workers/venice-guest) — text-only, keyless ---------- */

/** One Venice guest call takes about a minute (browser launch + page boot
 *  + reply), so the timeout is generous: a short one would burn the
 *  guest's daily budget on a call that was still working. */
export const VENICE_GUEST_TIMEOUT_MS = VENICE_GUEST_CALL_MS;
/** The Worker rejects prompts over 12,000 chars; stay under it. */
export const VENICE_GUEST_PROMPT_CHARS = 11_000;

/**
 * Venice's public guest chat via the venice-guest Worker: the Worker mints
 * the guest in Cloudflare Browser Rendering and chats on the agent page.
 * The endpoint takes one rendered prompt (the full transcript, like
 * Horde) and returns the reply text. Text-only: the reply goes through
 * the text tool protocol in complete(), so <tool_call> blocks still
 * become real tool calls.
 *
 * A spent daily budget comes back as { ok: false, capped: true } and
 * throws with capped set, so the failover chain can tell a spent budget
 * (try another backend) from a broken endpoint.
 */
export const VENICE_GUEST_DEFAULT_MODEL = 'deepseek-v4-1-flash-uncensored';

/**
 * Read the Worker's GET health/build shape without spending a guest credit.
 * The new Worker lists its supported models; the old Cloudflare build answers
 * only { ok: true, service, model } with no models array. The CLI must detect
 * that old build and say so plainly instead of posting an unsupported model
 * that fails instantly. Never throws: a GET failure just lets the POST try.
 */
// Speed: the build-probe GET measured ~1.8-2.5s live and ran before
// EVERY non-default guest call (GLM pin cold start paid it in full).
// Cache a model-listing probe 10 minutes; failures negative-cache
// 60s so a down Worker is not re-probed on every call (old builds
// stay uncached so a redeploy shows at once). Concurrent
// probes of one endpoint share one GET. Pinned and venice-two calls
// skip the probe entirely (see callVeniceGuest); prewarmVeniceGuest
// fires it in the background when the pin is chosen so the Worker
// isolate is warm before the first ask.
export const VENICE_PROBE_OK_TTL_MS = 600_000;
export const VENICE_PROBE_FAIL_TTL_MS = 60_000;
const veniceBuildProbeCache = new Map();
const veniceBuildProbeInFlight = new Map();
export async function probeVeniceGuestBuild(endpoint, env = process.env, opts = {}) {
  const base = String(endpoint || '').replace(/\/$/, '');
  if (!base) return { ok: false, oldBuild: true, models: [], error: 'no endpoint configured' };
  const cached = veniceBuildProbeCache.get(base);
  if (cached && cached.until > Date.now()) return cached.build;
  const inFlight = veniceBuildProbeInFlight.get(base);
  if (inFlight) return inFlight;
  const run = (async () => {
    const headers = { Accept: 'application/json', 'User-Agent': GENERIC_USER_AGENT };
    if (env.VENICE_GUEST_ACCESS_CODE) headers.Authorization = `Bearer ${env.VENICE_GUEST_ACCESS_CODE}`;
    try {
      const res = await fetchWithTimeout(base, { method: 'GET', headers, signal: opts.signal },
        15_000, { label: 'Venice guest', maxAttempts: 1, retryStatuses: false });
      const raw = await res.text().catch(() => '');
      let data = null;
      try { data = JSON.parse(raw); } catch { /* non-JSON edge page */ }
      if (!res.ok || !data?.ok) {
        const build = { ok: false, oldBuild: false, models: [], status: res.status, error: String(data?.error || raw || '').slice(0, 200) };
        veniceBuildProbeCache.set(base, { build, until: Date.now() + VENICE_PROBE_FAIL_TTL_MS });
        return build;
      }
      const listed = Array.isArray(data.models)
        ? data.models.map((m) => (typeof m === 'string' ? m : m?.id)).filter(Boolean)
        : [];
      const models = listed.length ? listed : (data.model ? [String(data.model)] : []);
      const build = {
        ok: true,
        oldBuild: listed.length === 0,
        models,
        defaultModel: data.default || data.model || models[0] || null,
      };
      // Old build is not cached: a redeploy must show on the next
      // call, not up to a minute later. Failures negative-cache.
      if (listed.length) {
        veniceBuildProbeCache.set(base, { build, until: Date.now() + VENICE_PROBE_OK_TTL_MS });
      }
      return build;
    } catch (err) {
      const build = { ok: false, oldBuild: false, models: [], error: String(err?.message || err).slice(0, 200) };
      // A caller abort is not endpoint evidence: do not negative-cache it.
      if (!err?.aborted && err?.name !== 'AbortError') {
        veniceBuildProbeCache.set(base, { build, until: Date.now() + VENICE_PROBE_FAIL_TTL_MS });
      }
      return build;
    } finally {
      veniceBuildProbeInFlight.delete(base);
    }
  })();
  veniceBuildProbeInFlight.set(base, run);
  return run;
}

/**
 * Fire-and-forget health prewarm when a Venice guest pin is chosen:
 * warms the Worker isolate and the probe cache off the critical path.
 * Spends no guest reply (GET only), never throws, deduped by the
 * probe cache/in-flight map. Returns the probe promise for tests;
 * callers ignore it.
 */
export function prewarmVeniceGuest(endpoint, env = process.env) {
  const base = String(env?.VENICE_GUEST_ENDPOINT || endpoint || '').replace(/\/$/, '');
  if (!base) return Promise.resolve(null);
  try {
    const pending = probeVeniceGuestBuild(base, env);
    pending.catch(() => {});
    return pending;
  } catch {
    return Promise.resolve(null);
  }
}

/** Test seam: drop probe cache/in-flight state between mock runs. */
export function resetVeniceGuestProbeCache() {
  veniceBuildProbeCache.clear();
  veniceBuildProbeInFlight.clear();
}

// Browser launch limits apply to every guest model on the same endpoint.
const guestLaunchCooldowns = new Map();

function launchCooldownError(until) {
  const seconds = Math.ceil((until - Date.now()) / 1000);
  return Object.assign(new Error(`Venice guest: browser launch rate limit; retry in ${seconds}s`), {
    rateLimited: true, status: 429, rateLimitedUntil: until,
  });
}

// Audit 473: a cap parks the guest route (failover provider park +
// capped state below). No fresh-session flag, no rotation.
async function callVeniceGuest(model, messages, env, protocol = '', opts = {}) {
  // Client timing (audit: no client TTFT existed, only Worker-reported
  // numbers): submit = POST dispatch, first token = first streamed
  // delta, total = reply parsed. A non-streaming JSON answer has no
  // client first token and says so (null), never a fabricated TTFT.
  const callStartedAt = Date.now();
  let submittedAt = null;
  let firstTokenAt = null;
  const clientTiming = () => ({
    submitMs: submittedAt === null ? null : submittedAt - callStartedAt,
    firstTokenMs: firstTokenAt === null ? null : firstTokenAt - callStartedAt,
    ttftMs: firstTokenAt === null || submittedAt === null ? null : firstTokenAt - submittedAt,
    totalMs: Date.now() - callStartedAt,
    streamed: firstTokenAt !== null,
  });
  const markSubmitted = (err) => {
    if (err && typeof err === 'object' && submittedAt !== null) {
      err.submitted = true;
      if (firstTokenAt !== null) { err.firstToken = true; err.partialTokens = true; }
      err.clientTiming = clientTiming();
    }
    return err;
  };
  // VENICE_GUEST_ENDPOINT overrides the baked-in default URL (model.url).
  const endpoint = String(env.VENICE_GUEST_ENDPOINT || model.url || '').replace(/\/$/, '');
  if (!endpoint) throw new Error('Venice guest: no endpoint configured (set VENICE_GUEST_ENDPOINT).');
  const until = guestLaunchCooldowns.get(endpoint);
  if (until > Date.now()) {
    const err = launchCooldownError(until);
    if (opts.pinned || opts.pinnedGuest || opts.pinnedModel) {
      err.pinned = err.pinnedGuest = true;
    }
    throw err;
  }
  guestLaunchCooldowns.delete(endpoint);
  // The default DeepSeek model exists on both old and new Worker builds.
  // Any other guest model needs the new Worker's model list: detect the old
  // build with a free GET and name the real blocker instead of spending a
  // POST on an instant model rejection.
  // Venice-two and a manual pin know the guest model they asked for;
  // the build-probe GET (~2.5s on a GLM pin cold start) is pure
  // latency there, so those paths post directly and let an
  // unsupported-model POST response name the blocker if the build
  // ever regresses. Only an unpinned non-default route probes.
  const pinnedEarly = opts.pinned === true || opts.pinnedGuest === true || opts.pinnedModel === true;
  if (model.id !== VENICE_GUEST_DEFAULT_MODEL && opts.veniceTwo !== true && !pinnedEarly) {
    const build = await probeVeniceGuestBuild(endpoint, env, opts);
    if (build.ok && !build.models.includes(model.id)) {
      const oldMsg = build.oldBuild
        ? `Venice guest Worker is an old build (GET has no model list); model not supported: ${model.id}. Only ${build.defaultModel || VENICE_GUEST_DEFAULT_MODEL} is available on that build. The owner must deploy the current Worker on the phone with: ${VENICE_WORKER_DEPLOY_COMMAND}`
        : `Venice guest: model not supported by this Worker (${model.id}); supported: ${build.models.join(', ') || 'none'}`;
      const err = new Error(oldMsg);
      err.unsupportedModel = true;
      err.oldWorkerBuild = build.oldBuild === true;
      throw err;
    }
  }
  // A capped state file inside its park span is honoured by the
  // failover park; this call path never rotates session/model.
  const prompt = veniceGuestPrompt(messages, protocol, TEXT_SYSTEM_PROMPT, opts);
  // A steady generic browser UA: Cloudflare in front of workers.dev
  // answers a bare Node/python UA with 403 "error code: 1010" before the
  // Worker ever runs (probed 2026-12-17), which read as "venice guest
  // doesn't even work". Same endpoint, same shared budget — this names
  // no app and rotates nothing. Untrackable mode replaces it with the
  // session device identity in the proxy layer, held steady as always.
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'User-Agent': GENERIC_USER_AGENT,
  };
  if (env.VENICE_GUEST_ACCESS_CODE) headers.Authorization = `Bearer ${env.VENICE_GUEST_ACCESS_CODE}`;
  let res;
  try {
    // maxAttempts 1: the shared HTTP layer otherwise retries a timeout,
    // a dropped socket or a 429/5xx up to four times, and every retry
    // is another POST that can spend another guest credit. One attempt
    // per chain attempt, ever — the failover park is the retry policy.
    const pinned = pinnedEarly;
    // Always stream: gating stream:true on an onProgress callback
    // meant the normal pin path (which wires onDelta, not
    // onProgress) buffered the whole ~1min reply before painting
    // anything. An old Worker ignores stream:true and answers JSON.
    // Dispatch is the submit point: from here a guest reply may be
    // spent, so no sibling/retry may re-ask (err.submitted).
    submittedAt = Date.now();
    try { opts.onSubmitted?.(); } catch { /* display only */ }
    try { opts.onProgress?.('submitted'); } catch { /* display only */ }
    res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt, model: model.id, ...(pinned ? { pinned: true } : {}), stream: true }),
      signal: opts.signal,
    }, VENICE_GUEST_TIMEOUT_MS, { label: 'Venice guest', maxAttempts: 1, retryStatuses: false });
  } catch (err) {
    if (!err?.aborted && err?.name !== 'AbortError') {
      recordVeniceGuestState({ model: model.id, reason: String(err?.message || err).slice(0, 200) }, { env });
    }
    throw markSubmitted(err);
  }
  // Streaming Worker build answers SSE deltas as the scraped reply
  // grows; an old build ignores stream:true and answers plain JSON.
  // Either way data ends as the same {ok,text,model,...} shape.
  let rawBody = '';
  let data = {};
  const contentType = String(res.headers?.get?.('content-type') || '');
  if (res.ok && contentType.includes('text/event-stream') && res.body?.getReader) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let streamed = '';
    for (;;) {
      let chunk;
      try {
        chunk = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            const t = setTimeout(() => reject(Object.assign(new Error('Venice guest: stream idle timeout'), { kind: 'timeout', retryable: true })), VENICE_GUEST_TIMEOUT_MS);
            t.unref?.();
          }),
        ]);
      } catch (err) {
        try { await reader.cancel(); } catch { /* gone */ }
        recordVeniceGuestState({ model: model.id, reason: String(err?.message || err).slice(0, 200) }, { env });
        throw markSubmitted(err);
      }
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx); buf = buf.slice(idx + 2);
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let evt = null;
          try { evt = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (typeof evt?.delta === 'string' && evt.delta) {
            streamed += evt.delta;
            if (firstTokenAt === null) firstTokenAt = Date.now();
            // Deltas paint through onDelta (the CLI stream gate) and
            // report progress through onProgress; both fire per delta
            // so neither consumer waits for the full reply.
            try { opts.onProgress?.('token', evt.delta); } catch { /* display only */ }
            try { opts.onDelta?.(evt.delta); } catch { /* display only */ }
          } else if (typeof evt?.status === 'string') {
            // Worker progress (queued/launch-pacing/booting/...):
            // display only, never clobbers the final done payload.
            try { opts.onProgress?.('status', evt.status); } catch { /* display only */ }
          } else if (evt && typeof evt === 'object') {
            data = evt;
          }
        }
      }
    }
    if (data?.ok && !data.text && streamed) data = { ...data, text: streamed };
    rawBody = JSON.stringify(data);
  } else {
    rawBody = await res.text().catch(() => '');
    try { data = JSON.parse(rawBody); } catch { /* non-JSON: Cloudflare edge page */ }
  }
  const pinnedRequest = opts.pinned === true || opts.pinnedGuest === true || opts.pinnedModel === true;
  const fail = (message, { capped = false, rateLimited = false, status = null, preSubmit = false } = {}) => {
    // The Worker can fail before its browser ever submits the prompt. Do
    // not mark that as a spent guest reply: venice-two may safely use its
    // sibling, and the local daily counter must not charge this attempt.
    const baseError = new Error(message);
    const err = preSubmit ? baseError : markSubmitted(baseError);
    if (preSubmit) err.preSubmit = true;
    if (status) err.status = status;
    if (pinnedRequest || data?.pinned === true) { err.pinnedGuest = true; err.pinned = true; }
    if (capped) {
      err.capped = true;
      recordVeniceGuestState({ model: model.id, capped: true, reason: message }, { env });
    } else if (rateLimited) {
      err.rateLimited = true;
      const reportedUntil = Number(data?.rateLimitedUntil);
      const retryAfter = Number(data?.retryAfterMs);
      const until = Number.isSafeInteger(reportedUntil) && reportedUntil > Date.now() && reportedUntil <= 8.64e15
        ? reportedUntil
        : preSubmit && Number.isFinite(retryAfter) && retryAfter > 0
          ? Date.now() + Math.min(retryAfter, 15 * 60_000) : null;
      if (until) {
        guestLaunchCooldowns.set(endpoint, Math.max(guestLaunchCooldowns.get(endpoint) || 0, until));
        err.rateLimitedUntil = until;
      }
      if (!preSubmit) recordVeniceGuestState({ model: model.id, reason: message }, { env });
    } else if (!preSubmit) {
      recordVeniceGuestState({ model: model.id, reason: message }, { env });
    }
    return err;
  };
  if (!res.ok) {
    const structured = data && typeof data === 'object' && (
      (data.error && typeof data.error === 'object') || 'attempts' in data || 'lastReason' in data
    );
    const cappedText = structured
      ? veniceRunnerFailureReason({ status: res.status, data, rawBody })
      : String(data?.error || rawBody || '');
    const line = structured
      ? formatVeniceRunnerFailure({ status: res.status, data, rawBody, url: endpoint, label: 'venice' })
      : `Venice guest: HTTP ${res.status}${cappedText.trim() ? ` — ${cappedText.trim().slice(0, 200)}` : ''}${endpoint ? ` at ${endpoint}` : ''}`;
    const capped = data?.capped === true || isVeniceGuestCapText(cappedText);
    const rateLimited = res.status === 429 || data?.rateLimited === true;
    const hint = res.status === 401 || res.status === 403
      ? ' (access code mismatch or the endpoint blocked the request; check VENICE_GUEST_ACCESS_CODE)'
      : '';
    throw fail(`${line}${hint}`, { capped, rateLimited, status: res.status, preSubmit: data?.preSubmit === true });
  }
  if (!data?.ok) {
    const detail = veniceRunnerFailureReason({ status: res.status, data, rawBody }) || 'endpoint returned no reply';
    const capped = data?.capped === true || isVeniceGuestCapText(String(data?.error || detail));
    const rateLimited = data?.rateLimited === true || /rate.?limit|too many (?:launches|requests)/i.test(detail);
    const unsupported = /unsupported model|model not supported|unknown model/i.test(detail);
    const message = unsupported
      ? `Venice guest: model not supported (${detail})`
      : `Venice guest: ${detail}${endpoint ? ` at ${endpoint}` : ''}`;
    const err = fail(message, { capped, rateLimited, status: rateLimited ? 429 : unsupported ? 400 : null, preSubmit: data?.preSubmit === true });
    if (unsupported) err.unsupportedModel = true;
    if (pinnedRequest || data?.pinned === true) { err.pinnedGuest = true; err.pinned = true; }
    throw err;
  }
  let text = String(data.text || '');
  if (!text.trim()) throw fail('Venice guest: empty reply');
  // The prompt that spends the last credit can come back as the cap
  // notice itself when the Worker scraped it as the reply. That is a
  // spent budget, not an answer: park for the day and walk on.
  if (isVeniceGuestCapReply(text)) {
    throw fail(`Venice guest: capped — ${text.trim().slice(0, 160)}`, { capped: true });
  }
  // The guest model can echo the prompt instead of answering it: keep
  // only the answer after the last assistant header, and fail the turn
  // (so the chain moves on) when the echo carries no answer at all.
  const stripped = stripVeniceGuestEcho(text, prompt);
  if (stripped === null) throw fail('Venice guest: reply echoed the prompt with no answer');
  text = stripped;
  recordVeniceGuestState({ model: model.id }, { env });
  const timing = clientTiming();
  return {
    text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, textMode: true,
    submitted: true,
    clientTiming: timing,
    // Client-measured TTFT (submit -> first streamed delta) and
    // total, next to the Worker's own ttftMs/elapsedMs below. When
    // the Worker reports no ttftMs the client number fills ttftMs;
    // a buffered JSON reply has neither and stays null-honest.
    ...(timing.ttftMs !== null ? { clientTtftMs: timing.ttftMs } : {}),
    clientTotalMs: timing.totalMs,
    ...(Number.isFinite(data.ttftMs) ? { ttftMs: data.ttftMs }
      : timing.ttftMs !== null ? { ttftMs: timing.ttftMs } : {}),
    ...(Number.isFinite(data.elapsedMs) ? { elapsedMs: data.elapsedMs } : {}),
    ...(data.phases && typeof data.phases === 'object' ? { phases: data.phases } : {}),
    ...(() => {
      const ids = collectServedIdentities(data, { wire: true });
      return { ...servedFieldsOf(ids), ...(ids.values.length ? { guestModel: ids.values[0] } : {}) };
    })(),
  };
}

/* ---------- dispatch ---------- */

/**
 * `extraTools` carries MCP tools, already in this model's wire format. Only
 * the two tool-calling paths receive them: Gemini, Cohere and Horde are
 * text-only here, so passing tools they can't use would just waste tokens.
 */
/**
 * Did a small worker stop at a plan instead of acting or answering?
 *
 * Live 2026-11-23, with the tool brief in the prompt, a Horde worker answered a
 * script request with just "I'll write the script and save it to your home
 * directory." — no call, no code — and another with "I'll help you create a
 * Python script… Let me first check what tools are available". Neither is an
 * answer, and the turn cannot continue from it. Such a reply is worth one
 * retry with no tool list in the prompt, where these workers do answer.
 *
 * Kept narrow on purpose: a short first-person intent line, with no code and
 * no tool call. Anything longer, or with a fence/block in it, is left alone.
 */
export function isStalledPreamble(text) {
  const t = String(text ?? '').trim();
  if (!t || t.length > 400) return false;
  if (t.includes('```') || t.includes('<tool_call>')) return false;
  return /^(?:sure[,:.! ]+)?(?:i'll|i will|let me|i'm going to|i am going to|i can|okay[,:.! ]+(?:i'll|let me|i can))\b/i.test(t);
}

var hordeLimitState = new Map();

/** Largest output cap the active route accepted: env/device ceiling, with the
 *  Horde worker's learned cap when a worker named one. */
export function hordeRequestedMaxTokens(opts = {}, workerName = '') {
  const ceiling = Math.max(128, Math.min(16384, maxTokensFor(opts)));
  const learned = workerName ? hordeLimitState.get(workerName) : null;
  return Number.isFinite(learned) && learned >= 128 ? Math.min(ceiling, learned) : ceiling;
}

/** Record the cap a worker actually accepted (KudosUpfront downshift). */
export function noteHordeOutputCap(workerName, cap) {
  const n = Number(cap);
  if (!workerName || !Number.isFinite(n) || n < 128) return;
  const prev = hordeLimitState.get(workerName);
  if (!prev || n < prev) hordeLimitState.set(workerName, Math.min(16384, Math.round(n)));
}

export function resetHordeOutputCaps() {
  hordeLimitState = new Map();
}

export async function complete(model, messages, env = process.env, extraTools = [], opts = {}) {
  const provider = String(model?.provider ?? '').trim().toLowerCase();
  if (isNoSignupSingleFlightProvider(provider)
    && opts.noSignupSingleFlightHeld !== true
    && model?.[NO_SIGNUP_SINGLE_FLIGHT_HELD] !== true) {
    // One AbliteratedAI trial request at a time. Reservation and the call
    // both sit inside the gate, so a 403 trial gate or 429 cooldown recorded
    // by the first call stops the next waiting call before it spends a slot.
    const release = await acquireNoSignupSingleFlight(provider, { signal: opts.signal || null });
    try {
      return await completeInner(model, messages, env, extraTools, { ...opts, noSignupSingleFlightHeld: true });
    } finally {
      release();
    }
  }
  return completeInner(model, messages, env, extraTools, opts);
}

async function completeInner(model, messages, env = process.env, extraTools = [], opts = {}) {
  // Audit 477: dispatch identity normalized at entry — padded/
  // cased provider/auth or provider/auth mismatch can no longer
  // fall through to the OpenAI shape and ignore a strict pin.
  model = normalizeModelIdentity(model, { fillAuth: true });
  // No-signup routes: one request per attempt, counted in the UTC-day
  // cap file. The failover walk reserves first and passes the flag so a
  // direct complete() call does not double-count; direct callers still
  // reserve here. A cap hit rests the route until 00:00 UTC.
  if (modelUsesNoSignupCaps(model) && opts.noSignupCapReserved !== true) {
    try {
      const cap = String(model.provider || '').trim().toLowerCase() === 'ovh'
        ? await reserveOvhPaced({ env, maxWaitMs: 65_000 })
        : await reserveNoSignupCall(model.provider, { env, modelId: model.id });
      if (!cap.ok) throw noSignupCapError(model.provider, cap);
    } catch (err) {
      if (err?.capped || err?.rateLimited || err?.blocked || err?.poolEmpty
        || err?.code === 'NO_SIGNUP_DAILY_CAP' || err?.code === 'NO_SIGNUP_RATE_LIMIT'
        || err?.code === 'NO_SIGNUP_BLOCKED' || err?.code === 'NO_SIGNUP_POOL_EMPTY') throw err;
      // Local cap state unreadable/unwritable: never fail a model call over
      // bookkeeping; the provider's own limit still applies.
    }
  }
  // The text tool protocol for providers without native function calling.
  // Empty when baseTools is false (the hosted chatbot): there are no phone
  // tools to run there, and applyTextProtocol won't parse calls anyway, so
  // describing tools would only produce <tool_call> text on screen.
  //
  //
  // It is never dropped because of what the prompt looks like: a phone agent
  // that answers "search the web for X" with "I can't browse" because the
  // tool list was gated out is worse than one that rambles. A worker that
  // stalls on a plan instead (isStalledPreamble) gets one retry without the
  // brief, and that costs nothing when the first reply was fine.
  extraTools = scoped(extraTools, opts);
  // A turn interrupted mid-batch leaves unanswered tool_calls (or orphan
  // results) in history; native routes 400 that on every attempt, which
  // reads as every model unavailable. Repair pairing before any dispatch
  // so one interrupted turn cannot poison the rest of the session.
  messages = repairToolPairing(messages);
  if (opts.allowedTool) {
    messages = messages.map(m => m.role === 'system' && typeof m.content === 'string'
      ? { ...m, content: scopeFilterSystemText(m.content, opts.allowedTool) + TOOL_SCOPE_NOTE } : m);
  }
  const protocol = opts.baseTools === false ? '' : scopedTextProtocol(extraTools, opts);
  // Horde and HF are the small-model routes: they get the trimmed protocol.
  const toolBrief = opts.baseTools === false ? '' : textBrief(extraTools, opts);
  let reply;
  // Bro is OpenAI-shaped, but its gateway ignores the `tools` field, so
  // native function calling can never come back through it. Force the
  // text protocol (same as Horde): the model gets the <tool_call>
  // instructions in the system prompt and applyTextProtocol turns its
  // text back into real tool calls. Without this Bro would be chat-only.
  // tools:false (Inferway guest) is forced to the text protocol in
  // callOpenAIShaped/callAnthropic by the registry flag itself, like
  // bro below — complete() callers never need a manual textMode.
  // baseTools:false + extraTools + a text-only model: the reply's
  // <tool_call> blocks name only the caller's extraTools, so repair
  // must parse those (knownTools = extraTools) instead of the hosted
  // early-return swallowing them as prose.
  // Expected deliverables for narrated-chunk salvage: explicit opts win,
  // else classify the last user message (inputs are not deliverables).
  let expectedFiles = opts.expectedFiles;
  if (!expectedFiles) {
    try {
      const lastUser = [...messages].reverse().find((m) => m?.role === 'user' && typeof m.content === 'string');
      if (lastUser) {
        // Bounded: file-name regexes on a multi-MB message blow up.
        const classified = classifyPromptFiles(lastUser.content.slice(0, 8000));
        expectedFiles = [...classified.deliverables, ...classified.updates];
      }
    } catch { expectedFiles = undefined; }
  }
  const repairOpts = opts.baseTools === false && extraTools.length && (model.tools === false || model.provider === 'bro')
    ? { ...opts, expectedFiles, baseTools: undefined, knownTools: extraTools, allowUnknownTools: true }
    : { ...opts, expectedFiles, knownTools: [...TOOL_SCHEMA, ...extraTools], allowUnknownTools: true };
  try {
  if (model.provider === 'bro') {
    reply = await callOpenAIShaped(model, messages, env, extraTools, { ...opts, textMode: true });
  } else switch (model.auth) {
    case 'anthropic':
      reply = await callAnthropic(model, messages, env, extraTools, opts);
      break;
    case 'gemini':
      reply = await callGemini(model, messages, env, protocol, opts);
      break;
    case 'cohere':
      reply = await callCohere(model, messages, env, protocol, opts);
      break;
    case 'horde': {
      // A resumed job keeps its queue position: the failover chain hands
      // back the id of a job this turn already submitted, and polling it
      // again is the only Horde retry that does not go to the back of the
      // queue. No probe, no fresh submit — resumeHordeJob polls only.
      if (opts.resumeHordeJobId) {
        reply = await resumeHordeJob(model, messages, env, toolBrief, opts.resumeHordeJobId, opts);
        break;
      }
      // Text-only routes get the short brief, and only when tools are on.
      reply = await callHorde(model, messages, env, toolBrief, opts);
      // A worker that answered with only a plan gets one retry. Keep the
      // tool list: the old rescue stripped it, silently turning a coding
      // agent into chat-only precisely when the model needed a tool.
      if (toolBrief && isStalledPreamble(reply.text)) {
        try { opts.onProviderStatus?.({ status: 'rescue' }); } catch { /* display only */ }
        const retry = [...messages, {
          role: 'user',
          content: opts.allowedTool ? 'Use an exact tool from the active tool list if needed. If it is unavailable, say so. Do not claim a tool ran.' : 'You described what you will do, but performed no action. If the task needs a file, shell command, browser or scan, send a single real <tool_call>{"name":"list_dir","args":{"path":"."}}</tool_call> (choose the appropriate available tool) and stop. Do not claim a tool ran. If this is only a question, give the answer now.',
        }];
        // Keep the tool list on the rescue retry: stripping it turned the
        // coding agent chat-only.  The onJobId callback used to disable this
        // retry in the CLI failover path, so a plan-only Horde reply ended
        // the work with zero tools; rescue runs regardless of job logging.
        const rescued = opts.effort === 'fast' ? null : await callHorde(model, retry, env, toolBrief, opts).catch(() => null);
        if (rescued?.text && !isStalledPreamble(rescued.text)) reply = rescued;
      }
      break;
    }
    case 'hf':
      reply = await callHuggingFaceEI(model, messages, env, toolBrief, opts);
      break;
    case 'venice-guest': {
      reply = await callVeniceGuest(model, messages, env, toolBrief, opts);
      break;
    }
    default:
      reply = await callOpenAIShaped(model, messages, env, extraTools, opts); // 'bearer' | 'none'
  }
  } catch (err) {
    // Round 38 route lease: any no-signup route that returns a capped,
    // trial-gated or short-body 403 answer is capped for the run here,
    // covering gate probes, main steps, repair, finish, report and side
    // calls alike. Long-prompt gates are not caps and stay skippable.
    if (modelUsesNoSignupCaps(model) && shouldRestNoSignupOnError(model.provider, err)) {
      const reason = providerRestReason(model.provider, err);
      try { await markNoSignupCapped(model.provider, { reason, env }); } catch { /* best-effort local rest */ }
      const cfg = noSignupRouteConfig(model.provider);
      const wrapped = new Error(`capped: ${cfg?.label || 'Free route'} ${reason}`);
      wrapped.code = 'NO_SIGNUP_DAILY_CAP';
      wrapped.capped = true;
      wrapped.status = Number(err?.status) || 429;
      wrapped.retryable = false;
      wrapped.provider = model.provider;
      wrapped.cause = err;
      throw wrapped;
    }
    if (modelUsesNoSignupCaps(model) && model.provider !== 'ovh' && isNoSignupTransientRateLimit(model.provider, err)) {
      // Respect the provider's Retry-After for the short cooldown, same as
      // the failover walk; never stretch a 7s limit into a 60s rest.
      const hint = parseRetryAfterMs(err);
      const ms = Math.min(Math.max(hint || 60_000, 1000), MAX_QUOTA_PARK_MS);
      const reason = providerRestReason(model.provider, err);
      try { await markNoSignupCooldown(model.provider, { ms, reason, env }); } catch { /* best-effort local rest */ }
    }
    throw err;
  }
  if (model.provider === 'freeai' && reply && typeof reply.text === 'string') {
    const cleaned = stripFreeaiPromo(reply.text);
    if (cleaned !== reply.text) {
      reply = {
        ...reply,
        text: cleaned,
        ...(reply.assistantMessage ? { assistantMessage: { ...reply.assistantMessage, content: cleaned } } : {}),
      };
    }
  }
  // Audit 478 strict pin at dispatch: missing served identity is
  // a mismatch, same as a substitute serve. Direct complete()
  // callers (bench/probe/manual pin) get the same proof rule as
  // the failover wrapper; 'any' is the only exempt pin.
  if ((opts.pinStrict === true || opts.manualModel === true)
    && typeof model.id === 'string' && model.id.trim() && model.id.trim() !== 'any') {
    // Audit 479: all present identities must agree with the pin.
    const ids = collectServedIdentities(reply || {}, { reply: true });
    const served = ids.values[0] || null;
    const pinned = model.id.trim();
    const hordeReq = model.provider === 'horde' || model.auth === 'horde';
    // Owner decision 1 applies to the direct strict-pin dispatch too: a
    // labelled, non-demoted same-family Horde substitute is accepted;
    // any other mismatch/conflict/missing identity still fails at once.
    const familySub = Boolean(hordeReq && served && !ids.conflict && ids.values.length <= 1
      && !HORDE_DEMOTED_ORDER.has(served) && sameModelFamily(pinned, served));
    // A registry alias (AbliteratedAI's -uncensored reply for its -abliterated
    // request) is the same backend, not a substitute. Use the one shared alias
    // table here too, so direct complete() and failover agree.
    const aliasExempt = Boolean(served && servedAliasExempt(model, served));
    if (ids.conflict || !served || (served !== pinned && !aliasExempt && !familySub)) {
      const err = new Error(ids.conflict
        ? `pinned model ${model.provider}/${model.id} returned conflicting served-model identities (${ids.values.join(' vs ') || 'invalid identity'}), so who answered cannot be proven. No substitute accepted under a strict pin.`
        : served
          ? `pinned model ${model.provider}/${model.id} was not served; ${served} answered instead${HORDE_DEMOTED_ORDER.has(served) ? ' (demoted)' : ' (different model family)'}. No substitute accepted under a strict pin.`
          : `pinned model ${model.provider}/${model.id} returned no served-model identity, so who answered cannot be proven. No unproven substitute accepted under a strict pin.`);
      if (served) err.servedModel = served;
      if (ids.values.length > 1) err.servedModels = ids.values;
      if (ids.conflict) err.servedConflict = true;
      err.servedMismatch = true;
      err.servedMissing = !served && !ids.conflict;
      err.retryable = false;
      throw err;
    }
  }
  // A cut-off reply keeps its raw partial text for salvage/continuation.
  // Parsing it here can discard or garble the half-written tool call.
  const finalReply = reply?.truncated && !(Array.isArray(reply.toolCalls) && reply.toolCalls.length)
    ? reply
    : applyTextProtocol(reply, repairOpts);
  if (finalReply && finalReply.requestedMaxTokens == null) finalReply.requestedMaxTokens = maxTokensFor(opts);
  if (finalReply && finalReply.maxTokensSent == null) finalReply.maxTokensSent = maxTokensFor(opts);
  if (finalReply && finalReply.promptCharsSent == null) {
    finalReply.promptCharsSent = (messages || []).reduce((n, m) =>
      n + String(typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content || '')).length, 0);
  }
  if (finalReply && finalReply.outputCharsReceived == null) {
    finalReply.outputCharsReceived = String(finalReply.text || '').length +
      (Array.isArray(finalReply.toolCalls) ? finalReply.toolCalls.reduce((n, c) => n + JSON.stringify(c.args || {}).length, 0) : 0);
  }
  if (modelUsesNoSignupCaps(model)) {
    try {
      const realAnswer = Boolean(finalReply && finalReply.truncated !== true && !isUnusableReply(finalReply));
      await recordNoSignupUsage(model.provider, {
        messages, reply: finalReply, usage: reply?.usage || finalReply?.usage, env, modelId: model.id,
        answer: realAnswer,
      });
    } catch { /* bookkeeping only */ }
  }
  return finalReply;
}

/**
 * One shared repair layer for every provider reply: parse text-protocol
 * blocks, repair native bad/partial JSON, name variants, argument aliases,
 * multiple calls and prose-wrapped calls. Returns the same object when it is
 * already usable so callers can keep identity checks. Runs on
 * every reply that came back without native calls — text-only providers,
 * the text-mode retry, and native models that wrote the protocol anyway.
 * The assistant message keeps the raw text (blocks included) so the next
 * turn's history shows the model what it asked for; the calls carry
 * textProtocol: true so appendToolResult answers them as text, never as
 * an orphaned role:"tool" message.
 */
export function applyTextProtocol(reply, opts = {}) {
  if (!reply || opts.baseTools === false) return reply;
  return repairAssistantReply(reply, { allowUnknownTools: true, ...opts });
}

/** Cut a completion-style generation where the model starts writing the
 *  next turn (the user's, or a fresh assistant header) or fabricates a
 *  tool result. Seen live 2026-11-22: a Horde worker answered and then
 *  restarted the transcript on its own `### Assistant:` line. */
export function cutAtNextTurn(text) {
  const s = String(text ?? '');
  const m = s.search(/\n#{0,3}\s*(?:User|Assistant|System):|<tool_result\b/);
  const cut = m === -1 ? s : s.slice(0, m);
  // A reply that opens on a fabricated header carries no answer before it.
  return cut.replace(/^\s*#{0,3}\s*(?:User|Assistant|System):\s*/i, '').trim();
}

/**
 * A worker that hands a slice of the prompt back, instead of continuing past
 * it, produced no answer. Seen live on a cold Horde worker (2026-11-22): the
 * "generation" was the prompt's own tail, which the agent then showed as the
 * reply. Short strings are ignored — they would match common phrases.
 */
function isPromptEcho(text, prompt) {
  const t = String(text || '').trim();
  if (t.length < 120) return false;
  return prompt.trim().startsWith(t) || prompt.includes(t);
}

/**
 * A generation that keeps repeating itself has collapsed rather than answered.
 *
 * Seen live 2026-11-23: a Horde worker handed back its own system
 * instructions four times over, in a loop, and the CLI showed that as a
 * successful answer. Any answer that says the same long sentence three times
 * is degenerate — resubmit instead of presenting it as the reply. Short
 * phrase repeats ("very very", a bulleted list) are ignored: the sentence has
 * to be real prose, and the whole reply has to be long enough for repetition
 * to mean collapse.
 */
export function isDegenerateRepeat(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length < 300) return false;
  const counts = new Map();
  for (const part of s.split(/(?<=[.!?])\s+/)) {
    const p = part.trim();
    if (p.length < 20) continue;
    const n = (counts.get(p) ?? 0) + 1;
    if (n >= 3) return true;
    counts.set(p, n);
  }
  return false;
}

/**
 * The output-format rule for a text-protocol prompt. It travels with the tool
 * protocol, in the system block: appended to the user's turn ("Respond with
 * <tool_call> blocks, then stop") it became the thing a small worker answered,
 * and the ask got nothing. Told to run `echo hi`, one worker replied
 * "Understood. I will adhere to the new format from now on." (live 2026-11-23).
 * Written with both branches so a plain question is still answerable in prose.
 */
export const TEXT_FORMAT_NUDGE =
  '\n\nIf a tool is needed, respond with <tool_call> JSON blocks (one per call), then stop. ' +
  'If not, answer the question directly in plain text.';

/** Horde prompt: system + protocol, then as much recent transcript as fits
 *  a ~4k-token context window. Keeps the newest turns, drops the oldest.
 *  `systemOverride` swaps the caller's system message for a shorter one —
 *  the text-protocol routes send TEXT_SYSTEM_PROMPT. */

/**
 * Newest transcript messages that fit `budget`, with the current request
 * pinned. Newest-only keeping dropped the original ask after a few
 * chunked append_file steps (each chunk + result is ~2-3k chars against
 * an ~8k transcript budget), so the model finished the file from fading
 * memory and shrank it to a stub. The latest plain user message — not a
 * tool result, not a bracketed loop nudge — is the task spec; it stays,
 * clipped to a bounded share of the budget, and the newest turns fill
 * the rest in chronological order.
 */
/** True once the staged huge request was already delivered to a model (or
 *  the conversation moved past its opening turn). After ingestion the exact
 *  reference/tail must never be re-sent as a fresh prompt mid-task. */
export function isBigPromptIngested(messages, bigPrompt) {
  if (!bigPrompt?.reference) return false;
  if (bigPrompt.ingested === true) return true;
  return (messages || []).some((m) => m && (m.role === 'assistant' || m.role === 'tool'));
}

/** Compact continuation note for an already-ingested staged prompt. Carries
 *  the disk pointer and current plan/checkpoint state, never the prompt bytes,
 *  outline, contract or success-check tail. */
export function bigPromptContinuationText(bigPrompt) {
  const lines = ['[Staged request already ingested - continue the task]'];
  if (bigPrompt?.path) {
    lines.push(`The original prompt was already ingested and is on disk at ${bigPrompt.path} (sha256=${bigPrompt.sha256 || 'unknown'}). Do not re-read or restate it, and do not restart the task.`);
  }
  const focus = typeof bigPrompt?.focusDeliverable === 'string' ? bigPrompt.focusDeliverable.trim() : '';
  if (focus) {
    lines.push(`Current required file: ${focus}. Write only this file now; do not start later files.`);
  } else if (Array.isArray(bigPrompt?.deliverables) && bigPrompt.deliverables.length) {
    lines.push(`Required files: ${bigPrompt.deliverables.join(', ')}.`);
  }
  const extra = typeof bigPrompt?.continuation === 'string' ? bigPrompt.continuation.trim() : '';
  lines.push(extra || (focus ? `Continue this same file (${focus}); append_file the next chunk if the reply was cut off.` : 'Continue from the last tool result with the next concrete step; write or edit the next file now.'));
  return lines.join('\n').slice(0, 1800);
}

/** Replace the original huge user message (and any pinned reference block)
 *  with the compact work order on the first call and the short continuation
 *  note plus work order on later native/gateway model calls. */
export function compactBigPromptMessages(messages, bigPrompt) {
  if (!bigPrompt?.reference) return messages;
  const ingested = isBigPromptIngested(messages, bigPrompt);
  // First call gets the compact per-phase work order, not the 100k bytes;
  // later calls get the short continuation note plus the current work order.
  const rawOrder = String(bigPrompt.workOrder || bigPrompt.reference || '');
  const resumedOrder = rawOrder.replace(/^\[PINNED ORIGINAL REQUEST[^\n]*\n?/, '').trim();
  // Later native calls still carry the current phase work order, checklist,
  // deliverable paths and copyable requirements/gate; the 100k body and full
  // index never come back.
  const continuation = ingested
    ? [bigPromptContinuationText(bigPrompt), resumedOrder].filter(Boolean).join('\n\n')
    : rawOrder;
  const promptChars = Number(bigPrompt.chars) || 0;
  let replaced = false;
  const out = [];
  for (const m of messages || []) {
    if (m?.role !== 'user' || typeof m.content !== 'string') {
      out.push(m);
      continue;
    }
    const raw = m.content;
    const pinnedMark = raw.indexOf('## Pinned original request (kept intact on disk)');
    if (promptChars > 0 && raw.length >= promptChars) {
      if (!replaced) {
        out.push({ ...m, content: continuation });
        replaced = true;
      }
      continue;
    }
    if (raw.startsWith('[PINNED ORIGINAL REQUEST')) {
      continue;
    }
    // The initial scaffold note ([Big build] / [Spec anchor] / [Research how
    // first] / [Build state] with the full 11-step plan) duplicates the task
    // contract and can be 7k+ chars. The compact phase work order already
    // carries the exact deliverables, requirements and current phase, so keep
    // only a short pointer instead of blowing the small route's first call.
    if (/^\[(?:Big build|Spec anchor|Research how first|Build state)\]/m.test(raw) && raw.length > 1200) {
      out.push({ ...m, content: '[Task context] Follow the current phase work order. Tests, smoke and the final report are separate verified phases.' });
      continue;
    }
    if (pinnedMark >= 0) {
      const head = raw.slice(0, pinnedMark).trimEnd();
      out.push({ ...m, content: head ? `${head}\n\n${continuation}` : continuation });
      replaced = true;
      continue;
    }
    out.push(m);
  }
  return out;
}

/** Clip one oversized message head+tail with the marker INSIDE a complete
 * block. A <tool_result ...> wrapper is kept whole, never cut. */
export function clipMessageHeadTail(content, room) {
  const text = String(content ?? '');
  if (text.length <= room) return text;
  let open = '';
  let close = '';
  let inner = text;
  if (/^<tool_result\b/.test(text)) {
    const nl = text.indexOf('\n');
    open = nl >= 0 ? text.slice(0, nl + 1) : `${text}\n`;
    inner = nl >= 0 ? text.slice(nl + 1) : '';
    const closeAt = inner.lastIndexOf('</tool_result>');
    if (closeAt >= 0) {
      close = (inner[closeAt - 1] === '\n' ? '\n' : '') + inner.slice(closeAt);
      inner = inner.slice(0, closeAt).replace(/\n$/, '');
    } else {
      close = '</tool_result>';
    }
  }
  const overhead = open.length + close.length;
  const innerRoom = Math.max(80, room - overhead);
  const omitted = Math.max(0, inner.length - innerRoom);
  const marker = `\n[... clipped ${omitted} chars head+tail to fit this small model's window; read the full section from disk ...]\n`;
  const keep = Math.max(0, innerRoom - marker.length);
  const headLen = Math.ceil(keep * 0.55);
  const tailLen = keep - headLen;
  const clipped = inner.slice(0, headLen) + marker + (tailLen > 0 ? inner.slice(-tailLen) : '');
  return `${open}${clipped}${close}`;
}

function keptWithinBudget(messages, budget, { bigPrompt = null } = {}) {
  if (bigPrompt?.reference) {
    // A big prompt always keeps its compact work order (base dir, exact
    // deliverables, exact canary lines, contract, excerpts and the full
    // section index) intact. It is never clipped to a tail slice. Transcript
    // and tool results are clipped head+tail inside complete blocks instead.
    const ingested = isBigPromptIngested(messages, bigPrompt);
    const workOrder = String(bigPrompt.workOrder || bigPrompt.reference || '');
    const continuation = ingested ? bigPromptContinuationText(bigPrompt) : '';
    // Once the prompt is ingested, keep only the work order, current phase
    // checklist and phase deliverables. The full section index is on disk and
    // was sent in the first call only, so every later call is smaller.
    const resumedOrder = workOrder
      .replace(/^\[PINNED ORIGINAL REQUEST[^\n]*\n?/, '')
      .replace(/(Outline \(section index;[^\n]*\):\n)[\s\S]*?(?=\n\[\/WORK ORDER\])/, '$1[section index omitted after first call; read outline on disk with read_spec_section]')
      .trim();
    let pinnedContent = ingested
      ? [resumedOrder, continuation].filter(Boolean).join('\n')
      : workOrder;
    if (pinnedContent.length > budget) {
      // Keep the essential head: disk pointer, current phase, deliverables,
      // sections, do/verify, copyable requirements and gate. Drop the later
      // generic checklist/contract/excerpts when the worker context is tight.
      const head = ingested ? resumedOrder : workOrder;
      pinnedContent = (ingested && continuation ? `${continuation.slice(0, 360)}\n` : '') + head;
      if (pinnedContent.length > budget) {
        // Head slice used to amputate the Outline block near the end:
        // model got contract+excerpts but no section map. Reserve room.
        const outlineAt = pinnedContent.search(/\nOutline \(/);
        const outline = outlineAt >= 0 ? pinnedContent.slice(outlineAt + 1) : '';
        const outlineKeep = outline ? outline.slice(0, Math.min(900, Math.floor(budget * 0.25))) : '';
        pinnedContent = outlineKeep && !pinnedContent.slice(0, budget).includes('Outline (')
          ? `${pinnedContent.slice(0, Math.max(0, budget - outlineKeep.length - 1))}\n${outlineKeep}`
          : pinnedContent.slice(0, budget);
      }
    }
    const focus = typeof bigPrompt.focus === 'string' && bigPrompt.focus.trim()
      ? bigPrompt.focus.slice(0, Math.max(0, Math.min(500, budget - pinnedContent.length)))
      : '';
    const room = Math.max(0, budget - pinnedContent.length - focus.length);
    const kept = [];
    let used = 0;
    for (let i = messages.length - 1; i >= 0 && room > 120; i--) {
      const m = messages[i];
      const raw = m.content;
      if (m.role === 'user' && typeof raw === 'string') {
        if (raw.startsWith('[PINNED ORIGINAL REQUEST') || raw.startsWith('## Pinned original request')) continue;
        // The original huge prompt lives on disk; do not re-send its bytes.
        if (raw.length >= bigPrompt.chars) continue;
      }
      let content = typeof raw === 'string' ? stripPinnedPromptSection(raw) : JSON.stringify(raw ?? '');
      if (!content) continue;
      const avail = room - used;
      if (content.length > avail) {
        if (kept.length) break;
        content = clipMessageHeadTail(content, Math.max(160, avail));
      }
      if (!content) continue;
      kept.push([i, { ...m, content }]);
      used += content.length;
    }
    kept.sort((a, b) => a[0] - b[0]);
    const result = kept.map(([, m]) => m);
    result.push({ role: 'user', content: pinnedContent });
    if (focus) result.push({ role: 'user', content: focus });
    return result;
  }
  let pinnedIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user' || typeof m.content !== 'string') continue;
    const text = m.content.trimStart();
    if (text.startsWith('<tool_result') || text.startsWith('[')) continue;
    pinnedIdx = i;
    break;
  }
  // No 1,600-char request clip: keep the whole pinned ask, clipping head+tail
  // with a marker only if the request alone exceeds its budget share.
  const pinnedShare = Math.max(600, Math.floor(budget * 0.6));
  const pinned = pinnedIdx >= 0 && pinnedIdx < messages.length - 1
    ? {
        ...messages[pinnedIdx],
        content: messages[pinnedIdx].content.length > pinnedShare
          ? clipMessageHeadTail(messages[pinnedIdx].content, pinnedShare)
          : messages[pinnedIdx].content,
      }
    : null;
  const room = Math.max(200, budget - (pinned ? pinned.content.length : 0));
  const kept = []; // [index, message], newest first while filling
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (pinned && i === pinnedIdx) continue;
    const m = messages[i];
    let content = m.content;
    if (used + content.length > room) {
      if (kept.length) break;
      content = clipMessageHeadTail(content, Math.max(200, room - used));
    }
    kept.push([i, { ...m, content }]);
    used += content.length;
  }
  if (pinned) kept.push([pinnedIdx, pinned]);
  return kept.sort((a, b) => a[0] - b[0]).map(([, m]) => m);
}

// Default Horde prompt budget when no worker context is known. A worker's
// real context (hordePromptBudgetChars) can be larger; there is no fixed 12k
// cap on the prompt anymore.
const HORDE_PROMPT_CHARS = 12_000;

/** Recent measured wait per Horde worker (lower ranks first). */
export const _hordeRecentWaitMs = new Map();
/** Record a measured route wait for recent-wait ordering. */
export function noteHordeRouteWait(worker, waitMs) {
  const name = String(worker || '').trim();
  if (!name || !Number.isFinite(waitMs) || waitMs < 0) return;
  const prev = _hordeRecentWaitMs.get(name);
  _hordeRecentWaitMs.set(name, prev === undefined ? Math.round(waitMs) : Math.round(prev * 0.6 + waitMs * 0.4));
  noteHordeMeasuredAnswer(name, waitMs);
}

export function hordePrompt(messages, protocol = textProtocolPrompt(), systemOverride = null, opts = {}) {
  const t = toTextTranscript(messages);
  const fallbackSystem = opts.bigPrompt?.reference ? BIG_PROMPT_TEXT_SYSTEM : systemOverride;
  const limit = Math.max(2000, Number(opts.maxPromptChars) || HORDE_PROMPT_CHARS);
  const preflightChars = Math.round(Math.min(3000, Math.max(1200, limit * 0.28)));
  const system = (systemOverride == null ? t.system : compactTaskSystem(t.system, fallbackSystem, { preflightChars })) + protocol;
  const nudgeLen = protocol.trim() && !system.includes(TEXT_FORMAT_NUDGE.trim()) ? TEXT_FORMAT_NUDGE.length : 0;
  // Later calls on a staged prompt are strictly smaller than the first: the
  // full section index and original request stay on disk / first call only.
  // Focused one-file work orders are already small; do not shrink their
  // budget again after ingestion or the exact requirements get clipped.
  const effectiveLimit = opts.bigPrompt?.ingested === true && !opts.bigPrompt?.focusDeliverable
    ? Math.min(limit, Math.max(2500, Math.floor(limit * 0.78)))
    : limit;
  const budget = Math.max(1000, effectiveLimit - system.length - nudgeLen - 384);
  const kept = keptWithinBudget(t.messages, budget, { bigPrompt: opts.bigPrompt || null });
  // The output-format rule rides with the protocol, BEFORE the transcript, so
  // the last thing the model reads is the user's actual ask. It used to be
  // appended to the user turn, and a worker answered the rule instead of the
  // request: asked to run `echo hi`, it replied "Understood. I will adhere to
  // the new format from now on. Please go ahead with your next request."
  // (live 2026-11-23). Prose instead of a call is recoverable — the turn asks
  // for a resend — but an acknowledgement is a dead turn with no answer in it.
  const systemWithFormat =
    system + (protocol.trim() && !system.includes(TEXT_FORMAT_NUDGE.trim()) ? TEXT_FORMAT_NUDGE : '');
  return transcriptToPrompt({ system: systemWithFormat, messages: kept });
}

/**
 * Venice guest prompt: the same content as hordePrompt, framed as one
 * message to answer instead of a transcript to continue.
 *
 * The Venice guest chat is a chat UI, not a completion endpoint, and
 * transcriptToPrompt ends with "### Assistant:" — a completion-style
 * prompt that invites the model to continue the document. Seen live
 * 2026-12-09: asked to reply "OK", the model echoed the system prompt
 * and the whole conversation from the top, then wrote "Assistant:\nOK",
 * and the CLI looped on the echo for 14 tool calls. So this renders
 * instructions first, the earlier turns as context, and the last user
 * turn as the ask, ending on an explicit instruction to reply — never
 * on an assistant header. Same budget as Horde (the Worker caps prompts
 * at 12,000 chars).
 */
export function veniceGuestPrompt(messages, protocol = textProtocolPrompt(), systemOverride = null, opts = {}) {
  const t = toTextTranscript(messages);
  const system = (systemOverride == null ? t.system : compactTaskSystem(t.system, systemOverride)) + protocol;
  const systemWithFormat =
    system + (protocol.trim() && !system.includes(TEXT_FORMAT_NUDGE.trim()) ? TEXT_FORMAT_NUDGE : '');
  // Framing ("Conversation so far:", "Current request:", the closing
  // instruction, role labels) rides on top of system+transcript, so
  // reserve room for it: the rendered prompt must never cross the
  // Worker's 12,000-char reject line, and a system block that alone
  // busts the budget keeps its tail (the tool protocol lives there).
  const framing = 400;
  let systemBlock = systemWithFormat;
  if (systemBlock.length > VENICE_GUEST_PROMPT_CHARS - framing - 500) {
    systemBlock = systemBlock.slice(-(VENICE_GUEST_PROMPT_CHARS - framing - 500));
  }
  const budget = Math.max(500, VENICE_GUEST_PROMPT_CHARS - framing - systemBlock.length);
  // keptWithinBudget pins the original ask: newest-only keeping dropped
  // it after a few chunked append_file steps and the model shrank the
  // file to a stub from fading memory.
  const kept = keptWithinBudget(t.messages, budget, { bigPrompt: opts.bigPrompt || null });
  const last = kept[kept.length - 1];
  let history = kept.slice(0, -1);
  const build = () => {
    const lines = [];
    if (systemBlock.trim()) lines.push(systemBlock.trim());
    if (history.length) {
      lines.push('', 'Conversation so far:');
      for (const m of history) lines.push(`${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.content}`);
    }
    if (last) lines.push('', `Current request:\n${last.content}`);
    lines.push('', 'Answer the current request directly. Do not repeat the conversation above, do not continue it as a document, and do not restate these instructions.');
    return lines.join('\n');
  };
  let rendered = build();
  // Drop oldest history entries whole until the prompt fits; never slice the
  // work order / contract / current request at the tail.
  while (rendered.length > VENICE_GUEST_PROMPT_CHARS && history.length) {
    history = history.slice(1);
    rendered = build();
  }
  return rendered;
}

/**
 * A Venice guest reply that echoes the prompt back instead of answering
 * it carries no answer: take what follows the last assistant header, so
 * the "Assistant:\nOK" tail of an echo becomes just "OK". Returns null
 * when there is nothing after the header (an echo with no answer at all).
 * An echo is recognised by the reply containing one of the prompt's own
 * structural markers ("Current request:", "### User:", "### Assistant:"):
 * a genuine answer never contains them. The echo is fuzzy (the model
 * restarts the system prompt mid-word), so no exact-substring match is
 * used.
 */
export function stripVeniceGuestEcho(text, prompt = null) {
  const raw = String(text ?? '');
  // With the prompt in hand, an echo is provable: the reply reproduces
  // long prompt lines verbatim (the closing instruction, system lines,
  // the current request). A genuine answer that merely contains a
  // "User:"/"Assistant:" example line is NOT an echo and must survive
  // whole — the old marker-only rule cut such answers to their tail.
  if (typeof prompt === 'string' && prompt) {
    const promptLines = [...new Set(prompt.split('\n').map((l) => l.trim()).filter((l) => l.length >= 40))];
    const reproduced = promptLines.filter((l) => raw.includes(l)).length;
    const instruction = 'Answer the current request directly';
    if (reproduced < 2 && !raw.includes(instruction)) return raw;
  } else {
    // No prompt (legacy callers/tests): structural markers only, and
    // only when they open the reply or stack up like a transcript.
    const markers = raw.match(/(?:^|\n)#{0,3}\s*(?:User|Assistant|System):|Current request:/gi) || [];
    const opensWithMarker = /^\s*(?:#{0,3}\s*(?:User|Assistant|System):|Current request:)/i.test(raw);
    if (!markers.length || (markers.length < 2 && !opensWithMarker)) return raw;
  }
  const re = /(?:^|\n)#{0,3}\s*Assistant:\s*/gi;
  let last = -1;
  let m;
  while ((m = re.exec(raw)) !== null) last = m.index;
  if (last === -1) {
    // Echo with no assistant header: the answer, if any, follows the
    // reproduced closing instruction line.
    const marker = 'do not restate these instructions.';
    const at = raw.lastIndexOf(marker);
    if (at === -1) return null;
    return raw.slice(at + marker.length).trim() || null;
  }
  const tail = raw.slice(last).replace(/^(?:\n)?#{0,3}\s*Assistant:\s*/i, '').trim();
  return tail || null;
}

/** Error Inbox's small free models sometimes emit reasoning tags; strip them. */
export function stripThinking(text) {
  return String(text)
    // Zero-width garbage prefix (demigod-goliath-120b live probes
    // 2026-12-18/19: hundreds of U+200B/U+200C/U+200D before the
    // real reply) and a stray closing think tag with no opener
    // (GLM-Steam-320B: "</think><tool_call>...").
    .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/^\s*<\/think>\s*/i, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    // Small free models also leak channel/eom framing tokens into prose
    // ("<|channel|>thought", a stray "<channel|>" line, "<|eom|>"): drop the
    // marker and its channel name, never the text that follows it.
    // <|message|> and <|call|> are KEPT: they frame the channel-style
    // tool call (to=functions.x <|message|>{...}<|call|>) that
    // parseTextToolCalls understands, and stripping them here would
    // destroy the call before the parser ever sees it. The parser
    // removes leftovers from the visible text itself.
    .replace(/<\|channel\|>[a-z_]*\s*/gi, '')
    .replace(/<channel\|>\s*/gi, '')
    .replace(/<\|eom\|>/gi, '')
    .replace(/<\|(?!(?:message|call)\|)[^|\s]+\|>/g, '')
    .trim();
}

/**
 * Map one OpenAI-shaped tool call to { id, name, args }, repairing its JSON.
 *
 * A model that writes raw newlines into `arguments` (file content in
 * write_file, a multi-line command) produces JSON no parser accepts. That
 * used to be swallowed into `{}`, so the tool ran with no arguments and the
 * model was never told its JSON was bad. Repair it here (lib/text-tools.mjs
 * parseToolArgs), and write the repaired string back onto the stored call so
 * the invalid version is not replayed from history on the next turn.
 */
function nativeToolCall(c) {
  const raw = c?.function?.arguments;
  const args = parseToolArgs(raw);
  const fixed = args ? JSON.stringify(args) : null;
  if (fixed && typeof raw === 'string' && fixed !== raw && c.function) c.function.arguments = fixed;
  // Unparseable arguments must not become {}: the tool would then run with
  // nothing, or fail on a field the model did send, and the model would never
  // learn its JSON was bad. Keep the raw text (bounded) so the loop can ask
  // for exactly one corrected call with a minimal valid example.
  if (!args && typeof raw === 'string' && raw.trim()) {
    return { id: c?.id, name: c?.function?.name ?? '', args: { _invalidJson: raw.slice(0, 600) } };
  }
  return { id: c?.id, name: c?.function?.name ?? '', args: args ?? {} };
}

/**
 * Map one tool call to { id, name, args }, whatever shape it arrived in.
 *
 * Local completions already normalise through nativeToolCall, but a
 * gateway reply is trusted as-is: a gateway returning OpenAI-shaped
 * calls ({ function: { name, arguments } }) instead of the real
 * gateway's { name, args } shape used to crash the turn loop on
 * `call.args.path` — an uncaught TypeError, no file written, no clean
 * error. Malformed entries become a nameless call with empty args, which
 * the loop reports as "Unknown tool" instead of crashing.
 */
export function normalizeToolCall(c) {
  if (!c || typeof c !== 'object') return { id: '', name: '', args: {} };
  if (c.function && typeof c.function === 'object') return nativeToolCall(c);
  // Unparseable string arguments keep the _invalidJson marker, exactly
  // like the native path: silently becoming {} ran the tool with nothing
  // and the model never learned its JSON was bad. An array is positional
  // arguments, kept for the schema gate to map in order.
  const args =
    typeof c.args === 'string'
      ? (parseToolArgs(c.args) ?? (!c.args.trim() ? {} : !c.args.trim().startsWith('{') ? c.args : { _invalidJson: c.args.slice(0, 600) }))
    : c.args && typeof c.args === 'object' ? c.args
    : {};
  return { id: c.id ?? '', name: c.name ?? '', args };
}

/** Append a tool result in whichever format this model speaks. */
export function appendToolResult(messages, model, call, result) {
  if (call?.textProtocol) {
    // Text-protocol calls have no provider-side id to answer, so the
    // result goes back as text. Several results in a row merge into one
    // user message (strict-alternation providers reject two in a row).
    const block = formatToolResult(call.name, result);
    const last = messages[messages.length - 1];
    if (last && last.role === 'user' && typeof last.content === 'string' && last.content.startsWith('<tool_result')) {
      last.content += `\n\n${block}`;
    } else {
      messages.push({ role: 'user', content: block });
    }
    return messages;
  }
  if (model.auth === 'anthropic') {
    messages.push({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: call.id, content: String(result) }],
    });
  } else {
    messages.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: String(result) });
  }
  return messages;
}

/**
 * Send a message through error-inbox's own public agent instead of calling a
 * provider directly. This is error-inbox's real programmatic endpoint
 * (app/api/v1/message/route.ts) — same brains as its in-app DM, chief
 * delegation included. It does NOT accept a chosen model: error-inbox routes
 * internally across its own pool, and does NOT run termux-code's local tools
 * (read/write/edit/grep/bash) — it has its own, separate, server-side tools.
 * Use this for "ask my error-inbox agent" rather than "edit files on my phone".
 */
export async function sendToErrorInbox(message, { agent, baseUrl, apiKey } = {}) {
  const url = (baseUrl || process.env.ERROR_INBOX_URL || 'https://error-inbox.onrender.com').replace(/\/$/, '');
  const key = apiKey || process.env.ERROR_INBOX_KEY;
  if (!key) throw new Error('No Error Inbox API key set (ERROR_INBOX_KEY, an eibx_... token from its Settings page).');

  const res = await fetchWithTimeout(`${url}/api/v1/message`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, agent }),
  }, ERROR_INBOX_TIMEOUT_MS);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error ? renderError(data.error) : `Error Inbox returned ${res.status}.`);
  return data.reply;
}
