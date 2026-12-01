// Local software-delivery guidance only. This module cannot invoke tools,
// change permissions, select providers, or extend a turn's execution budget.
const START = '\n\n<!-- termux-code:runtime-planning:start -->\n';
const END = '\n<!-- termux-code:runtime-planning:end -->';
const LOCAL = /\b(?:my|our|this|local|current)\s+(?:local\s+)?(?:repo(?:sitory)?|codebase|workspace|project|app)\b/i;
const ENGINEERING = /\b(?:fix|implement|refactor|build|add|update|test|repair|debug)\b/i;
const EXCLUDED = /https?:\/\/|\b(?:hack|exploit|pentest|phish|malware|bypass|credential|password|secret|token|security|recon|vulnerabilit|scan|remote|external|third.party|attack|access)\w*\b/i;

export function runtimePlanning({ prompt, mode, effort, changedFiles = 0, checkFailed = false, blocked = false } = {}) {
  const task = String(prompt ?? '');
  if (mode !== 'adaptive' || !['fast', 'balanced', 'deep'].includes(effort) || blocked || !LOCAL.test(task) || !ENGINEERING.test(task) || EXCLUDED.test(task)) return null;
  if (checkFailed) return { effort: 'deep', phase: 'diagnose', note: 'An existing project check failed. Review the recorded failure and the relevant local diff before making focused repairs; do not claim the check passed. Respect existing stop conditions.' };
  if (changedFiles >= 2) return { effort: 'deep', phase: 'integrate', note: 'Multiple project files have changed. Review their interfaces and the requested acceptance criteria; use existing project verification where applicable. Report remaining gaps.' };
  if (changedFiles === 1 && effort === 'fast') return { effort: 'balanced', phase: 'review', note: 'A local source edit has been observed. Review the change and its relevant checks before reporting completion.' };
  return null;
}

export function withRuntimePlanning(system, plan) {
  const base = String(system ?? '').replace(/\n\n<!-- termux-code:runtime-planning:start -->\n[\s\S]*?\n<!-- termux-code:runtime-planning:end -->/g, '');
  return plan ? base + START + 'Local planning effort: ' + plan.effort + '\n' + plan.note + END : base;
}
