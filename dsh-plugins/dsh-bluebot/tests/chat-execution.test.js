import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {BlueBotBridge} from '../lib/bridge.js';
import {BlueBotStore} from '../lib/store.js';
import {createBlueBotToolDefinitions} from '../lib/tools.js';
import {DEFAULT_RULES} from '../lib/rules.js';
import * as projects from '../lib/projects.js';
import {TurnBudget} from '../lib/turn-budget.js';

function fixture(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-route-'));
  const store = new BlueBotStore(':memory:');
  const streams = [];
  const calls = [];
  const listeners = new Map();
  const ctx = {
    on(name, fn) {
      const callbacks = listeners.get(name) ?? [];
      callbacks.push(fn);
      listeners.set(name, callbacks);
      return () => { const i = callbacks.indexOf(fn); if (i >= 0) callbacks.splice(i, 1); };
    },
    get() {},
    emit(name, ...args) { for (const fn of [...(listeners.get(name) ?? [])]) fn(...args); },
  };
  const channel = {
    setHandlers() {},
    async replyStream(frame, id, content, final) { streams.push({id, content, final, frame}); return {ok: true}; },
  };
  const settings = {allowedUsers: ['alice'], projectsRoot: root, workspacesRoot: path.join(root,'work'),
    dshHome: fileURLToPath(new URL('../../../profile/', import.meta.url)), permissionPreset:'workspace-write', ...config};
  const agents = new Map();
  let cancellations = 0;
  let handler = () => '直接答复';
  const agentHost = {ctx, agents: {
    get(id) { return agents.get(id); },
    async create({sessionId, meta}) {
      const session = {id: sessionId, header:meta, overrides:{}, append(type,data){this.overrides[type] = data;}};
      const agent = {id:sessionId,session,ctx,inbox:{append(){}},cancel() { cancellations++; },
        followup(message) {
          calls.push({id:sessionId, message:message.content[0].text});
          this.running = Promise.resolve().then(async () => {
            const text = await handler(agent, message.content[0].text);
            ctx.emit('session/event', session, {type:'assistant/message',data:{message:{content:[{type:'text',text}]}}});
          });
        },
        whenIdle() { return this.running; },
      };
      agents.set(sessionId, agent);
      return {agent,dispose: async () => agents.delete(sessionId)};
    },
  }};
  ctx.get = (name) => name === 'sandboxPolicy' ? { defaultMode:'workspace-write',overrideOf:(s) => s.overrides['sandbox/mode']?.mode }
    : name === 'approval' ? {config:{policy:'ask'},overrideOf:(s) => s.overrides['approval/policy']?.policy} : undefined;
  let wakeups = 0;
  const bridge = new BlueBotBridge({store,config:settings,projects,channel,agentHost,ctx,onWorkDeferred:()=>{wakeups++;}});
  const tools = new Map(createBlueBotToolDefinitions({store,projects,projectsRoot:root,channel,config:settings,requireLiveTurn:true,
    getSessionTurn:(id)=>bridge.getSessionTurn(id),getSessionActor:(id)=>bridge.getSessionActor(id),
  }).map((tool) => [tool.name, tool]));
  store.createProject({project_id:'A', name:'测试项目', chat_id:'room'});
  store.upsertMember('A',{userid:'alice'});
  store.saveRules('A',DEFAULT_RULES,{createdBy:'test'});
  const call = (agent, name, args) => tools.get('bluebot_' + name).handler(args,{agent});
  async function receive(text, id, {group=true, ...extra}={}) {
    const frame={headers:{req_id:id}, body:{msgid:id}};
    return bridge.handleInboundFrame({frame,msgid:id,userId:'alice',chatId:group?'room':null,
      sessionKey:group?'g:room':'u:alice',chattype:group?'group':'single',text,content:text,...extra});
  }
  t.after(async () => {await bridge.close();store.close();fs.rmSync(root,{recursive:true,force:true});});
  return {bridge,store,streams,calls,ctx,call,receive,settings,root,run(fn){handler=fn;},get cancellations(){return cancellations;},get wakeups(){return wakeups;}};
}

test('normal DSH ingress pins the exact skill, uses tool receipts and isolates topic changes', async (t) => {
  const h = fixture(t);
  h.run(async (agent, prompt) => {
    const turn=h.bridge.getSessionTurn(agent.id);
    if (turn.route === 'general') {
      assert.doesNotMatch(prompt, /分镜|project-record/u);
      const denied=await h.call(agent,'project_list',{});
      assert.equal(denied.ok,false);
      return '一秒是 24 帧。';
    }
    assert.match(prompt,/BlueBot 本轮宿主装载的 Skill：project-record/u);
    const step = () => h.ctx.emit('session/event',agent.session,{type:'step/start'});
    step();
    await h.call(agent,'project_review',{project_id:'A'});
    step();
    const source=await h.call(agent,'source_register',{project_id:'A',kind:'text',text:'分镜v2已交付'});
    assert.ok(source.source?.source_id,JSON.stringify(source));
    step();
    await h.call(agent,'fact_commit',{project_id:'A',source_id:source.source.source_id,
      candidates:[{kind:'material_version',material:'分镜',version:'v2'}]});
    step();
    return '我声称另一个项目也完成了。';
  });
  const first=await h.receive('分镜v2已交付','record1');
  assert.equal(first.outcome,'completed');
  assert.match(h.streams.at(-1).content,/分镜 v2：已登记/u);
  assert.doesNotMatch(h.streams.at(-1).content,/另一个项目/u);
  assert.equal((await h.receive('分镜v2已交付','record1')).duplicate,true);
  assert.equal((await h.receive('你好','gen1')).outcome,'completed');
  assert.notEqual(h.calls[0].id,h.calls[1].id);
  assert.equal(h.bridge.getSessionTurn(h.calls[0].id),null);
  assert.equal(h.streams.filter(s=>s.final).length,2);
  for(const name of ['skill.selected','skill.loaded','skill.tool.call','skill.tool.result']){
    assert.ok(h.store.listAuditLogs({event:name}).some(row=>row.event===name), name);
  }
});

test('watchdog revokes a stalled native turn, ignores late output, releases the slot and preserves one final frame',async(t)=>{
  const h=fixture(t,{turnIdleMs:75,turnBudgetMs:800,maxConcurrency:1});
  let release;
  let saved;
  h.run(async agent=>{
    saved=h.bridge.getSessionTurn(agent.id);
    h.ctx.emit('agent/assistant-stream',{agent,frame:{chunk:{type:'reasoning-delta',text:'internal'}}});
    return new Promise(resolve=>{release=resolve;});
  });
  const result=await h.receive('分镜v2已交付','hung');
  assert.equal(result.outcome,'failed');
  assert.equal(h.bridge.activeCount,0);
  assert.equal(h.cancellations,1);
  assert.throws(()=>saved.assertActive());
  assert.equal(h.bridge.getSessionTurn(h.calls[0].id),null);
  release('迟到的完成声明');
  h.run(()=> '现在可以继续对话');
  assert.equal((await h.receive('你好','next')).outcome,'completed');
  assert.equal(h.streams.filter(s=>s.frame.headers.req_id==='hung'&&s.final).length,1);
  assert.ok(h.streams.every(s=>!/internal|迟到的完成声明/u.test(s.content)));
});

test('cancel also stops a request while its host has no final output',async(t)=>{
  const h=fixture(t,{turnIdleMs:900,turnBudgetMs:1400});
  let start;
  const started=new Promise(resolve=>{start=resolve;});
  h.run(()=>{start();return new Promise(()=>{});});
  const pending=h.receive('你好','wait');
  await started;
  const stop=await h.receive('/stop','stop');
  assert.equal(stop.cancelled,1);
  const result=await pending;
  assert.equal(result.outcome,'cancelled');
  assert.equal(h.bridge.activeCount,0);
  assert.equal(h.streams.filter(s=>s.final&&s.frame.headers.req_id==='wait').length,1);
});

test('pre-staged text is processed once by the worker without a second transport reply',async(t)=>{
  const h=fixture(t);
  h.run(()=> '模型自行声称已归档');
  const result=await h.receive('分镜v2已交付，'+'附注'.repeat(3100),'queued');
  assert.equal(result.outcome,'background');
  assert.equal(h.calls.length,0);
  assert.ok(h.wakeups);
  const [item]=h.bridge.chatIntake.recoverable(h.settings);
  assert.ok(item);
  const sent=h.streams.length;
  assert.equal(await h.bridge.processDeferred(item),true);
  assert.equal(await h.bridge.processDeferred(item),false);
  assert.equal(h.streams.length,sent);
  const latest=h.bridge.chatIntake.latest(item.message,h.settings).segments[0];
  assert.equal(latest.status,'failed');
  assert.doesNotMatch(latest.reply,/自行声称/u);
  assert.match(latest.reply,/未完成/u);
});

test('multiple incoming attachments require separate submissions',async(t)=>{
  const h=fixture(t);
  await h.receive('帮我归档','files',{attachments:[{},{}]});
  assert.equal(h.calls.length,0);
  assert.match(h.streams.at(-1).content,/逐份/u);
});

test('repeated tool results and alternating calls stop independently of elapsed time',()=>{
  for (const values of [['a','a','a'],['a','b','a','b','a']]) {
    const b=new TurnBudget('record');
    try {
      for(const [i,value] of values.slice(0,-1).entries()){
        b.beforeTool('test',{key:value},String(i));
        b.result(String(i),{ok:true,value});
      }
      assert.throws(()=>b.beforeTool('test',{key:values.at(-1)},'last'),/repeat/);
    } finally {b.clear();}
  }
  const b=new TurnBudget('query');
  try {for(let i=0;i<4;i++) b.modelStep();assert.throws(()=>b.modelStep(),/model_budget/);}finally{b.clear();}
});

test('same chat can answer a general question while project work is active', async (t) => {
  const h = fixture(t, { maxConcurrency: 2, turnIdleMs: 3000 });
  let started, release;
  const entered = new Promise(resolve => { started = resolve; });
  h.run(async agent => {
    if (h.bridge.getSessionTurn(agent.id).route === 'project') {
      started();
      await new Promise(resolve => { release = resolve; });
      return '未经工具核验的归档';
    }
    return '可以换个话题。';
  });
  const writing = h.receive('分镜v2已交付', 'write');
  await entered;
  const general = await h.receive('你好', 'talk');
  assert.equal(general.outcome, 'completed');
  assert.equal(h.streams.filter(frame => frame.final && frame.frame.headers.req_id === 'write').length, 0);
  release();
  const { batchId } = await writing;
  await h.receive('你好', 'more');
  await h.receive('整理进度 ' + batchId, 'lookup');
  assert.match(h.streams.at(-1).content, /归档未完成/u);
  await h.receive('整理进度', 'latest');
  assert.match(h.streams.at(-1).content, /归档未完成/u);
});

test('only a successful native read with the exact attachment handle counts as Office evidence', (t) => {
  const h = fixture(t);
  const seen = [];
  const budget = new TurnBudget('query');
  t.after(() => budget.clear());
  const scope = { budget, readCalls: new Map([['one','office_render'], ['two','office_render']]),
    skillRun: { observeRead: (value) => seen.push(value) } };
  h.bridge._observeScopeEvent(scope, { type: 'tool/result', data: { message: { toolCallId: 'one',
    content: [{type: 'text', text: 'render process started'}] } } });
  h.bridge._observeScopeEvent(scope, { type: 'tool/ptc-dispatch', data: { subCallId: 'two', isError: false,
    content: [{ type: 'image', attachment: { attachmentId: 'image-id', mediaType: 'image/png', bytes: 144 } }] } });
  assert.deepEqual(seen.map(result => result.ok), [false, true]);
});
