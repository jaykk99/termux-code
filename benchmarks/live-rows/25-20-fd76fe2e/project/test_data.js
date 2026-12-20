import { processData } from './data.js';

function runTest() {
  const input = 'test string';
  const expected = { result: 'TEST STRING' };
  const actual = processData(input);

  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error('Test Failed:', { actual, expected });
    return false;
  }
  console.log('Test Passed: processData');
  return true;
}