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
import { creationNamedFiles, pinnedContentStrings } from '../lib/spec-files.mjs';
test('pinned content parses unquoted single-line deliverables', () => {
  assert.deepEqual(
    pinnedContentStrings('Create greeting.txt in this folder with the single line: hello from termux-code. Then read it back.'),
    ['hello from termux-code']);
  assert.deepEqual(
    pinnedContentStrings('Create greeting.txt with one line: hi there. Then read it back.'),
    ['hi there']);
});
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
import { frameworkDrift, printedSourceMissing } from '../lib/spec-files.mjs';
test('framework drift: jest/babel on a node:test ask, silent otherwise', () => {
  const ask = 'src/store.test.mjs with node:test tests. Run node --test.';
  assert.deepEqual(frameworkDrift(ask, ['jest.config.mjs', 'babel.config.cjs', 'src/store.mjs']), ['jest.config.mjs', 'babel.config.cjs']);
  assert.deepEqual(frameworkDrift(ask, ['package.json'], { 'package.json': '{"devDependencies":{"jest":"^29"}}' }), ['package.json']);
  assert.deepEqual(frameworkDrift('set up jest tests', ['jest.config.mjs']), []);
  assert.deepEqual(frameworkDrift(ask, ['src/store.test.mjs']), []);
});
test('printed source URL must be printed, not just in code', () => {
  const ask = 'prints them, plus the source URL it called';
  assert.equal(printedSourceMissing(ask, ['const url = "https://api.example.com"; console.log(temp);']), true);
  assert.equal(printedSourceMissing(ask, ['console.log(`Source: ${url}`);']), false);
  assert.equal(printedSourceMissing('write weather.mjs', ['console.log(temp);']), false);
});
import { specCommands, missingSpecCommands, namedTestAreas, testCoverageShort } from '../lib/spec-files.mjs';
test('spec commands must exist under their exact names', () => {
  const ask = 'src/cli.mjs as the entry point supporting: node src/cli.mjs add "title", list, done <id>, remove <id>, using tasks.json';
  assert.deepEqual(specCommands(ask), ['add', 'list', 'done', 'remove']);
  assert.deepEqual(missingSpecCommands(ask, ["case 'add': case 'list': case 'done': case 'rm':"]), ['remove']);
  assert.deepEqual(missingSpecCommands(ask, ["['add','list','done','remove']"]), []);
  assert.deepEqual(specCommands('write a script'), []);
});
test('named test areas need at least that many test cases', () => {
  const ask = 'src/store.test.mjs with node:test tests covering add, complete, remove, id non-reuse, and save/load round-trip';
  assert.equal(namedTestAreas(ask), 5);
  assert.equal(testCoverageShort(ask, { 'src/store.test.mjs': "test('only', () => {});" }), 4);
  assert.equal(testCoverageShort(ask, { 'src/store.test.mjs': 'test(a);test(b);test(c);test(d);test(e);' }), 0);
  assert.equal(testCoverageShort('add tests', { 'x.test.mjs': '' }), 0);
});
import { specDeficiencies } from '../lib/spec-files.mjs';
test('spec deficiencies combine for mid-loop nudges', () => {
  const ask = 'write weather.mjs fetching Winnipeg (latitude 49.8951, longitude -97.1384), prints them, plus the source URL it called';
  const out = specDeficiencies(ask, ['weather.mjs'], { 'weather.mjs': "const apiUrl='https://x?latitude=49.89'; console.log(temp);" });
  assert.equal(out.length, 2);
  assert.match(out.join(' '), /49\.8951/);
  assert.match(out.join(' '), /source URL/);
});

import { stemDrift, specAnchorNote } from '../lib/spec-files.mjs';
test('stemDrift flags weather.sh when weather.mjs named, not tasks.json', () => {
  const ask = 'write weather.mjs that prints Winnipeg weather';
  assert.deepEqual(stemDrift(ask, ['weather.sh']), ['weather.sh']);
  assert.deepEqual(stemDrift(ask, ['weather.mjs']), []);
  assert.deepEqual(stemDrift('build src/cli.mjs using tasks.json', ['tasks.json', 'src/cli.mjs']), []);
});
test('specAnchorNote pins files, literals, commands, areas, printed source', () => {
  const cd = 'write weather.mjs for Winnipeg (latitude 49.8951, longitude -97.1384), prints them plus the source URL it called';
  const note = specAnchorNote(cd);
  assert.match(note, /weather\.mjs/); assert.match(note, /49\.8951/);
  assert.match(note, /print the source URL/); assert.match(note, /batch independent/);
  const ca = 'Build app: 1) src/store.mjs, 2) src/cli.mjs supporting: node src/cli.mjs add "title", list, done <id>, remove <id>, using tasks.json, 3) src/store.test.mjs with tests covering add, complete, remove, id non-reuse, and save/load round-trip';
  const caNote = specAnchorNote(ca);
  assert.match(caNote, /add, list, done, remove/); assert.match(caNote, /At least 5 test/);
  assert.equal(specAnchorNote('hello there'), null);
});
test('current weather gate: hourly-only code is deficient, anchor pins current', async () => {
  const { specDeficiencies: sd, specAnchorNote: sa } = await import('../lib/spec-files.mjs');
  const ask = 'write weather.mjs fetching current temperature and weather code for Winnipeg (latitude 49.8951, longitude -97.1384), prints source URL it called';
  assert.ok(sd(ask, ['weather.mjs'], { 'weather.mjs': 'fetch(url+"hourly=temperature_2m"); console.log(url, 49.8951, -97.1384)' }).some((d) => /current/.test(d)));
  assert.ok(!sd(ask, ['weather.mjs'], { 'weather.mjs': 'fetch(url+"current=temperature_2m,weather_code"); console.log(url, 49.8951, -97.1384)' }).some((d) => /current temperature/.test(d)));
  assert.match(sa(ask), /CURRENT values/);
});
test('missing named file is a deficiency (index.mjs is not cli.mjs)', async () => {
  const { specDeficiencies: sd } = await import('../lib/spec-files.mjs');
  const ask = 'Build app: 1) src/store.mjs, 2) src/cli.mjs supporting: node src/cli.mjs add "t", list, done <id>, remove <id>';
  assert.ok(sd(ask, ['src/store.mjs', 'src/index.mjs'], {}).some((d) => /cli\.mjs/.test(d)));
  assert.ok(!sd(ask, ['src/store.mjs', 'src/cli.mjs'], { 'src/cli.mjs': "'add' 'list' 'done' 'remove'" }).some((d) => /not written/.test(d)));
});
test('tasks.json runtime file is not a named deliverable; it() counts as test case', async () => {
  const { creationNamedFiles: cnf, testCoverageShort: tcs } = await import('../lib/spec-files.mjs');
  const ask = 'Build app: 1) src/store.mjs, 2) src/cli.mjs supporting: node src/cli.mjs add "t", list, done <id>, remove <id>, using tasks.json in the current directory, 3) src/store.test.mjs with tests covering add, complete, remove, id non-reuse, and save/load round-trip';
  assert.ok(!cnf(ask).includes('tasks.json'));
  assert.equal(tcs(ask, { 'src/store.test.mjs': "it('a',()=>{});it('b',()=>{});it('c',()=>{});it('d',()=>{});it('e',()=>{})" }), 0);
});
test('numeric id drift: uuid flagged only when incrementing ids pinned', async () => {
  const { numericIdDrift: nid, specDeficiencies: sd, specAnchorNote: sa } = await import('../lib/spec-files.mjs');
  const ask = 'Build src/cli.mjs supporting: node src/cli.mjs add "t", list, done <id>, remove <id>, ids are incrementing numbers that are never reused';
  assert.equal(nid(ask, ["import { v4 as uuidv4 } from 'uuid';"]), true);
  assert.equal(nid(ask, ['const id = store.nextId++;']), false);
  assert.equal(nid('build a thing with uuid ids', ["from 'uuid'"]), false);
  assert.ok(sd(ask, ['src/cli.mjs'], { 'src/cli.mjs': "'add' 'list' 'done' 'remove' uuidv4()" }).some((d) => /incrementing numbers/.test(d)));
  assert.match(sa(ask), /nextId counter, no UUIDs/);
});
test('stemVariantBlock refuses variant write while named file missing', async () => {
  const { stemVariantBlock: svb } = await import('../lib/spec-files.mjs');
  const ask = 'write weather.mjs fetching current temperature for Winnipeg (49.8951, -97.1384)';
  assert.equal(svb(ask, 'weather.sh', () => false), 'weather.mjs');
  assert.equal(svb(ask, 'weather.py'), 'weather.mjs');
  assert.equal(svb(ask, 'weather.mjs', () => false), null);
  assert.equal(svb(ask, 'weather.sh', () => true), null);
  assert.equal(svb(ask, 'helper.mjs', () => false), null);
  assert.equal(svb('hello', 'weather.sh', () => false), null);
});
test('test coverage deficiency names areas and exact shortfall', async () => {
  const { specDeficiencies: sd } = await import('../lib/spec-files.mjs');
  const ask = 'Build src/store.mjs and src/store.test.mjs with tests covering add, complete, remove, id non-reuse, and save/load round-trip';
  const d = sd(ask, ['src/store.mjs', 'src/store.test.mjs'], { 'src/store.test.mjs': "test('add',()=>{})" });
  assert.ok(d.some((x) => /short by 4/.test(x) && /id non-reuse/.test(x) && /save\/load/.test(x)));
});
test('bare-run gate: argv-required script fails pinned bare run ask', async () => {
  const { specDeficiencies: sd } = await import('../lib/spec-files.mjs');
  const ask = 'write weather.mjs for Winnipeg (latitude 49.8951, longitude -97.1384) current temperature, print source URL. Run node weather.mjs and confirm.';
  const bad = { 'weather.mjs': 'const lat=process.argv[2]; if(!lat){console.log("Usage: node weather.mjs <lat> <lon> 49.8951 -97.1384 current_weather");process.exit(0)} console.log("https://api.open-meteo.com current_weather")' };
  assert.ok(sd(ask, ['weather.mjs'], bad).some((d) => /run bare/.test(d)));
  const good = { 'weather.mjs': 'const lat=process.argv[2] || 49.8951; const lon=-97.1384; console.log("https://api.open-meteo.com current_weather", lat, lon)' };
  assert.ok(!sd(ask, ['weather.mjs'], good).some((d) => /run bare/.test(d)));
});
import { creationNamedFiles as cnf2, updateNamedFiles as unf2, specDeficiencies as sd2 } from '../lib/spec-files.mjs';
test('last-file: README documenting + numbered requirement are deliverables', () => {
  const ask = 'Requirements: 3) src/store.test.mjs with node:test tests, 4) README.md documenting usage.';
  assert.ok(cnf2(ask).includes('README.md'));
  assert.ok(cnf2(ask).includes('src/store.test.mjs'));
  const d = sd2(ask, ['src/store.mjs'], {}, () => false);
  assert.ok(d.some((x) => /not written:.*README\.md/.test(x)));
});
test('last-file: update README deficiency until changed', () => {
  const ask = 'Add tags. 4) update README.md to document tags and search.';
  assert.deepEqual(unf2(ask), ['README.md']);
  assert.ok(sd2(ask, ['src/notes.mjs'], {}, () => true).some((x) => /not updated: README\.md/.test(x)));
  assert.ok(!sd2(ask, ['src/notes.mjs', 'README.md'], {}, () => true).some((x) => /not updated/.test(x)));
});
import { stemVariantBlock as svb2, stemDrift as sdr2 } from '../lib/spec-files.mjs';
test('stem suffix/prefix variants blocked while named missing', () => {
  const ask = 'write weather.mjs that fetches Winnipeg weather';
  assert.equal(svb2(ask, 'weather_nyc.mjs', () => false), 'weather.mjs');
  assert.equal(svb2(ask, 'nyc-weather.mjs', () => false), 'weather.mjs');
  assert.equal(svb2(ask, 'weather.mjs', () => false), null);
  assert.equal(svb2(ask, 'weather_nyc.mjs', () => true), null);
  assert.deepEqual(sdr2(ask, ['weather_nyc.mjs']), ['weather_nyc.mjs']);
});
test('named exports + import extension deficiencies', () => {
  const cc = 'new export searchNotes(store, query), new export notesByTag(store, tag), update README.md';
  const drift = { 'src/notes.js': 'export class NotesStore { searchNotes(q){} notesByTag(t){} }', 'README.md': 'tags search' };
  assert.ok(sd2(cc, Object.keys(drift), drift, () => true).some((x) => /named exports not implemented.*searchNotes.*notesByTag/.test(x)));
  const good = { 'src/notes.mjs': 'export function searchNotes(s,q){} export function notesByTag(s,t){}', 'README.md': 'x' };
  assert.ok(!sd2(cc, Object.keys(good), good, () => true).some((x) => /named exports/.test(x)));
  const ca = 'src/store.mjs with load/save, src/store.test.mjs with tests';
  const bad = { 'src/store.test.mjs': "import { add } from './store.js';" };
  assert.ok(sd2(ca, Object.keys(bad), bad, () => true).some((x) => /wrong extension.*store\.js should be \.\/store\.mjs/.test(x)));
});
