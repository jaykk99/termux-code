/**
 * Tool-argument validation and one-shot repair.
 *
 * The model is given a JSON schema per tool, and models routinely send
 * something close but not valid: a number as a string, `paths` as a single
 * string, `action` outside the enum, or `{}` when `path` was required. The
 * old code let each case fail inside the tool with a bespoke sentence, which
 * is how a turn ended after one bad call.
 *
 * This module is the single gate: normalise what can be normalised (numeric
 * strings, "true"/"false"), reject what cannot, and produce a repair
 * instruction containing the exact minimal valid call. The CLI sends that
 * instruction back to the model once before giving up on the call.
 */

import { TOOL_SCHEMA } from './tools.mjs';
import { normalizeReconAction, normalizeReconMode } from './recon.mjs';
import { suggestToolNames } from './tool-suggest.mjs';

/**
 * name -> schema, built lazily from the real tool list.
 *
 * Lazy on purpose: lib/tools.mjs imports this module, so a top-level map
 * would be built before TOOL_SCHEMA finished evaluating and come out empty.
 */
let byName = null;
export function toolsByName() {
  if (!byName) byName = new Map((TOOL_SCHEMA || []).map((t) => [t.name, t]));
  return byName;
}
export function toolSchema(name) {
  return toolsByName().get(name);
}

/** The JSON type a schema property asks for. */
function typeOf(schema) {
  return schema?.type || (schema?.enum ? 'string' : null);
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function show(v) {
  try {
    const s = JSON.stringify(v);
    if (s === undefined) return String(v);
    return s.length > 80 ? s.slice(0, 77) + '…' : s;
  } catch {
    return String(v);
  }
}

/** A minimal valid value for one property schema. */
export function exampleValue(schema = {}) {
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  switch (typeOf(schema)) {
    case 'string':
      return 'value';
    case 'number':
    case 'integer':
      return 1;
    case 'boolean':
      return true;
    case 'array':
      return [exampleValue(schema.items || { type: 'string' })].slice(0, Math.max(1, schema.minItems || 1));
    case 'object': {
      const out = {};
      for (const key of schema.required || []) out[key] = exampleValue(schema.properties?.[key] || {});
      return out;
    }
    default:
      return null;
  }
}

/** A minimal valid args object for a tool, for the repair instruction. */
export function minimalExample(name, schema = toolSchema(name)) {
  if (!schema) return {};
  const out = {};
  for (const key of schema.parameters?.required || []) {
    out[key] = exampleValue(schema.parameters.properties?.[key] || {});
  }
  return out;
}

/** `{"name":"read_file","args":{"path":"value"}}` */
export function exampleCall(name, schema) {
  return JSON.stringify({ name, args: minimalExample(name, schema) });
}

/**
 * Argument names models reach for when the schema's name is not the one
 * they remember from another agent (Claude Code's file_path, a generic
 * cmd, old_str from a diff tool). Mapped only when the canonical key is
 * absent and the alias is not itself a declared property, so a tool that
 * really has both names is never rewritten. Live 2026-12-12: Rocket's
 * order after pasting INVALID_ARGS errors back — a wrong-but-obvious
 * argument must be repaired by the CLI, not bounced to the model for a
 * round-trip that costs minutes on the free backends.
 */
const ARG_ALIASES = Object.freeze({
  path: ['file_path', 'filepath', 'filePath', 'filename', 'file_name', 'file'],
  command: ['cmd', 'shell_command', 'script'],
  old_string: ['old_str', 'old_text', 'oldText', 'search', 'find'],
  new_string: ['new_str', 'new_text', 'newText', 'replace', 'replacement'],
  content: ['contents', 'text_content', 'body_text', 'text'],
  query: ['q', 'search_query', 'keywords'],
  url: ['uri', 'link', 'href'],
  pattern: ['regex', 'search_pattern', 'glob_pattern', 'query'],
  prompt: ['task_prompt', 'instruction', 'instructions'],
  paths: ['files', 'file_paths', 'filepaths'],
  edits: ['changes', 'replacements'],
  items: ['todos', 'tasks', 'list'],
  patch: ['diff', 'patch_text'],
  action: ['operation', 'op', 'command_name'],
  subcommand: ['sub_command', 'git_command'],
  from: ['source', 'src', 'old_path'],
  to: ['destination', 'dest', 'new_path', 'target'],
  a: ['file_a', 'first'],
  b: ['file_b', 'second'],
});

/** Rename alias keys onto canonical ones the schema declares. */
function applyArgAliases(args, props) {
  let out = args;
  for (const [canonical, aliases] of Object.entries(ARG_ALIASES)) {
    if (!(canonical in props) || out[canonical] !== undefined) continue;
    const hit = aliases.find((a) => !(a in props) && out[a] !== undefined);
    if (hit) {
      if (out === args) out = { ...args };
      out[canonical] = out[hit];
      delete out[hit];
    }
  }
  return out;
}

const PROXY_ACTION_ALIASES = Object.freeze({
  show: 'list', ls: 'list', get: 'list',
  set: 'use', switch: 'use', select: 'use', activate: 'use',
  delete: 'remove', del: 'remove', unset: 'clear', reset: 'clear', disable: 'off', enable: 'on', always: 'require',
  check: 'test', ping: 'test', verify: 'test',
});

/**
 * Map a tool's alias arguments onto their canonical form before the
 * schema checks run. Only a named action that maps is rewritten; a
 * missing action still fails the required check, and an unknown action
 * still fails the enum check below (with a did-you-mean when one is
 * close). Single source of truth stays in the tool: recon's alias
 * table lives in lib/recon.mjs. The same treatment applies to the scan
 * mode: a model invents scan-type modes ("cc_dump_to_crypto"), so an
 * unknown mode coerces to passive, the safe default, and the original
 * is stashed in _mode_coerced_from so runReconTool can tell the model
 * what happened instead of silently dropping it.
 */
export function normalizeToolArgs(name, args) {
  if (!isPlainObject(args)) return args;
  if (name === 'proxy' && typeof args.action === 'string') {
    const key = args.action.trim().toLowerCase();
    const canonical = PROXY_ACTION_ALIASES[key] || key;
    if (canonical !== args.action) return { ...args, action: canonical };
    return args;
  }
  if (name === 'session_command' && typeof args.command === 'string') {
    // Models copy the slash form they saw in the docs: "/context".
    const canonical = args.command.trim().replace(/^\//, '').toLowerCase();
    if (canonical !== args.command) return { ...args, command: canonical };
    return args;
  }
  if (name !== 'recon_anything') return args;
  let out = args;
  if (typeof args?.action === 'string' && args.action.trim()) {
    const canonical = normalizeReconAction(args);
    if (canonical && canonical !== args.action) out = { ...out, action: canonical };
  }
  if (args?.mode !== undefined && args?.mode !== null) {
    const { mode, coercedFrom } = normalizeReconMode(args);
    if (coercedFrom) out = { ...out, mode, _mode_coerced_from: coercedFrom };
    else if (mode !== args.mode) out = { ...out, mode };
  }
  return out;
}

/**
 * Validate and normalise `args` for `name`.
 *
 * @returns {{ok:boolean, errors:string[], value:object, example:object,
 *            instruction:string|null}}
 */
export function validateToolArgs(name, args, schema = toolSchema(name)) {
  if (!schema) {
    const suggestions = suggestToolNames(name, [...toolsByName().keys()]);
    const instruction =
      `UNKNOWN_TOOL: ${name} is not a tool in this session. Nothing ran. ` +
      (suggestions.length
        ? `Did you mean: ${suggestions.join(', ')}? Send the call again with that exact name.`
        : 'Pick one of the available tool names (read_file, write_file, edit_file, bash, grep, glob) and send the call again; do not invent a tool.');
    return { ok: false, errors: [`unknown tool ${name}`], value: {}, example: {}, instruction };
  }
  if (!isPlainObject(args)) {
    // Positional arguments: an array (read_file("a.js") parsed to
    // ["a.js"]) or one bare value maps onto the required arguments in
    // schema order, then the optional ones. Unambiguous, so repaired
    // here instead of bounced as "must be a JSON object".
    const positional = Array.isArray(args) ? args
      : (typeof args === 'string' && args.trim() && !args.trim().startsWith('{')) ? [args]
      : null;
    if (positional) {
      const params = schema.parameters || {};
      const props = Object.keys(params.properties || {});
      const order = [...(params.required || []), ...props.filter((k) => !(params.required || []).includes(k))];
      if (order.length) {
        const mapped = {};
        positional.forEach((v, idx) => { if (order[idx]) mapped[order[idx]] = v; });
        args = mapped;
      }
    }
  }
  if (!isPlainObject(args)) {
    // Models sometimes send the whole argument object as a JSON string.
    if (typeof args === 'string' && args.trim()) {
      try {
        const parsed = JSON.parse(args);
        if (isPlainObject(parsed)) args = parsed;
      } catch { /* fall through to the shape error below */ }
    }
    if (!isPlainObject(args)) {
      return invalid(name, schema, [`the arguments must be a JSON object`]);
    }
  }
  // Tool-specific normalisation before any check: the recon tool accepts
  // alias actions ("scan" for start_scan) that the schema enum does not
  // list, so they are mapped to their canonical action here — otherwise
  // the enum check below rejects them before the tool ever sees them
  // (live 2026-12-10: INVALID_ARGS on a "scan" call, while the tool's
  // own alias mapping sat unused behind validation).
  args = normalizeToolArgs(name, args);
  const params = schema.parameters || {};
  const props = params.properties || {};
  // Obvious argument-name aliases (file_path for path, cmd for command)
  // rename onto the canonical key instead of failing the required check.
  args = applyArgAliases(args, props);
  const value = { ...args };
  const errors = [];

  for (const key of params.required || []) {
    const v = args[key];
    // An empty string is present, not missing: write_file content "" and
    // edit_file new_string "" are legitimate calls, and every tool guards
    // its own useless empties (a blank path, command or query) with a
    // message naming what to send. Rejecting "" here made creating an
    // empty file or deleting text impossible.
    if (v === undefined || v === null) {
      const unknownKeys = Object.keys(args).filter((k) => !(k in props));
      const near = unknownKeys.length ? suggestToolNames(key, unknownKeys, 1)[0] : undefined;
      errors.push(
        `${key} is required (${describeType(props[key])})` +
        (near ? ` — you sent ${JSON.stringify(near)}; the argument is called ${JSON.stringify(key)}` : ''),
      );
    }
  }

  for (const [key, prop] of Object.entries(props)) {
    if (!(key in args)) continue;
    const raw = args[key];
    if (raw === undefined || raw === null) continue;
    const checked = checkValue(raw, prop, key, errors);
    if (checked.ok) value[key] = checked.value;
  }

  if (errors.length) return invalid(name, schema, errors);
  return { ok: true, errors: [], value, example: minimalExample(name, schema), instruction: null };
}

/** Enum comparison key: case and separators never change the meaning. */
function enumKey(v) {
  return String(v).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Enum value aliases: unambiguous synonyms, applied only when the
 *  target value is actually in the enum being checked. */
const ENUM_ALIASES = {
  complete: 'done', finish: 'done', finished: 'done', markdone: 'done',
  list: 'read', show: 'read', view: 'read',
};

/**
 * Recursive type check with the coercions models need. The rule (Rocket,
 * 2026-12-12): a value whose meaning is unambiguous is repaired here,
 * never bounced back as INVALID_ARGS — each bounce costs a full model
 * round-trip on the free backends, which is minutes. Only a value that
 * cannot be read as the declared type at all still errors, and that
 * error carries the exact shape to resend.
 */
function checkValue(raw, prop, path, errors) {
  let value = raw;
  const expected = typeOf(prop);
  if (expected === 'string') {
    // A number or boolean where text belongs ("path": 7, "content": 42)
    // has exactly one reading.
    if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
    else if (typeof value === 'boolean') value = String(value);
    // Structured content is JSON the model wants written as JSON.
    else if (path === 'content' && value && typeof value === 'object') {
      value = JSON.stringify(value, null, 2) + '\n';
    }
    // An argv array where a command line belongs joins with spaces.
    else if ((path === 'command' || path === 'prompt' || path === 'query') &&
             Array.isArray(value) && value.every((v) => typeof v === 'string')) {
      value = value.join(' ');
    }
    if (typeof value !== 'string') {
      errors.push(`${path} must be a string, got ${show(raw)}`);
      return { ok: false };
    }
  } else if (expected === 'number' || expected === 'integer') {
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) value = Number(value);
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${path} must be a number, got ${show(raw)}`);
      return { ok: false };
    }
    // start_line 2.5, limit 7.9: the whole part is what the model meant.
    if (expected === 'integer' && !Number.isInteger(value)) value = Math.trunc(value);
    // Out-of-range clamps to the bound instead of failing: start_line 0
    // is line 1, a limit past the cap is the cap.
    if (typeof prop.minimum === 'number' && value < prop.minimum) value = prop.minimum;
    if (typeof prop.maximum === 'number' && value > prop.maximum) value = prop.maximum;
  } else if (expected === 'boolean') {
    if (typeof value === 'string') {
      const word = value.trim().toLowerCase();
      if (['true', 'yes', '1'].includes(word)) value = true;
      else if (['false', 'no', '0'].includes(word)) value = false;
    } else if (value === 1 || value === 0) {
      value = value === 1;
    }
    if (typeof value !== 'boolean') {
      errors.push(`${path} must be true or false, got ${show(raw)}`);
      return { ok: false };
    }
  } else if (expected === 'array') {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) value = parsed;
      } catch {
        /* a plain string is one item, wrapped below */
      }
    }
    // One item sent bare (paths: "a.mjs", edits: {...}) is a one-item list.
    if (!Array.isArray(value)) value = [value];
    if (typeof prop.minItems === 'number' && value.length < prop.minItems) {
      errors.push(`${path} needs at least ${prop.minItems} item(s), got ${value.length}`);
      return { ok: false };
    }
    // Past the cap, keep the first items: read_files with 9 paths reads
    // the first 8 and the model asks for the rest, instead of nothing
    // running at all.
    if (typeof prop.maxItems === 'number' && value.length > prop.maxItems) {
      value = value.slice(0, prop.maxItems);
    }
    if (prop.items) {
      const items = [];
      let ok = true;
      for (let i = 0; i < value.length; i++) {
        const checked = checkValue(value[i], prop.items, `${path}[${i}]`, errors);
        if (checked.ok) items.push(checked.value);
        else ok = false;
      }
      if (!ok) return { ok: false };
      value = items;
    }
  } else if (expected === 'object') {
    if (typeof value === 'string' && value.trim()) {
      try {
        const parsed = JSON.parse(value);
        if (isPlainObject(parsed)) value = parsed;
      } catch { /* fall through to the type error below */ }
    }
    if (!isPlainObject(value)) {
      errors.push(`${path} must be an object, got ${show(raw)}`);
      return { ok: false };
    }
    // Recurse into declared properties (multi_edit edit items) so the
    // same coercions and required checks apply one level down. An open
    // schema (todo items, headers) declares no properties and is left
    // exactly as sent.
    const subProps = prop.properties || {};
    if (Object.keys(subProps).length) {
      value = applyArgAliases(value, subProps);
      const out = { ...value };
      let ok = true;
      for (const key of prop.required || []) {
        if (value[key] === undefined || value[key] === null) {
          errors.push(`${path}.${key} is required (${describeType(subProps[key])})`);
          ok = false;
        }
      }
      for (const [key, sub] of Object.entries(subProps)) {
        if (!(key in value) || value[key] === undefined || value[key] === null) continue;
        const checked = checkValue(value[key], sub, `${path}.${key}`, errors);
        if (checked.ok) out[key] = checked.value;
        else ok = false;
      }
      if (!ok) return { ok: false };
      value = out;
    }
  }

  if (Array.isArray(prop.enum) && prop.enum.length) {
    if (!prop.enum.includes(value)) {
      // "READ", "send-sms", "In Progress": same value, other spelling.
      const spelled = typeof value === 'string'
        ? prop.enum.find((e) => typeof e === 'string' && enumKey(e) === enumKey(value))
          // Same action, other word (live 2026-12-16: todo action
          // "complete" burned a correction round-trip; it plainly
          // means "done" when the enum has one).
          ?? prop.enum.find((e) => e === ENUM_ALIASES[enumKey(value)])
        : undefined;
      if (spelled !== undefined) {
        value = spelled;
      } else {
        const suggestion = typeof value === 'string' ? suggestToolNames(value, prop.enum, 1)[0] : undefined;
        errors.push(
          `${path} must be one of ${prop.enum.map((e) => JSON.stringify(e)).join(', ')}, got ${show(raw)}` +
          (suggestion ? ` — did you mean ${JSON.stringify(suggestion)}?` : ''),
        );
        return { ok: false };
      }
    }
  }
  return { ok: true, value };
}

function describeType(prop = {}) {
  if (Array.isArray(prop.enum) && prop.enum.length) return prop.enum.map((e) => JSON.stringify(e)).join(' | ');
  return typeOf(prop) || 'any';
}

function invalid(name, schema, errors) {
  const example = minimalExample(name, schema);
  const instruction =
    `INVALID_ARGS: ${name}: ${errors.join('; ')}. Nothing ran. ` +
    `Send the call again with exactly this shape: ${JSON.stringify({ name, args: example })}. ` +
    'One corrected call only; do not explain the error.';
  return { ok: false, errors, value: {}, example, instruction };
}

/**
 * True when JSON text stops mid-value: an unclosed string or an unclosed
 * brace/bracket. Used only to word the repair note — a truncated write must
 * never be executed as if it were complete.
 */
export function looksTruncatedJson(text) {
  const s = String(text ?? '');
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
 * Validate a whole tool call as the loop received it. Handles the two shapes
 * a model produces for unusable JSON: a marker from the parser, and plain
 * wrong arguments.
 *
 * @param {{name:string, args:object}} call
 */
export function validateCall(call, extraSchemas = []) {
  const name = String(call?.name ?? '');
  const args = call?.args;
  // MCP tool schemas are dynamic, so they are passed in by the turn loop.
  // Composio/gateway tools have no local schema and keep their own contract.
  const extra = (extraSchemas || []).find((t) => t?.name === name);
  const schema = toolSchema(name) || (extra ? { name, parameters: extra.parameters || extra.input_schema || {} } : null);
  // A parser failure is never valid, even when the tool has no local schema.
  if (isPlainObject(args) && typeof args._invalidJson === 'string') {
    const truncated = looksTruncatedJson(args._invalidJson);
    const example = minimalExample(name, schema);
    const instruction =
      `INVALID_ARGS: ${name}: the arguments were not valid JSON${truncated ? ' (they stop mid-value, so the call was cut off)' : ''}. Nothing ran. ` +
      `Send one call with complete JSON, shaped like ${JSON.stringify({ name, args: example })}. ` +
      (truncated && name === 'write_file' ? 'For a large file, write it in parts: create it with the first half, then append the rest with edit_file.' : 'Do not wrap the JSON in prose.');
    return { ok: false, errors: ['invalid JSON'], value: {}, example, instruction };
  }
  if (!schema) return { ok: true, errors: [], value: args, example: {}, instruction: null };
  return validateToolArgs(name, args, schema);
}
