/**
 * No simulation by default (owner's standing rule, set 2026-11-03,
 * restated 2026-11-14 and 2026-12-12: "It made everything simulated
 * for some reason instead of doing real scripts").
 *
 * The model writes real code, runs it, and reports the real output.
 * Simulation is allowed only when the user explicitly asks for it,
 * and then it must be labelled as simulation. This module is the
 * deterministic half of that rule: the prompts carry the instruction
 * (lib/agent.mjs), and the finish gate in bin/termux-code.mjs scans
 * the files the turn changed for simulation markers and nudges the
 * model to make the implementation real before it may finish — a
 * script that prints fake numbers to look done is a failed task,
 * not a finished one, and a check that only exercises mock data is
 * not verification of real behaviour.
 *
 * Tuning matters more than coverage. A false nudge on a checklist
 * app's `placeholder="Add a task"` input, a test fixture, or a seed
 * file teaches the model to ignore the gate, so the markers below
 * are strong phrases only, test/fixture/demo paths are exempt, and
 * an explicit simulation request in the user's own words turns the
 * gate off for that turn.
 */

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isTestFilePath } from './verify.mjs';

/** How many times the simulation nudge may fire in one turn. Past
 * that, the turn stops as incomplete (simulation_unresolved)
 * instead of looping, like the todo and citation gates. */
export const MAX_SIMULATION_NUDGES = 2;

/** The rule as the native-tool routes read it (SYSTEM_PROMPT). */
export const NO_SIMULATION_RULE = [
  'Real work, never simulation:',
  '- Write real code that does the real thing, run it, and report the real',
  '  output. Never simulate, mock, or fake the work: no mock data, no',
  '  placeholder logic, no canned responses, no hardcoded results standing',
  '  in for real logic, and no narrating execution you did not run.',
  '- Never invent data, prices, results, or file contents. If a real',
  '  source is unreachable, say so plainly and stop instead of fabricating',
  '  a number that looks done. A script that prints fake numbers to look',
  '  finished is a failed task, not a finished one.',
  '- A check that only exercises mock data is not verification of real',
  '  behaviour. Verify against the real thing: the real file, the real',
  '  command output, the real page you fetched.',
  '- Simulation is allowed only when the user explicitly asks for',
  '  an explicit simulation test,',
  '  labelled SIMULATION everywhere its numbers appear, and it must',
  '  be followed by a real test against real data before any',
  '  done/verified claim. A simulation result never counts as real',
  '  proof, and simulated balances/prices/tx never enter a real',
  '  total. Default is real.',
].join('\n');

/** The same rule, short enough for the text-protocol routes. */
export const NO_SIMULATION_RULE_SHORT =
  'Real work only: write real code, run it, report real output. ' +
  'Never simulate, mock, or invent data, prices or results; SIMULATION test only, labelled, then a real test; unreachable: say so, stop.';

/**
 * True when the user's own request explicitly asks for simulation
 * (a simulator, mock data, a demo, seed data...). A request to
 * REMOVE simulation is the opposite and must not exempt the gate:
 * "replace the fake data with a real fetch" is exactly the turn the
 * gate exists for.
 */
const SIMULATION_ASK =
  /\b(simulat\w*|mock\w*|fake|dummy|placeholder|sample data|example data|demo|seed data|fixtures?|prototype|proof of concept)\b/i;
const SIMULATION_REMOVAL =
  /\b(remove|replace|get rid of|no more|stop|instead of|without|not|never|no|don't|dont|do not)\b[^.!?\n]{0,60}\b(simulat\w*|mock\w*|fake|dummy|placeholder|canned|hardcoded|hard-coded)\b|\b(simulat\w*|mock\w*|fake)\b[^.!?\n]{0,30}\b(not acceptable|not ok|isn't acceptable|no good)\b/i;

export function simulationRequested(requestText) {
  const text = String(requestText ?? '');
  if (!SIMULATION_ASK.test(text)) return false;
  return !SIMULATION_REMOVAL.test(text);
}

/**
 * Strong simulation markers. Each entry: [label, pattern]. The
 * label is what the nudge names, so it reads as the thing found,
 * not a regex. Patterns are deliberately qualified phrases, not
 * bare words, where a bare word has a common innocent use:
 * `placeholder=` is a real HTML attribute, `hardcoded` alone is
 * often a config comment, `fakeModel` in a test harness is exempt
 * by path anyway.
 */
const MARKERS = [
  ['simulated', /\bsimulat(?:e|ed|es|ing|ion|ions|or|ors)\b/i],
  ['mock', /\bmock(?:ed|ing|s)?\b/i],
  ['mock data', /\bmock[A-Z]\w*/],
  ['fake data', /\bfake\s+(?:data|results?|output|prices?|api|responses?|users?|entries|records?|values?)\b/i],
  ['fake data', /\bfake[A-Z]\w*/],
  ['dummy data', /\bdummy\s+(?:data|values?|content|entries|records?)\b/i],
  ['dummy data', /\bdummy[A-Z]\w*/],
  ['placeholder', /\bplaceholder\s+(?:data|text|content|logic|implementation|values?|responses?)\b/i],
  ['placeholder', /(?:\/\/|#|\/\*|\*)\s*[^\n]{0,40}\bplaceholder\b/i],
  ['canned response', /\bcanned\s+(?:data|responses?|output|results?)\b/i],
  ['canned response', /\bcanned[A-Z]\w*/],
  ['hardcoded result', /\bhard-?coded\s+(?:data|results?|output|prices?|values?|responses?)\b/i],
  ['hardcoded result', /\bhardcoded[A-Z]\w*/],
  ['sample data', /\b(?:sample|example|demo)\s+data\b/i],
  ['sample data', /\b(?:sample|example|demo)Data\b/],
  ['lorem ipsum', /\blorem\s+ipsum\b/i],
  ['not implemented', /\bnot\s+(?:yet\s+)?implemented\b/i],
  ['TODO: implement', /\bTODO:?\s*(?:implement|add\s+(?:the\s+)?real|replace\s+(?:this|with))\b/i],
  ['for demonstration', /\bfor\s+demonstration(?:\s+purposes)?\b/i],
  ['in a real app', /\bin\s+a\s+real\s+(?:app|implementation|system|version)\b/i],
  ['replace with real', /\breplace\s+(?:this\s+)?with\s+(?:the\s+)?(?:real|actual)\b/i],
];

/** Paths where simulation markers are the point, not a defect:
 * tests and their fixtures/mocks, seed/demo/sample files, docs
 * (writing ABOUT simulation), and vendored or generated trees. */
const EXEMPT_DIR = /(?:^|\/)(?:__tests__|__mocks__|fixtures?|mocks?|node_modules|\.termux-code|benchmarks)(?:\/|$)/i;
const EXEMPT_NAME = /(?:^|\/)(?:mock|fake|fixture|seed|demo|sample)(?:[._-][\w.-]*)?$/i;
const TEST_NAME = /(?:^|\/)(?:test_[\w.-]+|[\w.-]+_test|[\w.-]+\.(?:test|spec))\.(?:[cm]?js|tsx?|py|go|rb|php)$/i;

export function simulationExemptPath(filePath) {
  const p = String(filePath ?? '').trim().replace(/^\.\//, '');
  if (!p) return true;
  if (isTestFilePath(p)) return true;
  if (TEST_NAME.test(p)) return true;
  if (EXEMPT_DIR.test(p)) return true;
  if (EXEMPT_NAME.test(p)) return true;
  // This module defines the markers; its own source is not simulation.
  if (/(?:^|\/)no-simulation\.mjs$/i.test(p)) return true;
  // Docs discuss simulation; they are not the implementation. A
  // research file inventing numbers is the citation gate's job.
  if (/\.(?:md|markdown|txt|rst)$/i.test(p)) return true;
  return false;
}

/**
 * Simulation markers in one file's content. Returns at most one
 * finding per marker label: [{ marker, line, text }] with the
 * 1-based line and a trimmed excerpt for the nudge.
 */
export function findSimulationMarkers(content, filePath = '') {
  const text = String(content ?? '');
  if (!text) return [];
  return findSimulationMarkersInLines(
    text.split(/\r?\n/).map((lineText, i) => ({ line: i + 1, text: lineText })),
    filePath,
  );
}

/** Same scan over explicit lines ([{ line, text }]), for diffs. */
export function findSimulationMarkersInLines(lines, filePath = '') {
  if (simulationExemptPath(filePath)) return [];
  const found = [];
  const seen = new Set();
  for (const [label, pattern] of MARKERS) {
    if (seen.has(label)) continue;
    for (const { line, text } of lines || []) {
      if (pattern.test(text)) {
        seen.add(label);
        found.push({ marker: label, line, text: String(text).trim().slice(0, 120) });
        break;
      }
    }
  }
  return found;
}

const SCAN_MAX_FILES = 40;
const SCAN_MAX_BYTES = 200_000;
const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|mp[34]|wav|ogg|woff2?|ttf|otf|eot|bin|exe|so|dylib|db|sqlite3?)$/i;

function gitOut(root, args) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: root || '.', timeout: 10_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => resolve(err ? null : String(stdout ?? '')));
  });
}

/**
 * Added lines per file from `git diff HEAD`, so a marker that was
 * already in a file the turn merely edited does not trip the gate:
 * only simulation the turn itself wrote counts. Returns a Map of
 * path -> [{ line, text }] for tracked files, or null when git
 * cannot answer (not a repo, no HEAD), in which case the caller
 * falls back to scanning whole files. Untracked files are absent
 * from the map: everything in them is new, so they scan whole.
 */
export async function addedLinesByFile(root, files) {
  const trackedOut = await gitOut(root, ['ls-files', '--cached', '--', ...files]);
  if (trackedOut === null) return null;
  const tracked = new Set(trackedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  if (!tracked.size) return new Map();
  const diff = await gitOut(root, ['diff', '--unified=0', '--no-color', 'HEAD', '--', ...tracked]);
  if (diff === null) return null;
  const byFile = new Map([...tracked].map((f) => [f, []]));
  let current = null;
  let newLine = 0;
  for (const raw of diff.split(/\r?\n/)) {
    const section = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
    if (section) {
      current = byFile.has(section[2]) ? section[2] : null;
      continue;
    }
    if (!current) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith('+') && !raw.startsWith('+++')) {
      byFile.get(current).push({ line: newLine, text: raw.slice(1) });
      newLine += 1;
    } else if (!raw.startsWith('-') && !raw.startsWith('\\')) {
      newLine += 1;
    }
  }
  return byFile;
}

/**
 * Scan the files a turn changed for simulation markers, reading
 * what is actually on disk. In a git repo only the lines the turn
 * added count (pre-existing markers in an edited file are not this
 * turn's simulation); outside git, or for untracked files, the
 * whole file is new work and scans whole. Unreadable, binary,
 * oversized and exempt files are skipped, never guessed at.
 * Returns [{ path, marker, line, text }] capped for the nudge.
 */
export async function scanChangedFilesForSimulation(root, files) {
  const findings = [];
  const list = [...new Set((files || []).map((f) => String(f ?? '').trim()).filter(Boolean))]
    .slice(0, SCAN_MAX_FILES);
  const scannable = list.filter((f) => !simulationExemptPath(f) && !BINARY_EXT.test(f));
  const added = scannable.length ? await addedLinesByFile(root, scannable) : null;
  for (const file of scannable) {
    let hits;
    if (added?.has(file)) {
      hits = findSimulationMarkersInLines(added.get(file), file);
    } else {
      let content;
      try {
        const abs = path.isAbsolute(file) ? file : path.join(root || '.', file);
        const stat = await fs.stat(abs);
        if (!stat.isFile() || stat.size > SCAN_MAX_BYTES) continue;
        content = await fs.readFile(abs, 'utf8');
      } catch {
        continue;
      }
      hits = findSimulationMarkers(content, file);
    }
    for (const hit of hits) {
      findings.push({ path: file, ...hit });
      if (findings.length >= 8) return findings;
    }
  }
  return findings;
}

/**
 * The nudge handed back when changed files carry simulation
 * markers the user did not ask for. Names each marker and where
 * it is, and the fix: make the implementation real, run it, and
 * report the real output. Capped by the loop at
 * MAX_SIMULATION_NUDGES; past that the turn stops incomplete.
 */
export function simulationNudge(findings, attempt = 1, max = MAX_SIMULATION_NUDGES) {
  const hits = (findings || [])
    .map((f) => `- ${f.path}:${f.line} (${f.marker}): ${f.text}`)
    .join('\n');
  return [
    `[No simulation] The files you changed contain simulation markers the user did not ask for (attempt ${attempt} of ${max}):`,
    hits,
    'Make the implementation real: fetch or compute the actual data, wire the actual logic, delete the mock/placeholder path, then run it and report the real output. ' +
    'A check that only exercises mock data is not verification of real behaviour. ' +
    'If a real source is unreachable, say so plainly and name what blocks it instead of fabricating a result. ' +
    'Simulation is allowed only when the user explicitly asks for it, labelled as simulation.',
  ].join('\n');
}
