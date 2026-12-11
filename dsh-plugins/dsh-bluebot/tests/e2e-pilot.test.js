import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as facts from '../lib/facts.js';
import * as projectFs from '../lib/projects.js';
import { DEFAULT_RULES } from '../lib/rules.js';
import { BlueBotStore } from '../lib/store.js';
import { createBlueBotTools, TOOL_NAMES } from '../lib/tools.js';

function setup(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-e2e-')));
  const store = new BlueBotStore(path.join(root, 'bluebot.db'));
  const projectDir = projectFs.initializeProject(root, 'p1').projectDir;
  const channel = {
    messages: [],
    async sendMessage(chatId, content) { this.messages.push({ chatId, content }); return { ok: true, sent_at: new Date().toISOString() }; },
  };
  const config = { adminUsers: ['admin'], projectsRoot: root, workspacesRoot: path.join(root, 'workspaces') };
  const tools = createBlueBotTools({
    store,
    projects: { ...projectFs, projectsRoot: root },
    channel,
    projectsRoot: root,
    config,
    getSessionActor: (sessionId) => (sessionId === 'bb-g-room-1-1' ? 'alice' : null),
    getSessionTurn: (sessionId) => (sessionId === 'bb-g-room-1-1'
      ? { msgid: 'm-1', anchor: 'm-1', receivedAt: '2026-12-10T02:00:00.000Z', userId: 'alice' }
      : null),
  });
  store.createProject({ project_id: 'p1', name: '项目一', chat_id: 'room-1' });
  store.upsertMember('p1', { userid: 'alice', display_name: 'Alice' });
  store.saveRules('p1', DEFAULT_RULES, { createdBy: 'admin' });
  const todo = store.createTodo({ project_id: 'p1', title: '交付镜头 B', assignee_userid: 'alice', due_at: '2026-12-10' });
  const session = (id, cwd) => ({ sessionId: id, agent: { session: { id, header: { cwd } } } });
  const group = { sessionKey: 'g:room-1', ...session('bb-g-room-1-1', projectDir) };
  const dm = { sessionKey: 'u:alice', ...session('bb-u-alice-1', path.join(root, 'workspaces', 'public')) };
  const admin = { sessionKey: 'u:admin', ...session('bb-u-admin-1', projectDir) };
  const patrol = session('bb-patrol-p1-daily', projectDir);
  const factsDeps = {
    store,
    projects: { ...projectFs, projectsRoot: root },
    projectsRoot: root,
    config,
    logger: { warn() {} },
    now: () => new Date('2026-12-10T02:00:00.000Z'),
  };
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, store, projectDir, channel, tools, todo, group, dm, admin, patrol, factsDeps };
}

function ledger(projectDir, name) {
  return fs.readFileSync(path.join(projectDir, name), 'utf8');
}

test('e2e: material feed auto-publishes with a source, and an older version is refused', async (t) => {
  const ctx = setup(t);
  const inbox = path.join(ctx.projectDir, 'inbox');
  fs.mkdirSync(inbox, { recursive: true });
  const file = path.join(inbox, 'shotlist.txt');
  fs.writeFileSync(file, 'v2.3 镜头表', 'utf8');

  const source = await ctx.tools.bluebot_source_register({ project_id: 'p1', kind: 'file', file_path: file, version_label: 'v2.3' }, ctx.group);
  assert.equal(source.source.kind, 'file');
  assert.match(source.source.source_id, /^src_/);
  assert.match(source.source.archive_rel_path, /^archive\//);
  const committed = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: source.source.source_id,
    candidates: [{ kind: 'material_version', material: '镜头表', version: 'v2.3', summary: '更新镜头 B 时长' }],
  }, ctx.group);
  assert.equal(committed.rule_version, 1);
  assert.deepEqual(committed.results.map((item) => item.outcome), ['published']);
  const materials = ledger(ctx.projectDir, 'materials.md');
  assert.match(materials, /v2\.3/);
  assert.match(materials, new RegExp(`<!-- bb:${committed.results[0].fact_id}:${source.source.source_id} -->`));
  assert.equal(ctx.store.getFact('p1', 'material:镜头表', 'material_version').status, 'confirmed');

  // The same entry is visible from another session with its source.
  const review = await ctx.tools.bluebot_project_review({ project_id: 'p1' }, ctx.dm);
  const fact = review.recent_facts.find((item) => item.object_key === 'material:镜头表');
  assert.equal(typeof fact.value === 'object' ? fact.value.version : fact.value, 'v2.3');
  assert.equal(fact.source_id, source.source.source_id);

  // Re-committing the same source changes nothing; an older version is refused.
  const again = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: source.source.source_id,
    candidates: [{ kind: 'material_version', material: '镜头表', version: 'v2.3' }],
  }, ctx.group);
  assert.deepEqual(again.results.map((item) => item.outcome), ['unchanged']);
  const older = await ctx.tools.bluebot_source_register({ project_id: 'p1', kind: 'text', text: '镜头表 v2.1 旧版', version_label: 'v2.1' }, ctx.group);
  const refused = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: older.source.source_id,
    candidates: [{ kind: 'material_version', material: '镜头表', version: 'v2.1' }],
  }, ctx.group);
  assert.deepEqual(refused.results.map((item) => item.outcome), ['rejected']);
  const stored = ctx.store.getFact('p1', 'material:镜头表', 'material_version').value;
  assert.equal(typeof stored === 'object' ? stored.version : stored, 'v2.3');
  assert.equal(ledger(ctx.projectDir, 'materials.md').match(/<!-- bb:/g).length, 1);
});

test('e2e: a commitment change becomes an exception, only an admin can decide, and the decision is applied once', async (t) => {
  const ctx = setup(t);
  const source = await ctx.tools.bluebot_source_register({ project_id: 'p1', kind: 'text', text: '镜头 B 改到 12-11 交付' }, ctx.group);
  const committed = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: source.source.source_id,
    candidates: [{ kind: 'field', object: `todo:${ctx.todo.id}`, field: 'due_at', value: '2026-12-11' }],
  }, ctx.group);
  assert.deepEqual(committed.results.map((item) => item.outcome), ['needs_adjudication']);
  const [exception] = ctx.store.listExceptions('p1', { status: 'open' });
  assert.equal(exception.proposed_value, '2026-12-11');
  assert.equal(exception.current_value, '2026-12-10');
  assert.equal(ctx.store.getTodo(ctx.todo.id).due_at, '2026-12-10');

  const denied = await ctx.tools.bluebot_exception_decide({ exception_id: exception.exception_id, decision: 'approve' }, ctx.dm);
  assert.equal(denied.ok, false);
  assert.match(denied.error, /权限不足/);
  assert.equal(ctx.store.getTodo(ctx.todo.id).due_at, '2026-12-10');

  const approved = await ctx.tools.bluebot_exception_decide({ exception_id: exception.exception_id, decision: 'approve', note: '确认改期' }, ctx.admin);
  assert.equal(approved.exception.status, 'approved');
  assert.equal(ctx.store.getTodo(ctx.todo.id).due_at, '2026-12-11');
  assert.match(ledger(ctx.projectDir, 'progress.md'), /更正/);
  const replay = await ctx.tools.bluebot_exception_decide({ exception_id: exception.exception_id, decision: 'reject' }, ctx.admin);
  assert.equal(replay.ok, false);
  assert.equal(ctx.store.getTodo(ctx.todo.id).due_at, '2026-12-11');
});

test('e2e: observations need a verifiable anchor, AI reports are never evidence, and the pilot sends nothing', async (t) => {
  const ctx = setup(t);
  const text = await ctx.tools.bluebot_source_register({ project_id: 'p1', kind: 'text', text: '镜头 A 动画定版通过' }, ctx.group);
  const published = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: text.source.source_id,
    candidates: [{ kind: 'observation', ledger: 'progress', summary: '镜头 A 动画定版通过' }],
  }, ctx.group);
  assert.deepEqual(published.results.map((item) => item.outcome), ['published']);
  assert.match(ledger(ctx.projectDir, 'progress.md'), /镜头 A 动画定版通过/);

  const anchorless = ctx.store.registerSource({ projectId: 'p1', kind: 'text', sha256: 'no-anchor', receivedAt: '2026-12-10T02:00:00.000Z' });
  const refused = facts.commitFacts(ctx.factsDeps, {
    projectId: 'p1',
    sourceId: anchorless.source.source_id,
    candidates: [{ kind: 'observation', ledger: 'progress', summary: '无出处' }],
    actor: 'alice',
  });
  assert.deepEqual(refused.results.map((item) => item.outcome), ['rejected']);
  assert.match(refused.results[0].reason, /出处/);

  ctx.store.beginPatrolRun({ projectId: 'p1', kind: 'daily', windowKey: '2026-12-10', ruleVersion: 1, cursorBefore: null });
  const report = await ctx.tools.bluebot_report_save({
    project_id: 'p1',
    kind: 'daily',
    window_key: '2026-12-10',
    content: '# 日巡查\n- 数据截至：2026-12-10',
  }, ctx.patrol);
  assert.equal(report.run.status, 'succeeded');
  assert.equal(report.rel_path, 'reports/daily-2026-12-10.md');
  const reportText = fs.readFileSync(path.join(ctx.projectDir, report.rel_path), 'utf8');
  assert.match(reportText, /数据截至/);

  const echoed = await ctx.tools.bluebot_source_register({ project_id: 'p1', kind: 'text', text: reportText }, ctx.group);
  assert.equal(echoed.kind, 'ai_report');
  const rejected = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: echoed.source.source_id,
    candidates: [{ kind: 'observation', ledger: 'progress', summary: '报告复述' }],
  }, ctx.group);
  assert.deepEqual(rejected.results.map((item) => item.outcome), ['rejected']);
  assert.match(rejected.results[0].reason, /AI/);

  const proactive = await ctx.tools.bluebot_wecom_send({ project_id: 'p1', content: '通知主群' }, ctx.dm);
  assert.equal(proactive.ok, false);
  assert.equal(ctx.channel.messages.length, 0);
  const unattendedSend = await ctx.tools.bluebot_wecom_send({ content: '巡查不应发送' }, ctx.patrol);
  assert.equal(unattendedSend.ok, false);
  assert.equal(ctx.channel.messages.length, 0);
});

test('e2e: a rule change is versioned and patrol sessions may only create follow-up todos', async (t) => {
  const ctx = setup(t);
  const next = {
    ...DEFAULT_RULES,
    auto_fields: ['observation'],
    adjudicate_fields: ['material_version', 'owner', 'due_at', 'status', 'priority', 'assignee', 'scope', 'summary'],
  };
  const saved = ctx.store.saveRules('p1', next, { createdBy: 'console' });
  assert.equal(saved.version, 2);
  assert.equal(ctx.store.getActiveRules('p1').version, 2);
  assert.equal(ctx.store.listRuleVersions('p1').length, 2);

  const followUp = await ctx.tools.bluebot_todo_upsert({ project_id: 'p1', title: '补镜头 B 贴图资料', source_key: 'daily-2026-12-10:镜头B' }, ctx.patrol);
  assert.equal(followUp.ok !== false, true);
  const repeat = await ctx.tools.bluebot_todo_upsert({ project_id: 'p1', title: '补镜头 B 贴图资料', source_key: 'daily-2026-12-10:镜头B' }, ctx.patrol);
  assert.equal(repeat.id, followUp.id);
  assert.equal(ctx.store.listTodos({ project_id: 'p1' }).filter((todo) => todo.source_key === 'daily-2026-12-10:镜头B').length, 1);

  const assigned = await ctx.tools.bluebot_todo_upsert({ project_id: 'p1', title: '指派他人', assignee_userid: 'alice', source_key: 'daily-2026-12-10:x' }, ctx.patrol);
  assert.equal(assigned.ok, false);
  const adjudicate = await ctx.tools.bluebot_exception_decide({ exception_id: 'exc_missing', decision: 'approve' }, ctx.patrol);
  assert.equal(adjudicate.ok, false);
  assert.equal(TOOL_NAMES.length, 12);
});
