import test from 'node:test';
import assert from 'node:assert/strict';
import {createIntakeWorker} from '../lib/intake-worker.js';

test('a saturated bridge yields until the next wake; jobs are processed in order', async () => {
  const pending = [1, 2];
  const seen = [];
  let saturated = true;
  const worker = createIntakeWorker({
    chatIntake: {recoverable(config, {limit}) { return pending.slice(0, limit); }},
    async processDeferred(job) {
      seen.push(job);
      if (saturated) return false;
      pending.shift();
      return true;
    },
  }, {});
  await worker.wake();
  saturated = false;
  await worker.wake();
  assert.deepEqual(pending, []);
  assert.deepEqual(seen, [1, 1, 2]);
  await worker.close();
});

test('coalesced wakeups and shutdown cannot dispatch another active job', async () => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const seen = [];
  const worker = createIntakeWorker({
    chatIntake: {recoverable: () => [1, 2]},
    async processDeferred(job) {
      seen.push(job);
      started.resolve();
      await finish.promise;
      return true;
    },
  }, {});
  const work = worker.wake();
  await started.promise;
  assert.equal(worker.wake(), work);
  const closing = worker.close();
  finish.resolve();
  await closing;
  await worker.wake();
  assert.deepEqual(seen, [1]);
});

test('disabled automation leaves the queue intact', async () => {
  let reads = 0;
  const worker = createIntakeWorker({chatIntake: {recoverable() { reads++; return []; }}}, {automationEnabled: false});
  await worker.wake();
  await worker.close();
  assert.equal(reads, 0);
});

test('a busy chat leaves other sessions in the same recovery page runnable', async () => {
  const jobs = ['busy', 'another'];
  const seen = [];
  const worker = createIntakeWorker({
    chatIntake: {recoverable: () => jobs},
    async processDeferred(job) {
      seen.push(job);
      return job === 'busy' ? 'busy_session' : true;
    },
  }, {});
  await worker.wake();
  await worker.close();
  assert.deepEqual(seen, jobs);
});
