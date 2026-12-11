import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { BlueBotStore } from '../lib/store.js';
import { DEFAULT_RULES } from '../lib/rules.js';
import { createPatrolController } from '../lib/patrol.js';

test('upgrades existing schedules, attests only delivered skill bytes, and skips a completed native window', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-schedule-skill-'));
  const dshHome = path.join(root, 'host');
  fs.mkdirSync(path.join(root, 'p1'));
  const folder = path.join(dshHome, 'skills', 'schedule-checkin');
  fs.mkdirSync(folder, {recursive: true});
  const setBody = (body) => fs.writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: schedule-checkin\n---\n' + body);
  setBody('本轮巡查须完成实际查询');
  const store = new BlueBotStore(':memory:');
  store.createProject({project_id:'p1',name:'P1'});
  store.saveRules('p1', DEFAULT_RULES);
  const events = [];
  const items = [];
  const edits = [];
  const schedule = {
    list: () => ({items,total:items.length}),
    create(request) {
      const timing = request.timing.daily ?? request.timing.weekly;
      const task = { id: String(items.length + 1), title: request.title, target: request.target, prompt: request.prompt,
        kind: request.timing.kind, time: timing.time, timeZone: timing.time_zone, weekdays: timing.weekdays };
      items.push(task);
      return task;
    },
    edit({id,action,patch}) {
      assert.equal(action, 'update');
      edits.push(id);
      Object.assign(items.find(task => task.id === id),patch);
      return {ok:true};
    },
  };
  const controller = createPatrolController({store,config:{dshHome,projectsRoot:root},projects:{},
    bridge:{sessionScopes:new Map(),prepareAgent(){}}, agents:{get:() => ({})}, schedule,
    logger:{info:(name,fields) => events.push([name,fields])}});
  t.after(async () => { await controller.stop(); store.close(); fs.rmSync(root,{force:true,recursive:true}); });
  await Promise.all([controller.ensureProject('p1'), controller.ensureProject('p1')]);
  assert.equal(items.length, 2);
  const id = controller.sessionIdFor('p1','daily');
  assert.ok(items[0].prompt.includes('本轮巡查须完成实际查询'));
  const stale = items[0].prompt;
  setBody('新正文，须包含证据');
  await controller.ensureProject('p1');
  assert.deepEqual(edits,['1','2']);
  await controller.ensureProject('p1');
  assert.deepEqual(edits,['1','2']);
  const unmatched = controller.beginTurn(id,stale);
  assert.throws(() => unmatched.skillRun.beforeTool('bluebot_project_review',{ project_id:'p1' }), /本轮任务范围/);
  assert.ok(!events.some(([name]) => name === 'skill.loaded'));
  controller.endTurn(id);
  const matched = controller.beginTurn(id,items[0].prompt);
  assert.ok(matched.skillRun.beforeTool('bluebot_project_review',{ project_id:'p1' }));
  assert.equal(events.filter(([name]) => name === 'skill.loaded').length,1);
  assert.equal(store.listAuditLogs({event: 'skill.loaded'})[0].trace_id, matched.patrol.runId);
  store.finishPatrolRun(matched.patrol.runId,{status:'succeeded'});
  controller.endTurn(id);
  const count = events.length;
  assert.equal(controller.beginTurn(id,items[0].prompt).skillRun,null);
  assert.equal(events.length,count);
});
