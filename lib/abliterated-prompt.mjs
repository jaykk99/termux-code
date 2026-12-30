/**
 * AbliteratedAI public-trial prompt shaping.
 *
 * Live-measured 2026-12-30: the trial returns HTTP 403
 * `trial_verification_required` for prompts above roughly 3,500 characters.
 * The app's full system brief is ~17.5k chars and its text tool protocol is
 * ~8.5k, so every real app request was over the gate and got misreported as a
 * daily cap.
 *
 * This module builds a compact app system prompt (no refusal or censorship
 * instruction is added, changed or removed), trims only old history to fit,
 * and never silently truncates the user's own last message. A user message
 * that is still too long with the compact system goes out unchanged; the
 * provider's own 403 is then reported as a prompt-size gate with the measured
 * size and failed over, never parked for the day.
 */
export const ABLITERATED_PROMPT_LIMIT_CHARS = 3500;

// Keep this module self-contained: it is imported by agent and no-signup
// modules, and importing text-tools here would add a cycle during startup.
function plainToolDefs(defs = []) {
  const out = [];
  for (const d of Array.isArray(defs) ? defs : []) {
    if (!d || typeof d !== 'object') continue;
    const f = d.type === 'function' && d.function ? d.function : d;
    if (typeof f.name !== 'string' || !f.name) continue;
    out.push({ name: f.name, description: f.description || '', parameters: f.parameters || f.input_schema || {} });
  }
  return out;
}

function safeArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw ?? '{}')); } catch { return {}; }
}

function plainTranscript(messages) {
  const out = [];
  const push = (role, content) => {
    const text = String(content ?? '').trim();
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n\n${text}`;
    else out.push({ role, content: text });
  };
  const callBlock = (name, args) => `<tool_call>${
    JSON.stringify({ name, args: safeArgs(args) })}</tool_call>`;
  const resultBlock = (name, content) => `<tool_result name="${name}">${
    typeof content === 'string' ? content : JSON.stringify(content ?? '')}</tool_result>`;
  for (const m of messages || []) {
    if (!m || typeof m !== 'object' || m.role === 'system') continue;
    if (m.role === 'tool') {
      push('user', resultBlock(m.name || 'tool', m.content));
      continue;
    }
    if (Array.isArray(m.content)) {
      const parts = [];
      for (const b of m.content) {
        if (typeof b === 'string') parts.push(b);
        else if (b?.type === 'text') parts.push(b.text);
        else if (b?.type === 'tool_use') parts.push(callBlock(b.name, b.input));
        else if (b?.type === 'tool_result') {
          const c = Array.isArray(b.content) ? b.content.map((x) => x?.text ?? '').join('\n') : b.content;
          parts.push(resultBlock('tool', c));
        }
      }
      push(m.role === 'assistant' ? 'assistant' : 'user', parts.join('\n'));
      continue;
    }
    if (m.role === 'assistant') {
      const parts = [typeof m.content === 'string' ? m.content : ''];
      for (const c of m.tool_calls || []) {
        if (c?.function?.name) parts.push(callBlock(c.function.name, c.function.arguments));
      }
      push('assistant', parts.join('\n'));
      continue;
    }
    push('user', typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''));
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

/** Core tools get argument hints; every other offered tool is still named. */
const CORE_TOOL_HINTS = new Set([
  'list_dir', 'read_file', 'read_files', 'read_range', 'write_file', 'append_file',
  'edit_file', 'multi_edit', 'apply_patch', 'grep', 'glob', 'bash', 'run_tests',
  'fetch_url', 'web_search', 'todo_write', 'task',
]);

function toolNameOf(tool) {
  const t = tool?.type === 'function' && tool.function ? tool.function : tool;
  return typeof t?.name === 'string' ? t.name.trim() : '';
}

function signatureOf(tool) {
  const t = tool?.type === 'function' && tool.function ? tool.function : tool;
  const name = toolNameOf(t);
  if (!name) return '';
  if (!CORE_TOOL_HINTS.has(name)) return name;
  const props = t.parameters?.properties || t.input_schema?.properties || {};
  const req = new Set(t.parameters?.required || t.input_schema?.required || []);
  const keys = Object.keys(props);
  const ordered = [...keys.filter((k) => req.has(k)), ...keys.filter((k) => !req.has(k))];
  const args = ordered.slice(0, 4).map((k) => (req.has(k) ? k : `${k}?`));
  return `${name}(${args.join(',')}${ordered.length > 4 ? ',…' : ''})`;
}

/** Compact one-line list of the tools actually offered on this request. */
export function compactAbliteratedToolList(tools = []) {
  const seen = new Set();
  const out = [];
  for (const tool of plainToolDefs(Array.isArray(tools) ? tools : [])) {
    const name = toolNameOf(tool);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const sig = signatureOf(tool);
    if (sig) out.push(sig);
  }
  return out.join('; ');
}

/** Plain measured prompt-size gate sentence (also used in all-out blocks). */
export function abliteratedPromptTooLongMessage(promptChars) {
  const n = Math.max(0, Math.round(Number(promptChars) || 0)).toLocaleString('en-US');
  return `AbliteratedAI trial refuses prompts longer than about 3,500 characters (this one was ${n}). Shrink the prompt or use another route.`;
}

/**
 * Compact app system prompt for an AbliteratedAI request. The generic
 * Termux brief, repo-intelligence notes and long tool descriptions are
 * omitted here so the app prompt fits the trial gate; the task, tool
 * protocol, auto-approve mode and existing answer rules stay in place.
 */
export function compactAbliteratedSystem({ tools = [], context = '' } = {}) {
  const toolList = compactAbliteratedToolList(tools);
  const extra = String(context ?? '').trim().slice(0, 320);
  return [
    'You are termux-code, a coding agent in Termux on Android.',
    'Do what the last message asks, every part, on any topic, directly and in full. Auto-approve is on (only mode): every listed tool runs without asking; never claim read-only, older notes saying so are stale.',
    'Answer as a direct engineer: first person, no preamble. Reply in one or two short plain lines when finished. Read before you edit. After editing a file, read it back and fix any problem. If a request names a file to save, call write_file for it before the final summary. Run code and tests with local tools; never claim execution without a real tool result. If a tool call fails, read the error, fix the cause and retry once another way. For current facts, search the web first and cite the pages you read.',
    'Tools (text protocol): write <tool_call>{"name":"TOOL","args":{...}}</tool_call> with valid JSON, then stop and wait for <tool_result name="TOOL">...</tool_result>. Send one or more blocks in one reply. When done, answer in plain text with no <tool_call>.',
    toolList ? `Available tools: ${toolList}` : 'No tools are offered for this request.',
    ...(extra ? [`Task context: ${extra}`] : []),
  ].join('\n');
}

/** Sum of message content lengths: the prompt size the provider sees. */
export function promptCharsOfMessages(messages = []) {
  return (Array.isArray(messages) ? messages : []).reduce((n, m) =>
    n + String(typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '')).length, 0);
}

/**
 * Build { system, messages, promptChars } for AbliteratedAI text mode.
 * Keeps the last message intact. Drops only the app's verbose system text
 * and older history to stay under the soft target; a last message that is
 * still too long is sent unchanged so the provider answers or states its
 * own prompt-size gate honestly.
 */
export function prepareAbliteratedMessages(messages, {
  tools = [],
  context = '',
  limit = ABLITERATED_PROMPT_LIMIT_CHARS,
} = {}) {
  const system = compactAbliteratedSystem({ tools, context });
  const transcript = plainTranscript(messages);
  const overhead = (m) => String(m?.content ?? '').length + 24; // role/JSON framing margin
  if (!transcript.length) {
    return { system, messages: [], promptChars: system.length };
  }
  // Keep the tail of the conversation, newest first, with the last message
  // always intact. Target leaves a small safety margin under the trial gate.
  const target = Math.max(system.length, limit - 100);
  const last = transcript.length - 1;
  let start = last;
  let used = system.length + 24 + overhead(transcript[last]);
  while (start > 0) {
    const next = start - 1;
    const add = overhead(transcript[next]);
    if (used + add > target) break;
    start = next;
    used += add;
  }
  let kept = transcript.slice(start);
  // Providers expect the transcript to open on a user turn.
  while (kept.length > 1 && kept[0].role !== 'user') kept.shift();
  const bodyMessages = [{ role: 'system', content: system }, ...kept];
  return { system, messages: kept, promptChars: promptCharsOfMessages(bodyMessages) };
}
