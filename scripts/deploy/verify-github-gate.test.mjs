import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gateVerdict, waitForGate } from './verify-github-gate.mjs';

const SHA = 'a'.repeat(40);
const run = (over = {}) => ({
  name: 'CI gate',
  status: 'completed',
  conclusion: 'success',
  started_at: '2027-01-02T10:00:00Z',
  head_sha: SHA,
  app: { slug: 'github-actions' },
  ...over,
});

test('a successful gate for this commit passes', () => {
  assert.equal(gateVerdict([run()], SHA), 'pass');
});

test('a failed, cancelled or skipped gate fails', () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'neutral', 'timed_out', null])
    assert.equal(gateVerdict([run({ conclusion })], SHA), 'fail', String(conclusion));
});

test('no gate, a queued and a running one are waited for', () => {
  assert.equal(gateVerdict([], SHA), 'wait');
  for (const status of ['queued', 'in_progress'])
    assert.equal(gateVerdict([run({ status, conclusion: null })], SHA), 'wait', status);
});

test('the newest run decides, in both directions', () => {
  const later = { started_at: '2027-01-02T12:00:00Z' };
  const failed = { conclusion: 'failure' };
  assert.equal(gateVerdict([run(failed), run(later)], SHA), 'pass');
  assert.equal(gateVerdict([run(), run({ ...failed, ...later })], SHA), 'fail');
});

test('another check, another commit or another app never passes', () => {
  assert.equal(gateVerdict([run({ name: 'Fast result' })], SHA), 'wait');
  assert.equal(gateVerdict([run({ head_sha: 'b'.repeat(40) })], SHA), 'wait');
  assert.equal(gateVerdict([run({ app: { slug: 'somebody-else' } })], SHA), 'wait');
});

test('waiting ends with a verdict, or with a failure when the time is up', async () => {
  let clock = 0;
  const timing = {
    timeoutMs: 300,
    pollMs: 100,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  const answers = [[], [run({ status: 'in_progress', conclusion: null })], [run()]];
  assert.equal(await waitForGate(SHA, { ...timing, load: async () => answers.shift() }), 'pass');
  clock = 0;
  assert.equal(await waitForGate(SHA, { ...timing, load: async () => [] }), 'fail');
});
