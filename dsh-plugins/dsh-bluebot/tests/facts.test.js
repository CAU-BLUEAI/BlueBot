import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BlueBotStore } from '../lib/store.js';
import { DEFAULT_RULES } from '../lib/rules.js';
import * as projectFs from '../lib/projects.js';
import { commitFacts, decideException, registerSource, reviewSnapshot, saveReport } from '../lib/facts.js';

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-facts-'));
  const store = new BlueBotStore(':memory:');
  store.createProject({ project_id: 'p1', name: '项目一' });
  projectFs.initializeProject(root, 'p1');
  store.saveRules('p1', options.rules ?? DEFAULT_RULES, { createdBy: 'admin' });
  let current = new Date(options.now ?? '2026-12-10T08:00:00.000Z');
  const deps = {
    store,
    projects: { ...projectFs, projectsRoot: root },
    projectsRoot: root,
    config: {},
    logger: { warn() {} },
    now: () => new Date(current),
  };
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    store,
    deps,
    setNow(value) {
      current = new Date(value);
    },
  };
}

function textSource(ctx, text, overrides = {}) {
  return registerSource(ctx.deps, {
    projectId: 'p1',
    kind: 'text',
    text,
    origin: 'wecom',
    author: 'alice',
    receivedAt: '2026-12-10T08:00:00.000Z',
    anchor: 'msg-1',
    ...overrides,
  }).source;
}

test('facts: text sources deduplicate, keep an excerpt, and detect AI artifacts', (t) => {
  const ctx = setup(t);
  const longText = '甲'.repeat(250);
  const first = registerSource(ctx.deps, {
    projectId: 'p1',
    kind: 'text',
    text: longText,
    origin: 'wecom',
    author: 'alice',
    receivedAt: '2026-12-10T08:00:00.000Z',
    anchor: 'msg-1',
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.kind, 'text');
  assert.equal(first.source.sha256, sha256(longText));
  assert.equal(Array.from(first.source.excerpt).length, 200);
  assert.equal(first.source.byte_length, Buffer.byteLength(longText));

  const duplicate = registerSource(ctx.deps, {
    projectId: 'p1',
    kind: 'text',
    text: longText,
    origin: 'wecom',
    author: 'alice',
    receivedAt: '2026-12-10T08:00:00.000Z',
    anchor: 'msg-2',
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.source.source_id, first.source.source_id);

  const aiText = 'AI 生成的报告结论';
  ctx.store.recordArtifact({
    projectId: 'p1',
    kind: 'report',
    sha256: sha256(aiText),
    relPath: 'reports/daily-2026-12-10.md',
  });
  const ai = registerSource(ctx.deps, {
    projectId: 'p1',
    kind: 'text',
    text: aiText,
    anchor: 'msg-ai',
  });
  assert.equal(ai.kind, 'ai_report');

  const committed = commitFacts(ctx.deps, {
    projectId: 'p1',
    sourceId: ai.source.source_id,
    actor: 'alice',
    candidates: [{ kind: 'observation', ledger: 'progress', summary: '不应发布' }],
  });
  assert.equal(committed.results[0].outcome, 'rejected');
  assert.equal(committed.results[0].reason, 'AI 产物不能作为事实来源');

  const noAnchor = registerSource(ctx.deps, {
    projectId: 'p1',
    kind: 'quote',
    text: '没有消息锚点的引用',
  }).source;
  const missingAnchor = commitFacts(ctx.deps, {
    projectId: 'p1',
    sourceId: noAnchor.source_id,
    actor: 'alice',
    candidates: [{ kind: 'observation', ledger: 'progress', summary: '不应发布' }],
  });
  assert.equal(missingAnchor.results[0].outcome, 'rejected');
  assert.equal(missingAnchor.results[0].reason, '缺少可核对出处');
});

test('facts: file sources are root-checked and archived before registration', (t) => {
  const ctx = setup(t);
  const projectDir = path.join(ctx.root, 'p1');
  const incoming = path.join(projectDir, 'incoming.txt');
  fs.writeFileSync(incoming, 'archived-content', 'utf8');

  const result = registerSource(ctx.deps, {
    projectId: 'p1',
    kind: 'file',
    filePath: incoming,
    origin: 'wecom',
    author: 'alice',
    receivedAt: '2026-12-10T08:00:00.000Z',
    versionLabel: 'v1',
    sessionCwd: projectDir,
    allowedRoots: [projectDir],
  });
  assert.equal(result.source.kind, 'file');
  assert.match(result.source.anchor, /^archive\/.+_v1_incoming\.txt$/u);
  assert.equal(result.source.sha256, sha256('archived-content'));
  assert.equal(fs.readFileSync(path.join(projectDir, result.source.anchor), 'utf8'), 'archived-content');

  const duplicate = registerSource(ctx.deps, {
    projectId: 'p1',
    kind: 'file',
    filePath: incoming,
    sessionCwd: projectDir,
    allowedRoots: [projectDir],
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.source.source_id, result.source.source_id);
  assert.equal(fs.readdirSync(path.join(projectDir, 'archive')).length, 1);

  assert.throws(() => registerSource(ctx.deps, {
    projectId: 'p1',
    kind: 'file',
    filePath: incoming,
    sessionCwd: projectDir,
    allowedRoots: [path.join(os.tmpdir(), 'not-this-project')],
  }), /授权范围/u);
});

test('facts: observations publish once and repeated commits stay idempotent', (t) => {
  const ctx = setup(t);
  const source = textSource(ctx, '项目已完成联调，进入验收。', { anchor: 'msg-observation' });
  const candidates = [{
    kind: 'observation',
    ledger: 'progress',
    summary: '完成联调',
    detail: '等待业务验收',
    fact_time: '2026-12-10T07:30:00.000Z',
  }];
  const first = commitFacts(ctx.deps, { projectId: 'p1', sourceId: source.source_id, actor: 'alice', candidates });
  assert.equal(first.results[0].outcome, 'published');
  const ledger = projectFs.readLedger(ctx.root, 'p1', 'progress.md');
  assert.match(ledger, /## 2026-12-10T07:30:00\.000Z \| 进展 \| 汇报人：alice/u);
  assert.match(ledger, /完成联调/u);
  assert.match(ledger, /等待业务验收/u);
  assert.match(ledger, /<!-- bb:fact_[0-9a-f]+:src_[^>]+ -->/u);

  const repeated = commitFacts(ctx.deps, { projectId: 'p1', sourceId: source.source_id, actor: 'alice', candidates });
  assert.equal(repeated.results[0].outcome, 'unchanged');
  assert.equal((projectFs.readLedger(ctx.root, 'p1', 'progress.md').match(/<!-- bb:/gu) ?? []).length, 1);
});

test('facts: material versions publish newer, reject older, and adjudicate unknown versions', (t) => {
  const ctx = setup(t, { rules: { ...DEFAULT_RULES, terms: { Alpha: '标准资料' } } });
  const v1 = textSource(ctx, '资料版本 1.0', { anchor: 'm-v1' });
  const first = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: v1.source_id, actor: 'alice',
    candidates: [{ kind: 'material_version', material: ' Alpha ', version: '1.0', summary: '首版' }],
  });
  assert.equal(first.results[0].outcome, 'published');
  assert.ok(ctx.store.getFact('p1', 'material:标准资料', 'material_version'));

  const v2 = textSource(ctx, '资料版本 2.0', { anchor: 'm-v2', receivedAt: '2026-12-10T09:00:00.000Z' });
  const newer = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: v2.source_id, actor: 'alice',
    candidates: [{ kind: 'material_version', material: '标准资料', version: '2.0', summary: '新版' }],
  });
  assert.equal(newer.results[0].outcome, 'published');

  const old = textSource(ctx, '资料版本 1.5', { anchor: 'm-old' });
  const older = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: old.source_id, actor: 'alice',
    candidates: [{ kind: 'material_version', material: '标准资料', version: '1.5' }],
  });
  assert.equal(older.results[0].outcome, 'rejected');
  assert.match(older.results[0].reason, /较旧/u);

  const unknown = textSource(ctx, '版本标签无法比较', { anchor: 'm-unknown' });
  const adjudicate = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: unknown.source_id, actor: 'alice',
    candidates: [{ kind: 'material_version', material: '标准资料', version: 'release-x' }],
  });
  assert.equal(adjudicate.results[0].outcome, 'needs_adjudication');
  const current = ctx.store.getFact('p1', 'material:标准资料', 'material_version');
  assert.equal(current.status, 'confirmed');
  assert.equal(current.value.version, '2.0');
  const exception = ctx.store.getException(adjudicate.results[0].exception_id);
  assert.equal(exception.current_value.version, '2.0');
  assert.deepEqual(exception.proposed_value, adjudicate.results[0].exception.proposed_value);
});

test('facts: received_at material ordering uses source receipt time', (t) => {
  const ctx = setup(t, { rules: { ...DEFAULT_RULES, material_version_order: 'received_at' } });
  const olderSource = textSource(ctx, '旧收件', { anchor: 'r1', receivedAt: '2026-12-01T08:00:00.000Z' });
  commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: olderSource.source_id, actor: 'alice',
    candidates: [{ kind: 'material_version', material: '方案', version: '任意A' }],
  });
  const newerSource = textSource(ctx, '新收件', { anchor: 'r2', receivedAt: '2026-12-10T08:00:00.000Z' });
  const published = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: newerSource.source_id, actor: 'alice',
    candidates: [{ kind: 'material_version', material: '方案', version: '任意B' }],
  });
  assert.equal(published.results[0].outcome, 'published');

  const staleSource = textSource(ctx, '更旧收件', { anchor: 'r0', receivedAt: '2026-11-20T08:00:00.000Z' });
  const rejected = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: staleSource.source_id, actor: 'alice',
    candidates: [{ kind: 'material_version', material: '方案', version: '任意C' }],
  });
  assert.equal(rejected.results[0].outcome, 'rejected');
});

test('facts: field exceptions preserve confirmed values and enforce the adjudication baseline', (t) => {
  const ctx = setup(t);
  ctx.store.upsertUser({ userid: 'bob', name: '鲍勃' });
  const todo = ctx.store.createTodo({ project_id: 'p1', title: '交付验收', status: 'open' });
  const statusSource = textSource(ctx, '状态改为已完成', { anchor: 'field-status' });
  const pending = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: statusSource.source_id, actor: 'alice',
    candidates: [{ kind: 'field', object: 'todo:' + todo.id, field: 'status', value: 'done' }],
  });
  assert.equal(pending.results[0].outcome, 'needs_adjudication');
  const exception = ctx.store.getException(pending.results[0].exception_id);
  assert.equal(exception.status, 'open');
  assert.equal(exception.current_value, 'open');
  assert.equal(exception.proposed_value, 'done');

  const approved = decideException(ctx.deps, {
    exceptionId: exception.exception_id,
    decision: 'approve',
    actor: 'root-admin',
    note: '已确认完成',
  });
  assert.equal(approved.applied, true);
  assert.equal(approved.fact.status, 'confirmed');
  assert.equal(approved.todo.status, 'done');
  assert.match(projectFs.readLedger(ctx.root, 'p1', 'progress.md'), /更正/u);
  assert.throws(() => decideException(ctx.deps, {
    exceptionId: exception.exception_id,
    decision: 'approve',
    actor: 'root-admin',
  }), /已处理/u);

  const ownerSource = textSource(ctx, '负责人改为鲍勃', { anchor: 'field-owner' });
  const ownerPending = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: ownerSource.source_id, actor: 'alice',
    candidates: [{ kind: 'field', object: 'todo:' + todo.id, field: 'owner', value: '鲍勃' }],
  });
  const ownerException = ctx.store.getException(ownerPending.results[0].exception_id);
  ctx.store.recordFact({
    projectId: 'p1',
    objectKey: ownerException.object_key,
    field: ownerException.field,
    value: 'alice',
    status: 'confirmed',
    sourceId: ownerSource.source_id,
    ruleVersion: 1,
    actor: 'someone',
    action: 'reported',
  });
  assert.throws(() => decideException(ctx.deps, {
    exceptionId: ownerException.exception_id,
    decision: 'approve',
    actor: 'root-admin',
  }), /刷新/u);

  const rejectSource = textSource(ctx, '驳回负责人变更', { anchor: 'field-reject' });
  const rejectedPending = commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: rejectSource.source_id, actor: 'alice',
    candidates: [{ kind: 'field', object: 'todo:' + todo.id, field: 'due_at', value: '2026-12-31' }],
  });
  const rejected = decideException(ctx.deps, {
    exceptionId: rejectedPending.results[0].exception_id,
    decision: 'reject',
    actor: 'root-admin',
    note: '日期未确认',
  });
  assert.equal(rejected.applied, false);
  assert.equal(ctx.store.getException(rejectedPending.results[0].exception_id).status, 'rejected');
});

test('facts: review snapshot reports deltas, overdue work, stale evidence, and missing fields', (t) => {
  const ctx = setup(t, { now: '2026-12-20T08:00:00.000Z', rules: { ...DEFAULT_RULES, stale_days: 7 } });
  const oldSource = textSource(ctx, '旧资料', {
    anchor: 'old-material',
    receivedAt: '2026-12-01T08:00:00.000Z',
  });
  commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: oldSource.source_id, actor: 'alice',
    candidates: [{ kind: 'material_version', material: '旧资料', version: '1.0' }],
  });
  const progressSource = textSource(ctx, '十天前进展', {
    anchor: 'old-progress',
    receivedAt: '2026-12-10T08:00:00.000Z',
  });
  commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: progressSource.source_id, actor: 'alice',
    candidates: [{ kind: 'observation', ledger: 'progress', summary: '上次进展', fact_time: '2026-12-10T08:00:00.000Z' }],
  });
  const openSource = textSource(ctx, '需要裁决', { anchor: 'open-field' });
  commitFacts(ctx.deps, {
    projectId: 'p1', sourceId: openSource.source_id, actor: 'alice',
    candidates: [{ kind: 'field', object: 'project:p1', field: 'summary', value: '新摘要' }],
  });
  const overdue = ctx.store.createTodo({ project_id: 'p1', title: '已逾期', due_at: '2026-12-01', status: 'open' });
  const missing = ctx.store.createTodo({ project_id: 'p1', title: '缺字段', status: 'in_progress' });
  const snapshot = reviewSnapshot(ctx.deps, { projectId: 'p1', since: '2026-12-15T00:00:00.000Z' });
  assert.equal(snapshot.project_id, 'p1');
  assert.equal(snapshot.rule_version, 1);
  assert.equal(snapshot.cursor, '2026-12-15T00:00:00.000Z');
  assert.equal(snapshot.open_exceptions.length, 1);
  assert.deepEqual(snapshot.overdue_todos.map((todo) => todo.id), [overdue.id]);
  assert.equal(snapshot.stale_materials.length, 1);
  assert.equal(snapshot.stale_progress_days, 10);
  assert.ok(snapshot.missing_fields.some((item) => item.todo_id === missing.id));
  assert.ok(Array.isArray(snapshot.recent_facts));
});

test('facts: reports are written, hashed, registered, and finish a running patrol', (t) => {
  const ctx = setup(t);
  const run = ctx.store.beginPatrolRun({
    projectId: 'p1',
    kind: 'daily',
    windowKey: '2026-12-10',
    ruleVersion: 1,
    cursorBefore: null,
  }).run;
  const saved = saveReport(ctx.deps, {
    projectId: 'p1',
    kind: 'daily',
    windowKey: '2026-12-10',
    content: '# 今日巡查\n\n无异常。',
    runId: run.run_id,
    cursorAfter: '2026-12-10T08:00:00.000Z',
    actor: 'patrol',
  });
  assert.equal(saved.rel_path, 'reports/daily-2026-12-10.md');
  assert.equal(saved.sha256, sha256(fs.readFileSync(path.join(ctx.root, 'p1', saved.rel_path), 'utf8')));
  assert.match(fs.readFileSync(path.join(ctx.root, 'p1', saved.rel_path), 'utf8'), /^> 数据截至：2026-12-10T08:00:00\.000Z/u);
  assert.equal(ctx.store.findArtifact(saved.sha256).kind, 'report');
  assert.equal(saved.run.status, 'succeeded');
  assert.equal(saved.run.cursor_after, '2026-12-10T08:00:00.000Z');
  assert.throws(() => saveReport(ctx.deps, {
    projectId: 'p1',
    kind: 'daily',
    windowKey: '2026-12-10',
    content: '重复',
    runId: run.run_id,
  }), /不存在或非运行中/u);
});
