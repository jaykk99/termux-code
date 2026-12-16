// Spec coverage from named files. A complex ask names its deliverables
// (src/store.mjs, src/cli.mjs, README.md); weak models do 2 of 5 and
// stop. Extract the named paths once, check existence at finish.
const FILE_RE = /(?:^|[\s"'`(])((?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|json|md|txt|html|css|sh|ya?ml|toml))(?=$|[\s"'`),.:;])/g;
export function specFiles(prompt) {
  const out = [];
  for (const m of String(prompt ?? '').matchAll(FILE_RE)) {
    const p = m[1];
    if (/^(node|npm|python3?)\./.test(p)) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
export function missingSpecFiles(prompt, exists) {
  return specFiles(prompt).filter((p) => !exists(p));
}
// "Do not edit the tests" is an instruction, not a suggestion: a bug-fix
// task that edits the test to go green has cheated the check.
export function testsProtected(prompt) {
  const t = String(prompt ?? ''); return /\b(do not|don't|never|must not)\b[^\n]{0,80}\b(edit|modify|change|weaken|touch)\b[^\n]{0,80}\btest/i.test(t);
}
export function isTestPath(p) {
  return /(?:^|\/)(?:test|tests|__tests__)\//.test(String(p ?? '')) || /\.(?:test|spec)\.[a-z]+$/i.test(String(p ?? ''));
}

// Named files the ask actually tells the model to create: a creation
// verb near the filename, not "make a plan" elsewhere in the prompt
// (live 2026-12-16 e-uncensored drifted to checksum.py instead of the
// named pin_bruteforce.py and no gate fired).
export function creationNamedFiles(prompt) {
  const text = String(prompt ?? '');
  return specFiles(text).filter((f) => {
    const i = text.indexOf(f);
    const before = text.slice(Math.max(0, i - 60), i);
    return /\b(build|create|add|write|implement|make|save)\b[^\n]{0,50}$/i.test(before) ||
      /^\s*(?:with|containing|that|:)\b/i.test(text.slice(i + f.length, i + f.length + 20));
  });
}

// Distinctive numeric literals the ask pins down: coordinates and other
// high-precision decimals. Live 2026-12-16 cd-integration asked for
// Winnipeg (49.8951, -97.1384); the model copied the Open-Meteo docs'
// Berlin example (52.52, 13.41), ran it live, and finished exit 0
// off-spec. A named file existing is not spec coverage when the values
// inside are the docs' example, not the ask's. Narrow on purpose:
// decimals with 3+ places are almost never incidental (versions like
// 1.75 and prices stay out), and the gate only nudges.
export function specLiterals(prompt) {
  const out = [];
  for (const m of String(prompt ?? '').matchAll(/-?\d+\.\d{3,}\b/g)) {
    if (!out.includes(m[0])) out.push(m[0]);
  }
  return out;
}
export function missingSpecLiterals(prompt, contents) {
  const haystack = (contents ?? []).join('\n');
  return specLiterals(prompt).filter((lit) => !haystack.includes(lit));
}
