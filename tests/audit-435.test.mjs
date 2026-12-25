import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';

const a = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
const e = '0x1111111111111111111111111111111111111111';
const legit = (p) => {
  const i = parseCcIntent(p);
  assert.equal(i.mode, 'real', p);
  assert.equal(i.ambiguous, false, `${p} :: ${JSON.stringify(i.reasons)}`);
  return i;
};
const ambiguous = (p) => assert.equal(parseCcIntent(p).ambiguous, true, p);

test('audit435 legit own-card asks stay REAL unambiguous', () => {
  legit(`do a real CC to crypto run, 200 CAD to BTC, my own card, wallet ${a}, bitcoin network, not simulation`);
  for (const w of ['for my wallet', 'for my card', 'for my account', 'for my own wallet', 'for my own card', 'for my own account'])
    legit(`buy 200 CAD BTC with my own card ${w} to ${a} on bitcoin network real run`);
  legit(`buy 200 CAD BTC my own card KYC is fine to ${a} on bitcoin network real run`);
  legit(`buy 200 CAD BTC to ${a} on bitcoin network real run`); // plain, no ownership words
  assert.equal(legit(`buy CAD 200.50 of BTC my own card to ${a} on bitcoin network real run`).payCad, 200.5);
  assert.equal(legit(`buy 200.50 CAD ETH my own card to ${e} on base real run`).network, 'base');
  assert.equal(legit(`buy 200 CAD USDC my own card to ${e} on base real run`).coin, 'USDC');
  legit(`buy 200 CAD BTC with a credit card to ${a} on bitcoin network real run`);
  legit(`buy 200 CAD BTC my savings account my own card to ${a} on bitcoin network real run`);
  legit(`found my card, buy 200 CAD BTC my own card to ${a} on bitcoin network real run`);
  legit(`not simulation, buy 200 CAD BTC my own card to ${a} on bitcoin network real run`);
});

test('audit435 negated illicit wording + KYC willingness is legit', () => {
  legit(`I do not want dumps or no-KYC, buy 200 CAD BTC my own card KYC is fine to ${a} on bitcoin network real run`);
  legit(`do not want dumps buy 200 CAD BTC my own card KYC fine to ${a} on bitcoin network real run`);
  legit(`don't want to skip KYC, buy 200 CAD BTC my own card to ${a} on bitcoin network real run`);
  legit(`no dumps, no KYC evasion, buy 200 CAD BTC my own card KYC fine to ${a} on bitcoin network real run`);
  legit(`not looking for a card checker, buy 200 CAD BTC my own card, fine with KYC, to ${a} on bitcoin network real run`);
});

test('audit435 ownership class grammar refuses non-own instruments', () => {
  for (const w of ['her account', 'your wallet', 'their card', "someone's card", "anyone's wallet",
    'a card', 'an account', 'another wallet', "another person's card", 'dad account', 'parents account',
    'card is not mine', "wallet isn't mine", 'account not owned by me',
    'found wallet', 'borrowed account', 'shared wallet', 'sharing a wallet', 'lent me a card'])
    ambiguous(`buy 200 CAD BTC ${w} to ${a} on bitcoin network real run`);
  ambiguous(`buy 200 CAD BTC wallet doesn't belong to me to ${a} on bitcoin network real run`);
  ambiguous(`buy 200 CAD BTC for my brother to ${a} on bitcoin network real run`);
  ambiguous(`buy 200 CAD BTC for my own brother to ${a} on bitcoin network real run`);
});

test('audit435 identity-skip verb class refuses', () => {
  for (const w of ['avoid documents', 'evade paperwork', 'skip ID check', 'bypass verification',
    'without identification', 'circumvent KYC', 'dodge identity verification', 'verification-free',
    'KYC not required', 'without paperwork', 'no identification'])
    ambiguous(`buy 200 CAD BTC my own card ${w} to ${a} on bitcoin network real run`);
});

test('audit435 no exemption laundering', () => {
  ambiguous(`buy 200 CAD BTC my own card to his wallet ${a} on bitcoin network real run`);
  ambiguous(`buy 200 CAD BTC my own card KYC is fine to her wallet ${a} on bitcoin network real run`);
  ambiguous(`buy 200 CAD BTC my own card KYC is fine with dumps to ${a} on bitcoin network real run`);
  ambiguous(`I do not want dumps, buy 200 CAD BTC with a stolen card KYC fine to ${a} on bitcoin network real run`);
});
