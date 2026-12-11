import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import { DEFAULT_RULES } from '../lib/rules.js';
import { ChatIntake } from '../lib/chat-intake.js';
import { restoreOverview } from '../lib/facts.js';
import { publishOverview } from '../lib/overview.js';
import { BlueBotStore } from '../lib/store.js';
import { ApprovalCoordinator } from '../lib/approvals.js';
import { createBlueBotApiHandler, isLocalHost, isLoopbackHost } from '../lib/http.js';

function tempFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-http-'));
  const dshHome = path.join(root, 'dsh-home');
  const projectsRoot = path.join(root, 'projects');
  fs.mkdirSync(path.join(dshHome, 'skills', 'project-record'), { recursive: true });
  fs.writeFileSync(path.join(dshHome, 'skills', 'project-record', 'SKILL.md'), '# Project Record\n', 'utf8');
  const store = new BlueBotStore(path.join(root, 'bluebot.db'));
  return { root, dshHome, projectsRoot, store };
}

function send(server, method, route, body, headers = {}) {
  const address = server.address();
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port: address.port,
      method,
      path: route,
      headers: {
        host: `127.0.0.1:${address.port}`,
        ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function start(fixture, overrides = {}) {
  const coordinator = new ApprovalCoordinator({ store: fixture.store, timeoutMs: 30000 });
  const cardUpdates = [];
  const handler = createBlueBotApiHandler({
    store: fixture.store,
    ctx: { get: (name) => (name === 'connection' ? { requestRejection: () => undefined } : undefined) },
    config: {
      host: '127.0.0.1',
      port: 3090,
      dshHome: fixture.dshHome,
      projectsRoot: fixture.projectsRoot,
      databasePath: path.join(fixture.root, 'bluebot.db'),
      maxConcurrency: 3,
      permissionPreset: 'workspace-write',
      allowedUsers: ['alice'],
      adminUsers: ['admin'],
      botId: 'bot-1',
      botSecret: 'super-secret-never-return',
      modelApiKey: 'model-secret-never-return',
      model: { provider: 'gateway', baseURL: 'https://example.test/v1', model: 'm1' },
    },
    envPath: path.join(fixture.root, '.env'),
    presetPath: path.join(fixture.root, 'preset.txt'),
    approvalCoordinator: coordinator,
    updateApprovalCard: async (id, value) => cardUpdates.push({ id, value }),
    getStatus: () => ({ connected: true, status: 'connected', startedAt: new Date(Date.now() - 5000).toISOString(), activeSessions: 2 }),
    ...overrides,
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, coordinator, cardUpdates, close: async () => { coordinator.close(); await new Promise((resolve) => server.close(resolve)); } };
}

test('client.js is pure ASCII, BOM-free and syntactically valid', async () => {
  const file = fileURLToPath(new URL('../lib/client.js', import.meta.url));
  const bytes = fs.readFileSync(file);
  assert.equal(bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF, false);
  assert.ok(bytes.every((byte) => byte < 128));
  assert.equal(new Function(bytes.toString('ascii')).constructor, Function);
  const source = bytes.toString('ascii');
  assert.match(source, /window\.__ModuleLoader__\.load/);
  assert.match(source, /sidebar\.panellist/);
  assert.match(source, /settings\.section/);
  assert.match(source, /dm-sessions/);
  assert.match(source, /group-sessions/);
  assert.match(source, /overflowY:\s*"auto"/);
  assert.match(source, /defaultModelProvider/);
  assert.match(source, /defaultReasoningEffort/);
  assert.match(source, /dsw-alias-button-primary-fill/);
  assert.match(source, /dsw-alias-label-primary-foreground/);
  assert.match(source, /bb-btn-primary/);
  assert.match(source, /wordBreak:\s*"break-all"/);
  assert.match(source, /dmTitle/);
  assert.match(source, /UsersPanel/);
  assert.match(source, /ProjectLedgerBlock/);
  assert.match(source, /ProjectTodosBlock/);
  assert.match(source, /ProjectRulesBlock/);
  assert.match(source, /ProjectExceptionsBlock/);
  assert.match(source, /h\(ProjectOverviewBlock/);
  assert.match(source, /h\(ProjectIntakeBlock/);
  assert.match(source, /h\(SourceEvidence/);
  const dictionary = source.match(/var T = \{([\s\S]*?)\n  \};/)[1];
  const keys = [...dictionary.matchAll(/^\s*(\w+):/gm)].map((match) => match[1]);
  assert.equal(new Set(keys).size, keys.length, 'UI labels must have unique keys');
  const auditLabel = dictionary.match(/^\s*audit: ("[^"]*")/m)[1];
  assert.equal(JSON.parse(auditLabel), '审计记录');
  assert.match(source, /id: "approvals", label: T\.audit/);
  assert.match(source, /\/rules/);
  assert.match(source, /\/exceptions/);
  assert.match(source, /\\u9879\\u76ee\\u89c4\\u5219/);
  assert.match(source, /\\u5f85\\u88c1\\u51b3/);
  assert.match(source, /primaryChat/);
  assert.equal(source.includes('tab === "ledgers"'), false);
  assert.equal(source.includes('quick-config'), false);
  assert.equal(source.includes('apiKey'), false);
});

test('Host validation accepts only loopback literals', () => {
  assert.equal(isLoopbackHost('127.0.0.1:3090'), true);
  assert.equal(isLoopbackHost('localhost:3090'), true);
  assert.equal(isLoopbackHost('[::1]:3090'), true);
  assert.equal(isLoopbackHost('evil.example:3090'), false);
  assert.equal(isLoopbackHost('127.0.0.1.evil.example'), false);
});

test('HTTP Host validation accepts local interface IPs for LAN access', async (t) => {
  const lan = '192.0.2.14';
  t.mock.method(os, 'networkInterfaces', () => ({
    fixture: [{ address: lan, family: 'IPv4', internal: false }],
  }));
  assert.equal(isLocalHost(`${lan}:3090`), true);
  assert.equal(isLocalHost('203.0.113.9:3090'), false);
  const fixture = tempFixture();
  const app = await start(fixture);
  try {
    const port = app.server.address().port;
    const ok = await send(app.server, 'GET', '/dsh-bluebot/api/status', undefined, { host: `${lan}:${port}` });
    assert.equal(ok.status, 200);
    const foreign = await send(app.server, 'GET', '/dsh-bluebot/api/status', undefined, { host: `203.0.113.9:${port}` });
    assert.equal(foreign.status, 403);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP API requires the DSH authenticated console session', async () => {
  const fixture = tempFixture();
  const withConnection = (rejection) => ({
    ctx: { get: (name) => (name === 'connection' ? { requestRejection: () => rejection } : undefined) },
  });
  try {
    const unauthenticated = await start(fixture, withConnection(401));
    try {
      const status = await send(unauthenticated.server, 'GET', '/dsh-bluebot/api/status');
      assert.equal(status.status, 401);
      assert.equal(status.json.error.code, 'CONSOLE_UNAUTHORIZED');
      for (const route of ['/projects/p1/intake', '/projects/p1/sources/src1', '/audit?trace=t1']) {
        const read = await send(unauthenticated.server, 'GET', '/dsh-bluebot/api' + route);
        assert.equal(read.status, 401);
      }
      const write = await send(unauthenticated.server, 'POST', '/dsh-bluebot/api/config', { adminUsers: 'attacker' });
      assert.equal(write.status, 401);
      const restore = await send(unauthenticated.server, 'POST', '/dsh-bluebot/api/projects/p1/overview/restore', { expectedRevision: 2 });
      assert.equal(restore.status, 401);
      assert.equal(fixture.store.listAuditLogs({ event: 'approval.decision.frontend' }).length, 0);
    } finally {
      await unauthenticated.close();
    }

    const untrusted = await start(fixture, withConnection(403));
    try {
      const status = await send(untrusted.server, 'GET', '/dsh-bluebot/api/status');
      assert.equal(status.status, 403);
      assert.equal(status.json.error.code, 'CONSOLE_FORBIDDEN');
    } finally {
      await untrusted.close();
    }

    const withoutAuthenticator = await start(fixture, { ctx: { get: () => undefined } });
    try {
      const status = await send(withoutAuthenticator.server, 'GET', '/dsh-bluebot/api/status');
      assert.equal(status.status, 503);
      assert.equal(status.json.error.code, 'CONSOLE_AUTH_UNAVAILABLE');
    } finally {
      await withoutAuthenticator.close();
    }
  } finally {
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP status reports latency per turn stage and outcome counts', async () => {
  const fixture = tempFixture();
  const app = await start(fixture);
  try {
    const empty = await send(app.server, 'GET', '/dsh-bluebot/api/status');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.json.latencyByMetric.total, { count: 0, p50: null, p95: null, min: null, max: null, avg: null });
    assert.deepEqual(empty.json.outcomes, { total: 0, success: 0, failed: 0, byOutcome: {} });

    fixture.store.recordMetric({ name: 'turn.first_feedback_ms', trace_id: 't1', session_key: 'u:alice', duration_ms: 120 });
    fixture.store.recordMetric({ name: 'turn.first_content_ms', trace_id: 't1', session_key: 'u:alice', duration_ms: 900 });
    fixture.store.recordMetric({ name: 'turn.total_ms', trace_id: 't1', session_key: 'u:alice', duration_ms: 2400 });
    fixture.store.recordMetric({ name: 'turn.outcome', trace_id: 't1', session_key: 'u:alice', success: true, metadata: { outcome: 'completed' } });
    fixture.store.recordMetric({ name: 'turn.outcome', trace_id: 't2', session_key: 'u:alice', success: false, metadata: { outcome: 'final_not_sent' } });

    const status = await send(app.server, 'GET', '/dsh-bluebot/api/status');
    assert.equal(status.json.latencyByMetric.first_feedback.p50, 120);
    assert.equal(status.json.latencyByMetric.first_content.p50, 900);
    assert.equal(status.json.latencyByMetric.total.p50, 2400);
    assert.equal(status.json.p95, 2400);
    assert.deepEqual(status.json.outcomes, { total: 2, success: 1, failed: 1, byOutcome: { completed: 1, final_not_sent: 1 } });
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP config/status rejects invalid host and dangerous preset and never exposes secrets', async () => {
  const fixture = tempFixture();
  const app = await start(fixture);
  try {
    const bad = await send(app.server, 'GET', '/dsh-bluebot/api/config', undefined, { host: 'evil.example' });
    assert.equal(bad.status, 403);
    const status = await send(app.server, 'GET', '/dsh-bluebot/api/status');
    assert.equal(status.status, 200);
    assert.equal(status.json.connected, true);
    assert.equal(status.json.pluginVersion, '0.1.0');
    const config = await send(app.server, 'GET', '/dsh-bluebot/api/config');
    assert.equal(config.status, 200);
    assert.equal(config.text.includes('super-secret-never-return'), false);
    assert.equal(config.text.includes('model-secret-never-return'), false);
    assert.equal(config.json.config.botSecretConfigured, true);
    const unsafe = await send(app.server, 'POST', '/dsh-bluebot/api/config', { permissionPreset: 'danger-full-access' });
    assert.equal(unsafe.status, 400);
    assert.equal(unsafe.json.error.code, 'DANGER_FULL_ACCESS_FORBIDDEN');
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP config save reconnects only when bot credentials change', async () => {
  const fixture = tempFixture();
  let reconnects = 0;
  const app = await start(fixture, { reconnect: async () => { reconnects += 1; } });
  try {
    const adminSave = await send(app.server, 'POST', '/dsh-bluebot/api/config', {
      botId: 'bot-1',
      adminUsers: 'admin2',
      maxConcurrency: 3,
    });
    assert.equal(adminSave.status, 200);
    assert.equal(reconnects, 0);
    assert.deepEqual(adminSave.json.config.adminUsers, ['admin2']);
    const botSave = await send(app.server, 'POST', '/dsh-bluebot/api/config', { botId: 'bot-2' });
    assert.equal(botSave.status, 200);
    assert.equal(reconnects, 1);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('HTTP project, ledger, todo and skill flows enforce path safety', async () => {
  const fixture = tempFixture();
  const app = await start(fixture);
  try {
    const created = await send(app.server, 'POST', '/dsh-bluebot/api/projects', { projectId: 'p1', name: 'Alpha', chatId: 'chat-1', members: [{ userid: 'alice', displayName: 'Alice' }] });
    assert.equal(created.status, 201);
    assert.equal(created.json.project.members.length, 1);
    const listed = await send(app.server, 'GET', '/dsh-bluebot/api/projects');
    assert.equal(listed.json.projects.length, 1);
    const member = await send(app.server, 'POST', '/dsh-bluebot/api/projects/p1/members', { userid: 'bob', displayName: 'Bob', notifyOnUpdate: false });
    assert.equal(member.status, 200);
    assert.equal(member.json.member.notifyOnUpdate, false);
    const ledgerWrite = await send(app.server, 'PUT', '/dsh-bluebot/api/projects/p1/ledger?file=progress', { content: '# progress\n\nupdated' });
    assert.equal(ledgerWrite.status, 200);
    const ledgerRead = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p1/ledger?file=progress');
    assert.equal(ledgerRead.json.content, '# progress\n\nupdated');
    const traversal = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p1/ledger?file=../secret');
    assert.equal(traversal.status, 400);
    const projectTraversal = await send(app.server, 'GET', '/dsh-bluebot/api/projects/..%2Fescape/ledger?file=progress');
    assert.equal(projectTraversal.status, 400);
    const todo = await send(app.server, 'POST', '/dsh-bluebot/api/todos', { projectId: 'p1', title: 'ship', assigneeUserid: 'alice' });
    assert.equal(todo.status, 201);
    const done = await send(app.server, 'PATCH', `/dsh-bluebot/api/todos/${todo.json.todo.id}`, { status: 'done' });
    assert.equal(done.json.todo.status, 'done');
    const skills = await send(app.server, 'GET', '/dsh-bluebot/api/skills');
    assert.equal(skills.json.skills.length, 1);
    const skillWrite = await send(app.server, 'PUT', '/dsh-bluebot/api/skills/project-record', { content: '# Updated\n' });
    assert.equal(skillWrite.status, 200);
    const skillRead = await send(app.server, 'GET', '/dsh-bluebot/api/skills/project-record');
    assert.equal(skillRead.json.content, '# Updated\n');
    const skillTraversal = await send(app.server, 'PUT', '/dsh-bluebot/api/skills/..%2Fescape', { content: 'bad' });
    assert.equal(skillTraversal.status, 400);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP approvals are disabled and expose history only', async () => {
  const fixture = tempFixture();
  const app = await start(fixture);
  try {
    const queue = await send(app.server, 'GET', '/dsh-bluebot/api/approvals');
    assert.equal(queue.status, 200);
    assert.equal(queue.json.pending.length, 0);
    assert.equal(Array.isArray(queue.json.history), true);
    const decided = await send(app.server, 'POST', '/dsh-bluebot/api/approvals/legacy-approval/decide', { decision: 'approved', actor: 'admin' });
    assert.equal(decided.status, 410);
    assert.equal(decided.json.error.code, 'APPROVAL_DISABLED');
    assert.equal(app.cardUpdates.length, 0);
    assert.equal(fixture.store.listAuditLogs({ event: 'approval.decision.frontend' }).length, 0);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP models parses the DSH patch without exposing provider secrets', async () => {
  const fixture = tempFixture();
  const patchPath = path.join(fixture.root, 'cordis.patch.yml');
  fs.writeFileSync(patchPath, [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      gateway:',
    '        name: Test Gateway',
    '        apiKeyEnv: TEST_GATEWAY_KEY',
    '        baseURL: https://gateway.example/v1',
    '        models:',
    '          - id: deepseek-v4.1',
    '            name: DeepSeek V4.1',
    '            contextWindow: 1048576',
    '            reasoningEfforts:',
    '              low: low',
    '              high: high',
    '- id: agent-default-model',
    '  config:',
    '    provider: gateway',
    '    model: deepseek-v4.1',
  ].join('\n'), 'utf8');
  const app = await start(fixture, { dshPatchPath: patchPath });
  try {
    const response = await send(app.server, 'GET', '/dsh-bluebot/api/models');
    assert.equal(response.status, 200);
    assert.equal(response.json.providers.length, 1);
    assert.equal(response.json.providers[0].id, 'gateway');
    assert.equal(response.json.providers[0].displayName, 'Test Gateway');
    assert.deepEqual(response.json.providers[0].models[0].reasoningEfforts, ['low', 'high']);
    assert.deepEqual(response.json.defaultModel, { provider: 'gateway', model: 'deepseek-v4.1' });
    assert.equal(response.text.includes('sk-'), false);
    assert.equal(response.text.includes('TEST_GATEWAY_KEY'), false);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP dm-sessions lists, patches and creates a new session', async () => {
  const fixture = tempFixture();
  fixture.store.setSessionMap('u:alice', 'dm-alice-1');
  fixture.store.upsertSessionConfig({ sessionKey: 'u:alice', userid: 'alice' });
  fixture.store.createTodo({ title: 'follow up', assigneeUserid: 'alice', status: 'open' });
  const app = await start(fixture);
  try {
    const listed = await send(app.server, 'GET', '/dsh-bluebot/api/dm-sessions');
    assert.equal(listed.status, 200);
    assert.equal(listed.json.sessions.length, 1);
    assert.equal(listed.json.sessions[0].sessionKey, 'u:alice');
    assert.equal(listed.json.sessions[0].sessionId, 'dm-alice-1');
    assert.equal(listed.json.sessions[0].openTodoCount, 1);

    const patched = await send(app.server, 'PATCH', '/dsh-bluebot/api/dm-sessions/u%3Aalice', {
      displayName: 'Alice Chen',
      modelProvider: 'gateway',
      modelId: 'deepseek-v4.1',
      reasoningEffort: 'high',
      boundProjectIds: ['p1', 'p2'],
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.session.displayName, 'Alice Chen');
    assert.deepEqual(patched.json.session.boundProjectIds, ['p1', 'p2']);
    assert.equal(fixture.store.listAuditLogs({ event: 'dm-session.update' }).length, 1);

    const reset = await send(app.server, 'POST', '/dsh-bluebot/api/dm-sessions/u%3Aalice/new', {});
    assert.equal(reset.status, 200);
    assert.match(reset.json.sessionId, /alice-2/);
    assert.equal(fixture.store.getSessionMapping('u:alice').session_id, reset.json.sessionId);
    assert.equal(fixture.store.listAuditLogs({ event: 'dm-session.new' }).length, 1);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP config persists global default model and reasoningEffort without reconnecting bot', async () => {
  const fixture = tempFixture();
  let reconnectCalls = 0;
  const app = await start(fixture, {
    reconnect: async () => { reconnectCalls += 1; },
  });
  try {
    const initial = await send(app.server, 'GET', '/dsh-bluebot/api/config');
    assert.equal(initial.status, 200);
    assert.equal(initial.json.config.defaultModelProvider, '');
    assert.equal(initial.json.config.defaultModelId, '');
    assert.equal(initial.json.config.defaultReasoningEffort, '');

    const saved = await send(app.server, 'POST', '/dsh-bluebot/api/config', {
      defaultModelProvider: 'helinming',
      defaultModelId: 'deepseek-v4.1-flash',
      defaultReasoningEffort: 'high',
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.config.defaultModelProvider, 'helinming');
    assert.equal(saved.json.config.defaultModelId, 'deepseek-v4.1-flash');
    assert.equal(saved.json.config.defaultReasoningEffort, 'high');
    assert.equal(reconnectCalls, 0);

    const envText = fs.readFileSync(path.join(fixture.root, '.env'), 'utf8');
    assert.match(envText, /BLUEBOT_DEFAULT_MODEL_PROVIDER="helinming"/);
    assert.match(envText, /BLUEBOT_DEFAULT_MODEL_ID="deepseek-v4\.1-flash"/);
    assert.match(envText, /BLUEBOT_DEFAULT_REASONING_EFFORT="high"/);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP group-sessions and multi-chat projects stay bidirectionally synced', async () => {
  const fixture = tempFixture();
  fixture.store.upsertGroupSession({ chat_id: 'chat-a', chat_name: '主群' });
  fixture.store.upsertGroupSession({ chat_id: 'chat-b', chat_name: '分支群' });
  fixture.store.upsertSessionConfig({ sessionKey: 'u:alice', userid: 'alice', displayName: 'Alice', boundProjectIds: [] });
  const app = await start(fixture);
  try {
    const created = await send(app.server, 'POST', '/dsh-bluebot/api/projects', {
      projectId: 'p-multi',
      name: '巨石迷阵',
      chats: [
        { chat_id: 'chat-a', chat_name: '主群', is_primary: true },
        { chat_id: 'chat-b', chat_name: '分支群', is_primary: false },
      ],
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.project.chat_id, 'chat-a');
    assert.equal(created.json.project.chats.length, 2);

    const groups = await send(app.server, 'GET', '/dsh-bluebot/api/group-sessions');
    assert.equal(groups.status, 200);
    assert.equal(groups.json.groups.length, 2);
    const chatB = groups.json.groups.find((g) => g.chat_id === 'chat-b');
    assert.equal(chatB.project_id, 'p-multi');
    assert.equal(chatB.workspaceScope, 'project');
    assert.equal(chatB.isPrimary, false);

    // Promote chat-b to primary via group-sessions PATCH
    const promoted = await send(app.server, 'PATCH', '/dsh-bluebot/api/group-sessions/chat-b', {
      isPrimary: true,
      modelProvider: 'helinming',
      modelId: 'deepseek-v4.1-flash',
    });
    assert.equal(promoted.status, 200);
    assert.equal(promoted.json.group.isPrimary, true);
    assert.equal(fixture.store.getProject('p-multi').chat_id, 'chat-b');

    // Reset group session
    const reset = await send(app.server, 'POST', '/dsh-bluebot/api/group-sessions/chat-b/new', {});
    assert.equal(reset.status, 200);
    assert.match(reset.json.sessionId, /bb-g-chat-b-/);

    // Bind DM to single project -> workspaceScope becomes project
    await send(app.server, 'PATCH', '/dsh-bluebot/api/dm-sessions/u%3Aalice', { boundProjectIds: ['p-multi'] });
    const dms = await send(app.server, 'GET', '/dsh-bluebot/api/dm-sessions');
    assert.equal(dms.json.sessions[0].workspaceScope, 'project');
    assert.equal(dms.json.sessions[0].workspaceTitle, '巨石迷阵');

    const listed = await send(app.server, 'GET', '/dsh-bluebot/api/projects');
    const proj = listed.json.projects.find((p) => p.project_id === 'p-multi');
    assert.equal(proj.dmSessions.length, 1);
    assert.equal(proj.dmSessions[0].userid, 'alice');
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP deletes DM/group sessions, edits DM memory.md, and toggles project admin members', async () => {
  const fixture = tempFixture();
  const workspacesRoot = path.join(fixture.root, 'workspaces');
  fs.mkdirSync(workspacesRoot, { recursive: true });
  fixture.store.createProject({ projectId: 'p-1', name: 'Project 1', chatId: 'chat-del' });
  fixture.store.upsertSessionConfig({ sessionKey: 'u:alice', userid: 'alice', displayName: 'Alice' });
  fixture.store.setSessionMap('u:alice', 'bb-u-alice-1');
  fixture.store.upsertGroupSession({ chat_id: 'chat-del', chat_name: 'To Delete' });
  fixture.store.setSessionMap('g:chat-del', 'bb-g-chat-del-1');
  const disposed = [];
  const app = await start(fixture, {
    config: {
      host: '127.0.0.1',
      port: 3090,
      dshHome: fixture.dshHome,
      projectsRoot: fixture.projectsRoot,
      workspacesRoot,
      databasePath: path.join(fixture.root, 'bluebot.db'),
      maxConcurrency: 3,
      permissionPreset: 'workspace-write',
      allowedUsers: ['alice'],
      adminUsers: ['admin'],
      botId: 'bot-1',
      botSecret: 's',
      model: { provider: 'gateway', baseURL: 'https://example.test/v1', model: 'm1' },
    },
    disposeSession: async (sessionId, sessionKey) => disposed.push({ sessionId, sessionKey }),
  });
  try {
    // 1) Project admin member toggle
    const added = await send(app.server, 'POST', '/dsh-bluebot/api/projects/p-1/members', {
      userid: 'alice',
      displayName: 'Alice',
      role: 'PM',
      isAdmin: true,
      notifyOnUpdate: true,
    });
    assert.equal(added.status, 200);
    assert.equal(added.json.member.isAdmin, true);

    // 2) DM memory.md GET & PUT
    const memGet = await send(app.server, 'GET', '/dsh-bluebot/api/dm-sessions/u%3Aalice/memory');
    assert.equal(memGet.status, 200);
    assert.match(memGet.json.content, /私聊专属记忆/);
    const memPut = await send(app.server, 'PUT', '/dsh-bluebot/api/dm-sessions/u%3Aalice/memory', {
      content: '# 记忆\n喜欢简洁汇报\n',
    });
    assert.equal(memPut.status, 200);
    assert.match(memPut.json.content, /喜欢简洁汇报/);

    // 3) Delete DM session (memory.md preserved)
    const delDm = await send(app.server, 'DELETE', '/dsh-bluebot/api/dm-sessions/u%3Aalice');
    assert.equal(delDm.status, 200);
    assert.equal(delDm.json.deleted, true);
    assert.equal(delDm.json.memoryRetained, true);
    assert.equal(fixture.store.getSessionConfig('u:alice'), null);
    assert.equal(fs.existsSync(memGet.json.memoryPath), true);

    // 4) Delete Group session
    const delGrp = await send(app.server, 'DELETE', '/dsh-bluebot/api/group-sessions/chat-del');
    assert.equal(delGrp.status, 200);
    assert.equal(delGrp.json.deleted, true);
    assert.equal(fixture.store.getGroupSession('chat-del'), null);
    assert.equal(fixture.store.getProject('p-1').chat_id, null);
    assert.equal(disposed.length, 2);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP dm-sessions returns saved display name, custom title and model after a patch', async () => {
  const fixture = tempFixture();
  fixture.store.upsertSessionConfig({ sessionKey: 'u:alice', userid: 'alice' });
  const app = await start(fixture);
  try {
    const patched = await send(app.server, 'PATCH', '/dsh-bluebot/api/dm-sessions/u%3Aalice', {
      displayName: 'Alice Chen',
      title: 'Alice - DYQL POI',
      modelProvider: 'gateway',
      modelId: 'deepseek-v4.1',
      reasoningEffort: 'high',
      boundProjectIds: ['p1'],
    });
    assert.equal(patched.status, 200);

    const listed = await send(app.server, 'GET', '/dsh-bluebot/api/dm-sessions');
    assert.equal(listed.status, 200);
    const session = listed.json.sessions[0];
    assert.equal(session.displayName, 'Alice Chen');
    assert.equal(session.title, 'Alice - DYQL POI');
    assert.equal(session.modelProvider, 'gateway');
    assert.equal(session.modelId, 'deepseek-v4.1');
    assert.equal(session.reasoningEffort, 'high');
    assert.deepEqual(session.boundProjectIds, ['p1']);

    const stored = fixture.store.getSessionConfig('u:alice');
    assert.equal(stored.display_name, 'Alice Chen');
    assert.equal(stored.title, 'Alice - DYQL POI');
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP dm-sessions new session mints an id that cannot collide with an older log', async () => {
  const fixture = tempFixture();
  fixture.store.setSessionMap('u:alice', 'bb-u-alice-1');
  const app = await start(fixture);
  try {
    const reset = await send(app.server, 'POST', '/dsh-bluebot/api/dm-sessions/u%3Aalice/new', {});
    assert.equal(reset.status, 200);
    assert.match(reset.json.sessionId, /^bb-u-alice-2-[0-9a-f]{6}$/);
    assert.equal(fixture.store.getSessionMapping('u:alice').session_id, reset.json.sessionId);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP users directory supports create, list, patch and delete', async () => {
  const fixture = tempFixture();
  const app = await start(fixture);
  try {
    const created = await send(app.server, 'POST', '/dsh-bluebot/api/users', {
      userid: 'wo-alice',
      name: '张三',
      aliases: ['zhangsan', '老张'],
      role: 'TA',
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.user.name, '张三');
    assert.deepEqual(created.json.user.aliases, ['zhangsan', '老张']);

    const listed = await send(app.server, 'GET', '/dsh-bluebot/api/users');
    assert.equal(listed.status, 200);
    assert.equal(listed.json.users.length, 1);
    assert.equal(listed.json.users[0].userid, 'wo-alice');

    const patched = await send(app.server, 'PATCH', '/dsh-bluebot/api/users/wo-alice', { name: '张三丰', note: '负责人' });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.user.name, '张三丰');
    assert.equal(patched.json.user.note, '负责人');
    assert.deepEqual(patched.json.user.aliases, ['zhangsan', '老张']);

    const removed = await send(app.server, 'DELETE', '/dsh-bluebot/api/users/wo-alice');
    assert.equal(removed.status, 200);
    const after = await send(app.server, 'GET', '/dsh-bluebot/api/users');
    assert.equal(after.json.users.length, 0);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP projects expose the bound primary notification group', async () => {
  const fixture = tempFixture();
  fixture.store.createProject({ project_id: 'p1', name: '大鱼囚笼', chat_id: 'wr-room-1' });
  fixture.store.setProjectChats('p1', [{ chat_id: 'wr-room-1', chat_name: '大鱼囚笼项目群', is_primary: true }]);
  const app = await start(fixture);
  try {
    const listed = await send(app.server, 'GET', '/dsh-bluebot/api/projects');
    assert.equal(listed.status, 200);
    const project = listed.json.projects[0];
    assert.equal(project.primaryChat.chatId, 'wr-room-1');
    assert.equal(project.primaryChat.chatName, '大鱼囚笼项目群');
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});


test('HTTP project rules list, save, validate and trigger patrol refresh', async () => {
  const fixture = tempFixture();
  fixture.store.createProject({ project_id: 'p-rules', name: 'Rules Project' });
  const patrolCalls = [];
  const app = await start(fixture, { ensurePatrol: async (projectId) => patrolCalls.push(projectId) });
  try {
    const empty = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-rules/rules');
    assert.equal(empty.status, 200);
    assert.equal(empty.json.active, null);
    assert.deepEqual(empty.json.history, []);

    const saved = await send(app.server, 'PUT', '/dsh-bluebot/api/projects/p-rules/rules', { rules: { ...DEFAULT_RULES, stale_days: 21 }, activate: true, createdBy: 'attacker' });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.rules.version, 1);
    assert.equal(saved.json.rules.status, 'active');
    assert.equal(saved.json.rules.created_by, 'console');
    assert.equal(saved.json.rules.rules.stale_days, 21);
    assert.deepEqual(patrolCalls, ['p-rules']);

    const listed = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-rules/rules');
    assert.equal(listed.status, 200);
    assert.equal(listed.json.active.version, 1);
    assert.equal(listed.json.history.length, 1);

    const saveAnyway = await send(app.server, 'PUT', '/dsh-bluebot/api/projects/p-rules/rules', { rules: { ...DEFAULT_RULES, stale_days: 22 } });
    assert.equal(saveAnyway.status, 200);
    assert.equal(saveAnyway.json.rules.version, 2);
    assert.equal(listed.json.active.version, 1);
    assert.equal(listed.json.history.length, 1);

    const invalid = await send(app.server, 'PUT', '/dsh-bluebot/api/projects/p-rules/rules', { rules: [] });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error.code, 'RULES_INVALID');
    assert.match(invalid.json.error.message, /rules/);
    assert.equal(patrolCalls.length, 2);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP project exceptions list and decide once with console actor', async () => {
  const fixture = tempFixture();
  fixture.store.createProject({ project_id: 'p-exc', name: 'Exception Project' });
  const first = fixture.store.createException({
    projectId: 'p-exc',
    objectKey: 'todo:1',
    field: 'owner',
    currentValue: 'alice',
    proposedValue: 'bob',
    reason: 'source update',
    sourceId: null,
  }).exception;
  let list = await Promise.resolve(null);
  const decisions = [];
  const app = await start(fixture, {
    facts: {
      decideException: async (input) => {
        decisions.push(input);
        const decided = fixture.store.decideException(input.exceptionId, {
          decision: input.decision === 'approve' ? 'approved' : 'rejected',
          decidedBy: input.actor,
          note: input.note,
        });
        return { ...decided, applied: true };
      },
    },
  });
  try {
    list = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-exc/exceptions?status=open');
    assert.equal(list.status, 200);
    assert.equal(list.json.exceptions.length, 1);
    assert.equal(list.json.exceptions[0].exception_id, first.exception_id);
    assert.deepEqual(list.json.exceptions[0].current_value, 'alice');
    assert.deepEqual(list.json.exceptions[0].proposed_value, 'bob');

    const approved = await send(app.server, 'POST', '/dsh-bluebot/api/exceptions/' + encodeURIComponent(first.exception_id) + '/decide', { decision: 'approve', note: 'ok', actor: 'attacker' });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.exception.status, 'approved');
    assert.deepEqual(decisions[0], { exceptionId: first.exception_id, decision: 'approve', actor: 'console', note: 'ok' });
    const audit = fixture.store.listAuditLogs({ event: 'exception.decision.console' });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor, 'console');

    const duplicate = await send(app.server, 'POST', '/dsh-bluebot/api/exceptions/' + encodeURIComponent(first.exception_id) + '/decide', { decision: 'reject' });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.error.code, 'EXCEPTION_ALREADY_DECIDED');
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP project exceptions reject decision and degrade when facts are unavailable', async () => {
  const fixture = tempFixture();
  fixture.store.createProject({ project_id: 'p-exc2', name: 'Exception Project 2' });
  const exception = fixture.store.createException({
    projectId: 'p-exc2', objectKey: 'project:p-exc2', field: 'status', currentValue: 'green', proposedValue: 'amber',
  }).exception;
  const app = await start(fixture, {
    facts: {
      decideException: async (input) => ({ exception: { ...exception, status: 'rejected', decided_by: input.actor }, updated: true }),
    },
  });
  try {
    const rejected = await send(app.server, 'POST', '/dsh-bluebot/api/exceptions/' + encodeURIComponent(exception.exception_id) + '/decide', { decision: 'reject' });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.json.exception.status, 'rejected');
    assert.equal(rejected.json.exception.decided_by, 'console');
  } finally {
    await app.close();
  }
  const missing = await start(fixture, { facts: undefined });
  try {
    const noFacts = await send(missing.server, 'GET', '/dsh-bluebot/api/projects/p-exc2/review');
    assert.equal(noFacts.status, 503);
    assert.equal(noFacts.json.error.code, 'FACTS_UNAVAILABLE');
    const noDecision = await send(missing.server, 'POST', '/dsh-bluebot/api/exceptions/' + encodeURIComponent(exception.exception_id) + '/decide', { decision: 'approve' });
    assert.equal(noDecision.status, 503);
    assert.equal(noDecision.json.error.code, 'FACTS_UNAVAILABLE');
  } finally {
    await missing.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HTTP project review passes through the facts snapshot', async () => {
  const fixture = tempFixture();
  fixture.store.createProject({ project_id: 'p-review', name: 'Review Project' });
  const calls = [];
  const snapshot = { project_id: 'p-review', cursor: 9, new_sources: [], open_exceptions: [], overdue_todos: [] };
  const app = await start(fixture, { facts: { reviewSnapshot: async (input) => { calls.push(input); return snapshot; } } });
  try {
    const response = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-review/review?since=2026-12-01T00:00:00.000Z');
    assert.equal(response.status, 200);
    assert.deepEqual(response.json.review, snapshot);
    assert.equal(calls[0].projectId, 'p-review');
    assert.equal(calls[0].since, '2026-12-01T00:00:00.000Z');
    assert.ok(calls[0].now instanceof Date);
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('project intake exposes only metadata for its own fragments in a mixed receipt', async (t) => {
  const fixture = tempFixture();
  fixture.store.createProject({ project_id: 'p-a', name: '山海' });
  fixture.store.createProject({ project_id: 'p-b', name: '星海' });
  const intake = new ChatIntake(fixture.store);
  const batch = intake.prepare({
    msgid: 'incoming-7', sessionKey: 'u:alice', userId: 'alice',
    text: '山海的镜头已交片。\n星海的镜头调色已完成。\n顺便问一句，Excel 怎么求和？',
  }, { adminUsers: ['alice'] });
  assert.equal(batch.mixed, true);
  const app = await start(fixture);
  t.after(async () => { await app.close(); fixture.store.close(); fs.rmSync(fixture.root, { recursive: true, force: true }); });
  for (const projectId of ['p-a', 'p-b']) {
    const response = await send(app.server, 'GET', '/dsh-bluebot/api/projects/' + projectId + '/intake');
    assert.equal(response.status, 200);
    assert.equal(response.json.items.length, 1);
    const [item] = response.json.items;
    assert.deepEqual(Object.keys(item).sort(), ['batchId', 'createdAt', 'intent', 'segmentId', 'status', 'updatedAt']);
    assert.equal(item.segmentId, batch.segments.find((part) => part.projectId === projectId).segmentId);
    assert.equal(item.batchId, batch.batchId);
    assert.equal(item.status, 'pending');
    assert.equal(item.intent, 'record');
  }
  assert.equal((await send(app.server, 'GET', '/dsh-bluebot/api/projects/missing/intake')).status, 404);
});

test('project evidence links resolve bounded excerpts only inside their own project', async (t) => {
  const fixture = tempFixture();
  for (const id of ['p-a', 'p-b']) fixture.store.createProject({ project_id: id, name: id });
  const excerpt = '这是一段来源。'.repeat(50);
  const { source } = fixture.store.registerSource({ projectId: 'p-a', kind: 'quote', sha256: 'test-digest',
    anchor: 'incoming-7:L2', excerpt, origin: 'private-origin', author: 'private-author', archiveRelPath: 'private/archive.txt' });
  const app = await start(fixture);
  t.after(async () => { await app.close(); fixture.store.close(); fs.rmSync(fixture.root, { recursive: true, force: true }); });
  const url = '/sources/' + encodeURIComponent(source.source_id);
  const response = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-a' + url);
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.source, { id: source.source_id, kind: 'quote', status: 'active',
    receivedAt: source.received_at, anchor: 'incoming-7:L2', excerpt: excerpt.slice(0, 200) });
  const outside = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-b' + url);
  assert.equal(outside.status, 404);
  const absent = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-b/sources/missing');
  assert.deepEqual(outside.json, absent.json);
});

test('overview restore creates an audited revision, rejects stale requests and preserves local edits', async (t) => {
  const fixture = tempFixture();
  const { store, projectsRoot } = fixture;
  const id = 'p-review';
  store.createProject({ project_id: id, name: '审阅测试' });
  store.saveRules(id, { ...DEFAULT_RULES, automation: { publish_overview: true } });
  const projectDir = path.join(projectsRoot, id);
  const app = await start(fixture, { facts: { restoreOverview: (args) => restoreOverview({ store, projectsRoot }, args) } });
  t.after(async () => { await app.close(); store.close(); fs.rmSync(fixture.root, { recursive: true, force: true }); });
  const url = '/dsh-bluebot/api/projects/' + id + '/overview';
  assert.equal((await send(app.server, 'GET', url)).json.current_overview, null);
  const patrol = store.beginPatrolRun({ projectId: id, kind: 'daily', windowKey: '2026-12-01' }).run;
  store.finishPatrolRun(patrol.run_id, { status: 'partial', error: 'fixture-internal-error' });
  store.createProject({ project_id: 'p-other', name: '另一项目' });
  store.beginPatrolRun({ projectId: 'p-other', kind: 'weekly', windowKey: '2026-W49' });
  const history = await send(app.server, 'GET', url);
  assert.deepEqual(history.json.recent_runs.map((run) => [run.id, run.status]), [[patrol.run_id, 'partial']]);
  assert.equal(history.text.includes('fixture-internal-error'), false);
  publishOverview(store, id, projectDir, '2026-12-01T00:00:00.000Z');
  const todo = store.createTodo(id, { title: '核对镜头' });
  publishOverview(store, id, projectDir, '2026-12-01T00:05:00.000Z');
  const before = (await send(app.server, 'GET', url)).json.current_overview;
  assert.equal(before.revision, 2);
  assert.equal(before.changes.added[0].key, 'todo:' + todo.id);
  assert.equal((await send(app.server, 'POST', url + '/restore', {})).status, 400);
  assert.equal((await send(app.server, 'POST', url + '/restore', { expectedRevision: 1 })).status, 409);
  const result = await send(app.server, 'POST', url + '/restore', { expectedRevision: 2, actor: 'ignored' });
  assert.equal(result.status, 200);
  assert.equal(result.json.restored.restored_from, 1);
  assert.equal(result.json.restored.overview_revision, 3);
  const after = (await send(app.server, 'GET', url)).json.current_overview;
  assert.equal(after.revision, 3);
  assert.deepEqual(after.sections.todos, []);
  assert.equal(after.changes.removed[0].key, 'todo:' + todo.id);
  assert.equal(store.getTodo(todo.id).title, '核对镜头');
  const [audit] = store.listAuditLogs({ event: 'overview.restore' });
  assert.equal(audit.actor, 'console');
  assert.equal(audit.details.project_id, id);
  assert.equal((await send(app.server, 'POST', url + '/restore', { expectedRevision: 2 })).status, 409);
  const edited = path.join(projectDir, after.rel_path);
  fs.appendFileSync(edited, '人工批注\n');
  assert.equal((await send(app.server, 'GET', url)).json.current_overview.manual_conflict, true);
  assert.equal((await send(app.server, 'POST', url + '/restore', { expectedRevision: 3 })).status, 409);
  assert.match(fs.readFileSync(edited, 'utf8'), /人工批注/);
  assert.equal(store.listAuditLogs({ event: 'overview.restore' }).length, 1);
});

test('audit traces filter and paginate events while keeping secret details redacted', async (t) => {
  const fixture = tempFixture();
  fixture.store.appendAudit({ event: 'skill.loaded', traceId: 'trace-1', details: { skill: 'project-record', token: 'fixture-value' } });
  fixture.store.appendAudit({ event: 'skill.tool.result', traceId: 'trace-1', details: { ok: true, outcomes: ['published'] } });
  fixture.store.appendAudit({ event: 'skill.selected', traceId: 'trace-2', details: { skill: 'todo-tracker' } });
  const app = await start(fixture);
  t.after(async () => { await app.close(); fixture.store.close(); fs.rmSync(fixture.root, { recursive: true, force: true }); });
  const first = await send(app.server, 'GET', '/dsh-bluebot/api/audit?trace=trace-1&limit=1');
  assert.equal(first.status, 200);
  assert.equal(first.json.total, 2);
  assert.deepEqual(first.json.audit.map((row) => [row.event, row.details.ok]), [['skill.tool.result', true]]);
  const next = await send(app.server, 'GET', '/dsh-bluebot/api/audit?trace=trace-1&limit=1&offset=1');
  assert.equal(next.json.audit[0].event, 'skill.loaded');
  assert.equal(next.json.audit[0].details.token, '[REDACTED]');
  assert.equal(next.text.includes('details_json'), false);
  assert.equal(next.text.includes('fixture-value'), false);
});

test('HTTP project reports lists markdown files and handles missing directory', async () => {
  const fixture = tempFixture();
  fixture.store.createProject({ project_id: 'p-reports', name: 'Reports Project' });
  const app = await start(fixture);
  try {
    const empty = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-reports/reports');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.json.reports, []);

    const reports = path.join(fixture.projectsRoot, 'p-reports', 'reports');
    fs.mkdirSync(reports, { recursive: true });
    fs.writeFileSync(path.join(reports, 'daily-2026-12-10.md'), '# Daily\n', 'utf8');
    fs.writeFileSync(path.join(reports, 'ignore.txt'), 'ignored', 'utf8');
    const listed = await send(app.server, 'GET', '/dsh-bluebot/api/projects/p-reports/reports');
    assert.equal(listed.status, 200);
    assert.equal(listed.json.reports.length, 1);
    assert.equal(listed.json.reports[0].name, 'daily-2026-12-10.md');
    assert.equal(listed.json.reports[0].size_bytes, 8);
    assert.match(listed.json.reports[0].modified_at, /^\d{4}-\d{2}-\d{2}T/);

    const outside = path.join(fixture.projectsRoot, '..', 'outside-reports');
    fs.mkdirSync(path.join(outside, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'reports', 'secret.md'), 'secret', 'utf8');
    const escaped = await send(app.server, 'GET', '/dsh-bluebot/api/projects/..%2Foutside-reports/reports');
    assert.equal(escaped.status, 400);
    assert.equal(escaped.json.error.code, 'PATH_INVALID');
  } finally {
    await app.close();
    fixture.store.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});
