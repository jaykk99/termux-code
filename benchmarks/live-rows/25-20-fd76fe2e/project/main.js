import { processData } from './data.js';
import { fetchData } from './api.js';

function main() {
  const rawData = fetchData('/users');
  const processed = processData(rawData);
  console.log(processed.result);
}