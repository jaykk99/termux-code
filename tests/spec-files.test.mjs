import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specFiles, missingSpecFiles, testsProtected, isTestPath } from '../lib/spec-files.mjs';
test('extracts named deliverables once', () => {
  assert.deepEqual(specFiles('build src/store.mjs, src/cli.mjs, README.md, run node src/cli.mjs add'),
    ['src/store.mjs', 'src/cli.mjs', 'README.md']);
});
test('missing spec files are the ones that do not exist', () => {
  assert.deepEqual(missingSpecFiles('make a.mjs and b.mjs', (p) => p === 'a.mjs'), ['b.mjs']);
});
test('tests protected only when the ask says so', () => {
  assert.equal(testsProtected('Do not edit inventory.test.mjs or weaken any test'), true);
  assert.equal(testsProtected('add new tests in src/notes.test.mjs'), false);
  assert.equal(isTestPath('src/notes.test.mjs'), true);
  assert.equal(isTestPath('src/notes.mjs'), false);
});
import { creationNamedFiles } from '../lib/spec-files.mjs';
test('creation-named files need a creation verb near the filename', () => {
  assert.deepEqual(creationNamedFiles('write pin_bruteforce.py that brute forces a PIN'), ['pin_bruteforce.py']);
  assert.deepEqual(creationNamedFiles('fix the login error in auth.mjs, make a concise plan'), []);
  assert.deepEqual(creationNamedFiles('Build: src/store.mjs with load/save, README.md documenting usage'),
    ['src/store.mjs', 'README.md']);
});
import { specLiterals, missingSpecLiterals } from '../lib/spec-files.mjs';
test('spec literals pin high-precision decimals, not prices or versions', () => {
  assert.deepEqual(specLiterals('Winnipeg (latitude 49.8951, longitude -97.1384), $1.75/ft, Node 22.1'), ['49.8951', '-97.1384']);
  assert.deepEqual(specLiterals('no pinned values here'), []);
  assert.deepEqual(missingSpecLiterals('lat 49.8951 lon -97.1384', ['const LAT = 52.52;']), ['49.8951', '-97.1384']);
  assert.deepEqual(missingSpecLiterals('lat 49.8951 lon -97.1384', ['fetch(`?latitude=49.8951&longitude=-97.1384`)']), []);
});
