/**
 * Headless output contract.
 *
 * `-p` runs use this module instead of printing through the REPL UI:
 *   text         one answer on stdout, every progress line on stderr
 *   json         one result object on stdout
 *   stream-json  one JSON object per line, in this order:
 *                system/init -> assistant* -> tool_use/tool_result* -> result
 *
 * The turn loop is not token-streaming yet, so an assistant event carries one
 * complete model reply as a text delta. That is still a delta in the protocol
 * (a script must not assume a single event), and keeps the event stream
 * usable while the provider interface remains request/response.
 */

import { redactDeep } from './secret-guard.mjs';

export const OUTPUT_FORMATS = Object.freeze(['text', 'json', 'stream-json']);

export function normalizeOutputFormat(value) {
  if (value === undefined || value === null || value === '') return null;
  const wanted = String(value).trim().toLowerCase();
  return OUTPUT_FORMATS.find((f) => f === wanted) || null;
}

/** Keep a tool result useful without letting one line grow without bound. */
export function truncateOutput(value, limit = 4000) {
  const text = String(value ?? '');
  if (text.length <= limit) return text;
  return text.slice(0, Math.max(0, limit)) + `\n… [${text.length - limit} more chars]`;
}

export function estimateCostUsd(model, usage) {
  const price = model?.price;
  const prompt = Number(usage?.prompt) || 0;
  const completion = Number(usage?.completion) || 0;
  if (!price || !Number.isFinite(Number(price.in)) || !Number.isFinite(Number(price.out))) {
    return model?.free ? 0 : null;
  }
  return (prompt / 1e6) * Number(price.in) + (completion / 1e6) * Number(price.out);
}

/**
 * A line-oriented stream-json writer. `write` is injectable so tests can
 * validate every event without spawning a process; `now` is injectable for
 * deterministic duration checks.
 */
export function createStreamJson({ write = (line) => process.stdout.write(line + '\n'), now = Date.now } = {}) {
  const started = now();
  const toolIds = new WeakMap();
  let nextTool = 0;
  let ended = false;
  let turns = 0;

  const emit = (event) => {
    if (ended && event.type !== 'result') return false;
    try {
      const clean = redactDeep(event);
      // session_id is this event's own identity field (audit477:
      // generic session redaction must not eat stream identity).
      if (event && typeof event === 'object' && 'session_id' in event) clean.session_id = event.session_id;
      write(JSON.stringify(clean));
      if (event.type === 'result') ended = true;
      return true;
    } catch {
      return false;
    }
  };

  return {
    startedAt: started,
    emit,
    init({ model, tools = [], sessionId = null, cwd = null, permissionMode = null } = {}) {
      return emit({
        type: 'system',
        subtype: 'init',
        model: model?.id ?? model ?? null,
        model_id: model?.id ?? model ?? null,
        provider: model?.provider ?? null,
        tools: [...tools],
        session_id: sessionId,
        cwd,
        permission_mode: permissionMode,
      });
    },
    assistant(text) {
      const body = String(text ?? '');
      if (!body) return false;
      turns += 1;
      return emit({
        type: 'assistant',
        delta: true,
        text: body,
        message: { role: 'assistant', content: [{ type: 'text', text: body }] },
      });
    },
    toolUse(call = {}) {
      const id = call.id || `tool-${++nextTool}`;
      if (call && typeof call === 'object') toolIds.set(call, id);
      return emit({
        type: 'tool_use',
        id,
        tool_use_id: id,
        name: call.name || 'unknown',
        input: call.args && typeof call.args === 'object' ? call.args : {},
      });
    },
    phase(phase, details = {}) {
      return emit({ type: 'phase', phase: String(phase || 'working'), at: new Date(now()).toISOString(), ...details });
    },
    stepDone({ step = null, toolCalls = 0, filesChanged = [], tools = [], label = '' } = {}) {
      return emit({
        type: 'step_done',
        step,
        tool_calls: toolCalls,
        tools: Array.isArray(tools) ? tools.slice(0, 20) : [],
        files_changed: Array.isArray(filesChanged) ? filesChanged.slice(0, 20) : [],
        ...(label ? { label: String(label).slice(0, 200) } : {}),
      });
    },
    providerWait({ state = 'waiting', step = null, attempt = null, route = null, label = '' } = {}) {
      return emit({
        type: 'provider_wait',
        state,
        step,
        attempt,
        ...(route ? { route: String(route).slice(0, 120) } : {}),
        ...(label ? { label: String(label).slice(0, 160) } : {}),
      });
    },
    toolResult({ call = null, name = null, ok = false, result = '' } = {}) {
      const id = (call && toolIds.get(call)) || call?.id || null;
      return emit({
        type: 'tool_result',
        tool_use_id: id,
        name: name || call?.name || 'unknown',
        ok: Boolean(ok),
        is_error: !ok,
        result: truncateOutput(result),
        content: truncateOutput(result),
      });
    },
    result({
      ok = false, answer = null, costUsd = null, durationMs = null, numTurns = turns,
      sessionId = null, model = null, stopReason = null, usage = null, error = null,
      completionState = null, completion = null, unmetRequirements = null, interruptedBy = null,
    } = {}) {
      return emit({
        type: 'result',
        subtype: ok ? 'success' : 'error',
        is_error: !ok,
        ok: Boolean(ok),
        answer: ok ? answer : null,
        result: ok ? answer : null,
        session_id: sessionId,
        model: model?.id ?? model ?? null,
        provider: model?.provider ?? null,
        cost_usd: costUsd,
        total_cost_usd: costUsd,
        duration_ms: durationMs === null ? now() - started : durationMs,
        num_turns: numTurns,
        turns: numTurns,
        stop_reason: stopReason,
        usage: usage || null,
        error: error || null,
        ...(completionState ? { completionState } : {}),
        ...(completion ? { completion } : {}),
        ...(Array.isArray(unmetRequirements) ? { unmetRequirements } : {}),
        ...(interruptedBy ? { interruptedBy } : {}),
      });
    },
  };
}
