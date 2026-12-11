import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BlueBotStore } from '../lib/store.js';
import { DEFAULT_RULES } from '../lib/rules.js';
import * as projectFs from '../lib/projects.js';
import { createBlueBotTools, createBlueBotToolDefinitions, TOOL_NAMES } from '../lib/tools.js';

class FakeChannel {
  constructor() {
    this.messages = [];
    this.todos = [];
  }
  async sendMessage(chatId, content, options = {}) {
    this.messages.push({ chatId, content, options });
    return { ok: true, sent_at: '2026-12-10T08:00:00.000Z' };
  }
  async upsertTodo(todo) {
    this.todos.push(todo);
    return { ok: true, id: 'wecom-' + todo.id };
  }
}

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-tools-facts-'));
  const store = new BlueBotStore(':memory:');
  const channel = new FakeChannel();
  projectFs.initializeProject(root, 'p1');
  projectFs.initializeProject(root, 'p2');
  store.createProject({ project_id: 'p1', name: '项目一', chat_id: 'room-1' });
  store.createProject({ project_id: 'p2', name: '项目二', chat_id: 'room-2' });
  store.upsertMember('p1', { userid: 'alice', display_name: 'Alice', is_admin: true });
  store.upsertMember('p1', { userid: 'bob', display_name: 'Bob', is_admin: false });
  store.upsertMember('p2', { userid: 'bob', display_name: 'Bob', is_admin: false });
  store.upsertUser({ userid: 'alice', name: 'Alice' });
  store.upsertUser({ userid: 'bob', name: 'Bob' });
  store.saveRules('p1', DEFAULT_RULES, { createdBy: 'root-admin' });
  store.saveRules('p2', DEFAULT_RULES, { createdBy: 'root-admin' });
  const tools = createBlueBotTools({
    store,
    projects: { ...projectFs, projectsRoot: root },
    channel,
    projectsRoot: root,
    config: { adminUsers: ['root-admin'] },
    now: () => new Date('2026-12-10T08:00:00.000Z'),
    getSessionTurn: () => ({
      msgid: 'turn-msg-42',
      anchor: 'turn-msg-42',
      receivedAt: '2026-12-10T07:59:00.000Z',
    }),
  });
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, store, channel, tools };
}

const alice = { sessionKey: 'u:alice', sessionId: 'session-alice' };
const bob = { sessionKey: 'u:bob', sessionId: 'session-bob' };
const admin = { sessionKey: 'u:root-admin', sessionId: 'session-admin' };

test('tools facts: twelve tools are registered with schemas', () => {
  assert.deepEqual(TOOL_NAMES, [
    'bluebot_project_resolve',
    'bluebot_project_list',
    'bluebot_archive_material',
    'bluebot_wecom_send',
    'bluebot_todo_upsert',
    'bluebot_todo_list',
    'bluebot_user_resolve',
    'bluebot_source_register',
    'bluebot_fact_commit',
    'bluebot_project_review',
    'bluebot_exception_decide',
    'bluebot_report_save',
  ]);
  const definitions = createBlueBotToolDefinitions({
    store: new BlueBotStore(':memory:'),
    projects: projectFs,
    channel: {},
  });
  assert.equal(definitions.length, 12);
  assert.deepEqual(definitions.map((item) => item.name), TOOL_NAMES);
  const byName = new Map(definitions.map((item) => [item.name, item]));
  assert.equal(byName.get('bluebot_source_register').parameters.required.includes('kind'), true);
  assert.equal(byName.get('bluebot_fact_commit').parameters.properties.candidates.maxItems, 50);
  assert.equal(byName.get('bluebot_todo_upsert').parameters.properties.source_key.type, 'string');
  assert.ok(byName.get('bluebot_report_save').parameters.required.includes('window_key'));
});

test('tools facts: identity, project scope, parameter caps, and audit records are enforced', async (t) => {
  const ctx = setup(t);
  const before = ctx.store.listAuditLogs({ event: 'tool.call' }).length;
  const anonymous = await ctx.tools.bluebot_source_register({
    project_id: 'p1', kind: 'text', text: '匿名来源',
  });
  assert.equal(anonymous.ok, false);
  assert.match(anonymous.error, /权限不足/u);
  assert.equal(ctx.store.listAuditLogs({ event: 'tool.call' }).length, before + 1);

  const crossProject = await ctx.tools.bluebot_source_register({
    project_id: 'p2', kind: 'text', text: '跨项目',
  }, alice);
  assert.equal(crossProject.ok, false);
  assert.match(crossProject.error, /权限不足/u);

  const source = await ctx.tools.bluebot_source_register({
    project_id: 'p1', kind: 'text', text: '可核对来源', fact_time: '2026-12-10T07:00:00.000Z',
  }, alice);
  assert.equal(source.kind, 'text');
  assert.equal(source.source.author, 'alice');
  assert.equal(source.source.origin, 'u:alice');
  assert.equal(source.source.anchor, 'turn-msg-42');
  assert.equal(source.source.received_at, '2026-12-10T07:59:00.000Z');

  const tooLong = await ctx.tools.bluebot_source_register({
    project_id: 'p1', kind: 'text', text: 'x'.repeat(20001),
  }, alice);
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /20000/u);

  const emptyCandidates = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1', source_id: source.source.source_id, candidates: [],
  }, alice);
  assert.equal(emptyCandidates.ok, false);
  assert.match(emptyCandidates.error, /非空数组/u);

  const manyCandidates = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: source.source.source_id,
    candidates: Array.from({ length: 51 }, () => ({ kind: 'observation', ledger: 'progress', summary: 'x' })),
  }, alice);
  assert.equal(manyCandidates.ok, false);
  assert.match(manyCandidates.error, /50/u);

  const tooLargeReport = await ctx.tools.bluebot_report_save({
    project_id: 'p1', kind: 'daily', window_key: '2026-12-10', content: 'x'.repeat(20001),
  }, alice);
  assert.equal(tooLargeReport.ok, false);
  assert.match(tooLargeReport.error, /20000/u);

  const audit = ctx.store.listAuditLogs({ event: 'tool.call' });
  assert.equal(audit.length, before + 7);
  assert.ok(audit.every((row) => String(row.details_json).length > 0));
});

test('tools facts: only system or project administrators can decide exceptions', async (t) => {
  const ctx = setup(t);
  const source = await ctx.tools.bluebot_source_register({
    project_id: 'p1', kind: 'text', text: '字段新说法',
  }, alice);
  const pending = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: source.source.source_id,
    candidates: [{ kind: 'field', object: 'project:p1', field: 'summary', value: '新摘要' }],
  }, alice);
  const exceptionId = pending.results[0].exception_id;
  assert.ok(exceptionId);

  const denied = await ctx.tools.bluebot_exception_decide({
    exception_id: exceptionId, decision: 'approve',
  }, bob);
  assert.equal(denied.ok, false);
  assert.match(denied.error, /权限不足/u);

  const approved = await ctx.tools.bluebot_exception_decide({
    exception_id: exceptionId, decision: 'approve', note: '管理员确认',
  }, admin);
  assert.equal(approved.applied, true);
  assert.equal(approved.exception.status, 'approved');

  const secondSource = await ctx.tools.bluebot_source_register({
    project_id: 'p1', kind: 'text', text: '另一个字段说法',
  }, alice);
  const secondPending = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: secondSource.source.source_id,
    candidates: [{ kind: 'field', object: 'project:p1', field: 'scope', value: '二期' }],
  }, alice);
  const rejected = await ctx.tools.bluebot_exception_decide({
    exception_id: secondPending.results[0].exception_id,
    decision: 'reject',
    note: '项目管理员驳回',
  }, alice);
  assert.equal(rejected.applied, false);
  assert.equal(rejected.exception.status, 'rejected');
});

test('tools facts: schedule callers are project-scoped and limited to safe writes', async (t) => {
  const ctx = setup(t);
  const schedule = { sessionId: 'bb-patrol-p1-daily' };
  const projects = await ctx.tools.bluebot_project_list({}, schedule);
  assert.deepEqual(projects.projects.map((project) => project.project_id), ['p1']);

  const review = await ctx.tools.bluebot_project_review({ project_id: 'p1' }, schedule);
  assert.equal(review.project_id, 'p1');
  const crossReview = await ctx.tools.bluebot_project_review({ project_id: 'p2' }, schedule);
  assert.equal(crossReview.ok, false);

  const source = await ctx.tools.bluebot_source_register({
    project_id: 'p1', kind: 'text', text: '巡查来源',
  }, schedule);
  assert.equal(source.source.anchor, 'turn-msg-42');
  assert.equal(source.source.author, null);
  assert.equal(source.source.origin, null);

  const committed = await ctx.tools.bluebot_fact_commit({
    project_id: 'p1',
    source_id: source.source.source_id,
    candidates: [{ kind: 'observation', ledger: 'progress', summary: '巡查进展' }],
  }, schedule);
  assert.equal(committed.results[0].outcome, 'published');

  const noTurnTools = createBlueBotTools({
    store: ctx.store,
    projects: { ...projectFs, projectsRoot: ctx.root },
    channel: ctx.channel,
    projectsRoot: ctx.root,
    config: { adminUsers: ['root-admin'] },
    now: () => new Date('2026-12-10T08:00:00.000Z'),
  });
  const fallbackSource = await noTurnTools.bluebot_source_register({
    project_id: 'p1', kind: 'text', text: '无轮次来源',
  }, schedule);
  assert.equal(fallbackSource.source.anchor, 'turn:2026-12-10T08:00:00.000Z');

  const send = await ctx.tools.bluebot_wecom_send({ chat_id: 'room-1', content: '不应发送' }, schedule);
  assert.equal(send.ok, false);
  const archive = await ctx.tools.bluebot_archive_material({
    project_id: 'p1', source_path: path.join(ctx.root, 'p1', 'progress.md'), version_tag: 'v1',
  }, schedule);
  assert.equal(archive.ok, false);
  const decide = await ctx.tools.bluebot_exception_decide({
    exception_id: 'exc_none', decision: 'approve',
  }, schedule);
  assert.equal(decide.ok, false);
  assert.match(decide.error, /无人值守/u);

  const noKey = await ctx.tools.bluebot_todo_upsert({
    project_id: 'p1', title: '无来源键',
  }, schedule);
  assert.equal(noKey.ok, false);
  const withOwner = await ctx.tools.bluebot_todo_upsert({
    project_id: 'p1', title: '有负责人', source_key: 'follow:1', assignee_userid: 'alice',
  }, schedule);
  assert.equal(withOwner.ok, false);
  const wrongStatus = await ctx.tools.bluebot_todo_upsert({
    project_id: 'p1', title: '错误状态', source_key: 'follow:2', status: 'done',
  }, schedule);
  assert.equal(wrongStatus.ok, false);
  const todo = await ctx.tools.bluebot_todo_upsert({
    project_id: 'p1', title: '巡查跟进', source_key: 'follow:3', status: 'open',
  }, schedule);
  assert.equal(todo.status, 'open');
  assert.equal(todo.source_key, 'follow:3');
  assert.equal(todo.synced_to_wecom, false);

  const patrolRun = ctx.store.beginPatrolRun({
    projectId: 'p1',
    kind: 'daily',
    windowKey: '2026-12-10',
    ruleVersion: 1,
    cursorBefore: null,
  }).run;
  const report = await ctx.tools.bluebot_report_save({
    project_id: 'p1',
    kind: 'daily',
    window_key: '2026-12-10',
    content: '# 巡查\n\n完成。',
    cursor_after: '2026-12-10T08:00:00.000Z',
  }, schedule);
  assert.equal(report.rel_path, 'reports/daily-2026-12-10.md');
  assert.ok(report.sha256);
  assert.equal(report.run.status, 'succeeded');

  const otherFile = path.join(ctx.root, 'p2', 'blocked.txt');
  fs.writeFileSync(otherFile, 'blocked', 'utf8');
  const fileDenied = await ctx.tools.bluebot_source_register({
    project_id: 'p1', kind: 'file', file_path: otherFile,
  }, schedule);
  assert.equal(fileDenied.ok, false);
  assert.match(fileDenied.error, /授权范围/u);
});

test('tools facts: source_key updates the existing follow-up item', async (t) => {
  const ctx = setup(t);
  const first = await ctx.tools.bluebot_todo_upsert({
    project_id: 'p1', title: '资料跟进', source_key: 'material:v1',
  }, alice);
  const other = await ctx.tools.bluebot_todo_upsert({
    project_id: 'p1', title: '另一条', source_key: 'material:other',
  }, alice);
  const second = await ctx.tools.bluebot_todo_upsert({
    project_id: 'p1', title: '资料跟进（更新）', source_key: 'material:v1', todo_id: 999999,
  }, alice);
  assert.equal(second.id, first.id);
  assert.equal(ctx.store.getTodo(first.id).title, '资料跟进（更新）');
  assert.equal(ctx.store.listTodos({ project_id: 'p1' }).length, 2);
  assert.equal(ctx.store.getTodoBySourceKey('p1', 'material:v1').title, '资料跟进（更新）');
});
