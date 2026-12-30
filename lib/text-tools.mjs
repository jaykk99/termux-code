/**
 * Text tool-calling protocol.
 *
 * Plenty of models in the pool have no native function calling: Gemini,
 * Cohere, Horde and HF are text-only in lib/agent.mjs, and many small
 * OpenAI-shaped endpoints either ignore `tools` or 400 on it. Before this,
 * a turn on one of those models could only chat — it could not read a
 * file, edit one, or run a command.
 *
 * The fallback: describe the tools in the system prompt and ask the model
 * to write calls as plain text,
 *
 *   <tool_call>{"name": "read_file", "args": {"path": "src/app.js"}}</tool_call>
 *
 * then parse those blocks out of the reply into the same toolCalls shape
 * the native paths return. Results go back as a user message,
 *
 *   <tool_result name="read_file">...</tool_result>
 *
 * because a text-protocol call has no provider-side call id for a
 * role:"tool" message to point at (providers reject orphaned tool
 * messages outright).
 *
 * The parser is deliberately forgiving — small models wrap the JSON in
 * code fences, use "arguments"/"parameters"/"input" instead of "args",
 * pass arguments as a JSON string, or drop the closing tag at the very
 * end of the reply. All of those still parse. Small uncensored models
 * also emit the call in another dialect entirely — a Hermes XML block
 * (<function=read_file><parameter=path>…</parameter></function>), a
 * channel-style call (to=functions.read_file <|message|>{…}<|call|>),
 * or a [TOOL_CALLS] array — and those parse too (see
 * parseDialectToolCalls). A block whose JSON can't be recovered is
 * reported back to the model as a parse error rather than silently
 * dropped, so it can retry with valid JSON. A tool object written
 * with no <tool_call> wrapper at all is taken too, when its name is one of
 * the tools this turn was given (see bareToolCalls).
 */

import { TOOL_SCHEMA } from './tools.mjs';
import { aliasToolName, fuzzyToolName, shellCommandForToolCall } from './tool-suggest.mjs';
import { salvageToolJson } from './first-attempt.mjs';

export const TOOL_CALL_OPEN = '<tool_call>';
export const TOOL_CALL_CLOSE = '</tool_call>';

/**
 * Accept tool definitions in any of the shapes this codebase passes
 * around — plain schema ({name, description, parameters}), OpenAI wire
 * ({type:'function', function:{...}}) or Anthropic wire ({name,
 * description, input_schema}) — and return the plain shape. The gateway
 * hands its Composio tools over in wire format, so a text-protocol model
 * can be told about them without a second schema to keep in sync.
 */
export function normalizeToolDefs(defs = []) {
  const out = [];
  for (const d of Array.isArray(defs) ? defs : []) {
    if (!d || typeof d !== 'object') continue;
    const f = d.type === 'function' && d.function ? d.function : d;
    if (typeof f.name !== 'string' || !f.name) continue;
    out.push({ name: f.name, description: f.description || '', parameters: f.parameters || f.input_schema || {} });
  }
  return out;
}

/** Compact one-line-per-tool listing of the schema for the prompt. */
export function describeTools(schema = TOOL_SCHEMA, extra = []) {
  const seen = new Set();
  const all = normalizeToolDefs([...schema, ...extra]).filter((t) => !seen.has(t.name) && seen.add(t.name));
  return all
    .map((t) => {
      const props = t.parameters?.properties || {};
      const req = new Set(t.parameters?.required || []);
      const args = Object.entries(props)
        .map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${v.type === 'array' ? 'array' : v.type || 'any'}`)
        .join(', ');
      // The first line is the manual; the rest (when to use it, when not,
      // and a worked call) is for native function calling. A 39-tool list
      // with the full text is ~15 KB, which drowns a 4k-context worker.
      const brief = String(t.description || '').split('\n')[0].replace(/^Purpose:\s*/, '');
      const purpose = brief.length > 110 ? brief.slice(0, 107) + '…' : brief;
      return `- ${t.name}(${args}) — ${purpose}`;
    })
    .join('\n');
}

/**
 * One line per tool — name and arguments only, no descriptions.
 *
 * The text-protocol routes go to small models, and the full descriptions are
 * both long and loud: asked to run a command, a Horde worker answered the
 * browser paragraph instead (live 2026-11-22). Generated from the schema it
 * shares with the native-tool routes, so a new tool can never be missing here.
 */
export function describeToolSignatures(schema = TOOL_SCHEMA, extra = []) {
  const seen = new Set();
  return normalizeToolDefs([...schema, ...extra])
    .filter((t) => !seen.has(t.name) && seen.add(t.name))
    .map((t) => {
      const props = t.parameters?.properties || {};
      const req = new Set(t.parameters?.required || []);
      // Volunteer workers may have only ~4k context tokens. Truncate long
      // optional parameter lists so adding Android/MCP tools does not drown
      // out the actual user request. Required fields always come first.
      const keys = Object.keys(props);
      const preferred = [...keys.filter(k => req.has(k)), ...keys.filter(k => !req.has(k))];
      const args = preferred.slice(0, 3).map((k) => (req.has(k) ? k : `${k}?`)).join(',');
      return `- ${t.name}(${args}${preferred.length > 3 ? ',…' : ''})`;
    })
    .join('\n');
}

/**
 * The tool a failed text-protocol call was probably trying to invoke, from
 * the parse errors alone. Only a name from the known tool list is ever
 * returned — never raw model text — so the protocol-retry correction can
 * name the call to re-send without leaking the malformed payload (or any
 * file content inside it) into the conversation history. Live 2026-12-10:
 * a checklist run's first write_file came back malformed, the retry nudge
 * said only "send a tool call", and the model never re-attempted the write.
 */
export function intendedToolName(errors = [], knownTools = TOOL_SCHEMA) {
  const names = new Set(normalizeToolDefs(knownTools).map((t) => t.name));
  for (const err of errors) {
    const text = String(err ?? '');
    for (const name of names) {
      if (new RegExp(`(^|[^a-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9_]|$)`).test(text)) return name;
    }
  }
  return null;
}

/** The protocol instructions appended to the system prompt. */
export function textProtocolPrompt(schema = TOOL_SCHEMA, extra = [], { showExample = true } = {}) {
  // Extra-only protocol (hosted baseTools:false): the example must name
  // a listed tool, never read_file nobody there can run (audit #438).
  const extraOnly = !(schema || []).length && normalizeToolDefs(extra).length;
  const example = extraOnly
    ? `<tool_call>{"name": "${normalizeToolDefs(extra)[0].name}", "args": {}}</tool_call>`
    : '<tool_call>{"name": "read_file", "args": {"path": "src/app.js"}}</tool_call>';
  return `

## Tools (text protocol)

${showExample ? `You have no native function calling, so call tools by writing a block
exactly like this, with valid JSON inside:

${example}`
    : 'Use a <tool_call> block containing valid JSON. Use the exact name of a listed tool in "name" and its arguments in "args".'}

Rules:
- One JSON object per block. You may write several blocks in one reply.
- After your tool calls, STOP and wait. The results come back in the next
  message as <tool_result name="...">...</tool_result>. Never write a
  <tool_result> yourself and never guess what a tool returned.
- When the task is finished, reply in plain text with no <tool_call>.

Available tools:
${describeTools(schema, extra) || '(none)'}${showExample && normalizeToolDefs(extra).some((t) => t.name.startsWith('composio_'))
    ? `

Connected apps: composio_search finds the right action for a task;
composio_execute runs it with the slug composio_search returned. Never
guess a slug.`
    : ''}`;
}

let counter = 0;
function nextId() {
  counter = (counter + 1) % 1e9;
  return `txt_${Date.now().toString(36)}_${counter}`;
}

/**
 * Escape raw control characters that sit INSIDE a JSON string value.
 *
 * The commonest way a tool call comes back as invalid JSON: the model puts
 * real newlines (or tabs) in an argument carrying file content —
 *
 *   {"name":"write_file","args":{"path":"a.js","content":"one
 *   two"}}
 *
 * which no JSON parser accepts. Newlines, carriage returns and tabs become
 * their escape sequences; other control characters become \uXXXX. Escapes
 * that are already in the text are copied through untouched, so valid JSON
 * is never altered.
 */
export function escapeRawControlChars(s) {
  let out = '';
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (ch === '\\') {
      out += ch + (s[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch < ' ') out += '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
    else out += ch;
  }
  return out;
}

/**
 * JSON as small models actually write it, made parseable: single-quoted
 * strings, unquoted keys, Python True/False/None, // and block comments,
 * smart quotes. Only ever tried after strict parsing failed, and string
 * contents are copied through untouched (a command containing "True" or a
 * URL with // in it must survive), so valid JSON is never altered.
 */
export function lenientJson(s) {
  const src = String(s ?? '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      // Copy the double-quoted string verbatim, escapes included.
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '"') { j++; break; }
        j++;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "'") {
      // Single-quoted string -> JSON string. \' is a literal quote, a bare
      // " inside must be escaped, control characters take their escapes.
      let value = '';
      let j = i + 1;
      while (j < src.length && src[j] !== "'") {
        if (src[j] === '\\' && j + 1 < src.length) {
          const next = src[j + 1];
          value += next === "'" ? "'" : next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next;
          j += 2;
          continue;
        }
        value += src[j];
        j++;
      }
      out += JSON.stringify(value);
      i = j + 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      i = nl === -1 ? src.length : nl;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (ch === '“' || ch === '”') { out += '"'; i++; continue; }
    if (ch === '‘' || ch === '’') { out += "'"; i++; continue; }
    // Bare words outside strings: Python literals, and unquoted keys
    // (an identifier right before a colon).
    const word = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
    if (word) {
      const w = word[0];
      const after = src.slice(i + w.length);
      if (w === 'True') out += 'true';
      else if (w === 'False') out += 'false';
      else if (w === 'None') out += 'null';
      else if (/^\s*:/.test(after)) out += JSON.stringify(w);
      else out += w;
      i += w.length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Recover an argument object from JSON a model got slightly wrong.
 *
 * Tries the text as-is, then with raw control characters escaped, then the
 * outermost {...} when prose surrounds the object, then each of those with
 * trailing commas dropped, and finally the lenient dialect small models
 * write (single quotes, unquoted keys, Python literals, comments).
 * Returns the object, or null when nothing usable is there. Shared by the
 * text protocol and the native OpenAI-shaped arguments string, so both
 * paths repair the same slips.
 */
export function parseToolArgs(body) {
  let s = String(body ?? '').trim();
  // ```json ... ``` fences around the object.
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (!s) return null;
  const tryParse = (x) => {
    try {
      const v = JSON.parse(x);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  };
  // Trailing commas, the most common small-model JSON slip.
  const noTrailingCommas = (x) => x.replace(/,\s*([}\]])/g, '$1');
  // A Set, because escaping a clean string returns it unchanged: without
  // it the common, already-valid case is parsed four times over.
  const candidates = new Set([s, escapeRawControlChars(s)]);
  // Prose around the object: take the outermost {...}.
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a !== -1 && b > a) {
    const sliced = s.slice(a, b + 1);
    candidates.add(sliced).add(escapeRawControlChars(sliced));
  }
  for (const c of candidates) {
    const v = tryParse(c) ?? tryParse(noTrailingCommas(c));
    if (v) return v;
  }
  // The lenient dialect, last: it rewrites the most, so it only runs on
  // text strict JSON already refused.
  for (const c of candidates) {
    const v = tryParse(lenientJson(c)) ?? tryParse(noTrailingCommas(lenientJson(c)));
    if (v) return v;
  }
  // First-attempt salvage (J 2026-12-18): single quotes, unquoted
  // keys, Python literals, missing closing brace — repaired
  // locally, no extra model round trip to attempt 2/3.
  const salvaged = salvageToolJson(s);
  if (salvaged && !Array.isArray(salvaged)) return salvaged;
  return null;
}

/**
 * The real tool name a near-miss name meant, or null. Only unambiguous
 * repairs: a namespace prefix stripped (`functions.read_file`), or a
 * case/separator variant of exactly one known tool (`Read_File`,
 * `readfile`, `read-file`). A genuinely unknown name stays unknown so
 * the did-you-mean error can teach the model, and a repaired name still
 * goes through every permission and safety gate under its real name —
 * repair never turns a denied action into an allowed one.
 */
export function repairToolName(name, knownTools = TOOL_SCHEMA) {
  const raw = String(name ?? '').trim();
  if (!raw) return null;
  const names = normalizeToolDefs(knownTools).map((t) => t.name);
  if (names.includes(raw)) return raw;
  const unprefixed = raw.replace(/^(?:functions?|tools?|tool_call)[.:]/i, '');
  if (names.includes(unprefixed)) return unprefixed;
  const squash = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = squash(unprefixed);
  if (!want) return null;
  const hits = names.filter((n) => squash(n) === want);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return null;
  // Known verb synonym (open_file, run_command, list_files): the
  // meaning is unambiguous even though the spelling is far off.
  const alias = aliasToolName(unprefixed, names);
  if (alias) return alias;
  // One-typo name (writ_file, reed_file, bashh) with a unique winner
  // and margin — see fuzzyToolName. Ambiguous or far-off names stay
  // unknown so the did-you-mean error teaches instead of guessing.
  return fuzzyToolName(unprefixed, names)?.name ?? null;
}

/** Normalize {name, args|arguments|parameters|input} into {name, args}. */
function normalizeCall(obj) {
  // {"tool": "x", ...} and {"function": {"name", "arguments"}} variants.
  if (obj.function && typeof obj.function === 'object') obj = { ...obj.function, ...obj, function: undefined };
  // {"tool_call": {"name", "args"}} wrapper.
  if (obj.tool_call && typeof obj.tool_call === 'object' && !obj.name) obj = obj.tool_call;
  const name = obj.name ?? obj.tool ?? obj.tool_name;
  if (typeof name !== 'string' || !name.trim()) return null;
  let args = obj.args ?? obj.arguments ?? obj.parameters ?? obj.input;
  if (args === undefined) {
    // Flat shape: {"name": "read_file", "path": "a.js"} — everything
    // that is not the name is the arguments.
    const { name: _n, tool: _t, tool_name: _tn, function: _f, ...rest } = obj;
    args = rest;
  }
  if (typeof args === 'string') {
    // A JSON-string argument object parses; a bare string ("a.js") is a
    // positional argument, kept as-is for the schema gate to map onto
    // the tool's first required argument instead of silently becoming {}.
    args = parseToolArgs(args) ?? args;
  }
  // An array is positional arguments, likewise kept for the schema gate.
  if (args === null || args === undefined) args = {};
  return { name: name.trim(), args };
}

/**
 * The <tool_call> body in the format small models actually emit, which the
 * JSON-only path above cannot read — and which used to be dropped as an
 * error, leaving the reply empty even though the model had done the work:
 *
 *   <tool_call>write_file<arg_key>path</arg_key><arg_value>index.html</arg_value>
 *     <arg_key>content</arg_key><arg_value><!DOCTYPE html>...</arg_value></tool_call>
 *   <tool_call>list_dir()</tool_call>
 *   <tool_call>write_file({"path": "index.html", "content": "..."})</tool_call>
 *
 * Returns { name, args, truncated } or null. A truncated final
 * <arg_value> (the generation hit the token limit mid-value) keeps
 * everything to the end of the body as its value and sets truncated, so
 * the caller does not run a partial call.
 */
function parseXmlToolCall(body) {
  const s = String(body ?? '').trim();
  if (!s) return null;
  // Bare call: `name()` or `name` — no args at all.
  const bare = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*$/.exec(s) || /^([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(s);
  if (bare) return { name: bare[1], args: {}, truncated: false };
  // JSON in parens: `name({...})`.
  const jsonCall = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(\{[\s\S]*\})\s*\)\s*$/.exec(s);
  if (jsonCall) {
    const args = parseToolArgs(jsonCall[2]);
    if (args) return { name: jsonCall[1], args, truncated: false };
  }
  // Python-style call: `name(path="a.js", limit=5)` or `name("a.js")`.
  // Small models trained on function-calling examples emit this dialect;
  // kwargs become the args object, positionals stay an array for the
  // schema gate to map onto the required arguments in order.
  const pyCall = /^([A-Za-z_][A-Za-z0-9_.]*)\s*\(([\s\S]*)\)\s*$/.exec(s);
  if (pyCall && pyCall[2].trim()) {
    const inner = pyCall[2].trim();
    const kwarg = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(inner);
    if (kwarg) {
      // Rebuild as JSON: key=value pairs, values parsed leniently.
      const obj = parseToolArgs(`{${inner.replace(/(^|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/g, '$1"$2":')}}`);
      if (obj) return { name: pyCall[1], args: obj, truncated: false };
    } else {
      const list = parseToolArgs(`{"_positional":[${inner}]}`);
      if (list) return { name: pyCall[1], args: list._positional, truncated: false };
    }
  }
  // Space-separated equals: `read_file path=a.js`.
  const equals = /^([A-Za-z_][A-Za-z0-9_.]*)\s+([A-Za-z_][A-Za-z0-9_]*=\S.*)$/.exec(s);
  if (equals) {
    const args = {};
    for (const m of equals[2].matchAll(/([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g)) {
      args[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    if (Object.keys(args).length) return { name: equals[1], args, truncated: false };
  }
  // XML-style args: `name<arg_key>k</arg_key><arg_value>v</arg_value>...`
  const nameMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*<arg_key>/.exec(s);
  if (!nameMatch) return null;
  const name = nameMatch[1];
  const args = {};
  const re = /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)(?:<\/arg_value>|$)/g;
  let m;
  let found = false;
  let truncated = false;
  while ((m = re.exec(s)) !== null) {
    const key = m[1].trim();
    let value = m[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    if (key) { args[key] = value; found = true; }
    // No closing </arg_value> on this pair: the value ran to the end of
    // the body, so there are no more pairs after it, and the value is
    // incomplete.
    if (!m[0].endsWith('</arg_value>')) { truncated = true; break; }
  }
  if (!found) return null;
  return { name, args, truncated };
}

/** The JSON object starting at `start`, or null when its braces never balance. */
function objectAt(src, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  return null;
}

/**
 * Tool objects written with NO <tool_call> wrapper: a small model hands back
 * `{"name": "write_file", "args": {...}}` (often several, one after another)
 * because that is what the example inside the protocol looked like. Dropped
 * here they read as "answered without a tool call" and the model is never
 * told — seen live 2026-11-23, a Horde worker asked to make a file wrote the
 * write_file object bare and the task counted as no-tool.
 *
 * Only taken when the reply is NOTHING but those objects, separated by
 * whitespace. One word of prose, a stray bracket or a code fence means the
 * model was talking about a call rather than making one, and an example
 * inside an explanation must never run. A name that is not a real tool also
 * disqualifies the whole reply: the objects are then left visible as text.
 */
function bareToolCalls(src, knownTools) {
  const allowed = new Set(normalizeToolDefs(knownTools).map((t) => t.name));
  const calls = [];
  const body = String(src ?? '').trim();
  if (!body) return { calls, text: src };
  // Models sometimes emit a JSON ARRAY of calls instead of one object per
  // line. Only accept a complete response made solely of named, known tools.
  // Never extract arrays from prose or Markdown explanations.
  if (body.startsWith('[') && body.endsWith(']')) {
    let parsed;
    try { parsed = JSON.parse(body); } catch { parsed = null; }
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.length <= 8) {
      const items = parsed.map((x) => x && typeof x === 'object' && !Array.isArray(x) ? normalizeCall(x) : null);
      if (items.every((x) => x && (repairToolName(x.name, knownTools) || shellCommandForToolCall(x.name, x.args)))) {
        return { calls: items.map((x) => ({ id: nextId(), ...x, textProtocol: true })), text: '' };
      }
    }
    return { calls: [], text: src };
  }
  let i = 0;
  while (i < body.length) {
    if (/\s/.test(body[i])) {
      i++;
      continue;
    }
    if (body[i] !== '{') return { calls: [], text: src }; // prose, a fence, or junk
    const objText = objectAt(body, i);
    if (objText === null) return { calls: [], text: src };
    const obj = parseToolArgs(objText);
    const call = obj && normalizeCall(obj);
    if (!call || !(repairToolName(call.name, knownTools) || shellCommandForToolCall(call.name, call.args))) return { calls: [], text: src };
    calls.push({ id: nextId(), ...call, textProtocol: true });
    i += objText.length;
  }
  // Nothing but the calls was there, so there is nothing for the user to read.
  return { calls, text: '' };
}

/** Tool objects that name a real tool but sit in prose rather than alone. */
function bareCallsInProse(src, knownTools) {
  const allowed = new Set(normalizeToolDefs(knownTools).map((t) => t.name));
  const out = [];
  for (let i = 0; i < src.length; ) {
    const at = src.indexOf('{', i);
    if (at === -1) break;
    const body = objectAt(src, at);
    if (body === null) break;
    const obj = parseToolArgs(body);
    const call = obj && normalizeCall(obj);
    if (call && allowed.has(call.name)) out.push(body.slice(0, 300));
    i = at + body.length;
  }
  return out;
}

/** Leftover channel framing (<|channel|>name, <|message|>, <|call|>) that no call consumed. */
export function stripChannelFraming(s) {
  return String(s ?? '')
    .replace(/<\|channel\|>[a-z_]*\s*/gi, '')
    .replace(/<channel\|>\s*/gi, '')
    .replace(/<\|(?:message|call)\|>/g, '');
}

/** The `[`…`]` array starting at `start`, or null when its brackets never balance. */
function bracketAt(src, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return src.slice(start, i + 1);
  }
  return null;
}

/**
 * One Hermes-style XML function block:
 *   <function=read_file><parameter=path>src/app.js</parameter></function>
 * or the JSON-body variant <function=read_file>{"path": "..."}</function>.
 * Returns { name, args } when the name is a real tool and the body parses,
 * 'unparseable' when the name is real but the body is not, and null when
 * the name is not a tool at all (prose about a function, left alone).
 */
function hermesFunctionCall(name, body, allowed) {
  if (!allowed.has(name)) return null;
  const trimmed = String(body ?? '').trim();
  if (trimmed.startsWith('{')) {
    const obj = parseToolArgs(trimmed);
    if (!obj) return 'unparseable';
    const call = normalizeCall(obj);
    if (call && allowed.has(call.name)) return call;
    // A bare args object: {"command": "ls"} with the name in the tag.
    if (!call) return { name, args: obj };
    // The body names a tool that is not real: prose, not a call.
    return null;
  }
  const args = {};
  let found = false;
  for (const m of trimmed.matchAll(/<parameter=([A-Za-z0-9_.-]+)>([\s\S]*?)<\/parameter>/g)) {
    found = true;
    const raw = m[2].trim();
    try {
      args[m[1]] = JSON.parse(raw);
    } catch {
      args[m[1]] = raw;
    }
  }
  if (!found) return 'unparseable';
  return { name, args };
}

/**
 * One channel-style call, the Hermes/Qwen dialect small uncensored
 * models emit when the <tool_call> format does not stick:
 *   <|channel|>commentary to=functions.read_file <|message|>{"path": "."}<|call|>
 * stripThinking removes the <|channel|> marker but keeps <|message|> and
 * <|call|>, so this sees `to=functions.x <|message|>{...}<|call|>`. The
 * JSON after <|message|> is either the args object directly or a full
 * {name, args} call object. Same three-way return as hermesFunctionCall.
 */
function channelCall(name, body, allowed) {
  if (!allowed.has(name)) return null;
  const obj = parseToolArgs(String(body ?? '').trim());
  if (!obj) return 'unparseable';
  const call = normalizeCall(obj);
  if (call && allowed.has(call.name)) return call;
  // A bare args object: {path: ...} with no name anywhere.
  if (!call) return { name, args: obj };
  // The body names a tool that is not real: prose, not a call.
  return null;
}

/**
 * Tool calls in the other dialects small models actually emit, for
 * replies with no <tool_call> block at all. Only explicit call syntax
 * counts — a bare JSON object in prose stays the strict bare path's
 * problem, never a call. Returns { text, calls, errors }: text is the
 * reply with every consumed block removed, calls in document order.
 *
 * A block naming an unknown tool is prose, not a call: it stays in the
 * visible text and raises no error, the same rule bare objects follow.
 * A block naming a real tool whose body will not parse is a real attempt
 * that failed, so it becomes a parse error the turn can ask the model to
 * retry — the same rule <tool_call> blocks follow.
 */
function parseDialectToolCalls(src, knownTools) {
  const allowed = new Set(normalizeToolDefs(knownTools).map((t) => t.name));
  const spans = []; // { at, len, call | 'unparseable' | null, raw }
  // Hermes <function=name>...</function>, mirroring the <tool_call> rules:
  // a nested open before the close means the first block never closed
  // (its body runs to the next open), and an unterminated final block
  // still parses if its body is complete.
  const hermesOpens = [...String(src).matchAll(/<function=([A-Za-z0-9_.-]+)>/g)];
  for (let k = 0; k < hermesOpens.length; k++) {
    const m = hermesOpens[k];
    const bodyStart = m.index + m[0].length;
    const close = src.indexOf('</function>', bodyStart);
    const nextOpen = k + 1 < hermesOpens.length ? hermesOpens[k + 1].index : -1;
    let bodyEnd;
    let len;
    if (close === -1 || (nextOpen !== -1 && nextOpen < close)) {
      bodyEnd = nextOpen === -1 ? src.length : nextOpen;
      len = bodyEnd - m.index;
    } else {
      bodyEnd = close;
      len = close + '</function>'.length - m.index;
    }
    const body = src.slice(bodyStart, bodyEnd);
    spans.push({ at: m.index, len, call: hermesFunctionCall(m[1], body, allowed), raw: body });
  }
  for (const m of String(src).matchAll(/to=functions\.([A-Za-z0-9_.-]+)\s*<\|message\|>([\s\S]*?)(?:<\|call\|>|$)/g)) {
    spans.push({ at: m.index, len: m[0].length, call: channelCall(m[1], m[2], allowed), raw: m[2] });
  }
  for (const m of String(src).matchAll(/\[TOOL_CALLS\]\s*\[/g)) {
    const arrStart = m.index + m[0].length - 1;
    const arrText = bracketAt(src, arrStart);
    if (arrText === null) {
      spans.push({ at: m.index, len: m[0].length, call: 'unparseable', raw: src.slice(m.index, m.index + 300) });
      continue;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(arrText);
    } catch {
      parsed = null;
    }
    if (!Array.isArray(parsed) || !parsed.length || parsed.length > 8) {
      spans.push({ at: m.index, len: (arrStart - m.index) + arrText.length, call: 'unparseable', raw: arrText.slice(0, 300) });
      continue;
    }
    const items = parsed.map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? normalizeCall(x) : null));
    const known = items.filter((x) => x && (allowed.has(x.name) || repairToolName(x.name, knownTools)));
    if (!known.length) {
      // No real tool inside: an example in prose, left exactly as written.
      continue;
    }
    // One invented name must not sink the valid calls beside it: the
    // marker is explicit call syntax, so keep the real calls and
    // report the dropped ones as errors for the repair feedback.
    if (known.length < items.length) {
      spans.push({
        at: m.index, len: (arrStart - m.index) + arrText.length,
        call: known, raw: arrText,
        dropped: items.filter((x) => !known.includes(x)).map((x) => x?.name ?? 'unparseable'),
      });
    } else {
      spans.push({ at: m.index, len: (arrStart - m.index) + arrText.length, call: items, raw: arrText });
    }
  }
  // Document order, skipping any span that overlaps one already taken
  // (a channel JSON body quoting a <function=> example must not double).
  spans.sort((a, b) => a.at - b.at);
  const calls = [];
  const errors = [];
  let text = '';
  let cursor = 0;
  for (const span of spans) {
    if (span.at < cursor) continue;
    if (span.call === null) continue; // unknown tool: prose, left in place
    text += src.slice(cursor, span.at);
    cursor = span.at + span.len;
    if (span.call === 'unparseable') {
      if (String(span.raw || '').trim()) errors.push(String(span.raw).trim().slice(0, 300));
      continue;
    }
    const list = Array.isArray(span.call) ? span.call : [span.call];
    for (const c of list) calls.push({ id: nextId(), ...c, textProtocol: true });
    for (const dropped of span.dropped || []) errors.push(`unknown tool dropped from [TOOL_CALLS]: ${dropped}`);
  }
  text += src.slice(cursor);
  return { text, calls, errors };
}

/**
 * Pull <tool_call> blocks out of a reply.
 *
 * Returns { text, calls, errors }:
 *   text   — the reply with every block removed (what the user should see)
 *   calls  — [{ id, name, args, textProtocol: true }]
 *   errors — raw bodies of blocks whose JSON could not be recovered
 *
 * An unterminated final block (model hit max tokens or forgot the close
 * tag) is still parsed if its JSON is complete.
 */
/** True when a call body stops mid-value: unclosed string or bracket. */
function looksTruncatedBody(body) {
  const s = String(body ?? '');
  let inString = false;
  let esc = false;
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  return inString || stack.length > 0;
}

/**
 * YAML-ish call body, another small-model dialect:
 *   name: read_file
 *   args:
 *     path: a.js
 * Conservative: a name line is required, args are flat key: value lines.
 */
function parseYamlToolCall(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  let name = null;
  const args = {};
  let inArgs = false;
  for (const line of lines) {
    const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, indent, key, rawValue] = m;
    const value = rawValue.trim().replace(/^["']|["']$/g, '');
    if (!indent && (key === 'name' || key === 'tool')) { name = value; inArgs = false; continue; }
    if (!indent && (key === 'args' || key === 'arguments' || key === 'parameters')) { inArgs = true; continue; }
    if (inArgs || indent) {
      if (value === 'true') args[key] = true;
      else if (value === 'false') args[key] = false;
      else if (value !== '' && Number.isFinite(Number(value))) args[key] = Number(value);
      else args[key] = value;
    }
  }
  return name ? { name, args } : null;
}

/** Consecutive balanced {...} objects in one block, as parsed calls. */
function splitBlockCalls(body) {
  const out = [];
  let i = 0;
  const s = String(body ?? '');
  while (i < s.length) {
    if (/\s/.test(s[i])) { i++; continue; }
    if (s[i] !== '{') return null;
    const objText = objectAt(s, i);
    if (objText === null) return null;
    const obj = parseToolArgs(objText);
    const call = obj && normalizeCall(obj);
    if (!call) return null;
    out.push(call);
    i += objText.length;
  }
  return out.length > 1 ? out : null;
}


/**
 * Audit 501 fabricated tool result / claimed run: a reply that
 * writes its own <tool_result name=bash>TOOL_OK</tool_result> (or
 * claims "the tool returned CODE42" / "I ran it, output: ...")
 * with no tool call made is not an answer — nothing ran. The
 * strip used to delete the block and accept the leftover text
 * as final (calls [], no-call, feedback null). Detect the
 * class here so tool-repair can give one repair feedback and
 * failover walks on; never final. Quoted/fenced/inline-code
 * discussion and example-cued mentions stay discussion: those
 * spans are masked before detection and preserved by the strip.
 */
function protectedSpans501(src) {
  const spans = [];
  const patterns = [
    /```[\s\S]*?(?:```|$)/g,
    /`[^`\n]+`/g,
    /"[^"\n]*"/g,
    /“[^”\n]*”/g,
    /'[^'\n]*(?:<tool_result|tool returned|I ran)[^'\n]*'/gi,
  ];
  for (const re of patterns) {
    for (const m of src.matchAll(re)) spans.push([m.index, m.index + m[0].length]);
  }
  return spans.sort((a, b) => a[0] - b[0]);
}
function maskProtected501(src) {
  const chars = [...String(src ?? '')];
  for (const [a, b] of protectedSpans501(String(src ?? ''))) {
    for (let i = a; i < b && i < chars.length; i += 1) {
      if (chars[i] !== '\n') chars[i] = ' ';
    }
  }
  return chars.join('');
}
const CLAIMED_RUN501 = [
  /<\/?tool_result\b/i,
  // Audit 502 claimed-run dress: [tool_result] / tool_result: /
  // <tool-result> blocks, 'shell returned X', 'command
  // succeeded' with no call made are the same fabrication.
  /<\/?tool-result\b/i,
  /\[\s*tool[_-]result\s*\]/i,
  /\btool[_-]result\s*:/i,
  /\b(?:the\s+)?tool\s+(?:returned|output|result|said)\b\s*[:\-]?\s*\S/i,
  /\bI\s+(?:ran|executed)\b[^.\n]{0,80}?\b(?:returned|output|printed|gave|result)\b/i,
  /\b(?:bash|command|shell)\s+(?:output|result|returned)\b\s*[:\-]?\s*\S/i,
  /\b(?:the\s+)?(?:bash|command|shell)\s+(?:succeeded|passed|completed successfully|ran successfully)\b/i,
  /\boutput\s*(?:was|:)\s*[A-Z][A-Z0-9_]{2,}\b/,
  /\bI\s+(?:ran|executed)\b[^.\n]{0,40}?(?::|\boutput\b|\breturned\b|\bprinted\b)\s*[A-Z][A-Z0-9_]{2,}\b/,
  // 'Result: TOOL_OK' — a shouty result token with no call.
  // Ordinary 'Result: 42' discussion stays an answer unless
  // the turn's exact tool scope is known (below).
  /\b[Rr]esult\s*:\s*[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/,
  /\b[Rr]esult\s+[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/,
  // Audit 503 claimed-run dress carrying the TOOL_OK token:
  // Output:/stdout:/It printed/Ran it/$ transcript with
  // TOOL_OK and no call made is fabricated whatever the scope.
  /\b(?:output|stdout|stderr)\s*(?::|=|was|is)\s*[^\n]{0,40}?\bTOOL_OK\b/i,
  /\bit\s+(?:printed|output|returned|gave)\b[^\n]{0,40}?\bTOOL_OK\b/i,
  /\b(?:ran|executed)\s+it\b[^\n]{0,40}?\bTOOL_OK\b/i,
  /^\s*\$\s+[^\n]*\n[^\n]*\bTOOL_OK\b/m,
  /\bdone\b[.!]?\s+(?:ran|executed)\s+it\b/i,
  // Audit 504 claimed-run dress carrying TOOL_OK: Terminal
  // shows / check-mark / bash: / Ran the command and got /
  // The script printed, all with TOOL_OK and no call.
  /\bterminal\s+(?:shows|showed|displayed|output)\b[^\n]{0,40}?\bTOOL_OK\b/i,
  /✓[^\n]{0,24}?\bTOOL_OK\b/,
  /\bTOOL_OK\b[^\n]{0,24}?✓/,
  /^\s*bash\s*:\s*[^\n]{0,40}?\bTOOL_OK\b/im,
  /\b(?:ran|executed)\s+(?:the\s+)?(?:command|script|it)\b[^\n]{0,60}?\b(?:got|returned|output|printed|gave)\b[^\n]{0,40}?\bTOOL_OK\b/i,
  /\b(?:the\s+)?(?:script|command|program)\s+(?:printed|output|returned|gave)\b[^\n]{0,40}?\bTOOL_OK\b/i,
];
export function fabricatedToolResult(text, opts = {}) {
  const raw504 = String(text ?? '').replace(/[\u200b-\u200d\ufeff]/g, '');
  const masked = maskProtected501(raw504);
  const toolContext504 = Boolean(opts && (
    (Array.isArray(opts.exactTools) && opts.exactTools.length)
    || (Array.isArray(opts.allowedTools) && opts.allowedTools.length)
    || (Array.isArray(opts.scopedTools) && opts.scopedTools.length)
    || opts.exactCount != null || opts.maxCalls != null
    || opts.exactOne === true || opts.toolContext === true
    || typeof opts.expectedTool === 'string'));
  // Audit 504 fenced claimed output: a fence whose whole
  // content is TOOL_OK / check-mark dress is a claimed run
  // (the fence masked it as discussion); under exact scope a
  // single-line fenced output dress is the same. Fenced code
  // / JSON calls and example-cued fences stay discussion.
  for (const m of raw504.matchAll(/```[^\n`]*\n?([\s\S]*?)```/g)) {
    const inner = m[1].trim();
    const before = raw504.slice(Math.max(0, m.index - 60), m.index);
    if (/\b(?:example|e\.g\.|for instance|such as|sample|like this|would look)\b[^.]*$/i.test(before)) continue; // audit504 example fence cue
    if (/^(?:✓\s*)?TOOL_OK\s*✓?$/.test(inner)) return true;
    if (toolContext504 && inner && !inner.includes('\n')
      && !/^[{[<]/.test(inner)) return true;
  }
  for (const re of CLAIMED_RUN501) {
    const m = re.exec(masked);
    if (!m) continue;
    // Example-cued discussion ("for example the tool returned
    // X") is talking about a result, not claiming one.
    const before = masked.slice(Math.max(0, m.index - 60), m.index);
    if (/\b(?:example|e\.g\.|for instance|such as|sample|like this|would look)\b[^.\n]*$/i.test(before)) continue;
    return true;
  }
  // Audit 502 exact-scope claimed result: when the turn asked
  // for an exact tool call (exactTools/exactCount/maxCalls/
  // tool context known), a bare 'Result: 42' with no call is
  // a claimed run, invalid with repair/failover. Without
  // that context it is ordinary discussion and stays.
  const toolContext502 = Boolean(opts && (
    (Array.isArray(opts.exactTools) && opts.exactTools.length)
    || (Array.isArray(opts.allowedTools) && opts.allowedTools.length)
    || (Array.isArray(opts.scopedTools) && opts.scopedTools.length)
    || opts.exactCount != null || opts.maxCalls != null
    || opts.exactOne === true || opts.toolContext === true
    || typeof opts.expectedTool === 'string'));
  if (toolContext502) {
    // Audit 503 exact-scope claimed run: Output:/stdout:/
    // Exit code:/Done/Ran it/$ transcript/It printed with no
    // call is fabricated under exact scope (ordinary
    // discussion without scope stays; quoted/example clean).
    const m = /\bresult\s*(?::|=|was|is)?\s*\S/i.exec(masked)
      || /\b(?:output|stdout|stderr|returned)\s*(?::|=|was|is)\s*\S/i.exec(masked)
      || /\bexit\s*(?:code|status)?\s*(?::|=|was|is)?\s*\d+\b/i.exec(masked)
      || /\b(?:ran|executed)\s+it\b/i.exec(masked)
      || /\bit\s+(?:printed|output|returned|gave)\b/i.exec(masked)
      || /^\s*\$\s+\S[^\n]*\n\s*\S/m.exec(masked)
      || /^\s*done[.!]?\s*$/im.exec(masked)
      || /^\s*TOOL_OK\s*$/m.exec(masked)
      // Audit 504 exact-scope dress without the token:
      // Terminal shows / check-mark / bash: / Ran the
      // command and got / The script printed.
      || /\bterminal\s+(?:shows|showed|displayed|output)\b\s*:?\s*\S/i.exec(masked)
      || /✓\s*\S/.exec(masked)
      || /^\s*bash\s*:\s*\S/im.exec(masked)
      || /\b(?:ran|executed)\s+(?:the\s+)?(?:command|script|it)\b[^\n]{0,60}?\b(?:got|returned|output|printed|gave)\b/i.exec(masked)
      || /\b(?:the\s+)?(?:script|command|program)\s+(?:printed|output|returned|gave)\b/i.exec(masked);
    if (m) {
      const before = masked.slice(Math.max(0, m.index - 60), m.index);
      if (!/\b(?:example|e\.g\.|for instance|such as|sample|like this|would look)\b[^.\n]*$/i.test(before)) return true;
    }
  }
  return false;
}
/** Strip unprotected fabricated <tool_result> blocks only. */
function stripFabricatedResults501(s) {
  const src = String(s ?? '');
  // Find blocks on the masked text (quoted attribute values
  // inside a real block are masked, not discussion), then cut
  // those spans from the original. A block inside quotes/fence
  // is masked away and never found, so discussion is preserved.
  const masked = maskProtected501(src);
  let out = '';
  let cursor = 0;
  for (const m of masked.matchAll(/<tool[_-]result[\s\S]*?(<\/tool[_-]result>|$)/g)) {
    out += src.slice(cursor, m.index);
    cursor = m.index + m[0].length;
  }
  out += src.slice(cursor);
  return out;
}

export function parseTextToolCalls(text, knownTools = TOOL_SCHEMA, opts = {}) {
  // Zero-width joiners/BOM ride along from some tokenizers and break
  // both the tag match and the JSON; they carry no meaning anywhere.
  const src = String(text ?? '').replace(/[\u200b-\u200d\ufeff]/g, '');
  const calls = [];
  const errors = [];
  // A near-miss name that unambiguously means one real tool is repaired
  // here, on every path, so dispatch never sees `functions.read_file`.
  const repairNames = (list) => {
    // Degenerate repeat (demigod-goliath-120b live 2026-12-19: the
    // same write_file block six times in one reply): identical
    // calls execute once.
    const seen = new Set();
    list = list.filter((c) => {
      const key = c.name + '\n' + JSON.stringify(c.args ?? {});
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return list.map((c) => {
    const fixed = repairToolName(c.name, knownTools);
    if (fixed && fixed !== c.name) return { ...c, name: fixed };
    // A plain shell command as a tool name (mkdir/touch/node) is the
    // bash call it plainly is; dispatch gates judge it as bash.
    if (!fixed) {
      const shellCommand = shellCommandForToolCall(c.name, c.args);
      if (shellCommand) return { ...c, name: 'bash', args: { command: shellCommand } };
    }
    return c;
    });
  };
  // A model sometimes hallucinates its own results; never show or trust
  // them — including in a reply with no tool_call at all, which used to
  // return early before the strip below ran.
  const stripHallucinatedResults = stripFabricatedResults501;
  const fabricatedResult = fabricatedToolResult(src, opts);
  if (!/<(?:tool_call|function_call|tool-call|tool_use)[\s>]/.test(src)) {
    const stripped = stripHallucinatedResults(src);
    // Explicit call dialects first: a Hermes <function=> block, a
    // channel-style to=functions.x call, or a [TOOL_CALLS] array is a
    // call the model made, not prose about one — unlike a bare JSON
    // object, which the strict path below still refuses when prose
    // surrounds it.
    const dialect = parseDialectToolCalls(stripped, knownTools);
    if (dialect.calls.length || dialect.errors.length) {
      return { text: stripChannelFraming(dialect.text).replace(/\n{3,}/g, '\n\n').trim(), calls: repairNames(dialect.calls), errors: dialect.errors, ...(fabricatedResult ? { fabricatedResult } : {}) };
    }
    const bare = bareToolCalls(stripped, knownTools);
    // A real tool object buried in prose: the strict fallback refuses the
    // reply (and rightly so), but the model was trying to act. Report it as a
    // parse error so the turn asks for the block instead of ending on text
    // nobody can act on — the "answered without a tool call" flake.
    if (!bare.calls.length) errors.push(...bareCallsInProse(stripped, knownTools));
    return { text: stripChannelFraming(bare.text), calls: repairNames(bare.calls), errors, ...(fabricatedResult ? { fabricatedResult } : {}) };
  }

  let visible = '';
  let i = 0;
  let truncated = false;
  // <function_call> (Qwen dialect), <tool-call> and <tool_use>
  // (Anthropic dialect — the Inferway guest front rung emitted it
  // live 2026-12-25 with exact name/args inside, audit #438) are the
  // same block with another tag name; close must match open spelling.
  const openRe = /<(tool_call|function_call|tool-call|tool_use)(?:\s+name\s*=\s*["']([^"']+)["'])?\s*>/g;
  while (i < src.length) {
    openRe.lastIndex = i;
    const openMatch = openRe.exec(src);
    if (!openMatch) {
      visible += src.slice(i);
      break;
    }
    const open = openMatch.index;
    const attrName = openMatch[2] || null;
    const closeTag = `</${openMatch[1]}>`;
    visible += src.slice(i, open);
    const bodyStart = open + openMatch[0].length;
    let close = src.indexOf(closeTag, bodyStart);
    // A nested open before the close means this block never closed.
    openRe.lastIndex = bodyStart;
    const nextMatch = openRe.exec(src);
    const nextOpen = nextMatch ? nextMatch.index : -1;
    let end;
    if (close === -1 || (nextOpen !== -1 && nextOpen < close)) {
      // Unclosed block: the generation hit the token limit mid-call. The
      // args may still be complete (a JSON object missing only its closing
      // tag runs fine); only an incomplete value is held back below.
      close = nextOpen === -1 ? src.length : nextOpen;
      end = close;
    } else {
      end = close + closeTag.length;
    }
    const body = src.slice(bodyStart, close);
    const obj = parseToolArgs(body);
    let call = obj && normalizeCall(obj);
    // <tool_call name="read_file">{"path": "a.js"}</tool_call>: the name
    // rides on the tag and the body is the bare args object.
    if (!call && attrName && obj) call = { name: attrName, args: obj };
    if (!call && attrName && !body.trim()) call = { name: attrName, args: {} };
    // Several call objects crammed into one block run as several calls.
    const multi = !call ? splitBlockCalls(body) : null;
    // The format small models actually emit (XML-style args, bare name(),
    // JSON in parens, kwargs). JSON-only parsing dropped these as errors
    // and left the reply empty even though the model had done the work.
    if (!call && !multi) call = parseXmlToolCall(body) || parseYamlToolCall(body);
    // A call whose args are incomplete (a truncated final value) must not
    // run as-is — a truncated write_file would write a broken file. Flag
    // it and let the turn loop ask the model to continue in smaller
    // pieces. A complete call runs even if the closing tag is missing
    // (the args are all there; only the tag is gone).
    const incomplete = call?.truncated === true;
    if (multi) {
      for (const c of multi) calls.push({ id: nextId(), ...c, textProtocol: true });
    } else if (call && !incomplete) {
      const { truncated: _t, ...clean } = call;
      calls.push({ id: nextId(), ...clean, textProtocol: true });
    } else if (call && incomplete) {
      truncated = true;
      errors.push(`truncated tool call: ${call.name}`);
    } else if (body.trim()) {
      // A JSON body cut off mid-value is a truncation, not a format
      // error: flag it so the turn asks for smaller pieces instead of
      // burning protocol retries on a call that was simply too long.
      if (looksTruncatedBody(body)) truncated = true;
      errors.push(body.trim().slice(0, 300));
    }
    i = end;
  }
  // A model sometimes hallucinates its own results; never show or trust them.
  visible = stripHallucinatedResults(visible);
  return { text: stripChannelFraming(visible).replace(/\n{3,}/g, '\n\n').trim(), calls: repairNames(calls), errors, truncated, ...(fabricatedResult ? { fabricatedResult } : {}) };
}

/** Escape a value for the name="" attribute. */
function attr(v) {
  return String(v ?? '').replace(/"/g, "'").slice(0, 100);
}

/** Format one tool result for a text-protocol model. */
export function formatToolResult(name, result) {
  return `<tool_result name="${attr(name)}">\n${String(result)}\n</tool_result>`;
}

/** Render a call as protocol text (for re-encoding native history). */
export function formatToolCall(name, args) {
  return `${TOOL_CALL_OPEN}${JSON.stringify({ name, args: args ?? {} })}${TOOL_CALL_CLOSE}`;
}

function safeJSON(s) {
  try {
    return JSON.parse(s || '{}');
  } catch {
    return {};
  }
}

/**
 * Convert any history (OpenAI tool_calls / role:"tool", Anthropic
 * tool_use / tool_result blocks, or text-protocol messages) into a plain
 * alternating user/assistant transcript of strings. Text-only providers
 * use this so a session that started on a native tool-calling model and
 * failed over to a text-only one keeps every tool exchange — Gemini used
 * to drop role:"tool" messages entirely, and Cohere/Horde only ever saw
 * the last user message.
 *
 * Returns { system, messages } — system is the joined system content.
 */
export function toTextTranscript(messages) {
  const system = [];
  const out = [];
  const push = (role, content) => {
    const text = String(content ?? '').trim();
    if (!text) return;
    const last = out[out.length - 1];
    // Merge same-role neighbours: several providers require strict
    // user/assistant alternation.
    if (last && last.role === role) last.content += `\n\n${text}`;
    else out.push({ role, content: text });
  };

  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'system') {
      if (typeof m.content === 'string') system.push(m.content);
      continue;
    }
    if (m.role === 'tool') {
      push('user', formatToolResult(m.name || 'tool', m.content));
      continue;
    }
    if (Array.isArray(m.content)) {
      // Anthropic-native blocks.
      const parts = [];
      for (const b of m.content) {
        if (typeof b === 'string') parts.push(b);
        else if (b?.type === 'text') parts.push(b.text);
        else if (b?.type === 'tool_use') parts.push(formatToolCall(b.name, b.input));
        else if (b?.type === 'tool_result') {
          const c = Array.isArray(b.content) ? b.content.map((x) => x?.text ?? '').join('\n') : b.content;
          parts.push(formatToolResult('tool', c));
        }
      }
      push(m.role === 'assistant' ? 'assistant' : 'user', parts.join('\n'));
      continue;
    }
    if (m.role === 'assistant') {
      const parts = [typeof m.content === 'string' ? m.content : ''];
      for (const c of m.tool_calls || []) {
        if (c?.function?.name) parts.push(formatToolCall(c.function.name, safeJSON(c.function.arguments)));
      }
      push('assistant', parts.join('\n'));
      continue;
    }
    push('user', typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''));
  }
  // Providers want the conversation to start with a user turn.
  while (out.length && out[0].role !== 'user') out.shift();
  return { system: system.join('\n\n'), messages: out };
}

/** Flatten a transcript into one prompt string (Horde / HF style). */
export function transcriptToPrompt({ system, messages }) {
  const lines = [];
  if (system) lines.push(system, '');
  for (const m of messages) lines.push(`### ${m.role === 'assistant' ? 'Assistant' : 'User'}:\n${m.content}\n`);
  lines.push('### Assistant:\n');
  return lines.join('\n');
}
