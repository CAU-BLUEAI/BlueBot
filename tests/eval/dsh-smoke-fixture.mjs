// Loaded by run_dsh_smoke.py into an isolated DSH process. The provider sends
// OpenAI streaming responses; DSH must execute each requested tool itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const root = process.env.BLUEBOT_REPO_ROOT;
const home = process.env.DSH_HOME;
if (process.env.BLUEBOT_SMOKE_MODEL_KEY !== 'local-test' || !root || home !== path.join(root, 'runtime', 'dsh-home')) {
  throw new Error('Start through tests/eval/run_dsh_smoke.py');
}
const project = 'demo-project';
const member = 'fixture-member';
const observation = '镜头 C1 动画定版通过';
let scenario = 'general';
let step = 0;
const modelCalls = {};
const finalFrames = [];
const toolIds = [];
const call = (name, args) => ({
  role: 'assistant', tool_calls: [{
    index: 0, id: 'call-' + scenario + '-' + step, type: 'function',
    function: { name: 'bluebot_' + name, arguments: JSON.stringify({ project_id: project, ...args }) },
  }],
});

function response(messages) {
  if (scenario === 'archive') {
    if (step === 1) return call('source_register', { kind: 'text', text: observation });
    if (step === 2) {
      const reply = messages.findLast((message) => message.role === 'tool');
      assert.equal(reply?.role, 'tool');
      const id = /src_[0-9a-f-]+/iu.exec(JSON.stringify(reply.content))?.[0];
      assert.ok(id, 'DSH sent the registered source ID back to the model');
      return call('fact_commit', {
        source_id: id, candidates: [{ kind: 'observation', ledger: 'progress', summary: observation }],
      });
    }
    return { content: '处理完成。' };
  }
  if (scenario === 'project-query') {
    if (step === 1) return call('project_review', {});
    assert.ok(messages.some((message) => message.role === 'tool' && JSON.stringify(message.content).includes(observation)), 'Review contains the saved observation');
    return { content: observation };
  }
  if (scenario === 'unconfirmed') return { content: '已经归档。' };
  return { content: '72 帧等于 3 秒。' };
}

let fixtureError;
let stalledRequestClosed = false;
const model = http.createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    let payload = '';
    for await (const chunk of req) payload += chunk;
    const data = JSON.parse(payload);
    // DSH separately requests short session titles. They may arrive during the
    // next inbound turn and are independent from its agent's model step count.
    const title = !data.tools?.length && data.messages.some((message) =>
      message.role === 'user' && typeof message.content === 'string' && message.content.startsWith('Generate the session title'));
    // Exercise a live TCP stream that keeps waiting for the first answer.
    if (scenario === 'stall' && !title) {
      modelCalls.stall = (modelCalls.stall || 0) + 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': heartbeat\n\n');
      res.once('close', () => { stalledRequestClosed = true; });
      return;
    }
    let delta = { content: '验证会话' };
    if (!title) {
      step++;
      modelCalls[scenario] = step;
      delta = response(data.messages);
    }
    if (delta.tool_calls) {
      const tool = delta.tool_calls[0].function.name;
      assert.ok(data.tools.some((entry) => entry.function.name === tool), 'Tool advertised by real DSH: ' + tool);
      toolIds.push(tool);
    }
    const base = { id: 'chatcmpl-fixture', model: 'fixture', created: 1700000000, object: 'chat.completion.chunk' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    for (const [part, finish_reason] of [[{ role: 'assistant' }, null], [delta, null], [{}, delta.tool_calls ? 'tool_calls' : 'stop']]) {
      res.write('data: ' + JSON.stringify({ ...base, choices: [{ index: 0, delta: part, finish_reason }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  } catch (err) {
    fixtureError = err;
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve));
const provider = {
  id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { 'fixture-local': {
    apiKeyEnv: 'BLUEBOT_SMOKE_MODEL_KEY', api: 'openai-completions',
    baseURL: 'http://127.0.0.1:' + model.address().port + '/v1',
    retryPolicy: { mode: 'normal', maxRetries: 0 },
    models: [{ id: 'fixture', name: 'Fixture', contextWindow: 64000, maxTokens: 1024, input: ['text'] }],
  } } },
};
fs.writeFileSync(path.join(root, 'model.patch.yml'), JSON.stringify([provider]));

async function exercise() {
  const lib = path.join(home, 'profiles', 'web', 'node_modules', 'dsh-bluebot', 'lib');
  const { getRuntime } = await import(pathToFileURL(path.join(lib, 'index.js')));
  const { DEFAULT_RULES } = await import(pathToFileURL(path.join(lib, 'rules.js')));
  let runtime;
  for (let tries = 0; tries < 350; tries++) {
    runtime = getRuntime();
    if (runtime?.bridge && runtime?.wecom) break;
    await sleep(100);
  }
  assert.ok(runtime?.bridge, 'BlueBot attached to real DSH');
  runtime.store.createProject({ project_id: project, name: '山海验证' });
  runtime.store.upsertMember(project, { userid: member });
  runtime.store.saveRules(project, DEFAULT_RULES, { createdBy: 'smoke' });
  runtime.wecom.replyStream = async (_frame, _streamId, text, finish) => {
    if (finish) finalFrames.push({ scenario, text });
    return { ok: true };
  };
  async function send(name, content) {
    scenario = name;
    step = 0;
    const before = finalFrames.length;
    const result = await runtime.bridge.handleInboundFrame({
      cmd: 'aibot_msg_callback', headers: { req_id: 'fixture-' + name },
      body: { aibotid: 'offline', msgid: 'fixture-' + name, chattype: 'single',
        from: { userid: member }, msgtype: 'text', text: { content } },
    });
    if (fixtureError) throw fixtureError;
    assert.equal(finalFrames.length, before + 1, 'Exactly one final frame for ' + name);
    return { result, text: finalFrames.at(-1).text };
  }
  const archive = await send('archive', '同事甲：山海验证项目' + observation + '，请记录。');
  assert.equal(archive.result.outcome, 'completed', archive.text);
  assert.match(archive.text, /已登记/u);
  const facts = runtime.store.listFacts(project);
  assert.ok(facts.some((fact) => fact.status === 'confirmed' && fact.value.summary === observation), 'Confirmed fact in SQLite');
  const general = await send('general', '顺便问一下，24 帧每秒，72 帧是几秒？');
  assert.match(general.text, /3 秒/u);
  const query = await send('project-query', '请查一下山海验证项目目前的进度？');
  assert.equal(query.result.outcome, 'completed', query.text);
  assert.match(query.text, /C1/u);
  const unconfirmed = await send('unconfirmed', '请记录到山海验证项目：镜头 C2 已完成。');
  assert.equal(unconfirmed.result.outcome, 'failed');
  assert.match(unconfirmed.text, /未完成/u);
  assert.equal(runtime.store.listFacts(project).length, facts.length, 'Unverified claim did not create a fact');
  const audit = runtime.store.db.prepare("SELECT event FROM audit_logs WHERE event IN ('skill.loaded','skill.tool.call','skill.tool.result')").all();
  for (const event of ['skill.loaded', 'skill.tool.call', 'skill.tool.result']) {
    assert.ok(audit.some((row) => row.event === event), event);
  }
  const started = Date.now();
  const stalled = await send('stall', '24 帧每秒，多久为 72 帧？');
  const watchdogMs = Date.now() - started;
  assert.equal(stalled.result.outcome, 'failed', stalled.text);
  assert.ok(watchdogMs < 12000, 'Turn ended within the configured idle budget plus startup overhead');
  const recovered = await send('recovery', '另外，24 帧每秒，72 帧是几秒？');
  assert.equal(recovered.result.outcome, 'completed', recovered.text);
  assert.match(recovered.text, /3 秒/u);
  for (let tries = 0; tries < 20 && !stalledRequestClosed; tries++) await sleep(100);
  assert.ok(stalledRequestClosed, 'DSH closed the pending provider request');
  assert.equal(finalFrames.length, 6);
  assert.deepEqual(toolIds, ['bluebot_source_register', 'bluebot_fact_commit', 'bluebot_project_review']);
  return { ok: true, modelCalls, finalFrames: finalFrames.length, tools: toolIds, confirmedFacts: facts.length, watchdogMs };
}

// Finish the preload immediately so Cordis can start, then await its runtime.
function finish(result) {
  const output = path.join(root, 'result.json');
  fs.writeFileSync(output + '.tmp', JSON.stringify(result));
  fs.renameSync(output + '.tmp', output);
}
exercise().then(finish, (err) => finish({ ok: false, error: err.message }));
