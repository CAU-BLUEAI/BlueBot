import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSkillRun } from '../lib/skill-runtime.js';
import { createBlueBotToolDefinitions } from '../lib/tools.js';
import { BlueBotStore } from '../lib/store.js';
import { DEFAULT_RULES } from '../lib/rules.js';
import * as projects from '../lib/projects.js';

const skillsRoot = fileURLToPath(new URL('../../../profile/skills/', import.meta.url));
const segment = { id: 'a1', projectId: 'A', route: 'project', intent: 'record', text: '分镜v2已交付' };

function harness(t, overrides = {}, deps = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-skills-'));
  const store = new BlueBotStore(':memory:');
  for (const id of ['A', 'B']) {
    projects.initializeProject(root, id);
    store.createProject({ project_id: id, name: '项目' + id, chat_id: 'group' + id });
    store.upsertMember(id, { userid: 'member' });
    store.saveRules(id, DEFAULT_RULES, { createdBy: 'test' });
  }
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const events = [];
  const run = createSkillRun({ skillsRoot, traceId: 'trace', emit: (name, fields) => events.push({ name, ...fields }),
    segment: { ...segment, ...overrides } });
  let active = true;
  const turn = {
    sessionKey: 'u:member', projectId: 'A', skillRun: run, anchor: 'msg:1-2', cwd: root,
    assertActive() { if (!active) throw new Error('本轮已经结束'); },
  };
  const tools = new Map(createBlueBotToolDefinitions({ store, projects, projectsRoot: root, channel: {},
    config: {}, ...deps, requireLiveTurn: true, getSessionTurn: (id) => id === 'scoped-session' ? turn : null,
  }).map((tool) => [tool.name, tool]));
  return { run, store, events, root, stop: () => { active = false; }, turn,
    call: (name, args, context = {}) => tools.get('bluebot_' + name).handler(args,
      { agent: { session: { id: 'scoped-session' } }, ...context }),
  };
}

test('hash identifies the actual injected body and only a completed dispatch records loading', (t) => {
  const { run, events } = harness(t);
  assert.equal(events.some((e) => e.name === 'skill.loaded'), false);
  const bytes = fs.readFileSync(path.join(skillsRoot, 'project-record', 'SKILL.md'));
  assert.ok(run.instructions.includes(bytes.toString('utf8')));
  assert.deepEqual(run.missing, []);
  assert.throws(() => run.beforeTool('bluebot_project_resolve', {}), /本轮任务/);
  run.markLoaded(); run.markLoaded();
  const loads = events.filter((e) => e.name === 'skill.loaded');
  assert.equal(loads.length, 1);
  assert.equal(loads[0].body_sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(loads[0].scope, 'project:A');
  assert.equal(run.verifyReply('资料已经存好了').verified, false);
});

test('receipt uses only actual scoped source and backend outcomes including partial results', async (t) => {
  const h = harness(t);
  h.run.markLoaded();
  const wrong = await h.call('source_register', { project_id: 'B', kind: 'text', text: segment.text });
  assert.equal(wrong.ok, false);
  const invented = await h.call('source_register', { project_id: 'A', kind: 'text', text: '另一段伪造原话' });
  assert.equal(invented.ok, false);
  const source = await h.call('source_register', { project_id: 'A', kind: 'text', text: segment.text, anchor: '伪造出处' });
  assert.equal(source.source.anchor, 'msg:1-2');
  assert.equal(h.run.verifyReply('写好了').verified, false);
  const candidates = [{ kind: 'material_version', material: '分镜', version: 'v2' },
    { kind: 'field', object: 'project:A', field: 'status', value: '交付' }];
  await h.call('fact_commit', { project_id: 'A', source_id: source.source.source_id, candidates });
  const verdict = h.run.verifyReply('另一个项目也已经完成了');
  assert.equal(verdict.verified, true);
  assert.match(verdict.text, /分镜 v2：已登记/u);
  assert.match(verdict.text, /待裁决，原值保留/u);
  assert.doesNotMatch(verdict.text, /另一个项目/u);
  const observed = h.events.filter((e) => e.name === 'skill.tool.result' && e.ok);
  assert.equal(observed.length, 2);
  assert.ok(observed.every((e) => h.events.some((c) => c.name === 'skill.tool.call' && c.call_id === e.call_id)));
  assert.deepEqual(observed.at(-1).outcomes, ['published', 'needs_adjudication']);
});

test('project automation switch, group scope, read-only route and cancelled scope reject writes', async (t) => {
  const h = harness(t);
  h.store.saveRules('A', { ...DEFAULT_RULES, automation: { auto_commit: false, publish_overview: true } });
  h.run.markLoaded();
  const input = { project_id: 'A', kind: 'text', text: segment.text };
  assert.match((await h.call('source_register', input)).error, /暂停自动归档/u);
  assert.match(h.run.verifyReply('已记入').text, /暂停自动归档/u);
  h.turn.sessionKey = 'g:groupB';
  assert.equal((await h.call('project_resolve', { project_id: 'A' })).ok, false);
  const readonly = harness(t, { readOnly: true });
  readonly.run.markLoaded();
  assert.match((await readonly.call('source_register', input)).error, /仅整理或查询/u);
  h.stop();
  assert.equal((await h.call('project_review', { project_id: 'A' })).ok, false);
  assert.equal(h.store.listSources('A').length, 0);
  assert.equal((await h.call('project_review', { project_id: 'A' }, { agent: { session: { id: 'fake' } }, sessionKey: 'u:member' })).ok, false);
});

test('ordinary answers and local drafts can finish without business writes; attachment claims need read evidence', (t) => {
  const general = harness(t, { route: 'general', intent: 'general', projectId: null }).run;
  assert.deepEqual(general.names, []);
  assert.equal(general.verifyReply('3 秒').verified, true);
  assert.throws(() => general.beforeTool('bluebot_project_review', {}));
  const notify = harness(t, { intent: 'notify' }).run;
  notify.markLoaded();
  assert.match(notify.verifyReply('已发送到美术群。发布版本 v2').text, /尚未外发/u);
  const office = harness(t, { route: 'general', intent: 'office', projectId: null, hasAttachment: true }).run;
  office.markLoaded();
  assert.ok(office.instructions.includes('skill({name:"office"})'));
  assert.equal(office.verifyReply('表格中是 42').verified, false);
  office.observeRead({ name: 'read', callId: 'real-read', ok: true });
  assert.equal(office.verifyReply('B2 为 42').verified, true);
});

test('missing, malformed and symlinked skill files are never reported loaded', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-skill-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = () => createSkillRun({ skillsRoot: dir, segment, traceId: 'trace' });
  assert.deepEqual(run().missing, ['project-record']);
  fs.mkdirSync(path.join(dir, 'project-record'));
  const file = path.join(dir, 'project-record', 'SKILL.md');
  fs.writeFileSync(file, '---\nname: other\n---\nnew');
  assert.deepEqual(run().missing, ['project-record']);
  if (process.platform !== 'win32') {
    fs.unlinkSync(file);
    fs.symlinkSync(path.join(skillsRoot, 'project-record/SKILL.md'), file);
    assert.deepEqual(run().missing, ['project-record']);
  }
});

test('routed file evidence must match an actual inbound file and a content read', async (t) => {
  const h = harness(t, { hasAttachment: true });
  h.run.markLoaded();
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-incoming-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const received = path.join(staging, 'v2.txt');
  fs.writeFileSync(received, '分镜 v2 已完成');
  h.turn.attachmentPaths = [fs.realpathSync(received)];
  const register = (file_path) => h.call('source_register', { project_id: 'A', kind: 'file', file_path });
  assert.equal((await register(path.join(h.root, 'A', 'progress.md'))).ok, false);
  const source = await register(received);
  assert.equal(source.kind, 'file');
  const archived = await h.call('archive_material', { project_id: 'A', source_path: received });
  assert.equal(archived.archive_rel_path, source.source.archive_rel_path);
  assert.equal(archived.size_bytes, fs.statSync(received).size);
  assert.match(h.run.verifyReply('读到蓝色镜头').text, /附件已归档。附件内容尚未核实/u);
  const commit = () => h.call('fact_commit', { project_id: 'A', source_id: source.source.source_id,
    candidates: [{ kind: 'material_version', material: '分镜', version: 'v2' }] });
  assert.equal((await commit()).ok, false);
  h.run.observeRead({ name: 'read', ok: true, callId: 'file-read' });
  assert.deepEqual((await commit()).results.map((r) => r.outcome), ['published']);
});

test('interactive patrol uses a read; automatic review must save a report after the snapshot', async (t) => {
  const ask = harness(t, { intent: 'patrol', readOnly: true });
  ask.run.markLoaded();
  assert.equal(ask.run.verifyReply('刚查了').verified, false);
  await ask.call('project_review', { project_id: 'A' });
  assert.equal(ask.run.verifyReply('还没有新版本').verified, true);
  const patrol = harness(t, { intent: 'patrol', readOnly: false });
  patrol.run.markLoaded();
  assert.throws(() => patrol.run.beforeTool('bluebot_report_save', { project_id: 'A' }), /先完成/u);
  assert.equal(patrol.run.verifyReply('已保存').verified, false);
  assert.throws(() => ask.run.beforeTool('bluebot_report_save', { project_id: 'A' }), /仅整理或查询/u);
});

test('sending requires a direct request and the bound main group; a second request never resends', async (t) => {
  let sent = 0;
  const deps = { config: { outboundSendEnabled: true, adminUsers: ['member'] },
    channel: { async sendMessage() { sent++; return { ok: true }; } } };
  const call = (h, args) => h.call('wecom_send', { project_id: 'A', content: '更新', ...args });
  const draft = harness(t, { intent: 'notify' }, deps);
  draft.run.markLoaded();
  assert.equal((await call(draft)).ok, false);
  assert.equal(sent, 0);
  const wrong = harness(t, { intent: 'notify', sendRequested: true }, deps);
  wrong.run.markLoaded();
  assert.equal((await call(wrong, { chat_id: 'groupB' })).ok, false);
  assert.equal(wrong.run.verifyReply('已发送').verified, false);
  const uncertain = harness(t, { intent: 'notify', sendRequested: true }, { ...deps, channel: { async sendMessage() {} } });
  uncertain.run.markLoaded();
  assert.equal((await call(uncertain)).ok, false);
  assert.match(uncertain.run.verifyReply('已发送').text, /发送状态待核对/u);
  const direct = harness(t, { intent: 'notify', sendRequested: true }, deps);
  direct.run.markLoaded();
  assert.equal((await call(direct)).ok, true);
  assert.equal((await call(direct)).ok, false);
  assert.equal(sent, 1);
  assert.equal(direct.run.verifyReply('已通知每个人').text, '已向本项目主群发送文字通知。');
  assert.ok(direct.events.some((e) => e.name === 'skill.tool.result' && e.ok === false));
  assert.ok(direct.events.filter((e) => e.name === 'skill.tool.result').every((e) =>
    direct.events.some((c) => c.name === 'skill.tool.call' && e.call_id === c.call_id)));
});

test('private preferences and read-only summaries cannot claim an unconfirmed state change', (t) => {
  const h = harness(t, { projectId: null, route: 'general', intent: 'general', readOnly: true });
  assert.equal(h.run.verifyReply('好的，我已经记住你的偏好。').verified, false);
  assert.equal(h.run.verifyReply('在 Excel 中可以用“已归档”标记状态。').verified, true);
  const draft = harness(t, { intent: 'notify', text: '根据项目最新进展写个通知' });
  draft.run.markLoaded();
  assert.equal(draft.run.verifyReply('v3 已发布').verified, false);
});

test('tool audit retains call counts and scope without retaining quoted text or candidate values', async (t) => {
  const h = harness(t, { text: '样例台账内容 582p' });
  h.run.markLoaded();
  const source = await h.call('source_register', { project_id: 'A', kind: 'text', text: h.run.segment.text });
  assert.ok(source.source.source_id);
  await h.call('fact_commit', { project_id: 'A', source_id: source.source.source_id, candidates: [
    { kind: 'observation', ledger: 'progress', summary: '样例台账内容 582p', detail: '测试细节 712t', anchor: '伪造地址' },
  ] });
  const persisted = h.store.listAuditLogs({ event: 'tool.call' });
  assert.equal(persisted.length, 2);
  assert.doesNotMatch(JSON.stringify(persisted), /582p|712t|伪造地址/u);
  assert.ok(persisted.some(row => JSON.parse(row.details_json).candidate_count === 1));
  assert.ok(persisted.every(row => JSON.parse(row.details_json).segment_id === 'a1'));
  assert.equal(h.store.listFacts('A')[0].value.anchor, 'msg:1-2');
});
