console.log('Executing test suite...');

const success = runTest();

if (success) {
  console.log('All tests passed successfully.');
} else {
  console.log('Some tests failed.');
}