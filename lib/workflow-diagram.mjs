/**
 * Visible workflow diagram for a task (J 2026-12-23: "better workflow
 * connected to it, a diagram for how big of tasks I have to do").
 * Deterministic, sized to the task, work words only, no model
 * plumbing: plan -> small verified steps -> checkpoint -> verify ->
 * Done report. Printed once at task start; the live status line and
 * plan board carry progress after that.
 */
import { detectBigBuild } from './big-build.mjs';

export function workflowSteps(prompt = '') {
  const text = String(prompt ?? '');
  const named = [...new Set([...text.matchAll(/[\w.-]+(?:\/[\w.-]+)*\.(?:mjs|cjs|js|ts|py|json|md|txt|csv|tsv|log)/g)].map((m) => m[0]))];
  const big = detectBigBuild(text);
  if (big.needed) {
    return [
      `Plan the build${big.targetLines ? ` (~${big.targetLines} lines)` : ''}`,
      'Write module 1 + its tests, verify',
      'Next modules the same way, checkpoint each',
      'Wire it together, run the full tests',
      'Done / Not done yet / Next report',
    ];
  }
  if (named.length >= 2) {
    return [
      'Check what exists (done locally)',
      ...named.slice(0, 6).map((f) => `Write ${f}`),
      ...(named.length > 6 ? [`Write ${named.length - 6} more file(s)`] : []),
      'Run the tests, fix what fails',
      'Done / Not done yet / Next report',
    ];
  }
  // A single plain text/data file (greeting.txt, notes.md, report.csv) is
  // a write-and-read-back task, not a code build with scaffold/tests.
  if (named.length === 1 && /\.(?:txt|md|json|csv|tsv|log)$/i.test(named[0])) {
    return [
      `Write ${named[0]} with the requested content`,
      `Read ${named[0]} back and check its content`,
      'Done / Not done yet / Next report',
    ];
  }
  if (/\b(?:fix|debug|bug|failing|error|rename|edit|update|change)\b/i.test(text)) {
    return [
      'Read the files + run tests (done locally)',
      'Make the fix',
      'Harness re-runs the tests',
      'Done / Not done yet / Next report',
    ];
  }
  if (/\b(?:build|create|write|make|implement)\b/i.test(text)) {
    return [
      'Scaffold locally (dirs, package.json)',
      'Write the code + tests',
      'Run the tests, fix what fails',
      'Done / Not done yet / Next report',
    ];
  }
  return null;
}

export function workflowDiagram(prompt = '', { width = 44 } = {}) {
  const steps = workflowSteps(prompt);
  if (!steps) return null;
  const lines = ['Workflow:'];
  steps.forEach((step, i) => {
    const label = `${i + 1}. ${step}`;
    lines.push(label.length > width ? `${label.slice(0, width - 1)}…` : label);
    if (i < steps.length - 1) lines.push('   |');
  });
  return lines.join('\n');
}
