// Local software-delivery guidance only. This module cannot invoke tools,
// change permissions, select providers, or extend a turn's execution budget.
const START = '\n\n<!-- termux-code:runtime-planning:start -->\n';
const END = '\n<!-- termux-code:runtime-planning:end -->';
const LOCAL = /\b(?:my|our|this|local|current)\s+(?:local\s+)?(?:repo(?:sitory)?|codebase|workspace|project|app)\b/i;
const ENGINEERING = /\b(?:fix|implement|refactor|build|add|update|test|repair|debug)\b/i;
const EXCLUDED = /https?:\/\/|\b(?:hack|exploit|pentest|phish|malware|bypass|credential|password|secret|token|security|recon|vulnerabilit|scan|remote|external|third.party|attack|access)\w*\b/i;

export function supportsLocalPlanning(prompt) {
  const task = String(prompt ?? '');
  return LOCAL.test(task) && ENGINEERING.test(task) && !EXCLUDED.test(task);
}

export function runtimePlanning({ prompt, mode, effort, changedFiles = 0, checkFailed = false, blocked = false } = {}) {
  if (mode !== 'adaptive' || !['fast', 'balanced', 'deep'].includes(effort) || blocked || !supportsLocalPlanning(prompt)) return null;
  if (checkFailed) return { effort: 'deep', phase: 'diagnose', note: 'An existing project check failed. Use the recorded diagnostic and the relevant local diff to distinguish a regression from a baseline failure. Test the most likely cause with a focused check before trying another fix. Report the actual check status.' };
  if (changedFiles >= 2) return { effort: 'deep', phase: 'integrate', note: 'Multiple project files have changed. Check the interfaces where the changes meet, then verify each requested outcome against the diff or project checks. Revisit only the outcomes with missing or contradictory evidence.' };
  if (changedFiles === 1 && effort === 'fast') return { effort: 'balanced', phase: 'review', note: 'A local source edit has been observed. Review the change and its relevant checks before reporting completion.' };
  return null;
}

export function withRuntimePlanning(system, plan) {
  const base = String(system ?? '').replace(/\n\n<!-- termux-code:runtime-planning:start -->\n[\s\S]*?\n<!-- termux-code:runtime-planning:end -->/g, '');
  return plan ? base + START + 'Local planning effort: ' + plan.effort + '\n' + plan.note + END : base;
}
