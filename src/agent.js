// Resilient agent loop: native tool_calls, multi-format JSON fallback parsing,
// parallel read-only execution, steering loop-guard, and verification tracking.

import { completeWithFailover } from './providers.js';
import { TOOL_SCHEMAS, executeTool, isReadOnlyTool } from './tools.js';
import { loadAgentsMemory, recordUsage, trimMessages, saveSession } from './session.js';
import { buildRepoMap } from './repomap.js';
import { parseLooseJson } from './jsonutil.js';

function formatToolsCheatSheet() {
  return TOOL_SCHEMAS.map((t) => {
    const fn = t.function;
    const req = (fn.parameters?.required || []).join(', ');
    const desc = fn.description.split('.')[0].slice(0, 80);
    return `- ${fn.name}(${req}) — ${desc}`;
  }).join('\n');
}

export function buildSystemPrompt(rootDir) {
  const memory = loadAgentsMemory(rootDir);
  const base = [
    'You are Termux-code, a sharp, efficient coding agent running in a local workspace.',
    'Workflow: 1) orient with the workspace map below, 2) batch independent read-only calls in one turn, 3) make minimal exact edits with edit_file, 4) verify with the syntax check in tool output and run tests via run_shell before declaring done.',
    'Never repeat an identical tool call that already failed; adapt instead. Prefer search_text over reading whole files.',
    'To use a tool, emit native tool_calls OR write a fenced JSON block (one call or an array of calls):',
    '```json',
    '{"tool":"read_file","arguments":{"path":"src/index.js"}}',
    '```',
    'Be concise, direct, and honest about errors or missing capabilities.',
    '\nAvailable tools:\n' + formatToolsCheatSheet(),
  ];
  const map = buildRepoMap(rootDir);
  if (map) {
    base.push('\nWorkspace map (paths, line counts, key symbols):\n' + map);
  }
  if (memory) {
    base.push('\nProject instructions (AGENTS.md):\n' + memory);
  }
  return base.join('\n');
}

const TOOL_NAME_KEYS = ['tool', 'name', 'tool_name'];

function normalizeCallObject(obj, idx, stamp) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  // Unwrap {"tool_call": {...}} / {"function": {...}} / {"tool_calls": [...]} single item
  const inner = obj.tool_call || obj.toolCall || (obj.function && typeof obj.function === 'object' ? obj : null);
  const src = inner && inner !== obj ? inner : obj;

  let name = TOOL_NAME_KEYS.map((k) => src[k]).find((v) => typeof v === 'string' && v.trim());
  if (!name && src.function && typeof src.function.name === 'string') name = src.function.name;
  if (!name) return null;

  let args = src.arguments ?? src.args ?? src.parameters ?? src.params ?? src.input ?? src.function?.arguments ?? {};
  if (typeof args === 'string') {
    const parsed = parseLooseJson(args);
    args = parsed !== undefined ? parsed : {};
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};

  return {
    id: `fallback-${stamp}-${idx}`,
    type: 'function',
    function: { name: name.trim(), arguments: JSON.stringify(args) },
  };
}

function collectFromParsed(parsed, out, stamp) {
  if (!parsed || typeof parsed !== 'object') return;
  if (Array.isArray(parsed)) {
    for (const item of parsed) collectFromParsed(item, out, stamp);
    return;
  }
  if (Array.isArray(parsed.tool_calls)) {
    collectFromParsed(parsed.tool_calls, out, stamp);
    return;
  }
  const call = normalizeCallObject(parsed, out.length, stamp);
  if (call) out.push(call);
}

/**
 * Extract tool calls from plain-text model output. Handles:
 *  - fenced ```json blocks (one or many, object or array)
 *  - bare JSON in prose with {"tool": ...} / {"name": ...} / {"function": {...}}
 *  - trailing commas / loose JSON
 */
export function parseFallbackToolCalls(content) {
  if (!content || typeof content !== 'string') return [];
  const calls = [];
  const stamp = Date.now();
  const seen = new Set();
  const pushUnique = (c) => {
    const sig = `${c.function.name}:${c.function.arguments}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    calls.push(c);
  };

  const fenceRe = /```(?:json|tool|tool_call|js|javascript)?\s*([\s\S]*?)```/gi;
  let match;
  while ((match = fenceRe.exec(content)) !== null && calls.length < 4) {
    const block = match[1].trim();
    if (!/"?(tool|name|tool_name|function|tool_calls|arguments)"?\s*:/i.test(block)) continue;
    const parsed = parseLooseJson(block);
    if (parsed === undefined) continue;
    const found = [];
    collectFromParsed(parsed, found, stamp);
    for (const c of found) {
      if (calls.length < 4) pushUnique(c);
    }
  }

  if (calls.length === 0 && /"(tool|name|tool_name|function|tool_calls)"\s*:/.test(content)) {
    const parsed = parseLooseJson(content);
    if (parsed !== undefined) {
      const found = [];
      collectFromParsed(parsed, found, stamp);
      for (const c of found) {
        if (calls.length < 4) pushUnique(c);
      }
    }
  }

  return calls;
}

function extractPathHint(fnName, rawArgs) {
  const args = parseLooseJson(rawArgs || '{}') || {};
  return args.path || args.to || args.from || fnName;
}

export async function runAgentTurn({
  rootDir,
  session,
  userPrompt,
  freeOnly = false,
  maxSteps = 12,
  onEvent = () => {},
}) {
  session.messages.push({ role: 'user', content: userPrompt });
  const systemPrompt = buildSystemPrompt(rootDir);
  const stepBudget = Math.min(40, Math.max(1, Number(process.env.TERMUX_CODE_MAX_STEPS) || maxSteps));

  let lastToolSig = '';
  let repeatCount = 0;
  const toolCache = new Map();
  const editedFiles = new Set();
  let callSeq = 0;
  let lastEditSeq = 0;
  let lastShellSeq = 0;

  for (let step = 0; step < stepBudget; step++) {
    const windowed = trimMessages(session.messages);
    const messages = [{ role: 'system', content: systemPrompt }, ...windowed];

    let res;
    try {
      res = await completeWithFailover({
        requestedModel: session.model,
        messages,
        tools: TOOL_SCHEMAS,
        freeOnly,
      });
    } catch (err) {
      const msg = `Could not reach any model provider: ${err.message}`;
      session.messages.push({ role: 'assistant', content: msg });
      saveSession(rootDir, session);
      return { text: msg, provider: 'error', model: session.model };
    }

    recordUsage(session, res);
    onEvent({ type: 'model', provider: res.providerName, model: res.model });

    const assistantMsg = res.message;
    let toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];

    if (toolCalls.length === 0) {
      toolCalls = parseFallbackToolCalls(assistantMsg.content);
    }

    if (toolCalls.length === 0) {
      const text = typeof assistantMsg.content === 'string' ? assistantMsg.content.trim() : '';
      session.messages.push({ role: 'assistant', content: text });
      saveSession(rootDir, session);

      let finalText = text || '(empty reply)';
      if (lastEditSeq > lastShellSeq && editedFiles.size > 0) {
        finalText += `\n\n[termux-code] Modified: ${[...editedFiles].join(', ')}. No test/shell command ran after the last edit — verify with run_shell before relying on the result.`;
      }
      return { text: finalText, provider: res.providerName, model: res.model };
    }

    session.messages.push({
      role: 'assistant',
      content: assistantMsg.content || '',
      tool_calls: toolCalls,
    });

    let stopReason = '';
    let repeatCountLocal = repeatCount;

    const runOne = async (tc) => {
      const fnName = tc.function?.name;
      const fnArgs = tc.function?.arguments || '{}';
      const sig = `${fnName}:${fnArgs}`;
      if (sig === lastToolSig) repeatCountLocal += 1;
      else {
        lastToolSig = sig;
        repeatCountLocal = 0;
      }
      repeatCount = repeatCountLocal;

      if (repeatCount >= 3) {
        stopReason = `Stopped repeated identical tool call (${fnName}) to avoid looping. Try a different approach.`;
        return { role: 'tool', tool_call_id: tc.id || fnName, name: fnName, content: stopReason };
      }

      // Reuse cached read-only results instead of re-running identical calls.
      if (repeatCount >= 1 && toolCache.has(sig)) {
        return {
          role: 'tool',
          tool_call_id: tc.id || fnName,
          name: fnName,
          content: `You already ran ${fnName} with identical arguments this turn. Previous result (reused, not re-executed):\n${toolCache.get(sig)}`,
        };
      }

      onEvent({ type: 'tool', name: fnName, args: fnArgs });

      let output;
      try {
        output = await executeTool(rootDir, fnName, fnArgs);
      } catch (err) {
        output = `Tool error (${fnName}): ${err.message}`;
      }

      const seq = ++callSeq;
      if (fnName === 'run_shell') lastShellSeq = seq;
      if (fnName === 'edit_file' || fnName === 'write_file' || fnName === 'delete_file' || fnName === 'move_file') {
        lastEditSeq = seq;
        editedFiles.add(extractPathHint(fnName, fnArgs));
      }
      if (isReadOnlyTool(fnName)) toolCache.set(sig, output);

      return { role: 'tool', tool_call_id: tc.id || fnName, name: fnName, content: output };
    };

    // Run consecutive read-only calls concurrently; mutating tools stay sequential.
    const results = [];
    let i = 0;
    while (i < toolCalls.length) {
      if (isReadOnlyTool(toolCalls[i].function?.name)) {
        const batch = [];
        while (i < toolCalls.length && isReadOnlyTool(toolCalls[i].function?.name)) batch.push(toolCalls[i++]);
        results.push(...(await Promise.all(batch.map(runOne))));
      } else {
        results.push(await runOne(toolCalls[i++]));
      }
      if (stopReason) break;
    }

    for (const r of results) session.messages.push(r);
    if (stopReason) {
      saveSession(rootDir, session);
      return { text: stopReason, provider: 'loop-guard', model: session.model };
    }
  }

  saveSession(rootDir, session);
  return {
    text: `Reached max tool steps (${stepBudget}). Run another prompt to continue.`,
    provider: 'loop-limit',
    model: session.model,
  };
}
