import path from 'node:path';

import { archiveMaterial as archiveProjectMaterial, resolveProjectDir } from './projects.js';
import { summarizeMessage } from './logger.js';
import {
  commitFacts as commitProjectFacts,
  decideException as decideProjectException,
  registerSource as registerProjectSource,
  reviewSnapshot as reviewProjectSnapshot,
  saveReport as saveProjectReport,
} from './facts.js';
import { isInsideRoot, physicalPath } from './tool-scope.js';

const TOOL_NAMES = Object.freeze([
  'bluebot_project_resolve',
  'bluebot_project_list',
  'bluebot_archive_material',
  'bluebot_wecom_send',
  'bluebot_todo_upsert',
  'bluebot_todo_list',
  'bluebot_user_resolve',
  'bluebot_source_register',
  'bluebot_fact_commit',
  'bluebot_project_review',
  'bluebot_exception_decide',
  'bluebot_report_save',
]);

const TOOL_DESCRIPTIONS = Object.freeze({
  bluebot_project_resolve: '解析当前会话或指定项目名对应的项目元信息、最新主通知群、关联群和成员。',
  bluebot_project_list: '列出所有已配置项目及其最新主通知群、工作区路径和基本统计。',
  bluebot_archive_material: '将入站附件归档到指定项目，并返回相对路径、大小和 SHA-256。',
  bluebot_wecom_send: '向指定企微会话或项目主通知群/成员私聊发送消息（传 project_id 或 project_name 时实时取最新主通知群）。群聊 @ 用户请传 mention_names，正文会以 @名称 形式真实提及。',
  bluebot_todo_upsert: '新增或更新一条项目待办。负责人可传 assignee_userid 或 assignee_name。',
  bluebot_todo_list: '按项目、负责人或状态查询待办。',
  bluebot_user_resolve: '按姓名、别名或 userid 查询用户目录，返回可用于发消息、@ 提及和指派待办的 userid。',
  bluebot_source_register: '登记文本、引用或文件来源，计算全文指纹并保存可用于事实提交的摘要。',
  bluebot_fact_commit: '将来源中的候选事实按项目规则自动发布、保持、拒绝或送入待裁决。',
  bluebot_project_review: '生成项目巡查快照，汇总新来源、待裁决、逾期待办、陈旧资料和缺失字段。',
  bluebot_exception_decide: '由系统管理员或项目管理员批准或拒绝一条待裁决事实。',
  bluebot_report_save: '保存日巡查或周复盘报告，并登记报告产物指纹。',
});

const TOOL_SCHEMAS = Object.freeze({
  bluebot_project_resolve: {
    type: 'object',
    properties: {
      project_name: { type: 'string' },
      project_id: { type: 'string' },
      chat_id: { type: 'string' },
    },
    additionalProperties: false,
  },
  bluebot_project_list: { type: 'object', properties: {}, additionalProperties: false },
  bluebot_archive_material: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      source_path: { type: 'string' },
      version_tag: { type: 'string' },
    },
    required: ['project_id', 'source_path'],
    additionalProperties: false,
  },
  bluebot_wecom_send: {
    type: 'object',
    properties: {
      chat_id: { type: 'string' },
      project_id: { type: 'string' },
      project_name: { type: 'string' },
      target_userid: { type: 'string' },
      target_name: { type: 'string' },
      content: { type: 'string' },
      mention_userids: { type: 'array', items: { type: 'string' } },
      mention_names: { type: 'array', items: { type: 'string' } },
      attachment_paths: { type: 'array', items: { type: 'string' } },
    },
    required: ['content'],
    additionalProperties: false,
  },
  bluebot_todo_upsert: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      title: { type: 'string' },
      assignee_userid: { type: 'string' },
      assignee_name: { type: 'string' },
      due_at: { type: 'string' },
      status: { type: 'string' },
      todo_id: { type: ['integer', 'string'] },
      source_key: { type: 'string' },
    },
    required: ['project_id', 'title'],
    additionalProperties: false,
  },
  bluebot_todo_list: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      assignee_userid: { type: 'string' },
      assignee_name: { type: 'string' },
      status: { type: 'string' },
    },
    additionalProperties: false,
  },
  bluebot_user_resolve: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      userid: { type: 'string' },
      query: { type: 'string' },
    },
    additionalProperties: false,
  },
  bluebot_source_register: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      kind: { type: 'string', enum: ['text', 'quote', 'file'] },
      text: { type: 'string' },
      file_path: { type: 'string' },
      version_label: { type: 'string' },
      fact_time: { type: 'string' },
      anchor: { type: 'string' },
    },
    required: ['project_id', 'kind'],
    additionalProperties: false,
  },
  bluebot_fact_commit: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      source_id: { type: 'string' },
      candidates: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: { type: 'object', additionalProperties: true },
      },
    },
    required: ['project_id', 'source_id', 'candidates'],
    additionalProperties: false,
  },
  bluebot_project_review: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      since: { type: 'string' },
    },
    required: ['project_id'],
    additionalProperties: false,
  },
  bluebot_exception_decide: {
    type: 'object',
    properties: {
      exception_id: { type: 'string' },
      decision: { type: 'string', enum: ['approve', 'reject'] },
      note: { type: 'string' },
    },
    required: ['exception_id', 'decision'],
    additionalProperties: false,
  },
  bluebot_report_save: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      kind: { type: 'string', enum: ['daily', 'weekly'] },
      window_key: { type: 'string' },
      content: { type: 'string' },
      cursor_after: { type: 'string' },
    },
    required: ['project_id', 'kind', 'window_key', 'content'],
    additionalProperties: false,
  },
});

function asArgs(args) {
  if (args === undefined || args === null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new TypeError('工具参数必须是对象');
  return args;
}

function requiredString(args, key, label = key) {
  const value = args[key] === undefined || args[key] === null ? '' : String(args[key]).trim();
  if (!value) throw new TypeError(`${label} 不能为空`);
  return value;
}

function optionalString(args, key) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function stringList(value) {
  if (value === undefined || value === null || value === '') return [];
  const items = Array.isArray(value) ? value : String(value).split(/[,;，；\s]+/u);
  return [...new Set(items.map((item) => String(item).trim()).filter(Boolean))];
}

function toUserError(error) {
  const text = String(error?.message ?? error ?? '').trim();
  if (!text) return '操作失败，请稍后重试';
  if (/ENOENT|不存在/.test(text)) return '目标文件或记录不存在';
  if (/outside|严格位于|路径/.test(text)) return '路径不在允许的项目目录内';
  if (/SQLITE|database/i.test(text)) return '本地数据读写失败';
  if (/rate|限速|thrott/i.test(text)) return '发送频率受限，请稍后重试';
  return text.replace(/[A-Za-z]:\\[^\s，。]+/g, '[本机路径]').slice(0, 240);
}

function safeAuditArgs(args) {
  const output = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (key === 'content' || key === 'body' || key === 'text' || key === 'summary' || key === 'detail') {
      output[key] = summarizeMessage(value, false);
    } else if (Array.isArray(value)) {
      output[key] = value.map((item) => {
        if (typeof item === 'string') return item.slice(0, 200);
        if (item && typeof item === 'object') return safeAuditArgs(item);
        return item;
      });
    } else if (typeof value === 'string') {
      output[key] = value.slice(0, 240);
    } else if (value && typeof value === 'object') {
      output[key] = safeAuditArgs(value);
    } else {
      output[key] = value;
    }
  }
  return output;
}

function contextMeta(context = {}) {
  return {
    trace_id: context.trace_id ?? context.traceId ?? null,
    session_key: context.session_key ?? context.sessionKey ?? null,
    actor: context.actor ?? context.userid ?? context.userId ?? context.requester ?? 'agent',
    source: context.source ?? 'agent',
  };
}

function appendAudit(store, logger, event, name, args, context, decision, extra = {}) {
  try {
    return store.appendAudit({
      ...contextMeta(context),
      level: decision === 'error' ? 'ERROR' : 'INFO',
      event,
      tool_name: name,
      decision,
      details: {
        args: safeAuditArgs(args),
        ...extra,
      },
    });
  } catch (error) {
    logger?.warn?.('tools.audit_failed', {
      tool_name: name,
      error_code: error?.code ?? null,
      error_name: error?.name ?? 'Error',
    });
    return null;
  }
}

function projectsRootFrom(projects, explicitRoot) {
  const candidates = [
    explicitRoot,
    projects?.projectsRoot,
    projects?.projects_root,
    projects?.root,
    projects?.projectRoot,
    projects?.config?.projectsRoot,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return path.resolve(candidate);
  }
  return null;
}

function projectDirectory(projects, projectId, explicitRoot) {
  for (const method of ['resolveProjectDir', 'getProjectDir', 'projectDir']) {
    if (typeof projects?.[method] !== 'function') continue;
    try {
      const root = projectsRootFrom(projects, explicitRoot);
      const value = method === 'projectDir'
        ? projects[method](projectId)
        : root
          ? projects[method](root, projectId)
          : projects[method](projectId);
      if (value) return path.resolve(value);
    } catch {
      // Try the next compatible project-path adapter.
    }
  }
  const root = projectsRootFrom(projects, explicitRoot);
  return root ? resolveProjectDir(root, projectId) : null;
}

function projectView(store, projects, project, explicitRoot) {
  if (!project) return null;
  const dir = projectDirectory(projects, project.project_id, explicitRoot);
  const chats = typeof store.listProjectChats === 'function'
    ? store.listProjectChats(project.project_id).map((chat) => ({
        chat_id: chat.chat_id,
        chat_name: chat.chat_name || '',
        is_primary: Boolean(chat.isPrimary ?? chat.is_primary),
      }))
    : (project.chat_id ? [{ chat_id: project.chat_id, chat_name: '', is_primary: true }] : []);
  return {
    project_id: project.project_id,
    name: project.name,
    chat_id: project.chat_id ?? null,
    chats,
    notify_enabled: Boolean(project.notify_enabled),
    dir_path: dir,
    workspace_path: dir,
    ledger_files: dir ? {
      progress: path.join(dir, 'progress.md'),
      materials: path.join(dir, 'materials.md'),
      feedback: path.join(dir, 'feedback.md'),
      archive: path.join(dir, 'archive'),
    } : null,
    members: store.listMembers(project.project_id).map((member) => ({
      userid: member.userid,
      name: member.display_name ?? member.name ?? member.userid,
      role: member.role ?? null,
      is_admin: Boolean(member.isAdmin ?? member.is_admin),
      notify_on_update: Boolean(member.notify_on_update),
    })),
  };
}

function todoSummary(todo) {
  if (!todo) return null;
  return {
    id: todo.id,
    project_id: todo.project_id ?? null,
    title: todo.title,
    assignee_userid: todo.assignee_userid ?? null,
    due_at: todo.due_at ?? null,
    status: todo.status,
    wecom_todo_id: todo.wecom_todo_id ?? null,
    created_by: todo.created_by ?? null,
    source_key: todo.source_key ?? null,
    created_at: todo.created_at,
    updated_at: todo.updated_at,
  };
}

function normalizeStatus(value, fallback = 'open') {
  const status = value === undefined || value === null || String(value).trim() === ''
    ? fallback
    : String(value).trim().toLowerCase();
  if (!status) return undefined;
  if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(status)) throw new TypeError('status 格式无效');
  return status;
}export function createBlueBotTools(deps = {}) {
  const { store, projects, channel, logger, projectsRoot, config, getSessionActor, getSessionTurn } = deps;
  if (!store) throw new TypeError('createBlueBotTools 需要 store');
  if (!projects) throw new TypeError('createBlueBotTools 需要 projects');
  if (!channel) throw new TypeError('createBlueBotTools 需要 channel');

  function resolveCaller(context = {}) {
    const sessionId = context.sessionId ?? context.session_id ?? context.agent?.session?.id ?? context.agent?.id ?? null;
    let sessionKey = context.sessionKey ?? context.session_key ?? null;
    if (!sessionKey && sessionId && typeof store.findSessionKeyBySessionId === 'function') {
      sessionKey = store.findSessionKeyBySessionId(sessionId);
    }
    if (!sessionKey && sessionId) {
      const patrol = /^bb-patrol-(.+)-(daily|weekly)$/u.exec(String(sessionId));
      if (patrol) {
        return {
          hasIdentity: true,
          mode: 'schedule',
          sessionKey: null,
          sessionId: String(sessionId),
          userid: null,
          chatId: null,
          isSystemAdmin: false,
          projectId: patrol[1],
          patrolKind: patrol[2],
          sessionCwd: context.agent?.session?.header?.cwd ?? null,
        };
      }
    }
    let mode = null;
    let userid = null;
    let chatId = null;
    if (sessionKey) {
      // Identity comes from the mapped session only; userid/actor fields in the call context are not trusted.
      if (String(sessionKey).startsWith('u:')) {
        mode = 'dm';
        userid = String(sessionKey).slice(2);
      } else if (String(sessionKey).startsWith('g:')) {
        mode = 'group';
        chatId = String(sessionKey).slice(2);
        userid = sessionId && typeof getSessionActor === 'function' ? getSessionActor(sessionId) ?? null : null;
      }
    }
    const adminUsers = Array.isArray(config?.adminUsers) ? config.adminUsers : [];
    const isSystemAdmin = Boolean(userid && adminUsers.includes(String(userid)));
    // Only a session BlueBot itself mapped to a WeCom DM or group counts as an identity;
    // a bare userid in the call context is not trusted.
    const hasIdentity = mode === 'dm' || mode === 'group';
    return {
      hasIdentity,
      mode,
      sessionKey: sessionKey || null,
      sessionId: sessionId || null,
      userid: userid ? String(userid) : null,
      chatId: chatId ? String(chatId) : null,
      isSystemAdmin,
      projectId: null,
      sessionCwd: context.agent?.session?.header?.cwd ?? null,
    };
  }

  /** Project ids this caller may read; `null` means every project (system admin). */
  function accessibleProjectIds(caller) {
    if (!caller.hasIdentity) return new Set();
    if (caller.mode === 'schedule') return new Set(caller.projectId ? [caller.projectId] : []);
    if (caller.isSystemAdmin) return null;
    const ids = new Set();
    if (caller.mode === 'group') {
      const bound = caller.chatId ? store.resolveProject?.({ chat_id: caller.chatId }) : null;
      if (bound) ids.add(bound.project_id);
      return ids;
    }
    for (const project of store.listProjects()) {
      const members = store.listMembers?.(project.project_id) ?? [];
      if (members.some((member) => String(member.userid) === caller.userid)) ids.add(project.project_id);
      else if (caller.userid && store.isProjectAdmin?.(project.project_id, caller.userid)) ids.add(project.project_id);
    }
    return ids;
  }

  function canAccessProject(caller, projectId) {
    const ids = accessibleProjectIds(caller);
    return ids === null || ids.has(String(projectId));
  }

  /** Physical roots whose files this caller may hand to the channel or archive. */
  function callerFileRoots(caller) {
    if (caller.mode === 'schedule') {
      const dir = caller.projectId ? projectDirectory(projects, caller.projectId, projectsRoot) : null;
      return dir ? [physicalPath(dir)] : [];
    }
    const roots = [];
    if (caller.sessionCwd) roots.push(caller.sessionCwd);
    const ids = accessibleProjectIds(caller);
    for (const project of store.listProjects()) {
      if (ids !== null && !ids.has(project.project_id)) continue;
      const dir = projectDirectory(projects, project.project_id, projectsRoot);
      if (dir) roots.push(dir);
    }
    return roots.map((root) => physicalPath(root));
  }

  function assertFileWithinCallerRoots(caller, candidate, label) {
    const roots = callerFileRoots(caller);
    let physical;
    try {
      physical = physicalPath(candidate, caller.sessionCwd ?? projectsRootFrom(projects, projectsRoot) ?? process.cwd());
    } catch {
      throw new Error(`权限不足：${label}无法解析`);
    }
    if (!roots.some((root) => isInsideRoot(root, physical))) {
      throw new Error(`权限不足：${label}不在当前会话授权范围内`);
    }
  }

  function factsDeps() {
    return {
      store,
      projects,
      projectsRoot,
      config,
      logger,
      now: typeof deps.now === 'function' ? deps.now : () => deps.now ?? new Date(),
    };
  }

  async function sessionTurn(caller) {
    if (!caller.sessionId || typeof getSessionTurn !== 'function') return null;
    try {
      return await getSessionTurn(caller.sessionId);
    } catch {
      return null;
    }
  }

  function turnAnchor(turn, fallback) {
    if (typeof turn === 'string' && turn.trim()) return turn.trim();
    const candidates = [
      turn?.anchor,
      turn?.message_id,
      turn?.messageId,
      turn?.msg_id,
      turn?.msgId,
      turn?.id,
      turn?.turn_id,
      turn?.turnId,
    ];
    return candidates.map((value) => (value === undefined || value === null ? '' : String(value).trim())).find(Boolean) ?? fallback;
  }

  function turnReceivedAt(turn, fallback) {
    const candidates = [
      turn?.received_at,
      turn?.receivedAt,
      turn?.started_at,
      turn?.startedAt,
      turn?.timestamp,
      turn?.time,
    ];
    return candidates.map((value) => (value === undefined || value === null ? '' : String(value).trim())).find(Boolean) ?? fallback;
  }

  function requireProjectAccess(caller, projectId) {
    if (!caller.hasIdentity || !canAccessProject(caller, projectId)) throw new Error('权限不足：不可访问该项目');
    const project = store.getProject(projectId);
    if (!project) throw new Error('项目不存在');
    return project;
  }

  function userView(user, includeNote = true) {
    if (!user) return null;
    return {
      userid: user.userid,
      name: user.name || '',
      aliases: Array.isArray(user.aliases) ? user.aliases : [],
      role: user.role || '',
      ...(includeNote ? { note: user.note || '' } : {}),
    };
  }

  /** User ids the caller may look up: `null` means the whole directory (system admin). */
  function visibleUserIds(caller) {
    if (caller.isSystemAdmin) return null;
    const ids = new Set();
    for (const project of store.listProjects()) {
      if (!canAccessProject(caller, project.project_id)) continue;
      for (const member of store.listMembers?.(project.project_id) ?? []) ids.add(String(member.userid));
    }
    return ids;
  }

  function resolveDirectoryUser(query) {
    if (typeof store.resolveUser !== 'function') return { ok: false, reason: 'unsupported', candidates: [] };
    return store.resolveUser(query);
  }

  function requireDirectoryUser(query, label = '用户') {
    const result = resolveDirectoryUser(query);
    if (result.ok) return result.user;
    if (result.reason === 'ambiguous') {
      const names = result.candidates.map((user) => `${user.name || user.userid}(${user.userid})`).join('、');
      throw new Error(`${label}「${query}」匹配到多个用户：${names}，请给出更精确的姓名或直接提供 userid`);
    }
    throw new Error(`用户目录中没有${label}「${query}」，请先在控制台「用户管理」补充名称，或直接提供 userid`);
  }

  function resolveMentions(args) {
    const entries = [];
    const unresolved = [];
    for (const userid of stringList(args.mention_userids)) {
      const user = typeof store.getUser === 'function' ? store.getUser(userid) : null;
      entries.push({ userid, name: user?.name || '' });
    }
    for (const name of stringList(args.mention_names)) {
      const result = resolveDirectoryUser(name);
      if (result.ok) entries.push({ userid: result.user.userid, name: result.user.name || name });
      else if (result.reason === 'ambiguous') requireDirectoryUser(name, '提及用户');
      else {
        entries.push({ userid: '', name });
        unresolved.push(name);
      }
    }
    return { entries, unresolved };
  }

  function assertProjectWriteAllowed(caller, projectId) {
    if (!caller.hasIdentity) throw new Error('权限不足：无法确认当前会话身份');
    if (caller.mode === 'schedule') throw new Error('权限不足：无人值守会话不可执行此写操作');
    if (caller.isSystemAdmin) return;
    if (caller.mode === 'dm') {
      if (!caller.userid || !store.isProjectAdmin?.(projectId, caller.userid)) {
        throw new Error('权限不足：仅系统管理员或该项目的项目管理员可在私聊中修改该项目数据');
      }
      return;
    }
    if (caller.mode === 'group') {
      const boundProject = caller.chatId ? store.resolveProject?.({ chat_id: caller.chatId }) : null;
      const isBoundHere = boundProject?.project_id === projectId;
      const isProjAdmin = Boolean(caller.userid && store.isProjectAdmin?.(projectId, caller.userid));
      if (!isBoundHere && !isProjAdmin) {
        throw new Error('权限不足：群聊内仅可操作本群绑定项目的数据');
      }
    }
  }

  function assertSendAllowed(caller, targetId, targetProject = null, explicitProject = null) {
    if (!caller.hasIdentity) throw new Error('权限不足：无法确认当前会话身份');
    if (caller.mode === 'schedule') throw new Error('权限不足：无人值守会话不可发送消息');
    if (caller.isSystemAdmin) return;
    const proj = explicitProject ?? targetProject;
    if (caller.mode === 'dm') {
      if (targetId === caller.userid && !proj) return;
      if (proj) {
        if (!caller.userid || !store.isProjectAdmin?.(proj.project_id, caller.userid)) {
          throw new Error('权限不足：仅系统管理员或该项目的项目管理员可主动发送项目群通知');
        }
        return;
      }
      const isGroupTarget = Boolean(store.getGroupSession?.(targetId));
      if (isGroupTarget) {
        throw new Error('权限不足：无法向未负责的群聊发送通知');
      }
      // Sending DM to another colleague: caller must be project admin of a shared project.
      const shared = caller.userid ? (store.listSharedMemberProjects?.(caller.userid, targetId) ?? []) : [];
      if (!shared.length) {
        throw new Error('权限不足：仅系统管理员或所属项目的项目管理员可私聊通知该项目成员');
      }
      return;
    }
    if (caller.mode === 'group') {
      if (targetId === caller.chatId) return;
      const groupProject = caller.chatId ? store.resolveProject?.({ chat_id: caller.chatId }) : null;
      if (proj && groupProject?.project_id === proj.project_id) return;
      if (proj && caller.userid && store.isProjectAdmin?.(proj.project_id, caller.userid)) return;
      throw new Error('权限不足：群聊中仅可向当前群或本项目关联群发送消息');
    }
  }

  async function audited(name, rawArgs, context, execute) {
    let args;
    try {
      args = asArgs(rawArgs);
      const result = await execute(args, context ?? {});
      appendAudit(store, logger, 'tool.call', name, args, context, 'success', {
        result_ok: result?.ok !== false,
      });
      return result;
    } catch (error) {
      const message = toUserError(error);
      appendAudit(store, logger, 'tool.call', name, args ?? rawArgs ?? {}, context, 'error', {
        error_code: error?.code ?? null,
        error_message: message,
      });
      logger?.warn?.('tools.call_failed', {
        ...contextMeta(context),
        tool_name: name,
        error_code: error?.code ?? null,
        error_name: error?.name ?? 'Error',
      });
      return { ok: false, error: message };
    }
  }

  const tools = {
    bluebot_project_resolve(rawArgs, context = {}) {
      return audited('bluebot_project_resolve', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const query = {
          name: optionalString(args, 'project_name'),
          project_id: optionalString(args, 'project_id'),
          chat_id: optionalString(args, 'chat_id') ?? caller.chatId ?? context.chat_id ?? context.chatId,
        };
        if (!query.name && !query.project_id && !query.chat_id) throw new TypeError('请提供项目名、项目 ID 或 chat_id');
        const project = store.resolveProject(query);
        if (!project || !canAccessProject(caller, project.project_id)) throw new Error('未找到匹配项目');
        return projectView(store, projects, project, projectsRoot);
      });
    },

    bluebot_project_list(rawArgs, context = {}) {
      return audited('bluebot_project_list', rawArgs, context, async () => {
        const caller = resolveCaller(context);
        const list = store.listProjects()
          .filter((project) => canAccessProject(caller, project.project_id))
          .map((project) => {
            const view = projectView(store, projects, project, projectsRoot);
            const todos = store.listTodos({ project_id: project.project_id });
            return {
              ...view,
              member_count: view.members.length,
              todo_count: todos.length,
              open_todo_count: todos.filter((todo) => todo.status === 'open').length,
            };
          });
        return { projects: list };
      });
    },

    bluebot_archive_material(rawArgs, context = {}) {
      return audited('bluebot_archive_material', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const projectId = requiredString(args, 'project_id', 'project_id');
        const sourcePath = requiredString(args, 'source_path', 'source_path');
        const project = store.getProject(projectId);
        if (!project) throw new Error('项目不存在');
        assertProjectWriteAllowed(caller, projectId);
        assertFileWithinCallerRoots(caller, sourcePath, '附件来源');
        const projectDir = projectDirectory(projects, projectId, projectsRoot);
        if (!projectDir) throw new Error('无法解析项目目录');
        const root = projectsRootFrom(projects, projectsRoot);
        const archiver = typeof projects.archiveMaterial === 'function' ? projects.archiveMaterial : archiveProjectMaterial;
        const result = archiver(projectDir, sourcePath, optionalString(args, 'version_tag'), root ? { projectsRoot: root } : {});
        return {
          archive_rel_path: result.archive_rel_path,
          size_bytes: result.size_bytes,
          sha256: result.sha256,
        };
      });
    },

    bluebot_wecom_send(rawArgs, context = {}) {
      return audited('bluebot_wecom_send', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const content = requiredString(args, 'content', 'content');
        const reqProjectId = optionalString(args, 'project_id');
        const reqProjectName = optionalString(args, 'project_name');
        const targetName = optionalString(args, 'target_name');
        const targetUserid = optionalString(args, 'target_userid')
          ?? (targetName ? requireDirectoryUser(targetName, '接收人').userid : undefined);
        let explicitProject = null;
        if (reqProjectId || reqProjectName) {
          explicitProject = store.resolveProject({ project_id: reqProjectId, name: reqProjectName });
          if (!explicitProject) throw new Error('未找到目标项目');
        }
        const ownTarget = caller.mode === 'dm' ? caller.userid : caller.chatId;
        let chatId = optionalString(args, 'chat_id');
        if (!chatId && targetUserid) {
          chatId = targetUserid;
        } else if (!chatId && explicitProject) {
          chatId = explicitProject.chat_id || '';
          if (!chatId) throw new Error(`项目「${explicitProject.name}」尚未设置主通知群`);
        } else if (!chatId && caller.chatId) {
          chatId = caller.chatId;
        } else if (!chatId && ownTarget) {
          chatId = ownTarget;
        }
        if (!chatId) throw new TypeError('请提供 chat_id、target_userid 或已绑定主群的 project_id/project_name');

        const targetProject = store.resolveProject({ chat_id: chatId });
        assertSendAllowed(caller, chatId, targetProject, targetUserid ? null : explicitProject);

        const outboundEnabled = config?.outboundSendEnabled === true;
        const attachments = stringList(args.attachment_paths);
        if (!outboundEnabled) {
          if (chatId !== ownTarget) throw new Error('试点阶段暂未开放主动发送，仅可回复当前会话');
          if (attachments.length) throw new Error('试点阶段暂未开放附件发送');
        }
        for (const attachment of attachments) assertFileWithinCallerRoots(caller, attachment, '附件');

        const mentions = resolveMentions(args);
        const result = await channel.sendMessage(chatId, content, {
          mentionUserids: mentions.entries.map((entry) => entry.userid).filter(Boolean),
          mentions: mentions.entries,
          sessionKey: caller.sessionKey ?? context.session_key ?? context.sessionKey,
        });
        if (result?.ok === false) {
          return {
            ok: false,
            sent_at: null,
            target_chat_id: chatId,
            rate_limited: Boolean(result.rate_limited),
            retry_after_ms: result.retry_after_ms,
            ...(result.errcode !== undefined ? { errcode: result.errcode } : {}),
            error: result.error || (result.rate_limited ? '发送频率受限，请稍后重试' : '消息发送失败'),
          };
        }
        if (attachments.length) {
          if (typeof channel.sendAttachments !== 'function') throw new Error('附件发送未配置');
          await channel.sendAttachments(chatId, attachments, { sessionKey: caller.sessionKey ?? context.session_key ?? context.sessionKey });
        }
        return {
          ok: true,
          target_chat_id: chatId,
          sent_at: result?.sent_at ?? new Date().toISOString(),
          rate_limited: false,
          attachment_count: attachments.length,
          mentions: mentions.entries.map((entry) => ({ userid: entry.userid || null, name: entry.name || entry.userid })),
          ...(mentions.unresolved.length ? { mentions_unresolved: mentions.unresolved } : {}),
        };
      });
    },

    bluebot_todo_upsert(rawArgs, context = {}) {
      return audited('bluebot_todo_upsert', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const projectId = requiredString(args, 'project_id', 'project_id');
        const title = requiredString(args, 'title', 'title');
        if (!store.getProject(projectId)) throw new Error('项目不存在');
        const sourceKey = optionalString(args, 'source_key');
        if (caller.mode === 'schedule') {
          requireProjectAccess(caller, projectId);
          if (!sourceKey) throw new Error('权限不足：无人值守会话仅可写入带 source_key 的跟进项');
          if (optionalString(args, 'assignee_userid') || optionalString(args, 'assignee_name') || optionalString(args, 'due_at')) {
            throw new Error('权限不足：无人值守会话不可设置负责人或截止日期');
          }
          if (normalizeStatus(args.status, 'open') !== 'open') throw new Error('权限不足：无人值守会话仅可创建 open 跟进项');
          const existing = store.getTodoBySourceKey(projectId, sourceKey);
          const todo = store.upsertTodo({
            id: existing?.id,
            project_id: projectId,
            title,
            status: 'open',
            source_key: sourceKey,
            created_by: 'patrol',
          });
          return { id: todo.id, status: todo.status, source_key: todo.source_key, synced_to_wecom: false };
        }
        assertProjectWriteAllowed(caller, projectId);
        const existingBySource = sourceKey ? store.getTodoBySourceKey(projectId, sourceKey) : null;
        const requestedTodoId = existingBySource || args.todo_id === undefined || args.todo_id === null ? null : Number(args.todo_id);
        if (requestedTodoId !== null && (!Number.isInteger(requestedTodoId) || requestedTodoId <= 0)) throw new TypeError('todo_id 必须是正整数');
        if (requestedTodoId !== null && !store.getTodo(requestedTodoId)) throw new Error('待办不存在');
        const todoId = existingBySource?.id ?? requestedTodoId;
        const assigneeName = optionalString(args, 'assignee_name');
        const assigneeUserid = optionalString(args, 'assignee_userid')
          ?? (assigneeName ? requireDirectoryUser(assigneeName, '负责人').userid : undefined);
        let todo = store.upsertTodo({
          id: todoId ?? undefined,
          project_id: projectId,
          title,
          assignee_userid: assigneeUserid,
          due_at: optionalString(args, 'due_at'),
          status: normalizeStatus(args.status, todoId ? undefined : 'open'),
          source_key: sourceKey,
          created_by: caller.userid ?? context.actor ?? context.userid ?? 'agent',
        });
        let syncedToWecom = false;
        if (typeof channel.upsertTodo === 'function') {
          const synced = await channel.upsertTodo({ ...todo, action: todoId ? 'update' : 'create' });
          if (synced && synced.ok !== false) {
            syncedToWecom = true;
            const wecomTodoId = synced.wecom_todo_id ?? synced.wecomTodoId ?? synced.id;
            if (wecomTodoId) todo = store.updateTodo(todo.id, { wecom_todo_id: wecomTodoId });
          }
        }
        return {
          id: todo.id,
          status: todo.status,
          source_key: todo.source_key ?? null,
          synced_to_wecom: syncedToWecom,
          ...(todo.wecom_todo_id ? { wecom_todo_id: todo.wecom_todo_id } : {}),
        };
      });
    },

    bluebot_source_register(rawArgs, context = {}) {
      return audited('bluebot_source_register', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const projectId = requiredString(args, 'project_id', 'project_id');
        requireProjectAccess(caller, projectId);
        const kind = requiredString(args, 'kind', 'kind');
        if (!['text', 'quote', 'file'].includes(kind)) throw new TypeError('kind 只能是 text、quote 或 file');
        const nowValue = typeof deps.now === 'function' ? deps.now() : deps.now ?? new Date();
        const nowIso = new Date(nowValue).toISOString();
        const turn = await sessionTurn(caller);
        const receivedAt = turnReceivedAt(turn, nowIso);
        const anchor = optionalString(args, 'anchor') ?? turnAnchor(turn, `turn:${nowIso}`);
        if (kind === 'file') {
          const filePath = requiredString(args, 'file_path', 'file_path');
          assertFileWithinCallerRoots(caller, filePath, '来源文件');
          return registerProjectSource(factsDeps(), {
            projectId,
            kind,
            filePath,
            versionLabel: optionalString(args, 'version_label'),
            factTime: optionalString(args, 'fact_time'),
            anchor,
            origin: caller.sessionKey,
            author: caller.userid,
            receivedAt,
            sessionCwd: caller.sessionCwd,
            allowedRoots: callerFileRoots(caller),
          });
        }
        const content = args.text === undefined || args.text === null ? '' : String(args.text);
        if (!content.trim()) throw new TypeError('text 不能为空');
        if (content.length > 20000) throw new TypeError('text 不能超过 20000 字');
        return registerProjectSource(factsDeps(), {
          projectId,
          kind,
          text: content,
          versionLabel: optionalString(args, 'version_label'),
          factTime: optionalString(args, 'fact_time'),
          anchor,
          origin: caller.sessionKey,
          author: caller.userid,
          receivedAt,
          sessionCwd: caller.sessionCwd,
          allowedRoots: callerFileRoots(caller),
        });
      });
    },

    bluebot_fact_commit(rawArgs, context = {}) {
      return audited('bluebot_fact_commit', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const projectId = requiredString(args, 'project_id', 'project_id');
        requireProjectAccess(caller, projectId);
        const sourceId = requiredString(args, 'source_id', 'source_id');
        if (!Array.isArray(args.candidates) || args.candidates.length === 0) throw new TypeError('candidates 必须是非空数组');
        if (args.candidates.length > 50) throw new TypeError('candidates 不能超过 50 条');
        return commitProjectFacts(factsDeps(), {
          projectId,
          sourceId,
          candidates: args.candidates,
          actor: caller.userid ?? (caller.mode === 'schedule' ? 'patrol' : 'agent'),
        });
      });
    },

    bluebot_project_review(rawArgs, context = {}) {
      return audited('bluebot_project_review', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const projectId = requiredString(args, 'project_id', 'project_id');
        requireProjectAccess(caller, projectId);
        return reviewProjectSnapshot(factsDeps(), {
          projectId,
          since: optionalString(args, 'since'),
        });
      });
    },

    bluebot_exception_decide(rawArgs, context = {}) {
      return audited('bluebot_exception_decide', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        if (caller.mode === 'schedule') throw new Error('权限不足：无人值守会话不可裁决');
        if (!caller.hasIdentity) throw new Error('权限不足：无法确认当前会话身份');
        const exceptionId = requiredString(args, 'exception_id', 'exception_id');
        const exception = store.getException(exceptionId);
        if (!exception) throw new Error('待裁决项不存在');
        const isProjectAdmin = Boolean(caller.userid && store.isProjectAdmin?.(exception.project_id, caller.userid));
        if (!caller.isSystemAdmin && !isProjectAdmin) throw new Error('权限不足：仅系统管理员或该项目管理员可裁决');
        return decideProjectException(factsDeps(), {
          exceptionId,
          decision: requiredString(args, 'decision', 'decision'),
          actor: caller.userid,
          note: optionalString(args, 'note'),
        });
      });
    },

    bluebot_report_save(rawArgs, context = {}) {
      return audited('bluebot_report_save', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const projectId = requiredString(args, 'project_id', 'project_id');
        requireProjectAccess(caller, projectId);
        const content = args.content === undefined || args.content === null ? '' : String(args.content);
        if (content.length > 20000) throw new TypeError('content 不能超过 20000 字');
        const kind = requiredString(args, 'kind', 'kind');
        const windowKey = requiredString(args, 'window_key', 'window_key');
        let runId = context.patrol?.runId
          ?? context.scope?.patrol?.runId
          ?? context.patrol_run_id
          ?? context.runId
          ?? null;
        if (!runId && caller.mode === 'schedule') {
          runId = store.listPatrolRuns(projectId, { kind, limit: 100 })
            .find((run) => run.status === 'running' && run.window_key === windowKey)?.run_id ?? null;
        }
        return saveProjectReport(factsDeps(), {
          projectId,
          kind,
          windowKey,
          content,
          cursorAfter: optionalString(args, 'cursor_after'),
          runId,
          actor: caller.userid ?? (caller.mode === 'schedule' ? 'patrol' : 'agent'),
        });
      });
    },

    bluebot_todo_list(rawArgs, context = {}) {
      return audited('bluebot_todo_list', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        const filters = {};
        const projectId = optionalString(args, 'project_id');
        const assignee = optionalString(args, 'assignee_userid')
          ?? (optionalString(args, 'assignee_name') ? requireDirectoryUser(args.assignee_name, '负责人').userid : undefined);
        const status = optionalString(args, 'status');
        if (projectId) filters.project_id = projectId;
        if (assignee) filters.assignee_userid = assignee;
        if (status) filters.status = status;
        const todos = store.listTodos(filters)
          .filter((todo) => !todo.project_id || canAccessProject(caller, todo.project_id));
        return { todos: todos.map(todoSummary) };
      });
    },

    bluebot_user_resolve(rawArgs, context = {}) {
      return audited('bluebot_user_resolve', rawArgs, context, async (args) => {
        const caller = resolveCaller(context);
        if (!caller.hasIdentity) throw new Error('权限不足：无法确认当前会话身份');
        const visible = visibleUserIds(caller);
        const view = (user) => userView(user, caller.isSystemAdmin);
        const query = optionalString(args, 'name') ?? optionalString(args, 'userid') ?? optionalString(args, 'query');
        if (!query) {
          const users = (typeof store.listUsers === 'function' ? store.listUsers() : [])
            .filter((user) => visible === null || visible.has(String(user.userid)));
          return { ok: true, matched: 'list', users: users.map(view), count: users.length };
        }
        const result = resolveDirectoryUser(query);
        const user = result.ok && (visible === null || visible.has(String(result.user.userid))) ? result.user : null;
        return {
          ok: Boolean(user),
          matched: user ? result.matched ?? null : null,
          reason: user ? null : 'not-found',
          user: user ? view(user) : null,
          candidates: (result.candidates ?? [])
            .filter((candidate) => visible === null || visible.has(String(candidate.userid)))
            .map(view),
        };
      });
    },
  };
  Object.defineProperty(tools, 'execute', {
    enumerable: false,
    configurable: false,
    value(name, args, context = {}) {
      const tool = tools[String(name)];
      if (typeof tool !== 'function') return Promise.resolve({ ok: false, error: '未知工具' });
      return tool(args, context);
    },
  });
  return tools;
}

export function createBlueBotToolDefinitions(deps = {}) {
  const tools = createBlueBotTools(deps);
  return TOOL_NAMES.map((name) => ({
    name,
    description: TOOL_DESCRIPTIONS[name],
    parameters: TOOL_SCHEMAS[name],
    inputSchema: TOOL_SCHEMAS[name],
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
      },
    },
    handler(args, context = {}) {
      return tools[name](args, context);
    },
    execute(args, context = {}) {
      return tools[name](args, context);
    },
  }));
}

export function registerBlueBotTools(toolsService, deps = {}) {
  if (!toolsService) throw new TypeError('registerBlueBotTools 需要 toolsService');
  const definitions = createBlueBotToolDefinitions(deps);
  for (const definition of definitions) {
    if (typeof toolsService === 'function') {
      toolsService(definition);
      continue;
    }
    if (typeof toolsService.register === 'function') {
      toolsService.register(definition);
      continue;
    }
    if (typeof toolsService.add === 'function') {
      toolsService.add(definition);
      continue;
    }
    throw new TypeError('toolsService 不支持 register/add');
  }
  return definitions;
}

export { TOOL_NAMES };
export default createBlueBotTools;