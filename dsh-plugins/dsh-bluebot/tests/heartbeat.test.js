import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { startHeartbeat } from '../lib/heartbeat.js';

function withTempDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-heartbeat-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function readHeartbeat(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function listTemps(directory) {
  return fs.readdirSync(directory).filter((name) => name.endsWith('.tmp'));
}

test('heartbeat: writes the agreed fields atomically', async (t) => {
  const root = withTempDir(t);
  const file = path.join(root, 'nested', 'heartbeat.json');
  const clock = () => new Date('2026-12-10T03:04:05.000Z');
  const heartbeat = startHeartbeat({
    file,
    probe: () => ({
      wecom_connected: true,
      model_ready: true,
      last_turn_outcome: 'completed',
      last_turn_at: '2026-12-10T03:04:00.000Z',
      body: 'must not be persisted',
      path: 'C:\\secret\\runtime',
    }),
    now: clock,
  });
  t.after(() => heartbeat.stop());

  const written = await heartbeat.writeOnce();
  const row = readHeartbeat(file);
  assert.equal(written.ts, '2026-12-10T03:04:05.000Z');
  assert.deepEqual(row, {
    ts: '2026-12-10T03:04:05.000Z',
    wecom_connected: true,
    model_ready: true,
    last_turn_outcome: 'completed',
    last_turn_at: '2026-12-10T03:04:00.000Z',
  });
  assert.deepEqual(listTemps(path.dirname(file)), []);
});

test('heartbeat: probe failure degrades to false/null with an error marker', async (t) => {
  const root = withTempDir(t);
  const file = path.join(root, 'heartbeat.json');
  const heartbeat = startHeartbeat({
    file,
    probe: () => { throw new Error('C:\\private\\credential.txt token=abc'); },
    now: () => new Date('2026-12-10T04:00:00.000Z'),
  });
  t.after(() => heartbeat.stop());

  await heartbeat.writeOnce();
  assert.deepEqual(readHeartbeat(file), {
    ts: '2026-12-10T04:00:00.000Z',
    wecom_connected: false,
    model_ready: false,
    last_turn_outcome: null,
    last_turn_at: null,
    error: 'probe_failed',
  });
  const raw = fs.readFileSync(file, 'utf8');
  assert.equal(raw.includes('credential'), false);
  assert.equal(raw.includes('private'), false);
});

test('heartbeat: stop clears the timer and prevents later writes', async (t) => {
  const root = withTempDir(t);
  const file = path.join(root, 'heartbeat.json');
  let probeCalls = 0;
  let scheduled = null;
  let cleared = null;
  let unrefCalls = 0;
  const timer = { unref() { unrefCalls += 1; } };
  const heartbeat = startHeartbeat({
    file,
    intervalMs: 1234,
    probe: () => {
      probeCalls += 1;
      return { wecom_connected: true, model_ready: true, last_turn_outcome: 'completed', last_turn_at: null };
    },
    now: () => new Date('2026-12-10T05:00:00.000Z'),
    setIntervalImpl: (callback, ms) => {
      scheduled = { callback, ms };
      return timer;
    },
    clearIntervalImpl: (handle) => { cleared = handle; },
  });
  t.after(() => heartbeat.stop());

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(probeCalls, 1);
  assert.equal(scheduled.ms, 1234);
  assert.equal(unrefCalls, 1);

  heartbeat.stop();
  scheduled.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(probeCalls, 1);
  assert.equal(cleared, timer);
  assert.equal(fs.existsSync(file), true);
  assert.deepEqual(listTemps(root), []);
});