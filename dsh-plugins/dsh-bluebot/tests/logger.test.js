import test from 'node:test';
import assert from 'node:assert/strict';

import {
  StructuredLogger,
  redactText,
  redactValue,
  summarizeMessage,
} from '../lib/logger.js';

function captureLogger(options = {}) {
  const lines = [];
  const stream = { write(chunk) { lines.push(String(chunk)); } };
  const logger = new StructuredLogger({
    stream,
    clock: () => new Date('2026-12-08T06:00:00.000Z'),
    ...options,
  });
  return { logger, lines };
}

test('logger: emits fixed fields as one JSON line', () => {
  const { logger, lines } = captureLogger();
  logger.info('message.received', { trace_id: 'trace-1', session_key: 'u:1', dur_ms: 12, extra: 'ok' });
  assert.equal(lines.length, 1);
  const row = JSON.parse(lines[0]);
  assert.equal(row.ts, '2026-12-08T06:00:00.000Z');
  assert.equal(row.level, 'INFO');
  assert.equal(row.trace_id, 'trace-1');
  assert.equal(row.event, 'message.received');
  assert.equal(row.session_key, 'u:1');
  assert.equal(row.dur_ms, 12);
  assert.equal(row.extra, 'ok');
});

test('logger: registered secrets and common token patterns are redacted', () => {
  const { logger, lines } = captureLogger({ secrets: ['registered-secret'] });
  logger.error('request.failed', {
    trace_id: 't',
    botSecret: 'registered-secret',
    detail: 'Bearer abcdefghijklmnop and sk-abcdefghijk',
    nested: { apiKey: 'plain-api-key', apiKeyEnv: 'SAFE_REF' },
  });
  const row = JSON.parse(lines[0]);
  assert.equal(row.botSecret, '[REDACTED]');
  assert.equal(row.nested.apiKey, '[REDACTED]');
  assert.equal(row.nested.apiKeyEnv, 'SAFE_REF');
  assert.equal(row.detail.includes('abcdefghijklmnop'), false);
  assert.equal(row.detail.includes('sk-abcdefghijk'), false);
  assert.match(row.detail, /\[REDACTED\]/);
});

test('logger: message fields default to length and 20-character preview', () => {
  const { logger, lines } = captureLogger();
  logger.info('message.received', { message: 'abcdefghijklmnopqrstUVWXYZ' });
  const row = JSON.parse(lines[0]);
  assert.deepEqual(row.message, { len: 26, preview: 'abcdefghijklmnopqrst' });
  assert.equal(JSON.stringify(row).includes('UVWXYZ'), false);
});

test('logger: explicit content logging keeps the full sanitized message', () => {
  const { logger, lines } = captureLogger({ logContent: true });
  logger.info('message.received', { message: 'full-message' });
  assert.equal(JSON.parse(lines[0]).message, 'full-message');
});

test('summarizeMessage and standalone redaction helpers are deterministic', () => {
  assert.deepEqual(summarizeMessage('123456789012345678901'), { len: 21, preview: '12345678901234567890' });
  assert.deepEqual(summarizeMessage('abc', true), { len: 3, content: 'abc' });
  assert.equal(redactText('secret=abc123 and sk-123456789', ['abc123']), 'secret=[REDACTED] and [REDACTED]');
  assert.deepEqual(redactValue({ token: 'x', safe: 'y' }), { token: '[REDACTED]', safe: 'y' });
});