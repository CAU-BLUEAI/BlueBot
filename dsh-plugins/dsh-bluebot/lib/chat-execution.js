import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createSkillRun } from './skill-runtime.js';
import { isIntakeStatusQuery, mayRouteProject } from './chat-routing.js';
import { TurnBudget, TurnStopped } from './turn-budget.js';

const NO_OUTPUT = '本轮没有取得可核对的结果。';

function workspaceFor(bridge, message, segment) {
  const project = segment.projectId ? bridge.store.getProject(segment.projectId) : null;
  if (segment.route === 'project' && !project) throw new Error('项目已变更，请重新指定项目。');
  if (project && !segment.readOnly) {
    const initialized = bridge.projects.initializeProject(bridge.config.projectsRoot, project.project_id);
    return { cwd: initialized.projectDir, scope: 'project', project, projectId: project.project_id, title: project.name };
  }
  // Read-only work uses a private working directory; project reads go through the scoped query tools.
  const identity = JSON.stringify([message.sessionKey, message.userId, segment.projectId]);
  const key = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 24);
  const cwd = path.resolve(bridge.config.workspacesRoot, project ? 'read-only' : 'general', key);
  fs.mkdirSync(cwd, { recursive: true });
  return { cwd, scope: segment.route, projectId: segment.projectId, title: project?.name ?? '通用对话' };
}

function sessionFor(bridge, message, segment, workspace) {
  const base = bridge._ensureSession(message);
  const scope = [segment.route, segment.projectId, message.userId,
    segment.hasAttachment || segment.intent === 'summary' ? 'material' : segment.readOnly ? 'read' : 'write'];
  // Never reuse a historical shared-context session, even after migrating an existing mapping.
  const key = JSON.stringify([base.session_id, scope, workspace.cwd]);
  const partition = 'scope:' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  // Summaries use only the newly supplied material. Other partitions retain their own conversational context.
  const isolated = segment.hasAttachment || segment.intent === 'summary';
  const mapping = (!isolated && bridge.store.getSessionMap(partition)) || bridge.store.nextUniqueSession(partition);
  return { id: mapping.session_id, partition };
}

function transportWithin(promise, timeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, timeout: true }), timeout); }),
  ]).finally(() => clearTimeout(timer));
}

function visibleText(event) {
  if (typeof event === 'string') return event;
  if (event?.chunk?.type === 'text-delta') return event.chunk.text;
  if (['text', 'delta', 'text-delta'].includes(event?.type)) return event.text ?? event.delta;
  if (event?.type === 'assistant/message') {
    return event.data?.message?.content?.filter?.((b) => b.type === 'text').map((b) => b.text).join('');
  }
  return null;
}

function statusText(batch) {
  if (!batch) return '当前会话没有可查看的整理记录。';
  return batch.segments.map((s) => s.reply || s.question || ({
    pending: '已收件，等待处理。', running: '正在处理。', clarify: '有一段还需要确认归属。',
    completed: '已处理。', failed: '本段处理未完成。', needs_check: '本段写入结果待核对。',
    cancelled: '本段已停止。', blocked: '本段暂时无法处理。', resolved: '已处理该澄清项。',
  }[s.status] ?? '本段状态待核对。')).filter(Boolean).join('\n');
}

function startExecution(bridge, message, kind, traceId) {
  const key = message.sessionKey;
  const runs = bridge.activeRuns.get(key) ?? new Set();
  const run = { traceId, userId: message.userId, cancelled: false, agent: null, partition: null };
  run.budget = new TurnBudget(kind, bridge.config, (reason) => {
    run.cancelled = reason === 'cancelled';
    // Revoke the partition before another turn can reuse the interrupted agent.
    try { if (run.partition) bridge.store.nextUniqueSession(run.partition); } finally {
      try { Promise.resolve(run.agent?.cancel?.({ kind: 'user' })).catch(() => {}); } catch {}
    }
    bridge._audit('watchdog.stop', reason, { session_key: key, trace_id: traceId });
  });
  runs.add(run);
  bridge.activeRuns.set(key, runs);
  run.release = () => {
    run.budget.clear();
    runs.delete(run);
    if (!runs.size && bridge.activeRuns.get(key) === runs) bridge.activeRuns.delete(key);
  };
  return run;
}

async function runSegment(bridge, message, segment, run) {
  const budget = run.budget;
  budget.beginSegment(!segment.readOnly || segment.hasAttachment ? 'record' : 'query');
  const workspace = workspaceFor(bridge, message, segment);
  const { partition, id } = sessionFor(bridge, message, segment, workspace);
  run.partition = partition;
  const skill = createSkillRun({
    skillsRoot: path.join(bridge.config.dshHome ?? bridge.config.workspacesRoot, 'skills'),
    segment, traceId: run.traceId,
    emit: (event, fields) => bridge._audit(event, 'observed', { trace_id: run.traceId, session_key: message.sessionKey, details: fields }),
  });
  if (skill.missing.length) return { text: '本轮所需处理能力尚未加载，资料未提交。', verified: false };
  const actualMessage = { ...message, text: segment.text, content: segment.text };
  const attachmentPaths = [];
  const staging = {cwd: path.join(bridge.config.workspacesRoot, 'incoming',
    crypto.createHash('sha256').update(JSON.stringify([message.sessionKey, message.userId, segment.anchor])).digest('hex'))};
  const attached = segment.hasAttachment && !run.unsafeAttachment
    ? await budget.wait(bridge._saveInboundAttachment(actualMessage, staging, (file) => attachmentPaths.push(file), () => budget.assertActive())) : '';
  budget.assertActive();
  const prompt = [
    skill.instructions,
    workspace.projectId ? '本段只处理已核对项目 ' + workspace.projectId : '直接回答本轮内容。',
    segment.readOnly ? '本轮只读。' : '',
    '[本轮用户材料]', segment.prompt ?? segment.text, attached,
  ].filter(Boolean).join('\n');
  let live = true;
  const assertActive = () => {
    budget.assertActive();
    if (!bridge._isAllowedUser(message.userId) || (segment.projectId &&
        !mayRouteProject(bridge.store, bridge.config, message, segment.projectId))) throw new TurnStopped('revoked');
    if (!live || bridge.closed) throw new TurnStopped('closed');
  };
  const turn = {
    sessionKey: message.sessionKey, route: segment.route, projectId: segment.projectId ?? null,
    userId: message.userId, mode: message.chattype === 'group' ? 'group' : 'dm',
    readOnly: segment.readOnly, segmentId: segment.segmentId, msgid: message.msgid,
    anchor: segment.anchor, receivedAt: new Date(bridge.now()).toISOString(), traceId: run.traceId,
    cwd: workspace.cwd, attachmentPaths, attachmentPath: attachmentPaths[0], originalText: segment.text,
    sendRequested: segment.sendRequested === true, originalArtifact: segment.originalArtifact === true,
    skillRun: skill, assertActive, isActive: () => live && !budget.reason,
  };
  const input = {
    sessionId: id, partition, sessionKey: message.sessionKey, message: prompt, text: prompt,
    sessionConfig: bridge._sessionConfigFor(message), workspace, userId: message.userId,
    chatId: message.chatId, chatType: message.chattype, frame: { body: { msgid: message.msgid } },
    attachment: attachmentPaths.length ? {path: attachmentPaths[0], filename: path.basename(attachmentPaths[0])} : null,
    segment, turn, budget, skillRun: skill, assertActive,
  };
  let accumulated = '';
  let assistantMessage = '';
  const progressSamples = new Set();
  let lastProgressLength = 0;
  const collect = (event) => {
    if (!turn.isActive()) return;
    const text = visibleText(event);
    if (!text) return;
    if (event?.type === 'assistant/message') assistantMessage = text.slice(0, 20000);
    if (accumulated.length < 20000) accumulated = (accumulated + text).slice(0, 20000);
    if (!progressSamples.size || accumulated.length >= lastProgressLength + 80) {
      const sample = accumulated.slice(-80);
      if (!progressSamples.has(sample)) {
        budget.progress();
        lastProgressLength = accumulated.length;
        progressSamples.add(sample);
      }
    }
  };
  input.onEvent = collect;
  try {
    let result;
    const method = ['run', 'execute', 'drive'].find((name) => typeof bridge.agentHost[name] === 'function');
    if (method) {
      const scope = bridge._buildSessionScope(input, workspace, id);
      bridge.sessionTurns.set(id, turn);
      bridge.sessionScopes.set(id, scope);
      try {
        const operation = bridge.agentHost[method](input, { onEvent: collect });
        skill.markLoaded();
        result = await budget.wait(operation);
        if (result?.agent) run.agent = result.agent;
        await budget.wait(bridge._consumeAgentEvents(result, collect));
      } finally {
        if (bridge.sessionTurns.get(id) === turn) bridge.sessionTurns.delete(id);
        if (bridge.sessionScopes.get(id) === scope) bridge.sessionScopes.delete(id);
      }
    } else {
      await budget.wait(bridge._invokeDshAgents(input, run, collect, input.sessionConfig));
    }
    assertActive();
    const modelText = typeof result === 'string' ? result : result?.text ?? result?.output ?? (assistantMessage || accumulated);
    return skill.verifyReply(typeof modelText === 'string' ? modelText : '');
  } finally {
    live = false;
    run.partition = null;
    run.agent = null;
  }
}

export async function handleRoutedTurn(bridge, message) {
  if (isIntakeStatusQuery(message.text)) {
    await bridge._reply(message, statusText(bridge.chatIntake.latestIntake(message, bridge.config)));
    return { handled: true, command: 'intake_status' };
  }
  const batch = bridge.chatIntake.prepare(message, bridge.config);
  if (batch.duplicate) {
    bridge._recordTurnMetric({ traceId: crypto.randomUUID(), message }, 'turn.duplicate', { success: false });
    return { duplicate: true, handled: false };
  }
  const longTask = batch.segments.some((s) => !s.readOnly || s.hasAttachment);
  const controller = bridge._createStreamController(message, 'stream_' + crypto.randomUUID());
  controller.startedAt = Number(bridge.now());
  const run = startExecution(bridge, message, longTask ? 'record' : 'query', controller.traceId);
  run.unsafeAttachment = batch.unsafeAttachment;
  const budget = run.budget;
  const replies = [];
  let outcome = 'completed';
  const working = async () => {
    budget.assertActive();
    const large = batch.segments.reduce((size, segment) => size + segment.text.length, 0) >= 6000;
    let handled = 0;
    for (const segment of batch.segments) {
      if ((large || (handled >= 2 && batch.segments.length >= 4)) && bridge.onWorkDeferred && bridge.chatIntake.markDeferred(batch.batchId)) {
        for (const item of batch.segments.slice(batch.segments.indexOf(segment))) {
          if (item.route === 'clarify') replies.push(item.question);
        }
        outcome = 'background';
        replies.push('待整理的项目片段已收件，可发送「整理进度 ' + batch.batchId + '」查看。');
        run.deferred = true;
        break;
      }
      budget.assertActive();
      if (segment.route === 'clarify') { replies.push(segment.question); continue; }
      handled++;
      const lease = bridge.chatIntake.claim(batch.batchId, segment.segmentId, bridge.config);
      if (!lease) {
        const refreshed = bridge.chatIntake.latestIntake(message, bridge.config, {batchId: batch.batchId});
        const current = refreshed?.batchId === batch.batchId && refreshed.segments.find((s) => s.segmentId === segment.segmentId);
        replies.push(current?.reply || '该段已处理或暂时无法处理。');
        continue;
      }
      try {
        const reply = await runSegment(bridge, message, segment, run);
        budget.assertActive();
        const text = reply.text?.trim() || NO_OUTPUT;
        const succeeded = reply.verified !== false && text !== NO_OUTPUT;
        bridge.chatIntake.finish(batch.batchId, segment.segmentId, lease, { outcome: succeeded ? 'completed' : 'failed', reply: text });
        replies.push(text);
        if (!succeeded) outcome = 'failed';
      } catch (error) {
        const state = budget.reason === 'cancelled' ? 'cancelled' : segment.readOnly ? 'failed' : 'needs_check';
        const text = state === 'needs_check' ? '这段的提交结果待核对。' : state === 'cancelled' ? '本段已停止。' : '这段暂时没有取得可核对的结果。';
        bridge.chatIntake.finish(batch.batchId, segment.segmentId, lease, { outcome: state, reply: text });
        replies.push(text);
        if (budget.reason) throw error;
        outcome = 'failed';
        bridge._audit('bridge.segment_failed', 'error', { trace_id: run.traceId, details: { error_name: error.name } });
      }
    }
  };
  try {
    const ack = await budget.wait(transportWithin(bridge.channel.replyStream(message.frame, controller.streamId, '收到，处理中…', false,
      { sessionKey: message.sessionKey, kind: 'stream_chunk' }), 1500));
    bridge._recordTurnMetric(controller, 'turn.first_feedback_ms', { durationMs: bridge.clock() - controller.clockStart, success: ack?.ok !== false });
    const lane = batch.segments.every((s) => s.route === 'general')
      ? JSON.stringify([message.sessionKey, message.userId, 'general']) : message.sessionKey;
    await budget.wait(bridge._enqueueSession(lane, () => { budget.assertActive(); return budget.wait(working()); }));
  } catch (error) {
    outcome = budget.reason === 'cancelled' ? 'cancelled' : 'failed';
    const deferred = budget.reason !== 'cancelled' && bridge.onWorkDeferred && bridge.chatIntake.markDeferred(batch.batchId);
    if (deferred) {
      run.deferred = true;
      replies.push('剩余片段已加入后台整理，可发送「整理进度 ' + batch.batchId + '」查看。');
    } else {
      bridge.chatIntake.finishPending(batch.batchId, {outcome: budget.reason === 'cancelled' ? 'cancelled' : 'failed',
        reply: '该片段未执行。'});
    }
    replies.push(budget.reason === 'cancelled' ? '已停止本轮处理。' : '本轮处理已结束，未确认的资料请查询整理进度。');
  } finally {
    run.release();
    controller.finishing = true;
    bridge._clearStreamTimers(controller);
  }
  if (run.deferred) bridge.onWorkDeferred?.();
  controller.streamClosed = true;
  const text = replies.filter(Boolean).join('\n').slice(0, 20000) || NO_OUTPUT;
  let sent;
  try {
    sent = await transportWithin(bridge.channel.replyStream(message.frame, controller.streamId, text, true,
      { sessionKey: message.sessionKey, kind: 'final' }), 3000);
  } catch { sent = { ok: false }; }
  if (sent?.ok === false) outcome = 'final_not_sent';
  const durationMs = bridge.clock() - controller.clockStart;
  if (!controller.firstContentRecorded && outcome === 'completed') {
    bridge._recordTurnMetric(controller, 'turn.first_content_ms', { durationMs, success: true });
  }
  bridge._recordTurnMetric(controller, 'turn.total_ms', { durationMs, success: outcome === 'completed' });
  bridge._recordOutcome(controller, run, outcome);
  return { handled: sent?.ok !== false, outcome, sessionKey: message.sessionKey, batchId: batch.batchId, cancelled: run.cancelled };
}


/** Consume an already-staged and authorized text fragment; this has no chat transport. */
export async function processDeferredSegment(bridge, {batchId, message, segment}) {
  if (segment.route !== 'project' || segment.hasAttachment || !segment.text ||
      !bridge._isAllowedUser(message.userId) || !mayRouteProject(bridge.store, bridge.config, message, segment.projectId)) return false;
  return bridge._enqueueSession(message.sessionKey, async () => {
    if (bridge.closed) return false;
    const lease = bridge.chatIntake.claim(batchId, segment.segmentId, bridge.config);
    if (!lease) return false;
    const run = startExecution(bridge, message, segment.readOnly ? 'query' : 'record', crypto.randomUUID());
    try {
      const reply = await run.budget.wait(runSegment(bridge, message, segment, run));
      run.budget.assertActive();
      bridge.chatIntake.finish(batchId, segment.segmentId, lease, {
        outcome: reply.verified && reply.text ? 'completed' : 'failed', reply: reply.text || NO_OUTPUT,
      });
    } catch {
      bridge.chatIntake.finish(batchId, segment.segmentId, lease, {
        outcome: segment.readOnly ? 'failed' : 'needs_check', reply: '该段未取得完整回执，请核对整理结果。',
      });
    } finally {
      run.release();
    }
    return true;
  });
}
