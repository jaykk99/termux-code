/**
 * Early verified finish: when the harness itself re-ran the tests
 * after an edit and they pass, a narrow fix task is done. Live
 * 2026-12-23: a one-line fix landed and tests passed, then the
 * model spent minutes marking todos complete and never finished
 * inside 180s. The harness verdict is the finish signal; no extra
 * model step is bought to agree with it. Narrow on purpose:
 * multi-part asks (add/build/also...) keep the model loop.
 */
export function earlyFinishDecision({ prompt = '', harnessVerifyPassed = false, changedSize = 0, blocked = false, outputFile = null, pendingChecks = 0 } = {}) {
  if (!harnessVerifyPassed || changedSize < 1 || blocked || outputFile || pendingChecks > 0) return { finish: false, reason: 'no harness verdict' };
  // Harness notes appended to the user text (execution mode etc.)
  // contain words like "repair" and must not classify the task.
  const p = String(prompt).replace(/\[(?:Execution mode|Plan|Local preflight|Workflow)[^\n]*/g, '');
  if (p.length > 600) return { finish: false, reason: 'long prompt, may be multi-part' };
  const fixTask = /\b(?:fix|debug|failing|broken|bug|error|repair)\b/i.test(p);
  const multiPartFix = /\b(?:also|additionally|and add|and build|and create|and implement|then add|then build)\b/i.test(p) || /\b(?:add|build|create|implement)\b[^.]*,\s*(?:update|run|create|build|add)\b[^.]*\band\b/i.test(p);
  // Small self-contained create task with its own test/check command:
  // once the check passed after the last edit, the harness verdict ends
  // the turn instead of buying more model steps that rewrite the file.
  // Multi-part asks and open deliverables keep the model loop.
  // Require a concrete check command in the ask: "Build X and check it" is
  // open-ended and keeps the model loop until its own final answer.
  const concreteCheck = /(?:node\s+--test\b|node\s+\S+\.(?:mjs|cjs|js)\b|npm\s+(?:test|run\s+test)\b|python3?\s+\S+\.py\b|pytest\b|bash\s+\S+\.sh\b)/i.test(p);
  const createTask = p.length <= 600 &&
    /^\s*(?:create|write|build|make|implement)\b/i.test(p) &&
    concreteCheck &&
    !/\b(?:more features?|multiple pages?|all of the following|and then add)\b/i.test(p);
  const multiPartCreate = /\b(?:also|additionally|more features?|multiple pages?|all of the following|and then add)\b/i.test(p) ||
    /\b(?:and|then)\s+(?:add|build|create|implement)\b(?!\s*\()/i.test(p);
  if (!fixTask && !createTask) return { finish: false, reason: 'not a fix or small create task' };
  if (createTask) {
    if (multiPartCreate) return { finish: false, reason: 'multi-part ask' };
    return { finish: true, reason: 'harness tests pass after edit on a small create task' };
  }
  if (multiPartFix) return { finish: false, reason: 'multi-part ask' };
  return { finish: true, reason: 'harness tests pass after edit on a narrow fix task' };
}

const TEST_COMMAND = /^(?:npm (?:test|run test)|node --test\b.*|run_tests|yarn test|pnpm test)$/;
/**
 * Pending-check clear by coverage: a full-suite pass covers pending
 * checks that are the same suite under another spelling (npm test vs
 * node --test vs run_tests, focused file runs included). It never
 * clears lint/build/other commands. Returns keys safe to delete.
 */
export function coveredPendingChecks(pendingKeys, passedCommand) {
  const passed = String(passedCommand ?? '').trim();
  if (!/^(?:npm (?:test|run test)|node --test(?:\s+\S+)?|run_tests|yarn test|pnpm test)$/.test(passed)) return [];
  const focused = passed.match(/^node --test\s+(\S+)$/)?.[1];
  return [...pendingKeys].filter((k) => {
    const key = String(k).trim();
    if (!TEST_COMMAND.test(key)) return false;
    if (!focused) return true;
    const pendingFile = key.match(/^node --test\s+(\S+)$/)?.[1];
    return !pendingFile || focused === pendingFile || focused.startsWith(pendingFile) || pendingFile.startsWith(focused.replace(/\.test\.(?:mjs|cjs|js)$/, ''));
  });
}

/**
 * Suspect-file guard for trust-harness-verify: tests passing after
 * the model edited the tests themselves (when not asked to), or a
 * sprawling change, must go through self-check, not early finish.
 */
export function suspectChangedFiles(changedFiles = [], prompt = '') {
  const files = [...changedFiles].map(String);
  const asksTests = /\btests?\b/i.test(prompt) && /\b(?:write|add|update|fix)\b[^.]*\btests?\b/i.test(prompt);
  const testEdits = files.filter((f) => /\.test\.|\.spec\.|(?:^|\/)tests?\//.test(f));
  if (testEdits.length && !asksTests) return testEdits;
  if (files.length > 8) return files;
  return [];
}
