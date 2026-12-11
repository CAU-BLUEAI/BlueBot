import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ApprovalCoordinator, containsDestructiveDeleteCommand } from '../lib/approvals.js';
import { BlueBotStore } from '../lib/store.js';

test('approvals: destructive command detection is conservative but covers shell/delete commands', () => {
  assert.equal(containsDestructiveDeleteCommand('rm -rf runtime/projects/p1'), true);
  assert.equal(containsDestructiveDeleteCommand('Remove-Item -Recurse C:\\tmp\\x'), true);
  assert.equal(containsDestructiveDeleteCommand('git reset --hard HEAD~1'), true);
  assert.equal(containsDestructiveDeleteCommand('Get-ChildItem runtime/projects'), false);
});

test('approvals: first decision wins and duplicate decisions cannot change state', async () => {
  const coordinator = new ApprovalCoordinator({ timeoutMs: 1000 });
  const pending = coordinator.request({ approvalId: 'race-1', toolName: 'bash', args: { command: 'dir' } });
  const first = coordinator.approve('race-1', 'frontend', 'admin-a');
  const second = coordinator.reject('race-1', 'wecom', 'admin-b');
  const result = await pending;
  assert.equal(first.accepted, true);
  assert.equal(second.accepted, false);
  assert.equal(result.status, 'approved');
  assert.equal(result.decidedBy, 'admin-a');
  assert.equal(coordinator.listPending().length, 0);
  assert.equal(coordinator.getState('race-1').status, 'approved');
});

test('approvals: timeout fails closed as rejected', async () => {
  const coordinator = new ApprovalCoordinator({ timeoutMs: 10 });
  const result = await coordinator.request({ approvalId: 'timeout-1', toolName: 'rm', args: {} });
  assert.equal(result.status, 'rejected');
  assert.equal(result.approved, false);
  assert.equal(result.reason, 'timeout');
});

test('approvals: coordinator persists decisions to SQLite when a store is supplied', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-approval-store-'));
  const store = new BlueBotStore(path.join(root, 'db.sqlite'));
  const coordinator = new ApprovalCoordinator({ store, timeoutMs: 1000 });
  try {
    const pending = coordinator.request({ approvalId: 'persisted-1', toolName: 'bash', requester: 'u1' });
    coordinator.handleWecomDecision('persisted-1', 'approved', 'admin');
    const result = await pending;
    assert.equal(result.status, 'approved');
    assert.equal(store.getApproval('persisted-1').status, 'approved');
    assert.equal(store.listAuditLogs({ event: 'approval.decision' }).length, 1);
  } finally {
    coordinator.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('approvals: both delivery channels failing rejects immediately', async () => {
  const coordinator = new ApprovalCoordinator({
    timeoutMs: 1000,
    sendWecomCard: async () => { throw new Error('offline'); },
    sendFrontend: async () => { throw new Error('offline'); },
  });
  const result = await coordinator.request({ approvalId: 'delivery-failed', toolName: 'bash' });
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'delivery_failed');
});