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
    const instruction = `UNKNOWN_TOOL: ${name} is not a tool in this session. Nothing ran. Pick one of the available tool names and send the call again; do not invent a tool.`;
    return { ok: false, errors: [`unknown tool ${name}`], value: {}, example: {}, instruction };
  }
  if (!isPlainObject(args)) {
    return invalid(name, schema, [`the arguments must be a JSON object`]);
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
  const value = { ...args };
  const errors = [];

  for (const key of params.required || []) {
    const v = args[key];
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
      errors.push(`${key} is required (${describeType(props[key])})`);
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

/** Recursive type check with the mild coercions models need. */
function checkValue(raw, prop, path, errors) {
  let value = raw;
  const expected = typeOf(prop);
  if (expected === 'string') {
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
    if (expected === 'integer' && !Number.isInteger(value)) {
      errors.push(`${path} must be a whole number, got ${show(raw)}`);
      return { ok: false };
    }
    if (typeof prop.minimum === 'number' && value < prop.minimum) {
      errors.push(`${path} must be at least ${prop.minimum}, got ${value}`);
      return { ok: false };
    }
    if (typeof prop.maximum === 'number' && value > prop.maximum) {
      errors.push(`${path} must be at most ${prop.maximum}, got ${value}`);
      return { ok: false };
    }
  } else if (expected === 'boolean') {
    // Strict on purpose: a tool that reads "literal" must not be silently
    // turned into a truthy string. The repair note shows the model what to send.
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
        /* fall through to the type error below */
      }
    }
    if (!Array.isArray(value)) {
      errors.push(`${path} must be an array, got ${show(raw)}`);
      return { ok: false };
    }
    if (typeof prop.minItems === 'number' && value.length < prop.minItems) {
      errors.push(`${path} needs at least ${prop.minItems} item(s), got ${value.length}`);
      return { ok: false };
    }
    if (typeof prop.maxItems === 'number' && value.length > prop.maxItems) {
      errors.push(`${path} takes at most ${prop.maxItems} item(s), got ${value.length}`);
      return { ok: false };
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
    if (!isPlainObject(value)) {
      errors.push(`${path} must be an object, got ${show(raw)}`);
      return { ok: false };
    }
  }

  if (Array.isArray(prop.enum) && prop.enum.length) {
    if (!prop.enum.includes(value)) {
      const suggestion = typeof value === 'string' ? suggestToolNames(value, prop.enum, 1)[0] : undefined;
      errors.push(
        `${path} must be one of ${prop.enum.map((e) => JSON.stringify(e)).join(', ')}, got ${show(raw)}` +
        (suggestion ? ` — did you mean ${JSON.stringify(suggestion)}?` : ''),
      );
      return { ok: false };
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
