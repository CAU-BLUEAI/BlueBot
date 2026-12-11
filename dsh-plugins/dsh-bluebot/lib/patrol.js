/**
 * Unattended daily patrol and weekly review sessions for one project.
 *
 * Each project gets two dedicated sessions (`bb-patrol-<project>-<kind>`) with a
 * resident Agent. DSH `ctx.schedule` delivers the reminder; this controller turns
 * one delivery into one `patrol_runs` row plus one closed `schedule` scope, and
 * never pushes anything back to WeCom.
 */
import path from 'node:path';

import { createSkillRun } from './skill-runtime.js';
import { patrolWindowKey } from './rules.js';
import { physicalPath } from './tool-scope.js';

const KINDS = Object.freeze(['daily', 'weekly']);
const KIND_LABELS = Object.freeze({ daily: '日巡查', weekly: '周复盘' });
const WEEKDAYS = Object.freeze({ MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6, SUN: 7 });
const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
const FAILED_WITHOUT_REPORT = 'turn ended without report';

function clockOf(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  if (Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return match[1] + ':' + match[2] + ':00';
}

function weeklyOf(value) {
  const match = /^([A-Z]{3}) +(\d{2}):(\d{2})$/.exec(String(value ?? '').trim().toUpperCase());
  if (!match) return null;
  const time = clockOf(match[2] + ':' + match[3]);
  const weekday = WEEKDAYS[match[1]];
  if (!time || !weekday) return null;
  return { time, weekdays: [weekday] };
}

function timeZoneOf(rules) {
  const zone = rules?.patrol?.timezone;
  return typeof zone === 'string' && zone.trim() ? zone.trim() : DEFAULT_TIME_ZONE;
}

function timingFor(kind, rules) {
  const patrol = rules?.patrol ?? {};
  const timeZone = timeZoneOf(rules);
  if (kind === 'daily') {
    const time = clockOf(patrol.daily);
    return time ? { kind: 'daily', daily: { time, time_zone: timeZone } } : null;
  }
  const weekly = weeklyOf(patrol.weekly);
  return weekly ? { kind: 'weekly', weekly: { time: weekly.time, time_zone: timeZone, weekdays: weekly.weekdays } } : null;
}

function timingMatches(task, timing) {
  if (!task || task.kind !== timing.kind) return false;
  const selector = timing.kind === 'daily' ? timing.daily : timing.weekly;
  if (String(task.time ?? '').slice(0, 8) !== selector.time) return false;
  if (String(task.timeZone ?? '') !== selector.time_zone) return false;
  if (timing.kind !== 'weekly') return true;
  const days = Array.isArray(task.weekdays) ? task.weekdays.map(Number) : [];
  if (days.length !== selector.weekdays.length) return false;
  return days.every((day, index) => day === selector.weekdays[index]);
}

function taskTitle(kind, projectId) {
  return 'BlueBot ' + KIND_LABELS[kind] + ' · ' + projectId;
}

function patrolPrompt(kind, projectId) {
  return [
    '这是 BlueBot 的无人值守' + KIND_LABELS[kind] + '任务，项目 ID：' + projectId + '。',
    '1. 先调用 bluebot_project_review 读取本项目已确认的事实与待裁决现状，只依据返回内容，不要补充推测。',
    '2. 不要发送任何企业微信消息，不要调用 bluebot_wecom_send，也不要修改负责人、截止时间、状态、优先级等承诺字段。',
    '3. 完成后调用 bluebot_report_save 保存本地报告：project_id 填 ' + projectId + '，kind 填 ' + kind + '，window_key 用本次巡查窗口，content 写结论与需要人工确认的事项。',
  ].join('\n');
}

function normalizeKind(kind) {
  if (!KINDS.includes(kind)) throw new TypeError('巡查类型只能是 daily 或 weekly');
  return kind;
}

function sessionIdOf(projectId, kind) {
  const project = String(projectId ?? '').trim();
  if (!project) throw new TypeError('projectId 不能为空');
  return 'bb-patrol-' + project + '-' + normalizeKind(kind);
}

export function createPatrolController({
  bridge,
  store,
  ctx = null,
  config = null,
  projects = null,
  logger = null,
  now = null,
  agents = null,
  schedule = null,
} = {}) {
  if (!bridge) throw new TypeError('巡查控制器需要 bridge');
  if (!store) throw new TypeError('巡查控制器需要 store');

  const clock = typeof now === 'function' ? now : () => Date.now();
  const agentRegistry = agents ?? ctx?.agents ?? null;
  const scheduleService = schedule ?? ctx?.schedule ?? null;
  const eventCtx = ctx ?? bridge.ctx ?? null;
  const sessions = new Map();
  const handles = new Map();
  const runs = new Map();
  const pendingSetup = new Map();
  const unsubscribers = [];
  let stopped = false;

  const projectsRootOf = () => config?.projectsRoot ?? projects?.projectsRoot ?? null;

  function projectDirectory(projectId) {
    const root = projectsRootOf();
    if (root && typeof projects?.resolveProjectDir === 'function') {
      return projects.resolveProjectDir(root, projectId);
    }
    if (root) return path.resolve(String(root), String(projectId));
    throw new Error('BlueBot 未配置项目目录，巡查会话不可用');
  }

  function sessionIdFor(projectId, kind) {
    return sessionIdOf(projectId, kind);
  }

  function registerSession(sessionId, { projectId, kind } = {}) {
    const id = String(sessionId ?? '').trim();
    const project = String(projectId ?? '').trim();
    if (!id) throw new TypeError('登记巡查会话需要 sessionId');
    if (!project) throw new TypeError('登记巡查会话需要 projectId');
    const record = Object.freeze({ projectId: project, kind: normalizeKind(kind) });
    sessions.set(id, record);
    return { ...record };
  }

  function isPatrolSession(sessionId) {
    const record = sessions.get(String(sessionId ?? ''));
    return record ? { ...record } : null;
  }

  async function ensureAgent(projectId, kind, sessionId) {
    const live = typeof agentRegistry?.get === 'function' ? agentRegistry.get(sessionId) : undefined;
    if (live) {
      bridge.prepareAgent(live, sessionId);
      registerSession(sessionId, { projectId, kind });
      return live;
    }
    if (typeof agentRegistry?.create !== 'function') throw new Error('巡查会话不可用');
    await bridge._ensureSessionUnarchived?.(sessionId);
    const selection = typeof bridge._resolveEffectiveModel === 'function' ? bridge._resolveEffectiveModel(null) : null;
    const agentOptions = selection?.provider && selection?.model
      ? { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) }
      : undefined;
    let handle = null;
    let agent = null;
    if (typeof agentRegistry.resume === 'function') {
      // A restart leaves the patrol session persisted but without a live agent.
      try {
        handle = await agentRegistry.resume({ resumeSessionId: sessionId, ...(agentOptions ? { agentOptions } : {}) });
        agent = handle?.agent && handle.agent !== handle ? handle.agent : handle;
      } catch {
        handle = null;
        agent = null;
      }
    }
    if (!agent) {
      handle = await agentRegistry.create({ sessionId, meta: { cwd: projectDirectory(projectId) }, ...(agentOptions ? { agentOptions } : {}) });
      agent = handle?.agent && handle.agent !== handle ? handle.agent : handle;
    }
    if (!agent) throw new Error('巡查会话不可用');
    if (handle && handle !== agent && typeof handle.dispose === 'function') handles.set(sessionId, handle);
    bridge.prepareAgent(agent, sessionId);
    if (agentOptions && typeof bridge._applySessionModel === 'function') await bridge._applySessionModel(agent, null, selection);
    registerSession(sessionId, { projectId, kind });
    return agent;
  }

  function patrolSkill(projectId, kind, runId, emit) {
    const home = config?.dshHome ?? path.resolve(import.meta.dirname, '../../../runtime/dsh-home');
    return createSkillRun({ skillsRoot: path.join(home, 'skills'),
      segment: { id: kind, route: 'project', intent: 'patrol', projectId, readOnly: false }, traceId: runId, emit });
  }

  async function findTask(title) {
    let offset = 0;
    while (true) {
      const page = await scheduleService.list({ active: true, limit: 500, offset });
      const items = Array.isArray(page?.items) ? page.items : Array.isArray(page) ? page : [];
      const existing = items.find((item) => item.title === title);
      if (existing) return existing;
      offset += items.length;
      if (!items.length || !Number.isFinite(page.total) || offset >= page.total) return null;
    }
  }

  async function ensureTask({ projectId, kind, rules, sessionId }) {
    const title = taskTitle(kind, projectId);
    const timing = timingFor(kind, rules);
    if (!timing) {
      logger?.warn?.('patrol.timing_invalid', { project_id: projectId, kind });
      return { taskId: null, sessionId };
    }
    if (typeof scheduleService?.list !== 'function' || typeof scheduleService?.create !== 'function') {
      throw new Error('DSH 未提供定时任务服务');
    }
    const skill = patrolSkill(projectId, kind, null);
    if (skill.missing.length) throw new Error('巡查技能缺失，无法准备定时任务');
    const prompt = patrolPrompt(kind, projectId) + '\n\n' + skill.instructions;
    const existing = await findTask(title);
    if (existing) {
      if (existing.target?.sessionId && existing.target.sessionId !== sessionId)
        throw new Error('同名定时任务属于其他会话');
      const patch = {};
      if (existing.prompt !== prompt) patch.prompt = prompt;
      if (!timingMatches(existing, timing)) patch.timing = timing;
      if (Object.keys(patch).length) {
        const edited = await scheduleService.edit({ id: existing.id, action: 'update', patch,
          expectedUpdatedAt: existing.updatedAt ?? null });
        if (edited?.ok === false) throw new Error('定时任务版本冲突，请稍后重新同步');
      }
      return { taskId: existing.id ?? null, sessionId };
    }
    const created = await scheduleService.create({
      title,
      prompt,
      timing,
      target: { kind: 'session', sessionId },
    });
    logger?.info?.('patrol.task_created', { project_id: projectId, kind, task_id: String(created?.id ?? '') });
    return { taskId: created?.id ?? null, sessionId };
  }

  function ensureProject(projectId) {
    // Startup and rule edits may request the same project at once. The second
    // request re-reads current rules after the first registers its tasks.
    const prior = pendingSetup.get(projectId) ?? Promise.resolve();
    const task = prior.catch(() => {}).then(() => stopped ? { skipped: 'stopped' } : syncProject(projectId));
    pendingSetup.set(projectId, task);
    return task.finally(() => { if (pendingSetup.get(projectId) === task) pendingSetup.delete(projectId); });
  }

  async function syncProject(projectId) {
    const project = String(projectId ?? '').trim();
    if (!project) return { skipped: 'no-active-rules' };
    const record = typeof store.getActiveRules === 'function' ? store.getActiveRules(project) : null;
    if (!record) return { skipped: 'no-active-rules' };
    const rules = record.rules ?? {};
    const result = {};
    for (const kind of KINDS) {
      const sessionId = sessionIdFor(project, kind);
      try {
        await ensureAgent(project, kind, sessionId);
        result[kind] = await ensureTask({ projectId: project, kind, rules, sessionId });
      } catch (error) {
        logger?.error?.('patrol.ensure_failed', {
          project_id: project,
          kind,
          error_name: error?.name ?? 'Error',
          error_code: error?.code ?? null,
          detail: String(error?.message ?? '').slice(0, 200),
        });
        result[kind] = { taskId: null, sessionId, error: '巡查会话不可用' };
      }
    }
    return result;
  }

  async function resolveAgent(sessionId) {
    const id = String(sessionId ?? '');
    const record = sessions.get(id);
    if (!record) return null;
    return ensureAgent(record.projectId, record.kind, id);
  }

  function beginTurn(sessionId, scheduledText) {
    const id = String(sessionId ?? '');
    const record = sessions.get(id);
    if (!record) {
      logger?.warn?.('patrol.unknown_session', { session_id: id.slice(0, 64) });
      return null;
    }
    const active = typeof store.getActiveRules === 'function' ? store.getActiveRules(record.projectId) : null;
    const rules = active?.rules ?? {};
    const windowKey = patrolWindowKey(record.kind, clock(), timeZoneOf(rules));
    const cwd = projectDirectory(record.projectId);
    const started = store.beginPatrolRun({
      projectId: record.projectId,
      kind: record.kind,
      windowKey,
      ruleVersion: Number.isInteger(active?.version) ? active.version : null,
      cursorBefore: typeof store.getPatrolCursor === 'function' ? store.getPatrolCursor(record.projectId, record.kind) : null,
    });
    const runId = started?.run?.run_id ?? null;
    const skip = started?.alreadySucceeded === true;
    // A stale-rule attempt is rejected at publication. A new native delivery
    // of that window reuses its frozen input page under the current rule set.
    if (!skip && runId && started.run.rule_version !== active?.version && Number.isInteger(active?.version)) {
      store.db.prepare("UPDATE patrol_runs SET rule_version=? WHERE run_id=? AND status='running'").run(active.version, runId);
    }
    const skillRun = skip ? null : patrolSkill(record.projectId, record.kind, runId,
      (event, fields) => {
        store.appendAudit({ event, trace_id: runId, session_key: id, source: 'patrol', decision: 'observed', details: fields });
        logger?.info?.(event, fields);
      });
    if (skillRun && !skillRun.missing.length && typeof scheduledText === 'string' &&
        scheduledText.includes(skillRun.instructions)) skillRun.markLoaded();
    const physical = skip ? null : physicalPath(cwd);
    const scope = {
      sessionKey: null,
      sessionId: id,
      mode: 'schedule',
      skillRun,
      userId: null,
      chatId: null,
      isSystemAdmin: false,
      cwd,
      allowedRoots: physical ? [physical] : [],
      projectIds: [record.projectId],
      projectRoots: physical ? [physical] : [],
      patrol: { kind: record.kind, runId, windowKey, skip },
    };
    runs.set(id, { runId, projectId: record.projectId, kind: record.kind, windowKey });
    bridge.sessionScopes.set(id, scope);
    return scope;
  }

  function endTurn(sessionId, reason = null) {
    const id = String(sessionId ?? '');
    const active = runs.get(id) ?? null;
    runs.delete(id);
    bridge.sessionScopes.delete(id);
    if (!active?.runId) return null;
    const finished = store.finishPatrolRun(active.runId, { status: 'failed', error: FAILED_WITHOUT_REPORT });
    if (finished?.updated) {
      logger?.warn?.('patrol.turn_without_report', {
        project_id: active.projectId,
        kind: active.kind,
        window_key: active.windowKey,
        reason: reason ? String(reason).slice(0, 40) : null,
      });
    }
    return finished;
  }

  async function stop() {
    if (stopped) return;
    stopped = true;
    for (const off of unsubscribers.splice(0)) {
      try { off(); } catch {}
    }
    await Promise.allSettled([...pendingSetup.values()]);
    for (const [sessionId, handle] of [...handles]) {
      handles.delete(sessionId);
      if (handle && typeof handle.dispose === 'function') {
        try { await handle.dispose(); } catch {}
      }
    }
    for (const sessionId of runs.keys()) endTurn(sessionId, 'stopped');
    sessions.clear();
    runs.clear();
  }

  if (typeof eventCtx?.on === 'function') {
    const handler = async (sessionId, next) => {
      const id = String(sessionId ?? '');
      if (!sessions.has(id)) return next();
      const agent = await resolveAgent(id);
      if (!agent) throw new Error('巡查会话不可用');
      return agent;
    };
    let off;
    try {
      off = eventCtx.on('schedule/resolve-agent', handler, { global: true });
    } catch {
      off = eventCtx.on('schedule/resolve-agent', handler);
    }
    if (typeof off === 'function') unsubscribers.push(off);
  }

  return {
    sessionIdFor,
    registerSession,
    isPatrolSession,
    ensureProject,
    resolveAgent,
    beginTurn,
    endTurn,
    stop,
  };
}

export default createPatrolController;
