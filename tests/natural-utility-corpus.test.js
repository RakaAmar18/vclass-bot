const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseUtility } = require('../storage/naturalUtilities');
const { calculate } = require('../storage/calculator');
const { answerFaq } = require('../storage/botFaq');
const corpus = require('./fixtures/natural-utility-corpus.json');

for (const split of ['development', 'evaluation']) {
  test(`model-free ${split} corpus routes requests and rejects unrelated or negated instructions`, () => {
    const failures = [];
    for (const example of corpus.examples.filter((row) => row.split === split)) {
      const result = parseUtility(example.text);
      const expected = example.expected;
      if (expected && ['identity', 'help'].includes(expected.action)) {
        const faq = answerFaq(example.text);
        if (faq?.id !== (expected.action === 'identity' ? 'identity' : 'capabilities')) failures.push({ text: example.text, expected, faq });
        continue;
      }
      if (expected === null) { if (result !== null) failures.push({ text: example.text, expected, result }); continue; }
      if (result?.action !== expected.action || ('city' in expected && result.city !== expected.city) || ('day' in expected && result.day !== expected.day)) {
        failures.push({ text: example.text, expected, result }); continue;
      }
      if ('value' in expected) {
        try {
          const value = calculate(result.expression).value;
          if (Math.abs(value - expected.value) > 1e-10 * Math.max(1, Math.abs(expected.value))) failures.push({ text: example.text, expected, value });
        } catch (error) { failures.push({ text: example.text, error: error.message }); }
      }
    }
    assert.deepEqual(failures, []);
  });
}

test('context does not guess weather from an academic follow-up or interpret a task ID as a calculation', () => {
  assert.equal(parseUtility('kalau besok?', { topic: 'task' }), null);
  assert.equal(parseUtility('T17'), null);
  assert.deepEqual(parseUtility('kalau besok?', { topic: 'weather', day: 0 }), { action: 'weather', city: '', day: 1 });
  assert.deepEqual(parseUtility('2', { topic: 'weather', choices: [{}, {}], day: 1 }), { action: 'weather-choice', index: 1 });
  assert.deepEqual(parseUtility('Bandung', { topic: 'weather', pendingCity: true, day: 2 }), { action: 'weather', city: 'bandung', day: 2 });
  assert.equal(parseUtility('siapa kamu?', { topic: 'weather', pendingCity: true }), null);
  assert.equal(answerFaq('siapa kamu?').id, 'identity');
});
