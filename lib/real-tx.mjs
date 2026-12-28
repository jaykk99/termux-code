/**
 * Simulation -> real transaction test state.
 *
 * Owner report (2026-12-23): after the simulation passed and all modules
 * were written, the run stopped without running the real transaction test
 * and without saying anything about it. A passed simulation is NOT a real
 * transaction. This module keeps the two states separate from recorded
 * facts only (tool commands/results, never model prose):
 *
 *   simulation:      not_run | verified | failed
 *   realTransaction: not_run | sent | confirmed | failed
 *
 * It also provides the plain before/after lines printed around a real
 * transaction test command and the finish-gate issue when the real
 * transaction did not run. No real funds are ever sent by this module or
 * its helpers; tests use a local chain, testnet or dry-run stub.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const REAL_TX_STATES = Object.freeze(['not_run', 'sent', 'confirmed', 'failed']);
export const SIMULATION_STATES = Object.freeze(['not_run', 'verified', 'failed']);

const clean = (value, max = 220) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const TX_HASH_RE = /0x[0-9a-fA-F]{64}/;
const BTC_TX_RE = /\b[0-9a-fA-F]{64}\b/;
const SOL_TX_RE = /\b[1-9A-HJ-NP-Za-km-z]{80,90}\b/;
const ADDRESS_RE = /\b0x[0-9a-fA-F]{40}\b/;
const URL_RE = /https?:\/\/[^\s'"`<>]+/;
const LOCAL_TEST_RUNNER_RE = /\bnode\s+--test\b|\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:jest|vitest|mocha|pytest)\b|\bnode\s+\S*\.(?:test|spec)\.[cm]?[jt]sx?\b/i;
const BTC_CMD_RE = /\bbitcoin-cli\b[\s\S]*\b(?:sendrawtransaction|sendtoaddress|sendmany|gettransaction|getrawtransaction)\b|\b(?:sendrawtransaction|sendtoaddress|sendmany)\b/i;
const SOL_CMD_RE = /\b(?:solana|solana-test-validator|spl-token)\b[\s\S]*\b(?:transfer|send|airdrop|confirm|signature|tx)\b|\bsolana\s+(?:transfer|confirm|airdrop)\b/i;

const SIM_WORD_RE = /\b(?:simulat\w*|dry[- ]?run|paper\s+(?:trade|tx|transaction)|mock\s+(?:run|test|tx|transaction))\b/i;
const REAL_TX_ASK_RE = /\b(?:real|actual|live|on[- ]?chain|mainnet)\s+(?:transaction|tx)\b|\breal[-_ ]?(?:transaction|tx)\b|\b(?:send|broadcast|submit|execute)\s+(?:a\s+)?(?:real\s+)?(?:transaction|tx)\b|\b(?:transaction|tx)[-_. ]?test\b/i;
const CHAIN_CONTEXT_RE = /\b(?:wallet|blockchain|on[- ]?chain|testnet|local[- ]?chain|sepolia|ethereum|eth|bitcoin|btc|crypto|rpc|nonce|gas|receipt|broadcast|transfer)\b/i;

/** True when the user's request asks for a real transaction test (and,
 * usually, a simulation before it). A plain simulation demo is not
 * enough: it must ask for a real/actual transaction, send/broadcast, or
 * a transaction test with simulation or chain context. */
export function requestsRealTransactionTest(prompt = '') {
  const text = String(prompt ?? '');
  if (!REAL_TX_ASK_RE.test(text)) return false;
  if (/\b(?:real|actual|live|on[- ]?chain)\s+(?:transaction|tx)\s+(?:test|run|check)\b/i.test(text) ||
      /\b(?:run|do|execute|perform)\s+(?:a\s+)?(?:real|actual|live)\s+(?:transaction|tx)\s+(?:test)?\b/i.test(text)) return true;
  if (SIM_WORD_RE.test(text)) return true;
  return CHAIN_CONTEXT_RE.test(text);
}

/** True when the command looks like a simulation/mock/dry-run test. */
export function isSimulationCommand(command = '') {
  const text = String(command ?? '');
  return /\b(?:simulat\w*|sim|dry[- ]?run|mock\w*|paper|fake|stub)\b/i.test(text);
}

/** True when the command looks like a real-transaction test command.
 * A simulation-only command never qualifies unless it explicitly says
 * "real tx/transaction". */
export function isRealTxCommand(command = '') {
  const text = String(command ?? '');
  if (!text) return false;
  // A local test suite run is never a real transaction, even if its filename
  // or fixture output says "transaction" or "confirmed".
  if (LOCAL_TEST_RUNNER_RE.test(text)) return false;
  const explicit = /\breal[-_ ]?(?:tx|transaction)\b|\b(?:send|broadcast|submit|execute)[-_ ]?(?:real[-_ ]?)?(?:tx|transaction)\b|\b(?:tx|transaction)[-_. ]?(?:test|send|run|execute|broadcast|submit)\b/i.test(text);
  const chainCmd = BTC_CMD_RE.test(text) || SOL_CMD_RE.test(text);
  if ((explicit || chainCmd) && !(isSimulationCommand(text) && !/\breal[-_ ]?(?:tx|transaction)\b/i.test(text))) return true;
  if (isSimulationCommand(text)) return false;
  const txWord = /\b(?:tx|txid|transaction|transfer|send|broadcast|receipt|nonce|signature|sendrawtransaction|sendtoaddress)\b/i.test(text);
  const chainWord = /\b(?:local[- ]?chain|testnet|sepolia|anvil|hardhat|ganache|rpc|bitcoin|btc|bitcoind|regtest|solana|sol|devnet|lamports?)\b|(?:127\.0\.0\.1|localhost):\d+/i.test(text);
  return txWord && chainWord;
}

/** Chain family for a command/output pair, or null when unknown. */
export function detectTxChain(text = '') {
  const s = String(text ?? '');
  if (/\b(?:bitcoin|bitcoind|bitcoin-cli|btc|regtest|testnet3|satoshi|sats|txid)\b/i.test(s)) return 'btc';
  if (/\b(?:solana|solana-test-validator|spl-token|lamports?|devnet|signature)\b/i.test(s)) return 'sol';
  if (/\b(?:ethereum|eth|evm|wei|gwei|sepolia|anvil|hardhat|ganache|nonce)\b|0x[0-9a-fA-F]{40,64}/i.test(s)) return 'evm';
  return null;
}

/** First transaction hash in a text, or null. Each chain uses its own format. */
export function extractTxHash(text = '', { chain = null } = {}) {
  const body = String(text ?? '');
  const family = chain || detectTxChain(body);
  if (family === 'btc') return BTC_TX_RE.exec(body)?.[0] ?? null;
  if (family === 'sol') return SOL_TX_RE.exec(body)?.[0] ?? null;
  if (family === 'evm') return TX_HASH_RE.exec(body)?.[0] ?? null;
  return TX_HASH_RE.exec(body)?.[0] ?? null;
}

/** True when output shows the transaction was confirmed/mined under its chain rules. */
export function hasConfirmationEvidence(text = '', { chain = null } = {}) {
  const body = String(text ?? '');
  const family = chain || detectTxChain(body);
  if (family === 'btc') {
    const conf = /\bconfirmations?\s*[:=]?\s*(\d+)/i.exec(body);
    if (conf) return Number(conf[1]) >= 1;
    return /\b(?:block\s*hash|block_hash|blockHash|block\s*height|blockheight)\b\s*[:=]?\s*(?:0x)?[0-9a-zA-Z]{6,}/i.test(body);
  }
  if (family === 'sol') {
    const status = /\bstatus\s*[:=]?\s*["']?(finalized|confirmed|processed)\b/i.exec(body);
    if (status) return status[1].toLowerCase() !== 'processed';
    const conf = /\bconfirmations?\s*[:=]?\s*(\d+)/i.exec(body);
    if (conf) return Number(conf[1]) >= 1;
    // A bare "confirmed" is the standard solana confirm CLI line; other
    // chain words still need slot/block evidence.
    return /\b(?:finalized|confirmed|in block|slot\s+\d+|blockhash|block height)\b/i.test(body);
  }
  // EVM: text alone never confirms. A real receipt must be read from
  // chain (verifyEvmReceipt) and passed as receiptProof to classify.
  return false;
}

/** RPC URL named in the command/output (or a local RPC URL), or null. */
export function extractRpcUrl(command = '', result = '') {
  const text = `${command}\n${result}`;
  const tagged = /\b(?:--rpc(?:-url)?|rpc(?:Url)?|rpc_url|provider)\s*[:=]?\s*["']?(https?:\/\/[^\s'"`<>]+)/i.exec(text);
  if (tagged) return tagged[1].replace(/[.,;)]+$/, '');
  const local = /(https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/[^\s'"`<>]*)?)/i.exec(text);
  return local ? local[1].replace(/[.,;)]+$/, '') : null;
}

/** Read an EVM transaction receipt from chain and verify success + mined
 *  block + matching real hash. Text output alone is never trusted. */
export async function verifyEvmReceipt({ rpcUrl = null, txHash = '', fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const hash = String(txHash || '').trim();
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) {
    return { confirmed: false, error: 'a real EVM tx hash must be 0x plus 64 hex' };
  }
  if (!rpcUrl || !/^https?:\/\//i.test(String(rpcUrl))) {
    return { confirmed: false, error: 'no RPC URL to read the receipt from chain' };
  }
  if (typeof fetchImpl !== 'function') return { confirmed: false, error: 'no fetch available to read the receipt' };
  let res;
  try {
    res = await fetchImpl(String(rpcUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [hash] }),
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch (err) {
    return { confirmed: false, error: `receipt RPC failed: ${clean(err?.message || err, 120)}` };
  }
  if (res && res.ok === false) return { confirmed: false, error: `receipt RPC HTTP ${res.status || 'error'}` };
  let json;
  try { json = await res.json(); } catch { return { confirmed: false, error: 'receipt RPC returned invalid JSON' }; }
  if (json?.error) return { confirmed: false, error: `receipt RPC error: ${clean(json.error.message || json.error, 120)}` };
  const receipt = json?.result;
  if (!receipt || typeof receipt !== 'object') {
    return { confirmed: false, error: 'no on-chain receipt found for this tx hash' };
  }
  const receiptHash = String(receipt.transactionHash ?? receipt.hash ?? '').trim();
  if (!/^0x[0-9a-f]{64}$/i.test(receiptHash) || receiptHash.toLowerCase() !== hash.toLowerCase()) {
    return { confirmed: false, error: 'receipt transactionHash does not match the reported tx hash' };
  }
  const rawStatus = receipt.status;
  const statusOk = rawStatus === 1 || rawStatus === true ||
    (typeof rawStatus === 'string' && ['0x1', '0x01', '1'].includes(rawStatus.toLowerCase()));
  if (!statusOk) {
    return { confirmed: false, error: rawStatus === undefined || rawStatus === null ? 'receipt has no success status' : 'receipt status is not success' };
  }
  const rawBlock = receipt.blockNumber;
  let blockNumber = null;
  if (typeof rawBlock === 'number' && Number.isInteger(rawBlock) && rawBlock > 0) blockNumber = rawBlock;
  else if (typeof rawBlock === 'string' && /^0x[0-9a-f]+$/i.test(rawBlock)) {
    const n = Number.parseInt(rawBlock, 16);
    if (Number.isSafeInteger(n) && n > 0) blockNumber = n;
  }
  if (blockNumber === null) return { confirmed: false, error: 'receipt has no mined blockNumber' };
  return {
    confirmed: true, chain: 'evm', txHash: receiptHash, status: '0x1', blockNumber,
    receipt, source: String(rpcUrl),
  };
}

/** Plain first real error line from a failed command output. */
export function extractRealError(output = '') {
  const lines = String(output ?? '').split(/\r?\n/)
    .map((l) => l.replace(/^exit \d+\s*/, '').trim())
    .filter((l) => l && l !== '(no output)' && !/^Command (?:timed out|interrupted|not started|stopped|terminated)/i.test(l));
  const picked = lines.find((l) => /\b(?:error|failed|failure|revert|insufficient|nonce|refused|rejected|denied|cannot|timeout|timed out|econn|enoent|not found|exception)\b/i.test(l))
    || lines[0] || '';
  return clean(picked.replace(/^(?:Error|ERROR):\s*/, ''), 200);
}

function scriptPathFromCommand(command = '') {
  const m = /(?:^|[\s;&|])(?:node|tsx|ts-node|python3?|sh|bash)\s+(?:\.\/)?([\w./-]+\.(?:mjs|cjs|js|ts|py|sh))\b/.exec(String(command ?? ''));
  return m ? m[1] : null;
}

function detailsFromText(text = '', command = '') {
  const body = String(text ?? '');
  const tx = /\b(?:--to|to|destination|recipient)\s*[:=]?\s*(0x[0-9a-fA-F]{40})\b/i.exec(body);
  const address = tx?.[1] || ADDRESS_RE.exec(body)?.[0] || null;
  const url = (/\b(?:--rpc|rpc(?:Url)?|rpc_url|provider)\s*[:=]?\s*(https?:\/\/[^\s'"`<>]+)/i.exec(body)?.[1]) ||
    URL_RE.exec(body)?.[0] || null;
  const value = /\b(?:--value|value(?:Eth)?|amount|send)\s*[:=]?\s*['"]?([\d.,]+)\s*(ETH|wei|gwei|USDC|MATIC|POL)?/i.exec(body);
  const amountText = value ? `${value[1]} ${value[2] || 'ETH'}` : null;
  const chain = /\b(sepolia|ethereum|mainnet|base|polygon|arbitrum|optimism|local[- ]?chain|anvil|hardhat|ganache|testnet|bitcoin|btc|regtest|solana|devnet)\b/i.exec(body)?.[1] || null;
  const local = url && /(?:127\.0\.0\.1|localhost)/i.test(url);
  const where = url
    ? `${url}${local ? ' (local test chain — no real funds)' : chain ? ` (${chain})` : ' (test chain)'}`
    : chain
      ? `${chain} (test chain — no real funds)`
      : 'the local test chain/RPC configured by the test script (no real funds)';
  const to = address || (() => {
    const script = scriptPathFromCommand(command);
    return script ? `the destination set by ${script}` : 'the destination set by the test command';
  })();
  return {
    what: amountText ? `${amountText} (test funds)` : 'a test transaction',
    to,
    where,
    address,
    rpcUrl: url,
    chain,
    isLocal: Boolean(local),
  };
}

/** Details for what the test will send and where. Reads at most one
 * small referenced script for an address/RPC/value; never prints the
 * script text or any key material. */
export async function describeRealTxCommand(command = '', { root = null } = {}) {
  let scriptText = '';
  const rel = scriptPathFromCommand(command);
  if (root && rel) {
    try {
      const abs = path.resolve(root, rel);
      const rootAbs = path.resolve(root);
      if (abs.startsWith(rootAbs + path.sep)) {
        const st = await fs.stat(abs);
        if (st.isFile() && st.size <= 200_000) {
          scriptText = (await fs.readFile(abs, 'utf8')).slice(0, 60_000);
        }
      }
    } catch { /* details still come from the command line */ }
  }
  return { ...detailsFromText(`${command}\n${scriptText}`, command), command: clean(command, 240), script: rel };
}

/** Plain line printed BEFORE the real transaction test command runs. */
export function realTxBeforeLine(details = {}, command = '') {
  const d = details || {};
  const cmd = clean(d.command || command, 200);
  return `Real transaction test: about to send ${d.what || 'a test transaction'} to ${d.to || 'the destination set by the test command'} via ${d.where || 'the local test chain/RPC configured by the test script'}. Command: ${cmd}. Local test chain/testnet or dry-run stub only; no owner funds.`;
}

/** Classify one finished real transaction test command from its result. */
export function classifyRealTxResult({ command = '', result = '', ok = true, receiptProof = null } = {}) {
  const output = String(result ?? '');
  const exit = /^exit (\d+)/.exec(output);
  const code = exit ? Number(exit[1]) : null;
  const failed = ok === false || (code !== null && code !== 0) ||
    /^Command (?:timed out|interrupted|not started|stopped|terminated)/i.test(output);
  const chain = detectTxChain(`${command}\n${output}`);
  const txHash = extractTxHash(output, { chain });
  if (failed) {
    const error = extractRealError(output) || `the real transaction command failed${code !== null ? ` (exit ${code})` : ''}`;
    const afterLine = `Real transaction failed: ${error}.`;
    return { state: 'failed', txHash, error, afterLine, exitCode: code };
  }
  if (!txHash) {
    const error = 'the command exited 0 but printed no transaction hash, so the real transaction was not proven';
    return { state: 'failed', txHash: null, error, afterLine: `Real transaction failed: ${error}.`, exitCode: code };
  }
  const proofHash = String(receiptProof?.txHash || '').toLowerCase();
  const confirmed = chain === 'evm'
    ? Boolean(receiptProof?.confirmed === true && receiptProof?.chain === 'evm' &&
      /^0x[0-9a-f]{64}$/i.test(proofHash) && proofHash === txHash.toLowerCase())
    : hasConfirmationEvidence(output, { chain });
  const afterLine = confirmed
    ? `Real transaction confirmed: tx hash ${txHash}.`
    : `Real transaction sent: tx hash ${txHash}.`;
  return {
    state: confirmed ? 'confirmed' : 'sent', txHash, error: null, afterLine, exitCode: code,
    ...(chain === 'evm' ? { receiptProof: confirmed ? receiptProof : null } : {}),
  };
}

/** Classify a finished real command, then read the EVM receipt from
 *  chain before allowing confirmed. Text or a fake hash stays sent. */
export async function confirmRealTxResult({ command = '', result = '', ok = true, rpcUrl = null, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const initial = classifyRealTxResult({ command, result, ok });
  if (initial.state !== 'sent') return initial;
  const chain = detectTxChain(`${command}\n${result}`);
  if (chain !== 'evm') return initial;
  const url = rpcUrl || extractRpcUrl(command, result);
  const proof = await verifyEvmReceipt({ rpcUrl: url, txHash: initial.txHash, fetchImpl, timeoutMs });
  if (!proof.confirmed) return initial;
  return classifyRealTxResult({ command, result, ok, receiptProof: proof });
}

/** Plain line printed AFTER the real transaction test command finishes. */
export function realTxAfterLine(state = {}) {
  if (state.afterLine) return state.afterLine;
  if (state.state === 'confirmed' || state.state === 'sent') {
    return `Real transaction ${state.state}: tx hash ${state.txHash || 'unknown'}.`;
  }
  if (state.state === 'failed') return `Real transaction failed: ${state.error || 'unknown error'}.`;
  return 'Real transaction test did not run.';
}

function explicitState(value, allowed) {
  const v = clean(value, 20).toLowerCase();
  return allowed.includes(v) ? v : null;
}

/**
 * Derive the separate simulation / real transaction states from recorded
 * facts: explicit runtime `metrics.realTx` plus summary checks and report
 * steps. Never reads model prose as proof. Pure.
 */
export function deriveRealTxState({ prompt = '', metrics = {} } = {}) {
  const explicit = metrics && typeof metrics.realTx === 'object' && metrics.realTx ? metrics.realTx : {};
  const fullPrompt = String(prompt || metrics.reportPrompt || explicit.prompt || '');
  const required = explicit.required === true || requestsRealTransactionTest(fullPrompt);
  const checks = Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [];
  const steps = Array.isArray(metrics.reportSteps) ? metrics.reportSteps : [];

  let simulation = explicitState(explicit.simulation, ['verified', 'failed']);
  let simError = clean(explicit.simulationError || '', 200) || null;
  if (!simulation) {
    simulation = 'not_run';
    for (const check of checks) {
      if (!check?.command || !isSimulationCommand(check.command)) continue;
      if (check.status === 'passed') { simulation = 'verified'; simError = null; break; }
      if (check.status === 'failed') simulation = 'failed';
    }
    if (simulation !== 'verified') {
      for (const step of steps) {
        if (!['bash', 'run_tests', 'process'].includes(String(step?.tool || ''))) continue;
        const target = String(step.target || '');
        const result = String(step.result || '');
        const looksSim = isSimulationCommand(target) || /\bSIMULATION\b/.test(result);
        if (!looksSim || isRealTxCommand(target)) continue;
        const okStep = step.ok === true && !/\bfailed\b|\bexit [1-9]\d*/.test(result);
        if (okStep) { simulation = 'verified'; simError = null; break; }
        simulation = 'failed';
        simError = simError || extractRealError(result) || 'the simulation command failed';
      }
    }
  }

  let realTx = explicitState(explicit.realTx, ['sent', 'confirmed', 'failed']) || 'not_run';
  let txHash = extractTxHash(explicit.txHash || '') || clean(explicit.txHash || '', 80) || null;
  let error = clean(explicit.error || '', 220) || null;
  if (realTx === 'not_run') {
    for (const step of steps) {
      if (!['bash', 'run_tests', 'process'].includes(String(step?.tool || ''))) continue;
      const target = String(step.target || '');
      const result = String(step.result || '');
      if (isSimulationCommand(target) && !/\breal[-_ ]?(?:tx|transaction)\b/i.test(target)) continue;
      if (!isRealTxCommand(target)) continue;
      if (step.ok === true && !/\bfailed\b/.test(result)) {
        const chain = detectTxChain(`${target}\n${result}`);
        const hash = extractTxHash(result, { chain });
        if (hash) {
          txHash = hash;
          realTx = hasConfirmationEvidence(result, { chain }) ? 'confirmed' : 'sent';
          error = null;
        } else {
          realTx = 'failed';
          error = 'the command exited 0 but printed no transaction hash, so the real transaction was not proven';
        }
      } else {
        realTx = 'failed';
        error = extractRealError(result) || 'the real transaction command failed';
      }
    }
  }
  if (realTx === 'failed' && !error) error = 'the real transaction test failed';
  return {
    required,
    simulation,
    simulationVerified: simulation === 'verified',
    realTx,
    txHash,
    error: simError && simulation !== 'verified' ? simError : error,
    beforeLine: clean(explicit.beforeLine || '', 300) || null,
    afterLine: clean(explicit.afterLine || '', 300) || null,
  };
}

/** One final-report line with both separate states. */
export function realTxReportLine(state = {}) {
  const sim = state.simulation === 'verified'
    ? 'simulation verified'
    : state.simulation === 'failed'
      ? 'simulation failed'
      : 'simulation not verified';
  let real;
  if (state.realTx === 'sent') real = `real transaction sent (tx hash ${state.txHash || 'unknown'})`;
  else if (state.realTx === 'confirmed') real = `real transaction confirmed (tx hash ${state.txHash || 'unknown'})`;
  else if (state.realTx === 'failed') real = `real transaction failed (${state.error || 'unknown error'})`;
  else real = `real transaction not run${state.error ? ` (did NOT run: ${state.error})` : ' (did NOT run)'}`;
  return `Real transaction: ${sim} — ${real}`;
}

/** Finish-gate issue when the real transaction flow is required and
 * either the simulation or the real transaction is not complete.
 * Returns null when it passes or is not required. */
export function realTxFinishIssue(state = {}) {
  if (!state.required) return null;
  if (state.simulation !== 'verified') {
    return {
      code: 'simulation_unverified',
      item: 'real transaction test: simulation is not verified',
      reason: state.simulation === 'failed'
        ? `the simulation test failed${state.error ? `: ${state.error}` : ''}; the real transaction step did not run`
        : 'the simulation test has not passed yet, so the real transaction step did not run',
    };
  }
  if (state.realTx === 'not_run') {
    return {
      code: 'real_transaction_not_run',
      item: 'real transaction test: did NOT run',
      reason: 'the real transaction test did not run after the simulation; no transaction was sent and no transaction hash was recorded',
    };
  }
  if (state.realTx === 'failed') {
    return {
      code: 'real_transaction_failed',
      item: 'real transaction test: failed',
      reason: `the real transaction test failed: ${state.error || 'unknown error'}`,
    };
  }
  return null;
}

/** Plain next action for progress lines. */
export function realTxNextLine(state = {}) {
  if (!state.required) return '';
  if (state.simulation !== 'verified') {
    return 'run the simulation test labelled SIMULATION and confirm it passes, then run the real transaction test.';
  }
  if (state.realTx === 'not_run') {
    return 'run the real transaction test against the local chain or testnet stub and report the transaction hash or the real error.';
  }
  if (state.realTx === 'failed') {
    return 'fix the real transaction test error, then run the real transaction test again.';
  }
  if (state.realTx === 'sent') {
    return 'confirm the transaction receipt if the test prints one, then report the transaction hash and finish.';
  }
  return 'report the confirmed transaction hash and finish.';
}

/** Plain words for the model when the real transaction step is missing. */
export function realTxNudge(state = {}) {
  return [
    '[Real transaction test] The task requires a simulation test and then a real transaction test.',
    'A passed simulation NEVER counts as the real transaction.',
    `Current state: simulation ${state.simulation === 'verified' ? 'verified' : state.simulation === 'failed' ? 'failed' : 'not verified'}; real transaction ${state.realTx === 'not_run' ? 'NOT run' : state.realTx}.`,
    `Next: ${realTxNextLine(state)}`,
    'Run the real transaction test as its own shell command against a local chain, testnet or dry-run stub (no owner funds, no keys). The runtime prints what it will send and where before it starts, and prints the transaction hash on success or the real error on failure.',
    'If it cannot run, stop and say plainly that the real transaction did NOT run and why. Do not finish as done, verified or complete while the real transaction has not run.',
  ].join(' ');
}
