import { processData } from '../data.js';

const test = (done) => {
  expect(processData('hello world')).toEqual({ result: 'HELLO WORLD' });
  done();
};

exports.test = test;