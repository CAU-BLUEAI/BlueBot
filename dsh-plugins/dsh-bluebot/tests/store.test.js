import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BlueBotStore, percentile } from '../lib/store.js';

function tempStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-store-'));
  const store = new BlueBotStore(path.join(root, 'bluebot.db'));
  return { root, store, cleanup() { store.close(); fs.rmSync(root, { recursive: true, force: true }); } };
}

test('store: project and member CRUD round-trip', () => {
  const { store, cleanup } = tempStore();
  try {
    const project = store.createProject({ projectId: 'p1', name: 'PJW', chatId: 'chat-1', notifyEnabled: true });
    assert.equal(project.project_id, 'p1');
    assert.equal(project.notify_enabled, 1);
    assert.equal(project.notifyEnabled, true);
    assert.equal(store.findProjectByName('pjw').project_id, 'p1');
    assert.equal(store.resolveProject({ chatId: 'chat-1' }).project_id, 'p1');
    const updated = store.updateProject('p1', { name: 'PJW-2', notifyEnabled: false });
    assert.equal(updated.name, 'PJW-2');
    assert.equal(updated.notifyEnabled, false);
    const member = store.upsertMember('p1', { userid: 'u1', displayName: 'Alice', role: 'owner', notifyOnUpdate: false });
    assert.equal(member.display_name, 'Alice');
    assert.equal(member.notify_on_update, 0);
    assert.equal(store.listMembers('p1').length, 1);
    assert.deepEqual(store.replaceMembers('p1', [{ userid: 'u2', displayName: 'Bob' }]).map((item) => item.userid), ['u2']);
    assert.equal(store.deleteProject('p1'), 1);
    assert.equal(store.getProject('p1'), null);
  } finally {
    cleanup();
  }
});

test('store: dedup expires after 24h and can be cleaned', () => {
  const { store, cleanup } = tempStore();
  const t = Date.parse('2026-12-08T00:00:00.000Z');
  try {
    const first = store.markDedup('msg-1', 'g:1', { now: t, ttlMs: 1000 });
    assert.equal(first.inserted, true);
    assert.equal(store.isDuplicate('msg-1', { now: t + 500 }), true);
    assert.equal(store.isDuplicate('msg-1', { now: t + 1001 }), false);
    assert.equal(store.markDedup('msg-1', 'g:1', { now: t + 1001, ttlMs: 1000 }).inserted, true);
    assert.equal(store.cleanupExpiredDedup({ now: t + 5000 }), 1);
    assert.equal(store.isDuplicate('msg-1', { now: t + 5001 }), false);
  } finally {
    cleanup();
  }
});

test('store: session mapping increments session sequence', () => {
  const { store, cleanup } = tempStore();
  try {
    const first = store.nextSession('u:alice');
    assert.equal(first.session_id, 'bb-u-alice-1');
    const second = store.nextSession('u:alice', ({ sequence }) => `custom-${sequence}`);
    assert.equal(second.session_id, 'custom-2');
    assert.equal(second.sequence, 2);
    assert.equal(store.getSessionMapping('u:alice').session_id, 'custom-2');
  } finally {
    cleanup();
  }
});

test('store: todo CRUD and filters', () => {
  const { store, cleanup } = tempStore();
  try {
    store.createProject({ projectId: 'p1', name: 'P1' });
    const todo = store.createTodo({ projectId: 'p1', title: 'check shot B', assigneeUserid: 'u1', dueAt: '2026-12-10', createdBy: 'u2' });
    assert.equal(todo.id, 1);
    assert.equal(todo.status, 'open');
    assert.equal(store.listTodos({ projectId: 'p1', assigneeUserid: 'u1' }).length, 1);
    const updated = store.updateTodo(todo.id, { status: 'done', title: 'checked shot B' });
    assert.equal(updated.status, 'done');
    assert.equal(store.listTodos({ status: ['open', 'done'] }).length, 1);
    assert.equal(store.deleteTodo(todo.id), 1);
    assert.equal(store.getTodo(todo.id), null);
  } finally {
    cleanup();
  }
});

test('store: approvals, audits and percentile metrics persist', () => {
  const { store, cleanup } = tempStore();
  try {
    const approval = store.createApproval({ approvalId: 'a1', toolName: 'bash', args: { command: 'dir' }, requester: 'u1' });
    assert.equal(approval.status, 'pending');
    assert.deepEqual(approval.args, { command: 'dir' });
    const decided = store.decideApproval('a1', { status: 'approved', actor: 'admin', source: 'frontend' });
    assert.equal(decided.updated, true);
    assert.equal(decided.approval.status, 'approved');
    assert.equal(store.decideApproval('a1', 'rejected', 'other', 'wecom').updated, false);
    const auditId = store.appendAudit({ event: 'approval.decision', actor: 'admin', toolName: 'bash', decision: 'approved' });
    assert.equal(auditId, 1);
    assert.equal(store.listAuditLogs({ event: 'approval.decision' }).length, 1);
    for (const duration of [10, 20, 30, 40]) store.recordMetric({ name: 'turn', durationMs: duration });
    const stats = store.getLatencyStats('turn');
    assert.equal(stats.count, 4);
    assert.equal(stats.p50, 25);
    assert.equal(stats.p95, 38.5);
    assert.equal(percentile([4, 1, 3, 2], 0.5), 2.5);
  } finally {
    cleanup();
  }
});
test('store: session configs support CRUD, incremental updates, and DM listing', () => {
  const { store, cleanup } = tempStore();
  try {
    const created = store.upsertSessionConfig({
      sessionKey: 'u:alice',
      userid: 'alice',
      displayName: 'Alice',
      modelProvider: 'deepseek',
      modelId: 'deepseek-chat',
      reasoningEffort: 'high',
      boundProjectIds: ['p1', 'p2'],
      lastActiveAt: '2026-12-08T01:00:00.000Z',
      messageCount: 2,
    });
    assert.equal(created.session_key, 'u:alice');
    assert.equal(created.display_name, 'Alice');
    assert.deepEqual(created.bound_project_ids, ['p1', 'p2']);
    assert.equal(created.message_count, 2);

    const updated = store.upsertSessionConfig({
      sessionKey: 'u:alice',
      userid: 'alice',
      modelId: 'deepseek-reasoner',
      boundProjectIds: ['p2'],
      lastActiveAt: '2026-12-08T02:00:00.000Z',
      messageCount: 1,
    });
    assert.equal(updated.model_provider, 'deepseek');
    assert.equal(updated.model_id, 'deepseek-reasoner');
    assert.equal(updated.reasoning_effort, 'high');
    assert.deepEqual(updated.bound_project_ids, ['p2']);
    assert.equal(updated.message_count, 3);

    store.setSessionMap('u:alice', 'bb-u-alice-2', { sequence: 2 });
    store.createProject({ projectId: 'p2', name: 'P2' });
    store.createTodo({ projectId: 'p2', title: 'open-a', assigneeUserid: 'alice', status: 'open' });
    store.createTodo({ projectId: 'p2', title: 'open-b', assigneeUserid: 'alice', status: 'in_progress' });
    store.createTodo({ projectId: 'p2', title: 'done-a', assigneeUserid: 'alice', status: 'done' });
    store.createTodo({ projectId: 'p2', title: 'other', assigneeUserid: 'bob', status: 'open' });
    store.upsertSessionConfig({ sessionKey: 'g:room-1', userid: 'alice', messageCount: 5 });

    const list = store.listDmSessionConfigs();
    assert.equal(list.length, 1);
    assert.equal(list[0].session_id, 'bb-u-alice-2');
    assert.deepEqual(list[0].todo_stats, { total: 3, open: 2, done: 1 });
    assert.equal(list[0].open_todo_count, 2);
  } finally {
    cleanup();
  }
});

test('store: project admin roles, shared-member queries, and DM/group deletion', () => {
  const { store, cleanup } = tempStore();
  try {
    store.createProject({
      projectId: 'p-adm',
      name: 'Alpha',
      chats: [
        { chat_id: 'chat-main', is_primary: true },
        { chat_id: 'chat-ext', is_primary: false },
      ],
    });
    store.upsertMember('p-adm', { userid: 'proj-admin', displayName: 'Lead', role: 'PM', isAdmin: true });
    store.upsertMember('p-adm', { userid: 'colleague', displayName: 'Member', role: 'Art', isAdmin: false });

    assert.equal(store.isProjectAdmin('p-adm', 'proj-admin'), true);
    assert.equal(store.isProjectAdmin('p-adm', 'colleague'), false);
    assert.equal(store.listAdminProjects('proj-admin').length, 1);
    assert.equal(store.listSharedMemberProjects('proj-admin', 'colleague').length, 1);
    assert.equal(store.listSharedMemberProjects('proj-admin', 'outsider').length, 0);

    store.upsertSessionConfig({ sessionKey: 'u:colleague', userid: 'colleague', displayName: 'Member' });
    store.setSessionMap('u:colleague', 'bb-u-colleague-1');
    const delDm = store.deleteDmSession('u:colleague');
    assert.equal(delDm.deleted, true);
    assert.equal(store.getSessionConfig('u:colleague'), null);
    assert.equal(store.getSessionMap('u:colleague'), null);

    store.upsertGroupSession({ chat_id: 'chat-main', chat_name: '主群' });
    store.setSessionMap('g:chat-main', 'bb-g-chat-main-1');
    const delGrp = store.deleteGroupSession('chat-main');
    assert.equal(delGrp.deleted, true);
    assert.equal(store.getGroupSession('chat-main'), null);
    // Primary chat should fall back cleanly to remaining chat-ext
    assert.equal(store.getProject('p-adm').chat_id, 'chat-ext');
  } finally {
    cleanup();
  }
});

test('store: lists metrics and counts turn outcomes without mixing them into latency stats', () => {
  const store = new BlueBotStore(':memory:');
  try {
    store.recordMetric({ name: 'turn.total_ms', trace_id: 't1', session_key: 'u:alice', duration_ms: 120, success: true });
    store.recordMetric({ name: 'turn.total_ms', trace_id: 't2', session_key: 'u:alice', duration_ms: 480, success: false, metadata: { rate_limited: true } });
    store.recordMetric({ name: 'turn.outcome', trace_id: 't1', session_key: 'u:alice', success: true, metadata: { outcome: 'completed' } });
    store.recordMetric({ name: 'turn.outcome', trace_id: 't2', session_key: 'u:alice', success: false, metadata: { outcome: 'final_not_sent' } });
    store.recordMetric({ name: 'turn.outcome', trace_id: 't3', session_key: 'u:alice', success: false, metadata: { outcome: 'cancelled' } });

    const rows = store.listMetrics({ name: 'turn.total_ms' });
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.success), [false, true]);
    assert.equal(rows[1].trace_id, 't1');
    assert.equal(rows[0].metadata.rate_limited, true);

    const counts = store.getOutcomeCounts();
    assert.deepEqual(counts, {
      total: 3,
      success: 1,
      failed: 2,
      byOutcome: { completed: 1, final_not_sent: 1, cancelled: 1 },
    });
    // Outcome rows carry no duration and never pollute latency percentiles.
    assert.deepEqual(store.getLatencyStats('turn.outcome'), { count: 0, p50: null, p95: null, min: null, max: null, avg: null });
    assert.equal(store.getLatencyStats('turn.total_ms').count, 2);
  } finally {
    store.close();
  }
});
