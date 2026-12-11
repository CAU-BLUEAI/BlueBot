import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RATE_LIMITS,
  RateLimiter,
  priorityFor,
} from '../lib/ratelimit.js';

test('ratelimit: default capacities and priority classification', () => {
  assert.equal(DEFAULT_RATE_LIMITS.perMinute, 30);
  assert.equal(DEFAULT_RATE_LIMITS.perHour, 1000);
  assert.equal(priorityFor('final'), 'high');
  assert.equal(priorityFor('card'), 'high');
  assert.equal(priorityFor('notify'), 'high');
  assert.equal(priorityFor('stream_chunk'), 'low');
  assert.equal(priorityFor('normal'), 'normal');
});

test('ratelimit: high-priority reserve protects final messages from stream chunks', () => {
  let now = 0;
  const limiter = new RateLimiter({ perMinute: 3, perHour: 1000, highPriorityReserve: 1, clock: () => now });
  assert.equal(limiter.tryAcquire('g:1', 'stream_chunk'), true);
  assert.equal(limiter.tryAcquire('g:1', 'stream_chunk'), true);
  assert.equal(limiter.tryAcquire('g:1', 'stream_chunk'), false);
  assert.equal(limiter.tryAcquire('g:1', 'final'), true);
  assert.equal(limiter.tryAcquire('g:1', 'stream_chunk'), false);
  const snapshot = limiter.getSnapshot('g:1');
  assert.equal(snapshot.dropped, 2);
  now = 60_000;
  assert.equal(limiter.tryAcquire('g:1', 'stream_chunk'), true);
});

test('ratelimit: hourly bucket is enforced and refills with injected clock', () => {
  let now = 0;
  const limiter = new RateLimiter({ perMinute: 1000, perHour: 2, highPriorityReserve: 0, clock: () => now });
  assert.equal(limiter.tryAcquire('u:1', 'final'), true);
  assert.equal(limiter.tryAcquire('u:1', 'notify'), true);
  const denied = limiter.acquire('u:1', 'final');
  assert.equal(denied.allowed, false);
  assert.ok(denied.retry_after_ms > 0);
  now = 3_600_000;
  assert.equal(limiter.tryAcquire('u:1', 'final'), true);
});

test('ratelimit: low-priority queued chunks are dropped when a high-priority item arrives', () => {
  const limiter = new RateLimiter({ perMinute: 1, perHour: 100, highPriorityReserve: 0, clock: () => 0 });
  assert.equal(limiter.tryAcquire('g:2', 'final'), true);
  assert.equal(limiter.enqueue('g:2', 'chunk-a', 'stream_chunk').accepted, true);
  assert.equal(limiter.enqueue('g:2', 'final-card', 'card').accepted, true);
  assert.equal(limiter.getSnapshot('g:2').queueLength, 1);
  assert.equal(limiter.droppedLowPriority, 1);
});