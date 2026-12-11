import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { RateLimiter } from './ratelimit.js';

const DEFAULT_BOT_NAMES = Object.freeze(['BlueBot', '机器人名']);
const TEXT_LIMIT = 20_480;

function objectOrEmpty(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function cleanText(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}
function truncateUtf8(value, maxBytes) {
  const text = String(value ?? '');
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, middle), 'utf8') <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeBotNames(options = {}) {
  const configured = options.botNames ?? options.botName ?? options.config?.botName ?? options.config?.bot_name;
  const names = Array.isArray(configured) ? configured : configured ? [configured] : [];
  return [...new Set([...DEFAULT_BOT_NAMES, ...names].map(cleanText).filter(Boolean))];
}

/**
 * 把企微 SDK 的控制台日志接到结构化日志：debug 全丢弃（可能包含消息正文），
 * info/warn/error 只保留截断后的短文本，避免 SDK 直接写 stderr 触发
 * PowerShell 的原生命令错误处理，也避免把消息正文落盘。
 */
function createSdkLoggerAdapter(logger) {
  if (!logger || typeof logger !== 'object') return undefined;
  const emit = (level) => (message, ...args) => {
    try {
      const text = message instanceof Error ? message.message : String(message ?? '');
      logger[level]?.('wecom.sdk', { detail: text.slice(0, 200), arg_count: args.length });
    } catch {}
  };
  return {
    debug() {},
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
  };
}

export function stripBotPrefix(text, botNames = DEFAULT_BOT_NAMES) {
  const value = String(text ?? '').replace(/^\uFEFF/u, '');
  const names = [...new Set((Array.isArray(botNames) ? botNames : [botNames])
    .map(cleanText)
    .filter(Boolean))]
    .sort((left, right) => right.length - left.length);
  if (!names.length) return value.trim();
  const pattern = new RegExp(`^\\s*@(?:${names.map(escapeRegExp).join('|')})(?=\\s|$|[，,。.!！？?：:；;])[\\s\\u2005]*`, 'iu');
  return value.replace(pattern, '').trim();
}

export function sessionKeyForFrame(frameOrBody) {
  const body = objectOrEmpty(frameOrBody?.body ?? frameOrBody);
  const chatType = cleanText(body.chattype ?? body.chatType).toLowerCase();
  const chatId = cleanText(body.chatid ?? body.chatId);
  const userId = cleanText(body.from?.userid ?? body.userId ?? body.userid);
  if (chatType === 'group' && chatId) return `g:${chatId}`;
  if (chatType === 'single' && userId) return `u:${userId}`;
  if (chatId) return `g:${chatId}`;
  if (userId) return `u:${userId}`;
  return null;
}

function extractText(body) {
  if (body.text?.content !== undefined) return String(body.text.content);
  if (body.voice?.content !== undefined) return String(body.voice.content);
  if (Array.isArray(body.mixed?.msg_item)) {
    return body.mixed.msg_item
      .filter((item) => item?.msgtype === 'text')
      .map((item) => String(item.text?.content ?? ''))
      .join('\n');
  }
  return '';
}

const MEDIA_TYPES = new Set(['file', 'image', 'video']);

function attachmentFromBody(body) {
  const type = cleanText(body.msgtype).toLowerCase();
  const candidate = body[type];
  if (!MEDIA_TYPES.has(type) || !candidate || typeof candidate !== 'object') return null;
  return {
    type,
    url: candidate.url ?? null,
    aeskey: candidate.aeskey ?? candidate.aes_key ?? null,
    filename: candidate.filename ?? candidate.file_name ?? candidate.name ?? null,
  };
}

export function normalizeInboundFrame(frame, options = {}) {
  const body = objectOrEmpty(frame?.body ?? frame);
  const msgtype = cleanText(body.msgtype).toLowerCase() || 'unknown';
  const chattype = cleanText(body.chattype ?? body.chatType).toLowerCase() || 'unknown';
  const chatId = cleanText(body.chatid ?? body.chatId) || null;
  const userId = cleanText(body.from?.userid ?? body.userId ?? body.userid) || null;
  const sessionKey = sessionKeyForFrame(body);
  const currentText = extractText(body);
  const quotedText = extractText(objectOrEmpty(body.quote));
  const rawText = [currentText, quotedText && quotedText.split(/\r?\n/u).map((line) => '> ' + line).join('\n')]
    .filter(Boolean).join('\n');
  const text = chattype === 'group' ? stripBotPrefix(rawText, normalizeBotNames(options)) : rawText.trim();
  const items = msgtype === 'mixed' && Array.isArray(body.mixed?.msg_item) ? body.mixed.msg_item : [body];
  const attachments = items.map(attachmentFromBody).filter(Boolean);
  const quotedAttachment = attachmentFromBody(objectOrEmpty(body.quote));
  if (quotedAttachment) attachments.push(quotedAttachment);
  const attachment = attachments.length === 1 ? attachments[0] : null;
  const fallbackText = attachment
    ? attachment.type === 'file'
      ? `[文件${attachment.filename ? `：${attachment.filename}` : ''}]`
      : `[${attachment.type}]`
    : '';
  return {
    id: cleanText(body.msgid ?? body.msgId ?? body.message_id) || null,
    msgid: cleanText(body.msgid ?? body.msgId ?? body.message_id) || null,
    msgtype,
    chattype,
    chatType: chattype,
    chatid: chatId,
    chatId,
    userid: userId,
    userId,
    sessionKey,
    text,
    content: text || fallbackText,
    rawText,
    attachments,
    attachment,
    file: msgtype === 'file' ? objectOrEmpty(body.file) : null,
    from: objectOrEmpty(body.from),
    createTime: body.create_time ?? body.createTime ?? null,
    frame,
  };
}

function taskIdForApproval(approvalId) {
  return String(approvalId ?? 'approval').replace(/[^A-Za-z0-9_@-]+/g, '_').slice(0, 128) || 'approval';
}

function shortText(value, fallback = '-') {
  const text = cleanText(value);
  if (!text) return fallback;
  return Array.from(text).slice(0, 160).join('');
}

export function buildApprovalCard(approvalId, request = {}) {
  const toolName = shortText(request.toolName ?? request.tool_name, '未知操作');
  const reason = shortText(request.reason ?? request.summary, '该操作需要管理员确认');
  const requester = shortText(request.requester ?? request.actor, '未知');
  const taskId = taskIdForApproval(approvalId);
  return {
    card_type: 'button_interaction',
    source: { desc: 'BlueBot 安全审批' },
    main_title: { title: 'BlueBot 操作审批' },
    sub_title_text: `${toolName} 请求执行`,
    horizontal_content_list: [
      { keyname: '工具', value: toolName },
      { keyname: '请求人', value: requester },
      { keyname: '原因', value: reason },
    ],
    task_id: taskId,
    button_list: [
      { text: '批准', style: 1, key: 'approval:' + taskId + ':approve' },
      { text: '拒绝', style: 2, key: 'approval:' + taskId + ':reject' },
    ],
  };
}

export function buildApprovalResultCard(approvalId, decision, request = {}) {
  const approved = String(decision).toLowerCase() === 'approved';
  return {
    card_type: 'text_notice',
    source: { desc: 'BlueBot 安全审批' },
    main_title: { title: approved ? '操作已批准' : '操作已拒绝' },
    sub_title_text: shortText(request.toolName ?? request.tool_name, '已处理'),
    horizontal_content_list: [
      { keyname: '审批编号', value: taskIdForApproval(approvalId) },
      { keyname: '结果', value: approved ? '批准' : '拒绝' },
    ],
    task_id: taskIdForApproval(approvalId),
  };
}

function safeFilename(value, fallback = 'attachment.bin') {
  const base = path.basename(String(value ?? '').replace(/\\/g, '/'));
  const cleaned = base.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/^\.+$/u, '').trim();
  return cleaned || fallback;
}

function saveDownload(directory, filename, buffer) {
  const {name, ext} = path.parse(filename);
  for (let i = 0; ; i++) {
    const target = path.join(directory, i ? name + '-' + i + ext : filename);
    try {
      fs.writeFileSync(target, buffer, {flag: 'wx'});
      return target;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

export class WeComChannel {
  constructor(options = {}) {
    this.options = options;
    this.config = options.config ?? {};
    this.logger = options.logger ?? null;
    this.sdkClient = options.sdkClient ?? null;
    this.sdkFactory = options.sdkFactory ?? null;
    this.sdkNamespace = options.sdkNamespace ?? null;
    this.sdkOptions = options.sdkOptions ?? {};
    this.rateLimiter = options.rateLimiter ?? new RateLimiter(options.rateLimits ?? {});
    this.botNames = normalizeBotNames(options);
    this.status = this.sdkClient ? 'ready' : 'idle';
    this.kicked = false;
    this.connected = false;
    this.handlers = new Map();
    this.boundSdk = null;
    this.seenMessageFrames = new WeakSet();
    this.seenEventFrames = new WeakSet();
    this.approvalChats = new Map();
    this.approvalTargets = new Map();
    this.approvalTaskIds = new Map();
    if (this.sdkClient) this._bindSdk(this.sdkClient);
  }

  on(event, handler) {
    if (typeof handler !== 'function') throw new TypeError('handler 必须是函数');
    const name = String(event);
    const handlers = this.handlers.get(name) ?? new Set();
    handlers.add(handler);
    this.handlers.set(name, handlers);
    return () => this.off(name, handler);
  }

  off(event, handler) {
    this.handlers.get(String(event))?.delete(handler);
    return this;
  }

  setHandlers(handlers = {}) {
    if (handlers.onMessage) this.on('message', handlers.onMessage);
    if (handlers.onKicked) this.on('kicked', handlers.onKicked);
    if (handlers.onApprovalEvent) this.on('approval', handlers.onApprovalEvent);
    if (handlers.onQuestionEvent) this.on('question', handlers.onQuestionEvent);
    if (handlers.onTemplateCardEvent) this.on('template_card_event', handlers.onTemplateCardEvent);
    if (handlers.onEnterChat) this.on('enter_chat', handlers.onEnterChat);
    return this;
  }

  _emit(event, payload) {
    for (const handler of this.handlers.get(String(event)) ?? []) {
      try {
        Promise.resolve(handler(payload)).catch((error) => this._error('wecom.handler_failed', error, { event }));
      } catch (error) {
        this._error('wecom.handler_failed', error, { event });
      }
    }
    const callbackName = {
      message: 'onMessage',
      kicked: 'onKicked',
      approval: 'onApprovalEvent',
      question: 'onQuestionEvent',
      template_card_event: 'onTemplateCardEvent',
      enter_chat: 'onEnterChat',
    }[event];
    const callback = callbackName ? this.options[callbackName] : null;
    if (typeof callback === 'function') {
      try {
        Promise.resolve(callback(payload)).catch((error) => this._error('wecom.callback_failed', error, { event }));
      } catch (error) {
        this._error('wecom.callback_failed', error, { event });
      }
    }
  }

  _info(event, fields = {}) {
    this.logger?.info?.(event, fields);
  }

  _warn(event, fields = {}) {
    this.logger?.warn?.(event, fields);
  }

  _error(event, error, fields = {}) {
    this.logger?.error?.(event, {
      ...fields,
      error_code: error?.code ?? null,
      error_name: error?.name ?? 'Error',
    });
  }

  _buildSdkOptions() {
    const base = {};
    const botId = cleanText(this.sdkOptions.botId ?? this.config.botId);
    const secret = cleanText(this.sdkOptions.secret ?? this.config.botSecret ?? this.config.secret);
    const wsUrl = cleanText(this.sdkOptions.wsUrl ?? this.config.wsUrl);
    if (botId) base.botId = botId;
    if (secret) base.secret = secret;
    if (wsUrl) base.wsUrl = wsUrl;
    const options = { ...this.sdkOptions, ...base };
    if (!options.logger) {
      const adapter = createSdkLoggerAdapter(this.logger);
      if (adapter) options.logger = adapter;
    }
    return options;
  }

  async _resolveSdkClient() {
    if (this.sdkClient) return this.sdkClient;
    const sdkOptions = this._buildSdkOptions();
    if (!this.sdkFactory && !this.sdkNamespace) {
      this.sdkNamespace = await import('@wecom/aibot-node-sdk');
    }
    if (typeof this.sdkFactory === 'function') {
      const created = await this.sdkFactory(this.sdkNamespace ?? undefined, sdkOptions);
      if (created?.on && (created?.sendMessage || created?.connect)) {
        this.sdkClient = created;
      } else if (created?.WSClient) {
        this.sdkClient = new created.WSClient(sdkOptions);
      } else {
        this.sdkClient = created;
      }
    } else if (this.sdkNamespace?.WSClient) {
      if (!sdkOptions.botId || !sdkOptions.secret) {
        throw new Error('缺少企微 BotID 或 Secret');
      }
      this.sdkClient = new this.sdkNamespace.WSClient(sdkOptions);
    } else {
      throw new TypeError('无法创建企微 SDK 客户端');
    }
    if (!this.sdkClient?.on) throw new TypeError('企微 SDK 客户端缺少 on 方法');
    this.status = 'ready';
    return this.sdkClient;
  }

  _bindSdk(client = this.sdkClient) {
    if (!client || this.boundSdk === client) return this;
    this.boundSdk = client;
    const message = (frame) => this.handleFrame(frame);
    const event = (frame) => this.handleFrame(frame);
    for (const name of ['message', 'message.text', 'message.mixed', 'message.image', 'message.file', 'message.voice', 'message.video']) {
      client.on?.(name, message);
    }
    client.on?.('event', event);
    client.on?.('event.enter_chat', event);
    client.on?.('event.template_card_event', event);
    client.on?.('event.disconnected_event', event);
    client.on?.('connected', () => {
      this.connected = true;
      if (this.status !== 'kicked') this.status = 'connected';
      this._info('wecom.connected');
    });
    client.on?.('authenticated', () => {
      this.connected = true;
      if (this.status !== 'kicked') this.status = 'connected';
      this._info('wecom.authenticated');
    });
    client.on?.('disconnected', (reason) => {
      this.connected = false;
      if (this.status !== 'kicked') this.status = 'disconnected';
      this._warn('wecom.disconnected', { reason_length: cleanText(reason).length });
    });
    client.on?.('reconnecting', (attempt) => {
      this._warn('wecom.reconnecting', { attempt: Number(attempt) || 0 });
    });
    client.on?.('error', (error) => this._error('wecom.sdk_error', error));
    return this;
  }

  async connect() {
    const client = await this._resolveSdkClient();
    this._bindSdk(client);
    this.status = 'connecting';
    client.connect?.();
    return this;
  }

  async reconnect(nextConfig = null) {
    if (nextConfig && typeof nextConfig === 'object') {
      this.config = { ...this.config, ...nextConfig };
      this.botNames = normalizeBotNames({ ...this.options, config: this.config });
    }
    try { this.sdkClient?.disconnect?.(); } catch {}
    this.sdkClient = null;
    this.boundSdk = null;
    this.connected = false;
    this.kicked = false;
    this.status = 'idle';
    return this.connect();
  }

  async disconnect() {
    this.connected = false;
    this.status = 'disconnected';
    this.sdkClient?.disconnect?.();
    return this;
  }

  handleFrame(frame) {
    if (!frame || typeof frame !== 'object') return null;
    const body = objectOrEmpty(frame?.body);
    const eventType = cleanText(body.event?.eventtype ?? body.event?.event_type).toLowerCase();
    if (eventType) {
      if (this.seenEventFrames.has(frame)) return;
      this.seenEventFrames.add(frame);
      if (eventType === 'enter_chat') return this._handleEnterChat(frame);
      if (eventType === 'disconnected_event') return this._handleDisconnectedEvent(frame);
      if (eventType === 'template_card_event') return this._handleTemplateCardEvent(frame);
      return null;
    }
    if (this.seenMessageFrames.has(frame)) return null;
    this.seenMessageFrames.add(frame);
    const normalized = normalizeInboundFrame(frame, { botNames: this.botNames, config: this.config });
    if (!normalized.sessionKey) {
      this._warn('wecom.message_missing_session', { msgtype: normalized.msgtype });
      return null;
    }
    this._info('wecom.message_received', {
      session_key: normalized.sessionKey,
      msgtype: normalized.msgtype,
      text_length: Array.from(normalized.text).length,
    });
    this._emit('message', normalized);
    return normalized;
  }

  _handleEnterChat(frame) {
    const body = objectOrEmpty(frame?.body);
    const sessionKey = sessionKeyForFrame(body);
    const payload = {
      sessionKey,
      userId: cleanText(body.from?.userid) || null,
      chatId: cleanText(body.chatid) || null,
      frame,
    };
    this._emit('enter_chat', payload);
    if (this.options.autoWelcome === false || !this.sdkClient?.replyWelcome) return { ok: true, welcomed: false };
    const decision = this.rateLimiter.acquire(sessionKey || 'u:unknown', 'normal');
    if (!decision.allowed) {
      this._warn('wecom.welcome_rate_limited', { session_key: sessionKey, retry_after_ms: decision.retry_after_ms });
      return { ok: false, rate_limited: true, retry_after_ms: decision.retry_after_ms };
    }
    const content = this.options.welcomeText
      ?? '你好，我是 BlueBot。发送 /help 查看可用指令。';
    Promise.resolve(this.sdkClient.replyWelcome(frame, { msgtype: 'text', text: { content } }))
      .then(() => this._info('wecom.welcome_sent', { session_key: sessionKey }))
      .catch((error) => this._error('wecom.welcome_failed', error, { session_key: sessionKey }));
    return { ok: true, welcomed: true };
  }

  _handleDisconnectedEvent(frame) {
    if (this.kicked) return { ok: true, kicked: true, duplicate: true };
    this.kicked = true;
    this.status = 'kicked';
    this.connected = false;
    const body = objectOrEmpty(frame?.body);
    const payload = {
      status: 'kicked',
      reason: cleanText(body.event?.reason ?? body.reason) || 'disconnected_event',
      frame,
    };
    this._error('wecom.disconnected_event', new Error('connection kicked'), { status: 'kicked' });
    this._emit('kicked', payload);
    return { ok: false, kicked: true, status: 'kicked' };
  }

  _handleTemplateCardEvent(frame) {
    const body = objectOrEmpty(frame?.body);
    const event = objectOrEmpty(body.event);
    const eventKey = cleanText(event.event_key ?? event.key ?? body.event_key ?? body.key);
    const rawTaskId = cleanText(event.task_id ?? body.task_id ?? event.approval_id ?? body.approval_id);
    const keyMatch = /^approval:([^:]+):(?:approve|reject)$/i.exec(eventKey);
    const taskId = rawTaskId || keyMatch?.[1] || '';
    const approvalId = taskId ? (this.approvalTaskIds.get(taskId) ?? taskId) : null;
    // WeCom 的模板卡片点击回调在单聊中可能不带 from.userid；卡片是发到
    // 管理员私聊的，此时用发送目标作为点击者，仍由 bridge 校验其管理员身份。
    let userId = cleanText(body.from?.userid) || null;
    if (!userId && approvalId) {
      const target = this.approvalTargets.get(approvalId);
      if (target?.type === 'user') userId = cleanText(target.target) || null;
    }
    const payload = {
      approvalId,
      taskId: taskId || null,
      eventKey,
      key: eventKey,
      questionKey: cleanText(event.question_key ?? body.question_key) || null,
      selectedItems: event.selected_items ?? body.selected_items ?? null,
      userId,
      sessionKey: sessionKeyForFrame(body),
      frame,
      body,
    };
    this._info('wecom.template_card_event', {
      event_key: eventKey.slice(0, 80),
      has_task_id: Boolean(taskId),
      has_user: Boolean(userId),
    });
    if (!approvalId) this._warn('wecom.template_card_missing_id', { event_key: eventKey.slice(0, 80) });
    this._emit('template_card_event', payload);
    if (approvalId || /^approval:/i.test(eventKey)) this._emit('approval', payload);
    if (/question/i.test(eventKey) || payload.questionKey) this._emit('question', payload);
    return payload;
  }

  async replyStream(frame, streamId, content, finish = false, options = {}) {
    if (finish && typeof finish === 'object') {
      options = finish;
      finish = Boolean(options.finish);
    }
    if (!this.sdkClient?.replyStream) throw new TypeError('企微 SDK 未提供 replyStream');
    if (!frame?.headers?.req_id) throw new TypeError('回复流缺少 frame.headers.req_id');
    const key = cleanText(streamId);
    if (!key) throw new TypeError('streamId 不能为空');
    const sessionKey = options.sessionKey ?? sessionKeyForFrame(frame) ?? 'unknown';
    const decision = this.rateLimiter.acquire(sessionKey, finish ? 'final' : 'stream_chunk');
    if (!decision.allowed) {
      this._warn('wecom.reply_stream_throttled', {
        session_key: sessionKey,
        finish: Boolean(finish),
        retry_after_ms: decision.retry_after_ms,
      });
      return { ok: false, rate_limited: true, retry_after_ms: decision.retry_after_ms, sent_at: null };
    }
    try {
      const text = truncateUtf8(content, TEXT_LIMIT);
      const response = await this.sdkClient.replyStream(frame, key, text, Boolean(finish));
      return { ok: true, rate_limited: false, response, sent_at: new Date().toISOString() };
    } catch (error) {
      this._error('wecom.reply_stream_failed', error, { session_key: sessionKey });
      throw error;
    }
  }

  async replyWelcome(frame, content) {
    if (!this.sdkClient?.replyWelcome) throw new TypeError('企微 SDK 未提供 replyWelcome');
    const sessionKey = sessionKeyForFrame(frame) ?? 'u:unknown';
    const decision = this.rateLimiter.acquire(sessionKey, 'normal');
    if (!decision.allowed) return { ok: false, rate_limited: true, retry_after_ms: decision.retry_after_ms };
    const response = await this.sdkClient.replyWelcome(frame, { msgtype: 'text', text: { content: String(content ?? '') } });
    return { ok: true, rate_limited: false, response, sent_at: new Date().toISOString() };
  }

  async sendMessage(chatId, content, options = {}) {
    if (!this.sdkClient?.sendMessage) throw new TypeError('企微 SDK 未提供 sendMessage');
    const target = cleanText(chatId);
    if (!target) throw new TypeError('chatId 不能为空');
    const sessionKey = options.sessionKey ?? `c:${target}`;
    const decision = this.rateLimiter.acquire(sessionKey, options.kind ?? 'normal');
    if (!decision.allowed) {
      this._warn('wecom.send_throttled', { session_key: sessionKey, retry_after_ms: decision.retry_after_ms });
      return { ok: false, rate_limited: true, retry_after_ms: decision.retry_after_ms, sent_at: null };
    }
    const mentionUserids = [...new Set((Array.isArray(options.mentionUserids) ? options.mentionUserids : options.mentionUserids ? [options.mentionUserids] : [])
      .map(cleanText)
      .filter(Boolean))];
    const mentionEntries = Array.isArray(options.mentions) && options.mentions.length
      ? options.mentions.map((entry) => ({
        userid: cleanText(entry?.userid ?? entry?.userId),
        name: cleanText(entry?.name ?? entry?.displayName),
      }))
      : mentionUserids.map((userid) => ({ userid, name: '' }));
    // WeCom's active-push markdown body has no mentioned_list field, so the
    // visible "@名称" text is what actually mentions a member in the group.
    const mentions = mentionEntries
      .map((entry) => `@${entry.name || entry.userid}`)
      .filter((text) => text !== '@')
      .join(' ');
    const text = truncateUtf8(`${String(content ?? '')}${mentions ? `\n\n${mentions}` : ''}`, TEXT_LIMIT);
    try {
      const response = await this.sdkClient.sendMessage(target, {
        msgtype: 'markdown',
        markdown: { content: text },
      });
      const errcode = response?.errcode ?? response?.body?.errcode;
      const errmsg = cleanText(response?.errmsg ?? response?.body?.errmsg);
      if (errcode !== undefined && Number(errcode) !== 0) {
        const code = Number(errcode);
        this._warn('wecom.send_rejected', { session_key: sessionKey, errcode: code, errmsg: errmsg.slice(0, 120) });
        return {
          ok: false,
          rate_limited: code === 45009,
          errcode: code,
          error: errmsg ? `企微拒绝发送(${code})：${errmsg}` : `企微拒绝发送(错误码 ${code})`,
          response,
          sent_at: null,
        };
      }
      return { ok: true, rate_limited: false, response, sent_at: new Date().toISOString() };
    } catch (error) {
      this._error('wecom.send_failed', error, { session_key: sessionKey });
      throw error;
    }
  }

  async sendApprovalCard(chatId, approvalId, request = {}, options = {}) {
    if (approvalId && typeof approvalId === 'object' && !Array.isArray(approvalId)) {
      const firstArgument = cleanText(chatId);
      request = approvalId;
      options = request && typeof request === 'object' ? request : {};
      approvalId = request.approvalId ?? request.approval_id ?? firstArgument;
      chatId = request.chatId ?? request.chat_id ?? request.adminUserid ?? request.admin_userid;
    }
    if (!this.sdkClient?.sendMessage) throw new TypeError('企微 SDK 未提供 sendMessage');
    const target = cleanText(chatId);
    const id = cleanText(approvalId);
    if (!target || !id) throw new TypeError('sendApprovalCard 需要 chatId 和 approvalId');
    const sessionKey = options.sessionKey ?? `c:${target}`;
    const decision = this.rateLimiter.acquire(sessionKey, 'card');
    if (!decision.allowed) return { ok: false, rate_limited: true, retry_after_ms: decision.retry_after_ms };
    const card = buildApprovalCard(id, request);
    const taskId = taskIdForApproval(id);
    const response = await this.sdkClient.sendMessage(target, { msgtype: 'template_card', template_card: card });
    this.approvalChats.set(id, target);
    this.approvalTargets.set(id, { target, type: cleanText(options.targetType) === 'chat' ? 'chat' : 'user' });
    this.approvalTaskIds.set(taskId, id);
    return { ok: true, sent_at: new Date().toISOString(), response, card };
  }

  async updateApprovalCard(frame, approvalId, request = {}, options = {}) {
    if (typeof frame === 'string' && typeof approvalId !== 'string') {
      request = approvalId ?? {};
      approvalId = frame;
      frame = request.frame;
    } else if (approvalId && typeof approvalId === 'object' && !Array.isArray(approvalId)) {
      options = request && typeof request === 'object' ? request : {};
      request = approvalId;
      approvalId = request.approvalId ?? request.approval_id ?? request.taskId ?? request.task_id;
    }
    if (!this.sdkClient?.updateTemplateCard) throw new TypeError('企微 SDK 未提供 updateTemplateCard');
    if (!frame?.headers?.req_id) throw new TypeError('更新审批卡片缺少事件 frame');
    const id = cleanText(approvalId ?? request.approvalId ?? request.approval_id);
    if (!id) throw new TypeError('approvalId 不能为空');
    const sessionKey = options.sessionKey ?? sessionKeyForFrame(frame) ?? `approval:${id}`;
    const decision = this.rateLimiter.acquire(sessionKey, 'card');
    if (!decision.allowed) return { ok: false, rate_limited: true, retry_after_ms: decision.retry_after_ms };
    const decisionValue = options.decision ?? request.status ?? request.decision ?? 'rejected';
    const card = buildApprovalResultCard(id, decisionValue, request);
    const userids = Array.isArray(options.userids) ? options.userids : undefined;
    const response = await this.sdkClient.updateTemplateCard(frame, card, userids);
    return { ok: true, sent_at: new Date().toISOString(), response, card };
  }

  async sendAttachments(chatId, attachmentPaths = [], options = {}) {
    if (!this.sdkClient?.uploadMedia || !this.sdkClient?.sendMediaMessage) {
      throw new TypeError('企微 SDK 未提供附件发送能力');
    }
    const sent = [];
    for (const source of attachmentPaths) {
      const sessionKey = options.sessionKey ?? `c:${cleanText(chatId)}`;
      const decision = this.rateLimiter.acquire(sessionKey, 'normal');
      if (!decision.allowed) throw new Error("附件发送频率受限，请 " + decision.retry_after_ms + "ms 后重试");
      const absolute = path.resolve(String(source));
      if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) throw new TypeError(`附件不存在：${path.basename(absolute)}`);
      const buffer = fs.readFileSync(absolute);
      const upload = await this.sdkClient.uploadMedia(buffer, { type: options.mediaType ?? 'file', filename: path.basename(absolute) });
      const response = await this.sdkClient.sendMediaMessage(cleanText(chatId), options.mediaType ?? 'file', upload.media_id);
      sent.push({ path: absolute, media_id: upload.media_id, response });
    }
    return sent;
  }

  async downloadAttachment(fileInfo, destDir) {
    if (!this.sdkClient?.downloadFile) throw new TypeError('企微 SDK 未提供 downloadFile');
    const info = objectOrEmpty(fileInfo);
    const url = cleanText(info.url);
    if (!url) throw new TypeError('附件下载地址不能为空');
    const directory = path.resolve(cleanText(destDir));
    fs.mkdirSync(directory, { recursive: true });
    const downloaded = await this.sdkClient.downloadFile(url, info.aeskey ?? info.aes_key);
    if (!downloaded?.buffer || !Buffer.isBuffer(downloaded.buffer)) throw new TypeError('企微 SDK 未返回附件 Buffer');
    const filename = safeFilename(downloaded.filename ?? info.filename ?? info.name, `attachment-${Date.now()}.bin`);
    const target = saveDownload(directory, filename, downloaded.buffer);
    return {
      path: target,
      filename: path.basename(target),
      size_bytes: downloaded.buffer.byteLength,
      sha256: crypto.createHash('sha256').update(downloaded.buffer).digest('hex'),
    };
  }

  getRateLimiter() {
    return this.rateLimiter;
  }
}

export default WeComChannel;
