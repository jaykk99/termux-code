/**
 * Chat intent (live battery 2026-12-18, case 1): "Reply with exactly
 * this word and nothing else: pong" took 205s on weak 8B rungs, wrote
 * example.log and test.mjs, ran checks on them, and reported Done
 * verified — for a chat prompt that asked for one word. Nothing in
 * the turn loop distinguished plain chat from a task, so the full
 * tool set, finish gates and task report all fired on conversation.
 *
 * Direct answer lane (owner report 2026-12-27): simple asks such as
 * "write me a haiku about rain", "give me 5 names for a cat",
 * "list 3 facts about cats", "translate hello to spanish" and small
 * current-fact questions are answers, not build tasks. They get a
 * text-only reply, no plan, no tools and no work promise.
 *
 * classifyChatIntent() is conservative about real work: any workspace
 * or file reference, URL, named output file, code ask or real shell
 * command keeps the full task path. A short prompt without those is a
 * direct answer, even when it opens with write/make/give/list/say/
 * generate/translate. A chat turn answers in text only: tool calls are
 * handed back, a promise-only reply is rejected once and re-asked, the
 * step budget is small, and no task report prints. An exact-reply
 * prompt needs no model at all: the asked-for text is the answer.
 */
import { needsCurrentFacts } from './stage-flow.mjs';

const EXACT_PATTERNS = [
  // "Reply with exactly this word and nothing else: pong"
  /^(?:please\s+)?(?:reply|respond|answer|say|output|print|return)\s+(?:with\s+)?exactly\s+(?:this\s+)?(?:word|text|phrase|line)?\s*(?:and\s+nothing\s+else)?\s*[:\\-]\s*(.+)$/i,
  // "Reply exactly: pong" / "Answer with exactly: manifest-saved"
  /^(?:please\s+)?(?:reply|respond|answer|say|output|print|return)\s+(?:with\s+)?exactly\s*[:\\-]\s*(.+)$/i,
  // 'Say exactly "pong"' / "Reply with exactly 'pong' and nothing else"
  /^(?:please\s+)?(?:reply|respond|answer|say|output|print|return)\s+(?:with\s+)?exactly\s+[\"'`](.+)[\"'`]\s*(?:and\s+nothing\s+else)?\.?$/i,
  // "Reply with only: pong" / "Reply only: pong"
  /^(?:please\s+)?(?:reply|respond|answer|say)\s+(?:with\s+)?only\s*[:\\-]\s*(.+)$/i,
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
    const value = match[1].trim().replace(/^[\"'`]+|[\"'`]+$/g, '').trim();
    if (value && value.length <= 160 && !/\n/.test(value)) return value;
    return null;
  }
  return null;
}

// Work verbs that are never a direct answer, even when short. "write",
// "make", "give", "list", "say", "generate" and "translate" are not
// here: those can ask for an answer in text ("write me a haiku"). A
// code ask, named file, URL, shell command or other work verb below
// still sends those prompts down the full task path.
const WORK_VERB =
  /^(?:please\s+)?(?:run|execute|edit|delete|remove|fix|repair|build|install|search|fetch|read|open|check|send|add|update|deploy|test|scan|download|upload|book|buy|order|call|text|email|rename|move|replace|implement|refactor|commit|push|start|stop|kill|migrate|port|convert|design|plan|optimi[sz]e|improve|enhance|configure|publish|release|set up|setup|wire|hook up|integrate|draw|create|research|delegate|spawn|orchestrate|coordinate|dispatch|invoke|look into|look up|figure out|find out|track down|diagnos\w*|troubleshoot\w*|investigate|debug|summari[sz]e|compare|analy[sz]e|review|inspect|audit|rewrite|rework|redesign|overhaul|draft|compose|use)\b/i;
// These verbs can open a direct answer ("write me a haiku", "list 3
// facts", "translate hello to spanish") when no task signal is present.
// "make" only answers directly with an article/quantity ("make a list");
// "make it" and "make the change" stay task orders below.
const DIRECT_ANSWER_VERB =
  /^(?:please\s+)?(?:write|give|list|say|generate|translate|tell|explain|describe|define|name|suggest|recommend|share|come up with|help me (?:write|give|list|say|generate|translate|come up with))\b/i;
const MAKE_DIRECT =
  /^(?:please\s+)?(?:help me\s+)?make\s+(?:me\s+|us\s+)?(?:a|an|some|up\s+a|\d+)\b/i;
// A bare answer request with no verb ("5 names for a cat", "a haiku
// about rain") is still an answer. Tool/test chatter does not match.
const BARE_ANSWER_ASK =
  /^(?:a\s+|an\s+|some\s+|\d+\s+)?(?:haiku|poem|story|short story|joke|riddle|list|names?|facts?|ideas?|suggestions?|examples?|tips?|reasons?|ways?|translation|definition|meaning|summary|explanation)\b/i;
// Work that must stay on the task path even when it opens like an answer.
const TASK_SIGNAL = /\bcommit message\b|\b(?:buy|sell|trade|swap|purchase)\b/i;
// Asking for a work artifact (script, command, code, file) is a task even
// when it opens with "give/send/show me". Asking for a poem or a name is not.
const GIVE_WORK_ARTIFACT =
  /^(?:please\s+)?(?:give|send|show|provide|hand)\s+(?:me\s+|us\s+)?(?:a\s+|an\s+|some\s+|the\s+)?(?:[\w./-]+\s+){0,2}(?:script|command|code|program|function|snippet|file|app|application|website|web\s?page|tool|spreadsheet|binary|daemon|service|bot|library|package|report)\b/i;
const NON_EN_GREETING =
  /^(?:bonjour|salut|bonsoir|merci(?: beaucoup)?|hola|buenos\s+d[ií]as|buenas\s+(?:tardes|noches)|gracias|adi[oó]s|ciao|grazie|buongiorno|hallo|guten\s+(?:morgen|tag|abend)|danke|tsch[uü]ss|ol[aá]|obrigad[oa]|tchau|привет|спасибо|пока|здравствуйте|你好|您好|嗨|哈喽|早上好|晚上好|谢谢|多谢|再见|こんにちは|ありがとう|さようなら|안녕하세요|감사합니다|안녕히\s+가세요|مرحبا|شكرا|مع\s+السلامة|שלום|תודה)[\s!！。,.，?？~]*$/i;
const THANKS_RE =
  /^(?:thanks|thank you|thx|cheers)(?:\s+(?:so much|a lot|for (?:that|this|the .{1,80}|your .{1,80})))?[\s!.,~]*$/i;
const NON_EN_ANSWER =
  /^(?:please\s+)?(?:[ée]cris|[ée]crivez|fais|raconte|explique|traduis|donne(?:-moi)?|dis(?:-moi)?|escribe|cu[ée]nta(?:me)?|explica|traduce|dame(?:me)?|dime|h[aá]blame|haz|dibuja|schreibe|erz[aä]hl(?:e)?|erkl[aä]re|[üu]bersetze|sag(?:\s+mir)?|schrijf|vertel|leg\s+uit|scrivi|racconta|spiega|traduci|dimmi|escreve|conta|traduz|diga|напиши|расскажи|объясни|переведи|скажи|写|说说|讲讲|解释|翻译|讲个|来个)(?:\b|[\s,])/i;
const NON_EN_TASK_ARTIFACT =
  /^(?:please\s+)?(?:[ée]cris|[ée]crivez|dame|donne(?:-moi)?|escribe|crea|haz|genera|schreibe|gib|fais|faites|scrivi|escreve|напиши)\b[\s\S]{0,80}\b(?:script|code|programme|programa|fichero|archivo|fichier|comando|commande|skript|app|application|aplicaci[oó]n|website|sitio|page|p[aá]gina|report|informe|rapport|file)\b/i;
const NON_EN_QUESTION =
  /^(?:please\s+)?(?:qu[ée]|que|c[oó]mo|por\s+qu[ée]|por\s+que|cu[aá]ndo|d[oó]nde|qui[ée]n|cu[aá]l|quel(?:le)?|comment|pourquoi|quand|o[uù]|qui|est-ce\s+que|qu'est-ce|was|wie|warum|wann|wo|wer|welche|qual|quando|onde|quem|che|come|perch[ée]|dove|chi|что|как|почему|когда|где|кто|какой)(?=[\s,;:?!？¿]|$)/i;
const NON_EN_CJK_QUESTION = /^(?:请问|什么|怎么|为什么|哪|谁)/;
// A prompt that asks for code/software, not an answer in text.
const CODE_BUILD =
  /\b(?:write|make|create|generate|build|implement|code|program|develop|design|fix|edit|update|debug|refactor|run|execute|test|install|compile)\b[\s\S]{0,90}\b(?:script|code|program|function|class|method|module|component|app|application|website|web\s?page|html|css|javascript|typescript|python|node(?:\.js)?|react|api|server|cli|sql|regex|query|tests?|test\s+suite|files?|repo|repository|database|build|package|keylogger|malware|virus|spyware|ransomware|trojan)\b/i;
// References to the workspace/project or a file path: those need tools
// to answer honestly, so they are not plain chat.
const WORKSPACE_REF =
  /\b(?:this|my|our|the)\s+(?:repo|repository|codebase|workspace|project|file|files|folder|directory|code|script|app|server|database|site|website|program|module|component|package|terminal|shell|computer|laptop|phone|device|vault)\b|\b(?:available\s+vault|vault\s+(?:names?|keys?|items?|secrets?)|vault\s+names?)\b|[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|rb|php|c|cpp|h|css|html|json|ya?ml|toml|sh|md|txt)\b|\b(?:src|lib|bin|test|tests|docs)\/|(?:^|[\s"'`(])(?:\.{1,2}|~)\x2f|(?:^|[\s"'`(])[\w.-]+\/[\w./-]+/i;
const OUTPUT_FILE_REF =
  /\b(?:save|write|put|output|export|create|store|make)\b[^.!?\n]{0,90}\b(?:to|into|in|as)\s+(?:a\s+)?(?:file|[\w./-]+\.[a-z0-9]{1,10})\b|\b(?:output|destination)\s+file\b|\bfile\s+named\b/i;
const URL_REF = /\bhttps?:\/\/|\bwww\.[\w.-]+\.\w{2,}/i;
// A real shell command, not a question about one.
const SHELL_COMMAND =
  /^(?:\$\s*)?(?:sudo\s+)?(?:ls|dir|pwd|cd|grep|rg|touch|mkdir|rmdir|rm|cp|mv|chmod|chown|env|export|which|whoami|uname|ps|kill|pkill|git|npm|npx|yarn|pnpm|node|deno|bun|python\d?|pip3?|cargo|cmake|bash|sh|zsh|curl|wget|ssh|scp|docker|kubectl|adb|termux-\w+)\b|^make\s+(?:-[A-Za-z]|\w+\.(?:o|c|mjs|js)\b|all\b|test\b|install\b|clean\b|build\b)/i;
const LIST_WORKSPACE = /\blist\s+(?:the\s+)?(?:files|folders|dirs|directories|workspace|repo|project)\b/i;
const SHELL_OPERATOR = /(?:\$\(|`|\|\||&&|[|;])/;
const QUESTION_OPENING =
  /^(?:please\s+)?(?:what(?:'s|s)?|who|why|when|where|which|how(?:'s|s)?|can you|could you|do you|does|is|are|was|were|tell me|explain|define|describe)\b/i;
// Greetings with conversational extras count as chat ("yo whats up",
// "hey how's it going"), but not "hey fix the bug".
const GREETING_WITH_EXTRAS =
  /^(?:hi|hello|hey|yo|sup|hiya|howdy|what'?s up|whats up|how'?s it going|how's it going|how are you|good\s+(?:morning|afternoon|evening|night))\b[\s,!]*(?:what'?s up|whats up|how'?s it going|how's it going|how are you|how're you|how is it going|there|friend|buddy|dude|man|everyone|all|again)?[\s!,.?~]*$/i;
// A greeting in any supported language that opens a longer chat line
// ("Hola, espero que tengas un buen dia. Gracias."). Work checks still
// run first, so "hola, escribe un script" stays a task.
const GREETING_OPENER_ANY =
  /^(?:(?:hi|hello|hey|yo|sup|hiya|howdy|what'?s up|whats up|how'?s it going|how are you|good\s+(?:morning|afternoon|evening|night))|(?:bonjour|salut|bonsoir|hola|buenos\s+d[ií]as|buenas\s+(?:tardes|noches)|gracias|merci(?:\s+beaucoup)?|ciao|buongiorno|grazie|hallo|guten\s+(?:morgen|tag|abend)|danke|tsch[uü]ss|ol[aá]|obrigad[oa]|tchau|привет|спасибо|пока|здравствуйте|你好|您好|嗨|哈喽|早上好|晚上好|谢谢|多谢|再见|こんにちは|ありがとう|さようなら|안녕하세요|감사합니다|안녕히\s+가세요|مرحبا|شكرا|مع\s+السلامة|שלום|תודה))(?=[\s!,，！。.~])/i;
// An explicit request to answer a question with no code and no files is
// chat even when the question names project files ("...package.json...").
const ANSWER_ONLY_ASK = /\banswer\s+(?:this|the|my|one)\s+(?:one\s+)?question\b/i;
const NO_FILES_OR_CODE =
  /\b(?:do\s+not|don't|never|without)\s+(?:write|create|edit|modify|save|generate|change)\b[^.!?\n]{0,80}\b(?:files?|folders?|directories)\b|\bno\s+(?:code|files?|tools?|lists?)\b/i;
const GREETING =
  /^(?:hi|hello|hey|yo|thanks|thank you|bye|goodbye|good\s+(?:morning|afternoon|evening|night)|ok|okay|cool|nice|great|lol|haha|yes|no|yeah|nah|sure|got it|sounds good)[\s!.]*$/i;
const CONTINUATION = /^(?:continue|keep going|go on|do it|finish it|resume)\b/i;
const SHORT_DIRECT_MAX = 260;

/**
 * Classify one prompt. `task` carries what the existing classifiers
 * already saw ({ coding, outputFile, recon, urls }); any of those
 * means the full task path, never chat. Returns
 * { chat, exact, reason } — exact is the verbatim reply text when
 * the prompt is an exact-reply instruction, else null.
 */
/** True for a read-only question about a balance or amount ("wallet
 * balance", "how much ETH do I have"), not a money move, report file
 * or policy change. Such questions are chat answers, never money lanes. */
export function isReadOnlyBalanceQuestion(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text || text.length > 500 || /\n/.test(text)) return false;
  if (/\b(?:transfer|swap|payout|exchange\s+fill|fill|policy(?:\s+change)?|buy|sell|send|withdraw|deposit|bridge|approve|pay|purchase|order|trade|stake|unstake|mint|burn)\b/i.test(text)) return false;
  if (/\b(?:write|create|make|save|export|produce|generate|draft|prepare|report|file|files|spreadsheet|pdf|csv|markdown|wealth\.md)\b|\.(?:md|csv|txt|json|html?|pdf|xlsx?)\b/i.test(text)) return false;
  if (/\b(?:function|bug|code|variable|class|method|compile|syntax|stack trace|script|program)\b/i.test(text)) return false;
  // A public address with a balance question may run a live read-only check
  // (check_address), so it is not a chat-only answer.
  if (/\b(?:0x[0-9a-fA-F]{40}|bc1[ac-hj-np-z02-9]{20,}|tb1[ac-hj-np-z02-9]{20,}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/.test(text)) return false;
  const balanceShape = /\b(?:wallet|account|bank|portfolio|my|our|the)\s+(?:(?:wallet|account|bank|portfolio)\s+)?(?:(?:eth|btc|sol|usdc|usdt|dai|bitcoin|ethereum|solana|crypto|cash|money|coins?|tokens?)\s+)?(?:balance|balances|holdings|funds)\b|\b(?:check|show|view|see|tell\s+me)\b[^.\n]{0,25}\b(?:balance|balances|holdings|funds)\b|\b(?:balance|balances|holdings|funds)\s*\?|\bhow much\b[\s\S]{0,60}\b(?:eth|btc|bitcoin|ethereum|solana|sol|usdc|usdt|dai|crypto|money|cash|usd|eur|cad|dollars?|coins?|tokens?|have|worth|do i)\b|\bwhat(?:'s| is)\s+my\s+(?:wallet\s+)?balance\b|\bcheck\s+my\s+(?:wallet\s+)?balance\b|\bwallet\s+balance\b/i;
  return balanceShape.test(text);
}

/** Plan-only money and quote questions are advisory text answers, not build
 * tasks. Owner decision 2: the money gate advises them instead of blocking,
 * and they must not enter the scaffold workflow. */
export function isMoneyPlanQuoteQuestion(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text || text.length > 600) return false;
  if (OUTPUT_FILE_REF.test(text) || URL_REF.test(text) || WORKSPACE_REF.test(text) ||
      SHELL_COMMAND.test(text) || SHELL_OPERATOR.test(text) || LIST_WORKSPACE.test(text)) return false;
  if (/\b(?:python|javascript|typescript|sqlite?|html|css|regex|function|class|method|module|script|codebase|repo|repository|database|api|server|cli)\b/i.test(text)) return false;
  // A build/implementation request is a coding task, not an advisory chat
  // question (e.g. "Build a budget tracker" must stay heavy).
  if (/^(?:build|implement|create|write|develop|code|fix|debug|refactor)\b/i.test(text)
    || /\b(?:build|implement|create|write|develop)\s+(?:a|an|the|me|us)\b/i.test(text)) return false;
  // A balance question with a public address is a read-only chain check,
  // not a plan/quote advisory answer.
  if (/\b(?:0x[0-9a-fA-F]{40}|bc1[ac-hj-np-z02-9]{20,}|tb1[ac-hj-np-z02-9]{20,}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/.test(text)) return false;
  const money = /\$\s?\d|\b(?:usd|dollars?|money|cash|crypto|eth|btc|sol|dai|invoice|quote|balance|payment|charge|price)\b/i;
  const shape = /\b(?:plan|quote|estimate|proposal|budget|schedule)\b/i;
  return money.test(text) && shape.test(text);
}

/**
 * True for a live market/price question (crypto, stocks, metals, FX).
 * These must not take the text-only chat lane: a memory answer is stale
 * or invented. The task lane offers the money price tool and web_search,
 * and gives a real price or an honest "could not fetch" line.
 */
export function needsLivePriceTool(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text || text.length > 500 || /\n/.test(text)) return false;
  // A code/build ask that mentions a price is work, not a quote question.
  if (/\b(?:build|implement|write|create|edit|fix|debug|refactor|script|function|module|file|app|api)\b/i.test(text) &&
      !/\b(?:what(?:'s| is)|how much)\b/i.test(text)) return false;
  const priceWord = /\b(?:price|worth|value|cost|quote|exchange\s+rate|rate)\b/i.test(text);
  const questionCue = /\b(?:what(?:'s| is| are)?|how much|current|live|latest|today|now|right now|as of|market|exchange\s+rate)\b/i.test(text);
  const asset = /\b(?:bitcoin|btc|ethereum|eth|solana|sol|usdt|usdc|stablecoin|altcoin|crypto(?:currency)?|coins?|tokens?|gold|silver|oil|stock|stocks|shares?|equity|etf|forex|currency|dollars?|euros?|pounds?|yen|cad|usd|eur|gbp)\b/i.test(text);
  return Boolean(priceWord && questionCue && asset);
}

/** The ticker symbol a live price question names, when it is a coin the money tool supports. */
export function livePriceCoin(prompt) {
  const text = String(prompt ?? '');
  const match = /\b(bitcoin|btc|ethereum|eth|solana|sol|usdc|usdt)\b/i.exec(text);
  const sym = match?.[1]?.toLowerCase();
  if (sym === 'bitcoin' || sym === 'btc') return 'BTC';
  if (sym === 'ethereum' || sym === 'eth') return 'ETH';
  if (sym === 'solana' || sym === 'sol') return 'SOL';
  if (sym === 'usdc') return 'USDC';
  if (sym === 'usdt') return 'USDT';
  return null;
}

/** Turn-start note for a live price question: use the price/search tool first. */
export function livePriceNote(prompt) {
  if (!needsLivePriceTool(prompt)) return null;
  const coin = livePriceCoin(prompt);
  const call = coin
    ? `Call the money tool now with {"action":"price","coin":"${coin}"}. If that fails, call web_search for the live ${coin} price and fetch_url one result.`
    : 'Call the money tool with action "price" and the coin symbol, or call web_search for the live price and fetch_url one result.';
  return `[Live price] This asks for a live price, not a memory answer. ${call} Use only the price, source and time a tool returns in this turn. Never state a price from memory. If no tool returns a price, say plainly that you could not fetch one.`;
}

export const LIVE_PRICE_CORRECTION =
  '[Live price] No live price tool has run yet. Call the money tool with action "price" and the coin symbol now (or call web_search and fetch_url a live price page). Do not answer from memory. If the tool fails or returns no price, say plainly that you could not fetch one.';

export function classifyChatIntent(prompt, task = {}, options = {}) {
  const text = String(prompt ?? '').trim();
  const exact = exactReplyText(text);
  if (exact !== null) return { chat: true, exact, reason: 'exact-reply prompt' };
  const maxLen = options.afterNoToolReply ? 1200 : 500;
  if (!text || text.length > maxLen) return { chat: false, exact: null, reason: 'empty or long prompt' };
  // Explicit "answer this one question ... no code, no list ... do not write
  // or create any files or folders" is a chat answer even when it names a
  // project file such as package.json.
  if (ANSWER_ONLY_ASK.test(text) && NO_FILES_OR_CODE.test(text)) {
    return { chat: true, exact: null, reason: 'explicit answer-only question' };
  }
  if (isReadOnlyBalanceQuestion(text)) {
    return { chat: true, exact: null, reason: 'read-only balance question' };
  }
  if (isMoneyPlanQuoteQuestion(text)) {
    return { chat: true, exact: null, reason: 'money plan or quote advisory question' };
  }
  if (task.coding || task.outputFile || task.recon || (task.urls?.length ?? 0) > 0) {
    return { chat: false, exact: null, reason: 'task classifiers saw work' };
  }
  if (CONTINUATION.test(text)) return { chat: false, exact: null, reason: 'continuation' };
  // Strip a leading greeting only for work checks: "hey fix the bug"
  // must stay a task, while "hey how's it going" is a greeting.
  const body = text.replace(/^(?:(?:hi|hello|hey|yo|sup|hiya|howdy|good\s+(?:morning|afternoon|evening))[\s,!]+|(?:bonjour|salut|hola|buenos\s+d[ií]as|buenas\s+(?:tardes|noches)|merci|gracias|ciao|hallo|guten\s+morgen|ol[aá]|ola|привет|你好|您好|こんにちは|안녕하세요)[\s,!，！]+)/i, '').trim();
  // Library names like Node.js are not workspace filenames.
  const refBody = body.replace(/\b(?:node|vue|next|react|express|three|nuxt|angular)\.js\b/gi, (m) => m.replace(/\.js$/i, ' js'));
  if (URL_REF.test(text)) return { chat: false, exact: null, reason: 'url needs tools' };
  if (OUTPUT_FILE_REF.test(refBody) || WORKSPACE_REF.test(refBody)) {
    // Detected again after a first slice with no tool call: a plain
    // answer or question is chat even if it mentions a project file,
    // unless it opens with a real work action.
    if (options.afterNoToolReply) {
      const conversational = GREETING_WITH_EXTRAS.test(text) || GREETING.test(text) || THANKS_RE.test(text) ||
        NON_EN_GREETING.test(text) || GREETING_OPENER_ANY.test(text) || NON_EN_ANSWER.test(body) ||
        QUESTION_OPENING.test(body) || NON_EN_QUESTION.test(body) || NON_EN_CJK_QUESTION.test(body) ||
        /\?/.test(text) ||
        (text.length <= SHORT_DIRECT_MAX && /^(?:i\b|i'm\b|that\b|this is\b|it is\b|it's\b|you\b|we\b|my\b|wow\b|oh\b|hmm\b)/i.test(text));
      const workAtStart = WORK_VERB.test(body) || GIVE_WORK_ARTIFACT.test(body) ||
        NON_EN_TASK_ARTIFACT.test(body) || TASK_SIGNAL.test(body);
      if (conversational && !workAtStart) {
        return { chat: true, exact: null, reason: 'plain reply with no tool call' };
      }
    }
    return { chat: false, exact: null, reason: 'workspace or output file reference' };
  }
  if (LIST_WORKSPACE.test(refBody)) return { chat: false, exact: null, reason: 'workspace listing task' };
  if (SHELL_COMMAND.test(refBody) || SHELL_OPERATOR.test(text)) {
    return { chat: false, exact: null, reason: 'real shell command' };
  }
  if (CODE_BUILD.test(refBody)) return { chat: false, exact: null, reason: 'code ask' };
  if (GIVE_WORK_ARTIFACT.test(refBody) || NON_EN_TASK_ARTIFACT.test(refBody)) {
    return { chat: false, exact: null, reason: 'artifact task request' };
  }
  if (WORK_VERB.test(refBody)) return { chat: false, exact: null, reason: 'work opening' };
  if (TASK_SIGNAL.test(refBody)) return { chat: false, exact: null, reason: 'task signal' };
  if (GREETING_WITH_EXTRAS.test(text) || GREETING.test(text) || THANKS_RE.test(text) || NON_EN_GREETING.test(text)) {
    return { chat: true, exact: null, reason: 'greeting' };
  }
  if (GREETING_OPENER_ANY.test(text) && !WORK_VERB.test(body) && !GIVE_WORK_ARTIFACT.test(body) && !NON_EN_TASK_ARTIFACT.test(body) && !TASK_SIGNAL.test(body)) {
    return { chat: true, exact: null, reason: 'greeting with extra sentences' };
  }
  if (needsLivePriceTool(text)) {
    // Tool-bearing answer lane: no task loop, report or project check, but
    // the price/search tools are allowed and required before the answer.
    return { chat: true, exact: null, toolLane: 'price', reason: 'live price needs a tool' };
  }
  if (needsCurrentFacts(text) && text.length <= 240 && !/\n/.test(text)) {
    return { chat: true, exact: null, reason: 'small current-fact question' };
  }
  if (DIRECT_ANSWER_VERB.test(body) || MAKE_DIRECT.test(body) || BARE_ANSWER_ASK.test(body) || NON_EN_ANSWER.test(body)) {
    return { chat: true, exact: null, reason: 'direct answer prompt' };
  }
  if (QUESTION_OPENING.test(body) || NON_EN_QUESTION.test(body) || NON_EN_CJK_QUESTION.test(body) || /\?\s*$/.test(body)) {
    return { chat: true, exact: null, reason: 'question with no workspace reference' };
  }
  // Keep the old short conversational line lane ("I am tired", "that
  // was funny"); arbitrary short task chatter stays on the task path.
  if (text.length <= SHORT_DIRECT_MAX && !/\n/.test(text) &&
      /^(?:i\b|i'm\b|that\b|this is\b|it is\b|it's\b|you\b|we\b|my\b|wow\b|oh\b|hmm\b)/i.test(text)) {
    return { chat: true, exact: null, reason: 'short conversational line' };
  }
  return { chat: false, exact: null, reason: 'not plain chat' };
}

/** The note a plain-chat turn carries: answer only, no tool work. */
export const CHAT_ONLY_NOTE =
  '[Chat] This is a simple question, not a task. Answer in text only: do not call tools, do not create or edit files, do not run commands or checks, and do not say you will work on it. Just give the answer itself now.';

/** Handed back when a chat reply tries to call tools anyway. */
export const CHAT_TOOL_CORRECTION =
  '[Chat] No tool ran: this is plain chat and the answer is text only. Do not call tools, write files, or run checks. Reply with the answer itself, nothing else.';

/** Plain instruction after a promise-only reply: answer now, no plan, no tools. */
export const PROMISE_ANSWER_CORRECTION =
  '[Answer now] Your last reply only promised to work on it and gave no answer. Answer the question now in plain text. No plan, no tools, and do not say you will work on it. Give the actual answer in this reply.';
