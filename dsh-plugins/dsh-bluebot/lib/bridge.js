import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ApprovalCoordinator } from './approvals.js';
import { enforceSessionPolicy } from './session-policy.js';
import { classifyScopedToolCall, physicalPath } from './tool-scope.js';
import { ChatIntake } from './chat-intake.js';
import { mayRouteProject, isIntakeStatusQuery } from './chat-routing.js';
import { handleRoutedTurn, processDeferredSegment } from './chat-execution.js';
import { TurnBudget } from './turn-budget.js';
import { normalizeInboundFrame } from './wecom.js';

const DEFAULT_STREAM_INTERVAL_MS = 1_500;
const DEFAULT_STREAM_WINDOW_MS = 9 * 60 * 1000;
const STRANGER_WINDOW_MS = 60 * 60 * 1000;
const STREAM_TEXT_LIMIT = 20_000;
const NO_OUTPUT_TEXT = '本轮没有产生可发送的回复，请重试。';
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

function objectOrEmpty(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function cleanText(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function errorMessage(error) {
  const text = cleanText(error?.message ?? error);
  return (text || '处理失败，请稍后重试').replace(/[A-Za-z]:\\[^\s，。]+/g, '[本机路径]').slice(0, 240);
}

function randomStreamId() {
  return `stream_${crypto.randomUUID()}`;
}

function userFacingStatus(value) {
  const status = cleanText(value).toLowerCase();
  if (status === 'open') return '待处理';
  if (status === 'done') return '已完成';
  if (status === 'cancelled' || status === 'canceled') return '已取消';
  if (status === 'in_progress' || status === 'doing') return '进行中';
  return status || '未知';
}

function formatTodoList(todos) {
  if (!todos.length) return '当前没有匹配的待办。';
  return [
    '当前待办：',
    ...todos.slice(0, 50).map((todo) => {
      const assignee = todo.assignee_userid ? ` @${todo.assignee_userid}` : '';
      const due = todo.due_at ? `，截止 ${todo.due_at}` : '';
      return `- #${todo.id} ${todo.title}${assignee}${due}（${userFacingStatus(todo.status)}）`;
    }),
  ].join('\n');
}

function formatProjectInfo(project, members, todos) {
  if (!project) return '当前会话尚未绑定项目。';
  return [
    `项目：${project.name}（${project.project_id}）`,
    `绑定群：${project.chat_id || '未绑定'}`,
    `成员：${members.length ? members.map((member) => member.display_name || member.userid).join('、') : '无'}`,
    `未完成待办：${todos.filter((todo) => todo.status === 'open').length}`,
  ].join('\n');
}

export class BlueBotBridge {
  constructor(options = {}) {
    const { config, store, projects, channel, agentHost, approvalCoordinator, logger } = options;
    if (!store) throw new TypeError('BlueBotBridge 需要 store');
    if (!projects) throw new TypeError('BlueBotBridge 需要 projects');
    if (!channel) throw new TypeError('BlueBotBridge 需要 channel');
    if (!agentHost) throw new TypeError('BlueBotBridge 需要 agentHost');

    this.config = config ?? {};
    this.store = store;
    this.chatIntake = this.config.automationEnabled === false ? null : new ChatIntake(store);
    this.onWorkDeferred = options.onWorkDeferred;
    this.projects = projects;
    this.channel = channel;
    this.agentHost = agentHost;
    this.ctx = options.ctx ?? agentHost?.ctx ?? null;
    this.logger = logger ?? null;
    this.now = options.now ?? (() => Date.now());
    this.clock = options.clock ?? (() => performance.now());
    this.sessionTails = new Map();
    this.sessionHandles = new Map();
    this.sessionActors = new Map();
    this.sessionPrimaryChats = new Map();
    this.injectedContextFingerprints = new Map();
    this.scheduleTurns = new Map();
    this.patrolSchedulePending = new Map();
    this.patrolTurns = new Set();
    this.sessionTurns = new Map();
    this.sessionScopes = new Map();
    this.patrolController = null;
    this.lastTurnOutcome = null;
    this.agentGates = new Map();
    this.pendingExecs = new Map();
    this._persistentUnsubscribers = [];
    this.activeRuns = new Map();
    this.maxConcurrency = positiveNumber(options.maxConcurrency ?? this.config.maxConcurrency, 4);
    this.streamIntervalMs = positiveNumber(
      options.streamIntervalMs ?? options.flushIntervalMs ?? this.config.streamIntervalMs,
      DEFAULT_STREAM_INTERVAL_MS,
    );
    this.streamWindowMs = positiveNumber(
      options.streamWindowMs ?? options.streamingWindowMs ?? this.config.streamWindowMs,
      DEFAULT_STREAM_WINDOW_MS,
    );
    this.activeCount = 0;
    this.slotWaiters = [];
    this.strangerPrompted = new Map();
    this.activeChats = new Map();
    this.activeMembers = new Map();
    this.frontendApprovalQueue = new Map();
    this.approvalChatTargets = new Map();
    this.frontendNotifier = options.frontendNotifier ?? this.config.frontendNotifier ?? null;
    this.closed = false;
    this.connectionStatus = 'ready';
    // No approval coordinator is created in no-approval mode. The old
    // coordinator helpers remain for compatibility with direct unit callers.
    this.approvalCoordinator = approvalCoordinator ?? null;
    if (this.approvalCoordinator) this._wireApprovalCoordinator();
    this._wireChannel();
    this._wireSchedulePushback();
  }

  _wireSchedulePushback() {
    const eventCtx = this.ctx ?? this.agentHost?.ctx ?? null;
    if (typeof eventCtx?.on !== 'function') return;
    const subscribe = (name, fn) => {
      try {
        return eventCtx.on(name, fn, { global: true });
      } catch {
        return eventCtx.on(name, fn);
      }
    };
    const off = subscribe('session/event', (session, ev) => {
      const sessionId = cleanText(session?.id);
      if (!sessionId || !ev || typeof ev !== 'object') return;
      if (this._isPatrolSession(sessionId)) {
        this._handlePatrolSessionEvent(sessionId, ev);
        return;
      }
      if (ev.type === 'user/message' && ev.data?.source?.kind === 'schedule') {
        const sessionKey = this.store.findSessionKeyBySessionId?.(sessionId) ?? null;
        if (!sessionKey || (!sessionKey.startsWith('g:') && !sessionKey.startsWith('u:'))) return;
        this.scheduleTurns.set(sessionId, {
          sessionKey,
          sentViaTool: false,
          assistantParts: [],
        });
        return;
      }
      const turn = this.scheduleTurns.get(sessionId);
      if (!turn) return;
      if (ev.type === 'tool/call') {
        const toolName = cleanText(ev.data?.name ?? ev.data?.toolName ?? ev.data?.call?.name);
        if (toolName === 'bluebot_wecom_send') turn.wecomSendCalled = true;
        return;
      }
      if (ev.type === 'tool/result') {
        const toolName = cleanText(ev.data?.name ?? ev.data?.toolName);
        const isError = Boolean(ev.data?.isError ?? ev.data?.result?.ok === false);
        if ((toolName === 'bluebot_wecom_send' || turn.wecomSendCalled) && !isError) {
          turn.sentViaTool = true;
        }
        return;
      }
      if (ev.type === 'assistant/message') {
        const blocks = Array.isArray(ev.data?.message?.content) ? ev.data.message.content : [];
        const text = blocks
          .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text.trim())
          .filter(Boolean)
          .join('\n');
        if (text) turn.assistantParts.push(text);
        return;
      }
      if (ev.type === 'turn/end') {
        this.scheduleTurns.delete(sessionId);
        if (turn.sentViaTool || !turn.assistantParts.length) return;
        const target = turn.sessionKey.slice(2);
        const content = turn.assistantParts.join('\n\n').slice(0, STREAM_TEXT_LIMIT).trim();
        if (!target || !content || typeof this.channel?.sendMessage !== 'function') return;
        void this.channel.sendMessage(target, content, { sessionKey: turn.sessionKey, kind: 'notify' })
          .then((result) => {
            this._audit('bridge.schedule_pushback', result?.ok === false ? 'error' : 'sent', {
              session_key: turn.sessionKey,
              details: { session_id: sessionId, ok: result?.ok !== false, errcode: result?.errcode ?? null },
            });
          })
          .catch((error) => {
            this.logger?.error?.('bridge.schedule_pushback_failed', {
              session_key: turn.sessionKey,
              session_id: sessionId,
              error_name: error?.name ?? 'Error',
              error_code: error?.code ?? null,
            });
          });
      }
    });
    if (typeof off === 'function') this._persistentUnsubscribers.push(off);
  }

  _isPatrolSession(sessionId) {
    try {
      return Boolean(this.patrolController?.isPatrolSession?.(sessionId));
    } catch {
      return false;
    }
  }

  _handlePatrolSessionEvent(sessionId, ev) {
    const controller = this.patrolController;
    if (!controller) return;
    // DSH delivers a scheduled turn as an inbox splice followed by turn/start;
    // a console turn in the same session must not open a patrol run.
    if (ev.type === 'agent/inbox/spliced') {
      const inserted = Array.isArray(ev.data?.inserted) ? ev.data.inserted : [];
      const scheduled = inserted.filter((message) => cleanText(message?.source?.kind) === 'schedule');
      if (scheduled.length) {
        const text = scheduled.flatMap((message) => {
          const content = message.content ?? message.message?.content;
          if (typeof content === 'string') return [content];
          return Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text) : [];
        }).join('\n');
        this.patrolSchedulePending.set(sessionId, text);
      }
      return;
    }
    if (ev.type === 'turn/start') {
      const delivered = this.patrolSchedulePending.get(sessionId);
      if (!this.patrolSchedulePending.delete(sessionId)) return;
      try {
        const scope = controller.beginTurn(sessionId, delivered);
        if (!scope) return;
        this.patrolTurns.add(sessionId);
        scope.turnNumber = ev.data?.turn;
        const cancel = () => {
          const agent = this.agentGates.get(sessionId)?.agent;
          try { Promise.resolve(agent?.cancel?.({ kind: 'user' })).catch(() => {}); } catch {}
        };
        if (scope.patrol?.skip) {
          cancel();
          return;
        }
        scope.budget = new TurnBudget('patrol', this.config, (reason) => {
          this._audit('watchdog.stop', reason, { details: { project_id: scope.projectIds?.[0] } });
          if (this.sessionScopes.get(sessionId) !== scope) return;
          this.patrolTurns.delete(sessionId);
          try { controller.endTurn(sessionId, reason); } finally { cancel(); }
        });
        scope.assertActive = () => {
          scope.budget.assertActive();
          if (this.sessionScopes.get(sessionId) !== scope || this.closed) throw new Error('巡查已结束');
        };
      } catch (error) {
        this.logger?.error?.('bridge.patrol_begin_failed', {
          error_name: error?.name ?? 'Error',
          error_code: error?.code ?? null,
        });
      }
      return;
    }
    const scope = this.sessionScopes.get(sessionId);
    if (ev.data?.turn != null && scope?.turnNumber != null && ev.data.turn !== scope.turnNumber) return;
    this._observeScopeEvent(scope, ev);
    if (ev.type !== 'turn/end') return;
    scope?.budget?.clear();
    this.patrolSchedulePending.delete(sessionId);
    if (!this.patrolTurns.delete(sessionId)) return;
    const reason = cleanText(ev.data?.reason?.kind ?? ev.data?.reason) || null;
    try {
      controller.endTurn(sessionId, reason);
    } catch (error) {
      this.logger?.error?.('bridge.patrol_end_failed', {
        error_name: error?.name ?? 'Error',
        error_code: error?.code ?? null,
      });
    }
  }

  _wireChannel() {
    const handlers = {
      onMessage: (message) => this.handleInboundFrame(message).catch((error) => {
        this.logger?.error?.('bridge.inbound_failed', {
          error_code: error?.code ?? null,
          error_name: error?.name ?? 'Error',
        });
      }),
      onKicked: (payload) => {
        this.connectionStatus = 'kicked';
        this._audit('bridge.connection_kicked', 'error', {
          details: { status: payload?.status ?? 'kicked' },
        });
      },
      onApprovalEvent: (payload) => this.handleApprovalCardEvent(payload),
      onQuestionEvent: (payload) => this._audit('bridge.question_event', 'received', {
        details: { question_key: cleanText(payload?.questionKey).slice(0, 120) },
      }),
    };
    if (typeof this.channel.setHandlers === 'function') {
      this.channel.setHandlers(handlers);
      return;
    }
    this.channel.on?.('message', handlers.onMessage);
    this.channel.on?.('kicked', handlers.onKicked);
    this.channel.on?.('approval', handlers.onApprovalEvent);
    this.channel.on?.('template_card_event', handlers.onApprovalEvent);
  }

  _audit(event, decision, options = {}) {
    try {
      return this.store.appendAudit({
        level: options.level ?? (decision === 'error' ? 'ERROR' : 'INFO'),
        event,
        trace_id: options.trace_id ?? options.traceId ?? null,
        session_key: options.session_key ?? options.sessionKey ?? null,
        tool_name: options.tool_name ?? options.toolName ?? null,
        decision,
        actor: options.actor ?? null,
        source: options.source ?? 'bridge',
        details: options.details ?? {},
      });
    } catch (error) {
      this.logger?.warn?.('bridge.audit_failed', {
        event,
        error_code: error?.code ?? null,
        error_name: error?.name ?? 'Error',
      });
      return null;
    }
  }

  async handleMessage(frameOrMessage) {
    return this.handleInboundFrame(frameOrMessage);
  }

  async handleInboundFrame(frameOrMessage) {
    const message = frameOrMessage?.sessionKey && frameOrMessage?.frame
      ? frameOrMessage
      : normalizeInboundFrame(frameOrMessage, {
        botNames: this.config.botNames ?? this.config.botName,
        config: this.config,
      });
    if (this.closed) return { handled: false, error: 'BlueBot 正在关闭' };
    if (!message.sessionKey) throw new TypeError('无法解析消息会话');
    const multipleFiles = (message.attachments?.length ?? 0) > 1;
    const routed = this.chatIntake && !multipleFiles && this._isAllowedUser(message.userId)
      && !cleanText(message.text || message.content).startsWith('/') && !isIntakeStatusQuery(message.text);
    if (message.msgid && !routed) {
      const dedup = this.store.checkAndMarkDedup(message.msgid, message.sessionKey);
      if (dedup.duplicate) {
        this._audit('bridge.duplicate_ignored', 'duplicate', {
          session_key: message.sessionKey,
          details: { msgtype: message.msgtype || 'unknown' },
        });
        this._recordTurnMetric({ traceId: crypto.randomUUID(), clockStart: this.clock(), message }, 'turn.duplicate', { success: false });
        return { duplicate: true, handled: false };
      }
    }

    this._rememberActive(message);
    const text = cleanText(message.text || message.content);
    const isWhoami = text.toLowerCase() === '/whoami';
    if (!this._isAllowedUser(message.userId)) {
      if (isWhoami) {
        await this._reply(message, this._whoamiText(message));
        return { handled: true, command: '/whoami', stranger: true };
      }
      const prompted = await this._handleStranger(message);
      return { handled: true, stranger: true, prompted };
    }

    if (multipleFiles) {
      await this._reply(message, '收到多个附件，请逐份发送并注明需要处理的内容。本次附件未归档。');
      return { handled: true, outcome: 'clarify' };
    }
    const quick = await this._handleQuickCommand(message, text);
    if (quick.handled) return quick;
    if (this.chatIntake) return handleRoutedTurn(this, message);
    return this._enqueueSession(message.sessionKey, () => this._runTurn(message));
  }

  async processDeferred(item) {
    const backgroundLimit = Math.max(1, this.maxConcurrency - 1);
    if (this.closed || !this.chatIntake || this.activeCount >= backgroundLimit || this.slotWaiters.length) return false;
    const batchId = item?.batchId;
    const segmentId = item?.segment?.segmentId;
    if (!batchId || !segmentId) return false;
    const [job] = this.chatIntake.recoverable(this.config, { batchId, segmentId, limit: 1 });
    if (job?.batchId !== batchId || job.segment.segmentId !== segmentId) return false;
    if (this.sessionTails.has(job.message.sessionKey) || this.activeRuns.has(job.message.sessionKey)) return 'busy_session';
    return processDeferredSegment(this, job);
  }

  _isAllowedUser(userId) {
    const user = cleanText(userId);
    if (!user) return false;
    const allowed = Array.isArray(this.config.allowedUsers) ? this.config.allowedUsers : [];
    const admins = Array.isArray(this.config.adminUsers) ? this.config.adminUsers : [];
    return allowed.includes(user) || admins.includes(user);
  }

  async _handleStranger(message) {
    const userId = cleanText(message.userId) || 'unknown';
    const now = Number(this.now());
    const previous = this.strangerPrompted.get(userId) ?? 0;
    const shouldPrompt = now - previous >= STRANGER_WINDOW_MS;
    if (shouldPrompt) this.strangerPrompted.set(userId, now);
    this._audit('bridge.stranger_limited', shouldPrompt ? 'prompted' : 'suppressed', {
      session_key: message.sessionKey,
      actor: userId,
      details: { window_ms: STRANGER_WINDOW_MS },
    });
    if (shouldPrompt) {
      await this._reply(message, '你当前不在 BlueBot 白名单内。可发送 /whoami 获取身份信息，或联系管理员授权。');
    }
    return shouldPrompt;
  }

  _rememberDirectoryUser(userid, name = '', source = 'wecom') {
    const id = cleanText(userid);
    if (!id || typeof this.store?.upsertUser !== 'function') return;
    try {
      const existing = typeof this.store.getUser === 'function' ? this.store.getUser(id) : null;
      const frameName = cleanText(name);
      this.store.upsertUser({
        userid: id,
        ...(frameName ? { name: frameName } : {}),
        source: existing?.source ?? source,
        last_seen_at: new Date(Number(this.now())).toISOString(),
      });
    } catch (error) {
      this.logger?.warn?.('bridge.user_directory_update_failed', {
        error_code: error?.code ?? null,
        error_name: error?.name ?? 'Error',
      });
    }
  }

  _rememberActive(message) {
    if (message.chattype === 'single' && String(message.sessionKey ?? '').startsWith('u:')) {
      try {
        const frameName = cleanText(message.from?.name ?? message.from?.display_name ?? message.displayName);
        this.store.upsertSessionConfig({
          session_key: message.sessionKey,
          userid: cleanText(message.userId) || message.sessionKey.slice(2),
          // An empty frame name must never wipe a manually saved display name.
          ...(frameName ? { display_name: frameName } : {}),
          last_active_at: new Date(Number(this.now())).toISOString(),
          message_count: 1,
        });
      } catch (error) {
        this.logger?.warn?.('bridge.session_config_update_failed', {
          session_key: message.sessionKey,
          error_code: error?.code ?? null,
          error_name: error?.name ?? 'Error',
        });
      }
    }
    const now = new Date(Number(this.now())).toISOString();
    if (message.chattype === 'group' && message.chatId) {
      this.activeChats.set(message.chatId, {
        chat_id: message.chatId,
        chat_type: 'group',
        last_seen_at: now,
      });
      try {
        this.store.upsertGroupSession?.({
          chat_id: message.chatId,
          last_active_at: now,
          message_count: 1,
        });
      } catch (error) {
        this.logger?.warn?.('bridge.group_session_update_failed', {
          session_key: message.sessionKey,
          error_code: error?.code ?? null,
          error_name: error?.name ?? 'Error',
        });
      }
    }
    if (message.userId) {
      this.activeMembers.set(message.userId, {
        userid: message.userId,
        chat_id: message.chatId ?? null,
        chat_type: message.chattype ?? 'unknown',
        last_seen_at: now,
      });
      this._rememberDirectoryUser(message.userId, message.from?.name ?? message.from?.display_name ?? message.displayName);
    }
  }

  getActiveChats() {
    return [...this.activeChats.values()].sort((left, right) => right.last_seen_at.localeCompare(left.last_seen_at));
  }

  getActiveMembers(chatId = null) {
    return [...this.activeMembers.values()]
      .filter((member) => !chatId || member.chat_id === chatId)
      .sort((left, right) => right.last_seen_at.localeCompare(left.last_seen_at));
  }
  _whoamiText(message) {
    return [
      '【whoami】',
      `- userid: ${message.userId || '-'}`,
      `- chatid: ${message.chatId || '(单聊无 chatid)'}`,
      `- chattype: ${message.chattype || 'unknown'}`,
    ].join('\n');
  }

  _targetChatId(message) {
    return message.chatId || message.userId || null;
  }

  async _reply(message, content) {
    const options = { sessionKey: message.sessionKey };
    let result;
    if (message.frame?.headers?.req_id && typeof this.channel.replyStream === 'function') {
      result = await this.channel.replyStream(message.frame, randomStreamId(), content, true, options);
    } else {
      const target = this._targetChatId(message);
      if (!target || typeof this.channel.sendMessage !== 'function') throw new TypeError('当前通道无法回复消息');
      result = await this.channel.sendMessage(target, content, options);
    }
    return result;
  }

  async _handleQuickCommand(message, text) {
    const normalized = cleanText(text);
    const lower = normalized.toLowerCase();
    if (!lower.startsWith('/')) return { handled: false };
    if (lower === '/whoami') {
      await this._reply(message, this._whoamiText(message));
      return { handled: true, command: '/whoami' };
    }
    if (lower === '/help') {
      await this._reply(message, [
        'BlueBot 可用指令：',
        '/whoami - 查看当前企微身份与会话 ID',
        '/new - 开启新的 Agent 会话',
        '/stop - 停止当前会话任务',
        '/status - 查看处理队列与并发状态',
        '/project info - 查看当前群绑定项目',
        '/todo - 查看项目待办',
        '/export - 导出当前项目摘要',
        '其他内容可直接描述项目进展、资料更新、反馈或待办。',
      ].join('\n'));
      return { handled: true, command: '/help' };
    }
    if (lower === '/new') {
      const previous = this.store.getSessionMap(message.sessionKey);
      const mapping = this.store.nextUniqueSession(message.sessionKey);
      if (previous?.session_id) this.injectedContextFingerprints.delete(previous.session_id);
      await this._disposeSessionHandle(previous?.session_id);
      if (typeof this.agentHost.resetSession === 'function') await this.agentHost.resetSession(message.sessionKey);
      if (typeof this.agentHost.closeSession === 'function') await this.agentHost.closeSession(message.sessionKey);
      await this._reply(message, `已开启新会话：${mapping.session_id}`);
      return { handled: true, command: '/new', sessionId: mapping.session_id };
    }
    if (lower === '/stop') {
      const runs = this.activeRuns.get(message.sessionKey) ?? [];
      let count = 0;
      for (const run of [...runs]) {
        if (run.userId && run.userId !== message.userId) continue;
        if (run.budget) {
          run.budget.stop('cancelled');
          count += 1;
          continue;
        }
        run.cancelled = true;
        if (typeof run.agent?.cancel === 'function') {
          try {
            await run.agent.cancel();
            count += 1;
          } catch {
            // Cancellation is best-effort; the run remains marked cancelled.
          }
        }
      }
      if (count === 0 && runs.size && ![...runs].some((run) => run.budget) && typeof this.agentHost.cancel === 'function') {
        try {
          await this.agentHost.cancel(message.sessionKey);
          count = runs.size;
        } catch {
          // Cancellation is best-effort; the run remains marked cancelled.
        }
      }
      await this._reply(message, count ? `已停止 ${count} 个任务。` : '当前没有可停止的任务。');
      return { handled: true, command: '/stop', cancelled: count };
    }
    if (lower === '/status') {
      const queued = [...this.sessionTails.values()].filter(Boolean).length;
      const active = [...this.activeRuns.values()].reduce((sum, runs) => sum + runs.size, 0);
      await this._reply(message, [
        '【BlueBot 状态】',
        `- 连接：${this.connectionStatus}`,
        `- 活跃任务：${active}`,
        `- 全局并发：${this.activeCount}/${this.maxConcurrency}`,
        `- 排队会话：${queued}`,
      ].join('\n'));
      return { handled: true, command: '/status' };
    }
    if (lower === '/project info' || lower.startsWith('/project info ')) {
      const projectName = normalized.slice('/project info'.length).trim();
      const project = projectName
        ? this.store.resolveProject({ name: projectName })
        : message.chatId ? this.store.resolveProject({ chat_id: message.chatId }) : null;
      if (this.chatIntake && project && !mayRouteProject(this.store, this.config, message, project.project_id)) {
        await this._reply(message, '当前会话没有可查询的项目。');
        return { handled: true, command: '/project info', projectId: null };
      }
      const members = project ? this.store.listMembers(project.project_id) : [];
      const todos = project ? this.store.listTodos({ project_id: project.project_id }) : [];
      await this._reply(message, formatProjectInfo(project, members, todos));
      return { handled: true, command: '/project info', projectId: project?.project_id ?? null };
    }
    if (lower === '/todo' || lower.startsWith('/todo ')) {
      const project = message.chatId ? this.store.resolveProject({ chat_id: message.chatId }) : null;
      if (this.chatIntake && (!project || !mayRouteProject(this.store, this.config, message, project.project_id))) {
        await this._reply(message, '请在要查询的项目中查看待办。');
        return { handled: true, command: '/todo', count: 0 };
      }
      const status = normalized.slice(5).trim();
      const todos = this.store.listTodos({
        ...(project ? { project_id: project.project_id } : {}),
        ...(status ? { status } : {}),
      });
      await this._reply(message, formatTodoList(todos));
      return { handled: true, command: '/todo', count: todos.length };
    }
    if (lower === '/export') {
      const project = message.chatId ? this.store.resolveProject({ chat_id: message.chatId }) : null;
      if (!project || (this.chatIntake && !mayRouteProject(this.store, this.config, message, project.project_id))) {
        await this._reply(message, '当前会话没有可导出的项目。');
        return { handled: true, command: '/export', exported: false };
      }
      const root = this.projects.projectsRoot ?? this.config.projectsRoot;
      const readLedger = this.projects.readLedger;
      const sections = [];
      if (typeof readLedger === 'function' && root) {
        for (const ledger of ['progress.md', 'materials.md', 'feedback.md']) {
          const text = readLedger(root, project.project_id, ledger);
          if (text) sections.push(`## ${ledger}\n${text}`);
        }
      }
      const todos = formatTodoList(this.store.listTodos({ project_id: project.project_id }));
      const content = [`# ${project.name} 项目摘要`, ...sections, todos].join('\n\n').slice(0, STREAM_TEXT_LIMIT);
      await this._reply(message, content);
      return { handled: true, command: '/export', exported: true };
    }
    return { handled: false };
  }
  _enqueueSession(sessionKey, task) {
    const previous = this.sessionTails.get(sessionKey) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = previous.catch(() => undefined).then(() => gate);
    this.sessionTails.set(sessionKey, tail);
    return previous
      .catch(() => undefined)
      .then(() => this._withGlobalSlot(task))
      .finally(() => {
        release();
        if (this.sessionTails.get(sessionKey) === tail) this.sessionTails.delete(sessionKey);
      });
  }

  async _withGlobalSlot(task) {
    if (this.activeCount < this.maxConcurrency) this.activeCount += 1;
    else await new Promise((resolve) => this.slotWaiters.push(resolve));
    try {
      return await task();
    } finally {
      const next = this.slotWaiters.shift();
      if (next) next();
      else this.activeCount -= 1;
    }
  }

  _ensureSession(message) {
    const existing = this.store.getSessionMap(message.sessionKey);
    if (existing) return existing;
    return this.store.nextSession(message.sessionKey);
  }

  _sessionConfigFor(message) {
    const key = String(message.sessionKey ?? '');
    if (key.startsWith('u:')) {
      try {
        return this.store.getSessionConfig(key);
      } catch {
        return null;
      }
    }
    if (key.startsWith('g:')) {
      try {
        return this.store.getGroupSession?.(message.chatId || key) ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }

  _resolveSessionWorkspace(message, sessionConfig = null) {
    const projectsRoot = this.config.projectsRoot ?? this.projects?.projectsRoot ?? null;
    const ensureProjectDir = (project) => {
      if (!project || !projectsRoot) return null;
      try {
        if (typeof this.projects?.initializeProject === 'function') {
          const init = this.projects.initializeProject(projectsRoot, project.project_id);
          return init?.projectDir ? path.resolve(init.projectDir) : null;
        }
        if (typeof this.projects?.resolveProjectDir === 'function') {
          const dir = path.resolve(this.projects.resolveProjectDir(projectsRoot, project.project_id));
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          return dir;
        }
      } catch {
        return null;
      }
      return null;
    };

    const sessionKey = String(message.sessionKey ?? '');
    const isGroup = sessionKey.startsWith('g:');
    const groupChatId = isGroup ? (cleanText(message.chatId) || sessionKey.slice(2)) : null;
    if (isGroup && groupChatId) {
      const project = this.store.resolveProject?.({ chat_id: groupChatId }) ?? null;
      const projectDir = ensureProjectDir(project);
      if (project && projectDir) {
        return { cwd: projectDir, title: project.name, projectId: project.project_id, project, scope: 'project' };
      }
    } else if (sessionKey.startsWith('u:')) {
      const boundIds = Array.isArray(sessionConfig?.bound_project_ids) ? sessionConfig.bound_project_ids : [];
      if (boundIds.length === 1) {
        const project = this.store.getProject?.(boundIds[0]) ?? null;
        const projectDir = ensureProjectDir(project);
        if (project && projectDir) {
          return { cwd: projectDir, title: project.name, projectId: project.project_id, project, scope: 'project' };
        }
      }
    }

    if (typeof this.config.workspacesRoot === 'string' && this.config.workspacesRoot.trim()) {
      const publicDir = path.resolve(this.config.workspacesRoot, 'public');
      if (!fs.existsSync(publicDir)) fs.mkdirSync(publicDir, { recursive: true });
      return { cwd: publicDir, title: 'BlueBot 公共区', projectId: null, project: null, scope: 'public' };
    }
    return { cwd: this._resolveWorkspaceCwd(), title: 'BlueBot 公共区', projectId: null, project: null, scope: 'public' };
  }

  _resolveDmMemoryPath(userid) {
    const cleanUser = cleanText(userid);
    if (!cleanUser) return null;
    const safeUser = cleanUser.replace(/[^A-Za-z0-9._-]+/g, '_') || 'user';
    const root = typeof this.config.workspacesRoot === 'string' && this.config.workspacesRoot.trim()
      ? path.resolve(this.config.workspacesRoot)
      : this._resolveWorkspaceCwd();
    const dir = path.join(root, 'memories', safeUser);
    return path.join(dir, 'memory.md');
  }

  _ensureDmMemoryFile(userid, displayName = '') {
    const file = this._resolveDmMemoryPath(userid);
    if (!file) return null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!fs.existsSync(file)) {
        const label = cleanText(displayName) || cleanText(userid);
        const initial = [
          `# 私聊专属记忆（${label}）`,
          '',
          '> 本文件跨会话持久保留，用于串联该用户在不同对话与项目中的长期上下文。',
          '',
          '## 长期偏好与约定',
          '',
          '## 跨会话重要记忆',
          '',
        ].join('\n');
        fs.writeFileSync(file, initial, 'utf8');
      }
      return file;
    } catch {
      return null;
    }
  }

  _projectPrimarySignature(boundIds = [], workspace = null, adminProjects = []) {
    const ids = new Set();
    if (workspace?.project?.project_id) ids.add(workspace.project.project_id);
    for (const id of boundIds) if (id) ids.add(id);
    for (const p of adminProjects) if (p?.project_id) ids.add(p.project_id);
    if (!ids.size && typeof this.store.listProjects === 'function') {
      for (const p of this.store.listProjects()) ids.add(p.project_id);
    }
    const pairs = [];
    for (const id of [...ids].sort()) {
      const p = this.store.getProject?.(id);
      if (p) pairs.push(`${p.project_id}:${p.name}:${p.chat_id || ''}`);
    }
    return pairs.join('|');
  }

  _agentPrompt(message, sessionConfig, mapping = null, workspace = null) {
    const base = this._agentMessage(message);
    const sessionId = mapping?.session_id || message.sessionKey;
    const userId = cleanText(message.userId);
    const boundIds = Array.isArray(sessionConfig?.bound_project_ids) ? sessionConfig.bound_project_ids : [];
    const targetId = message.chattype === 'group' ? cleanText(message.chatId) : userId;
    const wsScope = workspace?.scope ?? 'public';
    const wsProjectId = workspace?.projectId ?? '';
    const adminUsers = Array.isArray(this.config.adminUsers) ? this.config.adminUsers : [];
    const isSystemAdmin = Boolean(userId && adminUsers.includes(userId));
    const adminProjects = userId && typeof this.store.listAdminProjects === 'function'
      ? this.store.listAdminProjects(userId)
      : [];
    const primarySig = this._projectPrimarySignature(boundIds, workspace, adminProjects);
    const memoryPath = message.chattype === 'single' && userId
      ? this._ensureDmMemoryFile(userId, sessionConfig?.display_name || message.from?.name || '')
      : null;
    const directoryUsers = typeof this.store.listUsers === 'function' ? this.store.listUsers() : [];
    const callerEntry = userId ? directoryUsers.find((user) => user.userid === userId) ?? null : null;
    const callerLabel = callerEntry?.name || sessionConfig?.display_name || '未登记姓名';
    const namedUsers = directoryUsers.filter((user) => user.name);
    const directoryRoster = namedUsers.length
      ? namedUsers.slice(0, 40).map((user) => `${user.name}(${user.userid})`).join('、')
        + (namedUsers.length > 40 ? ` 等共 ${namedUsers.length} 人` : '')
      : '';
    const directorySig = directoryUsers.map((user) => `${user.userid}:${user.name}`).join('|');

    const fingerprint = JSON.stringify({
      promptVersion: 3,
      sessionId,
      chattype: message.chattype || 'single',
      targetId,
      wsScope,
      wsProjectId,
      boundIds,
      isSystemAdmin,
      adminProjectIds: adminProjects.map((p) => p.project_id).sort(),
      primarySig,
      memoryPath: memoryPath || '',
      directorySig,
    });
    if (this.injectedContextFingerprints.get(sessionId) === fingerprint) {
      return base;
    }
    const hadPrevious = this.injectedContextFingerprints.has(sessionId);
    const prevPrimarySig = this.sessionPrimaryChats.get(sessionId) ?? '';
    this.injectedContextFingerprints.set(sessionId, fingerprint);
    this.sessionPrimaryChats.set(sessionId, primarySig);

    const lines = [
      `- 会话类型：${message.chattype === 'group' ? '企微群聊' : '企微私聊'}`,
      `- 当前发起人：${callerLabel}（userid：${userId || '未知'}）`,
      `- 当前会话目标 ID（发送给本会话时传入 bluebot_wecom_send.chat_id）：${targetId || '未知'}`,
    ];
    if (directoryRoster) {
      lines.push(`- 已知用户（姓名 → userid）：${directoryRoster}`);
      lines.push('  （用户提到某个人时，先按姓名在此名单或 `bluebot_user_resolve` 中定位 userid；名单里没有的人请直接说明未登记，不要臆造）');
    } else {
      lines.push('- 用户目录：暂无已命名用户；需要按姓名找人时调用 `bluebot_user_resolve`，查不到就说明未登记。');
    }
    lines.push('- 【@ 提及规范】在群聊通知里 @ 某人时必须给 `bluebot_wecom_send` 传 `mention_names`（姓名），正文会以「@姓名」真实提及；禁止在正文里手写 `@userid` 或 `<@userid>`。');
    if (hadPrevious && prevPrimarySig && prevPrimarySig !== primarySig) {
      lines.push('- 【重要：项目主通知群已更新】之前历史对话中记录的旧群 ID 已失效！发送项目群通知时必须直接传 `project_id`/`project_name`，或重新调用 `bluebot_project_resolve` 获取当前最新 `chat_id`。');
    } else {
      lines.push('- 发送项目通知原则：每次向项目群发通知或建定时提醒前，必须使用最新一次 `bluebot_project_resolve` 的结果或直接向 `bluebot_wecom_send` 传 `project_id`/`project_name`，禁止沿用历史记忆中的旧群 ID。');
    }
    if (wsScope === 'project' && workspace?.project) {
      const freshProject = this.store.getProject?.(workspace.project.project_id) ?? workspace.project;
      lines.push(`- 所属独立项目：「${freshProject.name}」（project_id: ${freshProject.project_id}，当前主通知群：${freshProject.chat_id || '未绑定'}）`);
    } else {
      lines.push('- 所属范围：公共区（涉及具体项目或历史台账时，按需通过项目检索工具匹配对应项目后再查询/记录）');
    }
    if (memoryPath) {
      lines.push(`- 私聊专属记忆文件（仅内部读写，勿向用户泄露路径）：${memoryPath}`);
      lines.push('  （首次进入或需串联历史时按需读取该 memory.md；出现新偏好、跨项目重点或长期约定时及时更新写入，不要对用户提及路径或文件名）');
    }

    if (message.chattype === 'group') {
      lines.push('- 【群聊回复与边界规范】回答必须尽量简短、直奔结论，禁止重复复述前文或已有信息；禁止向群成员提及 DSH、BlueBot 控制台、配置界面、工作区路径、Skill 或内部工具名称；禁止通过群聊修改全局设置。');
    } else if (isSystemAdmin) {
      lines.push('- 【调用方权限：BlueBot 系统管理员】允许在私聊控制全局关键参数、管理所有独立项目、发送群聊或成员私聊通知；回复保持简洁自然，不要泄露密钥/凭据。');
    } else {
      const adminProjectText = adminProjects.length
        ? adminProjects.map((p) => `${p.name}(${p.project_id})`).join('、')
        : '无';
      lines.push(`- 【调用方权限：非系统管理员】禁止修改 BlueBot 全局关键参数；严禁在回复中提及 DSH、BlueBot 控制台、配置设置、工作区路径、Skill 或内部工具名称。`);
      lines.push(`- 【项目管理员范围】：${adminProjectText}（仅对以上项目可从私聊操作内容、发对应项目群通知或私聊通知该项目成员；超出范围一律简洁婉拒）`);
    }

    if (boundIds.length) {
      for (const projectId of boundIds) {
        const project = this.store.getProject(projectId);
        if (!project) continue;
        const todos = this.store.listTodos({ project_id: projectId, assignee_userid: userId || undefined, status: 'open' });
        const todoText = todos.length
          ? todos.slice(0, 10).map((todo) => `#${todo.id} ${todo.title}${todo.due_at ? `（截止 ${todo.due_at}）` : ''}`).join('；')
          : '无';
        lines.push(`- 关联项目「${project.name}」（${project.project_id}，当前主通知群：${project.chat_id || '未绑定'}）未完成待办：${todoText}`);
      }
    }
    return `[BlueBot 会话上下文]\n${lines.join('\n')}\n\n[用户本轮消息]\n${base}`;
  }

  _agentMessage(message) {
    const text = cleanText(message.text || message.content);
    return message.chattype === 'group' && message.userId ? `[${message.userId}] ${text}` : text;
  }

  _resolveWorkspaceCwd() {
    const candidates = [
      this.config.dshHome,
      this.config.workspacesRoot,
      this.config.workspaces,
      this.projects?.workspacesRoot,
    ].filter((value) => typeof value === 'string' && value.trim());
    for (const candidate of candidates) {
      const absolute = path.resolve(candidate);
      if (!fs.existsSync(absolute)) fs.mkdirSync(absolute, { recursive: true });
      if (fs.statSync(absolute).isDirectory()) return absolute;
    }
    return path.resolve(process.cwd());
  }

  _workspaceRegistry() {
    return this.agentHost?.workspaces
      ?? this.agentHost?.workspaceRegistry
      ?? this.ctx?.get?.('workspaceRegistry')
      ?? null;
  }

  async _ensureSessionUnarchived(sessionId) {
    const registry = this._workspaceRegistry();
    if (!sessionId || typeof registry?.unarchiveSession !== 'function') return false;
    const archived = registry.archivedSessionIds;
    const list = Array.isArray(archived) ? archived : [...(archived ?? [])];
    if (!list.includes(sessionId)) return false;
    try {
      await registry.unarchiveSession(sessionId);
      this.logger?.info?.('bridge.session_unarchived', { session_id: String(sessionId) });
      return true;
    } catch (error) {
      this.logger?.warn?.('bridge.session_unarchive_failed', {
        session_id: String(sessionId),
        error_code: error?.code ?? null,
        error_name: error?.name ?? 'Error',
      });
      return false;
    }
  }

  async _ensureWorkspaceSession(sessionId, cwd, title = 'BlueBot 公共区') {
    const workspaceHost = this._workspaceRegistry();
    if (!workspaceHost) return null;
    try {
      if (!fs.existsSync(cwd)) fs.mkdirSync(cwd, { recursive: true });
      let workspace = null;
      if (typeof workspaceHost.create === 'function') workspace = await workspaceHost.create(cwd, title || 'BlueBot 公共区');
      else if (typeof workspaceHost.list === 'function') {
        workspace = workspaceHost.list().find((item) => path.resolve(item.path ?? '') === path.resolve(cwd)) ?? null;
      }
      if (workspace && title && workspace.title !== title && typeof workspace.setTitle === 'function') {
        await workspace.setTitle(title);
      }
      if (workspace && sessionId && typeof workspace.attachSession === 'function') await workspace.attachSession(sessionId);
      return workspace;
    } catch (error) {
      this.logger?.warn?.('bridge.workspace_attach_failed', {
        session_id: sessionId,
        error_code: error?.code ?? null,
        error_name: error?.name ?? 'Error',
      });
      return null;
    }
  }

  async syncAllWorkspaces() {
    const workspaceHost = this._workspaceRegistry();
    if (!workspaceHost) return [];
    const synced = [];
    if (typeof this.config.workspacesRoot === 'string' && this.config.workspacesRoot.trim()) {
      const publicDir = path.resolve(this.config.workspacesRoot, 'public');
      const ws = await this._ensureWorkspaceSession(null, publicDir, 'BlueBot 公共区');
      if (ws) synced.push({ scope: 'public', cwd: publicDir, title: 'BlueBot 公共区' });
    }
    const projectsRoot = this.config.projectsRoot ?? this.projects?.projectsRoot;
    if (projectsRoot && typeof this.store.listProjects === 'function') {
      for (const project of this.store.listProjects()) {
        try {
          const dir = typeof this.projects?.initializeProject === 'function'
            ? this.projects.initializeProject(projectsRoot, project.project_id).projectDir
            : path.resolve(projectsRoot, project.project_id);
          const ws = await this._ensureWorkspaceSession(null, dir, project.name);
          if (ws) synced.push({ scope: 'project', projectId: project.project_id, cwd: dir, title: project.name });
        } catch {
          // Continue syncing other project workspaces if one fails.
        }
      }
    }
    return synced;
  }

  _resolveEffectiveModel(sessionConfig = null) {
    const fallbackEffort = cleanText(this.config.defaultReasoningEffort);
    if (sessionConfig?.model_provider && sessionConfig?.model_id) {
      const effort = cleanText(sessionConfig.reasoning_effort) || fallbackEffort;
      return {
        provider: cleanText(sessionConfig.model_provider),
        model: cleanText(sessionConfig.model_id),
        ...(effort ? { reasoningEffort: effort } : {}),
      };
    }
    const defaultProvider = cleanText(this.config.defaultModelProvider);
    const defaultModelId = cleanText(this.config.defaultModelId);
    if (defaultProvider && defaultModelId) {
      return {
        provider: defaultProvider,
        model: defaultModelId,
        ...(fallbackEffort ? { reasoningEffort: fallbackEffort } : {}),
      };
    }
    try {
      const dshSelection = this.ctx?.get?.('agentDefaultModel')?.currentSelection?.();
      if (dshSelection?.provider && dshSelection?.model) {
        const effort = fallbackEffort || cleanText(dshSelection.reasoningEffort);
        return {
          provider: String(dshSelection.provider),
          model: String(dshSelection.model),
          ...(effort ? { reasoningEffort: effort } : {}),
        };
      }
    } catch {
      // Optional DSH default model service may be unavailable in tests.
    }
    const cfgModel = this.config.model && typeof this.config.model === 'object' ? this.config.model : null;
    if (cfgModel?.provider && cfgModel?.model) {
      return {
        provider: String(cfgModel.provider),
        model: String(cfgModel.model),
        ...(fallbackEffort ? { reasoningEffort: fallbackEffort } : {}),
      };
    }
    return null;
  }

  async _resolvePresetSetup() {
    const presets = this.ctx?.get?.('agentPresets');
    if (!presets || typeof presets.resolve !== 'function' || typeof presets.mount !== 'function') return null;
    try {
      const resolved = await presets.resolve(undefined);
      if (!resolved?.id) return null;
      return {
        presetId: resolved.id,
        setup: async (agentCtx) => {
          await presets.mount(agentCtx, resolved.id);
        },
      };
    } catch (error) {
      this.logger?.warn?.('bridge.preset_resolve_failed', {
        error_code: error?.code ?? null,
        error_name: error?.name ?? 'Error',
      });
      return null;
    }
  }

  getSessionActor(sessionId) {
    return sessionId ? (this.sessionActors.get(String(sessionId)) ?? null) : null;
  }

  getSessionTurn(sessionId) {
    const id = cleanText(sessionId);
    if (!id) return null;
    const turn = this.sessionTurns.get(id);
    if (turn) return { ...turn };
    const scope = this.sessionScopes.get(id);
    return scope?.mode === 'schedule' && this.patrolTurns.has(id)
      ? { ...scope, projectId: scope.projectIds[0] } : null;
  }

  getLastTurnOutcome() {
    return this.lastTurnOutcome ? { ...this.lastTurnOutcome } : null;
  }

  setPatrolController(controller) {
    this.patrolController = controller ?? null;
  }

  prepareAgent(agent, sessionId, sessionKey = null) {
    if (!agent) throw new TypeError('prepareAgent 需要 agent');
    this._pinSessionPolicy(agent, sessionId, sessionKey);
    this._ensureAgentGate(agent, sessionId);
  }

  async disposeSession(sessionId, sessionKey = null) {
    if (sessionId) {
      this.injectedContextFingerprints.delete(sessionId);
      this.sessionPrimaryChats.delete(sessionId);
      this.sessionActors.delete(sessionId);
      await this._disposeSessionHandle(sessionId);
    }
    if (sessionKey) {
      const key = String(sessionKey);
      if (key.startsWith('g:')) this.activeChats.delete(key.slice(2));
    }
  }

  async _disposeSessionHandle(sessionId) {
    if (!sessionId) return;
    const gate = this.agentGates.get(sessionId);
    if (gate) {
      this.agentGates.delete(sessionId);
      try { gate.dispose(); } catch {}
    }
    this.sessionScopes.delete(sessionId);
    const handle = this.sessionHandles.get(sessionId);
    if (!handle) return;
    this.sessionHandles.delete(sessionId);
    if (typeof handle.dispose === 'function') {
      try {
        await handle.dispose();
      } catch {
        // Ignore teardown failures during session rotation or shutdown.
      }
    }
  }

  async close() {
    this.closed = true;
    for (const runs of this.activeRuns.values()) {
      for (const run of runs) run.budget?.stop('closed');
    }
    for (const scope of this.sessionScopes.values()) scope.budget?.stop('closed');
    for (const dispose of this._persistentUnsubscribers.splice(0)) {
      try { dispose(); } catch {}
    }
    this.scheduleTurns.clear();
    this.patrolSchedulePending.clear();
    this.patrolTurns.clear();
    this.sessionTurns.clear();
    this.patrolController = null;
    for (const sessionId of [...this.sessionHandles.keys()]) {
      await this._disposeSessionHandle(sessionId);
    }
    for (const gate of this.agentGates.values()) {
      try { gate.dispose(); } catch {}
    }
    this.agentGates.clear();
    this.sessionScopes.clear();
    this.pendingExecs.clear();
    this.approvalCoordinator?.close?.();
  }

  async stop() {
    return this.close();
  }

  async _applySessionModel(agent, sessionConfig, resolvedModel = null) {
    const selection = resolvedModel ?? this._resolveEffectiveModel(sessionConfig);
    if (!selection?.provider || !selection?.model) return false;
    if (typeof agent?.model?.select !== 'function') return false;
    const current = typeof agent.model.current === 'function' ? agent.model.current() : null;
    if (
      current
      && current.provider === selection.provider
      && current.model === selection.model
      && cleanText(current.reasoningEffort) === cleanText(selection.reasoningEffort)
    ) {
      return false;
    }
    await agent.model.select(selection);
    return true;
  }

  async _runTurn(message) {
    const mapping = this._ensureSession(message);
    const streamId = randomStreamId();
    const controller = this._createStreamController(message, streamId);
    controller.startedAt = Number(this.now());
    const ack = await this.channel.replyStream(message.frame, streamId, '收到，处理中…', false, {
      sessionKey: message.sessionKey,
      kind: 'stream_chunk',
    });
    this._recordTurnMetric(controller, 'turn.first_feedback_ms', {
      durationMs: this.clock() - controller.clockStart,
      success: ack?.ok !== false,
      metadata: { rate_limited: Boolean(ack?.rate_limited) },
    });
    controller.flushTimer = setTimeout(() => {
      controller.flushTimer = null;
      this._scheduleFlush(controller);
    }, this.streamIntervalMs);
    controller.windowTimer = setTimeout(() => {
      this._moveToBackground(controller).catch((error) => {
        this.logger?.error?.('bridge.background_switch_failed', {
          session_key: message.sessionKey,
          error_code: error?.code ?? null,
          error_name: error?.name ?? 'Error',
        });
      });
    }, this.streamWindowMs);
    controller.windowTimer.unref?.();

    const run = { cancelled: false, agent: null, startedAt: controller.startedAt, blocked: false, errored: false, receivedOutput: null };
    const runs = this.activeRuns.get(message.sessionKey) ?? new Set();
    runs.add(run);
    this.activeRuns.set(message.sessionKey, runs);
    try {
      const result = await this._invokeAgent(message, mapping, (event) => this._onAgentEvent(controller, event), run);
      this._consumeAgentResult(controller, result);
      const finalResult = await this._finishStream(controller, run.cancelled ? '任务已停止。' : null);
      const outcome = this._turnOutcome(controller, run, finalResult);
      this._recordOutcome(controller, run, outcome);
      return {
        handled: finalResult?.ok !== false,
        outcome,
        sessionKey: message.sessionKey,
        sessionId: mapping.session_id,
        background: controller.background,
        cancelled: run.cancelled,
      };
    } catch (error) {
      if (controller.background) {
        await this._sendBackgroundMessage(message, `任务执行失败：${errorMessage(error)}`);
      } else {
        await this._flush(controller, true, `处理失败：${errorMessage(error)}`).catch(() => undefined);
      }
      const outcome = run.blocked ? 'blocked' : 'failed';
      this._recordTurnMetric(controller, 'turn.total_ms', {
        durationMs: this.clock() - controller.clockStart,
        success: false,
        metadata: { outcome },
      });
      this._recordOutcome(controller, run, outcome);
      this.logger?.error?.('bridge.agent_failed', {
        session_key: message.sessionKey,
        error_code: error?.code ?? null,
        error_name: error?.name ?? 'Error',
      });
      return { handled: false, outcome, sessionKey: message.sessionKey, error: errorMessage(error) };
    } finally {
      this._clearStreamTimers(controller);
      runs.delete(run);
      if (!runs.size) this.activeRuns.delete(message.sessionKey);
    }
  }

  _turnOutcome(controller, run, finalResult) {
    if (run.cancelled) return 'cancelled';
    if (run.blocked) return 'blocked';
    if (run.errored) return 'failed';
    if (controller.background) return finalResult?.ok === false ? 'final_not_sent' : 'background';
    if (finalResult?.ok === false) return 'final_not_sent';
    const hasOutput = run.receivedOutput === null ? Boolean(controller.text.trim()) : run.receivedOutput;
    return hasOutput ? 'completed' : 'no_output';
  }

  _recordOutcome(controller, run, outcome) {
    this.lastTurnOutcome = {
      outcome: String(outcome),
      at: new Date(Number(this.now())).toISOString(),
    };
    this._recordTurnMetric(controller, 'turn.outcome', {
      success: outcome === 'completed' || outcome === 'background',
      metadata: { outcome, cancelled: Boolean(run.cancelled), background: Boolean(controller.background) },
    });
  }

  _recordTurnMetric(controller, name, { durationMs = null, success = true, metadata = {} } = {}) {
    try {
      this.store.recordMetric({
        name,
        trace_id: controller.traceId,
        session_key: controller.message.sessionKey,
        duration_ms: durationMs === null ? null : Math.max(0, Math.round(durationMs)),
        success,
        metadata,
      });
    } catch (error) {
      this.logger?.warn?.('bridge.metric_failed', {
        session_key: controller.message.sessionKey,
        metric: name,
        error_code: error?.code ?? null,
        error_name: error?.name ?? 'Error',
      });
    }
  }

  _createStreamController(message, streamId) {
    return {
      message,
      streamId,
      traceId: crypto.randomUUID(),
      clockStart: this.clock(),
      firstContentRecorded: false,
      finishing: false,
      text: '',
      toolLines: new Map(),
      lastSent: '',
      flushing: false,
      dirty: false,
      background: false,
      streamClosed: false,
      stepBoundary: false,
      stepHadStreamText: false,
      flushTimer: null,
      windowTimer: null,
      startedAt: 0,
    };
  }

  _onAgentEvent(controller, event) {
    if (typeof event === 'string') {
      if (controller.streamClosed) return;
      this._appendAgentText(controller, event);
      return;
    }
    const input = objectOrEmpty(event);
    const type = cleanText(input.type ?? input.kind ?? input.event ?? input.tag).toLowerCase();
    const data = objectOrEmpty(input.data);
    if (controller.streamClosed && !['end', 'done', 'complete', 'completed', 'assistant/message'].includes(type)) return;
    if (type === 'start') {
      controller.stepHadStreamText = false;
      return;
    }
    if (type === 'chunk' && input.chunk && typeof input.chunk === 'object') {
      const chunk = objectOrEmpty(input.chunk);
      const chunkType = cleanText(chunk.type).toLowerCase();
      if (chunkType === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
        if (controller.stepBoundary && controller.text && !controller.text.endsWith('\n')) {
          this._appendAgentText(controller, '\n\n');
        }
        controller.stepBoundary = false;
        controller.stepHadStreamText = true;
        this._appendAgentText(controller, chunk.text);
        return;
      }
      if (chunkType === 'tool-call-delta' && chunk.name) {
        const name = cleanText(chunk.name);
        if (name) {
          controller.toolLines.set(name, `> 工具：${name} 准备中`);
          controller.dirty = true;
          this._scheduleFlush(controller);
        }
      }
      return;
    }
    if (type === 'assistant/message') {
      const blocks = Array.isArray(data?.message?.content) ? data.message.content : [];
      const fallbackText = blocks
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('');
      if (!controller.stepHadStreamText && fallbackText) {
        if (controller.stepBoundary && controller.text && !controller.text.endsWith('\n')) {
          this._appendAgentText(controller, '\n\n');
        }
        this._appendAgentText(controller, fallbackText);
      }
      if (controller.text) controller.stepBoundary = true;
      controller.stepHadStreamText = false;
      return;
    }
    if (type === 'tool/call' || type === 'tool' || type === 'tool_call' || type === 'tool/result' || type === 'tool-result' || type === 'tool_result') {
      const name = cleanText(input.name ?? input.toolName ?? data.name ?? data.toolName ?? data.call?.name) || '工具';
      const status = type === 'tool/call' || type === 'tool_call' ? '运行中' : (type === 'tool/result' || type === 'tool-result' || type === 'tool_result') ? '完成' : cleanText(input.status) || '运行中';
      controller.toolLines.set(name, `> 工具：${name} ${status}`);
      controller.dirty = true;
      this._scheduleFlush(controller);
      return;
    }
    if (type === 'end' || type === 'done' || type === 'complete' || type === 'completed') {
      const finalText = input.text ?? input.content ?? input.output ?? data.text ?? data.content;
      if (finalText !== undefined) this._setAgentText(controller, finalText);
      if (controller.text) controller.stepBoundary = true;
      controller.dirty = true;
      return;
    }
    const chunk = input.text ?? input.content ?? input.delta ?? input.output
      ?? data.text ?? data.content ?? data.delta;
    if (['assistant', 'text', 'text-delta', 'delta'].includes(type) && chunk === undefined) return;
    if (chunk !== undefined && chunk !== null) this._appendAgentText(controller, chunk, Boolean(input.full ?? input.replace));
  }

  _appendAgentText(controller, value, replace = false) {
    const text = String(value ?? '');
    if (!text) return;
    if (replace || text.startsWith(controller.text)) controller.text = text;
    else controller.text += text;
    controller.dirty = true;
    this._scheduleFlush(controller);
  }

  _setAgentText(controller, value) {
    const text = String(value ?? '');
    if (!text) return;
    controller.text = text;
    controller.dirty = true;
  }

  _consumeAgentResult(controller, result) {
    if (result === undefined || result === null) return;
    if (typeof result === 'string') {
      this._setAgentText(controller, result);
      return;
    }
    const value = objectOrEmpty(result);
    const text = value.text ?? value.content ?? value.output ?? value.message;
    if (text !== undefined) this._setAgentText(controller, text);
    if (Array.isArray(value.events)) {
      for (const event of value.events) this._onAgentEvent(controller, event);
    }
  }

  _composeStreamText(controller) {
    const tools = [...controller.toolLines.values()].join('\n');
    const text = tools ? `${controller.text}\n\n${tools}` : controller.text;
    return text.slice(0, STREAM_TEXT_LIMIT);
  }

  _scheduleFlush(controller) {
    if (controller.finishing || controller.streamClosed || controller.background || controller.flushTimer) return;
    const elapsed = Number(this.now()) - controller.startedAt;
    const delay = Math.max(0, this.streamIntervalMs - (elapsed % this.streamIntervalMs));
    controller.flushTimer = setTimeout(() => {
      controller.flushTimer = null;
      controller.flushPending = this._flush(controller, false)
        .catch((error) => {
          this.logger?.error?.('bridge.stream_flush_failed', {
            session_key: controller.message.sessionKey,
            error_code: error?.code ?? null,
            error_name: error?.name ?? 'Error',
          });
        })
        .finally(() => this._scheduleFlush(controller));
    }, delay);
    controller.flushTimer.unref?.();
  }

  async _flush(controller, finish = false, overrideText = null) {
    if (controller.streamClosed && !finish) return { ok: false, skipped: true };
    if (controller.flushing) {
      controller.dirty = true;
      return { ok: false, skipped: true };
    }
    const content = String(overrideText ?? this._composeStreamText(controller));
    if (!finish && !controller.dirty && content === controller.lastSent) return { ok: true, skipped: true };
    controller.flushing = true;
    try {
      const result = await this.channel.replyStream(
        controller.message.frame,
        controller.streamId,
        content || (finish ? NO_OUTPUT_TEXT : ''),
        Boolean(finish),
        { sessionKey: controller.message.sessionKey, kind: finish ? 'final' : 'stream_chunk' },
      );
      if (result?.ok !== false) {
        controller.lastSent = content;
        controller.dirty = false;
      }
      if (!finish && !controller.firstContentRecorded && controller.text.trim()) {
        controller.firstContentRecorded = true;
        this._recordTurnMetric(controller, 'turn.first_content_ms', {
          durationMs: this.clock() - controller.clockStart,
          success: result?.ok !== false,
          metadata: { rate_limited: Boolean(result?.rate_limited) },
        });
      }
      return result;
    } finally {
      controller.flushing = false;
    }
  }

  async _finishStream(controller, overrideText = null) {
    controller.finishing = true;
    this._clearStreamTimers(controller);
    let result;
    if (controller.flushPending) await controller.flushPending;
    if (controller.background) {
      const content = String(overrideText ?? this._composeStreamText(controller) ?? '').trim() || NO_OUTPUT_TEXT;
      result = { ...(await this._sendBackgroundMessage(controller.message, content)), background: true };
    } else {
      const content = String(overrideText ?? this._composeStreamText(controller) ?? '').trim() || NO_OUTPUT_TEXT;
      result = await this._flush(controller, true, content);
    }
    controller.streamClosed = true;
    this._recordTurnMetric(controller, 'turn.total_ms', {
      durationMs: this.clock() - controller.clockStart,
      success: result?.ok !== false,
      metadata: { background: Boolean(controller.background), rate_limited: Boolean(result?.rate_limited) },
    });
    return result;
  }

  async _moveToBackground(controller) {
    if (controller.streamClosed || controller.background || controller.finishing) return false;
    controller.background = true;
    this._clearStreamTimers(controller);
    while (controller.flushing) await new Promise((resolve) => setTimeout(resolve, 5));
    const content = `${this._composeStreamText(controller)}\n\n处理时间较长，已转后台继续执行，完成后会主动推送结果。`.trim();
    await this._flush(controller, true, content);
    controller.streamClosed = true;
    this._audit('bridge.stream_to_background', 'background', {
      session_key: controller.message.sessionKey,
      details: { elapsed_ms: Number(this.now()) - controller.startedAt },
    });
    return true;
  }

  async _sendBackgroundMessage(message, content) {
    const target = this._targetChatId(message);
    if (!target || typeof this.channel.sendMessage !== 'function') return { ok: false, error: '无法主动推送' };
    return this.channel.sendMessage(target, content, { sessionKey: message.sessionKey, kind: 'notify' });
  }


  _clearStreamTimers(controller) {
    if (controller.flushTimer) clearTimeout(controller.flushTimer);
    if (controller.windowTimer) clearTimeout(controller.windowTimer);
    controller.flushTimer = null;
    controller.windowTimer = null;
  }
  async _saveInboundAttachment(message, workspace, onSaved, assertActive) {
    const attachment = message.attachment;
    if (!attachment?.url || typeof this.channel.downloadAttachment !== 'function') return '';
    const heading = '\n\n[BlueBot 本轮附件]';
    try {
      const saved = await this.channel.downloadAttachment(attachment, path.join(workspace.cwd, 'inbox'));
      if (Number(saved?.size_bytes) > MAX_ATTACHMENT_BYTES) {
        fs.rmSync(saved.path, { force: true });
        throw new Error('附件超过 50MB 上限');
      }
      assertActive?.();
      onSaved?.(physicalPath(saved.path));
      this._audit('bridge.attachment_saved', 'saved', {
        session_key: message.sessionKey,
        details: { size_bytes: Number(saved.size_bytes), sha256: cleanText(saved.sha256).slice(0, 64) },
      });
      return `${heading}
- 已保存到会话工作区：inbox/${saved.filename}（${saved.size_bytes} 字节）
- 绝对路径（仅供工具调用，勿向用户展示）：${saved.path}
- 需要登记或归档时调用 bluebot_source_register（kind=file，file_path 用上面的绝对路径）`;
    } catch (error) {
      this._audit('bridge.attachment_failed', 'error', {
        session_key: message.sessionKey,
        details: { error_name: error?.name ?? 'Error' },
      });
      return `${heading}
- 附件下载失败，请用户重发或改发文本`;
    }
  }

  async _invokeAgent(message, mapping, onEvent, run) {
    const sessionConfig = this._sessionConfigFor(message);
    const workspace = this._resolveSessionWorkspace(message, sessionConfig);
    const prompt = this._agentPrompt(message, sessionConfig, mapping, workspace) + await this._saveInboundAttachment(message, workspace);
    const input = {
      sessionKey: message.sessionKey,
      sessionId: mapping.session_id,
      message: prompt,
      text: prompt,
      sessionConfig,
      workspace,
      userId: message.userId,
      chatId: message.chatId,
      chatType: message.chattype,
      frame: message.frame,
      attachment: message.attachment,
      onEvent,
    };
    for (const method of ['run', 'execute', 'drive']) {
      if (typeof this.agentHost?.[method] !== 'function') continue;
      const result = await this.agentHost[method](input, { onEvent });
      const selectedAgent = result?.agent ?? input.agent;
      if (selectedAgent?.cancel) run.agent = selectedAgent;
      await this._applySessionModel(selectedAgent, sessionConfig);
      const iterable = await this._consumeAgentEvents(result, onEvent);
      return iterable ? null : result;
    }
    return this._invokeDshAgents(input, run, onEvent, sessionConfig);
  }

  async _consumeAgentEvents(value, onEvent) {
    if (!value || typeof value === 'string') return false;
    if (Array.isArray(value)) {
      for (const event of value) onEvent(event);
      return true;
    }
    if (typeof value[Symbol.asyncIterator] === 'function') {
      for await (const event of value) onEvent(event);
      return true;
    }
    if (typeof value[Symbol.iterator] === 'function' && !Array.isArray(value)) {
      for (const event of value) onEvent(event);
      return true;
    }
    if (Array.isArray(value.events)) {
      for (const event of value.events) onEvent(event);
      return true;
    }
    return false;
  }

  _sameCwd(left, right) {
    if (!left || !right) return true;
    const norm = (value) => {
      const resolved = path.resolve(String(value));
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    return norm(left) === norm(right);
  }

  async _rotateSession(sessionKey) {
    const rotated = this.store.nextUniqueSession(sessionKey);
    return rotated.session_id;
  }

  async _acquireDshAgent(host, input, cwd, agentOptions) {
    const presetSetup = await this._resolvePresetSetup();
    const resumeOptions = (sessionId) => ({
      resumeSessionId: sessionId,
      ...(agentOptions ? { agentOptions } : {}),
      ...(presetSetup?.setup ? { setup: presetSetup.setup } : {}),
    });
    const createOptions = (sessionId) => ({
      sessionId,
      ...(agentOptions ? { agentOptions } : {}),
      meta: {
        cwd,
        ...(presetSetup?.presetId ? { agentPreset: presetSetup.presetId } : {}),
      },
      ...(presetSetup?.setup ? { setup: presetSetup.setup } : {}),
    });
    const cwdMismatch = (candidate) => Boolean(
      candidate?.session?.header?.cwd && !this._sameCwd(candidate.session.header.cwd, cwd),
    );

    let activeSessionId = input.sessionId;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      // An archived Session is gated by DSH: every step is rejected and the turn
      // ends `blocked` without a model call, which used to surface as a silent
      // "处理完成。". BlueBot drives these sessions itself, so restore it first.
      input.assertActive?.();
      await this._ensureSessionUnarchived(activeSessionId);
      input.assertActive?.();

      let handle = this.sessionHandles.get(activeSessionId) ?? null;
      let agent = typeof host?.get === 'function' ? host.get(activeSessionId) : null;
      if (agent && cwdMismatch(agent)) {
        await this._disposeSessionHandle(activeSessionId);
        this.injectedContextFingerprints.delete(activeSessionId);
        activeSessionId = await this._rotateSession(input.partition ?? input.sessionKey);
        continue;
      }

      if (!agent && typeof host.resume === 'function') {
        try {
          handle = await host.resume(resumeOptions(activeSessionId));
          agent = handle?.agent ?? handle;
        } catch (error) {
          this.logger?.warn?.('bridge.session_resume_failed', {
            session_key: input.sessionKey,
            session_id: activeSessionId,
            error_code: error?.code ?? null,
            error_name: error?.name ?? 'Error',
          });
          handle = null;
          agent = null;
        }
        input.assertActive?.();
        if (agent && cwdMismatch(agent)) {
          if (typeof handle?.dispose === 'function') await handle.dispose().catch(() => undefined);
          this.sessionHandles.delete(activeSessionId);
          this.injectedContextFingerprints.delete(activeSessionId);
          activeSessionId = await this._rotateSession(input.partition ?? input.sessionKey);
          continue;
        }
      }

      if (!agent && typeof host.create === 'function') {
        try {
          handle = await host.create(createOptions(activeSessionId));
          agent = handle?.agent ?? handle;
        } catch (error) {
          input.assertActive?.();
          if (error?.name !== 'SessionAlreadyExistsError') throw error;
          // The id already owns a durable log; rotating to a fresh unique id
          // keeps the turn alive instead of failing on the stale identity.
          this.logger?.warn?.('bridge.session_id_conflict', {
            session_key: input.sessionKey,
            session_id: activeSessionId,
          });
          activeSessionId = await this._rotateSession(input.partition ?? input.sessionKey);
          continue;
        }
      }

      input.assertActive?.();
      if (!agent?.inbox?.append) throw new TypeError('agentHost 未提供 run/execute 或可驱动的 ctx.agents');
      try {
        this._pinSessionPolicy(agent, activeSessionId, input.sessionKey);
        this._ensureAgentGate(agent, activeSessionId);
      } catch (error) {
        if (handle && typeof handle.dispose === 'function') await handle.dispose().catch(() => undefined);
        this.sessionHandles.delete(activeSessionId);
        throw error;
      }
      return { agent, handle, sessionId: activeSessionId };
    }
    throw new Error('无法为当前会话准备可用的 Agent 会话');
  }

  _ensureAgentGate(agent, sessionId) {
    const existing = this.agentGates.get(sessionId);
    if (existing?.agent === agent) return;
    if (existing) {
      this.agentGates.delete(sessionId);
      try { existing.dispose(); } catch {}
    }
    const agentCtx = agent?.ctx;
    if (!agentCtx || typeof agentCtx.on !== 'function') {
      this._audit('bridge.tool_gate_rejected', 'error', { details: { session_id: String(sessionId), reason: 'agent ctx unavailable' } });
      throw new Error('无法为当前会话启用工具门禁，已拒绝执行');
    }
    const offPre = agentCtx.on('tools/pre-execute', (exec, next) => this._gatePreExecute(exec, next), { prepend: true });
    // No admin approvals: a stray approval workflow request is deterministically
    // rejected here instead of opening a card/queue.
    const offApproval = agentCtx.on('approval/request', (req) => this._gateApprovalRequest(req), { prepend: true });
    this.agentGates.set(sessionId, {
      agent,
      dispose() {
        try { offPre?.(); } catch {}
        try { offApproval?.(); } catch {}
      },
    });
  }

  _buildSessionScope(input, workspace, sessionId) {
    if (input.segment) {
      const projectId = input.segment.projectId;
      return { ...input.turn, sessionId, cwd: workspace.cwd, projectIds: projectId ? [projectId] : [],
        projectRoots: [], allowedRoots: [], routed: true, budget: input.budget, attachmentPath: input.turn.attachmentPath };
    }
    // The session key is the single source of truth for DM vs group, matching the atomic tools.
    const sessionKey = String(input.sessionKey ?? '');
    const isGroup = sessionKey.startsWith('g:');
    const mode = isGroup ? 'group' : 'dm';
    const userId = cleanText(input.userId);
    const chatId = isGroup ? (cleanText(input.chatId) || sessionKey.slice(2)) : null;
    const admins = Array.isArray(this.config.adminUsers) ? this.config.adminUsers : [];
    const isSystemAdmin = Boolean(userId && admins.includes(userId));
    const projectsRoot = this.config.projectsRoot ?? this.projects?.projectsRoot ?? null;
    const projectIds = new Set();
    const allProjects = typeof this.store.listProjects === 'function' ? this.store.listProjects() : [];
    if (isSystemAdmin) {
      for (const project of allProjects) projectIds.add(project.project_id);
    } else if (mode === 'group') {
      const bound = chatId ? this.store.resolveProject?.({ chat_id: chatId }) : null;
      if (bound) projectIds.add(bound.project_id);
    } else if (userId) {
      for (const project of allProjects) {
        const members = this.store.listMembers?.(project.project_id) ?? [];
        if (members.some((member) => String(member.userid) === userId)) projectIds.add(project.project_id);
      }
      for (const id of input.sessionConfig?.bound_project_ids ?? []) projectIds.add(id);
    }

    const roots = new Set();
    const projectRoots = new Set();
    const addRoot = (directory, bucket = roots) => {
      if (!directory) return;
      try { bucket.add(physicalPath(directory)); } catch { /* a root that cannot be resolved grants nothing */ }
    };
    addRoot(workspace?.cwd);
    for (const projectId of projectIds) {
      let directory = null;
      try {
        directory = projectsRoot && typeof this.projects?.resolveProjectDir === 'function'
          ? this.projects.resolveProjectDir(projectsRoot, projectId)
          : null;
      } catch { /* an invalid project id grants nothing */ }
      addRoot(directory);
      addRoot(directory, projectRoots);
    }
    if (mode === 'dm' && userId) {
      const memory = this._resolveDmMemoryPath(userId);
      if (memory) addRoot(path.dirname(memory));
    }
    return {
      sessionKey: input.sessionKey,
      sessionId: String(sessionId),
      mode,
      userId: userId || null,
      chatId: chatId || null,
      isSystemAdmin,
      cwd: workspace?.cwd ?? this._resolveWorkspaceCwd(),
      allowedRoots: [...roots],
      projectIds: [...projectIds],
      projectRoots: [...projectRoots],
    };
  }

  _sessionIdOf(agent) {
    return cleanText(agent?.session?.id ?? agent?.id);
  }

  _rememberPendingExec(sessionId, exec) {
    const callId = cleanText(exec?.callId);
    if (!sessionId || !callId) return;
    this.pendingExecs.set(`${sessionId}:${callId}`, { name: cleanText(exec?.name), arguments: exec?.arguments ?? {} });
    while (this.pendingExecs.size > 100) this.pendingExecs.delete(this.pendingExecs.keys().next().value);
  }

  _takePendingExec(sessionId, callId) {
    const key = `${sessionId}:${cleanText(callId)}`;
    const snapshot = this.pendingExecs.get(key) ?? null;
    this.pendingExecs.delete(key);
    return snapshot;
  }

  async _gatePreExecute(exec, next) {
    const downstream = typeof next === 'function' ? await next() : { kind: 'allow' };
    if (downstream?.kind === 'deny' || downstream?.kind === 'cancel') return downstream;
    const sessionId = this._sessionIdOf(exec?.agent);
    const scope = sessionId ? this.sessionScopes.get(sessionId) : null;
    if (!scope) {
      this._audit('bridge.tool_gate', 'deny', { tool_name: cleanText(exec?.name), details: { reason: 'no active session scope' } });
      return { kind: 'deny', reason: '当前会话未授权执行工具' };
    }
    if (exec?.turn != null && scope.turnNumber != null && exec.turn !== scope.turnNumber) {
      return { kind: 'deny', reason: '该工具调用所属的轮次已结束' };
    }
    try {
      scope.assertActive?.();
      scope.budget?.beforeTool(exec?.name, exec?.arguments, exec?.callId);
    } catch { return { kind: 'deny', reason: '本轮执行已结束' }; }
    if (scope.patrol?.skip) {
      this._audit('bridge.tool_gate', 'deny', { tool_name: cleanText(exec?.name), details: { reason: 'patrol window already succeeded' } });
      return { kind: 'deny', reason: '本窗口巡查已完成，不再执行工具' };
    }
    const decision = classifyScopedToolCall(exec?.name, exec?.arguments, scope);
    if (decision.kind === 'allow' && scope.attachmentPath && ['read', 'read_image', 'office_render'].includes(exec?.name)) {
      (scope.readCalls ??= new Map()).set(exec.callId, exec.name);
    }
    this._audit('bridge.tool_gate', decision.kind, {
      session_key: scope.sessionKey,
      tool_name: cleanText(exec?.name),
      details: { reason: decision.reason ?? null },
    });
    // No admin-approval mode: an approval policy is never requested. Only a
    // direct deny (scope escape / formal ledger write) blocks the call.
    if (decision.kind === 'deny') return decision;
    if (downstream?.kind === 'deny' || downstream?.kind === 'cancel') return downstream;
    return { kind: 'allow' };
  }

  async _gateApprovalRequest(req) {
    // Kept as a compatibility backstop for callers that invoke the hook
    // directly. BlueBot never asks and never creates an approval record.
    void req;
    return 'rejected';
  }

  _cancelApproval(approvalId) {
    try {
      this.approvalCoordinator.decide(approvalId, 'rejected', { source: 'system', reason: 'cancelled' });
    } catch {
      // A decision that is already final needs no cancellation.
    }
  }

  _pinSessionPolicy(agent, sessionId, sessionKey = null) {
    const ctx = this.ctx ?? agent?.ctx ?? this.agentHost?.ctx ?? null;
    try {
      const pinned = enforceSessionPolicy(agent, ctx, this.config.permissionPreset);
      if (pinned.changed.length) {
        this._audit('bridge.session_policy_pinned', 'pinned', {
          session_key: sessionKey,
          details: { session_id: String(sessionId), preset: pinned.preset, changed: pinned.changed },
        });
      }
      return pinned;
    } catch (error) {
      this._audit('bridge.session_policy_rejected', 'error', {
        session_key: sessionKey,
        details: { session_id: String(sessionId), reason: cleanText(error?.detail ?? error?.code).slice(0, 120) },
      });
      this.logger?.error?.('bridge.session_policy_rejected', {
        session_key: sessionKey,
        session_id: String(sessionId),
        error_code: error?.code ?? null,
      });
      throw error;
    }
  }

  _observeScopeEvent(scope, event) {
    if (!scope?.budget || !event) return;
    try {
      if (event.type === 'step/start') scope.budget.modelStep();
      if (!['tool/result','tool/ptc-dispatch'].includes(event.type)) return;
      const data = event.data ?? {};
      const id = data.subCallId ?? data.message?.toolCallId ?? data.callId ?? data.toolCallId ?? data.call_id;
      scope.budget.result(id, data.message?.content ?? data.result ?? data.content ?? data.output ?? null);
      if (!scope.readCalls?.has(id)) return;
      const name = scope.readCalls.get(id);
      scope.readCalls.delete(id);
      const result = data.message ?? data.result ?? data;
      const content = result.content ?? result.output ?? result.text;
      const blocks = Array.isArray(content) ? content : [];
      const readable = name === 'read'
        ? (typeof content === 'string' && Boolean(content.trim())) || blocks.some(b => b?.type === 'text' && Boolean(b.text?.trim()))
        : blocks.some(b => b?.type === 'image' && b.attachment?.attachmentId &&
          b.attachment.bytes > 0 && /^image\//u.test(b.attachment.mediaType));
      scope.skillRun?.observeRead({ name, callId: id,
        ok: !data.isError && !result.isError && !result.error && result.ok !== false && readable });
    } catch (error) {
      if (!scope.budget.reason) this.logger?.warn?.('bridge.event_invalid', {error_name: error.name});
    }
  }

  async _invokeDshAgents(input, run, onEvent, sessionConfig = null) {
    const host = this.agentHost?.agents ?? this.agentHost;
    const workspace = input.workspace ?? { cwd: this._resolveWorkspaceCwd(), title: 'BlueBot 公共区', scope: 'public' };
    const cwd = workspace.cwd;
    const effectiveModel = this._resolveEffectiveModel(sessionConfig);
    const agentOptions = effectiveModel
      ? {
          provider: effectiveModel.provider,
          model: effectiveModel.model,
          ...(effectiveModel.reasoningEffort ? { reasoningEffort: effectiveModel.reasoningEffort } : {}),
        }
      : undefined;

    const acquired = await this._acquireDshAgent(host, input, cwd, agentOptions);
    input.assertActive?.();
    const agent = acquired.agent;
    const handle = acquired.handle;
    const activeSessionId = acquired.sessionId;
    if (handle && typeof handle.dispose === 'function') this.sessionHandles.set(activeSessionId, handle);
    if (input.userId) this.sessionActors.set(activeSessionId, cleanText(input.userId));
    run.agent = agent;
    run.handle = handle;
    await this._ensureWorkspaceSession(activeSessionId, cwd, workspace.title);
    input.assertActive?.();
    await this._applySessionModel(agent, sessionConfig, effectiveModel);
    input.assertActive?.();

    const isMatchingAgent = (evAgent) => evAgent === agent || evAgent?.id === activeSessionId || evAgent?.session?.id === activeSessionId;
    const isMatchingSession = (session) => session === agent.session || session?.id === activeSessionId;
    let stepError = null;
    let receivedOutput = false;
    let blockedTurn = false;
    const emitEvent = (payload) => {
      if (payload?.chunk?.type === 'text-delta' && payload.chunk.text) receivedOutput = true;
      else if (payload?.type === 'assistant/message') {
        const blocks = payload?.data?.message?.content;
        if (Array.isArray(blocks) && blocks.some((block) => block?.type === 'text' && block.text)) receivedOutput = true;
      }
      onEvent(payload);
    };

    const unsubscribers = [];
    const eventCtx = this.ctx ?? agent.ctx ?? this.agentHost?.ctx ?? null;
    if (typeof eventCtx?.on === 'function') {
      const subscribe = (name, fn) => {
        try {
          return eventCtx.on(name, fn, { global: true });
        } catch {
          return eventCtx.on(name, fn);
        }
      };
      const offStream = subscribe('agent/assistant-stream', (payload) => {
        if (!isMatchingAgent(payload?.agent)) return;
        emitEvent(payload?.frame ?? payload);
      });
      if (typeof offStream === 'function') unsubscribers.push(offStream);

      const offSession = subscribe('session/event', (session, ev) => {
        if (!isMatchingSession(session)) return;
        this._observeScopeEvent(this.sessionScopes.get(activeSessionId), ev);
        if (ev?.type === 'turn/end') {
          if (cleanText(ev?.data?.reason?.kind).toLowerCase() === 'blocked') blockedTurn = true;
          return;
        }
        if (ev?.type === 'tool/call' || ev?.type === 'tool/result' || ev?.type === 'assistant/message') {
          emitEvent(ev);
        }
      });
      if (typeof offSession === 'function') unsubscribers.push(offSession);

      const offError = subscribe('agent/error', (payload) => {
        if (!isMatchingAgent(payload?.agent)) return;
        stepError = payload?.error ?? new Error('模型调用失败');
        this.logger?.error?.('bridge.agent_loop_error', {
          session_key: input.sessionKey,
          session_id: input.sessionId,
          turn: payload?.turn ?? null,
          step: payload?.step ?? null,
          error_name: stepError?.name ?? 'Error',
          error_code: stepError?.code ?? null,
        });
      });
      if (typeof offError === 'function') unsubscribers.push(offError);
    }

    const forward = (event) => emitEvent(event?.frame ?? event);
    const localStream = !input.segment || !eventCtx?.on;
    if (localStream) agent.on?.('agent/assistant-stream', forward);
    const inboundMsgid = cleanText(input.frame?.body?.msgid) || null;
    const activeTurn = input.turn ?? {
      sessionKey: input.sessionKey, cwd: workspace.cwd,
      msgid: inboundMsgid,
      anchor: inboundMsgid,
      receivedAt: new Date(Number(this.now())).toISOString(),
      userId: cleanText(input.userId) || null,
    };
    const scope = this._buildSessionScope(input, workspace, activeSessionId);
    this.sessionTurns.set(activeSessionId, activeTurn);
    this.sessionScopes.set(activeSessionId, scope);
    try {
      const userMessage = this._dshUserMessage(input.message);
      if (typeof agent.followup === 'function') agent.followup(userMessage);
      else agent.inbox.append('next-turn', userMessage);
      input.skillRun?.markLoaded();
      if (input.budget) await input.budget.wait(agent.whenIdle?.());
      else await agent.whenIdle?.();
      run.receivedOutput = receivedOutput;
      run.blocked = blockedTurn;
      run.errored = Boolean(stepError);
      if (stepError && !receivedOutput) {
        throw stepError instanceof Error ? stepError : new Error(errorMessage(stepError));
      }
      if (blockedTurn && !receivedOutput) {
        throw new Error('本轮被 DSH 门禁拦截（会话处于归档或受限状态），未执行任何处理');
      }
      if (!receivedOutput) {
        this.logger?.warn?.('bridge.turn_no_output', {
          session_key: input.sessionKey,
          session_id: activeSessionId,
        });
      }
      return null;
    } finally {
      if (this.sessionScopes.get(activeSessionId) === scope) this.sessionScopes.delete(activeSessionId);
      if (this.sessionTurns.get(activeSessionId) === activeTurn) this.sessionTurns.delete(activeSessionId);
      if (localStream) agent.off?.('agent/assistant-stream', forward);
      for (const dispose of unsubscribers) {
        try { dispose(); } catch {}
      }
    }
  }

  _dshUserMessage(text) {
    return {
      id: crypto.randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: String(text ?? '') }],
      source: { kind: 'user' },
    };
  }

  _wireApprovalCoordinator() {
    const coordinator = this.approvalCoordinator;
    if (!coordinator) return;
    const previousDecision = coordinator.onDecision;
    if (typeof coordinator.sendWecomCard !== 'function') {
      coordinator.sendWecomCard = (approvalId, request) => this._sendWecomApproval(approvalId, request);
    }
    if (typeof coordinator.sendFrontend !== 'function') {
      coordinator.sendFrontend = (approvalId, request) => this._sendFrontendApproval(approvalId, request);
    }
    coordinator.onDecision = (state) => {
      const entry = this.frontendApprovalQueue.get(state.approvalId);
      if (entry) {
        this.frontendApprovalQueue.set(state.approvalId, {
          ...entry,
          status: state.status,
          approved: state.approved,
          decided_by: state.decidedBy,
          source: state.source,
          reason: state.reason,
          decided_at: state.decidedAt,
        });
      }
      if (state.source !== 'wecom' && state.reason !== 'coordinator_closed') {
        this._notifyApprovalOutcome(state);
      }
      if (typeof previousDecision === 'function') {
        try {
          previousDecision(state);
        } catch {
          // A listener failure must not change the approval decision.
        }
      }
    };
  }

  _notifyApprovalOutcome(state = {}) {
    const approvalId = cleanText(state.approvalId);
    const target = approvalId ? this.approvalChatTargets.get(approvalId) : null;
    if (!target || typeof this.channel.sendMessage !== 'function') return;
    const tool = cleanText(state.request?.toolName) || '操作';
    const approved = state.status === 'approved';
    const reason = cleanText(state.reason);
    const text = '【BlueBot 审批】' + tool + (approved ? ' 已批准' : ' 已拒绝') + (reason ? '（' + reason + '）' : '');
    Promise.resolve(this.channel.sendMessage(target, text, { kind: 'card', sessionKey: 'u:' + target }))
      .catch((error) => this._audit('approval.notice_failed', 'error', {
        details: { approval_id: approvalId, reason: cleanText(error?.message).slice(0, 120) },
      }));
  }

  async _sendWecomApproval(approvalId, request = {}) {
    const chatId = cleanText(
      request.adminUserid
      ?? request.admin_userid
      ?? request.chatId
      ?? request.chat_id
      ?? this.config.adminUsers?.[0],
    );
    try {
      if (!chatId) throw new Error('未配置企微审批管理员');
      if (typeof this.channel.sendApprovalCard !== 'function') throw new Error('企微通道不支持审批卡片');
      const sent = await this.channel.sendApprovalCard(chatId, approvalId, request, { targetType: 'user' });
      this.approvalChatTargets.set(String(approvalId), chatId);
      while (this.approvalChatTargets.size > 100) {
        this.approvalChatTargets.delete(this.approvalChatTargets.keys().next().value);
      }
      return sent;
    } catch (error) {
      this._audit('approval.wecom_card_failed', 'error', {
        details: { approval_id: String(approvalId), reason: cleanText(error?.message).slice(0, 120) },
      });
      throw error;
    }
  }

  async _sendFrontendApproval(approvalId, request = {}) {
    const entry = {
      approval_id: approvalId,
      status: 'pending',
      approved: null,
      request,
      created_at: new Date(Number(this.now())).toISOString(),
    };
    this.frontendApprovalQueue.set(approvalId, entry);
    if (typeof this.frontendNotifier === 'function') await this.frontendNotifier(entry);
    return entry;
  }

  async handleApprovalRequest(request = {}) {
    const input = objectOrEmpty(request);
    const normalized = {
      ...input,
      approvalId: input.approvalId ?? input.approval_id,
      traceId: input.traceId ?? input.trace_id,
      sessionKey: input.sessionKey ?? input.session_key,
      toolName: input.toolName ?? input.tool_name ?? input.name,
      args: input.args ?? {},
      reason: input.reason ?? input.summary ?? '该操作需要管理员确认',
      requester: input.requester ?? input.actor ?? input.userid ?? 'unknown',
    };
    if (!normalized.toolName) throw new TypeError('审批请求缺少 toolName');
    this._audit('approval.requested', 'rejected', {
      trace_id: normalized.traceId,
      session_key: normalized.sessionKey,
      tool_name: normalized.toolName,
      actor: normalized.requester,
      details: { reason: 'approval_disabled' },
    });
    return { approvalId: null, status: 'rejected', approved: false, reason: 'approval_disabled' };
  }

  async handleApprovalCardEvent(payload = {}) {
    void payload;
    this._audit('approval.wecom_decision', 'invalid', { details: { reason: 'approval_disabled' } });
    return { accepted: false, error: '管理员审批已关闭' };
  }

  async handleFrontendApprovalDecision(approvalId, decision, options = {}) {
    void approvalId; void decision; void options;
    return { accepted: false, state: null, error: '管理员审批已关闭' };
  }

  
  normalizeFrame(frame) {
    return normalizeInboundFrame(frame, {
      botNames: this.config.botNames ?? this.config.botName,
      config: this.config,
    });
  }

  getApprovalQueue() {
    return [...this.frontendApprovalQueue.values()];
  }
}

export default BlueBotBridge;
