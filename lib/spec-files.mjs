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
