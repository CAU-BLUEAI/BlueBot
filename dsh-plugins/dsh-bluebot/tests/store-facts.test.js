import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DEFAULT_RULES } from '../lib/rules.js';
import { BlueBotStore } from '../lib/store.js';

function memoryStore() {
  const store = new BlueBotStore(':memory:');
  store.createProject({ projectId: 'p1', name: 'Project One' });
  return store;
}

test('store facts: rules are versioned and only one version stays active', () => {
  const store = memoryStore();
  try {
    const first = store.saveRules('p1', DEFAULT_RULES, { createdBy: 'admin' });
    assert.equal(first.version, 1);
    assert.equal(first.status, 'active');
    assert.equal(first.rules.patrol.daily, '17:30');
    assert.equal(first.created_by, 'admin');

    const second = store.saveRules('p1', { ...DEFAULT_RULES, stale_days: 30 }, { createdBy: 'admin' });
    assert.equal(second.version, 2);
    assert.equal(store.getActiveRules('p1').version, 2);
    assert.equal(store.listRuleVersions('p1').find((row) => row.version === 1).status, 'superseded');

    const inactive = store.saveRules('p1', { ...DEFAULT_RULES, stale_days: 60 }, { createdBy: 'admin', activate: false });
    assert.equal(inactive.version, 3);
    assert.equal(inactive.status, 'inactive');
    assert.equal(store.getActiveRules('p1').version, 2);
    assert.deepEqual(store.listRuleVersions('p1').map((row) => row.version), [3, 2, 1]);
  } finally {
    store.close();
  }
});

test('store facts: sources deduplicate by project-kind-sha and can be revoked', () => {
  const store = memoryStore();
  try {
    const input = {
      projectId: 'p1',
      kind: 'text',
      origin: 'wecom',
      author: 'u1',
      receivedAt: '2026-12-10T01:00:00.000Z',
      factTime: '2026-12-09T12:00:00.000Z',
      versionLabel: 'v1.2',
      anchor: 'msg-1',
      sha256: 'a'.repeat(64),
      archiveRelPath: 'archive/source.txt',
      excerpt: '第一条资料',
      byteLength: 42,
    };
    const first = store.registerSource(input);
    assert.equal(first.duplicate, false);
    assert.match(first.source.source_id, /^src_/);
    assert.equal(first.source.received_at, input.receivedAt);
    assert.equal(first.source.fact_time, input.factTime);

    const duplicate = store.registerSource({ ...input, excerpt: 'changed' });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.source.source_id, first.source.source_id);

    const otherKind = store.registerSource({ ...input, kind: 'quote' });
    assert.equal(otherKind.duplicate, false);
    assert.notEqual(otherKind.source.source_id, first.source.source_id);

    const revoked = store.revokeSource(first.source.source_id);
    assert.equal(revoked.status, 'revoked');
    assert.match(revoked.revoked_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(store.getSource(first.source.source_id).status, 'revoked');
    assert.equal(store.listSources('p1', { since: '2026-12-10T00:00:00.000Z' }).length, 2);
  } finally {
    store.close();
  }
});

test('store facts: fact writes and events share one transaction and keep history', () => {
  const store = memoryStore();
  try {
    const source = store.registerSource({
      projectId: 'p1', kind: 'text', origin: 'wecom', sha256: 'b'.repeat(64),
    }).source;
    const first = store.recordFact({
      projectId: 'p1',
      objectKey: 'project:p1',
      field: 'status',
      value: { label: 'green', stale: false },
      status: 'confirmed',
      sourceId: source.source_id,
      ruleVersion: 1,
      actor: 'bot',
      action: 'auto_publish',
    });
    assert.equal(first.previous, null);
    assert.match(first.fact.fact_id, /^fact_[0-9a-f]{40}$/);
    assert.deepEqual(first.fact.value, { label: 'green', stale: false });
    assert.equal(typeof first.event.id, 'number');
    assert.equal(first.event.action, 'auto_publish');

    const second = store.recordFact({
      projectId: 'p1',
      objectKey: 'project:p1',
      field: 'status',
      value: { label: 'amber', stale: true },
      status: 'reported',
      sourceId: source.source_id,
      ruleVersion: 2,
      actor: 'u1',
      reason: '资料更新',
      action: 'reported',
    });
    assert.deepEqual(second.previous.value, { label: 'green', stale: false });
    assert.deepEqual(second.fact.value, { label: 'amber', stale: true });
    assert.equal(second.fact.status, 'reported');
    assert.deepEqual(store.getFact('p1', 'project:p1', 'status').value, { label: 'amber', stale: true });

    const events = store.listFactEvents('p1', { factId: first.fact.fact_id });
    assert.equal(events.length, 2);
    assert.equal(events[0].id, second.event.id);
    assert.deepEqual(events[0].new_value, { label: 'amber', stale: true });
    assert.deepEqual(events[0].old_value, { label: 'green', stale: false });
  } finally {
    store.close();
  }
});

test('store facts: open exceptions are idempotent and can only be decided once', () => {
  const store = memoryStore();
  try {
    const input = {
      projectId: 'p1',
      objectKey: 'todo:1',
      field: 'owner',
      currentValue: 'u1',
      proposedValue: 'u2',
      reason: '负责人变更',
      baseEventId: 7,
      ruleVersion: 2,
    };
    const first = store.createException(input);
    assert.equal(first.duplicate, false);
    assert.match(first.exception.exception_id, /^exc_/);
    const duplicate = store.createException({ ...input, reason: '重复提交' });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.exception.exception_id, first.exception.exception_id);

    const decided = store.decideException(first.exception.exception_id, {
      decision: 'approved', decidedBy: 'admin', note: '同意',
    });
    assert.equal(decided.updated, true);
    assert.equal(decided.exception.status, 'approved');
    assert.equal(decided.exception.decided_by, 'admin');
    assert.match(decided.exception.decided_at, /^\d{4}-\d{2}-\d{2}T/);

    const repeated = store.decideException(first.exception.exception_id, {
      decision: 'rejected', decidedBy: 'other',
    });
    assert.equal(repeated.updated, false);
    assert.equal(repeated.exception.status, 'approved');
    assert.equal(repeated.exception.decided_by, 'admin');

    const reopened = store.createException({ ...input, reason: '再次提出' });
    assert.equal(reopened.duplicate, false);
    assert.notEqual(reopened.exception.exception_id, first.exception.exception_id);
    assert.throws(() => store.decideException(reopened.exception.exception_id, { decision: 'maybe' }), TypeError);
  } finally {
    store.close();
  }
});

test('store facts: patrol runs are unique, resumable, and expose the latest succeeded cursor', () => {
  const store = memoryStore();
  try {
    const started = store.beginPatrolRun({
      projectId: 'p1', kind: 'daily', windowKey: '2026-12-10', ruleVersion: 1, cursorBefore: 'c0',
    });
    assert.equal(started.alreadySucceeded, false);
    assert.equal(started.run.status, 'running');
    assert.match(started.run.run_id, /^run_/);

    const sameRunning = store.beginPatrolRun({
      projectId: 'p1', kind: 'daily', windowKey: '2026-12-10', ruleVersion: 1, cursorBefore: 'c0',
    });
    assert.equal(sameRunning.alreadySucceeded, false);
    assert.equal(sameRunning.run.run_id, started.run.run_id);

    const succeeded = store.finishPatrolRun(started.run.run_id, {
      status: 'succeeded', cursorAfter: 'c1', summary: { scanned: 2 },
    });
    assert.equal(succeeded.updated, true);
    assert.equal(succeeded.status, 'succeeded');
    assert.equal(succeeded.cursor_after, 'c1');
    assert.deepEqual(succeeded.summary, { scanned: 2 });
    assert.equal(store.getPatrolCursor('p1', 'daily'), 'c1');

    const repeatedSucceeded = store.beginPatrolRun({
      projectId: 'p1', kind: 'daily', windowKey: '2026-12-10', ruleVersion: 2, cursorBefore: 'c0',
    });
    assert.equal(repeatedSucceeded.alreadySucceeded, true);
    assert.equal(repeatedSucceeded.run.run_id, started.run.run_id);

    const retry = store.beginPatrolRun({
      projectId: 'p1', kind: 'weekly', windowKey: '2026-W50', ruleVersion: 1, cursorBefore: 'c1',
    });
    const failed = store.finishPatrolRun(retry.run.run_id, { status: 'failed', error: 'timeout' });
    assert.equal(failed.status, 'failed');
    const resumed = store.beginPatrolRun({
      projectId: 'p1', kind: 'weekly', windowKey: '2026-W50', ruleVersion: 1, cursorBefore: 'c1',
    });
    assert.equal(resumed.alreadySucceeded, false);
    assert.equal(resumed.run.run_id, retry.run.run_id);
    assert.equal(resumed.run.status, 'running');
    const partial = store.finishPatrolRun(retry.run.run_id, { status: 'partial', cursorAfter: 'c2', summary: { scanned: 1 } });
    assert.equal(partial.status, 'partial');
    assert.equal(store.getPatrolCursor('p1', 'daily'), 'c1');
    assert.equal(store.getPatrolCursor('p1', 'weekly'), null);
  } finally {
    store.close();
  }
});

test('store facts: todo source_key updates the same follow-up item', () => {
  const store = memoryStore();
  try {
    const first = store.upsertTodo({
      projectId: 'p1', title: '跟进资料', status: 'open', sourceKey: 'material:v1',
    });
    assert.match(first.source_key, /^material:v1$/);
    const second = store.upsertTodo({
      projectId: 'p1', title: '跟进资料（更新）', status: 'in_progress', sourceKey: 'material:v1',
    });
    assert.equal(second.id, first.id);
    assert.equal(store.listTodos({ projectId: 'p1' }).length, 1);
    assert.equal(store.getTodoBySourceKey('p1', 'material:v1').title, '跟进资料（更新）');
  } finally {
    store.close();
  }
});

test('store facts: legacy todos tables gain source_key during initialization', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-store-migrate-'));
  const databasePath = path.join(root, 'legacy.db');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE todos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT,
      title TEXT NOT NULL,
      assignee_userid TEXT,
      due_at TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      wecom_todo_id TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  legacy.close();
  const store = new BlueBotStore(databasePath);
  try {
    const columns = store.db.prepare('PRAGMA table_info(todos)').all().map((column) => column.name);
    assert.equal(columns.includes('source_key'), true);
    store.createProject({ projectId: 'p1', name: 'P1' });
    const todo = store.upsertTodo({ projectId: 'p1', title: 'migrated', sourceKey: 'source:1' });
    assert.equal(todo.source_key, 'source:1');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('store: records AI artifacts by sha256 and accepts ai_report sources', () => {
  const store = new BlueBotStore(':memory:');
  try {
    store.createProject({ project_id: 'p1', name: '项目一' });
    assert.equal(store.findArtifact('abc'), null);
    const first = store.recordArtifact({ projectId: 'p1', kind: 'report', sha256: 'abc', relPath: 'reports/daily-2026-12-10.md' });
    assert.equal(first.sha256, 'abc');
    const again = store.recordArtifact({ projectId: 'p1', kind: 'report', sha256: 'abc', relPath: 'reports/daily-2026-12-10.md' });
    assert.equal(again.artifact_id, first.artifact_id);
    const found = store.findArtifact('abc');
    assert.equal(found.project_id, 'p1');
    assert.equal(found.kind, 'report');
    assert.equal(found.rel_path, 'reports/daily-2026-12-10.md');
    assert.equal(store.findArtifact('zzz'), null);

    const source = store.registerSource({ projectId: 'p1', kind: 'ai_report', sha256: 'abc', anchor: 'msg-1' });
    assert.equal(source.source.kind, 'ai_report');
    assert.throws(() => store.recordArtifact({ projectId: 'p1', kind: 'report', sha256: '' }), TypeError);
  } finally {
    store.close();
  }
});
