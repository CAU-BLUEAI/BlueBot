import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ApprovalCoordinator } from '../lib/approvals.js';
import { BlueBotBridge } from '../lib/bridge.js';
import * as projectFs from '../lib/projects.js';
import { BlueBotStore } from '../lib/store.js';
import { createBlueBotTools, registerBlueBotTools, TOOL_NAMES } from '../lib/tools.js';
import { WeComChannel, stripBotPrefix } from '../lib/wecom.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function singleFrame(text, { id = `m-${Math.random()}`, userid = 'alice', msgtype = 'text', extra = {} } = {}) {
  return {
    headers: { req_id: `req-${id}` },
    cmd: 'aibot_msg_callback',
    body: {
      msgid: id,
      aibotid: 'bot-1',
      chattype: 'single',
      from: { userid },
      msgtype,
      ...(msgtype === 'text' ? { text: { content: text } } : {}),
      ...extra,
    },
  };
}

function groupFrame(text, { id = `m-${Math.random()}`, userid = 'alice', chatid = 'room-1' } = {}) {
  return {
    headers: { req_id: `req-${id}` },
    cmd: 'aibot_msg_callback',
    body: {
      msgid: id,
      aibotid: 'bot-1',
      chattype: 'group',
      chatid,
      from: { userid },
      msgtype: 'text',
      text: { content: text },
    },
  };
}

class FakeSdk {
  constructor() {
    this.handlers = new Map();
    this.connectCalls = 0;
    this.replyStreamCalls = [];
    this.replyWelcomeCalls = [];
    this.sendMessageCalls = [];
    this.updateTemplateCardCalls = [];
    this.downloadFileCalls = [];
  }
  on(name, handler) {
    const list = this.handlers.get(name) ?? [];
    list.push(handler);
    this.handlers.set(name, list);
    return this;
  }
  emit(name, payload) {
    for (const handler of this.handlers.get(name) ?? []) handler(payload);
  }
  connect() { this.connectCalls += 1; return this; }
  disconnect() {}
  async replyWelcome(frame, body) { this.replyWelcomeCalls.push({ frame, body }); return { errcode: 0 }; }
  async replyStream(...args) { this.replyStreamCalls.push(args); return { errcode: 0 }; }
  async sendMessage(...args) { this.sendMessageCalls.push(args); return { errcode: 0 }; }
  async updateTemplateCard(...args) { this.updateTemplateCardCalls.push(args); return { errcode: 0 }; }
  async downloadFile(url, aeskey) {
    this.downloadFileCalls.push({ url, aeskey });
    return { buffer: Buffer.from('decrypted-file', 'utf8'), filename: 'incoming.txt' };
  }
}

class FakeWeComChannel {
  constructor() {
    this.handlers = {};
    this.streams = [];
    this.messages = [];
    this.cards = [];
    this.cardUpdates = [];
    this.attachments = [];
  }
  setHandlers(handlers) { this.handlers = { ...this.handlers, ...handlers }; return this; }
  async replyStream(frame, streamId, content, finish, options = {}) {
    this.streams.push({ frame, streamId, content, finish, options });
    return { ok: true, sent_at: new Date().toISOString() };
  }
  async sendMessage(chatId, content, options = {}) {
    this.messages.push({ chatId, content, options });
    return { ok: true, sent_at: new Date().toISOString() };
  }
  async sendApprovalCard(chatId, approvalId, request) {
    this.cards.push({ chatId, approvalId, request });
    return { ok: true, sent_at: new Date().toISOString() };
  }
  async updateApprovalCard(frame, approvalId, request, options = {}) {
    this.cardUpdates.push({ frame, approvalId, request, options });
    return { ok: true, sent_at: new Date().toISOString() };
  }
  async sendAttachments(chatId, attachments, options = {}) {
    this.attachments.push({ chatId, attachments, options });
    return { ok: true };
  }
}

class FakeAgentHost {
  constructor(behavior) {
    this.behavior = behavior ?? (async (input) => ({ text: '答复：' + input.message }));
    this.calls = [];
    this.started = [];
    this.completed = [];
    this.resetCalls = 0;
    this.closedCalls = 0;
    this.modelSelections = [];
    this.model = {
      select: async (selection) => { this.modelSelections.push(selection); },
    };
  }
  async run(input) {
    this.calls.push(input.message);
    this.started.push(input.message);
    const result = await this.behavior(input, this);
    this.completed.push(input.message);
    return result && typeof result === 'object' && !result.agent ? { ...result, agent: this } : result;
  }
  async resetSession() { this.resetCalls += 1; }
  async closeSession() { this.closedCalls += 1; }
}
function setupBridge(overrides = {}) {
  const store = new BlueBotStore(':memory:');
  const channel = overrides.channel ?? new FakeWeComChannel();
  const agentHost = overrides.agentHost ?? new FakeAgentHost();
  const projectsRoot = overrides.projectsRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-bridge-projects-'));
  const projects = { ...projectFs, projectsRoot };
  const config = {
    automationEnabled: false, // This suite also exercises the migration fallback.
    allowedUsers: ['alice'],
    adminUsers: ['admin'],
    maxConcurrency: 2,
    permissionPreset: 'workspace-write',
    projectsRoot,
    workspacesRoot: path.join(projectsRoot, 'workspaces'),
    ...overrides.config,
  };
  const bridge = new BlueBotBridge({
    config,
    store,
    projects,
    channel,
    agentHost,
    ctx: overrides.ctx,
    approvalCoordinator: overrides.approvalCoordinator,
    logger: overrides.logger,
    streamIntervalMs: overrides.streamIntervalMs,
    streamWindowMs: overrides.streamWindowMs,
    maxConcurrency: overrides.maxConcurrency,
    frontendNotifier: overrides.frontendNotifier,
  });
  return { store, channel, agentHost, projectsRoot, projects, config, bridge };
}

function cleanup(context, root) {
  context.after(() => {
    try { context.store.close(); } catch {}
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  });
}
test('wecom: normalizes single/group frames, strips bot prefix, and handles events/files', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-wecom-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sdk = new FakeSdk();
  const channel = new WeComChannel({
    sdkClient: sdk,
    botNames: ['BlueBot'],
    rateLimits: { perMinute: 100, perHour: 1000, highPriorityReserve: 0 },
    logger: { info() {}, warn() {}, error() {} },
  });
  const messages = [];
  const approvals = [];
  const questions = [];
  const kicks = [];
  channel.setHandlers({
    onMessage: (message) => messages.push(message),
    onApprovalEvent: (payload) => approvals.push(payload),
    onQuestionEvent: (payload) => questions.push(payload),
    onKicked: (payload) => kicks.push(payload),
  });

  sdk.emit('message.text', singleFrame('/whoami', { id: 'single-1', userid: 'alice' }));
  sdk.emit('message.text', groupFrame('@BlueBot /help', { id: 'group-1', userid: 'bob' }));
  assert.equal(messages[0].sessionKey, 'u:alice');
  assert.equal(messages[0].chatId, null);
  assert.equal(messages[0].text, '/whoami');
  assert.equal(messages[1].sessionKey, 'g:room-1');
  assert.equal(messages[1].chatId, 'room-1');
  assert.equal(messages[1].text, '/help');
  assert.equal(stripBotPrefix('@机器人名  你好'), '你好');

  sdk.emit('event.enter_chat', {
    headers: { req_id: 'enter-1' },
    body: { chattype: 'single', from: { userid: 'alice' }, event: { eventtype: 'enter_chat' } },
  });
  await delay(0);
  assert.equal(sdk.replyWelcomeCalls.length, 1);
  assert.match(sdk.replyWelcomeCalls[0].body.text.content, /\/help/);

  sdk.emit('event.template_card_event', {
    headers: { req_id: 'card-event-1' },
    body: {
      chattype: 'single',
      from: { userid: 'admin' },
      event: { eventtype: 'template_card_event', task_id: 'approval-1', event_key: 'approval:approve' },
    },
  });
  assert.equal(approvals[0].approvalId, 'approval-1');
  assert.equal(approvals[0].eventKey, 'approval:approve');

  const downloaded = await channel.downloadAttachment({ url: 'https://example.invalid/file', aeskey: 'aes-key' }, path.join(root, 'inbox'));
  assert.equal(downloaded.filename, 'incoming.txt');
  assert.equal(fs.readFileSync(downloaded.path, 'utf8'), 'decrypted-file');
  assert.equal(sdk.downloadFileCalls[0].aeskey, 'aes-key');

  sdk.emit('event.disconnected_event', {
    headers: { req_id: 'disconnect-1' },
    body: { event: { eventtype: 'disconnected_event' } },
  });
  assert.equal(channel.status, 'kicked');
  assert.equal(kicks.length, 1);
  assert.equal(sdk.connectCalls, 0);
});

test('wecom: card clicks fall back to the private-chat admin target', async () => {
  const sdk = new FakeSdk();
  const channel = new WeComChannel({
    sdkClient: sdk,
    rateLimits: { perMinute: 100, perHour: 1000, highPriorityReserve: 0 },
    logger: { info() {}, warn() {}, error() {} },
  });
  const approvals = [];
  channel.setHandlers({ onApprovalEvent: (payload) => approvals.push(payload) });
  await channel.sendApprovalCard('admin', 'approval-card-1', { toolName: 'run_code', requester: 'alice' });
  const card = sdk.sendMessageCalls[0][1].template_card;
  assert.equal(card.task_id, 'approval-card-1');
  assert.equal(card.button_list[0].key, 'approval:approval-card-1:approve');
  sdk.emit('event.template_card_event', {
    headers: { req_id: 'card-fallback-1' },
    body: {
      chattype: 'single',
      event: { eventtype: 'template_card_event', task_id: card.task_id, event_key: card.button_list[0].key },
    },
  });
  assert.equal(approvals[0].approvalId, 'approval-card-1');
  assert.equal(approvals[0].userId, 'admin');
  assert.equal(approvals[0].eventKey, 'approval:approval-card-1:approve');
  sdk.emit('event.template_card_event', {
    headers: { req_id: 'card-fallback-2' },
    body: {
      chattype: 'single',
      event: { eventtype: 'template_card_event', event_key: 'approval:approval-card-1:reject' },
    },
  });
  assert.equal(approvals[1].approvalId, 'approval-card-1');
  assert.equal(approvals[1].userId, 'admin');
});

test('wecom: routes SDK logs through the structured logger instead of stderr', () => {
  const logs = [];
  const channel = new WeComChannel({
    config: { botId: 'bot-1', botSecret: 'secret-1' },
    logger: {
      info: (event, fields) => logs.push({ level: 'info', event, fields }),
      warn: (event, fields) => logs.push({ level: 'warn', event, fields }),
      error: (event, fields) => logs.push({ level: 'error', event, fields }),
    },
  });
  const options = channel._buildSdkOptions();
  assert.equal(typeof options.logger?.warn, 'function');
  options.logger.debug('payload with full message body should be dropped');
  options.logger.warn('WebSocket connection closed: code: 1006');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].event, 'wecom.sdk');
  assert.equal(logs[0].fields.detail, 'WebSocket connection closed: code: 1006');
});


test('bridge: deduplicates msgid, limits strangers once per hour, and allows /whoami', async (t) => {
  const ctx = setupBridge();
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });

  await ctx.bridge.handleInboundFrame(groupFrame('@BlueBot 你好', { id: 'd1', userid: 'alice' }));
  const duplicate = await ctx.bridge.handleInboundFrame(groupFrame('@BlueBot 你好', { id: 'd1', userid: 'alice' }));
  assert.equal(duplicate.duplicate, true);
  assert.equal(ctx.agentHost.calls.length, 1);
  assert.ok(ctx.agentHost.calls[0].includes('[alice] 你好'));
  assert.equal(ctx.bridge.getActiveChats()[0].chat_id, 'room-1');
  assert.equal(ctx.bridge.getActiveMembers('room-1')[0].userid, 'alice');

  const before = ctx.channel.streams.length;
  await ctx.bridge.handleInboundFrame(singleFrame('hello', { id: 's1', userid: 'bob' }));
  await ctx.bridge.handleInboundFrame(singleFrame('hello again', { id: 's2', userid: 'bob' }));
  assert.equal(ctx.agentHost.calls.length, 1);
  assert.equal(ctx.channel.streams.length, before + 1);
  assert.match(ctx.channel.streams.at(-1).content, /白名单/);
  assert.equal(ctx.store.listAuditLogs({ event: 'bridge.stranger_limited' }).length, 2);

  await ctx.bridge.handleInboundFrame(singleFrame('/whoami', { id: 's3', userid: 'bob' }));
  assert.match(ctx.channel.streams.at(-1).content, /userid: bob/);
  assert.equal(ctx.agentHost.calls.length, 1);
});
test('bridge: intercepts all quick commands without invoking the agent', async (t) => {
  const ctx = setupBridge();
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });
  ctx.store.createProject({ project_id: 'p1', name: 'PJW', chat_id: 'room-1' });
  ctx.store.upsertMember('p1', { userid: 'alice', display_name: 'Alice', role: 'owner' });
  ctx.store.createTodo({ project_id: 'p1', title: '完成验收', assignee_userid: 'alice' });
  projectFs.initializeProject(ctx.projectsRoot, 'p1');
  projectFs.appendProgress(ctx.projectsRoot, 'p1', { reporter: 'alice', progress: '完成第一阶段' });

  const commands = ['/whoami', '/help', '/new', '/stop', '/status', '/project info', '/todo', '/export'];
  for (let index = 0; index < commands.length; index += 1) {
    await ctx.bridge.handleInboundFrame(groupFrame(`@BlueBot ${commands[index]}`, {
      id: `cmd-${index}`,
      userid: 'alice',
      chatid: 'room-1',
    }));
  }
  assert.equal(ctx.agentHost.calls.length, 0);
  assert.ok(ctx.channel.streams.some((item) => item.content.includes('/project info')));
  assert.ok(ctx.channel.streams.some((item) => item.content.includes('完成验收')));
  assert.ok(ctx.channel.streams.some((item) => item.content.includes('完成第一阶段')));
  assert.ok(ctx.store.getSessionMap('g:room-1'));
  assert.equal(ctx.agentHost.resetCalls, 1);
});

test('tools: all seven atomic tools work end-to-end and write audit records', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-tools-'));
  const store = new BlueBotStore(':memory:');
  const channel = new FakeWeComChannel();
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  projectFs.initializeProject(root, 'p1');
  store.createProject({ project_id: 'p1', name: 'PJW', chat_id: 'room-1' });
  store.upsertMember('p1', { userid: 'alice', display_name: 'Alice', role: 'owner' });
  store.upsertUser({ userid: 'alice', name: '爱丽丝', aliases: ['Alice'] });
  const inbox = path.join(root, 'p1', 'inbox');
  fs.mkdirSync(inbox, { recursive: true });
  const source = path.join(inbox, 'material.txt');
  fs.writeFileSync(source, 'material-content', 'utf8');
  const projects = { ...projectFs, projectsRoot: root };
  const deps = { store, projects, channel, projectsRoot: root, logger: { warn() {} }, config: { adminUsers: ['admin'], outboundSendEnabled: true } };
  const tools = createBlueBotTools(deps);
  const admin = { sessionKey: 'u:admin', userid: 'admin' };

  const resolved = await tools.bluebot_project_resolve({ project_name: 'PJW' }, admin);
  assert.equal(resolved.project_id, 'p1');
  assert.equal(resolved.members[0].userid, 'alice');
  const listed = await tools.bluebot_project_list({}, admin);
  assert.equal(listed.projects.length, 1);
  const archived = await tools.bluebot_archive_material({ project_id: 'p1', source_path: source, version_tag: 'v1' }, admin);
  assert.match(archived.archive_rel_path, /archive\/.*_v1_material\.txt$/);
  const sent = await tools.bluebot_wecom_send({ chat_id: 'room-1', content: '进度更新', mention_names: ['爱丽丝'] }, admin);
  assert.equal(sent.ok, true);
  assert.deepEqual(channel.messages[0].options.mentionUserids, ['alice']);
  assert.deepEqual(sent.mentions, [{ userid: 'alice', name: '爱丽丝' }]);
  const upserted = await tools.bluebot_todo_upsert({
    project_id: 'p1',
    title: '准备评审',
    assignee_name: 'Alice',
    due_at: '2026-12-10',
  }, admin);
  assert.equal(upserted.status, 'open');
  const todos = await tools.bluebot_todo_list({ project_id: 'p1', status: 'open' }, admin);
  assert.equal(todos.todos.length, 1);
  assert.equal(todos.todos[0].assignee_userid, 'alice');
  const user = await tools.bluebot_user_resolve({ name: '爱丽丝' }, admin);
  assert.equal(user.ok, true);
  assert.equal(user.user.userid, 'alice');
  assert.equal(store.listAuditLogs({ event: 'tool.call' }).length, 7);

  const registrations = [];
  const definitions = registerBlueBotTools({ register(definition) { registrations.push(definition); } }, deps);
  assert.deepEqual(definitions.map((definition) => definition.name), TOOL_NAMES);
  assert.equal(registrations.length, 12);
});

test('tools: refuse calls without a mapped session and scope project reads to the caller', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-tools-scope-'));
  const store = new BlueBotStore(':memory:');
  const channel = new FakeWeComChannel();
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  projectFs.initializeProject(root, 'p1');
  projectFs.initializeProject(root, 'p2');
  store.createProject({ project_id: 'p1', name: '项目一', chat_id: 'room-1' });
  store.createProject({ project_id: 'p2', name: '项目二', chat_id: 'room-2' });
  store.upsertMember('p1', { userid: 'alice', display_name: 'Alice' });
  store.upsertMember('p2', { userid: 'bob', display_name: 'Bob' });
  store.createTodo({ project_id: 'p1', title: 'A' });
  store.createTodo({ project_id: 'p2', title: 'B' });
  const tools = createBlueBotTools({
    store,
    projects: { ...projectFs, projectsRoot: root },
    channel,
    projectsRoot: root,
    config: { adminUsers: ['root-admin'] },
  });
  const alice = { sessionKey: 'u:alice', userid: 'alice' };
  const admin = { sessionKey: 'u:root-admin', userid: 'root-admin' };
  const groupOne = { sessionKey: 'g:room-1', userid: 'alice', chatId: 'room-1' };
  const ids = (result) => result.projects.map((project) => project.project_id);
  const titles = (result) => result.todos.map((todo) => todo.title);

  // No mapped session: nothing is readable and nothing may be written or sent.
  assert.deepEqual(ids(await tools.bluebot_project_list({})), []);
  assert.deepEqual(titles(await tools.bluebot_todo_list({})), []);
  assert.equal((await tools.bluebot_project_resolve({ project_name: '项目一' })).ok, false);
  const anonymousWrite = await tools.bluebot_todo_upsert({ project_id: 'p1', title: 'x' });
  assert.equal(anonymousWrite.ok, false);
  assert.match(anonymousWrite.error, /权限不足/);
  assert.equal((await tools.bluebot_wecom_send({ chat_id: 'room-1', content: 'x' })).ok, false);
  assert.equal((await tools.bluebot_archive_material({ project_id: 'p1', source_path: path.join(root, 'p1', 'progress.md') })).ok, false);

  // A member sees only their own projects, their todos and their bound group project.
  assert.deepEqual(ids(await tools.bluebot_project_list({}, alice)), ['p1']);
  assert.deepEqual(titles(await tools.bluebot_todo_list({}, alice)), ['A']);
  assert.deepEqual(titles(await tools.bluebot_todo_list({ project_id: 'p2' }, alice)), []);
  assert.equal((await tools.bluebot_project_resolve({ project_id: 'p2' }, alice)).ok, false);
  assert.equal((await tools.bluebot_project_resolve({ project_name: '项目一' }, alice)).project_id, 'p1');
  assert.deepEqual(ids(await tools.bluebot_project_list({}, groupOne)), ['p1']);
  assert.equal((await tools.bluebot_project_resolve({ project_id: 'p2' }, groupOne)).ok, false);

  // The system admin keeps the full view.
  assert.equal((await tools.bluebot_project_list({}, admin)).projects.length, 2);
  assert.equal((await tools.bluebot_todo_list({}, admin)).todos.length, 2);
});

test('tools: the pilot only replies to the current session and never sends attachments', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-tools-outbound-'));
  const store = new BlueBotStore(':memory:');
  const channel = new FakeWeComChannel();
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  projectFs.initializeProject(root, 'p1');
  store.createProject({ project_id: 'p1', name: '项目一', chat_id: 'room-1' });
  store.upsertMember('p1', { userid: 'alice', display_name: 'Alice', is_admin: true });
  const file = path.join(root, 'p1', 'progress.md');
  fs.writeFileSync(file, '# progress\n', 'utf8');
  const make = (config) => createBlueBotTools({
    store,
    projects: { ...projectFs, projectsRoot: root },
    channel,
    projectsRoot: root,
    config,
  });
  const alice = { sessionKey: 'u:alice', userid: 'alice' };
  const groupOne = { sessionKey: 'g:room-1', userid: 'alice', chatId: 'room-1' };
  const pilot = make({ adminUsers: [] });

  const own = await pilot.bluebot_wecom_send({ content: '本会话回复' }, alice);
  assert.equal(own.ok, true);
  assert.equal(own.target_chat_id, 'alice');
  const ownGroup = await pilot.bluebot_wecom_send({ content: '群内回复' }, groupOne);
  assert.equal(ownGroup.ok, true);
  assert.equal(ownGroup.target_chat_id, 'room-1');

  const proactive = await pilot.bluebot_wecom_send({ project_id: 'p1', content: '通知主群' }, alice);
  assert.equal(proactive.ok, false);
  assert.match(proactive.error, /主动发送/);
  const toColleague = await pilot.bluebot_wecom_send({ target_userid: 'bob', content: '私聊同步' }, alice);
  assert.equal(toColleague.ok, false);
  const attachment = await pilot.bluebot_wecom_send({ content: '带附件', attachment_paths: [file] }, alice);
  assert.equal(attachment.ok, false);
  assert.match(attachment.error, /附件/);
  assert.equal(channel.messages.length, 2);

  // With outbound explicitly enabled the existing role scoping applies again.
  const enabled = make({ adminUsers: [], outboundSendEnabled: true });
  const groupNotice = await enabled.bluebot_wecom_send({ project_id: 'p1', content: '通知主群' }, alice);
  assert.equal(groupNotice.ok, true);
  assert.equal(groupNotice.target_chat_id, 'room-1');
  const withAttachment = await enabled.bluebot_wecom_send({ content: '带附件', attachment_paths: [file] }, alice);
  assert.equal(withAttachment.ok, true);
  assert.equal(withAttachment.attachment_count, 1);
  const outside = await enabled.bluebot_wecom_send({ content: '越界附件', attachment_paths: [path.join(root, 'outside.txt')] }, alice);
  assert.equal(outside.ok, false);
  assert.equal(channel.messages.filter((item) => item.content === '越界附件').length, 0);
});
test('bridge: throttles stream updates and switches long runs to active push', async (t) => {
  const agentHost = new FakeAgentHost(async (input) => {
    input.onEvent({ type: 'chunk', text: '第一段' });
    await delay(35);
    input.onEvent({ type: 'chunk', text: '第二段' });
    input.onEvent({ type: 'tool', name: 'bluebot_todo_list', status: '运行中' });
    await delay(75);
    input.onEvent({ type: 'tool', name: 'bluebot_todo_list', status: '完成' });
    return { text: '最终处理完成' };
  });
  const ctx = setupBridge({ agentHost, streamIntervalMs: 20, streamWindowMs: 70 });
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });

  const result = await ctx.bridge.handleInboundFrame(singleFrame('/status 后续任务', { id: 'long-1', userid: 'alice' }));
  assert.equal(result.background, true);
  const nonFinal = ctx.channel.streams.filter((item) => !item.finish);
  assert.ok(ctx.channel.streams.some((item) => item.content === '收到，处理中…'));
  assert.ok(nonFinal.some((item) => item.content.includes('第一段')));
  assert.ok(ctx.channel.streams.some((item) => item.finish && item.content.includes('已转后台')));
  assert.ok(ctx.channel.messages.some((item) => item.chatId === 'alice' && item.content.includes('最终处理完成')));
});

test('bridge: serializes one session while allowing a second session to finish first', async (t) => {
  const agentHost = new FakeAgentHost(async (input) => {
    const wait = input.message.includes('slow-a') ? 90 : input.message.includes('fast-b') ? 10 : 5;
    await delay(wait);
    return { text: `done:${input.message}` };
  });
  const ctx = setupBridge({ agentHost, maxConcurrency: 2, streamIntervalMs: 1000, streamWindowMs: 5000 });
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });

  const a1 = ctx.bridge.handleInboundFrame(groupFrame('@BlueBot slow-a', { id: 'iso-a1', userid: 'alice', chatid: 'room-a' }));
  const a2 = ctx.bridge.handleInboundFrame(groupFrame('@BlueBot a2', { id: 'iso-a2', userid: 'alice', chatid: 'room-a' }));
  const b1 = ctx.bridge.handleInboundFrame(groupFrame('@BlueBot fast-b', { id: 'iso-b1', userid: 'alice', chatid: 'room-b' }));
  const snapshots = [];
  const timer = setInterval(() => snapshots.push([...agentHost.completed]), 25);
  await Promise.all([a1, a2, b1]);
  clearInterval(timer);

  assert.equal(agentHost.completed.findIndex((x) => x.includes('[alice] fast-b')) < agentHost.completed.findIndex((x) => x.includes('[alice] a2')), true);
  assert.equal(agentHost.started.findIndex((x) => x.includes('[alice] slow-a')) < agentHost.started.findIndex((x) => x.includes('[alice] a2')), true);
  assert.ok(snapshots.some((items) => items.some((x) => x.includes('[alice] fast-b')) && !items.some((x) => x.includes('[alice] a2'))));
});
test('approvals: no card, queue, or decision is produced when approvals are disabled', async (t) => {
  const coordinator = new ApprovalCoordinator({ timeoutMs: 1000 });
  const ctx = setupBridge({ approvalCoordinator: coordinator });
  t.after(() => { coordinator.close(); ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });
  const result = await ctx.bridge.handleApprovalRequest({ approvalId: 'approval-disabled', toolName: 'bash', args: { command: 'dir' }, requester: 'alice', adminUserid: 'admin' });
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'approval_disabled');
  assert.equal(ctx.channel.cards.length, 0);
  assert.equal(ctx.bridge.getApprovalQueue().length, 0);
  const cardClick = await ctx.bridge.handleApprovalCardEvent({ approvalId: 'approval-disabled', eventKey: 'approval:approve', userId: 'admin' });
  assert.equal(cardClick.accepted, false);
  assert.equal(ctx.channel.cardUpdates.length, 0);
});
test('bridge: personal DM model selection and bound project context are applied', async (t) => {
  const ctx = setupBridge();
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });
  ctx.store.createProject({ project_id: 'p1', name: 'PJW' });
  ctx.store.createTodo({ project_id: 'p1', title: '完成模型切换', assignee_userid: 'alice', status: 'open' });
  ctx.store.upsertSessionConfig({
    sessionKey: 'u:alice',
    userid: 'alice',
    displayName: 'Alice',
    modelProvider: 'deepseek',
    modelId: 'deepseek-reasoner',
    reasoningEffort: 'high',
    boundProjectIds: ['p1'],
    lastActiveAt: '2026-12-08T01:00:00.000Z',
    messageCount: 0,
  });

  await ctx.bridge.handleInboundFrame(singleFrame('请记录今天的进展', { id: 'dm-model-1', userid: 'alice' }));
  assert.deepEqual(ctx.agentHost.modelSelections.at(-1), {
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  });
  const prompt = ctx.agentHost.calls.at(-1);
  assert.ok(prompt.includes('BlueBot'));
  assert.ok(prompt.includes('PJW'));
  assert.ok(prompt.includes('完成模型切换'));
  assert.ok(prompt.includes('请记录今天的进展'));
  const config = ctx.store.getSessionConfig('u:alice');
  assert.equal(config.message_count, 1);
  assert.equal(ctx.store.listDmSessionConfigs()[0].session_id, 'bb-u-alice-1');
});

test('bridge: real DSH agents path selects the DM model and associates the workspace', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-dsh-agent-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const selections = [];
  const created = [];
  const attached = [];
  const followed = [];
  let idle = false;
  const agent = {
    model: { select(selection) { selections.push(selection); } },
    inbox: { append(target, message) { followed.push({ target, message }); } },
    whenIdle: async () => { idle = true; },
    on() {},
    off() {},
  };
  const workspace = { attachSession: async (sessionId) => attached.push(sessionId) };
  const dshHost = {
    ctx: eventCtx(),
    agents: {
      resume: async () => { throw new Error('missing'); },
      create: async (options) => {
        created.push(options);
        agent.session = policySession(options.sessionId);
        agent.ctx = dshHost.ctx;
        return { agent, dispose: async () => {} };
      },
    },
    workspaces: { create: async (workspacePath) => { assert.equal(workspacePath, path.resolve(cwd, 'public')); return workspace; } },
  };
  const ctx = setupBridge({ agentHost: dshHost, config: { dshHome: cwd, workspacesRoot: cwd, permissionPreset: 'workspace-write' } });
  t.after(() => { ctx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  ctx.store.upsertSessionConfig({
    sessionKey: 'u:alice',
    userid: 'alice',
    modelProvider: 'deepseek',
    modelId: 'deepseek-chat',
  });

  await ctx.bridge.handleInboundFrame(singleFrame('走真实桥接', { id: 'dsh-path-1', userid: 'alice' }));
  assert.equal(path.isAbsolute(created[0].meta.cwd), true);
  assert.equal(created[0].meta.cwd, path.resolve(cwd, 'public'));
  assert.deepEqual(selections, [{ provider: 'deepseek', model: 'deepseek-chat' }]);
  assert.deepEqual(attached, ['bb-u-alice-1']);
  assert.equal(followed[0].target, 'next-turn');
  assert.equal(followed[0].message.role, 'user');
  assert.ok(followed[0].message.id);
  assert.ok(followed[0].message.content[0].text.includes('走真实桥接'));
  assert.equal(idle, true);
});

test('bridge: Cordis ctx events stream DSH chunks, reuse live agent across turns, and fall back to global model/effort', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-dsh-ctx-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const listeners = new Map();
  const services = policyServices();
  const ctx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'dsh-def', model: 'm-default' }) };
      return services[name];
    },
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {
        const cur = listeners.get(event) ?? [];
        const idx = cur.indexOf(fn);
        if (idx >= 0) cur.splice(idx, 1);
      };
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
    },
  };

  let createCalls = 0;
  let resumeCalls = 0;
  let liveAgent = null;
  let selected = null;
  const turns = [];
  const dshHost = {
    ctx,
    agents: {
      get: (id) => (liveAgent && liveAgent.id === id ? liveAgent : undefined),
      resume: async () => { resumeCalls += 1; throw new Error('not persisted yet'); },
      create: async (options) => {
        createCalls += 1;
        selected = options.agentOptions;
        const agent = {
          id: options.sessionId,
          session: policySession(options.sessionId),
          ctx,
          ctx,
          model: {
            current: () => selected,
            select: (sel) => { selected = sel; },
          },
          inbox: { append() {} },
          followup: (message) => {
            turns.push(message);
            agent._run = (async () => {
              await delay(1);
              if (turns.length === 1) {
                ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', revision: 1 } });
                ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: '思考过程不应该直接发' } } });
                ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', index: 1, text: '第一轮答复：' } } });
                ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', index: 1, text: '已记住你的名字。' } } });
                ctx.emit('agent/assistant-stream', { agent, frame: { type: 'end', revision: 4, outcome: { kind: 'committed' } } });
              } else {
                ctx.emit('session/event', agent.session, {
                  type: 'assistant/message',
                  data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: '第二轮答复：延续上一轮上下文。' }] } },
                });
              }
            })();
          },
          whenIdle: async () => agent._run,
        };
        liveAgent = agent;
        return { agent, dispose: async () => { liveAgent = null; } };
      },
    },
  };

  const bridgeCtx = setupBridge({
    agentHost: dshHost,
    ctx,
    config: {
      dshHome: cwd,
      defaultModelProvider: 'helinming',
      defaultModelId: 'deepseek-v4.1-flash',
      defaultReasoningEffort: 'high',
    },
  });
  t.after(async () => { await bridgeCtx.bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });

  await bridgeCtx.bridge.handleInboundFrame(groupFrame('@BlueBot 我叫张三', { id: 'ctx-g-1', chatid: 'room-mem', userid: 'alice' }));
  await bridgeCtx.bridge.handleInboundFrame(groupFrame('@BlueBot 我刚才说我叫什么', { id: 'ctx-g-2', chatid: 'room-mem', userid: 'alice' }));

  assert.equal(createCalls, 1);
  assert.equal(resumeCalls, 1);
  assert.deepEqual(selected, { provider: 'helinming', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' });
  assert.equal(turns.length, 2);
  assert.ok(turns[0].id && turns[1].id && turns[0].id !== turns[1].id);
  const finals = bridgeCtx.channel.streams.filter((item) => item.finish);
  assert.equal(finals[0].content, '第一轮答复：已记住你的名字。');
  assert.equal(finals[0].content.includes('思考过程'), false);
  assert.equal(finals[1].content, '第二轮答复：延续上一轮上下文。');
});

test('bridge: surfaces DSH agent/error instead of silent fallback', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-dsh-err-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const listeners = new Map();
  const services = policyServices();
  const ctx = {
    get: (name) => services[name],
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {};
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
    },
  };
  const dshHost = {
    ctx,
    agents: {
      get: () => undefined,
      resume: async () => { throw new Error('missing'); },
      create: async (options) => {
        const agent = {
          id: options.sessionId,
          session: policySession(options.sessionId),
          ctx,
          ctx,
          model: { current: () => undefined, select: () => {} },
          inbox: { append() {} },
          followup: () => {
            agent._run = (async () => {
              await delay(1);
              ctx.emit('agent/error', { agent, turn: 1, step: 0, error: new Error('no provider/model configured') });
            })();
          },
          whenIdle: async () => agent._run,
        };
        return { agent, dispose: async () => {} };
      },
    },
  };
  const bridgeCtx = setupBridge({ agentHost: dshHost, ctx, config: { dshHome: cwd } });
  t.after(async () => { await bridgeCtx.bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const result = await bridgeCtx.bridge.handleInboundFrame(singleFrame('你好', { id: 'ctx-err-1', userid: 'alice' }));
  assert.equal(result.handled, false);
  const finals = bridgeCtx.channel.streams.filter((item) => item.finish);
  assert.match(finals.at(-1).content, /处理失败：no provider\/model configured/);
});

test('wecom: sendMessage rejects non-zero errcode instead of reporting false success', async () => {
  const sdk = new FakeSdk();
  sdk.sendMessage = async () => ({ errcode: 60020, errmsg: 'invalid chatid' });
  const channel = new WeComChannel({ botId: 'b1', botSecret: 's1', sdkClient: sdk });
  const result = await channel.sendMessage('bad-chat', 'hello');
  assert.equal(result.ok, false);
  assert.equal(result.errcode, 60020);
  assert.match(result.error, /60020/);
});

test('bridge: routes project vs public workspaces, injects context once per session, and pushes async schedule replies', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-ws-sched-'));
  const projectsRoot = path.join(root, 'projects');
  const workspacesRoot = path.join(root, 'workspaces');
  fs.mkdirSync(projectsRoot, { recursive: true });
  fs.mkdirSync(workspacesRoot, { recursive: true });

  const listeners = new Map();
  const services = policyServices();
  const ctx = {
    get: (name) => services[name],
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {
        const cur = listeners.get(event) ?? [];
        const idx = cur.indexOf(fn);
        if (idx >= 0) cur.splice(idx, 1);
      };
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
    },
  };

  const createdWorkspaces = [];
  const prompts = [];
  const agents = new Map();
  const dshHost = {
    ctx,
    workspaces: {
      create: async (wsPath, title) => {
        createdWorkspaces.push({ wsPath, title });
        return { path: wsPath, title, attachSession: async () => {} };
      },
    },
    agents: {
      get: (id) => agents.get(id),
      resume: async () => { throw new Error('not found'); },
      create: async (options) => {
        const agent = {
          id: options.sessionId,
          session: policySession(options.sessionId, {}, options.meta.cwd),
          ctx,
          model: { current: () => ({ provider: 'p', model: 'm' }), select: () => {} },
          inbox: { append() {} },
          followup: (msg) => {
            prompts.push(msg.content[0].text);
            agent._run = Promise.resolve().then(() => {
              ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', index: 0, text: '收到' } } });
            });
          },
          whenIdle: async () => agent._run,
        };
        agents.set(options.sessionId, agent);
        return { agent, dispose: async () => { agents.delete(options.sessionId); } };
      },
    },
  };

  const bridgeCtx = setupBridge({
    agentHost: dshHost,
    ctx,
    projectsRoot,
    config: { projectsRoot, workspacesRoot, dshHome: root },
  });
  t.after(async () => { await bridgeCtx.bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });

  bridgeCtx.store.createProject({
    project_id: 'proj-alpha',
    name: '支线-巨石迷阵',
    chats: [
      { chat_id: 'group-primary', chat_name: '主群', is_primary: true },
      { chat_id: 'group-sub', chat_name: '美术讨论群', is_primary: false },
    ],
  });
  bridgeCtx.store.upsertSessionConfig({
    sessionKey: 'u:alice',
    userid: 'alice',
    boundProjectIds: ['proj-alpha'],
  });

  // 1) Secondary group chat routes to project workspace
  await bridgeCtx.bridge.handleInboundFrame(groupFrame('@BlueBot 同步下进度', { id: 'ws-g-1', chatid: 'group-sub', userid: 'alice' }));
  // 2) Single-project DM routes to project workspace, and turn 2 does NOT re-inject context header
  await bridgeCtx.bridge.handleInboundFrame(singleFrame('第一轮消息', { id: 'ws-dm-1', userid: 'alice' }));
  await bridgeCtx.bridge.handleInboundFrame(singleFrame('第二轮消息', { id: 'ws-dm-2', userid: 'alice' }));
  // 3) Unbound group routes to public workspace
  await bridgeCtx.bridge.handleInboundFrame(groupFrame('@BlueBot 随便聊聊', { id: 'ws-pub-1', chatid: 'group-unbound', userid: 'alice' }));

  assert.equal(createdWorkspaces[0].wsPath, path.resolve(projectsRoot, 'proj-alpha'));
  assert.equal(createdWorkspaces[0].title, '支线-巨石迷阵');
  assert.equal(createdWorkspaces[1].wsPath, path.resolve(projectsRoot, 'proj-alpha'));
  assert.equal(createdWorkspaces[3].wsPath, path.resolve(workspacesRoot, 'public'));
  assert.equal(createdWorkspaces[3].title, 'BlueBot 公共区');

  // Turn 1 of DM has context header, turn 2 is clean without duplicate header
  assert.match(prompts[1], /\[BlueBot 会话上下文\]/);
  assert.equal(prompts[2], '第二轮消息');

  // 4) Async schedule pushback when agent replies without calling bluebot_wecom_send
  const dmSessionId = bridgeCtx.store.getSessionMap('u:alice').session_id;
  const sessionObj = { id: dmSessionId };
  ctx.emit('session/event', sessionObj, { type: 'user/message', data: { source: { kind: 'schedule' }, content: [{ type: 'text', text: '提醒喝水' }] } });
  ctx.emit('session/event', sessionObj, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '⏰ 提醒：该喝水啦！' }] } } });
  ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } });
  await delay(10);
  assert.equal(bridgeCtx.channel.messages.length, 1);
  assert.equal(bridgeCtx.channel.messages[0].chatId, 'alice');
  assert.equal(bridgeCtx.channel.messages[0].content, '⏰ 提醒：该喝水啦！');

  // 5) Async schedule does NOT double-send when bluebot_wecom_send already succeeded
  ctx.emit('session/event', sessionObj, { type: 'user/message', data: { source: { kind: 'schedule' }, content: [{ type: 'text', text: '发群通知' }] } });
  ctx.emit('session/event', sessionObj, { type: 'tool/call', data: { name: 'bluebot_wecom_send' } });
  ctx.emit('session/event', sessionObj, { type: 'tool/result', data: { name: 'bluebot_wecom_send', isError: false } });
  ctx.emit('session/event', sessionObj, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已发送完毕' }] } } });
  ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } });
  await delay(10);
  assert.equal(bridgeCtx.channel.messages.length, 1);
});

test('tools & bridge: enforces system-admin vs project-admin scoping, resolves latest primary chat, creates DM memory.md, and enforces output rules', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-perm-mem-'));
  const projectsRoot = path.join(root, 'projects');
  const workspacesRoot = path.join(root, 'workspaces');
  fs.mkdirSync(projectsRoot, { recursive: true });
  fs.mkdirSync(workspacesRoot, { recursive: true });
  projectFs.initializeProject(projectsRoot, 'proj-a');
  projectFs.initializeProject(projectsRoot, 'proj-b');

  const prompts = [];
  const bridgeCtx = setupBridge({
    projectsRoot,
    agentHost: {
      async run(input) {
        prompts.push({ sessionKey: input.sessionKey, message: input.message });
        return { text: 'ok' };
      },
    },
    config: {
      projectsRoot,
      workspacesRoot,
      dshHome: root,
      allowedUsers: ['sys-admin', 'proj-admin-a', 'normal-user', 'colleague-a'],
      adminUsers: ['sys-admin'],
      outboundSendEnabled: true,
    },
  });
  t.after(async () => { await bridgeCtx.bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });

  bridgeCtx.store.createProject({ project_id: 'proj-a', name: '项目A', chat_id: 'chat-a-old' });
  bridgeCtx.store.createProject({ project_id: 'proj-b', name: '项目B', chat_id: 'chat-b' });
  bridgeCtx.store.upsertMember('proj-a', { userid: 'proj-admin-a', display_name: 'PM A', is_admin: true });
  bridgeCtx.store.upsertMember('proj-a', { userid: 'colleague-a', display_name: 'Art A', is_admin: false });
  bridgeCtx.store.upsertMember('proj-b', { userid: 'outsider-b', display_name: 'Out B', is_admin: false });
  bridgeCtx.store.upsertSessionConfig({ sessionKey: 'u:proj-admin-a', userid: 'proj-admin-a', boundProjectIds: ['proj-a'] });

  // 1) Update primary chat -> second turn in same DM session MUST detect primary chat change & re-inject notice
  await bridgeCtx.bridge.handleInboundFrame(singleFrame('第一句', { id: 'p-1', userid: 'proj-admin-a' }));
  bridgeCtx.store.bindChatToProject('chat-a-new', 'proj-a', { isPrimary: true });
  await bridgeCtx.bridge.handleInboundFrame(singleFrame('发通知', { id: 'p-2', userid: 'proj-admin-a' }));
  assert.match(prompts[1].message, /项目主通知群已更新/);
  assert.match(prompts[1].message, /chat-a-new/);
  // DM memory.md should be auto-created and preserved across sessions
  const memFile = path.join(workspacesRoot, 'memories', 'proj-admin-a', 'memory.md');
  assert.equal(fs.existsSync(memFile), true);
  assert.match(prompts[0].message, /memory\.md/);
  assert.match(prompts[0].message, /严禁在回复中提及 DSH/);

  // 2) Group prompt includes short-reply & no-DSH-mention rules
  await bridgeCtx.bridge.handleInboundFrame(groupFrame('@BlueBot 同步', { id: 'g-rule-1', chatid: 'chat-a-new', userid: 'colleague-a' }));
  assert.match(prompts[2].message, /群聊回复与边界规范/);

  // 3) Tool permissions: proj-admin-a can manage proj-a & DM colleague-a, blocked from proj-b & outsider-b
  const tools = createBlueBotTools({
    store: bridgeCtx.store,
    projects: { ...projectFs, projectsRoot },
    channel: bridgeCtx.channel,
    projectsRoot,
    config: bridgeCtx.bridge.config,
    getSessionActor: (sid) => bridgeCtx.bridge.getSessionActor(sid),
  });
  const dmAdminCtx = { sessionKey: 'u:proj-admin-a', userid: 'proj-admin-a' };
  // Sending with project_id always picks live chat-a-new!
  const sentGroup = await tools.bluebot_wecom_send({ project_id: 'proj-a', content: '通知主群' }, dmAdminCtx);
  assert.equal(sentGroup.ok, true);
  assert.equal(sentGroup.target_chat_id, 'chat-a-new');
  // Project admin can DM colleague in their managed project
  const sentColleague = await tools.bluebot_wecom_send({ target_userid: 'colleague-a', content: '私聊同步' }, dmAdminCtx);
  assert.equal(sentColleague.ok, true);
  // Blocked from sending to another project or outsider
  const deniedGroup = await tools.bluebot_wecom_send({ project_id: 'proj-b', content: '越权' }, dmAdminCtx);
  assert.equal(deniedGroup.ok, false);
  assert.match(deniedGroup.error, /权限不足/);
  const deniedDm = await tools.bluebot_wecom_send({ target_userid: 'outsider-b', content: '越权' }, dmAdminCtx);
  assert.equal(deniedDm.ok, false);
  assert.match(deniedDm.error, /权限不足/);
  const deniedTodo = await tools.bluebot_todo_upsert({ project_id: 'proj-b', title: '越权待办' }, dmAdminCtx);
  assert.equal(deniedTodo.ok, false);
  assert.match(deniedTodo.error, /权限不足/);

  // Normal member cannot send project group notification from DM
  const deniedNormal = await tools.bluebot_wecom_send({ project_id: 'proj-a', content: '越权' }, { sessionKey: 'u:colleague-a', userid: 'colleague-a' });
  assert.equal(deniedNormal.ok, false);
  assert.match(deniedNormal.error, /权限不足/);

  // System admin has full access across all projects
  const sysOk = await tools.bluebot_wecom_send({ project_id: 'proj-b', content: '管理员通知' }, { sessionKey: 'u:sys-admin', userid: 'sys-admin' });
  assert.equal(sysOk.ok, true);
  assert.equal(sysOk.target_chat_id, 'chat-b');
});

function policySession(id, overrides = {}, cwd = undefined) {
  const session = {
    id,
    header: { cwd },
    events: [],
    overrides: { ...overrides },
    append(type, data) {
      session.events.push({ type, data });
      session.overrides[type] = data;
    },
  };
  return session;
}

function policyServices({ sandboxDefault = 'workspace-write', approvalDefault = 'never' } = {}) {
  return {
    sandboxPolicy: {
      defaultMode: sandboxDefault,
      overrideOf: (session) => session?.overrides?.['sandbox/mode']?.mode,
    },
    approval: {
      config: { policy: approvalDefault },
      overrideOf: (session) => session?.overrides?.['approval/policy']?.policy,
    },
  };
}

function eventCtx(options = {}) {
  const listeners = new Map();
  const services = options.services === false ? {} : policyServices(options);
  return {
    get: (name) => services[name],
    on(event, fn) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
      return () => {
        const cur = listeners.get(event) ?? [];
        const idx = cur.indexOf(fn);
        if (idx >= 0) cur.splice(idx, 1);
      };
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
    },
  };
}

function streamingAgent(ctx, sessionId, replyText, session = policySession(sessionId), agentCtx = ctx) {
  const agent = {
    id: sessionId,
    session,
    ctx: agentCtx,
    model: { current: () => undefined, select: () => {} },
    inbox: { append() {} },
    followup: () => {
      agent._run = (async () => {
        await delay(1);
        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', text: replyText } } });
      })();
    },
    whenIdle: async () => agent._run,
  };
  return agent;
}

test('bridge: unarchives an archived DSH session so the turn is not silently blocked', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-archive-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const ctx = eventCtx();
  const archived = new Set(['bb-u-alice-1']);
  const unarchived = [];
  const dshHost = {
    ctx,
    agents: {
      get: () => undefined,
      resume: async () => { throw new Error('missing'); },
      create: async (options) => ({ agent: streamingAgent(ctx, options.sessionId, '归档已恢复，答复正常。'), dispose: async () => {} }),
    },
    workspaces: {
      get archivedSessionIds() { return [...archived]; },
      unarchiveSession: async (sessionId) => { archived.delete(sessionId); unarchived.push(sessionId); },
      create: async () => ({ attachSession: async () => {} }),
    },
  };
  const bridgeCtx = setupBridge({ agentHost: dshHost, config: { dshHome: cwd, workspacesRoot: cwd } });
  t.after(async () => { await bridgeCtx.bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const result = await bridgeCtx.bridge.handleInboundFrame(singleFrame('你好', { id: 'archive-1', userid: 'alice' }));
  assert.equal(result.handled, true);
  assert.deepEqual(unarchived, ['bb-u-alice-1']);
  const finals = bridgeCtx.channel.streams.filter((item) => item.finish);
  assert.match(finals.at(-1).content, /归档已恢复，答复正常。/);
  assert.equal(finals.at(-1).content.includes('处理完成'), false);
});

test('bridge: reports a blocked turn instead of replying with the empty-output fallback', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-blocked-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const ctx = eventCtx();
  const dshHost = {
    ctx,
    agents: {
      get: () => undefined,
      resume: async () => { throw new Error('missing'); },
      create: async (options) => {
        const agent = {
          id: options.sessionId,
          session: policySession(options.sessionId),
          ctx,
          ctx,
          model: { current: () => undefined, select: () => {} },
          inbox: { append() {} },
          followup: () => {
            agent._run = (async () => {
              await delay(1);
              ctx.emit('session/event', agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'blocked' } } });
            })();
          },
          whenIdle: async () => agent._run,
        };
        return { agent, dispose: async () => {} };
      },
    },
  };
  const bridgeCtx = setupBridge({ agentHost: dshHost, config: { dshHome: cwd, workspacesRoot: cwd } });
  t.after(async () => { await bridgeCtx.bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const result = await bridgeCtx.bridge.handleInboundFrame(singleFrame('你好', { id: 'blocked-1', userid: 'alice' }));
  assert.equal(result.handled, false);
  const finals = bridgeCtx.channel.streams.filter((item) => item.finish);
  assert.match(finals.at(-1).content, /门禁拦截/);
});

test('bridge: rotates to a unique session id when create hits SessionAlreadyExistsError', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-conflict-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const ctx = eventCtx();
  const createdIds = [];
  const dshHost = {
    ctx,
    agents: {
      get: () => undefined,
      resume: async () => { throw new Error('missing'); },
      create: async (options) => {
        createdIds.push(options.sessionId);
        if (createdIds.length === 1) {
          const error = new Error(`session "${options.sessionId}" already exists`);
          error.name = 'SessionAlreadyExistsError';
          throw error;
        }
        return { agent: streamingAgent(ctx, options.sessionId, '冲突已自动换号。'), dispose: async () => {} };
      },
    },
  };
  const bridgeCtx = setupBridge({ agentHost: dshHost, config: { dshHome: cwd, workspacesRoot: cwd } });
  t.after(async () => { await bridgeCtx.bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });

  const result = await bridgeCtx.bridge.handleInboundFrame(singleFrame('你好', { id: 'conflict-1', userid: 'alice' }));
  assert.equal(result.handled, true);
  assert.equal(createdIds.length, 2);
  assert.notEqual(createdIds[0], createdIds[1]);
  assert.match(createdIds[1], /^bb-u-alice-\d+-[0-9a-f]{6}$/);
  assert.equal(bridgeCtx.store.getSessionMap('u:alice').session_id, createdIds[1]);
  const finals = bridgeCtx.channel.streams.filter((item) => item.finish);
  assert.match(finals.at(-1).content, /冲突已自动换号。/);
});

test('bridge: pins the DSH session policy before driving a turn and fails closed without it', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-policy-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const followed = [];
  const trackingAgent = (ctx, sessionId, replyText, session) => {
    const agent = streamingAgent(ctx, sessionId, replyText, session);
    const followup = agent.followup;
    agent.followup = (message) => { followed.push(message); followup(message); };
    return agent;
  };
  const hostFor = (ctx, onCreate) => ({
    ctx,
    agents: {
      get: () => undefined,
      resume: async () => { throw new Error('missing'); },
      create: async (options) => {
        const session = policySession(options.sessionId);
        onCreate?.(session);
        return { agent: trackingAgent(ctx, options.sessionId, '已按最小权限运行。', session), dispose: async () => {} };
      },
    },
  });

  // 1) A session that starts wide open is pinned before the model is driven.
  const wideOpenCtx = eventCtx({ sandboxDefault: 'danger-full-access', approvalDefault: 'never' });
  let pinnedSession = null;
  const wide = setupBridge({
    agentHost: hostFor(wideOpenCtx, (session) => { pinnedSession = session; }),
    config: { dshHome: cwd, workspacesRoot: cwd, permissionPreset: 'workspace-write' },
  });
  const result = await wide.bridge.handleInboundFrame(singleFrame('你好', { id: 'policy-1', userid: 'alice' }));
  assert.equal(result.handled, true);
  assert.deepEqual(pinnedSession.events, [
    { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
  ]);
  assert.equal(followed.length, 1);

  // 2) Without the policy services the turn is refused and the model is never driven.
  const blindCtx = eventCtx({ services: false });
  const blind = setupBridge({
    agentHost: hostFor(blindCtx),
    config: { dshHome: cwd, workspacesRoot: cwd },
  });
  const refused = await blind.bridge.handleInboundFrame(singleFrame('你好', { id: 'policy-2', userid: 'alice' }));
  assert.equal(refused.handled, false);
  const finals = blind.channel.streams.filter((item) => item.finish);
  assert.match(finals.at(-1).content, /无法确认会话权限/);
  assert.equal(followed.length, 1);

  t.after(async () => {
    await wide.bridge.close();
    await blind.bridge.close();
    wide.store.close();
    blind.store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
});

test('bridge: inbound messages never wipe a manually saved DM display name', async (t) => {
  const ctx = setupBridge();
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });
  ctx.store.upsertSessionConfig({ sessionKey: 'u:alice', userid: 'alice', displayName: '张三', title: '张三 · 大鱼囚笼' });

  await ctx.bridge.handleInboundFrame(singleFrame('你好', { id: 'name-1', userid: 'alice' }));
  const config = ctx.store.getSessionConfig('u:alice');
  assert.equal(config.display_name, '张三');
  assert.equal(config.title, '张三 · 大鱼囚笼');
});

test('wecom: group mentions render as @name instead of <@userid>', async () => {
  const sdk = new FakeSdk();
  const channel = new WeComChannel({ botId: 'b1', botSecret: 's1', sdkClient: sdk });
  await channel.sendMessage('room-1', '进度同步', {
    mentionUserids: ['alice'],
    mentions: [{ userid: 'alice', name: '张三' }, { userid: '', name: '未登记的人' }],
  });
  const body = sdk.sendMessageCalls[0][1];
  assert.match(body.markdown.content, /@张三/);
  assert.match(body.markdown.content, /@未登记的人/);
  assert.equal(body.markdown.content.includes('<@'), false);
  assert.equal(body.markdown.content.includes('@alice'), false);
});

test('bridge: prompt carries the user directory and the @name mention rule', async (t) => {
  const ctx = setupBridge();
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });
  ctx.store.upsertUser({ userid: 'alice', name: '张三', aliases: ['老张'] });
  ctx.store.upsertUser({ userid: 'bob', name: '' });

  await ctx.bridge.handleInboundFrame(singleFrame('把任务派给老张', { id: 'roster-1', userid: 'alice' }));
  const prompt = ctx.agentHost.calls.at(-1);
  assert.match(prompt, /当前发起人：张三（userid：alice）/);
  assert.match(prompt, /已知用户（姓名 → userid）：张三\(alice\)/);
  assert.match(prompt, /mention_names/);
  assert.match(prompt, /@姓名/);
  assert.equal(ctx.store.getUser('bob').name, '');
  assert.equal(ctx.store.getUser('alice').source, 'manual');
});

test('store: user directory resolves by userid, name, alias and unique fuzzy match', () => {
  const store = new BlueBotStore(':memory:');
  try {
    store.upsertUser({ userid: 'u1', name: '张三', aliases: ['zhangsan', '老张'] });
    store.upsertUser({ userid: 'u2', name: '张伟' });
    assert.equal(store.resolveUser('u1').matched, 'userid');
    assert.equal(store.resolveUser('张三').user.userid, 'u1');
    assert.equal(store.resolveUser('老张').user.userid, 'u1');
    const ambiguous = store.resolveUser('张');
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.reason, 'ambiguous');
    assert.equal(ambiguous.candidates.length, 2);
    assert.equal(store.resolveUser('李四').reason, 'not-found');
    store.upsertUser({ userid: 'u1', note: '负责人' });
    assert.equal(store.getUser('u1').name, '张三');
    assert.equal(store.getUser('u1').note, '负责人');
  } finally {
    store.close();
  }
});

test('bridge: gates by path scope but never asks for admin approval', async (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-gate-')));
  const projectsRoot = path.join(root, 'projects');
  const workspacesRoot = path.join(root, 'workspaces');
  for (const dir of [path.join(projectsRoot, 'p1'), path.join(projectsRoot, 'p2'), path.join(workspacesRoot, 'public'), path.join(root, 'secret')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(projectsRoot, 'p1', 'progress.md'), '# p1\n', 'utf8');
  fs.writeFileSync(path.join(projectsRoot, 'p2', 'progress.md'), '# p2\n', 'utf8');
  fs.writeFileSync(path.join(root, 'secret', 'key.txt'), 'secret', 'utf8');

  const ctx = eventCtx();
  const handlers = new Map();
  const results = {};
  let bridge = null;
  const agent = {
    id: 'bb-u-alice-1',
    session: policySession('bb-u-alice-1'),
    ctx: {
      on(event, fn) {
        handlers.set(event, fn);
        return () => handlers.delete(event);
      },
    },
    model: { current: () => undefined, select: () => {} },
    inbox: { append() {} },
    followup: () => {
      agent._run = (async () => {
        const pre = (name, args, callId) => handlers.get('tools/pre-execute')(
          { name, arguments: args, agent, callId, signal: new AbortController().signal },
          async () => ({ kind: 'allow' }),
        );
        const ask = (toolName, callId) => handlers.get('approval/request')(
          { agent, toolName, callId, reason: '需要执行命令' },
          async () => 'unavailable',
        );
        results.readProject = (await pre('read', { file_path: path.join(projectsRoot, 'p1', 'progress.md') }, 'c0')).kind;
        results.readOtherProject = (await pre('read', { file_path: path.join(projectsRoot, 'p2', 'progress.md') }, 'c0')).kind;
        results.readSecret = (await pre('read', { file_path: path.join(root, 'secret', 'key.txt') }, 'c0')).kind;
        results.bluebotTool = (await pre('bluebot_todo_list', { project_id: 'p1' }, 'c0')).kind;
        results.bash = (await pre('bash', { command: 'dir' }, 'c1')).kind;
        results.approvalOutcome = await ask('bash', 'c1');
        results.approvalQueueSize = bridge.getApprovalQueue().length;
        results.approvalCardCount = bridge.channel.cards.length;

        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '完成。' } } });
      })();
    },
    whenIdle: async () => agent._run,
  };
  let liveAgent = null;
  const dshHost = {
    ctx,
    agents: {
      get: () => undefined,
      resume: async () => { throw new Error('missing'); },
      create: async (options) => {
        liveAgent = { ...agent, id: options.sessionId, session: policySession(options.sessionId) };
        liveAgent.followup = agent.followup;
        return { agent: liveAgent, dispose: async () => {} };
      },
    },
    workspaces: { create: async (wsPath) => ({ path: wsPath, attachSession: async () => {} }) },
  };
  const bridgeCtx = setupBridge({
    agentHost: dshHost,
    ctx,
    projectsRoot,
    config: { projectsRoot, workspacesRoot, dshHome: root, allowedUsers: ['alice', 'admin'], adminUsers: ['admin'] },
  });
  bridge = bridgeCtx.bridge;
  bridgeCtx.store.createProject({ project_id: 'p1', name: '项目一' });
  bridgeCtx.store.createProject({ project_id: 'p2', name: '项目二' });
  bridgeCtx.store.upsertMember('p1', { userid: 'alice', display_name: 'Alice' });

  const result = await bridge.handleInboundFrame(singleFrame('查一下进度', { id: 'gate-1', userid: 'alice' }));
  assert.equal(result.handled, true);
  assert.deepEqual(
    {
      readProject: results.readProject,
      readOtherProject: results.readOtherProject,
      readSecret: results.readSecret,
      bluebotTool: results.bluebotTool,
      bash: results.bash,
    },
    { readProject: 'allow', readOtherProject: 'deny', readSecret: 'deny', bluebotTool: 'allow', bash: 'allow' },
  );
  assert.equal(results.approvalOutcome, 'rejected');
  assert.equal(results.approvalQueueSize, 0);
  assert.equal(results.approvalCardCount, 0);

  // Once the turn is over the session has no active scope, so nothing may run.
  const afterTurn = await handlers.get('tools/pre-execute')(
    { name: 'read', arguments: { file_path: path.join(projectsRoot, 'p1', 'progress.md') }, agent: liveAgent, callId: 'c9', signal: new AbortController().signal },
    async () => ({ kind: 'allow' }),
  );
  assert.equal(afterTurn.kind, 'deny');

  t.after(async () => { await bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });
});

test('bridge: refuses a session whose tool gate cannot be installed and rejects approval hooks directly', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-gate-fail-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const ctx = eventCtx();

  const ungated = setupBridge({
    agentHost: {
      ctx,
      agents: {
        get: () => undefined,
        resume: async () => { throw new Error('missing'); },
        create: async (options) => ({ agent: streamingAgent(ctx, options.sessionId, '不应执行', undefined, {}), dispose: async () => {} }),
      },
    },
    config: { dshHome: cwd, workspacesRoot: cwd },
  });
  const refused = await ungated.bridge.handleInboundFrame(singleFrame('你好', { id: 'gate-fail-1', userid: 'alice' }));
  assert.equal(refused.handled, false);
  assert.match(ungated.channel.streams.filter((item) => item.finish).at(-1).content, /工具门禁/);

  const handlers = new Map();
  const agent = {
    id: 'bb-u-alice-1',
    session: policySession('bb-u-alice-1'),
    ctx: { on(event, fn) { handlers.set(event, fn); return () => handlers.delete(event); } },
    model: { current: () => undefined, select: () => {} },
    inbox: { append() {} },
    followup: () => {
      agent._run = (async () => {
        const outcome = await handlers.get('approval/request')({ agent, toolName: 'bash', callId: 'c1' }, async () => 'unavailable');
        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '结果：' + outcome } } });
      })();
    },
    whenIdle: async () => agent._run,
  };
  const timed = setupBridge({
    ctx,
    agentHost: {
      ctx,
      agents: {
        get: () => undefined,
        resume: async () => { throw new Error('missing'); },
        create: async (options) => {
          const live = { ...agent, id: options.sessionId, session: policySession(options.sessionId) };
          live.followup = agent.followup;
          return { agent: live, dispose: async () => {} };
        },
      },
    },
    approvalCoordinator: new ApprovalCoordinator({ store: new BlueBotStore(':memory:'), timeoutMs: 20 }),
    config: { dshHome: cwd, workspacesRoot: cwd },
  });
  const result = await timed.bridge.handleInboundFrame(singleFrame('执行命令', { id: 'gate-fail-2', userid: 'alice' }));
  assert.equal(result.handled, true);
  assert.match(timed.channel.streams.filter((item) => item.finish).at(-1).content, /结果：rejected/);
  assert.equal(timed.bridge.getApprovalQueue().length, 0);

  t.after(async () => {
    await ungated.bridge.close();
    await timed.bridge.close();
    ungated.store.close();
    timed.store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
});

test('bridge: records per-turn latency and outcome metrics and never counts a failed final frame as success', async (t) => {
  const contexts = [];
  const track = (context) => { contexts.push(context); return context; };
  const rows = (context, name) => context.store.listMetrics({ name });
  t.after(() => {
    for (const context of contexts) {
      try { context.store.close(); } catch {}
      try { fs.rmSync(context.projectsRoot, { recursive: true, force: true }); } catch {}
    }
  });

  // 1) A completed turn records one trace across feedback, first content, total and outcome.
  const ok = track(setupBridge({
    agentHost: new FakeAgentHost(async (input) => {
      input.onEvent({ type: 'chunk', text: '答复内容' });
      await delay(30);
      return { text: '答复内容' };
    }),
    streamIntervalMs: 5,
  }));
  const completed = await ok.bridge.handleInboundFrame(singleFrame('你好', { id: 'metric-ok', userid: 'alice' }));
  assert.equal(completed.handled, true);
  assert.equal(completed.outcome, 'completed');
  const [feedback] = rows(ok, 'turn.first_feedback_ms');
  const [content] = rows(ok, 'turn.first_content_ms');
  const [total] = rows(ok, 'turn.total_ms');
  const [outcome] = rows(ok, 'turn.outcome');
  assert.equal(feedback.success, true);
  assert.equal(content.success, true);
  assert.equal(total.success, true);
  assert.ok(feedback.duration_ms >= 0 && content.duration_ms >= feedback.duration_ms && total.duration_ms >= content.duration_ms);
  assert.equal(feedback.trace_id, total.trace_id);
  assert.equal(feedback.session_key, 'u:alice');
  assert.deepEqual(outcome.metadata, { outcome: 'completed', cancelled: false, background: false });
  assert.equal(outcome.success, true);

  // 2) A duplicate inbound is counted separately and starts no turn.
  const duplicate = await ok.bridge.handleInboundFrame(singleFrame('你好', { id: 'metric-ok', userid: 'alice' }));
  assert.equal(duplicate.duplicate, true);
  assert.equal(rows(ok, 'turn.duplicate').length, 1);
  assert.equal(rows(ok, 'turn.total_ms').length, 1);

  // 3) A rejected final frame is a failure, not a success.
  const rejecting = new FakeWeComChannel();
  rejecting.replyStream = async (frame, streamId, content, finish) => {
    rejecting.streams.push({ frame, streamId, content, finish });
    return finish ? { ok: false, rate_limited: true } : { ok: true, sent_at: new Date().toISOString() };
  };
  const bad = track(setupBridge({ channel: rejecting, agentHost: new FakeAgentHost(async () => ({ text: '答复' })) }));
  const notSent = await bad.bridge.handleInboundFrame(singleFrame('你好', { id: 'metric-final', userid: 'alice' }));
  assert.equal(notSent.handled, false);
  assert.equal(notSent.outcome, 'final_not_sent');
  assert.equal(rows(bad, 'turn.total_ms')[0].success, false);
  assert.equal(rows(bad, 'turn.outcome')[0].metadata.outcome, 'final_not_sent');
  assert.equal(rows(bad, 'turn.outcome')[0].success, false);

  // 4) A model failure is recorded as a failed turn.
  const failing = track(setupBridge({ agentHost: new FakeAgentHost(async () => { throw new Error('模型不可用'); }) }));
  const errored = await failing.bridge.handleInboundFrame(singleFrame('你好', { id: 'metric-err', userid: 'alice' }));
  assert.equal(errored.handled, false);
  assert.equal(errored.outcome, 'failed');
  assert.equal(rows(failing, 'turn.outcome')[0].metadata.outcome, 'failed');
  assert.equal(rows(failing, 'turn.outcome')[0].success, false);

  // 5) A cancelled turn is reported on its own and never as a success.
  const slow = track(setupBridge({ agentHost: new FakeAgentHost(async () => { await delay(60); return { text: '太晚了' }; }) }));
  const running = slow.bridge.handleInboundFrame(singleFrame('长任务', { id: 'metric-cancel', userid: 'alice' }));
  await delay(10);
  await slow.bridge.handleInboundFrame(singleFrame('/stop', { id: 'metric-stop', userid: 'alice' }));
  const cancelled = await running;
  assert.equal(cancelled.outcome, 'cancelled');
  assert.equal(rows(slow, 'turn.outcome')[0].metadata.outcome, 'cancelled');
  assert.equal(rows(slow, 'turn.outcome')[0].success, false);
});


test('bridge: registers the gate ahead of built-in listeners and keeps no approval arguments', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-gate-order-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const ctx = eventCtx();
  const handlers = new Map();
  const options = [];
  let bridge = null;
  const agent = {
    id: 'bb-u-alice-1',
    session: policySession('bb-u-alice-1'),
    ctx: {
      on(event, fn, opts) {
        handlers.set(event, fn);
        options.push([event, opts]);
        return () => handlers.delete(event);
      },
    },
    model: { current: () => undefined, select: () => {} },
    inbox: { append() {} },
    followup: () => {
      agent._run = (async () => {
        const pre = (name, args, callId) => handlers.get('tools/pre-execute')(
          { name, arguments: args, agent, callId, signal: new AbortController().signal },
          async () => ({ kind: 'allow' }),
        );
        await pre('read', { file_path: path.join(cwd, 'note.md') }, 'c0');
        await pre('bluebot_todo_list', {}, 'c0');
        assert.equal(bridge.pendingExecs.size, 0);
        assert.equal((await pre('bash', { command: 'dir' }, 'c1')).kind, 'allow');
        assert.equal(bridge.pendingExecs.size, 0);
        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '完成。' } } });
      })();
    },
    whenIdle: async () => agent._run,
  };
  const bridgeCtx = setupBridge({
    agentHost: {
      ctx,
      agents: {
        get: () => undefined,
        resume: async () => { throw new Error('missing'); },
        create: async (created) => ({ agent: { ...agent, id: created.sessionId, session: policySession(created.sessionId) }, dispose: async () => {} }),
      },
    },
    config: { dshHome: cwd, workspacesRoot: cwd },
  });
  bridge = bridgeCtx.bridge;
  const result = await bridge.handleInboundFrame(singleFrame('你好', { id: 'gate-order-1', userid: 'alice' }));
  assert.equal(result.handled, true);
  assert.deepEqual(options.map(([event, opts]) => [event, opts?.prepend]), [
    ['tools/pre-execute', true],
    ['approval/request', true],
  ]);
  t.after(async () => { await bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });
});

test('bridge: derives the session scope from the session key when the frame has no chattype', async (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-scope-key-')));
  const projectsRoot = path.join(root, 'projects');
  const workspacesRoot = path.join(root, 'workspaces');
  for (const dir of [path.join(projectsRoot, 'p1'), path.join(projectsRoot, 'p2'), path.join(workspacesRoot, 'public')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(projectsRoot, 'p1', 'progress.md'), '# p1\n', 'utf8');
  fs.writeFileSync(path.join(projectsRoot, 'p2', 'progress.md'), '# p2\n', 'utf8');
  const ctx = eventCtx();
  const handlers = new Map();
  const results = {};
  const agent = {
    id: 'bb-g-room-1-1',
    session: policySession('bb-g-room-1-1'),
    ctx: { on(event, fn) { handlers.set(event, fn); return () => handlers.delete(event); } },
    model: { current: () => undefined, select: () => {} },
    inbox: { append() {} },
    followup: () => {
      agent._run = (async () => {
        const pre = (name, args) => handlers.get('tools/pre-execute')(
          { name, arguments: args, agent, callId: 'c0', signal: new AbortController().signal },
          async () => ({ kind: 'allow' }),
        );
        results.boundProject = (await pre('read', { file_path: path.join(projectsRoot, 'p1', 'progress.md') })).kind;
        results.otherProject = (await pre('read', { file_path: path.join(projectsRoot, 'p2', 'progress.md') })).kind;
        results.privateMemory = (await pre('read', { file_path: path.join(workspacesRoot, 'memories', 'alice', 'memory.md') })).kind;
        ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '完成。' } } });
      })();
    },
    whenIdle: async () => agent._run,
  };
  const bridgeCtx = setupBridge({
    agentHost: {
      ctx,
      agents: {
        get: () => undefined,
        resume: async () => { throw new Error('missing'); },
        create: async (created) => ({ agent: { ...agent, id: created.sessionId, session: policySession(created.sessionId) }, dispose: async () => {} }),
      },
      workspaces: { create: async (wsPath) => ({ path: wsPath, attachSession: async () => {} }) },
    },
    projectsRoot,
    config: { projectsRoot, workspacesRoot, dshHome: root, allowedUsers: ['alice'] },
  });
  bridgeCtx.store.createProject({ project_id: 'p1', name: '项目一', chat_id: 'room-1' });
  bridgeCtx.store.createProject({ project_id: 'p2', name: '项目二', chat_id: 'room-2' });
  bridgeCtx.store.upsertMember('p1', { userid: 'alice', display_name: 'Alice' });
  bridgeCtx.store.upsertMember('p2', { userid: 'alice', display_name: 'Alice' });

  const frame = {
    headers: { req_id: 'req-odd' },
    cmd: 'aibot_msg_callback',
    body: { msgid: 'odd-1', aibotid: 'bot-1', chatid: 'room-1', from: { userid: 'alice' }, msgtype: 'text', text: { content: '@BlueBot 查进度' } },
  };
  const result = await bridgeCtx.bridge.handleInboundFrame(frame);
  assert.equal(result.handled, true);
  assert.equal(bridgeCtx.store.getSessionMap('g:room-1').session_id.length > 0, true);
  assert.deepEqual(results, { boundProject: 'allow', otherProject: 'deny', privateMemory: 'deny' });
  t.after(async () => { await bridgeCtx.bridge.close(); bridgeCtx.store.close(); fs.rmSync(root, { recursive: true, force: true }); });
});

test('bridge: a blocked or errored turn with partial output is never recorded as a success', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-partial-'));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  const ctx = eventCtx();
  const hostFor = (finish) => ({
    ctx,
    agents: {
      get: () => undefined,
      resume: async () => { throw new Error('missing'); },
      create: async (created) => {
        const session = policySession(created.sessionId);
        const agent = {
          id: created.sessionId,
          session,
          ctx,
          model: { current: () => undefined, select: () => {} },
          inbox: { append() {} },
          followup: () => {
            agent._run = (async () => {
              await delay(1);
              ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '部分答复' } } });
              finish(agent);
            })();
          },
          whenIdle: async () => agent._run,
        };
        return { agent, dispose: async () => {} };
      },
    },
  });
  const blocked = setupBridge({
    agentHost: hostFor((agent) => ctx.emit('session/event', agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'blocked' } } })),
    config: { dshHome: cwd, workspacesRoot: cwd },
  });
  const blockedResult = await blocked.bridge.handleInboundFrame(singleFrame('你好', { id: 'partial-blocked', userid: 'alice' }));
  assert.equal(blockedResult.outcome, 'blocked');
  assert.equal(blocked.store.listMetrics({ name: 'turn.outcome' })[0].success, false);
  assert.match(blocked.channel.streams.filter((item) => item.finish).at(-1).content, /部分答复/);

  const errored = setupBridge({
    agentHost: hostFor((agent) => ctx.emit('agent/error', { agent, turn: 1, step: 1, error: new Error('模型中途失败') })),
    config: { dshHome: cwd, workspacesRoot: cwd },
  });
  const erroredResult = await errored.bridge.handleInboundFrame(singleFrame('你好', { id: 'partial-errored', userid: 'alice' }));
  assert.equal(erroredResult.outcome, 'failed');
  assert.equal(errored.store.listMetrics({ name: 'turn.outcome' })[0].success, false);

  t.after(async () => {
    await blocked.bridge.close();
    await errored.bridge.close();
    blocked.store.close();
    errored.store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
});

test('bridge: closes without creating approval records and refuses later inbound frames', async (t) => {
  const coordinator = new ApprovalCoordinator({ timeoutMs: 60_000 });
  const ctx = setupBridge({ approvalCoordinator: coordinator });
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });
  await ctx.bridge.handleApprovalRequest({ approvalId: 'close-1', toolName: 'bash', args: { command: 'dir' } });
  await ctx.bridge.close();
  assert.equal(ctx.bridge.getApprovalQueue().length, 0);
  assert.equal(ctx.store.listApprovals().length, 0);
  const after = await ctx.bridge.handleInboundFrame(singleFrame('你好', { id: 'closed-1', userid: 'alice' }));
  assert.equal(after.handled, false);
  assert.equal(ctx.agentHost.calls.length, 0);
});
test('bridge: never sends a second final frame when the background switch fires during the final flush', async (t) => {
  const ctx = setupBridge();
  t.after(() => { ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  ctx.channel.replyStream = async (frame, streamId, content, finish) => {
    ctx.channel.streams.push({ frame, streamId, content, finish });
    if (finish) await gate;
    return { ok: true, sent_at: new Date().toISOString() };
  };
  const controller = ctx.bridge._createStreamController(singleFrame('你好', { id: 'race-1', userid: 'alice' }), 'stream-race');
  controller.text = '部分内容';
  const finishing = ctx.bridge._finishStream(controller);
  await delay(0);
  const moving = ctx.bridge._moveToBackground(controller);
  await delay(0);
  release();
  await finishing;
  assert.equal(await moving, false);
  assert.equal(ctx.channel.streams.filter((item) => item.finish).length, 1);
  assert.equal(controller.background, false);
});

test('bridge: approval delivery failures no longer create cards or queue entries', async (t) => {
  const ctx = setupBridge({ config: { adminUsers: [] } });
  t.after(async () => { await ctx.bridge.close(); ctx.store.close(); fs.rmSync(ctx.projectsRoot, { recursive: true, force: true }); });
  const result = await ctx.bridge.handleApprovalRequest({ approvalId: 'no-admin-1', toolName: 'bash', args: { command: 'dir' } });
  assert.equal(result.status, 'rejected');
  assert.equal(ctx.channel.cards.length, 0);
  assert.equal(ctx.bridge.getApprovalQueue().length, 0);
  assert.equal(ctx.store.listAuditLogs({ event: 'approval.wecom_card_failed' }).length, 0);
});
test('tools: a forged actor never grants admin rights and the user directory is scoped to the caller', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-tools-actor-'));
  const store = new BlueBotStore(':memory:');
  const channel = new FakeWeComChannel();
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  projectFs.initializeProject(root, 'p1');
  projectFs.initializeProject(root, 'p2');
  store.createProject({ project_id: 'p1', name: '项目一', chat_id: 'room-1' });
  store.createProject({ project_id: 'p2', name: '项目二', chat_id: 'room-2' });
  store.upsertMember('p1', { userid: 'alice', display_name: 'Alice' });
  store.upsertMember('p2', { userid: 'bob', display_name: 'Bob' });
  store.upsertUser({ userid: 'alice', name: '爱丽丝', note: '项目一负责人' });
  store.upsertUser({ userid: 'bob', name: '鲍勃', note: '项目二负责人' });
  const tools = createBlueBotTools({
    store,
    projects: { ...projectFs, projectsRoot: root },
    channel,
    projectsRoot: root,
    config: { adminUsers: ['root-admin'] },
  });
  const admin = { sessionKey: 'u:root-admin', userid: 'root-admin' };

  const forged = { sessionKey: 'u:bob', actor: 'root-admin', userid: 'root-admin' };
  assert.deepEqual((await tools.bluebot_project_list({}, forged)).projects.map((project) => project.project_id), ['p2']);
  const forgedWrite = await tools.bluebot_todo_upsert({ project_id: 'p1', title: '越权' }, forged);
  assert.equal(forgedWrite.ok, false);
  assert.match(forgedWrite.error, /权限不足/);
  const forgedSend = await tools.bluebot_wecom_send({ chat_id: 'room-1', content: '越权' }, forged);
  assert.equal(forgedSend.ok, false);

  const anonymous = await tools.bluebot_user_resolve({});
  assert.equal(anonymous.ok, false);
  const alice = { sessionKey: 'u:alice', userid: 'alice' };
  const aliceDirectory = await tools.bluebot_user_resolve({}, alice);
  assert.deepEqual(aliceDirectory.users.map((user) => user.userid), ['alice']);
  assert.equal(aliceDirectory.users[0].note, undefined);
  assert.equal((await tools.bluebot_user_resolve({ userid: 'bob' }, alice)).ok, false);
  const adminDirectory = await tools.bluebot_user_resolve({}, admin);
  assert.deepEqual(adminDirectory.users.map((user) => user.userid).sort(), ['alice', 'bob']);
  assert.equal(adminDirectory.users.find((user) => user.userid === 'alice').note, '项目一负责人');
});


test('bridge: saves an inbound attachment into the session workspace and tells the agent where it is', async (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-attach-')));
  const projectsRoot = path.join(root, 'projects');
  const workspacesRoot = path.join(root, 'workspaces');
  fs.mkdirSync(projectsRoot, { recursive: true });
  fs.mkdirSync(workspacesRoot, { recursive: true });
  const frame = (msgid) => ({
    headers: { req_id: `req-${msgid}` },
    cmd: 'aibot_msg_callback',
    body: { msgid, aibotid: 'bot-1', chattype: 'group', chatid: 'room-1', from: { userid: 'alice' }, msgtype: 'file', file: { url: 'https://example.invalid/f', aeskey: 'k', filename: 'shotlist.txt' } },
  });
  const contexts = [];
  const build = (channel, prompts) => {
    const ctx = setupBridge({
      channel,
      projectsRoot,
      agentHost: { async run(input) { prompts.push(input.message); return { text: 'ok' }; } },
      config: { projectsRoot, workspacesRoot, dshHome: root },
    });
    ctx.store.createProject({ project_id: 'p1', name: '项目一', chat_id: 'room-1' });
    contexts.push(ctx);
    return ctx;
  };
  t.after(() => {
    for (const ctx of contexts) { try { ctx.store.close(); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const channel = new FakeWeComChannel();
  channel.downloadAttachment = async (info, destDir) => {
    fs.mkdirSync(destDir, { recursive: true });
    const target = path.join(destDir, 'shotlist.txt');
    fs.writeFileSync(target, 'file-bytes', 'utf8');
    return { path: target, filename: 'shotlist.txt', size_bytes: 10, sha256: 'a'.repeat(64) };
  };
  const prompts = [];
  const ok = await build(channel, prompts).bridge.handleInboundFrame(frame('att-1'));
  assert.equal(ok.handled, true);
  assert.equal(fs.existsSync(path.join(projectsRoot, 'p1', 'inbox', 'shotlist.txt')), true);
  assert.match(prompts[0], /inbox\/shotlist\.txt/);
  assert.match(prompts[0], /bluebot_source_register/);
  assert.equal(contexts[0].store.listAuditLogs({ event: 'bridge.attachment_saved' }).length, 1);

  const failing = new FakeWeComChannel();
  failing.downloadAttachment = async () => { throw new Error('network down'); };
  const failedPrompts = [];
  const failed = await build(failing, failedPrompts).bridge.handleInboundFrame(frame('att-2'));
  assert.equal(failed.handled, true);
  assert.match(failedPrompts[0], /附件下载失败/);
  assert.equal(contexts[1].store.listAuditLogs({ event: 'bridge.attachment_failed' }).length, 1);
});

