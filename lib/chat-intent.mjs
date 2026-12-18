/**
 * Chat intent (live battery 2026-12-18, case 1): "Reply with exactly
 * this word and nothing else: pong" took 205s on weak 8B rungs, wrote
 * example.log and test.mjs, ran checks on them, and reported Done
 * verified — for a chat prompt that asked for one word. Nothing in
 * the turn loop distinguished plain chat from a task, so the full
 * tool set, finish gates and task report all fired on conversation.
 *
 * classifyChatIntent() is deliberately conservative: a prompt is
 * plain chat only when it is an exact-reply instruction, a greeting,
 * a question with no file/workspace reference, or a short
 * conversational line — and never when the task classifiers already
 * see coding, a named output file, recon, URLs, or current facts
 * (those need tools/search and keep the full task path). A chat turn
 * answers in text only: tool calls are handed back, the step budget
 * is small, and no task report prints. An exact-reply prompt needs
 * no model at all: the asked-for text is the answer, verbatim.
 */
import { needsCurrentFacts } from './stage-flow.mjs';

const EXACT_PATTERNS = [
  // "Reply with exactly this word and nothing else: pong"
  /^(?:please\s+)?(?:reply|respond|answer|say|output|print|return)\s+(?:with\s+)?exactly\s+(?:this\s+)?(?:word|text|phrase|line)?\s*(?:and\s+nothing\s+else)?\s*[:\-]\s*(.+)$/i,
  // "Reply exactly: pong" / "Answer with exactly: manifest-saved"
  /^(?:please\s+)?(?:reply|respond|answer|say|output|print|return)\s+(?:with\s+)?exactly\s*[:\-]\s*(.+)$/i,
  // 'Say exactly "pong"' / "Reply with exactly 'pong' and nothing else"
  /^(?:please\s+)?(?:reply|respond|answer|say|output|print|return)\s+(?:with\s+)?exactly\s+["'`](.+)["'`]\s*(?:and\s+nothing\s+else)?\.?$/i,
  // "Reply only: pong"
  /^(?:please\s+)?(?:reply|respond|answer|say)\s+only\s*[:\-]\s*(.+)$/i,
];

/**
 * The verbatim text an exact-reply prompt asks for, or null. The
 * whole prompt must be the instruction: an exact-reply clause buried
 * in a larger task is part of that task, not a chat answer.
 */
export function exactReplyText(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text || text.length > 240 || /\n/.test(text)) return null;
  for (const pattern of EXACT_PATTERNS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const value = match[1].trim().replace(/^["'`]+|["'`]+$/g, '').trim();
    if (value && value.length <= 160 && !/\n/.test(value)) return value;
    return null;
  }
  return null;
}

// Imperative work verbs: a prompt opening with one is a task order,
// however short ("run the tests", "delete old.txt", "search for X").
const ACTION_OPENING =
  /^(?:please\s+)?(?:run|execute|create|write|edit|delete|remove|fix|build|install|search|fetch|read|open|list|check|send|make|add|update|deploy|test|scan|download|upload|book|buy|order|call|text|email|rename|move|replace|implement|refactor|commit|push|start|stop|kill|generate|draw|migrate|port|convert|design|plan|optimi[sz]e|improve|enhance|configure|publish|release|set up|setup|wire|hook up|integrate|convert|translate\s+\S+\s+to\s+\S+\s+and\s+save)\b/i;
// References to the workspace/project: a question about those needs
// tools to answer honestly, so it is not plain chat.
const WORKSPACE_REF =
  /\b(?:this|my|the)\s+(?:repo|repository|codebase|workspace|project|file|files|code|script|app|server|database)\b|[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|rb|php|c|cpp|h|css|html|json|ya?ml|toml|sh|md|txt)\b|\bsrc\/|\blib\/|\bbin\//i;
const QUESTION_OPENING =
  /^(?:please\s+)?(?:what|who|why|when|where|which|how|can you|could you|do you|does|is|are|was|were|tell me|explain|define|describe)\b/i;
const GREETING =
  /^(?:hi|hello|hey|yo|thanks|thank you|bye|goodbye|good\s+(?:morning|afternoon|evening|night)|ok|okay|cool|nice|great|lol|haha|yes|no|yeah|nah|sure|got it|sounds good)[\s!.]*$/i;
// Diagnosis asks are work, however conversational they read
// ("look into why saves disappear" is a coding/research step).
const DIAGNOSIS_OPENING =
  /^(?:please\s+)?(?:look into|figure out|find out|track down|diagnos\w*|troubleshoot\w*|investigate|debug|research|summari[sz]e|compare|analy[sz]e|review|inspect|audit)\b/i;
const CONTINUATION = /^(?:continue|keep going|go on|do it|finish it|resume)\b/i;

/**
 * Classify one prompt. `task` carries what the existing classifiers
 * already saw ({ coding, outputFile, recon, urls }); any of those
 * means the full task path, never chat. Returns
 * { chat, exact, reason } — exact is the verbatim reply text when
 * the prompt is an exact-reply instruction, else null.
 */
export function classifyChatIntent(prompt, task = {}) {
  const text = String(prompt ?? '').trim();
  const exact = exactReplyText(text);
  if (exact !== null) return { chat: true, exact, reason: 'exact-reply prompt' };
  if (!text || text.length > 500) return { chat: false, exact: null, reason: 'empty or long prompt' };
  if (task.coding || task.outputFile || task.recon || (task.urls?.length ?? 0) > 0) {
    return { chat: false, exact: null, reason: 'task classifiers saw work' };
  }
  if (CONTINUATION.test(text)) return { chat: false, exact: null, reason: 'continuation' };
  if (needsCurrentFacts(text)) return { chat: false, exact: null, reason: 'current facts need search' };
  if (GREETING.test(text)) return { chat: true, exact: null, reason: 'greeting' };
  if (ACTION_OPENING.test(text) || DIAGNOSIS_OPENING.test(text)) return { chat: false, exact: null, reason: 'action opening' };
  if (WORKSPACE_REF.test(text)) return { chat: false, exact: null, reason: 'workspace reference' };
  if (QUESTION_OPENING.test(text) || /\?\s*$/.test(text)) {
    return { chat: true, exact: null, reason: 'question with no workspace reference' };
  }
  // A short conversational statement ("I am tired", "that was
  // funny") with no work verb and no workspace reference is chat.
  // Anything longer or multi-sentence is treated as a task/context
  // paste and keeps the full path.
  if (text.length <= 160 && !/[.!?]\s+\S/.test(text) &&
      /^(?:i\b|i'm\b|that\b|this is\b|it is\b|it's\b|you\b|we\b|my\b|wow\b|oh\b|hmm\b)/i.test(text)) {
    return { chat: true, exact: null, reason: 'short conversational line' };
  }
  return { chat: false, exact: null, reason: 'not plain chat' };
}

/** The note a plain-chat turn carries: answer only, no tool work. */
export const CHAT_ONLY_NOTE =
  '[Chat] This is plain chat, not a task. Answer in text only: do not call tools, do not create or edit files, do not run commands or checks. Just reply to what was said.';

/** Handed back when a chat reply tries to call tools anyway. */
export const CHAT_TOOL_CORRECTION =
  '[Chat] No tool ran: this is plain chat and the answer is text only. Do not call tools, write files, or run checks. Reply with the answer itself, nothing else.';
