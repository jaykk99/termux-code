/**
 * Tool-call validity: taxonomy, repair, feedback, subsets, route rates.
 *
 * Free/small models send broken tool calls in a handful of recurring
 * ways. Each way gets a name (the taxonomy), a local repair when the
 * meaning is unambiguous, and a one-shot feedback message with the
 * exact diff when it is not — never a bare "invalid" that costs a
 * guessing round trip, and never a guessed execution.
 *
 * Taxonomy (classifyToolCall / repairCall / repairReply):
 *   valid            call was already executable
 *   invalid-json     near-JSON dialect slips (quotes, commas, equals,
 *                    semicolons, unquoted values, JS literals) — salvaged
 *   wrong-tool-name  typo/synonym/shell-command name with one reading
 *   unknown-tool     invented name, no unambiguous reading — rejected
 *   missing-args     required arg absent; filled only when implied by
 *                    the present args or a schema default, else rejected
 *   extra-args       unknown keys dropped (bash {sudo:true} never lands)
 *   type-error       coercible type slips ("5", "30s", "on", "a,b" list)
 *   truncated        cut off mid-value — NEVER executed partial; the
 *                    feedback asks for a continuation / smaller chunks
 *   prose-json       call object buried in prose with intent cues
 *   multiple-calls   several calls, some broken: keep valid, drop rest
 *   invented-path    path that does not exist; read repaired only on a
 *                    unique strong match, writes never redirected
 *
 * This module executes nothing. It returns repaired calls for the
 * caller to run through the usual permission/safety gates under
 * their real names, plus the classification for route-health stats.
 */

import { TOOL_SCHEMA } from './tools.mjs';
import {
  normalizeToolDefs, parseTextToolCalls, parseToolArgs, repairToolName, describeTools, intendedToolName,
} from './text-tools.mjs';
import {
  exampleCall, looksTruncatedJson, minimalExample, repairWriteCall, toolSchema, validateCall,
} from './tool-schema.mjs';
import { shellCommandForToolCall, suggestToolNames, editDistance } from './tool-suggest.mjs';
import { salvageToolJson, truncationKind } from './first-attempt.mjs';
import { compactToolSchema } from './efficiency.mjs';

export const TOOL_CALL_CLASSES = Object.freeze([
  'valid', 'invalid-json', 'wrong-tool-name', 'unknown-tool', 'missing-args',
  'extra-args', 'type-error', 'truncated', 'prose-json', 'multiple-calls',
  'invented-path', 'no-call', 'fabricated-result', 'out-of-scope',
]);

const WRITE_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch']);
const READ_PATH_TOOLS = new Set(['read_file', 'read_range', 'outline', 'file_info', 'read_image', 'list_dir', 'grep', 'glob']);
const EXISTING_FILE_TOOLS = new Set(['edit_file', 'multi_edit', 'delete_file']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Clip a value for a diff line; long content is sized, never echoed. */
function showValue(v) {
  if (typeof v === 'string' && v.length > 80) return `<${v.length} chars>`;
  try {
    const s = JSON.stringify(v);
    if (s === undefined) return String(v);
    return s.length > 100 ? `<${s.length} chars>` : s;
  } catch {
    return String(v);
  }
}

/** Exact diff lines between the call as sent and the call as repaired. */
export function diffCalls(before, after) {
  const lines = [];
  if (!before || !after) return lines;
  if (before.name !== after.name) lines.push(`- name: ${showValue(before.name)} -> ${showValue(after.name)}`);
  const a = isPlainObject(before.args) ? before.args : {};
  const b = isPlainObject(after.args) ? after.args : {};
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (!(key in b)) lines.push(`- args.${key}: ${showValue(a[key])} -> removed`);
    else if (!(key in a)) lines.push(`- args.${key}: missing -> ${showValue(b[key])}`);
    else if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
      lines.push(`- args.${key}: ${showValue(a[key])} -> ${showValue(b[key])}`);
    }
  }
  return lines;
}

/**
 * One-shot validation feedback: what was wrong, the exact diff, and
 * the one corrected shape to resend. This replaces the generic
 * INVALID_ARGS bounce for callers that adopt repairCall; the model
 * fixes named fields instead of guessing against a schema dump.
 */
export function formatValidationFeedback({
  original = null, repaired = null, ok = false, errors = [], repairs = [],
  primaryClass = 'invalid-json', suggestions = [], truncated = false, validTools = [],
} = {}) {
  const validLine = Array.isArray(validTools) && validTools.length
    ? ` Valid tool names: ${validTools.join(', ')}.` : '';
  const lines = [];
  if (ok) {
    lines.push(`Repaired locally (${primaryClass}); no resend needed:`);
    lines.push(...diffCalls(original, repaired));
    if (!diffCalls(original, repaired).length && repairs.length) {
      lines.push(...repairs.map((r) => `- ${r}`));
    }
    return lines.join('\n');
  }
  lines.push(`TOOL_CALL_REJECTED (${primaryClass}): Nothing ran. Fix exactly this and resend ONE call.${validLine} Send one call with complete JSON:`);
  for (const e of errors) lines.push(`- ${e}`);
  if (suggestions.length) lines.push(`- Did you mean: ${suggestions.join(', ')}? Use that exact name.`);
  if (truncated) {
    lines.push('- The call was cut off mid-value; the partial content was NOT written.');
    lines.push('- Resend in smaller pieces: write_file the first chunk (at most ~2000 characters), then append_file each next chunk until complete. Do not resend the whole thing and do not shrink it to a stub.');
  }
  if (primaryClass === 'fabricated-result') {
    lines.push('- You wrote a tool result / claimed a tool ran, but no tool call was made; nothing ran. Never write <tool_result> yourself.');
    lines.push('- Send ONE real <tool_call>{"name":"bash","args":{"command":"..."}}</tool_call> (the tool the task asked for), then stop and wait for the real result.');
  }
  if (primaryClass === 'out-of-scope') {
    lines.push('- That tool is outside the exact scope asked for this turn; it was dropped and did not run. Send only the asked tool call.');
  }
  const name = repaired?.name || original?.name;
  if (name && toolSchema(name)) {
    lines.push(`- Exact schema: ${JSON.stringify(toolSchema(name).parameters || {})}`);
    lines.push(`- Exact shape: ${exampleCall(name)}`);
    lines.push('- Change only the named field(s); keep values that were already right. Do not explain the error.');
  }
  return lines.join('\n');
}

/* ---------------- invented paths ---------------- */

function stemOf(base) {
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * Strong matches for a path that does not exist, against a caller-
 * supplied complete list of existing workspace-relative paths.
 * repair is set only when exactly one strong match exists (same
 * basename elsewhere, same stem in the asked folder, case-only
 * difference, one-letter typo in the asked folder) — the same rule
 * lib/path-suggest.mjs applies with a live walk; this is the pure
 * form for callers that already hold the file list.
 */
export function suggestExistingPath(asked, existingPaths = []) {
  const want = String(asked ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const pool = [...existingPaths].map((p) => String(p).replace(/\\/g, '/').replace(/^\.\//, ''));
  if (!want || pool.includes(want)) return { repair: null, candidates: [], exists: pool.includes(want) };
  const parent = want.includes('/') ? want.slice(0, want.lastIndexOf('/')) : '';
  const base = want.split('/').pop();
  const strong = new Set();
  for (const candidate of pool) {
    const candParent = candidate.includes('/') ? candidate.slice(0, candidate.lastIndexOf('/')) : '';
    const candBase = candidate.split('/').pop();
    if (candidate.toLowerCase() === want.toLowerCase()) strong.add(candidate);
    else if (candBase.toLowerCase() === base.toLowerCase()) strong.add(candidate);
    else if (candParent === parent && stemOf(candBase).toLowerCase() === stemOf(base).toLowerCase()) strong.add(candidate);
    else if (candParent === parent && base.length >= 5 && editDistance(candBase.toLowerCase(), base.toLowerCase()) <= 1) strong.add(candidate);
  }
  const candidates = [...strong].sort();
  return { repair: candidates.length === 1 ? candidates[0] : null, candidates, exists: false };
}

/* ---------------- single-call repair ---------------- */

function primaryClass(classes, ok) {
  const order = ['fabricated-result', 'out-of-scope', 'truncated', 'invalid-json', 'unknown-tool', 'wrong-tool-name',
    'invented-path', 'missing-args', 'type-error', 'extra-args', 'prose-json', 'multiple-calls', 'no-call'];
  for (const c of order) if (classes.includes(c)) return c;
  return ok ? 'valid' : 'invalid-json';
}

function classesFromRepairs(repairs, dropped) {
  const classes = new Set();
  if (dropped?.length) classes.add('extra-args');
  for (const r of repairs || []) {
    if (/missing ->/.test(r)) classes.add('missing-args');
    else if (/unknown argument/.test(r)) classes.add('extra-args');
    else if (/renamed from an alias/.test(r)) classes.add('missing-args');
    else if (/JSON string|near-JSON|null ->/.test(r)) classes.add('invalid-json');
    else classes.add('type-error');
  }
  return classes;
}

/**
 * Repair one call {name, args}. Options:
 *   knownTools      session tool defs (default TOOL_SCHEMA); pass the
 *                   full session list incl. MCP/Composio so their
 *                   names are not rejected as invented
 *   extraSchemas    dynamic schemas for validateCall
 *   existingPaths   complete workspace file list; enables invented-
 *                   path repair (reads) / suggestion (existing-file
 *                   writes). Omit to skip path checking entirely.
 *   allowUnknownTools  pass schema-less names through (validateCall
 *                   behaviour) instead of rejecting them
 * Returns {ok, call, original, class, classes, repairs, dropped,
 *          errors, suggestions, feedback}.
 */
export function repairCall(call, {
  knownTools = TOOL_SCHEMA, extraSchemas = [], existingPaths = null, allowUnknownTools = false,
} = {}) {
  const original = { name: String(call?.name ?? ''), args: call?.args };
  const classes = new Set();
  const repairs = [];
  let name = original.name.trim();
  let args = original.args;

  // Parser marker for unusable JSON arguments.
  if (isPlainObject(args) && typeof args._invalidJson === 'string') {
    const raw = args._invalidJson;
    const kind = truncationKind(raw);
    // One more salvage attempt with the tool name known (write tools
    // never get a balanced-tail guess). In-string truncation is
    // partial content: never salvaged, whatever the tool.
    const salvaged = kind !== 'in-string' ? salvageToolJson(raw, { toolName: name }) : null;
    if (isPlainObject(salvaged) && !Array.isArray(salvaged)) {
      args = salvaged;
      classes.add('invalid-json');
      repairs.push('args: near-JSON -> object');
    } else {
      const truncated = kind !== null || looksTruncatedJson(raw);
      classes.add(truncated ? 'truncated' : 'invalid-json');
      const errors = [`the arguments were not valid JSON${truncated ? ' (cut off mid-value)' : ''}`];
      return {
        ok: false, call: { name, args: {} }, original,
        class: primaryClass([...classes], false), classes: [...classes],
        repairs, dropped: [], errors, suggestions: [],
        feedback: formatValidationFeedback({
          original, repaired: { name, args: minimalExample(name) }, ok: false,
          errors, primaryClass: primaryClass([...classes], false), truncated,
        }),
      };
    }
  }

  // Name: exact / separator / alias / unique-typo / shell command.
  const knownNames = normalizeToolDefs(knownTools).map((t) => t.name);
  const extraNames = (extraSchemas || []).map((t) => t?.name).filter(Boolean);
  const allNames = [...new Set([...knownNames, ...extraNames])];
  if (name && !allNames.includes(name)) {
    const fixed = repairToolName(name, knownTools);
    if (fixed) {
      repairs.push(`name: ${showValue(name)} -> ${showValue(fixed)}`);
      classes.add('wrong-tool-name');
      name = fixed;
    } else {
      const shell = shellCommandForToolCall(name, args);
      if (shell && allNames.includes('bash')) {
        repairs.push(`name: ${showValue(name)} -> "bash" (shell command)`);
        classes.add('wrong-tool-name');
        name = 'bash';
        args = { command: shell };
      } else if (!allowUnknownTools) {
        const suggestions = suggestToolNames(name, allNames);
        classes.add('unknown-tool');
        const errors = [`${showValue(name)} is not a tool in this session`];
        return {
          ok: false, call: { name, args: isPlainObject(args) ? args : {} }, original,
          class: 'unknown-tool', classes: [...classes], repairs, dropped: [],
          errors, suggestions,
          feedback: formatValidationFeedback({
            original, ok: false, errors, suggestions, primaryClass: 'unknown-tool',
          }),
        };
      }
    }
  }

  // Whole-call write conversions (edit carrying content, etc.).
  const converted = repairWriteCall({ name, args });
  if (converted) {
    repairs.push(`name: ${showValue(name)} -> ${showValue(converted.name)} (arguments match that tool)`);
    classes.add('wrong-tool-name');
    name = converted.name;
    args = converted.args;
  }

  const verdict = validateCall({ name, args }, extraSchemas);
  repairs.push(...(verdict.repairs || []));
  for (const c of classesFromRepairs(verdict.repairs, verdict.dropped)) classes.add(c);
  if (!verdict.ok) {
    if ((verdict.errors || []).some((e) => /is required/.test(e))) classes.add('missing-args');
    else if (!classes.size) classes.add('type-error');
    if (verdict.truncated) classes.add('truncated');
    const cls = primaryClass([...classes], false);
    return {
      ok: false, call: { name, args: isPlainObject(args) ? args : {} }, original,
      class: cls, classes: [...classes], repairs, dropped: verdict.dropped || [],
      errors: verdict.errors || [], suggestions: [],
      feedback: formatValidationFeedback({
        original, repaired: { name, args: verdict.example || minimalExample(name) },
        ok: false, errors: verdict.errors || [], primaryClass: cls,
        truncated: Boolean(verdict.truncated),
      }),
    };
  }

  let value = verdict.value;

  // Invented paths, only against a caller-asserted complete list.
  if (existingPaths && isPlainObject(value)) {
    const checkPath = (asked) => suggestExistingPath(asked, existingPaths);
    if (READ_PATH_TOOLS.has(name) && typeof value.path === 'string' && value.path !== '.') {
      const { repair, candidates, exists } = checkPath(value.path);
      if (!exists && repair) {
        repairs.push(`args.path: ${showValue(value.path)} -> ${showValue(repair)} (only existing match)`);
        classes.add('invented-path');
        value = { ...value, path: repair };
      } else if (!exists && candidates.length > 1) {
        classes.add('invented-path');
        const errors = [`path ${showValue(value.path)} does not exist; closest real paths: ${candidates.join(', ')}`];
        return {
          ok: false, call: { name, args: value }, original, class: 'invented-path',
          classes: [...classes], repairs, dropped: verdict.dropped || [], errors,
          suggestions: candidates,
          feedback: formatValidationFeedback({ original, ok: false, errors, primaryClass: 'invented-path' }),
        };
      }
    }
    if (name === 'read_files' && Array.isArray(value.paths)) {
      const fixedPaths = [];
      for (const p of value.paths) {
        const { repair, exists } = typeof p === 'string' ? checkPath(p) : { repair: null, exists: true };
        if (!exists && repair) {
          repairs.push(`args.paths: ${showValue(p)} -> ${showValue(repair)} (only existing match)`);
          classes.add('invented-path');
          fixedPaths.push(repair);
        } else fixedPaths.push(p);
      }
      value = { ...value, paths: fixedPaths };
    }
    // Existing-file writes are never redirected to a guessed path:
    // suggest the one strong match and let the model confirm. A
    // write_file to a new path is normal and untouched.
    if (EXISTING_FILE_TOOLS.has(name) && typeof value.path === 'string') {
      const { repair, candidates, exists } = checkPath(value.path);
      if (!exists && (repair || candidates.length)) {
        classes.add('invented-path');
        const errors = [`path ${showValue(value.path)} does not exist${repair ? `; did you mean ${showValue(repair)}?` : `; closest real paths: ${candidates.join(', ')}`}`];
        return {
          ok: false, call: { name, args: value }, original, class: 'invented-path',
          classes: [...classes], repairs, dropped: verdict.dropped || [], errors,
          suggestions: candidates,
          feedback: formatValidationFeedback({ original, ok: false, errors, primaryClass: 'invented-path' }),
        };
      }
    }
  }

  const repaired = { name, args: value };
  const cls = classes.size ? primaryClass([...classes], true) : 'valid';
  return {
    ok: true, call: repaired, original, class: cls,
    classes: classes.size ? [...classes] : ['valid'],
    repairs, dropped: verdict.dropped || [], errors: [], suggestions: [],
    feedback: repairs.length
      ? formatValidationFeedback({ original, repaired, ok: true, repairs, primaryClass: cls })
      : null,
  };
}

/* ---------------- prose + JSON extraction ---------------- */

const EXAMPLE_CUE = /\b(example|e\.g\.|for instance|like this|would look|such as|sample)\b/i;
const INTENT_CUE = /\b(i'?ll|i will|let me|now|calling|call|running|run|reading|read|writing|write|checking|check|here is|here'?s|next)\b/i;

function balancedObjectAt(src, start) {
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
 * Call objects buried in prose, extracted ONLY with intent cues.
 *
 * parseTextToolCalls deliberately never runs a prose-surrounded
 * object: an example in an explanation must not execute. This is the
 * dead-end recovery form for a turn that expected a call: the prose
 * must signal intent ("I'll read that now:"), must not signal an
 * example, must not be fenced, the name must repair to a real tool,
 * and the object must end the reply (short trailing punctuation
 * aside). Anything weaker stays text and gets protocol feedback.
 */
export function extractProseToolCalls(text, { knownTools = TOOL_SCHEMA } = {}) {
  const src = String(text ?? '').replace(/[\u200b-\u200d\ufeff]/g, '');
  if (src.includes('```')) return [];
  const calls = [];
  for (let i = 0; i < src.length && calls.length < 4;) {
    const at = src.indexOf('{', i);
    if (at === -1) break;
    const body = balancedObjectAt(src, at);
    if (body === null) break;
    i = at + body.length;
    const before = src.slice(0, at);
    const after = src.slice(at + body.length).trim();
    if (exampleCued504(before)) continue; // audit504 object-span cue
    if (referenceCued503(before)) continue; // audit502/503 own object only
    if (!INTENT_CUE.test(before) && !/:\s*$/.test(before)) continue;
    if (after.length > 40) continue;
    const obj = parseToolArgs(body);
    if (!obj) continue;
    const rawName = obj.name ?? obj.tool ?? obj.tool_name;
    if (typeof rawName !== 'string') continue;
    const name = repairToolName(rawName, knownTools);
    if (!name) continue;
    let args = obj.args ?? obj.arguments ?? obj.parameters ?? obj.input ?? {};
    if (typeof args === 'string') args = parseToolArgs(args) ?? args;
    calls.push({ name, args, prose: true });
  }
  return calls;
}


/**
 * Audit 501 exact scope: when the turn's exact tool scope is
 * known (exactTools/allowedTools/scopedTools list, or an
 * allowedTool predicate), a call outside it — extra write_file
 * beside the asked bash — is flagged/dropped out-of-scope,
 * never executed beside the asked call. No scope known = no
 * scope judgement (normal turns keep every tool).
 */
export function exactScopeOf(opts = {}) {
  const list = opts.exactTools ?? opts.allowedTools ?? opts.scopedTools ?? null;
  if (Array.isArray(list) && list.length) {
    const set = new Set(list.map(String));
    return (name) => set.has(String(name));
  }
  const fn = typeof list === 'function' ? list
    : typeof opts.allowedTool === 'function' ? opts.allowedTool : null;
  if (fn) {
    return (name) => {
      try { return Boolean(fn(name)); } catch { /* predicate shape */ }
      try { return Boolean(fn({ name })); } catch { return false; }
    };
  }
  return null;
}

/**
 * Audit 502 exact count: exactCount/maxCalls/exactOne beside
 * exactTools — two bash calls on an exact-one ask is invalid,
 * the extra is dropped out-of-scope, never executed beside
 * the asked call. No count known = no count judgement.
 */
export function exactCallLimit(opts = {}) {
  const raw = opts.exactCount ?? opts.maxCalls ?? opts.exactCalls
    ?? (opts.exactOne === true ? 1 : null);
  const n = Number(raw);
  return raw != null && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * Audit 501 fenced/prose salvage: a fenced JSON call object or
 * an intent-cued prose call object with a valid tool name is a
 * call the model made in the wrong wrapper — salvage it (args
 * still validated by repairCall; invalid stays invalid with
 * feedback). Example-cued discussion never salvages, and a
 * prose object with no intent cue stays discussion.
 */
// Audit 502 config/reference-cued JSON is discussion, never
// a call: 'config: {...}', 'reference: {...}', 'for
// reference {...}', 'the config is {...}' must not execute.
const REFERENCE_CUE502 = /\b(?:config|configuration|reference|for reference|documentation|docs|schema|template|example|sample)\b[^.\n]{0,40}$/i;
// Audit 503: a config/reference cue suppresses only its OWN
// object. A real call object after the config object still
// salvages — the cue segment is the text since the last
// closed object, not the whole preceding reply.
const referenceCued503 = (before) => {
  const seg = String(before).slice(String(before).lastIndexOf('}') + 1);
  return REFERENCE_CUE502.test(seg.slice(-80));
};
// Audit 504 object-span cue: an example/config cue suppresses
// only the object it introduces. Same-line 'example config:
// {..} {real}' salvages the real object; the cue segment is
// the text since the last closed object, like referenceCued.
const exampleCued504 = (before) => {
  const seg = String(before).slice(String(before).lastIndexOf('}') + 1);
  return EXAMPLE_CUE.test(seg.slice(-80));
};
function salvageCallObjects501(text, knownTools) {
  const src = String(text ?? '').replace(/[\u200b-\u200d\ufeff]/g, '');
  const out = [];
  // Audit 503 invoke XML salvage: <invoke name="bash">
  // <parameter name="command">echo hi</parameter></invoke>
  // (optionally inside <function_calls>) is a call in XML
  // dress, like <function_call>{...}</function_call>. Args
  // still validated by repairCall; example/config-cued
  // mentions never salvage.
  for (const m of src.matchAll(/<invoke\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\/invoke>/gi)) {
    const before = src.slice(0, m.index);
    if (exampleCued504(before)) continue;
    if (referenceCued503(before)) continue;
    const args = {};
    for (const p of m[2].matchAll(/<parameter\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\/parameter>/gi)) {
      const raw = p[2].trim();
      args[p[1]] = parseToolArgs(raw) ?? raw;
    }
    const name = repairToolName(m[1], knownTools) || m[1];
    out.push({ name, args, prose: true, raw: m[0].slice(0, 300) });
    if (out.length >= 4) break;
  }
  if (out.length) return out.slice(0, 4);
  const pushObj = (body, before) => {
    if (exampleCued504(before)) return;
    if (referenceCued503(before)) return;
    let obj = parseToolArgs(body);
    if (!obj || typeof obj !== 'object') {
      try { obj = JSON.parse(body); } catch { return; }
      if (!obj || typeof obj !== 'object') return;
    }
    // Audit 502 tool_calls wrapper: {"tool_calls":[{...}]}
    // (also toolCalls/calls) salvages each wrapped call.
    const wrapped = Array.isArray(obj) ? obj
      : (obj.tool_calls ?? obj.toolCalls ?? obj.calls);
    if (Array.isArray(wrapped)) {
      for (const entry of wrapped.slice(0, 4)) {
        if (entry && typeof entry === 'object') {
          pushObj(JSON.stringify(entry), before);
        }
      }
      return;
    }
    const rawName = obj.name ?? obj.tool ?? obj.tool_name;
    if (typeof rawName !== 'string') return;
    if (!('args' in obj || 'arguments' in obj || 'parameters' in obj || 'input' in obj)) return;
    const name = repairToolName(rawName, knownTools) || rawName;
    let args = obj.args ?? obj.arguments ?? obj.parameters ?? obj.input ?? {};
    if (typeof args === 'string') args = parseToolArgs(args) ?? args;
    out.push({ name, args, prose: true, raw: body.slice(0, 300) });
  };
  // Fenced blocks: the fence is presentation, not discussion,
  // unless example-cued before it.
  // Audit 502 fenced array / ```tool fence: a fenced JSON
  // array of calls and a tool-labelled fence salvage like
  // the fenced object form.
  for (const m of src.matchAll(/```(?:json|tool_call|tool_calls|tool|tools)?\s*\n?([\s\S]*?)```/gi)) {
    const inner = m[1].trim();
    if (inner.startsWith('[')) {
      let arr = parseToolArgs(inner);
      if (!Array.isArray(arr)) { try { arr = JSON.parse(inner); } catch { arr = null; } }
      if (Array.isArray(arr)) {
        for (const entry of arr.slice(0, 4)) {
          if (entry && typeof entry === 'object') {
            pushObj(JSON.stringify(entry), src.slice(0, m.index));
          }
        }
      }
      continue;
    }
    if (!inner.startsWith('{')) continue;
    const body = balancedObjectAt(inner, 0);
    if (body) pushObj(body, src.slice(0, m.index));
  }
  if (out.length) return out.slice(0, 4);
  // Prose objects: intent cue required, trailing prose allowed
  // (extractProseToolCalls keeps its strict end-of-reply form).
  for (let i = 0; i < src.length && out.length < 4;) {
    const at = src.indexOf('{', i);
    if (at === -1) break;
    const body = balancedObjectAt(src, at);
    if (body === null) break;
    i = at + body.length;
    const before = src.slice(0, at);
    const after503 = src.slice(at + body.length).trim();
    if (!INTENT_CUE.test(before) && !/:\s*$/.test(before)
      && !/"(?:tool_calls|toolCalls|calls)"\s*:/.test(body)
      // Audit 503: a bare call object ending the reply after a
      // config-cued object is the real call; the cue suppressed
      // only its own object (pushObj re-checks the cue).
      && !(after503.length <= 40 && before.includes('}'))
      // Audit 504: a bare real call object before a same-line
      // example/config object is the real call; the cued
      // object after it stays suppressed by pushObj.
      && !/^(?:example|config|configuration|reference|for reference)\b[^.\n]{0,40}\{/i.test(after503)) continue;
    pushObj(body, before);
  }
  return out;
}

/* ---------------- whole-reply repair ---------------- */

/**
 * Repair a whole model reply: parse every dialect, repair each call,
 * keep the valid ones, drop the rest with classified feedback.
 * Options as repairCall, plus extractProse (default true; the
 * intent/example guards in extractProseToolCalls still apply).
 * Returns {text, calls, dropped, repairs, classes, truncated, feedback}.
 * calls are executable-shaped {name, args, textProtocol}; dropped
 * entries are {name?, raw?, class, errors, feedback}.
 */
/**
 * Narrated file-block salvage: weak models answer a build ask by
 * narrating "Chunk 1 of src/app.ts:" + a code fence instead of calling
 * write_file (docs-implement actual task: 229s, zero tool calls). When
 * the filename is clear (heading/chunk line, fence info string, or the
 * single expected deliverable), the fenced content IS the file: emit
 * write_file calls, concatenating ordered chunks of the same file.
 * Example-cued fences are never salvaged as real files.
 */
export function extractNarratedFileBlocks(text, { expectedFiles = [] } = {}) {
  const src = String(text ?? '');
  if (!src.includes('```')) return [];
  const expected = (Array.isArray(expectedFiles) ? expectedFiles : []).filter(Boolean);
  const fileRe = /((?:[\w@.+-]+\/)*[\w@.+-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|sql|txt|csv|md|json|html?|css|sh|ya?ml|toml|rb|php|java|kt|c|cpp|h))/;
  const chunks = new Map();
  const order = [];
  const fenceRe = /```([^\n`]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = fenceRe.exec(src)) !== null) {
    const info = m[1].trim();
    const content = m[2];
    if (!content.trim()) continue;
    if (/^(?:json|tool_call|tool|xml)$/i.test(info)) continue;
    const before = src.slice(Math.max(0, m.index - 300), m.index);
    const lastLines = before.split('\n').filter((l) => l.trim()).slice(-3).join('\n');
    if (/\b(?:for example|e\.g\.|example:|sample|illustrat)/i.test(lastLines)
      && !expected.some((f) => lastLines.includes(f))) continue;
    let file = null;
    const infoFile = fileRe.exec(info);
    if (infoFile && info.includes('.')) file = infoFile[1];
    if (!file) {
      const named = [...lastLines.matchAll(new RegExp(fileRe.source, 'g'))];
      if (named.length) file = named[named.length - 1][1];
    }
    if (!file && expected.length === 1
      && /\b(?:chunk|part|here(?:'s| is)|writing|write|file|contents?)\b/i.test(lastLines)) {
      file = expected[0];
    }
    if (!file) continue;
    if (expected.length && !expected.includes(file)
      && !/\b(?:chunk|part)\s+\d+/i.test(lastLines)) continue;
    const chunkNo = /\b(?:chunk|part)\s+(\d+)/i.exec(lastLines);
    if (!chunks.has(file)) { chunks.set(file, []); order.push(file); }
    chunks.get(file).push({ n: chunkNo ? Number(chunkNo[1]) : chunks.get(file).length + 1, content });
  }
  return order.map((file) => {
    const parts = chunks.get(file).sort((a, b) => a.n - b.n);
    const content = parts.map((c) => c.content.replace(/\n$/, '')).join('\n') + '\n';
    return { name: 'write_file', args: { path: file, content } };
  });
}

export function repairReply(text, opts = {}) {
  const { extractProse = true, knownTools = TOOL_SCHEMA } = opts;
  const parsed = parseTextToolCalls(text, knownTools, opts);
  const calls = [];
  const dropped = [];
  const repairs = [];
  const classes = new Set();
  const inScope = exactScopeOf(opts);

  const take = (rawCall, extraClass = null) => {
    const r = repairCall(rawCall, opts);
    for (const c of r.classes) classes.add(c);
    if (extraClass) classes.add(extraClass);
    repairs.push(...r.repairs);
    const limit502 = exactCallLimit(opts);
    if (r.ok && limit502 !== null && calls.length >= limit502) {
      classes.add('out-of-scope');
      const errors = [`extra ${r.call.name} call past the exact count asked for this turn (${limit502})`];
      dropped.push({
        name: r.call.name, class: 'out-of-scope', errors,
        feedback: formatValidationFeedback({
          original: rawCall, ok: false, errors, primaryClass: 'out-of-scope',
        }),
      });
      return r;
    }
    if (r.ok && inScope && !inScope(r.call.name)) {
      // Audit 501: extra call outside the exact asked scope.
      classes.add('out-of-scope');
      const errors = [`${r.call.name} is outside the exact scope asked for this turn`];
      dropped.push({
        name: r.call.name, class: 'out-of-scope', errors,
        feedback: formatValidationFeedback({
          original: rawCall, ok: false, errors, primaryClass: 'out-of-scope',
        }),
      });
      return r;
    }
    if (r.ok) calls.push({ ...rawCall, name: r.call.name, args: r.call.args });
    else dropped.push({ name: rawCall.name, class: r.class, errors: r.errors, feedback: r.feedback });
    return r;
  };

  for (const c of parsed.calls) take(c);

  // Audit 501 salvage before declaring the bare/fenced object
  // invalid: valid tool+args salvages, invalid stays invalid.
  let salvaged = false;
  if (!calls.length && !parsed.calls.length && extractProse) {
    const prose = extractProseToolCalls(text, { knownTools });
    let candidates = prose.length ? prose : salvageCallObjects501(text, knownTools);
    if (!candidates.length) {
      // Narrated chunks/fenced file blocks -> write_file extraction.
      candidates = extractNarratedFileBlocks(text, { expectedFiles: opts.expectedFiles || [] });
      for (const c of candidates) {
        const before = calls.length;
        take(c, 'narrated-file-block');
        if (calls.length > before) salvaged = true;
      }
      candidates = [];
    }
    for (const c of candidates) {
      const before = calls.length;
      take(c, 'prose-json');
      if (calls.length > before) salvaged = true;
    }
    if (candidates.length) salvaged = salvaged || dropped.length > 0;
  }

  for (const e of parsed.errors || []) {
    // A salvaged/invalid-salvage candidate already carries the
    // verdict for its bare-object error; do not double-drop it.
    if (salvaged && String(e).trim().startsWith('{')) continue;
    const truncated = Boolean(parsed.truncated) || /^truncated tool call:/.test(e);
    const cls = truncated ? 'truncated' : 'invalid-json';
    classes.add(cls);
    dropped.push({
      raw: String(e).slice(0, 300), class: cls,
      errors: [truncated ? 'a tool call was cut off mid-value' : 'a tool call block was not valid JSON'],
      feedback: formatValidationFeedback({
        ok: false, primaryClass: cls, truncated,
        errors: [truncated ? 'a tool call was cut off mid-value' : 'a tool call block was not valid JSON'],
      }),
    });
  }

  // Audit 501 fabricated result / claimed run with no call:
  // invalid class, one repair feedback, never a final answer.
  // Beside a valid call it is stripped and flagged only.
  if (parsed.fabricatedResult) {
    classes.add('fabricated-result');
    if (!calls.length) {
      const errors = ['fabricated tool result / claimed tool run with no tool call; nothing ran'];
      dropped.push({
        class: 'fabricated-result', errors,
        feedback: formatValidationFeedback({
          ok: false, primaryClass: 'fabricated-result', errors,
        }),
      });
    }
  }

  const attempts = calls.length + dropped.length;
  if (attempts > 1 && dropped.length) classes.add('multiple-calls');
  if (!attempts) classes.add('no-call');
  const truncated = Boolean(parsed.truncated) || dropped.some((d) => d.class === 'truncated');
  return {
    text: parsed.text,
    calls,
    dropped,
    repairs,
    classes: [...classes],
    truncated,
    feedback: dropped.length
      ? dropped.map((d) => d.feedback).filter(Boolean).join('\n')
      : null,
  };
}

/**
 * One shared repair layer for every provider reply shape (Horde, freeai,
 * Venice guest, native OpenAI/Anthropic/Gemini, and gateway replies).
 *
 * It accepts a reply object and returns the same object unchanged when the
 * reply is already usable, or a repaired copy carrying:
 *   - toolCalls repaired from native wire calls or text protocol blocks
 *   - textProtocolErrors raw dropped requests for the retry feedback
 *   - textProtocolIntendedTool for the exact-shape correction
 *   - repairClasses / repaired for per-route statistics
 *   - truncated when a call was cut off mid-value
 *
 * Text calls whose name is unknown are kept as calls (the CLI validates
 * names later with did-you-mean feedback); malformed JSON, schema slips,
 * aliases, argument aliases, two calls in one block, and calls wrapped in
 * prose are repaired before they can fail the route.
 */
export function repairAssistantReply(reply, opts = {}) {
  if (!reply || typeof reply !== 'object') return reply;
  if (opts.baseTools === false) return reply;
  const knownTools = opts.knownTools ?? TOOL_SCHEMA;
  const extraSchemas = opts.extraSchemas ?? [];
  const allowUnknownTools = opts.allowUnknownTools !== false;
  const toolOpts = { knownTools, extraSchemas, allowUnknownTools, existingPaths: opts.existingPaths ?? null,
    exactTools: opts.exactTools, allowedTools: opts.allowedTools,
    scopedTools: opts.scopedTools, allowedTool: opts.allowedTool,
    exactCount: opts.exactCount, maxCalls: opts.maxCalls,
    exactOne: opts.exactOne, toolContext: opts.toolContext,
    expectedTool: opts.expectedTool, expectedFiles: opts.expectedFiles };
  const inScope501 = exactScopeOf(opts);
  const rawText = typeof reply.assistantMessage?.content === 'string'
    ? reply.assistantMessage.content
    : (reply.text || '');
  const existing = Array.isArray(reply.toolCalls) ? reply.toolCalls : [];
  const priorErrors = Array.isArray(reply.textProtocolErrors) ? reply.textProtocolErrors : [];
  const repairs = [];
  const classes = new Set();
  let changed = false;
  let truncated = Boolean(reply.truncated);

  // Native calls: repair bad/partial arguments and aliases. Leave a native
  // reply untouched when every call already passes, preserving identity.
  if (existing.length) {
    const calls = [];
    const dropped = [];
    for (const c of existing) {
      const fn = c?.function && typeof c.function === 'object' ? c.function : null;
      const normalized = { name: String(c?.name ?? fn?.name ?? ''), args: c?.args ?? fn?.arguments };
      const r = repairCall(normalized, toolOpts);
      for (const cls of r.classes) classes.add(cls);
      repairs.push(...(r.repairs || []));
      const limit502 = exactCallLimit(opts);
      if (r.ok && limit502 !== null && calls.length >= limit502) {
        classes.add('out-of-scope');
        changed = true;
        const errors = [`extra ${r.call.name} call past the exact count asked for this turn (${limit502})`];
        dropped.push({ name: r.call.name, class: 'out-of-scope', errors,
          feedback: formatValidationFeedback({ original: normalized, ok: false, errors, primaryClass: 'out-of-scope' }) });
      } else if (r.ok && inScope501 && !inScope501(r.call.name)) {
        // Audit 501 exact scope, native shape: extra write_file
        // beside the asked bash is dropped, never executed.
        classes.add('out-of-scope');
        changed = true;
        const errors = [`${r.call.name} is outside the exact scope asked for this turn`];
        dropped.push({ name: r.call.name, class: 'out-of-scope', errors,
          feedback: formatValidationFeedback({ original: normalized, ok: false, errors, primaryClass: 'out-of-scope' }) });
      } else if (r.ok) {
        const same = r.call.name === c.name && JSON.stringify(r.call.args) === JSON.stringify(c.args);
        if (!same) changed = true;
        calls.push(same ? c : { ...c, name: r.call.name, args: r.call.args });
      } else {
        // Native calls with an object of arguments (even a missing required
        // field or an unknown name) stay for the turn loop's own validation
        // and did-you-mean feedback; only malformed/truncated JSON or
        // non-object arguments are dropped for a route retry.
        if (normalized.args && typeof normalized.args === 'object' && !Array.isArray(normalized.args)) {
          calls.push(c);
          continue;
        }
        changed = true;
        dropped.push({ name: normalized.name, class: r.class, errors: r.errors, feedback: r.feedback });
      }
    }
    if (!changed && !dropped.length) return reply;
    const errorStrings = dropped.map((d) => d.errors?.join('; ') || d.name || d.class);
    let assistantMessage = reply.assistantMessage;
    if (assistantMessage && Array.isArray(assistantMessage.tool_calls) && calls.length) {
      assistantMessage = {
        ...assistantMessage,
        tool_calls: assistantMessage.tool_calls.map((tc, i) => {
          const c = calls[i];
          return c && tc?.id === c.id
            ? { ...tc, function: { ...(tc.function || {}), name: c.name, arguments: JSON.stringify(c.args ?? {}) } }
            : tc;
        }),
      };
    }
    const out = { ...reply, toolCalls: calls };
    if (assistantMessage) out.assistantMessage = assistantMessage;
    if (errorStrings.length) out.textProtocolErrors = errorStrings;
    else if (priorErrors.length && !calls.length) out.textProtocolErrors = priorErrors;
    const intended = intendedToolName(out.textProtocolErrors || []);
    if (intended) out.textProtocolIntendedTool = intended;
    out.repairClasses = [...classes];
    if (truncated) out.truncated = true;
    return out;
  }

  // Text protocol: parse every dialect, repair calls/JSON/aliases, extract
  // prose-wrapped calls, and keep only valid calls executable.
  const parsed = repairReply(rawText, { ...toolOpts, extraSchemas, knownTools });
  for (const cls of parsed.classes) classes.add(cls);
  repairs.push(...parsed.repairs);
  if (parsed.truncated) truncated = true;
  const calls = parsed.calls.map((c, i) => ({
    id: c.id || `tc_${i}`,
    name: c.name,
    args: c.args && typeof c.args === 'object' ? c.args : {},
    textProtocol: true,
  }));
  const dropped = parsed.dropped || [];
  const errorStrings = dropped.map((d) => d.raw || d.errors?.join('; ') || d.class || 'invalid tool request');
  if (!calls.length && !errorStrings.length && !truncated) {
    // Preserve a caller/parser's existing errors for an already-classified
    // invalid reply (e.g. a gateway or test seam), never silently accept it.
    if (priorErrors.length) return reply;
    return reply;
  }
  if (!calls.length && !errorStrings.length && truncated && priorErrors.length) {
    errorStrings.push(...priorErrors);
  }
  const out = {
    ...reply,
    text: parsed.text,
    toolCalls: calls,
    textProtocol: calls.length > 0 || reply.textProtocol === true,
    assistantMessage: { role: 'assistant', content: rawText },
    repaired: Boolean(calls.length && (repairs.length || parsed.classes.some((c) => c !== 'valid'))),
    repairClasses: [...classes],
  };
  if (repairs.length) out.repairs = repairs;
  if (errorStrings.length) out.textProtocolErrors = errorStrings;
  const intended = intendedToolName(errorStrings);
  if (intended) out.textProtocolIntendedTool = intended;
  if (truncated) out.truncated = true;
  return out;
}

/**
 * Classify a call object or reply text without executing anything.
 * Returns {class, classes} using the taxonomy above.
 */
export function classifyToolCall(input, opts = {}) {
  if (typeof input === 'string') {
    const r = repairReply(input, opts);
    return { class: r.calls.length && !r.dropped.length ? primaryClass(r.classes, true) : primaryClass(r.classes, false), classes: r.classes };
  }
  const r = repairCall(input, opts);
  return { class: r.class, classes: r.classes };
}

/* ---------------- per-task tool subsets ---------------- */

/** Always present: enough to read, write, search and shell out of
 *  any subset mistake. bash alone is the ultimate escape hatch. */
export const ESCAPE_TOOLS = Object.freeze(['bash', 'read_file', 'write_file', 'edit_file', 'list_dir', 'grep']);

export const TOOL_SUBSETS = Object.freeze({
  coding: [...ESCAPE_TOOLS,
    'append_file', 'multi_edit', 'apply_patch', 'glob', 'read_files', 'read_range',
    'file_info', 'outline', 'project_map', 'repo_map', 'run_tests', 'git', 'todo',
    'todo_write', 'diff_files', 'move_file', 'delete_file', 'make_dir', 'json_query',
    'process', 'checkpoint', 'remember', 'session_command', 'web_search', 'fetch_url',
    'expand_app_spec', 'read_image'],
  research: [...ESCAPE_TOOLS,
    'web_search', 'fetch_url', 'browser', 'http_request', 'download_file', 'read_files',
    'glob', 'outline', 'remember', 'todo', 'todo_write', 'json_query'],
  money: [...ESCAPE_TOOLS,
    'money', 'recon_anything', 'web_search', 'fetch_url', 'http_request', 'secrets',
    'todo', 'todo_write', 'remember', 'process', 'ports', 'sysinfo'],
  chat: [...ESCAPE_TOOLS,
    'todo', 'todo_write', 'remember', 'session_command', 'sysinfo', 'web_search', 'fetch_url'],
  phone: [...ESCAPE_TOOLS, 'phone', 'device', 'phone_control', 'remember', 'todo'],
  general: null, // everything
});

/** Task kind from prompt wording; unknown wording is 'general'
 *  (full schema) — a subset is only chosen on a positive signal. */
export function classifyTaskKind(prompt) {
  const s = String(prompt ?? '').toLowerCase();
  if (!s.trim()) return 'general';
  if (/\b(crypto|bitcoin|btc|ethereum|eth|solana|wallet|exchange|coin|cc to|buy.*crypto|contract scan|recon|bounty)\b/.test(s)) return 'money';
  if (/\b(phone|sms|text message|send a text|call log|battery|clipboard|screenshot my)\b/.test(s)) return 'phone';
  if (/\b(research|search the web|look up online|latest|news|what is the current|compare .* online)\b/.test(s)) return 'research';
  if (/\b(fix|build|code|bug|function|file|app|script|test|refactor|implement|edit|write a|create a|debug|repo|commit)\b/.test(s)) return 'coding';
  if (s.length < 80 && /\b(hi|hello|hey|thanks|thank you|how are you|what do you think|opinion)\b/.test(s)) return 'chat';
  return 'general';
}

/**
 * Tools for one task kind, with schema-size accounting. Chars are
 * measured on the compact schema actually shipped to native routes
 * (lib/efficiency.mjs) and on the text-protocol listing.
 * Extra (MCP/Composio) defs are always kept: the caller connected
 * them for this session on purpose.
 */
export function selectToolSubset(kindOrPrompt, { schema = TOOL_SCHEMA, extra = [] } = {}) {
  const kind = Object.hasOwn(TOOL_SUBSETS, kindOrPrompt) ? kindOrPrompt : classifyTaskKind(kindOrPrompt);
  const all = normalizeToolDefs([...schema, ...extra]);
  const wanted = TOOL_SUBSETS[kind];
  const tools = wanted === null
    ? all
    : all.filter((t) => wanted.includes(t.name) || !TOOL_SCHEMA.some((x) => x.name === t.name));
  const compactChars = (defs) => JSON.stringify(compactToolSchema(defs)).length;
  const fullChars = compactChars(all);
  const schemaChars = compactChars(tools);
  return {
    kind,
    tools,
    names: tools.map((t) => t.name),
    escapeTools: ESCAPE_TOOLS.filter((n) => tools.some((t) => t.name === n)),
    fullChars,
    schemaChars,
    savedChars: fullChars - schemaChars,
    savedPct: fullChars ? Math.round(((fullChars - schemaChars) / fullChars) * 1000) / 10 : 0,
    describeChars: describeTools(tools).length,
    fullDescribeChars: describeTools(all).length,
  };
}

/* ---------------- valid-tool-rate per route ---------------- */

export const VALID_RATE_DEMOTE = Object.freeze({ minAttempts: 8, demoteBelow: 0.5 });

/**
 * Per-route valid-tool-call rate, feeding demotion. A route whose
 * calls keep arriving broken burns whole steps; once enough attempts
 * prove its usable rate (clean + locally repaired) is under the
 * threshold, shouldDemote says so and penalty() gives failover a
 * bounded score deduction in the same range RouteHealth uses.
 * Unseen/thin evidence never demotes: exploration still happens.
 */
export class ValidToolRateTracker {
  constructor(state = {}, { minAttempts = VALID_RATE_DEMOTE.minAttempts, demoteBelow = VALID_RATE_DEMOTE.demoteBelow } = {}) {
    this.routes = state.routes && typeof state.routes === 'object' ? state.routes : {};
    this.minAttempts = minAttempts;
    this.demoteBelow = demoteBelow;
  }

  /**
   * Record one attempt. outcome: 'valid' | 'repaired' | 'invalid',
   * or a repairCall/repairReply result ({ok, repairs, class}), or
   * {valid:boolean}. Returns the route entry.
   */
  record(route, outcome) {
    const key = String(route ?? 'unknown');
    const r = this.routes[key] ??= { attempts: 0, valid: 0, repaired: 0, invalid: 0, byClass: {} };
    let kind;
    let cls = null;
    if (typeof outcome === 'string') kind = outcome;
    else if (outcome && Array.isArray(outcome.calls)) {
      kind = outcome.calls.length ? (outcome.repairs?.length || outcome.dropped?.length ? 'repaired' : 'valid') : 'invalid';
      cls = outcome.classes?.[0] ?? null;
    } else if (outcome && typeof outcome.ok === 'boolean') {
      kind = outcome.ok ? (outcome.repairs?.length ? 'repaired' : 'valid') : 'invalid';
      cls = outcome.class ?? null;
    } else if (outcome && typeof outcome.valid === 'boolean') kind = outcome.valid ? 'valid' : 'invalid';
    else kind = 'invalid';
    r.attempts += 1;
    if (kind === 'valid') r.valid += 1;
    else if (kind === 'repaired') r.repaired += 1;
    else r.invalid += 1;
    if (cls) r.byClass[cls] = (r.byClass[cls] || 0) + 1;
    return r;
  }

  rate(route) {
    const r = this.routes[String(route ?? 'unknown')];
    if (!r || !r.attempts) {
      return { attempts: 0, valid: 0, repaired: 0, invalid: 0, validRate: null, usableRate: null, invalidRate: null, byClass: {} };
    }
    const round = (n) => Math.round(n * 1000) / 1000;
    return {
      attempts: r.attempts, valid: r.valid, repaired: r.repaired, invalid: r.invalid,
      validRate: round(r.valid / r.attempts),
      usableRate: round((r.valid + r.repaired) / r.attempts),
      invalidRate: round(r.invalid / r.attempts),
      byClass: { ...r.byClass },
    };
  }

  shouldDemote(route, { minAttempts = this.minAttempts, demoteBelow = this.demoteBelow } = {}) {
    const rate = this.rate(route);
    // Total failure demotes sooner: 4 attempts, zero usable calls.
    if (rate.attempts >= 4 && rate.usableRate === 0) {
      return { demote: true, reason: `${rate.attempts} attempts, 0 usable tool calls`, ...rate };
    }
    if (rate.attempts >= minAttempts && rate.usableRate < demoteBelow) {
      return {
        demote: true,
        reason: `usable tool-call rate ${rate.usableRate} over ${rate.attempts} attempts is below ${demoteBelow}`,
        ...rate,
      };
    }
    return { demote: false, reason: null, ...rate };
  }

  /** Bounded score deduction for failover ordering: 0 with thin
   *  evidence or a healthy rate, up to 0.4 for a proven-broken route. */
  penalty(route) {
    const { attempts, usableRate } = this.rate(route);
    if (attempts < 4 || usableRate === null || usableRate >= this.demoteBelow) return 0;
    return Math.round(Math.min(0.4, (this.demoteBelow - usableRate) * 0.8) * 1000) / 1000;
  }

  /** Route labels best-first; unseen routes sit neutral at 0.5. */
  rank(routes) {
    return [...routes]
      .map((route, i) => {
        const { attempts, usableRate } = this.rate(route);
        return { route, i, score: attempts ? usableRate : 0.5, attempts };
      })
      .sort((a, b) => b.score - a.score || b.attempts - a.attempts || a.i - b.i)
      .map((x) => x.route);
  }

  toJSON() { return { routes: this.routes }; }
  static fromJSON(state, opts) {
    return new ValidToolRateTracker(state && typeof state === 'object' ? state : {}, opts);
  }
}
