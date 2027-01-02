#!/usr/bin/env node
// One-shot deterministic patch: make the local Venice runner's UI path work
// with the current venice.ai composer (ProseMirror/TipTap contenteditable)
// instead of requiring a textarea[placeholder].
import { readFileSync, writeFileSync } from 'node:fs';

const target = process.argv[2] || 'runner/venice-local.mjs';
const uiFile = process.argv[3] || 'scripts/runner-composer-ui.txt';
const NL = String.fromCharCode(10);
const lines = readFileSync(target, 'utf8').split(NL);
const ui = readFileSync(uiFile, 'utf8').split(NL);
if (ui.length && ui[ui.length - 1] === '') ui.pop();

const blocks = {};
let cur = null;
for (const l of ui) {
  if (l.startsWith('//@@') && l.length === 5) { cur = l.slice(4); blocks[cur] = []; continue; }
  if (cur) blocks[cur].push(l);
}
for (const k of ['A', 'C', 'D']) {
  if (!blocks[k] || !blocks[k].length) throw new Error('missing UI block ' + k);
}

const findLine = (text, label) => {
  const hits = [];
  for (let i = 0; i < lines.length; i++) if (lines[i] === text) hits.push(i);
  if (hits.length !== 1) throw new Error('anchor ' + label + ' found ' + hits.length + ' times');
  return hits[0];
};
const findPrefix = (prefix, label) => {
  const hits = [];
  for (let i = 0; i < lines.length; i++) if (lines[i].startsWith(prefix)) hits.push(i);
  if (hits.length !== 1) throw new Error('anchor ' + label + ' found ' + hits.length + ' times');
  return hits[0];
};

const aStart = findLine('  // Wait for the composer', 'A start');
const aEnd = findLine("    return { status: 502, text: 'composer not found' };", 'A end');
if (lines[aEnd + 1] !== '  }') throw new Error('A end not followed by closing brace');
const cStart = findLine('  // Try native setter first, then page.type if button stays disabled', 'C start');
const cEnd = findLine("    return { status: 502, text: 'submit button disabled' };", 'C end');
if (lines[cEnd + 1] !== '  }') throw new Error('C end not followed by closing brace');
const dStart = findLine('  // Click submit, retry once on network error before giving up', 'D start');
const submitVia = findPrefix('  const submitVia', 'submitVia');
if (submitVia <= dStart) throw new Error('unexpected layout: submitVia before click loop');
const dEnd = submitVia - 1;

if (!(aStart < aEnd && aEnd < cStart && cStart < cEnd && cEnd < dStart && dStart < dEnd)) {
  throw new Error('unexpected layout: anchors overlap or are out of order');
}

const out = [
  ...lines.slice(0, aStart),
  ...blocks.A,
  ...lines.slice(aEnd + 2, cStart),
  ...blocks.C,
  ...lines.slice(cEnd + 2, dStart),
  ...blocks.D,
  ...lines.slice(submitVia),
];
writeFileSync(target, out.join(NL));
console.log('patched ' + target);
