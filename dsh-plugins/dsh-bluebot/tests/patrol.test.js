import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createBlueBotTools } from '../lib/tools.js';
import { BlueBotBridge } from '../lib/bridge.js';
import { createPatrolController } from '../lib/patrol.js';
import { DEFAULT_RULES } from '../lib/rules.js';
import { BlueBotStore } from '../lib/store.js';
import { classifyScopedToolCall, physicalPath } from '../lib/tool-scope.js';

class FakeChannel {
  constructor() {
    this.messages = [];
    this.streams = [];
    this.cards = [];
  }

  setHandlers() {}

  async replyStream(...args) {
    this.streams.push(args);
    return { ok: true };
  }

  async sendMessage(chatId, content) {
    this.messages.push({ chatId, content });
    return { ok: true };
  }

  async sendCard(...args) {
    this.cards.push(args);
    return { ok: true };
  }
}

function policySession(id, cwd = undefined) {
  const session = {
    id,
    header: { cwd },
    events: [],
    overrides: {},
    append(type, data) {
      session.events.push({ type, data });
      session.overrides[type] = data;
    },
  };
  return session;
}

function eventCtx(options = {}) {
  const listeners = new Map();
  const sandboxDefault = options.sandboxDefault ?? 'workspace-write';
  const approvalDefault = options.approvalDefault ?? 'ask';
  return {
    listeners,
    get(name) {
      if (name === 'sandboxPolicy') {
        return { defaultMode: sandboxDefault, overrideOf: (session) => session?.overrides?.['sandbox/mode']?.mode };
      }
      if (name === 'approval') {
        return {
          config: { policy: approvalDefault },
          overrideOf: (session) => session?.overrides?.['approval/policy']?.policy,
        };
      }
      return undefined;
    },
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {
        const current = listeners.get(event) ?? [];
        const index = current.indexOf(fn);
        if (index >= 0) current.splice(index, 1);
      };
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
    },
  };
}

function fakeAgents(ctx) {
  const created = [];
  const live = new Map();
  return {
    created,
    live,
    get(id) {
      return live.get(id);
    },
    async create(options) {
      created.push(options);
      const agent = {
        id: options.sessionId,
        session: policySession(options.sessionId, options.meta?.cwd),
        ctx,
        inbox: { append() {} },
        model: { current: () => null, select: async (selection) => { agent.modelSelected = selection; } },
        on() {},
        off() {},
      };
      live.set(options.sessionId, agent);
      return {
        agent,
        dispose: async () => {
          live.delete(options.sessionId);
        },
      };
    },
  };
}

function fakeSchedule() {
  const items = [];
  const created = [];
  return {
    items,
    created,
    async list(request = {}) {
      const filtered = items.filter((item) => request.active === undefined
        || (request.active === true ? item.status === 'active' : item.status !== 'active'));
      return { items: filtered, shown: filtered.length, total: filtered.length, limit: 100, offset: 0 };
    },
    async create(request) {
      created.push(request);
      const task = {
        id: 'schedule-' + created.length,
        title: request.title,
        prompt: request.prompt,
        kind: request.timing.kind,
        time: (request.timing.daily ?? request.timing.weekly).time + '.000',
        timeZone: (request.timing.daily ?? request.timing.weekly).time_zone,
        weekdays: request.timing.weekly?.weekdays,
        target: request.target,
        status: 'active',
        scheduledAt: '2026-12-10T09:30:00.000Z',
      };
      items.push(task);
      return task;
    },
  };
}

function fixture(t, { withRules = true } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-patrol-')));
  const projectsRoot = path.join(root, 'projects');
  const projectDir = path.join(projectsRoot, 'p1');
  fs.mkdirSync(projectDir, { recursive: true });
  for (const name of ['progress.md', 'materials.md', 'feedback.md']) {
    fs.writeFileSync(path.join(projectDir, name), '# ' + name + '\n', 'utf8');
  }
  const store = new BlueBotStore(':memory:');
  store.createProject({ project_id: 'p1', name: 'P1' });
  if (withRules) {
    store.saveRules('p1', {
      ...DEFAULT_RULES,
      patrol: { daily: '17:30', weekly: 'FRI 18:00', timezone: 'Asia/Shanghai' },
    }, { createdBy: 'admin' });
  }
  const ctx = eventCtx();
  const agents = fakeAgents(ctx);
  const schedule = fakeSchedule();
  const channel = new FakeChannel();
  const projects = { projectsRoot, resolveProjectDir: (base, projectId) => path.resolve(base, projectId) };
  const config = {
    allowedUsers: ['alice'],
    adminUsers: ['admin'],
    permissionPreset: 'workspace-write',
    projectsRoot,
    workspacesRoot: path.join(root, 'workspaces'),
  };
  const bridge = new BlueBotBridge({
    config,
    store,
    projects,
    channel,
    agentHost: { agents },
    ctx,
  });
  const patrol = createPatrolController({
    bridge,
    store,
    ctx,
    config,
    projects,
    logger: { info() {}, warn() {}, error() {} },
    now: () => new Date('2026-12-10T09:30:00.000Z'),
    agents,
    schedule,
  });
  bridge.setPatrolController(patrol);
  t.after(async () => {
    await patrol.stop();
    await bridge.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, projectsRoot, projectDir, store, ctx, agents, schedule, channel, config, bridge, patrol };
}

async function emitWaterfall(ctx, event, ...args) {
  const [handler] = ctx.listeners.get(event) ?? [];
  assert.equal(typeof handler, 'function', 'missing listener for ' + event);
  let delegated = 0;
  const next = async () => {
    delegated += 1;
    return 'delegated-agent';
  };
  const result = await handler(...args, next);
  return { result, delegated };
}

test('bridge: getSessionTurn exposes the inbound msgid only while a turn runs', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-turn-'));
  const projectsRoot = path.join(root, 'projects');
  const projectDir = path.join(projectsRoot, 'p1');
  fs.mkdirSync(projectDir, { recursive: true });
  const store = new BlueBotStore(':memory:');
  const ctx = eventCtx();
  const seen = [];
  let sessionId = null;
  let bridge = null;
  const agentHost = {
    ctx,
    agents: {
      resume: async () => { throw new Error('missing session'); },
      create: async (options) => {
        sessionId = options.sessionId;
        const agent = {
          id: options.sessionId,
          session: policySession(options.sessionId, options.meta?.cwd),
          ctx,
          model: { current: () => null, select: () => {} },
          inbox: { append() {} },
          followup: () => {
            agent._run = (async () => {
              await new Promise((resolve) => setTimeout(resolve, 5));
              seen.push(bridge.getSessionTurn(options.sessionId));
              ctx.emit('agent/assistant-stream', {
                agent,
                frame: { type: 'chunk', chunk: { type: 'text-delta', text: '完成' } },
              });
            })();
          },
          whenIdle: async () => agent._run,
          on() {},
          off() {},
        };
        return { agent, dispose: async () => {} };
      },
    },
  };
  const projects = { projectsRoot, resolveProjectDir: (base, id) => path.resolve(base, id) };
  const config = {
    allowedUsers: ['alice'],
    adminUsers: ['admin'],
    permissionPreset: 'workspace-write',
    projectsRoot,
    workspacesRoot: path.join(root, 'workspaces'),
  };
  const channel = new FakeChannel();
  bridge = new BlueBotBridge({ config, store, projects, channel, agentHost, ctx });
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const frame = {
    body: { msgid: 'msg-1', msgtype: 'text', chattype: 'single', from: { userid: 'alice' }, text: { content: '你好' } },
  };
  await bridge.handleInboundFrame({ sessionKey: 'u:alice', frame, msgid: 'msg-1', userId: 'alice', text: '你好' });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].msgid, 'msg-1');
  assert.equal(seen[0].anchor, 'msg-1:L1');
  assert.equal(seen[0].userId, 'alice');
  assert.equal(new Date(seen[0].receivedAt).toISOString(), seen[0].receivedAt);
  assert.equal(bridge.getSessionTurn(sessionId), null);
  assert.equal(bridge.getLastTurnOutcome().outcome, 'completed');
});
test('patrol: ensureProject creates one session and one task per kind, then stays idempotent', async (t) => {
  const f = fixture(t);
  const first = await f.patrol.ensureProject('p1');
  assert.equal(f.schedule.created.length, 2);
  assert.equal(f.agents.created.length, 2);
  assert.deepEqual(f.agents.created.map((item) => item.meta.cwd), [f.projectDir, f.projectDir]);
  assert.equal(first.daily.sessionId, 'bb-patrol-p1-daily');
  assert.equal(first.weekly.sessionId, 'bb-patrol-p1-weekly');
  assert.equal(first.daily.taskId, 'schedule-1');
  assert.equal(first.weekly.taskId, 'schedule-2');

  const daily = f.schedule.created[0];
  const weekly = f.schedule.created[1];
  assert.equal(daily.title, 'BlueBot 日巡查 · p1');
  assert.equal(weekly.title, 'BlueBot 周复盘 · p1');
  assert.deepEqual(daily.timing, { kind: 'daily', daily: { time: '17:30:00', time_zone: 'Asia/Shanghai' } });
  assert.deepEqual(weekly.timing, { kind: 'weekly', weekly: { time: '18:00:00', time_zone: 'Asia/Shanghai', weekdays: [5] } });
  assert.deepEqual(daily.target, { kind: 'session', sessionId: 'bb-patrol-p1-daily' });
  assert.deepEqual(weekly.target, { kind: 'session', sessionId: 'bb-patrol-p1-weekly' });
  assert.ok(daily.prompt.includes('bluebot_project_review'));
  assert.ok(daily.prompt.includes('bluebot_report_save'));
  assert.ok(daily.prompt.includes('p1'));
  assert.ok(daily.prompt.includes('bluebot_wecom_send'));
  assert.deepEqual(f.patrol.isPatrolSession('bb-patrol-p1-daily'), { projectId: 'p1', kind: 'daily' });
  assert.equal(f.patrol.isPatrolSession('bb-u-alice-1'), null);

  const second = await f.patrol.ensureProject('p1');
  assert.equal(f.schedule.created.length, 2);
  assert.equal(f.agents.created.length, 2);
  assert.equal(second.weekly.taskId, 'schedule-2');

  const agent = await f.patrol.resolveAgent('bb-patrol-p1-daily');
  assert.equal(agent.id, 'bb-patrol-p1-daily');
});

test('patrol: ensureProject skips a project without active rules', async (t) => {
  const f = fixture(t, { withRules: false });
  assert.deepEqual(await f.patrol.ensureProject('p1'), { skipped: 'no-active-rules' });
  assert.equal(f.schedule.created.length, 0);
  assert.equal(f.agents.created.length, 0);
  assert.equal(f.patrol.isPatrolSession('bb-patrol-p1-daily'), null);
});

test('patrol: schedule/resolve-agent takes over patrol sessions, delegates others, and fails closed', async (t) => {
  const f = fixture(t);
  await f.patrol.ensureProject('p1');
  const own = await emitWaterfall(f.ctx, 'schedule/resolve-agent', 'bb-patrol-p1-weekly');
  assert.equal(own.delegated, 0);
  assert.equal(own.result.id, 'bb-patrol-p1-weekly');

  const other = await emitWaterfall(f.ctx, 'schedule/resolve-agent', 'bb-u-alice-1');
  assert.equal(other.delegated, 1);
  assert.equal(other.result, 'delegated-agent');

  f.agents.live.delete('bb-patrol-p1-daily');
  f.agents.create = async () => {
    throw new Error('agent create failed');
  };
  await assert.rejects(() => emitWaterfall(f.ctx, 'schedule/resolve-agent', 'bb-patrol-p1-daily'), /agent create failed/);
  assert.equal(f.channel.messages.length, 0);
});

test('patrol: a manual console turn in a patrol session opens no patrol run', async (t) => {
  const f = fixture(t);
  await f.patrol.ensureProject('p1');
  const sessionId = 'bb-patrol-p1-daily';
  const agent = await f.patrol.resolveAgent(sessionId);
  await emitWaterfall(f.ctx, 'session/event', agent.session, { type: 'turn/start', data: { turn: 1 } });
  assert.equal(f.bridge.sessionScopes.has(sessionId), false);
  assert.equal(f.store.listPatrolRuns('p1', { kind: 'daily' }).length, 0);
});
test('patrol: beginTurn builds the closed schedule scope and records the run', async (t) => {
  const f = fixture(t);
  await f.patrol.ensureProject('p1');
  const sessionId = 'bb-patrol-p1-daily';
  const scope = f.patrol.beginTurn(sessionId);
  assert.equal(scope.mode, 'schedule');
  assert.equal(scope.sessionKey, null);
  assert.equal(scope.userId, null);
  assert.equal(scope.isSystemAdmin, false);
  assert.deepEqual(scope.projectIds, ['p1']);
  assert.deepEqual(scope.allowedRoots, [physicalPath(f.projectDir)]);
  assert.equal(scope.patrol.kind, 'daily');
  assert.equal(scope.patrol.skip, false);
  assert.equal(scope.patrol.windowKey, '2026-12-10');
  assert.equal(f.bridge.sessionScopes.get(sessionId), scope);

  const [run] = f.store.listPatrolRuns('p1', { kind: 'daily' });
  assert.equal(run.status, 'running');
  assert.equal(run.window_key, '2026-12-10');
  assert.equal(run.rule_version, 1);
  assert.equal(scope.patrol.runId, run.run_id);

  f.patrol.endTurn(sessionId);
  assert.equal(f.bridge.sessionScopes.has(sessionId), false);
  const [failed] = f.store.listPatrolRuns('p1', { kind: 'daily' });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'turn ended without report');
});

test('patrol: a succeeded window skips the retry and grants no roots', async (t) => {
  const f = fixture(t);
  await f.patrol.ensureProject('p1');
  const sessionId = 'bb-patrol-p1-weekly';
  const first = f.patrol.beginTurn(sessionId);
  f.store.finishPatrolRun(first.patrol.runId, { status: 'succeeded', cursorAfter: 'src-1' });
  f.patrol.endTurn(sessionId, 'completed');
  const [succeeded] = f.store.listPatrolRuns('p1', { kind: 'weekly' });
  assert.equal(succeeded.status, 'succeeded');

  const second = f.patrol.beginTurn(sessionId);
  assert.equal(second.patrol.skip, true);
  assert.equal(second.patrol.windowKey, '2026-W50');
  assert.deepEqual(second.allowedRoots, []);
  assert.deepEqual(second.projectRoots, []);
  f.patrol.endTurn(sessionId, 'completed');
  const [still] = f.store.listPatrolRuns('p1', { kind: 'weekly' });
  assert.equal(still.status, 'succeeded');
});

test('patrol: session events of a patrol session never push back to WeCom', async (t) => {
  const f = fixture(t);
  await f.patrol.ensureProject('p1');
  const sessionId = 'bb-patrol-p1-daily';
  f.store.setSessionMap('u:alice', sessionId);
  const agent = await f.patrol.resolveAgent(sessionId);

  // DSH delivers a scheduled turn as an inbox splice followed by turn/start.
  await emitWaterfall(f.ctx, 'session/event', agent.session, {
    type: 'agent/inbox/spliced',
    data: { target: 'next-turn', inserted: [{ source: { kind: 'schedule' }, content: [{ type: 'text', text: '巡查' }] }] },
  });
  assert.equal(f.bridge.sessionScopes.has(sessionId), false);
  await emitWaterfall(f.ctx, 'session/event', agent.session, { type: 'turn/start', data: { turn: 1 } });
  assert.equal(f.bridge.sessionScopes.get(sessionId)?.mode, 'schedule');
  await emitWaterfall(f.ctx, 'session/event', agent.session, {
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: '本轮巡查完成' }] } },
  });
  await emitWaterfall(f.ctx, 'session/event', agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
  assert.equal(f.channel.messages.length, 0);
  assert.equal(f.bridge.sessionScopes.has(sessionId), false);
  const [run] = f.store.listPatrolRuns('p1', { kind: 'daily' });
  assert.equal(run.status, 'failed');
});

test('patrol: a schedule scope never raises an approval and keeps unattended writes denied', async (t) => {
  const f = fixture(t);
  await f.patrol.ensureProject('p1');
  const sessionId = 'bb-patrol-p1-daily';
  const agent = await f.patrol.resolveAgent(sessionId);
  f.patrol.beginTurn(sessionId);

  const shell = await f.bridge._gatePreExecute(
    { agent, callId: 'call-1', name: 'bash', arguments: { command: 'Get-ChildItem' } },
    async () => ({ kind: 'allow' }),
  );
  assert.equal(shell.kind, 'deny');

  const read = await f.bridge._gatePreExecute(
    { agent, callId: 'call-2', name: 'read', arguments: { file_path: path.join(f.projectDir, 'progress.md') } },
    async () => ({ kind: 'ask' }),
  );
  assert.equal(read.kind, 'allow');

  const approval = await f.bridge._gateApprovalRequest({ agent, callId: 'call-2', toolName: 'read' });
  assert.equal(approval, 'rejected');
  assert.equal(f.bridge.getApprovalQueue().length, 0);
  assert.equal(f.channel.cards.length, 0);
  f.patrol.endTurn(sessionId);
});
test('tool scope: schedule scopes deny shell, deletes, unknown tools and direct writes while permitting reads', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-patrol-scope-')));
  const project = path.join(root, 'p1');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'progress.md'), '# progress\n', 'utf8');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scope = {
    mode: 'schedule',
    cwd: project,
    allowedRoots: [physicalPath(project)],
    projectIds: ['p1'],
    projectRoots: [physicalPath(project)],
  };
  const kind = (tool, args) => classifyScopedToolCall(tool, args, scope);
  for (const tool of ['bash', 'pwsh', 'remove_file']) {
    assert.equal(kind(tool, { command: 'Get-ChildItem', workdir: project }).kind, 'deny');
  }
  assert.equal(kind('some_future_tool', {}).kind, 'deny');
  assert.equal(kind('write', { file_path: path.join(project, 'notes.md'), content: 'x' }).kind, 'deny');
  assert.equal(kind('edit', { file_path: path.join(project, 'progress.md'), old_string: 'a', new_string: 'b' }).kind, 'deny');
  assert.equal(kind('apply_patch', { input: '*** Begin Patch\n*** Update File: notes.md\n@@\n-a\n+b\n*** End Patch' }).kind, 'deny');
  assert.equal(kind('read', { file_path: path.join(project, 'progress.md') }).kind, 'allow');
  assert.equal(kind('grep', { pattern: 'x', path: project }).kind, 'allow');
  assert.equal(kind('bluebot_report_save', { project_id: 'p1' }).kind, 'allow');
  assert.equal(kind('read', { file_path: path.join(root, 'secret.txt') }).kind, 'deny');
});

test('tool scope: the formal ledgers stay read-only in an interactive scope', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-ledger-scope-')));
  const project = path.join(root, 'projects', 'p1');
  fs.mkdirSync(project, { recursive: true });
  for (const name of ['progress.md', 'materials.md', 'feedback.md']) {
    fs.writeFileSync(path.join(project, name), '# ' + name + '\n', 'utf8');
  }
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scope = {
    mode: 'dm',
    cwd: project,
    allowedRoots: [physicalPath(project)],
    projectIds: ['p1'],
    projectRoots: [physicalPath(project)],
  };
  for (const name of ['progress.md', 'materials.md', 'feedback.md']) {
    const write = classifyScopedToolCall('write', { file_path: path.join(project, name), content: 'x' }, scope);
    assert.equal(write.kind, 'deny');
    assert.equal(write.reason, '正式台账只能通过 bluebot_fact_commit 修改');
    assert.equal(classifyScopedToolCall('read', { file_path: path.join(project, name) }, scope).kind, 'allow');
  }
  assert.equal(classifyScopedToolCall('edit', { file_path: path.join(project, 'progress.md'), old_string: 'a', new_string: 'b' }, scope).kind, 'deny');
  assert.equal(classifyScopedToolCall('str_replace_editor', { command: 'view', path: path.join(project, 'progress.md') }, scope).kind, 'allow');
  assert.equal(classifyScopedToolCall('str_replace_editor', { command: 'str_replace', path: path.join(project, 'progress.md'), old_str: 'a', new_str: 'b' }, scope).kind, 'deny');
  assert.equal(classifyScopedToolCall('apply_patch', { input: '*** Begin Patch\n*** Update File: progress.md\n@@\n-a\n+b\n*** End Patch' }, scope).kind, 'deny');
  assert.equal(classifyScopedToolCall('write', { file_path: path.join(project, 'notes.md'), content: 'x' }, scope).kind, 'allow');
  assert.equal(classifyScopedToolCall('bash', { command: 'Get-ChildItem' }, scope).kind, 'allow');
  assert.equal(classifyScopedToolCall('some_future_tool', {}, scope).kind, 'allow');
  assert.equal(classifyScopedToolCall('run_code', { code: 'return 1' }, scope).kind, 'allow');
});

test('patrol: resumes a persisted patrol session after a restart instead of failing on create', async (t) => {
  const f = fixture(t);
  const resumed = [];
  f.agents.resume = async (options) => {
    resumed.push(options);
    const agent = {
      id: options.resumeSessionId,
      session: policySession(options.resumeSessionId),
      ctx: f.ctx,
      inbox: { append() {} },
      on() {},
      off() {},
    };
    f.agents.live.set(options.resumeSessionId, agent);
    return { agent, dispose: async () => { f.agents.live.delete(options.resumeSessionId); } };
  };
  const result = await f.patrol.ensureProject('p1');
  assert.deepEqual(resumed.map((item) => item.resumeSessionId), ['bb-patrol-p1-daily', 'bb-patrol-p1-weekly']);
  assert.equal(f.agents.created.length, 0);
  assert.equal(f.schedule.created.length, 2);
  assert.equal(result.daily.error, undefined);
  assert.equal(result.weekly.error, undefined);
});

test('patrol: creates the patrol agent with the configured model and applies it', async (t) => {
  const f = fixture(t);
  f.bridge.config.defaultModelProvider = 'prov';
  f.bridge.config.defaultModelId = 'mm';
  f.bridge.config.defaultReasoningEffort = 'high';
  await f.patrol.ensureProject('p1');
  assert.deepEqual(f.agents.created[0].agentOptions, { provider: 'prov', model: 'mm', reasoningEffort: 'high' });
  assert.deepEqual(f.agents.live.get('bb-patrol-p1-daily').modelSelected, { provider: 'prov', model: 'mm', reasoningEffort: 'high' });
});

for (const reason of ['no_progress', 'deadline', 'model_budget', 'repeat']) {
  test('patrol delivery stops ' + reason + ', cancels its resident agent, and rejects late writes', async (t) => {
    const f = fixture(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    f.config.turnBudgetMs = reason === 'deadline' ? 100 : 6000;
    f.config.turnIdleMs = reason === 'no_progress' ? 100 : 9000;
    await f.patrol.ensureProject('p1');
    const sessionId = f.patrol.sessionIdFor('p1', 'daily');
    const agent = await f.patrol.resolveAgent(sessionId);
    let cancelled = 0;
    agent.cancel = () => { cancelled++; };
    const sendEvent = (type, data) => emitWaterfall(f.ctx, 'session/event', agent.session, { type, data });
    await sendEvent('agent/inbox/spliced', { inserted: [{ source: { kind: 'schedule' },
      content: [{ type: 'text', text: f.schedule.created[0].prompt }] }] });
    await sendEvent('turn/start', { turn: 1 });
    const scope = f.bridge.getSessionTurn(sessionId);
    assert.equal(scope.mode, 'schedule');
    assert.ok(scope.skillRun.beforeTool('bluebot_project_review', { project_id: 'p1' }));
    if (reason === 'model_budget') {
      for (let step = 1; step <= 9; step++) await sendEvent('step/start', { turn: 1, step });
    } else if (reason === 'repeat') {
      for (let i = 0; i < 3; i++) {
        const callId = 'patrol-read-' + i;
        const gate = await f.bridge._gatePreExecute({ agent, callId, name: 'bluebot_project_review',
          arguments: { project_id: 'p1' } }, async () => ({kind:'allow'}));
        if (i === 2) assert.equal(gate.kind,'deny');
        else {
          assert.equal(gate.kind,'allow');
          await sendEvent('tool/result', {turn:1, callId, result:{value: 'same'}});
        }
      }
    } else {
      t.mock.timers.tick(60);
      await sendEvent('assistant/message', { turn:1, message: {content: [{type:'thinking', thinking:'继续分析'}]} });
      t.mock.timers.tick(41);
    }
    assert.equal(scope.budget.reason, reason);
    assert.equal(cancelled, 1);
    assert.equal(f.bridge.getSessionTurn(sessionId), null);
    assert.throws(scope.assertActive);
    const tools = createBlueBotTools({ config:f.config, projects:{projectsRoot:f.config.projectsRoot},
      store:f.store, channel:f.channel, requireLiveTurn:true, getSessionTurn: id => f.bridge.getSessionTurn(id) });
    const late = await tools.bluebot_report_save({project_id:'p1', kind:'daily', window_key: scope.patrol.windowKey,
      content:'迟到报告'}, {agent});
    assert.equal(late.ok,false);
    const sent = await tools.bluebot_wecom_send({target:'someone',content:'迟到外发'}, {agent});
    assert.equal(sent.ok,false);
    await sendEvent('assistant/message', { turn:1, message:{content:[{type:'text',text:'迟到结论'}]} });
    await sendEvent('turn/end', {turn:1});
    assert.equal(f.store.listPatrolRuns('p1')[0].status,'failed');
    assert.ok(!fs.existsSync(path.join(f.projectDir,'reports')));
    assert.equal(f.channel.messages.length,0);
    assert.equal(f.channel.cards.length,0);
    assert.equal(f.channel.streams.length,0);
  });
}

test('a late step and end from the retired patrol cannot affect a new delivery of the window', async t => {
  const f = fixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  f.config.turnIdleMs = 100;
  f.config.turnBudgetMs = 1000;
  await f.patrol.ensureProject('p1');
  const id = f.patrol.sessionIdFor('p1','daily');
  const agent = await f.patrol.resolveAgent(id);
  const cancellations = [];
  agent.cancel = (reason) => { cancellations.push(reason); };
  const event = (type,data) => emitWaterfall(f.ctx,'session/event',agent.session,{type,data});
  async function deliver(turn) {
    await event('agent/inbox/spliced', {inserted:[{source:{kind:'schedule'},content:[{type:'text',text:f.schedule.created[0].prompt}]}]});
    await event('turn/start',{turn});
  }
  await deliver(1);
  const first = f.bridge.getSessionTurn(id);
  t.mock.timers.tick(101);
  assert.equal(first.budget.reason, 'no_progress');
  await deliver(2);
  const second = f.bridge.getSessionTurn(id);
  assert.ok(second);
  await event('step/start',{turn:1,step:99});
  await event('turn/end',{turn:1});
  assert.equal(f.bridge.getSessionTurn(id)?.budget, second.budget);
  assert.equal(second.budget.models,0);
  assert.throws(first.assertActive);
  assert.doesNotThrow(second.assertActive);
  f.store.finishPatrolRun(second.patrol.runId,{status:'succeeded'});
  await event('turn/end',{turn:2});
  await deliver(3);
  assert.equal(cancellations.length,2);
  await event('turn/end',{turn:3});
  assert.equal(f.store.listPatrolRuns('p1')[0].status,'succeeded');
});

test('an idle patrol leaves another session free to complete a foreground question', async t => {
  const f = fixture(t);
  await f.patrol.ensureProject('p1');
  const sessionId = f.patrol.sessionIdFor('p1', 'daily');
  const agent = await f.patrol.resolveAgent(sessionId);
  await emitWaterfall(f.ctx, 'session/event', agent.session, { type:'agent/inbox/spliced',
    data:{inserted:[{source:{kind:'schedule'},content:[{type:'text',text:f.schedule.created[0].prompt}]}]} });
  await emitWaterfall(f.ctx, 'session/event', agent.session, { type:'turn/start',data:{turn:1} });
  let foreground = false;
  f.bridge.agentHost.run = (input) => {
    assert.notEqual(input.sessionId, sessionId);
    foreground = true;
    return {text:'你好，有什么可以帮你？'};
  };
  const frame = {body:{msgid:'chat-during-patrol',msgtype:'text',chattype:'single',from:{userid:'alice'},
    text:{content:'你好'}}};
  await f.bridge.handleInboundFrame({sessionKey:'u:alice',frame,msgid:'chat-during-patrol',userId:'alice',text:'你好'});
  assert.ok(foreground);
  assert.ok(f.bridge.getSessionTurn(sessionId));
  assert.ok(f.channel.streams.length);
  assert.equal(f.channel.messages.length,0);
  await emitWaterfall(f.ctx, 'session/event', agent.session, {type:'turn/end',data:{turn:1}});
});
