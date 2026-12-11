import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { normalizeRules } from './rules.js';

const DEFAULT_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dedup (
  msg_id TEXT PRIMARY KEY,
  session_key TEXT,
  seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dedup_expires_at ON dedup(expires_at);

CREATE TABLE IF NOT EXISTS session_map (
  session_key TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  sequence INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session_configs (
  session_key TEXT PRIMARY KEY,
  userid TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  model_provider TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL DEFAULT '',
  reasoning_effort TEXT NOT NULL DEFAULT '',
  bound_project_ids TEXT NOT NULL DEFAULT '[]',
  last_active_at TEXT NOT NULL DEFAULT '',
  message_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_configs_userid ON session_configs(userid);
CREATE INDEX IF NOT EXISTS idx_session_configs_last_active ON session_configs(last_active_at);

CREATE TABLE IF NOT EXISTS projects (
  project_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  chat_id TEXT,
  notify_enabled INTEGER NOT NULL DEFAULT 1 CHECK(notify_enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_chat_id ON projects(chat_id);
CREATE INDEX IF NOT EXISTS idx_projects_name ON projects(name);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  userid TEXT NOT NULL,
  display_name TEXT,
  role TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN (0, 1)),
  notify_on_update INTEGER NOT NULL DEFAULT 1 CHECK(notify_on_update IN (0, 1)),
  PRIMARY KEY(project_id, userid)
);
CREATE INDEX IF NOT EXISTS idx_project_members_userid ON project_members(userid);

CREATE TABLE IF NOT EXISTS project_chats (
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  chat_name TEXT NOT NULL DEFAULT '',
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN (0, 1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY(project_id, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_project_chats_chat_id ON project_chats(chat_id);

CREATE TABLE IF NOT EXISTS group_sessions (
  chat_id TEXT PRIMARY KEY,
  session_key TEXT NOT NULL UNIQUE,
  chat_name TEXT NOT NULL DEFAULT '',
  model_provider TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL DEFAULT '',
  reasoning_effort TEXT NOT NULL DEFAULT '',
  last_active_at TEXT NOT NULL DEFAULT '',
  message_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_sessions_last_active ON group_sessions(last_active_at);

CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT REFERENCES projects(project_id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  assignee_userid TEXT,
  due_at TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  wecom_todo_id TEXT,
  source_key TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_todos_project_status ON todos(project_id, status);
CREATE INDEX IF NOT EXISTS idx_todos_assignee_status ON todos(assignee_userid, status);

CREATE TABLE IF NOT EXISTS users (
  userid TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  aliases TEXT NOT NULL DEFAULT '[]',
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  last_seen_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_name ON users(name);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  approval_id TEXT NOT NULL UNIQUE,
  trace_id TEXT,
  session_key TEXT,
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '{}',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  requester TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  decision TEXT,
  decided_by TEXT,
  decision_source TEXT,
  decision_reason TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  decided_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
CREATE INDEX IF NOT EXISTS idx_approvals_created_at ON approvals(created_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'INFO',
  trace_id TEXT,
  event TEXT NOT NULL,
  session_key TEXT,
  tool_name TEXT,
  decision TEXT,
  actor TEXT,
  source TEXT,
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs(ts);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event ON audit_logs(event);
CREATE INDEX IF NOT EXISTS idx_audit_logs_trace ON audit_logs(trace_id, id);

CREATE TABLE IF NOT EXISTS metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  name TEXT NOT NULL,
  trace_id TEXT,
  session_key TEXT,
  duration_ms REAL,
  success INTEGER NOT NULL DEFAULT 1 CHECK(success IN (0, 1)),
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_metrics_name_ts ON metrics(name, ts);
CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics(ts);

CREATE TABLE IF NOT EXISTS project_rules (
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  rules_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'superseded', 'inactive')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(project_id, version)
);
CREATE INDEX IF NOT EXISTS idx_project_rules_project_status ON project_rules(project_id, status, version);
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_rules_active ON project_rules(project_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS sources (
  source_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('text', 'quote', 'file', 'ai_report')),
  origin TEXT,
  author TEXT,
  received_at TEXT NOT NULL,
  fact_time TEXT,
  version_label TEXT,
  anchor TEXT,
  sha256 TEXT NOT NULL,
  archive_rel_path TEXT,
  excerpt TEXT,
  byte_length INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, kind, sha256)
);
CREATE INDEX IF NOT EXISTS idx_sources_project_received ON sources(project_id, received_at DESC);

CREATE TABLE IF NOT EXISTS facts (
  fact_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  object_key TEXT NOT NULL,
  field TEXT NOT NULL,
  value_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('confirmed', 'reported', 'superseded')),
  source_id TEXT REFERENCES sources(source_id) ON DELETE SET NULL,
  rule_version INTEGER,
  actor TEXT,
  reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, object_key, field)
);
CREATE INDEX IF NOT EXISTS idx_facts_project_field_status ON facts(project_id, field, status);

CREATE TABLE IF NOT EXISTS fact_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  fact_id TEXT NOT NULL REFERENCES facts(fact_id) ON DELETE CASCADE,
  object_key TEXT NOT NULL,
  field TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('auto_publish', 'adjudicated', 'reported', 'superseded')),
  old_value_json TEXT,
  new_value_json TEXT,
  old_status TEXT,
  new_status TEXT,
  source_id TEXT REFERENCES sources(source_id) ON DELETE SET NULL,
  rule_version INTEGER,
  actor TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fact_events_project_id ON fact_events(project_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_fact_events_fact_id ON fact_events(fact_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_fact_events_source_id ON fact_events(source_id, id DESC);

CREATE TABLE IF NOT EXISTS exceptions (
  exception_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  object_key TEXT NOT NULL,
  field TEXT NOT NULL,
  current_value_json TEXT,
  proposed_value_json TEXT NOT NULL,
  source_id TEXT REFERENCES sources(source_id) ON DELETE SET NULL,
  reason TEXT,
  base_event_id INTEGER,
  rule_version INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'approved', 'rejected')),
  decided_by TEXT,
  decision_note TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exceptions_project_status ON exceptions(project_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_exceptions_open ON exceptions(project_id, object_key, field, proposed_value_json) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS patrol_runs (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('daily', 'weekly')),
  window_key TEXT NOT NULL,
  rule_version INTEGER,
  cursor_before TEXT,
  cursor_after TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'succeeded', 'failed', 'partial')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, kind, window_key)
);
CREATE INDEX IF NOT EXISTS idx_patrol_runs_project_kind ON patrol_runs(project_id, kind, started_at DESC);

CREATE TABLE IF NOT EXISTS ai_artifacts (
  artifact_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  rel_path TEXT,
  created_at TEXT NOT NULL
);
`;

function nowDate(value) {
  if (value === undefined || value === null) return new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('无效时间');
  return date;
}

function iso(value) {
  return nowDate(value).toISOString();
}

function toBoolInteger(value, fallback = true) {
  if (value === undefined || value === null || value === '') return fallback ? 1 : 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return 1;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return 0;
  throw new TypeError(`无效布尔值: ${value}`);
}

function parseJson(value, fallback = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function stringOrNull(value) {
  return value === undefined || value === null || value === '' ? null : String(value);
}

function asInputObject(value, name) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${name} 必须是对象`);
  return value;
}

function rowToProject(row) {
  if (!row) return null;
  return {
    ...row,
    notify_enabled: row.notify_enabled,
    notifyEnabled: Boolean(row.notify_enabled),
  };
}

function rowToMember(row) {
  if (!row) return null;
  const isAdmin = Boolean(Number(row.is_admin ?? 0));
  return {
    ...row,
    is_admin: isAdmin ? 1 : 0,
    isAdmin,
    notify_on_update: row.notify_on_update,
    notifyOnUpdate: Boolean(row.notify_on_update),
  };
}

function normalizeProjectIds(value) {
  if (value === undefined || value === null) return [];
  let source = value;
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (!trimmed) return [];
    try {
      source = JSON.parse(trimmed);
    } catch {
      source = trimmed.split(/[,;，；\s]+/u);
    }
  }
  if (!Array.isArray(source)) throw new TypeError('bound_project_ids 必须是数组');
  return [...new Set(source.map((item) => String(item ?? '').trim()).filter(Boolean))];
}

function normalizeAliases(value) {
  if (value === undefined || value === null) return [];
  let source = value;
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (!trimmed) return [];
    try {
      source = JSON.parse(trimmed);
    } catch {
      source = trimmed.split(/[,;，；\s]+/u);
    }
  }
  if (!Array.isArray(source)) throw new TypeError('aliases 必须是数组');
  return [...new Set(source.map((item) => String(item ?? '').trim()).filter(Boolean))];
}

function rowToUser(row) {
  if (!row) return null;
  const aliases = normalizeAliases(row.aliases);
  return {
    ...row,
    aliases,
    name: row.name ?? '',
    role: row.role ?? '',
    note: row.note ?? '',
    source: row.source ?? 'manual',
    last_seen_at: row.last_seen_at ?? '',
    lastSeenAt: row.last_seen_at ?? '',
  };
}

function rowToSessionConfig(row) {
  if (!row) return null;
  const projectIds = normalizeProjectIds(row.bound_project_ids);
  const messageCount = Number(row.message_count ?? 0);
  const activeSessionId = row.session_id ?? null;
  const displayName = row.display_name ?? '';
  const title = row.title ?? '';
  const modelProvider = row.model_provider ?? '';
  const modelId = row.model_id ?? '';
  const reasoningEffort = row.reasoning_effort ?? '';
  return {
    ...row,
    message_count: messageCount,
    messageCount,
    display_name: displayName,
    displayName,
    title,
    model_provider: modelProvider,
    modelProvider,
    model_id: modelId,
    modelId,
    reasoning_effort: reasoningEffort,
    reasoningEffort,
    bound_project_ids: projectIds,
    boundProjectIds: projectIds,
    session_id: activeSessionId,
    sessionId: activeSessionId,
  };
}
function rowToApproval(row) {
  if (!row) return null;
  return {
    ...row,
    args: parseJson(row.args_json, {}),
    metadata: parseJson(row.metadata_json, {}),
  };
}

function mapTodoInput(input, now) {
  return {
    project_id: stringOrNull(input.project_id ?? input.projectId),
    title: String(input.title ?? '').trim(),
    assignee_userid: stringOrNull(input.assignee_userid ?? input.assigneeUserid ?? input.assignee),
    due_at: stringOrNull(input.due_at ?? input.dueAt ?? input.due),
    status: String(input.status ?? 'open'),
    wecom_todo_id: stringOrNull(input.wecom_todo_id ?? input.wecomTodoId),
    source_key: stringOrNull(input.source_key ?? input.sourceKey),
    created_by: stringOrNull(input.created_by ?? input.createdBy),
    updated_at: now,
  };
}

const FACT_STATUSES = new Set(['confirmed', 'reported', 'superseded']);
const FACT_ACTIONS = new Set(['auto_publish', 'adjudicated', 'reported', 'superseded']);
const EXCEPTION_STATUSES = new Set(['open', 'approved', 'rejected']);
const EXCEPTION_DECISIONS = new Set(['approved', 'rejected']);
const PATROL_STATUSES = new Set(['succeeded', 'failed', 'partial']);

function jsonText(value) {
  const text = JSON.stringify(value === undefined ? null : canonicalJsonValue(value));
  if (text === undefined) throw new TypeError('值无法序列化为 JSON');
  return text;
}

function canonicalJsonValue(value) {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (!value || typeof value !== 'object') return value;
  if (typeof value.toJSON === 'function') return canonicalJsonValue(value.toJSON());
  const output = Object.create(null);
  for (const key of Object.keys(value).sort()) output[key] = canonicalJsonValue(value[key]);
  return output;
}

function isoOrNull(value) {
  return value === undefined || value === null || value === '' ? null : iso(value);
}

function integerOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number)) throw new TypeError('版本号必须是整数');
  return number;
}

function requiredText(value, name) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  if (!text) throw new TypeError(name + ' 不能为空');
  return text;
}

function normalizeLimit(value, fallback = 200) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new TypeError('limit 必须是数字');
  return Math.max(0, Math.floor(number));
}

function rowToProjectRules(row) {
  if (!row) return null;
  return { ...row, rules: parseJson(row.rules_json, {}) };
}

function rowToSource(row) {
  return row ?? null;
}

function rowToFact(row) {
  if (!row) return null;
  return { ...row, value: parseJson(row.value_json, null) };
}

function rowToFactEvent(row) {
  if (!row) return null;
  return {
    ...row,
    old_value: parseJson(row.old_value_json, null),
    new_value: parseJson(row.new_value_json, null),
  };
}

function rowToException(row) {
  if (!row) return null;
  return {
    ...row,
    current_value: parseJson(row.current_value_json, null),
    proposed_value: parseJson(row.proposed_value_json, null),
  };
}

function rowToPatrolRun(row) {
  if (!row) return null;
  return { ...row, summary: parseJson(row.summary_json, {}) };
}

function factIdFor(projectId, objectKey, field) {
  const digest = crypto.createHash('sha1').update(projectId + ':' + objectKey + ':' + field).digest('hex');
  return 'fact_' + digest;
}

export class BlueBotStore {
  constructor(databasePath = ':memory:', options = {}) {
    this.databasePath = databasePath;
    if (databasePath !== ':memory:' && !String(databasePath).startsWith('file:')) {
      fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
    }
    this.db = new DatabaseSync(databasePath, options.databaseOptions ?? {});
    this.dedupTtlMs = options.dedupTtlMs ?? DEFAULT_DEDUP_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.closed = false;
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (databasePath !== ':memory:' && !String(databasePath).startsWith('file:')) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL;');
        this.db.exec('PRAGMA busy_timeout = 5000;');
      } catch {
        // A read-only or special SQLite target may not support WAL; core behavior is unchanged.
      }
    }
    this.initialize();
  }

  initialize() {
    this.db.exec(SCHEMA);
    const memberCols = this.db.prepare('PRAGMA table_info(project_members)').all().map((col) => col.name);
    if (!memberCols.includes('is_admin')) {
      this.db.exec('ALTER TABLE project_members ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
    }
    const sessionConfigCols = this.db.prepare('PRAGMA table_info(session_configs)').all().map((col) => col.name);
    if (!sessionConfigCols.includes('title')) {
      this.db.exec("ALTER TABLE session_configs ADD COLUMN title TEXT NOT NULL DEFAULT ''");
    }
    const todoCols = this.db.prepare('PRAGMA table_info(todos)').all().map((col) => col.name);
    if (!todoCols.includes('source_key')) {
      this.db.exec('ALTER TABLE todos ADD COLUMN source_key TEXT');
    }
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_todos_project_source_key ON todos(project_id, source_key) WHERE source_key IS NOT NULL');
    const sourcesSql = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sources'").get()?.sql ?? '';
    if (sourcesSql && !sourcesSql.includes('ai_report')) {
      this.db.exec('PRAGMA foreign_keys = OFF');
      this.db.exec("CREATE TABLE sources_migrated (source_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('text', 'quote', 'file', 'ai_report')), origin TEXT, author TEXT, received_at TEXT NOT NULL, fact_time TEXT, version_label TEXT, anchor TEXT, sha256 TEXT NOT NULL, archive_rel_path TEXT, excerpt TEXT, byte_length INTEGER, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')), revoked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(project_id, kind, sha256))");
      this.db.exec('INSERT INTO sources_migrated SELECT * FROM sources');
      this.db.exec('DROP TABLE sources');
      this.db.exec('ALTER TABLE sources_migrated RENAME TO sources');
      this.db.exec('PRAGMA foreign_keys = ON');
    }
    const now = this._nowIso();
    const existingProjects = this.db.prepare('SELECT project_id, chat_id, created_at FROM projects WHERE chat_id IS NOT NULL AND chat_id != ?').all('');
    const insertChat = this.db.prepare(`
      INSERT OR IGNORE INTO project_chats(project_id, chat_id, chat_name, is_primary, created_at)
      VALUES (?, ?, '', 1, ?)
    `);
    for (const row of existingProjects) {
      if (row.chat_id) insertChat.run(row.project_id, row.chat_id, row.created_at || now);
    }
    return this;
  }

  close() {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }

  _nowIso(options = {}) {
    if (options instanceof Date || typeof options === 'number' || typeof options === 'string') options = { now: options };
    return iso(options.now ?? this.now());
  }

  _newId(prefix) {
    return `${prefix}_${crypto.randomUUID()}`;
  }

  // Dedup -----------------------------------------------------------------
  cleanupExpiredDedup(options = {}) {
    const now = this._nowIso(options);
    const result = this.db.prepare('DELETE FROM dedup WHERE expires_at <= ?').run(now);
    return Number(result.changes ?? 0);
  }

  isDuplicate(msgId, options = {}) {
    if (!msgId) throw new TypeError('msg_id 不能为空');
    const now = this._nowIso(options);
    const row = this.db.prepare('SELECT msg_id, expires_at FROM dedup WHERE msg_id = ?').get(String(msgId));
    if (!row) return false;
    if (String(row.expires_at) <= now) {
      this.db.prepare('DELETE FROM dedup WHERE msg_id = ?').run(String(msgId));
      return false;
    }
    return true;
  }

  markDedup(msgId, sessionKey = null, options = {}) {
    if (sessionKey && typeof sessionKey === 'object') { options = sessionKey; sessionKey = null; }
    if (!msgId) throw new TypeError('msg_id 不能为空');
    const now = this._nowIso(options);
    const ttlMs = Number(options.ttlMs ?? options.ttl_ms ?? this.dedupTtlMs);
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new TypeError('dedup ttlMs 必须为正数');
    const expiresAt = iso(Date.parse(now) + ttlMs);
    const existing = this.db.prepare('SELECT msg_id, expires_at FROM dedup WHERE msg_id = ?').get(String(msgId));
    if (existing && String(existing.expires_at) > now) {
      return { inserted: false, duplicate: true, expiresAt: String(existing.expires_at) };
    }
    this.db.prepare(`
      INSERT INTO dedup(msg_id, session_key, seen_at, expires_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(msg_id) DO UPDATE SET
        session_key = excluded.session_key,
        seen_at = excluded.seen_at,
        expires_at = excluded.expires_at
    `).run(String(msgId), stringOrNull(sessionKey), now, expiresAt);
    return { inserted: true, duplicate: false, expiresAt };
  }

  rememberMessage(msgId, sessionKey = null, options = {}) {
    return this.markDedup(msgId, sessionKey, options).inserted;
  }

  checkAndMarkDedup(msgId, sessionKey = null, options = {}) {
    const result = this.markDedup(msgId, sessionKey, options);
    return { duplicate: result.duplicate, inserted: result.inserted, expiresAt: result.expiresAt };
  }

  hasSeen(msgId, options = {}) {
    return this.isDuplicate(msgId, options);
  }

  markSeen(msgId, sessionKey = null, options = {}) {
    return this.markDedup(msgId, sessionKey, options);
  }

  // Session mapping --------------------------------------------------------
  getSessionMap(sessionKey) {
    return this.db.prepare('SELECT * FROM session_map WHERE session_key = ?').get(String(sessionKey)) ?? null;
  }

  getSessionMapping(sessionKey) {
    return this.getSessionMap(sessionKey);
  }

  findSessionKeyBySessionId(sessionId) {
    if (!sessionId) return null;
    const row = this.db.prepare('SELECT session_key FROM session_map WHERE session_id = ? LIMIT 1').get(String(sessionId));
    return row?.session_key ?? null;
  }

  setSessionMap(sessionKey, sessionId, options = {}) {
    if (!sessionKey || !sessionId) throw new TypeError('session_key 和 session_id 不能为空');
    const now = this._nowIso(options);
    const existing = this.getSessionMap(sessionKey);
    const sequence = Number(options.sequence ?? options.seq ?? existing?.sequence ?? 1);
    if (!Number.isInteger(sequence) || sequence < 1) throw new TypeError('sequence 必须为正整数');
    this.db.prepare(`
      INSERT INTO session_map(session_key, session_id, sequence, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET
        session_id = excluded.session_id,
        sequence = excluded.sequence,
        updated_at = excluded.updated_at
    `).run(String(sessionKey), String(sessionId), sequence, existing?.created_at ?? now, now);
    return this.getSessionMap(sessionKey);
  }

  upsertSessionMap(sessionKey, sessionId, options = {}) {
    return this.setSessionMap(sessionKey, sessionId, options);
  }

  nextSession(sessionKey, idFactory = undefined, options = {}) {
    const existing = this.getSessionMap(sessionKey);
    const sequence = (existing?.sequence ?? 0) + 1;
    const sessionId = idFactory
      ? String(idFactory({ sessionKey, sequence, previous: existing }))
      : this.defaultSessionId(sessionKey, sequence);
    return this.setSessionMap(sessionKey, sessionId, { ...options, sequence });
  }

  incrementSession(sessionKey, idFactory, options = {}) {
    return this.nextSession(sessionKey, idFactory, options);
  }

  /**
   * Rotate to a session id that cannot collide with an earlier durable log.
   * Deterministic `sequence` ids were reused after a session was deleted, which
   * made `ctx.agents.create` fail with SessionAlreadyExistsError.
   */
  nextUniqueSession(sessionKey, options = {}) {
    return this.nextSession(sessionKey, ({ sessionKey: key, sequence }) => (
      `${this.defaultSessionId(key, sequence)}-${crypto.randomBytes(3).toString('hex')}`
    ), options);
  }

  defaultSessionId(sessionKey, sequence) {
    const text = String(sessionKey);
    const prefix = text.startsWith('g:') ? 'bb-g' : text.startsWith('u:') ? 'bb-u' : 'bb';
    const identity = text.replace(/^[a-z]:/i, '').replace(/[^A-Za-z0-9_-]+/g, '_') || 'session';
    return `${prefix}-${identity}-${sequence}`;
  }

  // Session configuration --------------------------------------------------
  getSessionConfig(sessionKey) {
    if (!sessionKey) throw new TypeError('session_key 不能为空');
    return rowToSessionConfig(this.db.prepare('SELECT * FROM session_configs WHERE session_key = ?').get(String(sessionKey)) ?? null);
  }

  upsertSessionConfig(input = {}) {
    const fields = asInputObject(input, 'session config');
    const sessionKey = String(fields.session_key ?? fields.sessionKey ?? '').trim();
    if (!sessionKey) throw new TypeError('session_key 不能为空');
    const existing = this.getSessionConfig(sessionKey);
    const userid = String(fields.userid ?? fields.userId ?? existing?.userid ?? '').trim();
    if (!userid) throw new TypeError('userid 不能为空');
    const now = this._nowIso({ now: fields.now });
    const increment = Number(fields.message_count ?? fields.messageCount ?? fields.increment_message_count ?? fields.incrementMessageCount ?? 0);
    if (!Number.isInteger(increment) || increment < 0) throw new TypeError('message_count 必须为非负整数');
    const displayName = fields.display_name !== undefined || fields.displayName !== undefined
      ? String(fields.display_name ?? fields.displayName ?? '').trim()
      : existing?.display_name ?? '';
    const title = fields.title !== undefined || fields.custom_title !== undefined || fields.customTitle !== undefined
      ? String(fields.title ?? fields.custom_title ?? fields.customTitle ?? '').trim()
      : existing?.title ?? '';
    const modelProvider = fields.model_provider !== undefined || fields.modelProvider !== undefined
      ? String(fields.model_provider ?? fields.modelProvider ?? '').trim()
      : existing?.model_provider ?? '';
    const modelId = fields.model_id !== undefined || fields.modelId !== undefined
      ? String(fields.model_id ?? fields.modelId ?? '').trim()
      : existing?.model_id ?? '';
    const reasoningEffort = fields.reasoning_effort !== undefined || fields.reasoningEffort !== undefined
      ? String(fields.reasoning_effort ?? fields.reasoningEffort ?? '').trim()
      : existing?.reasoning_effort ?? '';
    const boundProjectIds = fields.bound_project_ids !== undefined || fields.boundProjectIds !== undefined
      ? normalizeProjectIds(fields.bound_project_ids ?? fields.boundProjectIds)
      : existing?.bound_project_ids ?? [];
    const lastActiveValue = fields.last_active_at ?? fields.lastActiveAt;
    const lastActiveAt = lastActiveValue !== undefined
      ? (lastActiveValue ? iso(lastActiveValue) : '')
      : existing?.last_active_at ?? '';

    if (existing) {
      this.db.prepare(`
        UPDATE session_configs SET
          userid = ?,
          display_name = ?,
          title = ?,
          model_provider = ?,
          model_id = ?,
          reasoning_effort = ?,
          bound_project_ids = ?,
          last_active_at = ?,
          message_count = message_count + ?,
          updated_at = ?
        WHERE session_key = ?
      `).run(
        userid,
        displayName,
        title,
        modelProvider,
        modelId,
        reasoningEffort,
        JSON.stringify(boundProjectIds),
        lastActiveAt,
        increment,
        now,
        sessionKey,
      );
    } else {
      this.db.prepare(`
        INSERT INTO session_configs(
          session_key, userid, display_name, title, model_provider, model_id, reasoning_effort,
          bound_project_ids, last_active_at, message_count, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        sessionKey,
        userid,
        displayName,
        title,
        modelProvider,
        modelId,
        reasoningEffort,
        JSON.stringify(boundProjectIds),
        lastActiveAt,
        increment,
        now,
      );
    }
    return this.getSessionConfig(sessionKey);
  }

  listDmSessionConfigs() {
    const rows = this.db.prepare(`
      SELECT sc.*, sm.session_id, sm.sequence AS session_sequence, sm.updated_at AS session_updated_at
      FROM session_configs sc
      LEFT JOIN session_map sm ON sm.session_key = sc.session_key
      WHERE sc.session_key LIKE 'u:%'
      ORDER BY CASE WHEN sc.last_active_at = '' THEN 1 ELSE 0 END, sc.last_active_at DESC, sc.updated_at DESC
    `).all();
    return rows.map((row) => {
      const stats = this.db.prepare(`
        SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN status IN ('open', 'in_progress', 'doing') THEN 1 ELSE 0 END), 0) AS open_count,
          COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS done_count
        FROM todos WHERE assignee_userid = ?
      `).get(String(row.userid));
      const config = rowToSessionConfig(row);
      const todoStats = {
        total: Number(stats?.total ?? 0),
        open: Number(stats?.open_count ?? 0),
        done: Number(stats?.done_count ?? 0),
      };
    return {
      ...config,
      todo_stats: todoStats,
      todoStats,
      open_todo_count: todoStats.open,
    };
    });
  }

  deleteDmSession(sessionKey) {
    const raw = String(sessionKey ?? '').trim();
    if (!raw) throw new TypeError('session_key 不能为空');
    const key = raw.startsWith('u:') ? raw : `u:${raw}`;
    const existingMap = this.getSessionMap(key);
    const existingCfg = this.getSessionConfig(key);
    const cfgChanges = Number(this.db.prepare('DELETE FROM session_configs WHERE session_key = ?').run(key).changes ?? 0);
    const mapChanges = Number(this.db.prepare('DELETE FROM session_map WHERE session_key = ?').run(key).changes ?? 0);
    return {
      deleted: Boolean(existingMap || existingCfg || cfgChanges > 0 || mapChanges > 0),
      sessionKey: key,
      sessionId: existingMap?.session_id ?? null,
    };
  }

  deleteGroupSession(chatIdOrKey) {
    const raw = String(chatIdOrKey ?? '').trim();
    if (!raw) throw new TypeError('chat_id 不能为空');
    const chatId = raw.startsWith('g:') ? raw.slice(2) : raw;
    const key = `g:${chatId}`;
    const existingGroup = this.getGroupSession(chatId);
    const existingMap = this.getSessionMap(key);
    const unbindChanges = this.unbindChatFromProject(chatId);
    const grpChanges = Number(this.db.prepare('DELETE FROM group_sessions WHERE chat_id = ?').run(chatId).changes ?? 0);
    const mapChanges = Number(this.db.prepare('DELETE FROM session_map WHERE session_key = ?').run(key).changes ?? 0);
    return {
      deleted: Boolean(existingGroup || existingMap || unbindChanges > 0 || grpChanges > 0 || mapChanges > 0),
      chatId,
      sessionKey: key,
      sessionId: existingMap?.session_id ?? existingGroup?.session_id ?? null,
    };
  }

  // Projects and members ---------------------------------------------------
  createProject(projectOrId, nameOrOptions = {}, maybeOptions = {}) {
    let fields;
    if (typeof projectOrId === 'string') {
      fields = { ...maybeOptions, projectId: projectOrId, name: nameOrOptions };
    } else {
      fields = asInputObject(projectOrId, 'project');
    }
    const projectId = stringOrNull(fields.project_id ?? fields.projectId);
    const name = String(fields.name ?? '').trim();
    if (!projectId) throw new TypeError('project_id 不能为空');
    if (!name) throw new TypeError('项目名称不能为空');
    const now = this._nowIso({ now: fields.now });
    const primaryChatId = stringOrNull(fields.chat_id ?? fields.chatId);
    this.db.prepare(`
      INSERT INTO projects(project_id, name, chat_id, notify_enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(projectId, name, primaryChatId, toBoolInteger(fields.notify_enabled ?? fields.notifyEnabled, true), now, now);
    const rawChats = fields.chats ?? fields.chat_ids ?? fields.chatIds;
    if (Array.isArray(rawChats)) {
      this.setProjectChats(projectId, rawChats, { primaryChatId });
    } else if (primaryChatId) {
      this.setProjectChats(projectId, [{ chat_id: primaryChatId, is_primary: true }]);
    }
    return this.getProject(projectId);
  }

  upsertProject(project) {
    const fields = asInputObject(project, 'project');
    const projectId = stringOrNull(fields.project_id ?? fields.projectId);
    if (!projectId) throw new TypeError('project_id 不能为空');
    const existing = this.getProject(projectId);
    if (existing) return this.updateProject(projectId, fields);
    return this.createProject(fields);
  }

  getProject(projectId) {
    return rowToProject(this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(String(projectId)) ?? null);
  }

  findProjectByName(name) {
    const clean = String(name ?? '').trim();
    if (!clean) return null;
    const exact = this.db.prepare('SELECT * FROM projects WHERE name = ? COLLATE NOCASE ORDER BY created_at LIMIT 1').get(clean);
    if (exact) return rowToProject(exact);
    const fuzzy = this.db.prepare('SELECT * FROM projects WHERE name LIKE ? COLLATE NOCASE ORDER BY length(name) ASC, created_at ASC LIMIT 1').get(`%${clean}%`);
    return rowToProject(fuzzy ?? null);
  }

  resolveProject(query = {}) {
    if (typeof query === 'string') {
      return this.getProject(query) ?? this.findProjectByName(query);
    }
    if (query.projectId || query.project_id) return this.getProject(query.projectId ?? query.project_id);
    if (query.chatId || query.chat_id) {
      const chatId = String(query.chatId ?? query.chat_id);
      const viaLink = this.db.prepare(`
        SELECT p.* FROM projects p
        INNER JOIN project_chats pc ON pc.project_id = p.project_id
        WHERE pc.chat_id = ?
        ORDER BY pc.is_primary DESC, p.created_at ASC
        LIMIT 1
      `).get(chatId);
      if (viaLink) return rowToProject(viaLink);
      return rowToProject(this.db.prepare('SELECT * FROM projects WHERE chat_id = ? ORDER BY created_at LIMIT 1').get(chatId) ?? null);
    }
    if (query.name) return this.findProjectByName(query.name);
    return null;
  }

  listProjectChats(projectId) {
    const rows = this.db.prepare(`
      SELECT pc.project_id, pc.chat_id,
        COALESCE(NULLIF(pc.chat_name, ''), NULLIF(gs.chat_name, ''), '') AS chat_name,
        pc.is_primary, pc.created_at
      FROM project_chats pc
      LEFT JOIN group_sessions gs ON gs.chat_id = pc.chat_id
      WHERE pc.project_id = ?
      ORDER BY pc.is_primary DESC, pc.created_at ASC
    `).all(String(projectId));
    return rows.map((row) => ({
      ...row,
      is_primary: Number(row.is_primary) ? 1 : 0,
      isPrimary: Boolean(row.is_primary),
    }));
  }

  setProjectChats(projectId, chats = [], options = {}) {
    const id = String(projectId ?? '').trim();
    if (!id) throw new TypeError('project_id 不能为空');
    const now = this._nowIso();
    const list = [];
    const seen = new Set();
    for (const raw of Array.isArray(chats) ? chats : []) {
      const chatId = typeof raw === 'string' ? raw.trim() : String(raw?.chat_id ?? raw?.chatId ?? '').trim();
      if (!chatId || seen.has(chatId)) continue;
      seen.add(chatId);
      list.push({
        chat_id: chatId,
        chat_name: typeof raw === 'object' && raw ? String(raw.chat_name ?? raw.chatName ?? '').trim() : '',
        is_primary: typeof raw === 'object' && raw ? Boolean(raw.is_primary ?? raw.isPrimary) : false,
      });
    }
    const preferredPrimary = stringOrNull(options.primaryChatId ?? options.primary_chat_id);
    if (preferredPrimary && !seen.has(preferredPrimary)) {
      list.unshift({ chat_id: preferredPrimary, chat_name: '', is_primary: true });
    }
    let primaryIndex = preferredPrimary
      ? list.findIndex((item) => item.chat_id === preferredPrimary)
      : list.findIndex((item) => item.is_primary);
    if (primaryIndex < 0 && list.length > 0) primaryIndex = 0;

    this.db.prepare('DELETE FROM project_chats WHERE project_id = ?').run(id);
    const insert = this.db.prepare(`
      INSERT INTO project_chats(project_id, chat_id, chat_name, is_primary, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    list.forEach((item, index) => {
      insert.run(id, item.chat_id, item.chat_name, index === primaryIndex ? 1 : 0, now);
    });
    const primaryChatId = primaryIndex >= 0 ? list[primaryIndex].chat_id : null;
    this.db.prepare('UPDATE projects SET chat_id = ?, updated_at = ? WHERE project_id = ?').run(primaryChatId, now, id);
    return this.listProjectChats(id);
  }

  bindChatToProject(chatId, projectId, options = {}) {
    const cleanChat = String(chatId ?? '').trim();
    const cleanProject = String(projectId ?? '').trim();
    if (!cleanChat || !cleanProject) throw new TypeError('chat_id 和 project_id 不能为空');
    const now = this._nowIso();
    const chatName = String(options.chat_name ?? options.chatName ?? '').trim();
    const existingChats = this.listProjectChats(cleanProject);
    const shouldBePrimary = Boolean(options.is_primary ?? options.isPrimary) || existingChats.length === 0;
    const previousProjects = this.db.prepare('SELECT project_id FROM project_chats WHERE chat_id = ? AND project_id != ?').all(cleanChat, cleanProject);
    this.db.prepare('DELETE FROM project_chats WHERE chat_id = ? AND project_id != ?').run(cleanChat, cleanProject);
    for (const prev of previousProjects) {
      const remaining = this.listProjectChats(prev.project_id);
      const nextPrimary = remaining[0]?.chat_id ?? null;
      if (nextPrimary && !remaining.some((item) => item.isPrimary)) {
        this.db.prepare('UPDATE project_chats SET is_primary = 1 WHERE project_id = ? AND chat_id = ?').run(prev.project_id, nextPrimary);
      }
      this.db.prepare('UPDATE projects SET chat_id = ?, updated_at = ? WHERE project_id = ?').run(nextPrimary, now, prev.project_id);
    }
    if (shouldBePrimary) {
      this.db.prepare('UPDATE project_chats SET is_primary = 0 WHERE project_id = ?').run(cleanProject);
    }
    this.db.prepare(`
      INSERT INTO project_chats(project_id, chat_id, chat_name, is_primary, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, chat_id) DO UPDATE SET
        chat_name = CASE WHEN excluded.chat_name != '' THEN excluded.chat_name ELSE project_chats.chat_name END,
        is_primary = CASE WHEN excluded.is_primary = 1 THEN 1 ELSE project_chats.is_primary END
    `).run(cleanProject, cleanChat, chatName, shouldBePrimary ? 1 : 0, now);
    if (shouldBePrimary) {
      this.db.prepare('UPDATE projects SET chat_id = ?, updated_at = ? WHERE project_id = ?').run(cleanChat, now, cleanProject);
    }
    return this.listProjectChats(cleanProject);
  }

  unbindChatFromProject(chatId, projectId = null) {
    const cleanChat = String(chatId ?? '').trim();
    if (!cleanChat) return 0;
    const now = this._nowIso();
    const affected = projectId
      ? [{ project_id: String(projectId).trim() }]
      : this.db.prepare('SELECT project_id FROM project_chats WHERE chat_id = ?').all(cleanChat);
    const changes = projectId
      ? Number(this.db.prepare('DELETE FROM project_chats WHERE chat_id = ? AND project_id = ?').run(cleanChat, String(projectId).trim()).changes ?? 0)
      : Number(this.db.prepare('DELETE FROM project_chats WHERE chat_id = ?').run(cleanChat).changes ?? 0);
    for (const row of affected) {
      const remaining = this.listProjectChats(row.project_id);
      const nextPrimary = remaining[0]?.chat_id ?? null;
      if (nextPrimary && !remaining.some((item) => item.isPrimary)) {
        this.db.prepare('UPDATE project_chats SET is_primary = 1 WHERE project_id = ? AND chat_id = ?').run(row.project_id, nextPrimary);
      }
      this.db.prepare('UPDATE projects SET chat_id = ?, updated_at = ? WHERE project_id = ?').run(nextPrimary, now, row.project_id);
    }
    return changes;
  }

  getGroupSession(chatIdOrKey) {
    const raw = String(chatIdOrKey ?? '').trim();
    if (!raw) return null;
    const chatId = raw.startsWith('g:') ? raw.slice(2) : raw;
    const sessionKey = `g:${chatId}`;
    const row = this.db.prepare('SELECT * FROM group_sessions WHERE chat_id = ?').get(chatId);
    const map = this.getSessionMap(sessionKey);
    const link = this.db.prepare(`
      SELECT pc.project_id, pc.chat_name AS link_name, pc.is_primary, p.name AS project_name
      FROM project_chats pc
      INNER JOIN projects p ON p.project_id = pc.project_id
      WHERE pc.chat_id = ?
      ORDER BY pc.is_primary DESC
      LIMIT 1
    `).get(chatId);
    if (!row && !map && !link) return null;
    return {
      chat_id: chatId,
      chatId,
      session_key: sessionKey,
      sessionKey,
      session_id: map?.session_id ?? '',
      sessionId: map?.session_id ?? '',
      chat_name: row?.chat_name || link?.link_name || '',
      chatName: row?.chat_name || link?.link_name || '',
      project_id: link?.project_id ?? null,
      projectId: link?.project_id ?? null,
      project_name: link?.project_name ?? '',
      projectName: link?.project_name ?? '',
      is_primary: link ? Number(link.is_primary) : 0,
      isPrimary: Boolean(link?.is_primary),
      model_provider: row?.model_provider ?? '',
      modelProvider: row?.model_provider || null,
      model_id: row?.model_id ?? '',
      modelId: row?.model_id || null,
      reasoning_effort: row?.reasoning_effort ?? '',
      reasoningEffort: row?.reasoning_effort || null,
      last_active_at: row?.last_active_at || map?.updated_at || '',
      lastActiveAt: row?.last_active_at || map?.updated_at || null,
      message_count: Number(row?.message_count ?? 0),
      messageCount: Number(row?.message_count ?? 0),
      updated_at: row?.updated_at || map?.updated_at || '',
    };
  }

  upsertGroupSession(input = {}) {
    const fields = asInputObject(input, 'group session');
    const raw = String(fields.chat_id ?? fields.chatId ?? fields.session_key ?? fields.sessionKey ?? '').trim();
    const chatId = raw.startsWith('g:') ? raw.slice(2) : raw;
    if (!chatId) throw new TypeError('chat_id 不能为空');
    const sessionKey = `g:${chatId}`;
    const existing = this.db.prepare('SELECT * FROM group_sessions WHERE chat_id = ?').get(chatId);
    const now = this._nowIso({ now: fields.now });
    const increment = Number(fields.message_count ?? fields.messageCount ?? 0);
    const chatName = fields.chat_name !== undefined || fields.chatName !== undefined
      ? String(fields.chat_name ?? fields.chatName ?? '').trim()
      : existing?.chat_name ?? '';
    const modelProvider = fields.model_provider !== undefined || fields.modelProvider !== undefined
      ? String(fields.model_provider ?? fields.modelProvider ?? '').trim()
      : existing?.model_provider ?? '';
    const modelId = fields.model_id !== undefined || fields.modelId !== undefined
      ? String(fields.model_id ?? fields.modelId ?? '').trim()
      : existing?.model_id ?? '';
    const reasoningEffort = fields.reasoning_effort !== undefined || fields.reasoningEffort !== undefined
      ? String(fields.reasoning_effort ?? fields.reasoningEffort ?? '').trim()
      : existing?.reasoning_effort ?? '';
    const lastActiveValue = fields.last_active_at ?? fields.lastActiveAt;
    const lastActiveAt = lastActiveValue !== undefined
      ? (lastActiveValue ? iso(lastActiveValue) : '')
      : existing?.last_active_at ?? '';

    if (existing) {
      this.db.prepare(`
        UPDATE group_sessions SET
          chat_name = ?,
          model_provider = ?,
          model_id = ?,
          reasoning_effort = ?,
          last_active_at = ?,
          message_count = message_count + ?,
          updated_at = ?
        WHERE chat_id = ?
      `).run(chatName, modelProvider, modelId, reasoningEffort, lastActiveAt, Number.isInteger(increment) && increment > 0 ? increment : 0, now, chatId);
    } else {
      this.db.prepare(`
        INSERT INTO group_sessions(chat_id, session_key, chat_name, model_provider, model_id, reasoning_effort, last_active_at, message_count, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(chatId, sessionKey, chatName, modelProvider, modelId, reasoningEffort, lastActiveAt, Number.isInteger(increment) && increment > 0 ? increment : 0, now);
    }
    if (chatName) {
      this.db.prepare('UPDATE project_chats SET chat_name = ? WHERE chat_id = ?').run(chatName, chatId);
    }
    return this.getGroupSession(chatId);
  }

  listGroupSessions() {
    const ids = new Set();
    for (const row of this.db.prepare('SELECT chat_id FROM group_sessions').all()) ids.add(String(row.chat_id));
    for (const row of this.db.prepare('SELECT session_key FROM session_map WHERE session_key LIKE ?').all('g:%')) ids.add(String(row.session_key).slice(2));
    for (const row of this.db.prepare('SELECT chat_id FROM project_chats').all()) ids.add(String(row.chat_id));
    return [...ids]
      .map((chatId) => this.getGroupSession(chatId))
      .filter(Boolean)
      .sort((a, b) => String(b.last_active_at || b.updated_at || '').localeCompare(String(a.last_active_at || a.updated_at || '')));
  }

  listDmSessionsByProject(projectId) {
    const target = String(projectId ?? '').trim();
    if (!target) return [];
    return this.listDmSessionConfigs().filter((item) => Array.isArray(item.bound_project_ids) && item.bound_project_ids.includes(target));
  }

  listProjects(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.chatId ?? filters.chat_id) {
      const chatId = String(filters.chatId ?? filters.chat_id);
      clauses.push('(chat_id = ? OR EXISTS (SELECT 1 FROM project_chats pc WHERE pc.project_id = projects.project_id AND pc.chat_id = ?))');
      params.push(chatId, chatId);
    }
    if (filters.notifyEnabled !== undefined || filters.notify_enabled !== undefined) {
      clauses.push('notify_enabled = ?');
      params.push(toBoolInteger(filters.notifyEnabled ?? filters.notify_enabled, true));
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM projects${where} ORDER BY created_at DESC`).all(...params).map(rowToProject);
  }

  updateProject(projectId, updates = {}) {
    const fields = asInputObject(updates, 'project updates');
    const allowed = {
      name: 'name',
      chat_id: 'chat_id',
      chatId: 'chat_id',
      notify_enabled: 'notify_enabled',
      notifyEnabled: 'notify_enabled',
    };
    const assignments = [];
    const params = [];
    for (const [key, column] of Object.entries(allowed)) {
      if (fields[key] === undefined) continue;
      assignments.push(`${column} = ?`);
      params.push(key === 'notify_enabled' || key === 'notifyEnabled' ? toBoolInteger(fields[key], true) : stringOrNull(fields[key]));
    }
    if (assignments.length) {
      assignments.push('updated_at = ?');
      params.push(this._nowIso({ now: fields.now }), String(projectId));
      this.db.prepare(`UPDATE projects SET ${assignments.join(', ')} WHERE project_id = ?`).run(...params);
    }
    const rawChats = fields.chats ?? fields.chat_ids ?? fields.chatIds;
    const primaryChatId = fields.chat_id !== undefined || fields.chatId !== undefined ? stringOrNull(fields.chat_id ?? fields.chatId) : undefined;
    if (Array.isArray(rawChats)) {
      this.setProjectChats(projectId, rawChats, primaryChatId ? { primaryChatId } : {});
    } else if (primaryChatId !== undefined) {
      if (primaryChatId) this.bindChatToProject(primaryChatId, projectId, { isPrimary: true });
      else this.setProjectChats(projectId, []);
    }
    return this.getProject(projectId);
  }

  deleteProject(projectId) {
    return Number(this.db.prepare('DELETE FROM projects WHERE project_id = ?').run(String(projectId)).changes ?? 0);
  }

  upsertMember(projectIdOrMember, memberOrNothing = {}) {
    const member = typeof projectIdOrMember === 'string'
      ? { ...memberOrNothing, projectId: projectIdOrMember }
      : asInputObject(projectIdOrMember, 'member');
    const projectId = stringOrNull(member.project_id ?? member.projectId);
    const userid = stringOrNull(member.userid ?? member.userId);
    if (!projectId || !userid) throw new TypeError('project_id 和 userid 不能为空');
    const isAdmin = toBoolInteger(member.is_admin ?? member.isAdmin, false);
    this.db.prepare(`
      INSERT INTO project_members(project_id, userid, display_name, role, is_admin, notify_on_update)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, userid) DO UPDATE SET
        display_name = excluded.display_name,
        role = excluded.role,
        is_admin = excluded.is_admin,
        notify_on_update = excluded.notify_on_update
    `).run(
      projectId,
      userid,
      stringOrNull(member.display_name ?? member.displayName ?? member.name),
      stringOrNull(member.role),
      isAdmin,
      toBoolInteger(member.notify_on_update ?? member.notifyOnUpdate, true),
    );
    const memberName = String(member.display_name ?? member.displayName ?? member.name ?? '').trim();
    try {
      this.upsertUser({
        userid,
        ...(memberName ? { name: memberName } : {}),
        source: 'project',
      });
    } catch {
      // The directory is a convenience layer; membership must never fail on it.
    }
    return this.getMember(projectId, userid);
  }

  addMember(projectId, member) {
    return this.upsertMember(projectId, member);
  }

  getMember(projectId, userid) {
    return rowToMember(this.db.prepare('SELECT * FROM project_members WHERE project_id = ? AND userid = ?').get(String(projectId), String(userid)) ?? null);
  }

  isProjectMember(projectId, userid) {
    if (!projectId || !userid) return false;
    return Boolean(this.db.prepare('SELECT 1 FROM project_members WHERE project_id = ? AND userid = ?').get(String(projectId), String(userid)));
  }

  isProjectAdmin(projectId, userid) {
    if (!projectId || !userid) return false;
    const row = this.db.prepare('SELECT is_admin FROM project_members WHERE project_id = ? AND userid = ?').get(String(projectId), String(userid));
    return Boolean(row && Number(row.is_admin) === 1);
  }

  listAdminProjects(userid) {
    if (!userid) return [];
    return this.db.prepare(`
      SELECT p.* FROM projects p
      INNER JOIN project_members pm ON pm.project_id = p.project_id
      WHERE pm.userid = ? AND pm.is_admin = 1
      ORDER BY p.created_at DESC
    `).all(String(userid)).map(rowToProject);
  }

  listSharedMemberProjects(adminUserid, targetUserid) {
    if (!adminUserid || !targetUserid) return [];
    return this.db.prepare(`
      SELECT p.* FROM projects p
      INNER JOIN project_members admin_pm ON admin_pm.project_id = p.project_id AND admin_pm.userid = ? AND admin_pm.is_admin = 1
      INNER JOIN project_members target_pm ON target_pm.project_id = p.project_id AND target_pm.userid = ?
      ORDER BY p.created_at DESC
    `).all(String(adminUserid), String(targetUserid)).map(rowToProject);
  }

  listMembers(projectId) {
    return this.db.prepare('SELECT * FROM project_members WHERE project_id = ? ORDER BY userid').all(String(projectId)).map(rowToMember);
  }

  replaceMembers(projectId, members = []) {
    const transaction = () => {
      this.db.prepare('DELETE FROM project_members WHERE project_id = ?').run(String(projectId));
      for (const member of members) this.upsertMember(projectId, member);
    };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      transaction();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.listMembers(projectId);
  }

  removeMember(projectId, userid) {
    return Number(this.db.prepare('DELETE FROM project_members WHERE project_id = ? AND userid = ?').run(String(projectId), String(userid)).changes ?? 0);
  }

  // User directory ----------------------------------------------------------
  upsertUser(input = {}) {
    const fields = asInputObject(input, 'user');
    const userid = String(fields.userid ?? fields.user_id ?? fields.userId ?? '').trim();
    if (!userid) throw new TypeError('userid 不能为空');
    const now = this._nowIso({ now: fields.now });
    const existing = this.getUser(userid);
    const hasName = fields.name !== undefined || fields.display_name !== undefined || fields.displayName !== undefined;
    const name = hasName
      ? String(fields.name ?? fields.display_name ?? fields.displayName ?? '').trim()
      : existing?.name ?? '';
    const hasAliases = fields.aliases !== undefined;
    const aliases = hasAliases ? normalizeAliases(fields.aliases) : existing?.aliases ?? [];
    const role = fields.role !== undefined ? String(fields.role ?? '').trim() : existing?.role ?? '';
    const note = fields.note !== undefined ? String(fields.note ?? '').trim() : existing?.note ?? '';
    const source = fields.source !== undefined
      ? String(fields.source ?? 'manual').trim() || 'manual'
      : existing?.source ?? 'manual';
    const lastSeenValue = fields.last_seen_at ?? fields.lastSeenAt;
    const lastSeenAt = lastSeenValue !== undefined
      ? (lastSeenValue ? iso(lastSeenValue) : '')
      : existing?.last_seen_at ?? '';

    this.db.prepare(`
      INSERT INTO users(userid, name, aliases, role, note, source, last_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(userid) DO UPDATE SET
        name = excluded.name,
        aliases = excluded.aliases,
        role = excluded.role,
        note = excluded.note,
        source = excluded.source,
        last_seen_at = excluded.last_seen_at,
        updated_at = excluded.updated_at
    `).run(userid, name, JSON.stringify(aliases), role, note, source, lastSeenAt, existing?.created_at ?? now, now);
    return this.getUser(userid);
  }

  getUser(userid) {
    if (!userid) return null;
    return rowToUser(this.db.prepare('SELECT * FROM users WHERE userid = ?').get(String(userid)) ?? null);
  }

  listUsers() {
    return this.db.prepare("SELECT * FROM users ORDER BY (name = '') ASC, name ASC, userid ASC").all().map(rowToUser);
  }

  deleteUser(userid) {
    return Number(this.db.prepare('DELETE FROM users WHERE userid = ?').run(String(userid)).changes ?? 0);
  }

  /**
   * Resolve one directory entry by userid, exact name, alias, or a unique
   * fuzzy match. Ambiguity is reported instead of guessed.
   */
  resolveUser(query, options = {}) {
    const text = String(query ?? '').trim();
    if (!text) return { ok: false, reason: 'empty', candidates: [] };
    const direct = this.getUser(text);
    if (direct) return { ok: true, user: direct, matched: 'userid', candidates: [direct] };
    const lower = text.toLowerCase();
    const all = this.listUsers();
    const exact = all.filter((user) => (
      user.name.toLowerCase() === lower
      || user.aliases.some((alias) => alias.toLowerCase() === lower)
    ));
    if (exact.length === 1) return { ok: true, user: exact[0], matched: 'name', candidates: exact };
    if (exact.length > 1) return { ok: false, reason: 'ambiguous', candidates: exact };
    if (options.fuzzy === false) return { ok: false, reason: 'not-found', candidates: [] };
    const fuzzy = all.filter((user) => (
      (user.name && user.name.toLowerCase().includes(lower))
      || user.aliases.some((alias) => alias.toLowerCase().includes(lower))
      || user.userid.toLowerCase().includes(lower)
    ));
    if (fuzzy.length === 1) return { ok: true, user: fuzzy[0], matched: 'fuzzy', candidates: fuzzy };
    if (fuzzy.length > 1) return { ok: false, reason: 'ambiguous', candidates: fuzzy };
    return { ok: false, reason: 'not-found', candidates: [] };
  }

  // Todos ------------------------------------------------------------------
  createTodo(todoOrProjectId, maybeTodo = {}) {
    const input = typeof todoOrProjectId === 'string'
      ? { ...maybeTodo, projectId: todoOrProjectId }
      : asInputObject(todoOrProjectId, 'todo');
    const now = this._nowIso({ now: input.now });
    const fields = mapTodoInput(input, now);
    if (!fields.title) throw new TypeError('待办标题不能为空');
    const result = this.db.prepare(`
      INSERT INTO todos(project_id, title, assignee_userid, due_at, status, wecom_todo_id, source_key, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(fields.project_id, fields.title, fields.assignee_userid, fields.due_at, fields.status, fields.wecom_todo_id, fields.source_key, fields.created_by, now, now);
    return this.getTodo(Number(result.lastInsertRowid));
  }

  upsertTodo(todo) {
    const input = asInputObject(todo, 'todo');
    const id = input.id ?? input.todo_id ?? input.todoId;
    if (id !== undefined && id !== null && this.getTodo(id)) return this.updateTodo(id, input);
    const projectId = input.project_id ?? input.projectId;
    const sourceKey = input.source_key ?? input.sourceKey;
    if (projectId !== undefined && sourceKey !== undefined && sourceKey !== null && sourceKey !== '') {
      const existing = this.getTodoBySourceKey(projectId, sourceKey);
      if (existing) return this.updateTodo(existing.id, input);
    }
    return this.createTodo(input);
  }

  getTodo(id) {
    return this.db.prepare('SELECT * FROM todos WHERE id = ?').get(Number(id)) ?? null;
  }

  getTodoBySourceKey(projectId, sourceKey) {
    if (projectId === undefined || projectId === null || sourceKey === undefined || sourceKey === null || sourceKey === '') return null;
    return this.db.prepare('SELECT * FROM todos WHERE project_id = ? AND source_key = ?').get(String(projectId), String(sourceKey)) ?? null;
  }

  listTodos(filters = {}) {
    const clauses = [];
    const params = [];
    const projectId = filters.projectId ?? filters.project_id;
    const assignee = filters.assigneeUserid ?? filters.assignee_userid ?? filters.assignee;
    if (projectId !== undefined) {
      clauses.push('project_id = ?');
      params.push(String(projectId));
    }
    if (assignee !== undefined) {
      clauses.push('assignee_userid = ?');
      params.push(String(assignee));
    }
    if (filters.status !== undefined) {
      if (Array.isArray(filters.status)) {
        if (filters.status.length) {
          clauses.push(`status IN (${filters.status.map(() => '?').join(',')})`);
          params.push(...filters.status.map(String));
        }
      } else {
        clauses.push('status = ?');
        params.push(String(filters.status));
      }
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM todos${where} ORDER BY id DESC`).all(...params);
  }

  updateTodo(id, updates = {}) {
    const input = asInputObject(updates, 'todo updates');
    const columns = {
      title: 'title',
      project_id: 'project_id',
      projectId: 'project_id',
      assignee_userid: 'assignee_userid',
      assigneeUserid: 'assignee_userid',
      due_at: 'due_at',
      dueAt: 'due_at',
      status: 'status',
      wecom_todo_id: 'wecom_todo_id',
      wecomTodoId: 'wecom_todo_id',
      source_key: 'source_key',
      sourceKey: 'source_key',
      created_by: 'created_by',
      createdBy: 'created_by',
    };
    const assignments = [];
    const params = [];
    for (const [key, column] of Object.entries(columns)) {
      if (input[key] === undefined) continue;
      assignments.push(`${column} = ?`);
      params.push(['project_id', 'assignee_userid', 'due_at', 'wecom_todo_id', 'source_key', 'created_by'].includes(column) ? stringOrNull(input[key]) : String(input[key]));
    }
    if (assignments.length) {
      assignments.push('updated_at = ?');
      params.push(this._nowIso({ now: input.now }), Number(id));
      this.db.prepare(`UPDATE todos SET ${assignments.join(', ')} WHERE id = ?`).run(...params);
    }
    return this.getTodo(id);
  }

  deleteTodo(id) {
    return Number(this.db.prepare('DELETE FROM todos WHERE id = ?').run(Number(id)).changes ?? 0);
  }

  // Project rules and evidence facts ---------------------------------------
  getActiveRules(projectId) {
    const row = this.db.prepare("SELECT * FROM project_rules WHERE project_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1").get(String(projectId));
    return rowToProjectRules(row);
  }

  listRuleVersions(projectId) {
    return this.db.prepare('SELECT * FROM project_rules WHERE project_id = ? ORDER BY version DESC').all(String(projectId)).map(rowToProjectRules);
  }

  saveRules(projectId, rules, options = {}) {
    const input = asInputObject(options, 'rule options');
    const normalized = normalizeRules(rules);
    const createdBy = stringOrNull(input.createdBy ?? input.created_by);
    const activate = input.activate !== false;
    const now = this._nowIso({ now: input.now });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const maxRow = this.db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM project_rules WHERE project_id = ?').get(String(projectId));
      const version = Number(maxRow.version) + 1;
      if (activate) {
        this.db.prepare("UPDATE project_rules SET status = 'superseded', updated_at = ? WHERE project_id = ? AND status = 'active'").run(now, String(projectId));
      }
      this.db.prepare('INSERT INTO project_rules(project_id, version, rules_json, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        String(projectId),
        version,
        jsonText(normalized),
        activate ? 'active' : 'inactive',
        createdBy,
        now,
        now,
      );
      this.db.exec('COMMIT');
      return rowToProjectRules(this.db.prepare('SELECT * FROM project_rules WHERE project_id = ? AND version = ?').get(String(projectId), version));
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  registerSource(source = {}) {
    const input = asInputObject(source, 'source');
    const projectId = requiredText(input.projectId ?? input.project_id, 'projectId');
    const kind = requiredText(input.kind, 'kind');
    if (!['text', 'quote', 'file', 'ai_report'].includes(kind)) throw new TypeError('来源类型无效');
    const sha256 = requiredText(input.sha256, 'sha256');
    const sourceId = String(input.sourceId ?? input.source_id ?? this._newId('src'));
    const now = this._nowIso({ now: input.now });
    const receivedAt = iso(input.receivedAt ?? input.received_at ?? now);
    const factTime = isoOrNull(input.factTime ?? input.fact_time);
    const byteLengthValue = input.byteLength ?? input.byte_length;
    const byteLength = byteLengthValue === undefined || byteLengthValue === null || byteLengthValue === ''
      ? null
      : Number(byteLengthValue);
    if (byteLength !== null && (!Number.isInteger(byteLength) || byteLength < 0)) throw new TypeError('byteLength 必须是非负整数');
    const result = this.db.prepare('INSERT OR IGNORE INTO sources(source_id, project_id, kind, origin, author, received_at, fact_time, version_label, anchor, sha256, archive_rel_path, excerpt, byte_length, status, revoked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      sourceId,
      projectId,
      kind,
      stringOrNull(input.origin),
      stringOrNull(input.author),
      receivedAt,
      factTime,
      stringOrNull(input.versionLabel ?? input.version_label),
      stringOrNull(input.anchor),
      sha256,
      stringOrNull(input.archiveRelPath ?? input.archive_rel_path),
      stringOrNull(input.excerpt),
      byteLength,
      'active',
      null,
      now,
      now,
    );
    if (Number(result.changes) > 0) return { source: this.getSource(sourceId), duplicate: false };
    const existing = this.db.prepare('SELECT * FROM sources WHERE project_id = ? AND kind = ? AND sha256 = ?').get(projectId, kind, sha256);
    return { source: rowToSource(existing), duplicate: true };
  }

  getSource(sourceId) {
    return rowToSource(this.db.prepare('SELECT * FROM sources WHERE source_id = ?').get(String(sourceId)));
  }

  listSources(projectId, options = {}) {
    const filters = asInputObject(options, 'source filters');
    const clauses = ['project_id = ?'];
    const params = [String(projectId)];
    if (filters.since) {
      clauses.push('received_at >= ?');
      params.push(iso(filters.since));
    }
    params.push(normalizeLimit(filters.limit));
    return this.db.prepare('SELECT * FROM sources WHERE ' + clauses.join(' AND ') + ' ORDER BY received_at DESC, source_id DESC LIMIT ?').all(...params).map(rowToSource);
  }

  revokeSource(sourceId) {
    const now = this._nowIso();
    this.db.prepare("UPDATE sources SET status = 'revoked', revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE source_id = ?").run(now, now, String(sourceId));
    return this.getSource(sourceId);
  }

  getFact(projectId, objectKey, field) {
    const row = this.db.prepare('SELECT * FROM facts WHERE project_id = ? AND object_key = ? AND field = ?').get(String(projectId), String(objectKey), String(field));
    return rowToFact(row);
  }

  listFacts(projectId, options = {}) {
    const filters = asInputObject(options, 'fact filters');
    const clauses = ['project_id = ?'];
    const params = [String(projectId)];
    if (filters.field !== undefined) {
      clauses.push('field = ?');
      params.push(String(filters.field));
    }
    if (filters.status !== undefined) {
      clauses.push('status = ?');
      params.push(String(filters.status));
    }
    params.push(normalizeLimit(filters.limit));
    return this.db.prepare('SELECT * FROM facts WHERE ' + clauses.join(' AND ') + ' ORDER BY updated_at DESC, fact_id DESC LIMIT ?').all(...params).map(rowToFact);
  }

  recordFact(fact = {}) {
    const input = asInputObject(fact, 'fact');
    const projectId = requiredText(input.projectId ?? input.project_id, 'projectId');
    const objectKey = requiredText(input.objectKey ?? input.object_key, 'objectKey');
    const field = requiredText(input.field, 'field');
    const status = String(input.status ?? 'confirmed');
    const action = String(input.action ?? 'auto_publish');
    if (!FACT_STATUSES.has(status)) throw new TypeError('事实状态无效');
    if (!FACT_ACTIONS.has(action)) throw new TypeError('事实动作无效');
    const sourceId = stringOrNull(input.sourceId ?? input.source_id);
    const ruleVersion = integerOrNull(input.ruleVersion ?? input.rule_version);
    const actor = stringOrNull(input.actor);
    const reason = stringOrNull(input.reason);
    const valueJson = jsonText(input.value);
    const now = this._nowIso({ now: input.now });
    let factId;
    let eventId;
    let previous;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previousRow = this.db.prepare('SELECT * FROM facts WHERE project_id = ? AND object_key = ? AND field = ?').get(projectId, objectKey, field);
      previous = rowToFact(previousRow);
      factId = previous?.fact_id ?? factIdFor(projectId, objectKey, field);
      if (previous) {
        this.db.prepare('UPDATE facts SET value_json = ?, status = ?, source_id = ?, rule_version = ?, actor = ?, reason = ?, updated_at = ? WHERE fact_id = ?').run(
          valueJson,
          status,
          sourceId,
          ruleVersion,
          actor,
          reason,
          now,
          factId,
        );
      } else {
        this.db.prepare('INSERT INTO facts(fact_id, project_id, object_key, field, value_json, status, source_id, rule_version, actor, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
          factId,
          projectId,
          objectKey,
          field,
          valueJson,
          status,
          sourceId,
          ruleVersion,
          actor,
          reason,
          now,
          now,
        );
      }
      const event = this.db.prepare('INSERT INTO fact_events(project_id, fact_id, object_key, field, action, old_value_json, new_value_json, old_status, new_status, source_id, rule_version, actor, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        projectId,
        factId,
        objectKey,
        field,
        action,
        previous?.value_json ?? null,
        valueJson,
        previous?.status ?? null,
        status,
        sourceId,
        ruleVersion,
        actor,
        reason,
        now,
      );
      eventId = Number(event.lastInsertRowid);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const factRow = this.db.prepare('SELECT * FROM facts WHERE fact_id = ?').get(factId);
    const eventRow = this.db.prepare('SELECT * FROM fact_events WHERE id = ?').get(eventId);
    return { fact: rowToFact(factRow), event: rowToFactEvent(eventRow), previous };
  }

  listFactEvents(projectId, options = {}) {
    const filters = asInputObject(options, 'fact event filters');
    const clauses = ['project_id = ?'];
    const params = [String(projectId)];
    const factId = filters.factId ?? filters.fact_id;
    const sourceId = filters.sourceId ?? filters.source_id;
    if (factId !== undefined) {
      clauses.push('fact_id = ?');
      params.push(String(factId));
    }
    if (sourceId !== undefined) {
      clauses.push('source_id = ?');
      params.push(String(sourceId));
    }
    if (filters.since) {
      clauses.push('created_at >= ?');
      params.push(iso(filters.since));
    }
    params.push(normalizeLimit(filters.limit));
    return this.db.prepare('SELECT * FROM fact_events WHERE ' + clauses.join(' AND ') + ' ORDER BY id DESC LIMIT ?').all(...params).map(rowToFactEvent);
  }

  createException(exception = {}) {
    const input = asInputObject(exception, 'exception');
    const projectId = requiredText(input.projectId ?? input.project_id, 'projectId');
    const objectKey = requiredText(input.objectKey ?? input.object_key, 'objectKey');
    const field = requiredText(input.field, 'field');
    const currentValueJson = input.currentValue === undefined && input.current_value === undefined ? null : jsonText(input.currentValue ?? input.current_value);
    const proposedValueJson = jsonText(input.proposedValue ?? input.proposed_value);
    const sourceId = stringOrNull(input.sourceId ?? input.source_id);
    const reason = stringOrNull(input.reason);
    const baseEventId = integerOrNull(input.baseEventId ?? input.base_event_id);
    const ruleVersion = integerOrNull(input.ruleVersion ?? input.rule_version);
    const now = this._nowIso({ now: input.now });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare("SELECT * FROM exceptions WHERE project_id = ? AND object_key = ? AND field = ? AND proposed_value_json = ? AND status = 'open'").get(
        projectId,
        objectKey,
        field,
        proposedValueJson,
      );
      if (existing) {
        this.db.exec('COMMIT');
        return { exception: rowToException(existing), duplicate: true };
      }
      const exceptionId = this._newId('exc');
      this.db.prepare('INSERT INTO exceptions(exception_id, project_id, object_key, field, current_value_json, proposed_value_json, source_id, reason, base_event_id, rule_version, status, decided_by, decision_note, decided_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        exceptionId,
        projectId,
        objectKey,
        field,
        currentValueJson,
        proposedValueJson,
        sourceId,
        reason,
        baseEventId,
        ruleVersion,
        'open',
        null,
        null,
        null,
        now,
        now,
      );
      this.db.exec('COMMIT');
      return { exception: this.getException(exceptionId), duplicate: false };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getException(exceptionId) {
    return rowToException(this.db.prepare('SELECT * FROM exceptions WHERE exception_id = ?').get(String(exceptionId)));
  }

  listExceptions(projectId, options = {}) {
    const filters = asInputObject(options, 'exception filters');
    const clauses = ['project_id = ?'];
    const params = [String(projectId)];
    if (filters.status !== undefined) {
      if (!EXCEPTION_STATUSES.has(String(filters.status))) throw new TypeError('例外状态无效');
      clauses.push('status = ?');
      params.push(String(filters.status));
    }
    params.push(normalizeLimit(filters.limit));
    return this.db.prepare('SELECT * FROM exceptions WHERE ' + clauses.join(' AND ') + ' ORDER BY created_at DESC, exception_id DESC LIMIT ?').all(...params).map(rowToException);
  }

  decideException(exceptionId, decision = {}) {
    const input = asInputObject(decision, 'exception decision');
    const nextStatus = String(input.decision ?? '');
    if (!EXCEPTION_DECISIONS.has(nextStatus)) throw new TypeError('裁决结果无效');
    const now = this._nowIso({ now: input.now });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.getException(exceptionId);
      if (!current || current.status !== 'open') {
        this.db.exec('COMMIT');
        return { exception: current, updated: false };
      }
      const result = this.db.prepare("UPDATE exceptions SET status = ?, decided_by = ?, decision_note = ?, decided_at = ?, updated_at = ? WHERE exception_id = ? AND status = 'open'").run(
        nextStatus,
        stringOrNull(input.decidedBy ?? input.decided_by),
        stringOrNull(input.note),
        now,
        now,
        String(exceptionId),
      );
      this.db.exec('COMMIT');
      return { exception: this.getException(exceptionId), updated: Number(result.changes) > 0 };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  beginPatrolRun(run = {}) {
    const input = asInputObject(run, 'patrol run');
    const projectId = requiredText(input.projectId ?? input.project_id, 'projectId');
    const kind = requiredText(input.kind, 'kind');
    if (kind !== 'daily' && kind !== 'weekly') throw new TypeError('巡查类型无效');
    const windowKey = requiredText(input.windowKey ?? input.window_key, 'windowKey');
    const ruleVersion = integerOrNull(input.ruleVersion ?? input.rule_version);
    const cursorBefore = stringOrNull(input.cursorBefore ?? input.cursor_before);
    const now = this._nowIso({ now: input.now });
    let runId;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT * FROM patrol_runs WHERE project_id = ? AND kind = ? AND window_key = ?').get(projectId, kind, windowKey);
      if (existing) {
        runId = existing.run_id;
        if (existing.status === 'succeeded') {
          this.db.exec('COMMIT');
          return { run: rowToPatrolRun(existing), alreadySucceeded: true };
        }
        if (existing.status !== 'running') {
          this.db.prepare("UPDATE patrol_runs SET status = 'running', summary_json = '{}', error = NULL, finished_at = NULL, updated_at = ? WHERE run_id = ?").run(now, runId);
        }
      } else {
        runId = this._newId('run');
        this.db.prepare('INSERT INTO patrol_runs(run_id, project_id, kind, window_key, rule_version, cursor_before, cursor_after, status, summary_json, error, started_at, finished_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
          runId,
          projectId,
          kind,
          windowKey,
          ruleVersion,
          cursorBefore,
          null,
          'running',
          '{}',
          null,
          now,
          null,
          now,
        );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { run: rowToPatrolRun(this.db.prepare('SELECT * FROM patrol_runs WHERE run_id = ?').get(runId)), alreadySucceeded: false };
  }

  finishPatrolRun(runId, result = {}) {
    const input = asInputObject(result, 'patrol result');
    const status = String(input.status ?? '');
    if (!PATROL_STATUSES.has(status)) throw new TypeError('巡查状态无效');
    const now = this._nowIso({ now: input.now });
    const update = this.db.prepare('UPDATE patrol_runs SET status = ?, cursor_after = ?, summary_json = ?, error = ?, finished_at = ?, updated_at = ? WHERE run_id = ? AND status = ?').run(
      status,
      stringOrNull(input.cursorAfter ?? input.cursor_after),
      jsonText(input.summary ?? {}),
      stringOrNull(input.error),
      now,
      now,
      String(runId),
      'running',
    );
    const row = rowToPatrolRun(this.db.prepare('SELECT * FROM patrol_runs WHERE run_id = ?').get(String(runId)));
    return row ? { ...row, updated: Number(update.changes) > 0 } : null;
  }

  listPatrolRuns(projectId, options = {}) {
    const filters = asInputObject(options, 'patrol filters');
    const clauses = ['project_id = ?'];
    const params = [String(projectId)];
    if (filters.kind !== undefined) {
      if (filters.kind !== 'daily' && filters.kind !== 'weekly') throw new TypeError('巡查类型无效');
      clauses.push('kind = ?');
      params.push(String(filters.kind));
    }
    params.push(normalizeLimit(filters.limit));
    return this.db.prepare('SELECT * FROM patrol_runs WHERE ' + clauses.join(' AND ') + ' ORDER BY started_at DESC, run_id DESC LIMIT ?').all(...params).map(rowToPatrolRun);
  }

  getPatrolCursor(projectId, kind) {
    const row = this.db.prepare("SELECT cursor_after FROM patrol_runs WHERE project_id = ? AND kind = ? AND status = 'succeeded' ORDER BY finished_at DESC, rowid DESC LIMIT 1").get(String(projectId), String(kind));
    return row?.cursor_after ?? null;
  }

  /** Fingerprints of AI-produced artifacts; a source whose text matches one is never evidence. */
  recordArtifact(artifact = {}) {
    const input = asInputObject(artifact, 'artifact');
    const projectId = requiredText(input.projectId ?? input.project_id, 'projectId');
    const kind = requiredText(input.kind, 'kind');
    const sha256 = requiredText(input.sha256, 'sha256');
    const artifactId = String(input.artifactId ?? input.artifact_id ?? this._newId('art'));
    this.db.prepare('INSERT OR IGNORE INTO ai_artifacts(artifact_id, project_id, kind, sha256, rel_path, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      artifactId,
      projectId,
      kind,
      sha256,
      stringOrNull(input.relPath ?? input.rel_path),
      this._nowIso({ now: input.now }),
    );
    return this.findArtifact(sha256);
  }

  findArtifact(sha256) {
    const row = this.db.prepare('SELECT * FROM ai_artifacts WHERE sha256 = ?').get(String(sha256 ?? ''));
    return row ?? null;
  }

  // Approvals --------------------------------------------------------------
  createApproval(approval = {}) {
    const input = asInputObject(approval, 'approval');
    const approvalId = String(input.approvalId ?? input.approval_id ?? input.id ?? this._newId('approval'));
    const now = this._nowIso({ now: input.now });
    this.db.prepare(`
      INSERT INTO approvals(approval_id, trace_id, session_key, tool_name, args_json, metadata_json, requester, reason, status, created_at, expires_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      approvalId,
      stringOrNull(input.trace_id ?? input.traceId),
      stringOrNull(input.session_key ?? input.sessionKey),
      String(input.tool_name ?? input.toolName ?? 'unknown'),
      JSON.stringify(input.args ?? {}),
      JSON.stringify(input.metadata ?? {}),
      stringOrNull(input.requester),
      stringOrNull(input.reason),
      'pending',
      now,
      stringOrNull(input.expires_at ?? input.expiresAt),
      now,
    );
    return this.getApproval(approvalId);
  }

  getApproval(approvalId) {
    return rowToApproval(this.db.prepare('SELECT * FROM approvals WHERE approval_id = ?').get(String(approvalId)) ?? null);
  }

  listApprovals(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.status) {
      clauses.push('status = ?');
      params.push(String(filters.status));
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM approvals${where} ORDER BY created_at DESC`).all(...params).map(rowToApproval);
  }

  decideApproval(approvalId, decisionOrOptions, actorOrSource = 'system', sourceOrReason = 'system', maybeReason = null) {
    let decision = decisionOrOptions;
    let actor = actorOrSource;
    let source = sourceOrReason;
    let reason = maybeReason;
    if (decisionOrOptions && typeof decisionOrOptions === 'object') {
      decision = decisionOrOptions.status ?? decisionOrOptions.decision;
      actor = decisionOrOptions.actor ?? decisionOrOptions.decidedBy ?? 'system';
      source = decisionOrOptions.source ?? 'system';
      reason = decisionOrOptions.reason ?? null;
    }
    const normalized = String(decision ?? '').toLowerCase() === 'approved' || String(decision ?? '').toLowerCase() === 'allowed-once'
      ? 'approved'
      : 'rejected';
    const now = this._nowIso({ now: typeof decisionOrOptions === 'object' ? decisionOrOptions.now : undefined });
    const result = this.db.prepare(`
      UPDATE approvals
      SET status = ?, decision = ?, decided_by = ?, decision_source = ?, decision_reason = ?, decided_at = ?, updated_at = ?
      WHERE approval_id = ? AND status = 'pending'
    `).run(normalized, normalized, stringOrNull(actor), stringOrNull(source), stringOrNull(reason), now, now, String(approvalId));
    return { updated: Number(result.changes ?? 0) === 1, approval: this.getApproval(approvalId) };
  }

  // Audit and metrics ------------------------------------------------------
  appendAudit(entry = {}) {
    const input = asInputObject(entry, 'audit entry');
    const ts = input.ts ?? this._nowIso({ now: input.now });
    const result = this.db.prepare(`
      INSERT INTO audit_logs(ts, level, trace_id, event, session_key, tool_name, decision, actor, source, details_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(ts),
      String(input.level ?? 'INFO').toUpperCase(),
      stringOrNull(input.trace_id ?? input.traceId),
      String(input.event ?? 'audit'),
      stringOrNull(input.session_key ?? input.sessionKey),
      stringOrNull(input.tool_name ?? input.toolName),
      stringOrNull(input.decision),
      stringOrNull(input.actor),
      stringOrNull(input.source),
      JSON.stringify(input.details ?? {}),
    );
    return Number(result.lastInsertRowid);
  }

  listAuditLogs(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.event) {
      clauses.push('event = ?');
      params.push(String(filters.event));
    }
    if (filters.session_key ?? filters.sessionKey) {
      clauses.push('session_key = ?');
      params.push(String(filters.session_key ?? filters.sessionKey));
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM audit_logs${where} ORDER BY id DESC`).all(...params).map((row) => ({
      ...row,
      details: parseJson(row.details_json, {}),
    }));
  }

  listAuditPage({ event, sessionKey, level, tool, traceId, limit, offset }) {
    const columns = { event, session_key: sessionKey, level, tool_name: tool, trace_id: traceId };
    const filters = Object.entries(columns).filter(([, value]) => Boolean(value));
    const where = filters.length ? ' WHERE ' + filters.map(([column]) => column + ' = ?').join(' AND ') : '';
    const values = filters.map(([, value]) => value);
    const total = this.db.prepare('SELECT COUNT(*) AS n FROM audit_logs' + where).get(...values).n;
    const page = this.db.prepare('SELECT * FROM audit_logs' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?').all(...values, limit, offset);
    return {
      total,
      rows: page.map(({ details_json, ...row }) => ({ ...row, details: parseJson(details_json, {}) })),
    };
  }

  recordMetric(metric = {}) {
    const input = asInputObject(metric, 'metric');
    const ts = input.ts ?? this._nowIso({ now: input.now });
    const result = this.db.prepare(`
      INSERT INTO metrics(ts, name, trace_id, session_key, duration_ms, success, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(ts),
      String(input.name ?? 'duration'),
      stringOrNull(input.trace_id ?? input.traceId),
      stringOrNull(input.session_key ?? input.sessionKey),
      input.duration_ms === undefined && input.durationMs === undefined ? null : Number(input.duration_ms ?? input.durationMs),
      toBoolInteger(input.success, true),
      JSON.stringify(input.metadata ?? {}),
    );
    return Number(result.lastInsertRowid);
  }

  getLatencyStats(name = null, options = {}) {
    let metricName = name;
    let queryOptions = options;
    if (name && typeof name === 'object') {
      queryOptions = name;
      metricName = queryOptions.name ?? null;
    }
    const clauses = ['duration_ms IS NOT NULL'];
    const params = [];
    if (metricName !== null && metricName !== undefined) {
      clauses.push('name = ?');
      params.push(String(metricName));
    }
    if (queryOptions.since) {
      clauses.push('ts >= ?');
      params.push(String(queryOptions.since));
    }
    const rows = this.db.prepare(`SELECT duration_ms FROM metrics WHERE ${clauses.join(' AND ')} ORDER BY duration_ms`).all(...params);
    const values = rows.map((row) => Number(row.duration_ms)).filter(Number.isFinite);
    if (!values.length) return { count: 0, p50: null, p95: null, min: null, max: null, avg: null };
    const sum = values.reduce((acc, value) => acc + value, 0);
    return {
      count: values.length,
      p50: percentile(values, 0.5),
      p95: percentile(values, 0.95),
      min: values[0],
      max: values[values.length - 1],
      avg: sum / values.length,
    };
  }

  getMetricPercentiles(name, options = {}) {
    return this.getLatencyStats(name, options);
  }

  listMetrics(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.name) {
      clauses.push('name = ?');
      params.push(String(filters.name));
    }
    if (filters.since) {
      clauses.push('ts >= ?');
      params.push(String(filters.since));
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM metrics${where} ORDER BY id DESC`).all(...params).map((row) => ({
      ...row,
      success: row.success === 1,
      metadata: parseJson(row.metadata_json, {}),
    }));
  }

  /** Counts of `turn.outcome` rows; outcome rows carry no duration and stay out of latency stats. */
  getOutcomeCounts(options = {}) {
    const clauses = ["name = 'turn.outcome'"];
    const params = [];
    if (options.since) {
      clauses.push('ts >= ?');
      params.push(String(options.since));
    }
    const rows = this.db.prepare(`SELECT success, metadata_json FROM metrics WHERE ${clauses.join(' AND ')}`).all(...params);
    const byOutcome = {};
    let success = 0;
    for (const row of rows) {
      const outcome = String(parseJson(row.metadata_json, {}).outcome ?? 'unknown');
      byOutcome[outcome] = (byOutcome[outcome] ?? 0) + 1;
      if (row.success === 1) success += 1;
    }
    return { total: rows.length, success, failed: rows.length - success, byOutcome };
  }
}

BlueBotStore.prototype.checkDuplicate = BlueBotStore.prototype.isDuplicate;
BlueBotStore.prototype.cleanupDedup = BlueBotStore.prototype.cleanupExpiredDedup;
BlueBotStore.prototype.getSessionMappingByKey = BlueBotStore.prototype.getSessionMap;
BlueBotStore.prototype.mapSession = BlueBotStore.prototype.setSessionMap;
BlueBotStore.prototype.getProjectByName = BlueBotStore.prototype.findProjectByName;
BlueBotStore.prototype.getTodoById = BlueBotStore.prototype.getTodo;
BlueBotStore.prototype.recordAudit = BlueBotStore.prototype.appendAudit;
BlueBotStore.prototype.getLatencyPercentiles = BlueBotStore.prototype.getLatencyStats;
BlueBotStore.prototype.upsertDmSessionConfig = BlueBotStore.prototype.upsertSessionConfig;
BlueBotStore.prototype.listDmSessions = BlueBotStore.prototype.listDmSessionConfigs;

export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const rank = Number(p);
  if (!Number.isFinite(rank) || rank < 0 || rank > 1) throw new RangeError('p 必须在 0 到 1 之间');
  if (sorted.length === 1) return sorted[0];
  const position = (sorted.length - 1) * rank;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  const weight = position - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

export { BlueBotStore as Store };
export default BlueBotStore;
