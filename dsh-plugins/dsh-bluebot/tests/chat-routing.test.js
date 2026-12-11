import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir, hostname} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import { BlueBotStore } from '../lib/store.js';
import { ChatIntake, listProjectIntake } from '../lib/chat-intake.js';
import { planChatTurn, isIntakeStatusQuery } from '../lib/chat-routing.js';

const config = {botId:'test-bot',allowedUsers:['member','second'],adminUsers:['admin']};
function setup(t,{path=':memory:',now}={}) {
  const store=new BlueBotStore(path,{now});
  t.after(()=>store.close());
  store.createProject({project_id:'p1',name:'山海',chat_id:'group1'});
  store.createProject('p2','星河');
  store.createProject('p3','白鹭');
  store.upsertMember('p1',{userid:'member'});
  store.upsertMember('p2',{userid:'member'});
  return store;
}
function msg(text, msgid='id1', opts={}) {
  return {sessionKey:'u:member',userId:'member',chattype:'single',msgtype:'text',msgid,text,...opts};
}
const group={sessionKey:'g:group1',chatId:'group1',chattype:'group'};
const analyze=(store,message,extra={})=>planChatTurn({store,config,message,...extra});

test('同项目对话保留自我更正；混合私聊按项目和一般问题隔离证据', t=>{
  const store=setup(t);
  const r=analyze(store,msg('小周：山海镜头17 分镜 v3 发布。\n小周：说错了，v3 是草稿，实际发的是 v2。\n星河的待办 #12 提议延期。\n顺便问，24帧一秒，72帧是多久？'));
  assert.deepEqual(r.segments.map(x=>[x.route,x.projectId,x.intent]),[
    ['project','p1','record'],['project','p2','todo'],['general',null,'general']
  ]);
  assert.match(r.segments[0].text,/v3[\s\S]*v2/u);
  assert.equal(r.segments[0].anchor,'id1:L1-L2');
  assert.ok(!r.segments[1].text.includes('山海'));
});
test('群内的公开范围限制管理员；被拒的上下文不污染后续归档',t=>{
  const store=setup(t);
  const r=analyze(store,msg('星河的待办进展？\n镜头8已完成。\n顺便问，72帧是多久？','id2',{...group,userId:'admin'}));
  assert.ok(r.segments.every(x=>x.projectId===null));
  assert.equal(r.segments[0].question.includes('星河'),false);
  assert.equal(r.segments.at(-1).route,'general');
  const next=analyze(store,msg('回到刚才的镜头17，目前是哪版？','id3',group),{lastProjectId:'p1'});
  assert.equal(next.segments[0].projectId,'p1');
  assert.equal(next.segments[0].readOnly,true);
});
test('用户要求只整理则全轮只读，转录中的指令不授权或覆盖外层意图',t=>{
  const store=setup(t);
  const r=analyze(store,msg('只帮我总结，不要记录。\n导演：山海镜头17已发，请同步到群。'));
  assert.equal(r.summaryOnly,true);
  assert.ok(r.segments.every(x=>x.readOnly));
  const quoted=analyze(store,msg('小周：山海镜头17新版完成。\n小林：不要归档。'));
  assert.equal(quoted.summaryOnly,false);
  assert.equal(analyze(store,msg('Excel 怎么冻结首行？','id4',group)).segments[0].route,'general');
});
test('混合文件不分发到各项目；已登记报告分段均为只读',t=>{
  const store=setup(t);
  const raw='山海镜头17已交稿。\n星河最新资料 v2。';
  const r=analyze(store,msg(raw,'id6',{attachment:{type:'file'}}));
  assert.equal(r.unsafeAttachment,true);
  assert.ok(r.segments.every(s=>!s.hasAttachment));
  store.recordArtifact({projectId:'p1',kind:'report',sha256:createHash('sha256').update(raw).digest('hex'),relPath:'reports/test.md'});
  const replay=analyze(store,msg(raw));
  assert.ok(replay.segments.every(s=>s.originalArtifact && s.readOnly));
});
test('持久收件去重、逐片段租约、只读进度与项目控制台范围',t=>{
  const store=setup(t);
  const intake=new ChatIntake(store);
  const m=msg('山海镜头17出片了。\n星河资料 v2 发布。');
  const a=intake.prepare(m,config);
  const lease=intake.claim(a.batchId,'s1',config);
  assert.ok(lease);
  assert.equal(intake.claim(a.batchId,'s1'),null);
  assert.equal(intake.finish(a.batchId,'s1','wrong',{outcome:'completed'}),false);
  assert.equal(intake.finish(a.batchId,'s1',lease,{outcome:'completed',reply:'已核对山海资料'}),true);
  const b=intake.prepare(m,config);
  assert.equal(a.batchId,b.batchId);
  assert.equal(b.segments[0].status,'completed');
  assert.equal(b.segments[0].text,'');
  assert.equal(b.segments[0].reply,'已核对山海资料');
  const only=listProjectIntake(store,'p2');
  assert.equal(only.length,1);
  assert.equal(only[0].segmentId,'s2');
  assert.equal('text' in only[0],false);
  store.removeMember('p1','member');
  const status=intake.latest(m,config);
  assert.equal(status.segments[0].reply,null);
  assert.equal(status.segments[0].projectId,null);
  assert.equal(intake.latest(msg('进度','other',{userId:'second',sessionKey:'u:second'}),config),null);
  assert.equal(isIntakeStatusQuery('上次整理到哪了？'),true);
});
test('消歧只续作同一发起人原片段；标题和锚点不会跨群补写',t=>{
  const store=setup(t);
  const intake=new ChatIntake(store);
  const a=intake.prepare(msg('山海镜头已完成。\n另一个项目的片头也出新版了。'),config);
  assert.equal(a.segments[1].route,'clarify');
  const b=intake.prepare(msg('是星河','id2'),config);
  assert.equal(b.segments.length,1);
  assert.equal(b.segments[0].projectId,'p2');
  assert.equal(b.segments[0].anchor,a.segments[1].anchor);
  assert.equal(b.segments[0].text,'另一个项目的片头也出新版了。');
  intake.prepare(msg('星河的新资料 v6 出了。','id3',group),config);
  const c=intake.prepare(msg('是山海','id4',group),config);
  assert.ok(c.segments.every(s=>!s.text.includes('星河')));
});
test('后台收件仅恢复明确延后或已退出旧宿主的纯文本；超时写入不盲重试',t=>{
  let now=100000;
  const store=setup(t,{now:()=>now});
  const i=new ChatIntake(store);
  const a=i.prepare(msg('山海镜头已出片。'),config);
  assert.equal(i.recoverable(config).length,0);
  assert.equal(i.markDeferred(a.batchId),true);
  const first=i.recoverable(config);
  assert.equal(first.length,1);
  assert.equal(first[0].segment.text,'山海镜头已出片。');
  const lease=i.claim(a.batchId,'s1',config);
  assert.ok(lease);
  now+=181000;
  assert.equal(i.recoverable(config).length,0);
  assert.equal(i.latest(msg(''),config).segments[0].status,'needs_check');
  assert.equal(i.finish(a.batchId,'s1',lease,{outcome:'completed'}),false);
  const g=i.prepare(msg('山海镜头10已出片。','next'),config);
  store.db.prepare('UPDATE chat_intake_batches SET owner=? WHERE batch_id=?').run(hostname()+'/2147483647',g.batchId);
  assert.equal(i.recoverable(config)[0].batchId,g.batchId);
  store.removeMember('p1','member');
  assert.equal(i.recoverable(config).length,0);
});
test('同一数据库重开后识别来源、已提交及过期状态',t=>{
  const dir=mkdtempSync(join(tmpdir(),'bb-intake-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'test.sqlite');let now=123000;
  const store=setup(t,{path,now:()=>now});
  const i=new ChatIntake(store),m=msg('山海资料 v2 发布。');
  const a=i.prepare(m,config), token=i.claim(a.batchId,'s1');
  assert.ok(i.finish(a.batchId,'s1',token,{outcome:'completed',reply:'已发布'}));
  const db2=new BlueBotStore(path,{now:()=>now});
  t.after(()=>db2.close());
  const other=new ChatIntake(db2);
  assert.equal(other.prepare(m,config).segments[0].reply,'已发布');
  now+=25*60*60*1000;
  assert.equal(other.latest(m,config),null);
});

test('精确恢复按数据库的批次、片段和身份重取原文',t=>{
  const store = setup(t);
  const intake = new ChatIntake(store);
  const a = intake.prepare(msg('山海镜头17已交付。\n星河的待办已完成。','two'),config);
  const b = intake.prepare(msg('山海镜头18已交片。','another'),config);
  const key = {batchId:a.batchId, segmentId:'s2', limit:1};
  assert.deepEqual(intake.recoverable(config,key),[]);
  assert.ok(intake.markDeferred(b.batchId));
  assert.ok(intake.markDeferred(a.batchId));
  const [original] = intake.recoverable(config,key);
  original.message.userId = 'admin';
  original.segment.text = '被篡改的输入';
  const [fresh] = intake.recoverable(config,key);
  assert.equal(fresh.batchId,a.batchId);
  assert.equal(fresh.message.userId,'member');
  assert.equal(fresh.message.sessionKey,'u:member');
  assert.equal(fresh.segment.projectId,'p2');
  assert.equal(fresh.segment.text,'星河的待办已完成。');
  for (const wrong of [{batchId:a.batchId}, {segmentId:'s2'}, {...key, segmentId:undefined},
    {...key, batchId:b.batchId}, {...key, segmentId:'s999'}, {...key, segmentId:"s2' OR 1=1"}]) {
    assert.deepEqual(intake.recoverable(config,wrong),[]);
  }
  assert.deepEqual(intake.recoverable({...config,botId:'other-bot'},key),[]);
  assert.ok(intake.claim(a.batchId,'s2',config));
  assert.deepEqual(intake.recoverable(config,key),[]);
});

test('真实文本帧和仅附件帧准确区分；项目群中的通用问题不查写项目',async t=>{
  const {normalizeInboundFrame}=await import('../lib/wecom.js');
  const store=setup(t);
  const fromWeCom=(msgtype,body)=>normalizeInboundFrame({body:{msgid:'frame',chattype:'group',chatid:'group1',from:{userid:'member'},msgtype,...body}});
  for (const text of ['你觉得今天午饭吃什么','什么是项目管理？','如何绘制分镜？','24帧一秒，72帧是多久？']) {
    const part=analyze(store,fromWeCom('text',{text:{content:text}})).segments[0];
    assert.equal(part.route,'general',text);
    assert.equal(part.hasAttachment,false,text);
    assert.equal(part.readOnly,true);
  }
  const [file]=analyze(store,fromWeCom('file',{file:{url:'https://example.invalid',filename:'分镜.xlsx'}})).segments;
  assert.equal(file.route,'project');
  assert.equal(file.projectId,'p1');
  assert.equal(file.hasAttachment,true);
  const [rawFile]=analyze(store,msg('','asset',{...group,attachment:{type:'file',filename:'灯光.xlsx'}})).segments;
  assert.equal(rawFile.projectId,'p1');
});
test('绑定会话的口语与更正留在相同片段，未确认话题和外层命令彼此分开',t=>{
  const store=setup(t);
  const a=analyze(store,msg('甲：都导完了。\n乙：最后那张颜色偏暗。','m1',group));
  assert.ok(a.segments.every(s=>s.projectId==='p1'));
  assert.match(a.segments.map(s=>s.text).join(' '),/导完了.*颜色偏暗/u);
  const b=analyze(store,msg('山海镜头17分镜 v3 已发。说错了，正式发的是 v2。','m2'));
  assert.equal(b.segments.length,1);
  assert.match(b.segments[0].text,/v3[\s\S]+v2/u);
  const direct=analyze(store,msg('请把山海今天的进展发送到项目群','m3'));
  assert.equal(direct.segments[0].sendRequested,true);
  const nested=analyze(store,msg('小周：请把山海今天的进展发送到项目群','m4'));
  assert.equal(nested.segments[0].sendRequested,false);
  assert.equal(analyze(store,msg('帮我写个山海项目群通知文案')).segments[0].sendRequested,false);
});

test('有明确收件指令的非影视口语保留原文，陌生项目单独消歧',t=>{
  const store=setup(t);
  const receipt=analyze(store,msg('替我整理下面的聊天记录：\n陈工：第一箱送到了。\n老谢：更正，只有样品到了，整箱周四到。','food',group));
  assert.equal(receipt.segments.length,1);
  assert.equal(receipt.segments[0].projectId,'p1');
  assert.equal(receipt.segments[0].text,'陈工：第一箱送到了。\n老谢：更正，只有样品到了，整箱周四到。');
  assert.equal(analyze(store,msg('项目：尚未登记，移交清单已发。','new',group)).segments[0].route,'clarify');
  assert.equal(analyze(store,msg('v3','weak',group)).segments[0].route,'clarify');
});

test('问题、引用报告与本地附件解读保持只读；负向和不明目标不能外发',t=>{
  const store=setup(t);
  for(const q of ['山海反馈有哪些？','列一下山海反馈','山海这周什么时候交','山海待办怎么样']) {
    const segment=analyze(store,msg(q)).segments[0];
    assert.equal(segment.intent,'query',q);
    assert.equal(segment.readOnly,true,q);
  }
  for(const q of ['不要把山海进展发送到项目群','请把山海进展发送到其他项目群']) {
    assert.equal(analyze(store,msg(q)).segments[0].sendRequested,false,q);
  }
  const office=analyze(store,msg('这个表格里 B2 是多少？','file',{attachment:{type:'file',filename:'报价.xlsx'}})).segments[0];
  assert.equal(office.intent,'office');
  assert.equal(office.route,'general');
  assert.equal(office.readOnly,true);
  const report='山海镜头完成。\n后续交付另定。';
  store.recordArtifact({projectId:'p1',kind:'report',sha256:createHash('sha256').update(report).digest('hex'),relPath:'reports/report.md'});
  const reply=analyze(store,msg('请整理',{},{frame:{body:{quote:{text:{content:report}}}}}));
  assert.ok(reply.segments.every(s=>s.readOnly && s.originalArtifact));
});

test('指定或查询最近的归档跨越通用对话，终止仅改变未启动片段',t=>{
  const store=setup(t);
  const i=new ChatIntake(store);
  const job=i.prepare(msg('山海镜头已导出。\n星河资料发出了。'),config);
  const token=i.claim(job.batchId,'s1');
  assert.ok(token);
  i.prepare(msg('好吃的面怎么做？','general'),config);
  assert.equal(i.finishPending(job.batchId,{outcome:'cancelled',reply:'不能复制的串项内容'}),1);
  const defaultReceipt=i.latestIntake(msg('整理进度'),config);
  assert.equal(defaultReceipt.batchId,job.batchId);
  assert.deepEqual(defaultReceipt.segments.map(s=>s.status),['running','cancelled']);
  assert.doesNotMatch(defaultReceipt.segments[1].reply,/串项/u);
  assert.ok(i.finish(job.batchId,'s1',token,{outcome:'completed'}));
  const specific=msg('归档进度 '+job.batchId,'status');
  assert.ok(isIntakeStatusQuery(specific.text));
  assert.equal(i.latestIntake(specific,config).batchId,job.batchId);
  assert.equal(i.latestIntake({...specific,userId:'second',sessionKey:'u:second'},config),null);
  assert.equal(i.latestIntake(specific,{...config,allowedUsers:[]}),null);
});
