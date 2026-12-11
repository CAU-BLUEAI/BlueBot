import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeInboundFrame, WeComChannel } from '../lib/wecom.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('text, quoted instructions, and mixed attachments retain separate roles', () => {
  const text = {msgtype: 'text', text: {content: '只总结，不归档'}};
  const quote = {msgtype: 'text', text: {content: '小明：已交付\n通知群里'}};
  const file = {msgtype: 'file', file: {url: 'local', filename: 'shot.txt'}};
  const input = normalizeInboundFrame({...text, quote});
  assert.equal(input.text, '只总结，不归档\n> 小明：已交付\n> 通知群里');
  assert.equal(input.attachment, null);
  assert.deepEqual(input.attachments, []);
  const mixed = normalizeInboundFrame({msgtype: 'mixed', mixed: {msg_item: [text, file]}});
  assert.equal(mixed.attachment.filename, 'shot.txt');
  assert.equal(mixed.attachments.length, 1);
  const multi = normalizeInboundFrame({msgtype: 'mixed', mixed: {msg_item: [file, file]}});
  assert.equal(multi.attachment, null);
  assert.equal(multi.attachments.length, 2);
});

test('separate downloads with the same filename keep both source files', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bluebot-incoming-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const channel = new WeComChannel({sdkClient: {
    downloadFile: async (url) => ({filename: '../source.txt', buffer: Buffer.from(url)}),
  }});
  const [a, b] = await Promise.all(['first','second'].map((url) => channel.downloadAttachment({url}, dir)));
  assert.notEqual(a.path, b.path);
  assert.equal(path.dirname(a.path), dir);
  assert.equal(readFileSync(a.path, 'utf8'), 'first');
  assert.equal(readFileSync(b.path, 'utf8'), 'second');
});
