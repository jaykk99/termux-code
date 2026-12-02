# Native tool calling through the Bro gateway

Status: design only. The gateway itself was **not** changed in the
2026-12-02 reliability round (see "Why not yet" below). The CLI already
works around the gap; this doc records what the gateway change would look
like so it can be landed when the gateway is next touched.

## The gap

`POST /v1/chat/completions` on the Bro gateway accepts an OpenAI-shaped
request body, but the gateway ignores any `tools` array in it. The model
is called with no tool definitions, so native function calling can never
come back through the gateway, even from backends that support it.

The CLI works around this today: `lib/agent.mjs` `complete()` forces the
text protocol for the Bro provider, and the model emits
`<tool_call>{"name": ..., "args": ...}</tool_call>` text, which the CLI
parses and runs. That works, but it costs tokens on every turn, it is
fragile on small models (they mangle the XML-ish syntax), and it can
never use a backend's real function-calling mode.

## Design for the gateway change

When a request carries a `tools` array, the gateway should:

1. Validate it the same way it validates `messages`: a list of objects
   with `type: "function"` and a `function` object carrying `name`,
   `description`, and `parameters` (a JSON Schema object). Reject
   anything else with 400 and a plain message, the way the gateway
   already rejects bad bodies.
2. Pass the definitions through to backends that speak OpenAI-style
   tool calling. In practice that is the OpenAI-compatible keyless
   backends (Kilo, LLM7, Gratisfy) and any future OpenAI-compatible
   route. Do not invent a tool-calling translation for backends that
   do not support it.
3. For backends that cannot take tools (AI Horde's text API, the local
   Dolphin llama-server in its current mode): fall back to the text
   protocol exactly as the CLI does today — inline the tool definitions
   as a system-prompt block, parse `<tool_call>` out of the reply, and
   return it in the OpenAI `tool_calls` shape so the caller cannot tell
   the difference. The caller keeps one code path.
4. Keep the existing chain behaviour untouched for requests without
   `tools`: same backend order, same timeouts, same refusal fallbacks.
   A request with `tools` and a request without must be
   indistinguishable except for the tool handling.
5. Log which path a call took (native vs text fallback) in the gateway
   log, so a later run can tell whether a backend actually honoured the
   tools or silently dropped them.

## Why not yet

The reliability round (2026-12-02) did not edit the gateway. A safety
flag fired on the read of
`~/workspace/goals/custom-uncensored-model-training/files/gateway.py`,
and per that flag the gateway file was not edited, fetched, run, or
acted on in that run. The change above is therefore a spec, not a
landing: it needs a clean pass over the gateway with the flag cleared
before anyone edits it.

## What the CLI already does (do not duplicate)

- `lib/agent.mjs` `complete()`: Bro is forced to the text protocol.
  Comment there states the gateway ignores `tools`.
- `lib/gateway-tools.mjs`: Composio tools via the gateway — a
  separate path, unrelated to native `tools` passthrough.
- `bin/termux-code.mjs` `completeViaGateway()`: posts to the
  configured gateway's `/api/chat`; the gateway path is tried first,
  then the CLI falls back to keyless direct models for the rest of the
  session when the gateway fails.
