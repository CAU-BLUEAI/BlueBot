import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

import { ConfigError, parseUserList, sanitizeConfigForDisplay } from './config.js';
import { normalizeRules } from './rules.js';
import { listProjectIntake } from './chat-intake.js';
import { initializeProject, isPathWithinRoot, readLedger, resolveProjectDir } from './projects.js';
import { readOverview } from './overview.js';

export const ROUTE_PREFIX = '/dsh-bluebot/api';
const MAX_BODY = 1024 * 1024;
const MAX_TEXT_BODY = 4 * 1024 * 1024;
const CORE_SKILLS = Object.freeze(['project-record', 'project-notify', 'todo-tracker', 'feedback-summary', 'schedule-checkin', 'project-context-align']);
const LEDGERS = Object.freeze({ progress: 'progress.md', materials: 'materials.md', feedback: 'feedback.md' });

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function fail(code, message, details) {
  return { ok: false, error: { code, message, ...(details === undefined ? {} : { details }) } };
}

export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  const value = address.startsWith('::ffff:') ? address.slice(7) : address;
  return value === '127.0.0.1' || value === '::1' || value === 'localhost';
}

export function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  const value = host.trim().toLowerCase();
  return /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(value) || /^\[::1\](?::\d{1,5})?$/.test(value);
}

let localHostCache = { at: 0, hosts: new Set(['127.0.0.1', 'localhost', '::1']) };

function localHostNames() {
  const now = Date.now();
  if (now - localHostCache.at < 5000) return localHostCache.hosts;
  const hosts = new Set(['127.0.0.1', 'localhost', '::1']);
  try {
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (!entry?.address) continue;
        const address = entry.address.startsWith('::ffff:') ? entry.address.slice(7) : entry.address;
        hosts.add(address.toLowerCase());
      }
    }
  } catch {}
  localHostCache = { at: now, hosts };
  return hosts;
}

function hostnameOf(authority) {
  try {
    const parsed = new URL('http://' + String(authority ?? '').trim());
    return parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return '';
  }
}

/** 本机回环或本机任意网卡地址；用于局域网访问时的 Host / Origin 校验。 */
export function isLocalHost(host) {
  const name = hostnameOf(host);
  return Boolean(name) && localHostNames().has(name);
}

/** 保留旧导出名，语义已从“仅回环”扩展为“本机地址”。 */
export function isAllowedHost(host) {
  return isLocalHost(host);
}

function isSameOrigin(origin, host) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return ['http:', 'https:'].includes(parsed.protocol)
      && parsed.host.toLowerCase() === String(host).toLowerCase()
      && isAllowedHost(parsed.host);
  } catch {
    return false;
  }
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else tooLarge = true;
    });
    req.on('end', () => {
      if (tooLarge) return resolve({ ok: false, tooLarge: true });
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({ ok: true, value: {} });
      try {
        const value = JSON.parse(raw);
        return resolve(value && typeof value === 'object' && !Array.isArray(value)
          ? { ok: true, value }
          : { ok: false });
      } catch {
        return resolve({ ok: false });
      }
    });
    req.on('error', () => resolve({ ok: false }));
  });
}

function hasDanger(value, seen = new WeakSet()) {
  if (typeof value === 'string') return value.trim().toLowerCase() === 'danger-full-access';
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((child) => hasDanger(child, seen));
}

function safeDecode(value) {
  try {
    const decoded = decodeURIComponent(String(value));
    return decoded && !decoded.includes('\0') && !decoded.includes('/') && !decoded.includes('\\') ? decoded : null;
  } catch {
    return null;
  }
}

function boolValue(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  throw new ConfigError('布尔值无效', 'CONFIG_BOOLEAN_INVALID');
}

function intValue(value, field, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new ConfigError(`${field} 必须是 ${min}-${max} 的整数`, 'CONFIG_NUMBER_RANGE');
  return number;
}

function sensitiveKey(key) {
  return /(?:secret|password|token|credential|api[_-]?key|authorization)/i.test(String(key))
    && !/(?:configured|env|ref)$/i.test(String(key));
}

function redact(value, key = '', seen = new WeakSet()) {
  if (key && sensitiveKey(key)) return '[REDACTED]';
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, '', seen));
  const out = {};
  for (const [childKey, child] of Object.entries(value)) out[childKey] = redact(child, childKey, seen);
  return out;
}

function publicConfig(config = {}) {
  const safe = sanitizeConfigForDisplay(config);
  const model = config.model && typeof config.model === 'object' ? config.model : {};
  const secretConfigured = Boolean(config.botSecret);
  const keyConfigured = Boolean(config.modelApiKey);
  return {
    host: safe.host ?? '127.0.0.1',
    port: safe.port ?? 3090,
    maxConcurrency: safe.maxConcurrency ?? 4,
    permissionPreset: safe.permissionPreset ?? 'workspace-write',
    allowedUsers: Array.isArray(safe.allowedUsers) ? safe.allowedUsers : [],
    adminUsers: Array.isArray(safe.adminUsers) ? safe.adminUsers : [],
    botId: safe.botId ?? '',
    botSecretConfigured: secretConfigured,
    configured: secretConfigured,
    modelApiKeyConfigured: keyConfigured,
    defaultModelProvider: safe.defaultModelProvider ?? '',
    defaultModelId: safe.defaultModelId ?? '',
    defaultReasoningEffort: safe.defaultReasoningEffort ?? '',
    model: {
      provider: model.provider ?? '',
      baseURL: model.baseURL ?? '',
      model: model.model ?? '',
      apiKeyConfigured: keyConfigured,
    },
  };
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}

function parseEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '').split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[match[1]] = value;
  }
  return out;
}

function writeEnv(file, updates) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '').split(/\r?\n/) : [];
  const remaining = new Map(Object.entries(updates).map(([key, value]) => [key, String(value)]));
  const output = lines.map((line) => {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!match || !remaining.has(match[1])) return line;
    const value = remaining.get(match[1]);
    remaining.delete(match[1]);
    return match[1] + '=' + JSON.stringify(value);
  });
  if (output.length && output.at(-1) !== '') output.push('');
  for (const [key, value] of remaining) output.push(key + '=' + JSON.stringify(value));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, output.join('\n').replace(/\n+$/u, '') + '\n', { encoding: 'utf8', mode: 0o600 });
}

function validateLedger(value) {
  const key = String(value ?? '').trim().replace(/\.md$/i, '');
  return Object.prototype.hasOwnProperty.call(LEDGERS, key) ? key : null;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function reportFiles(projectDir) {
  const reportsDir = path.join(projectDir, 'reports');
  if (!isPathWithinRoot(projectDir, reportsDir) || !fs.existsSync(reportsDir)) return [];
  return fs.readdirSync(reportsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
    .map((entry) => {
      const file = path.join(reportsDir, entry.name);
      if (!isPathWithinRoot(reportsDir, file)) return null;
      const stat = fs.statSync(file);
      return { name: entry.name, size_bytes: stat.size, modified_at: stat.mtime.toISOString() };
    })
    .filter(Boolean)
    .sort((left, right) => right.modified_at.localeCompare(left.modified_at));
}

function validateSkillName(value) {
  const name = String(value ?? '').trim();
  return name && name !== '.' && name !== '..' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) ? name : null;
}

function archiveFiles(projectDir) {
  const dir = path.join(projectDir, 'archive');
  if (!fs.existsSync(dir) || !isPathWithinRoot(projectDir, dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = path.join(dir, entry.name);
      if (!isPathWithinRoot(dir, file)) return null;
      const stat = fs.statSync(file);
      return { name: entry.name, path: 'archive/' + entry.name, size: stat.size, modifiedAt: stat.mtime.toISOString() };
    })
    .filter(Boolean)
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

function modelList(payload) {
  const list = Array.isArray(payload) ? payload : (Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload?.models) ? payload.models : []));
  return list.map((raw) => {
    if (typeof raw === 'string') return { id: raw, name: raw };
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id ?? raw.model ?? raw.name ?? '').trim();
    return id ? { ...raw, id, name: String(raw.display_name ?? raw.displayName ?? raw.name ?? id) } : null;
  }).filter(Boolean);
}

function preferredModel(preset, models) {
  for (const rule of preset.defaultModelPrefer || []) {
    const needle = String(rule.contains || '').toLowerCase();
    const found = models.find((model) => (model.id + ' ' + model.name).toLowerCase().includes(needle));
    if (found) return found.id;
  }
  return models[0]?.id || '';
}

function projectId(body) {
  const given = body.projectId ?? body.project_id ?? body.id;
  if (given !== undefined && String(given).trim()) return String(given).trim();
  const slug = String(body.name ?? '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'project-' + crypto.randomUUID().slice(0, 8);
}

function metadataPath(root) { return path.join(path.resolve(root), '.bluebot-projects.json'); }
function readMetadata(root) { return readJson(metadataPath(root), {}); }
function writeMetadata(root, id, patch) {
  const data = readMetadata(root);
  data[id] = { ...(data[id] || {}), ...patch };
  writeJson(metadataPath(root), data);
}
function removeMetadata(root, id) {
  const data = readMetadata(root);
  if (Object.prototype.hasOwnProperty.call(data, id)) {
    delete data[id];
    writeJson(metadataPath(root), data);
  }
}

function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quote) {
      if (char === quote && line[i - 1] !== '\\') quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseYamlScalar(text) {
  const value = String(text ?? '').trim();
  if (value === '' || value === '~' || value === 'null') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    return inner ? inner.split(',').map((part) => parseYamlScalar(part)) : [];
  }
  return value;
}

function splitYamlKey(text) {
  const value = String(text);
  let quote = null;
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (quote) {
      if (char === quote && value[i - 1] !== '\\') quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '[' || char === '{') depth += 1;
    else if (char === ']' || char === '}') depth -= 1;
    else if (char === ':' && depth === 0) return [value.slice(0, i).trim(), value.slice(i + 1).trim()];
  }
  return null;
}

function parseSimpleYaml(content) {
  const lines = String(content ?? '').replace(/^\uFEFF/u, '').split(/\r?\n/);
  const root = [];
  const stack = [{ indent: -1, value: root }];
  const blockKey = (key) => key === 'models' || key === 'reasoningEfforts' || key === 'input';
  for (const rawLine of lines) {
    const line = stripYamlComment(rawLine).replace(/\s+$/u, '');
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    const text = line.trim();
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const frame = stack[stack.length - 1];
    const parent = frame.value;
    if (text === '-' || text.startsWith('- ')) {
      const body = text.length > 2 ? text.slice(2).trim() : '';
      if (!Array.isArray(parent)) continue;
      const item = {};
      parent.push(item);
      stack.push({ indent, value: item });
      if (body) {
        const pair = splitYamlKey(body);
        if (pair) item[pair[0].replace(/^['"]|['"]$/g, '')] = parseYamlScalar(pair[1]);
      }
      continue;
    }
    const pair = splitYamlKey(text);
    if (!pair) continue;
    const key = pair[0].replace(/^['"]|['"]$/g, '');
    if (pair[1] === '') {
      const container = blockKey(key) ? [] : {};
      if (Array.isArray(parent)) {
        const target = {};
        target[key] = container;
        parent.push(target);
        stack.push({ indent, value: container });
        stack[stack.length - 1].owner = target;
      } else {
        parent[key] = container;
        stack.push({ indent, value: container });
      }
    } else if (Array.isArray(parent)) {
      parent.push({ [key]: parseYamlScalar(pair[1]) });
    } else {
      parent[key] = parseYamlScalar(pair[1]);
    }
  }
  return root;
}

function findYamlEntry(value, id) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findYamlEntry(item, id);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  if (value.id === id) return value;
  for (const child of Object.values(value)) {
    const found = findYamlEntry(child, id);
    if (found) return found;
  }
  return null;
}

function publicModelCatalog(patch) {
  const providerEntry = findYamlEntry(patch, 'llm-pi-ai');
  const defaultEntry = findYamlEntry(patch, 'agent-default-model');
  const providers = providerEntry?.config?.providers && typeof providerEntry.config.providers === 'object'
    ? providerEntry.config.providers
    : {};
  const list = [];
  for (const [providerId, provider] of Object.entries(providers)) {
    if (!provider || typeof provider !== 'object') continue;
    const models = Array.isArray(provider.models) ? provider.models : [];
    list.push({
      id: providerId,
      displayName: String(provider.name ?? provider.displayName ?? providerId),
      models: models.filter((model) => model && typeof model === 'object').map((model) => ({
        id: String(model.id ?? ''),
        name: String(model.name ?? model.displayName ?? model.id ?? ''),
        reasoningEfforts: model.reasoningEfforts && typeof model.reasoningEfforts === 'object'
          ? [...new Set([...Object.keys(model.reasoningEfforts).filter((key) => !/^\d+$/.test(key)), ...Object.entries(model.reasoningEfforts).filter(([key, value]) => /^\d+$/.test(key) && value && typeof value === 'object').flatMap(([, value]) => Object.keys(value))])]
          : [],
      })).filter((model) => model.id),
    });
  }
  const rawDefault = defaultEntry?.config ?? defaultEntry ?? {};
  return {
    providers: list,
    defaultModel: {
      provider: rawDefault.provider ?? rawDefault.providerId ?? null,
      model: rawDefault.model ?? rawDefault.modelId ?? null,
    },
  };
}

function mapUser(row) {
  if (!row) return null;
  return {
    userid: row.userid,
    name: row.name || '',
    aliases: Array.isArray(row.aliases) ? row.aliases : [],
    role: row.role || '',
    note: row.note || '',
    source: row.source || 'manual',
    lastSeenAt: row.last_seen_at || row.lastSeenAt || '',
    updatedAt: row.updated_at || '',
  };
}

function emptyDmSession(sessionKey) {
  return {
    sessionKey,
    userid: sessionKey.startsWith('u:') ? sessionKey.slice(2) : sessionKey,
    displayName: '',
    title: '',
    sessionId: '',
    modelProvider: null,
    modelId: null,
    reasoningEffort: null,
    boundProjectIds: [],
    lastActiveAt: null,
    messageCount: 0,
    openTodoCount: 0,
    todos: [],
  };
}

function normalizeBoundProjectIds(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new TypeError('boundProjectIds 必须是数组');
  return [...new Set(value.map((item) => String(item).trim()).filter(Boolean))];
}

function mapDmConfig(row, sessionKey) {
  if (!row) return emptyDmSession(sessionKey);
  const text = (camel, snake) => String(row[camel] ?? row[snake] ?? '').trim();
  return {
    ...emptyDmSession(sessionKey),
    ...row,
    sessionKey,
    userid: row.userid ?? (sessionKey.startsWith('u:') ? sessionKey.slice(2) : sessionKey),
    displayName: text('displayName', 'display_name'),
    title: text('title', 'title'),
    modelProvider: text('modelProvider', 'model_provider') || null,
    modelId: text('modelId', 'model_id') || null,
    reasoningEffort: text('reasoningEffort', 'reasoning_effort') || null,
    boundProjectIds: normalizeBoundProjectIds(row.boundProjectIds ?? row.bound_project_ids ?? []) || [],
  };
}

export function createBlueBotApiHandler(deps = {}) {
  let runtimeConfig = deps.config && typeof deps.config === 'object' ? { ...deps.config } : {};
  const envPath = deps.envPath ? path.resolve(deps.envPath) : null;
  const secretsPath = deps.secretsPath ? path.resolve(deps.secretsPath) : null;
  const dshPatchPath = deps.dshPatchPath ? path.resolve(deps.dshPatchPath) : null;
  const version = String(deps.version || '0.1.0');

  async function config() {
    let source = runtimeConfig;
    if (typeof deps.getConfig === 'function') source = await deps.getConfig();
    else if (typeof deps.loadConfig === 'function') source = await deps.loadConfig();
    const merged = { ...(source && typeof source === 'object' ? source : runtimeConfig) };
    if (secretsPath && fs.existsSync(secretsPath)) Object.assign(merged, readJson(secretsPath, {}));
    if (envPath && fs.existsSync(envPath)) {
      const env = parseEnv(envPath);
      if (env.WECOM_BOT_ID) merged.botId = env.WECOM_BOT_ID;
      if (env.WECOM_BOT_SECRET) merged.botSecret = env.WECOM_BOT_SECRET;
      const allowedRaw = env.BLUEBOT_ALLOWED_USERIDS ?? env.BLUEBOT_ALLOWED_USERS;
      if (allowedRaw !== undefined) merged.allowedUsers = parseUserList(allowedRaw);
      const adminRaw = env.BLUEBOT_ADMIN_USERIDS ?? env.BLUEBOT_ADMINS;
      if (adminRaw !== undefined) merged.adminUsers = parseUserList(adminRaw);
      const concRaw = env.BLUEBOT_MAX_CONCURRENT_SESSIONS ?? env.BLUEBOT_MAX_CONCURRENCY;
      if (concRaw !== undefined && concRaw !== '') merged.maxConcurrency = Number(concRaw);
      if (env.BLUEBOT_DEFAULT_PERMISSION || env.BLUEBOT_PERMISSION_PRESET) merged.permissionPreset = env.BLUEBOT_DEFAULT_PERMISSION || env.BLUEBOT_PERMISSION_PRESET;
      if (env.BLUEBOT_DEFAULT_MODEL_PROVIDER !== undefined) merged.defaultModelProvider = env.BLUEBOT_DEFAULT_MODEL_PROVIDER;
      if (env.BLUEBOT_DEFAULT_MODEL_ID !== undefined) merged.defaultModelId = env.BLUEBOT_DEFAULT_MODEL_ID;
      if (env.BLUEBOT_DEFAULT_REASONING_EFFORT !== undefined) merged.defaultReasoningEffort = env.BLUEBOT_DEFAULT_REASONING_EFFORT;
    }
    runtimeConfig = merged;
    return merged;
  }

  async function saveConfig(patch) {
    const next = { ...(await config()), ...patch };
    runtimeConfig = next;
    if (typeof deps.saveConfig === 'function') {
      const saved = await deps.saveConfig(patch, next);
      if (saved && typeof saved === 'object') runtimeConfig = { ...next, ...saved };
    }
    const envUpdates = {};
    if (patch.botId !== undefined) envUpdates.WECOM_BOT_ID = patch.botId;
    if (patch.botSecret !== undefined) envUpdates.WECOM_BOT_SECRET = patch.botSecret;
    if (patch.allowedUsers !== undefined) envUpdates.BLUEBOT_ALLOWED_USERIDS = patch.allowedUsers.join(',');
    if (patch.adminUsers !== undefined) envUpdates.BLUEBOT_ADMIN_USERIDS = patch.adminUsers.join(',');
    if (patch.maxConcurrency !== undefined) envUpdates.BLUEBOT_MAX_CONCURRENT_SESSIONS = patch.maxConcurrency;
    if (patch.permissionPreset !== undefined) envUpdates.BLUEBOT_DEFAULT_PERMISSION = patch.permissionPreset;
    if (patch.defaultModelProvider !== undefined) envUpdates.BLUEBOT_DEFAULT_MODEL_PROVIDER = patch.defaultModelProvider;
    if (patch.defaultModelId !== undefined) envUpdates.BLUEBOT_DEFAULT_MODEL_ID = patch.defaultModelId;
    if (patch.defaultReasoningEffort !== undefined) envUpdates.BLUEBOT_DEFAULT_REASONING_EFFORT = patch.defaultReasoningEffort;
    if (envPath) writeEnv(envPath, envUpdates);
    else {
      const target = secretsPath || path.join(path.resolve(next.dshHome || path.join(process.cwd(), 'runtime', 'dsh-home')), 'bluebot-secrets.json');
      writeJson(target, { ...readJson(target, {}), ...patch });
    }
    return runtimeConfig;
  }

  function requireStore() {
    if (!deps.store) throw new ConfigError('存储服务不可用', 'STORE_UNAVAILABLE');
    return deps.store;
  }
  async function rootProjects() {
    return path.resolve((await config()).projectsRoot || path.join(process.cwd(), 'runtime', 'projects'));
  }

  async function rootSkills() {
    return path.join(path.resolve((await config()).dshHome || path.join(process.cwd(), 'runtime', 'dsh-home')), 'skills');
  }

  async function status() {
    const source = typeof deps.getStatus === 'function'
      ? await deps.getStatus()
      : (typeof deps.wecom?.getStatus === 'function' ? await deps.wecom.getStatus() : (deps.wecom?.status ?? deps.connectionStatus ?? 'unknown'));
    const value = source && typeof source === 'object' ? { ...source } : { status: String(source) };
    const since = new Date(Date.now() - 3600000).toISOString();
    const emptyLatency = { count: 0, p50: null, p95: null, min: null, max: null, avg: null };
    const latencyByMetric = {};
    for (const [stage, metric] of Object.entries({
      first_feedback: 'turn.first_feedback_ms',
      first_content: 'turn.first_content_ms',
      total: 'turn.total_ms',
    })) {
      try {
        latencyByMetric[stage] = deps.store?.getLatencyStats ? deps.store.getLatencyStats(metric, { since }) : { ...emptyLatency };
      } catch {
        latencyByMetric[stage] = { ...emptyLatency };
      }
    }
    let outcomes = { total: 0, success: 0, failed: 0, byOutcome: {} };
    try {
      if (deps.store?.getOutcomeCounts) outcomes = deps.store.getOutcomeCounts({ since });
    } catch {
      outcomes = { total: 0, success: 0, failed: 0, byOutcome: {} };
    }
    const latency = latencyByMetric.total;
    const started = value.startedAt || value.connectedAt || deps.startedAt;
    const uptimeSeconds = started ? Math.max(0, Math.floor((Date.now() - new Date(started).getTime()) / 1000)) : Number(value.uptimeSeconds || 0);
    return {
      ok: true,
      status: value.status || (value.connected ? 'connected' : 'disconnected'),
      connected: Boolean(value.connected ?? value.status === 'connected'),
      uptimeSeconds,
      activeSessions: Number(value.activeSessions ?? deps.activeSessions ?? 0),
      latency: { count: Number(latency.count || 0), p50: latency.p50 ?? null, p95: latency.p95 ?? null },
      latencyByMetric,
      outcomes,
      p50: latency.p50 ?? null,
      p95: latency.p95 ?? null,
      pluginVersion: version,
      startedAt: started || null,
    };
  }

  function dmSessionKey(value) {
    const raw = String(value ?? '').trim();
    if (!raw) throw new ConfigError('sessionKey 不能为空', 'DM_SESSION_KEY_REQUIRED');
    const key = raw.startsWith('u:') ? raw : 'u:' + raw;
    const userid = key.slice(2).trim();
    if (!userid || /[\\/?#\u0000-\u001f]/u.test(userid)) throw new ConfigError('私聊 userid 非法', 'DM_SESSION_KEY_INVALID');
    return key;
  }

  function legacyDmSessionRows(store) {
  try {
    const rows = store.db.prepare('SELECT session_key, session_id, updated_at FROM session_map ORDER BY updated_at DESC').all();
    return rows.filter((row) => String(row.session_key ?? '').startsWith('u:')).map((row) => ({ session_key: String(row.session_key ?? ''), session_id: String(row.session_id ?? ''), updated_at: String(row.updated_at ?? '') }));
  } catch { return []; }
}

  async function users(req, res, seg) {
    const store = requireStore();
    if (seg.length === 1 && req.method === 'GET') {
      const list = typeof store.listUsers === 'function' ? store.listUsers() : [];
      sendJson(res, 200, { ok: true, users: list.map(mapUser) });
      return true;
    }
    if (seg.length === 1 && req.method === 'POST') {
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      const userid = String(parsed.value.userid ?? '').trim();
      if (!userid) { sendJson(res, 400, fail('USER_ID_REQUIRED', 'userid 不能为空')); return true; }
      const stored = store.upsertUser({
        userid,
        ...(parsed.value.name !== undefined ? { name: String(parsed.value.name) } : {}),
        ...(parsed.value.aliases !== undefined ? { aliases: parsed.value.aliases } : {}),
        ...(parsed.value.role !== undefined ? { role: String(parsed.value.role) } : {}),
        ...(parsed.value.note !== undefined ? { note: String(parsed.value.note) } : {}),
        source: 'manual',
      });
      store.appendAudit({ event: 'user.upsert', actor: 'frontend-admin', source: 'frontend', details: { userid } });
      sendJson(res, 200, { ok: true, user: mapUser(stored) });
      return true;
    }
    if (seg.length === 2 && req.method === 'PATCH') {
      const userid = safeDecode(seg[1]);
      if (!userid) { sendJson(res, 400, fail('USER_ID_REQUIRED', 'userid 不能为空')); return true; }
      if (!store.getUser?.(userid)) { sendJson(res, 404, fail('USER_NOT_FOUND', '用户不存在')); return true; }
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      const updates = { userid };
      for (const field of ['name', 'role', 'note']) {
        if (parsed.value[field] !== undefined) updates[field] = String(parsed.value[field]);
      }
      if (parsed.value.aliases !== undefined) updates.aliases = parsed.value.aliases;
      const stored = store.upsertUser(updates);
      store.appendAudit({ event: 'user.update', actor: 'frontend-admin', source: 'frontend', details: { userid, fields: Object.keys(updates).filter((key) => key !== 'userid') } });
      sendJson(res, 200, { ok: true, user: mapUser(stored) });
      return true;
    }
    if (seg.length === 2 && req.method === 'DELETE') {
      const userid = safeDecode(seg[1]);
      const removed = store.deleteUser?.(userid) ?? 0;
      if (!removed) { sendJson(res, 404, fail('USER_NOT_FOUND', '用户不存在')); return true; }
      store.appendAudit({ event: 'user.delete', actor: 'frontend-admin', source: 'frontend', details: { userid } });
      sendJson(res, 200, { ok: true, deleted: true, userid });
      return true;
    }
    return false;
  }

  async function dmSessions(req, res, seg) {
    const store = requireStore();
    if (seg.length === 1 && req.method === 'GET') {
      const configured = typeof store.listDmSessionConfigs === 'function' ? await store.listDmSessionConfigs() : legacyDmSessionRows(store);
      const rows = Array.isArray(configured) ? configured : [];
      const sessions = [];
      for (const row of rows) {
        const key = row.session_key || row.sessionKey || (row.userid ? 'u:' + row.userid : '');
        if (!key.startsWith('u:')) continue;
        const mapped = mapDmConfig(row, key);
        const todos = (typeof store.listTodos === 'function' ? store.listTodos({ assigneeUserid: mapped.userid }) : []) || [];
        const boundIds = Array.isArray(mapped.boundProjectIds) ? mapped.boundProjectIds : [];
        const singleProject = boundIds.length === 1 && typeof store.getProject === 'function' ? store.getProject(boundIds[0]) : null;
        sessions.push({
          ...mapped,
          sessionId: mapped.sessionId || mapped.session_id || '',
          lastActiveAt: mapped.lastActiveAt || mapped.updated_at || null,
          openTodoCount: todos.filter((todo) => todo.status !== 'done' && todo.status !== 'closed').length,
          todos,
          workspaceScope: singleProject ? 'project' : 'public',
          workspaceTitle: singleProject ? singleProject.name : 'BlueBot 公共区',
          workspaceProjectId: singleProject ? singleProject.project_id : null,
        });
      }
      sendJson(res, 200, { ok: true, sessions });
      return true;
    }
    if (seg.length === 2 && req.method === 'PATCH') {
      const key = dmSessionKey(safeDecode(seg[1]));
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      const updates = {};
      for (const field of ['displayName', 'title', 'modelProvider', 'modelId', 'reasoningEffort']) {
        if (parsed.value[field] !== undefined) updates[field] = parsed.value[field] === '' ? null : String(parsed.value[field]);
      }
      const boundProjectIds = normalizeBoundProjectIds(parsed.value.boundProjectIds);
      if (boundProjectIds !== undefined) updates.boundProjectIds = boundProjectIds;
      if (!Object.keys(updates).length) { sendJson(res, 400, fail('DM_UPDATE_REQUIRED', '没有可更新的字段')); return true; }
      const payload = { sessionKey: key, userid: key.slice(2), ...updates };
      let stored = null;
      if (typeof store.upsertSessionConfig === 'function') {
        try {
          stored = await store.upsertSessionConfig(payload);
        } catch (error) {
          sendJson(res, 500, fail('DM_UPDATE_FAILED', `保存失败：${error?.message ?? error}`));
          return true;
        }
      }
      const session = { ...emptyDmSession(key), ...(stored || {}), ...updates, sessionKey: key, userid: key.slice(2) };
      store.appendAudit({ event: 'dm-session.update', actor: 'frontend-admin', source: 'frontend', details: { sessionKey: key, fields: Object.keys(updates) } });
      sendJson(res, 200, { ok: true, session: mapDmConfig(session, key) });
      return true;
    }
    if (seg.length === 2 && req.method === 'DELETE') {
      const key = dmSessionKey(safeDecode(seg[1]));
      const existingMap = store.getSessionMap?.(key);
      const removed = store.deleteDmSession?.(key);
      if (!removed?.deleted) { sendJson(res, 404, fail('DM_SESSION_NOT_FOUND', '私聊会话不存在')); return true; }
      if (typeof deps.disposeSession === 'function') {
        try { await deps.disposeSession(removed.sessionId ?? existingMap?.session_id ?? null, key); } catch {}
      }
      store.appendAudit({ event: 'dm-session.delete', actor: 'frontend-admin', source: 'frontend', details: { sessionKey: key } });
      sendJson(res, 200, { ok: true, deleted: true, sessionKey: key, memoryRetained: true });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'memory') {
      const key = dmSessionKey(safeDecode(seg[1]));
      const userid = key.slice(2);
      const safeUser = userid.replace(/[^A-Za-z0-9._-]+/g, '_') || 'user';
      const cfg = await config();
      const wsRoot = path.resolve(cfg.workspacesRoot || path.join(process.cwd(), 'runtime', 'workspaces'));
      const memoryDir = path.join(wsRoot, 'memories', safeUser);
      const memoryFile = path.join(memoryDir, 'memory.md');
      if (!isPathWithinRoot(wsRoot, memoryFile)) { sendJson(res, 400, fail('PATH_TRAVERSAL', '记忆文件路径非法')); return true; }
      const existingCfg = store.getSessionConfig?.(key);
      const label = existingCfg?.display_name || userid;
      if (req.method === 'GET') {
        fs.mkdirSync(memoryDir, { recursive: true });
        if (!fs.existsSync(memoryFile)) {
          fs.writeFileSync(memoryFile, `# 私聊专属记忆（${label}）\n\n> 本文件跨会话持久保留。\n\n## 长期偏好与约定\n\n## 跨会话重要记忆\n`, 'utf8');
        }
        sendJson(res, 200, { ok: true, sessionKey: key, userid, memoryPath: memoryFile, content: fs.readFileSync(memoryFile, 'utf8') });
        return true;
      }
      if (req.method === 'PUT') {
        const parsed = await readBody(req, MAX_TEXT_BODY);
        if (!parsed.ok) { sendJson(res, 400, fail(parsed.tooLarge ? 'BODY_TOO_LARGE' : 'INVALID_JSON', '请求体无效或过大')); return true; }
        if (typeof parsed.value.content !== 'string') { sendJson(res, 400, fail('CONTENT_REQUIRED', 'content 必须是字符串')); return true; }
        fs.mkdirSync(memoryDir, { recursive: true });
        fs.writeFileSync(memoryFile, parsed.value.content, 'utf8');
        store.appendAudit({ event: 'dm-session.memory.save', actor: 'frontend-admin', source: 'frontend', details: { sessionKey: key } });
        sendJson(res, 200, { ok: true, sessionKey: key, userid, memoryPath: memoryFile, content: parsed.value.content });
        return true;
      }
    }
    if (seg.length === 3 && seg[2] === 'new' && req.method === 'POST') {
      const key = dmSessionKey(safeDecode(seg[1]));
      const prevMap = store.getSessionMap?.(key);
      const session = typeof store.nextUniqueSession === 'function'
        ? await store.nextUniqueSession(key)
        : typeof store.bumpSessionSeq === 'function' ? await store.bumpSessionSeq(key) : await store.nextSession(key);
      const sessionId = session?.sessionId ?? session?.session_id ?? '';
      if (!sessionId) throw new ConfigError('新会话 ID 生成失败', 'DM_SESSION_RESET_FAILED');
      if (prevMap?.session_id && typeof deps.disposeSession === 'function') {
        try { await deps.disposeSession(prevMap.session_id, key); } catch {}
      }
      store.appendAudit({ event: 'dm-session.new', actor: 'frontend-admin', source: 'frontend', details: { sessionKey: key, sessionId } });
      sendJson(res, 200, { ok: true, sessionKey: key, sessionId, session: mapDmConfig(session, key) });
      return true;
    }
    return false;
  }

  async function groupSessions(req, res, seg) {
    const store = requireStore();
    const root = await rootProjects();
    const cfg = await config();
    const publicDir = path.join(path.resolve(cfg.workspacesRoot || path.join(process.cwd(), 'runtime', 'workspaces')), 'public');
    const enrich = (item) => ({
      ...item,
      workspaceScope: item.project_id ? 'project' : 'public',
      workspaceTitle: item.project_id ? (item.project_name || item.project_id) : 'BlueBot 公共区',
      workspacePath: item.project_id ? path.join(root, item.project_id) : publicDir,
    });
    if (seg.length === 1 && req.method === 'GET') {
      const list = typeof store.listGroupSessions === 'function' ? store.listGroupSessions().map(enrich) : [];
      sendJson(res, 200, { ok: true, groups: list });
      return true;
    }
    if (seg.length === 2 && req.method === 'PATCH') {
      const rawId = safeDecode(seg[1]);
      if (!rawId) { sendJson(res, 400, fail('CHAT_ID_INVALID', '群 chat_id 非法')); return true; }
      const chatId = rawId.startsWith('g:') ? rawId.slice(2) : rawId;
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      const body = parsed.value;
      const patch = { chat_id: chatId };
      if (body.chatName !== undefined || body.chat_name !== undefined) patch.chat_name = String(body.chatName ?? body.chat_name ?? '').trim();
      if (body.modelProvider !== undefined || body.model_provider !== undefined) patch.model_provider = String(body.modelProvider ?? body.model_provider ?? '').trim();
      if (body.modelId !== undefined || body.model_id !== undefined) patch.model_id = String(body.modelId ?? body.model_id ?? '').trim();
      if (body.reasoningEffort !== undefined || body.reasoning_effort !== undefined) patch.reasoning_effort = String(body.reasoningEffort ?? body.reasoning_effort ?? '').trim();
      if (typeof store.upsertGroupSession === 'function') store.upsertGroupSession(patch);
      if (body.projectId !== undefined || body.project_id !== undefined) {
        const nextProject = String(body.projectId ?? body.project_id ?? '').trim();
        if (nextProject) {
          if (!store.getProject(nextProject)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
          store.bindChatToProject?.(chatId, nextProject, {
            chatName: patch.chat_name,
            isPrimary: Boolean(body.isPrimary ?? body.is_primary),
          });
        } else {
          store.unbindChatFromProject?.(chatId);
        }
      } else if (Boolean(body.isPrimary ?? body.is_primary)) {
        const current = store.getGroupSession?.(chatId);
        if (current?.project_id) {
          store.bindChatToProject?.(chatId, current.project_id, { chatName: current.chat_name, isPrimary: true });
        }
      }
      store.appendAudit({ event: 'group-session.update', actor: 'frontend-admin', source: 'frontend', details: { chatId, fields: Object.keys(body) } });
      if (typeof deps.syncWorkspaces === 'function') { try { await deps.syncWorkspaces(); } catch {} }
      const updated = store.getGroupSession?.(chatId);
      sendJson(res, 200, { ok: true, group: updated ? enrich(updated) : null });
      return true;
    }
    if (seg.length === 2 && req.method === 'DELETE') {
      const rawId = safeDecode(seg[1]);
      if (!rawId) { sendJson(res, 400, fail('CHAT_ID_INVALID', '群 chat_id 非法')); return true; }
      const chatId = rawId.startsWith('g:') ? rawId.slice(2) : rawId;
      const removed = store.deleteGroupSession?.(chatId);
      if (!removed?.deleted) { sendJson(res, 404, fail('GROUP_SESSION_NOT_FOUND', '群聊会话不存在')); return true; }
      if (typeof deps.disposeSession === 'function') {
        try { await deps.disposeSession(removed.sessionId, removed.sessionKey); } catch {}
      }
      store.appendAudit({ event: 'group-session.delete', actor: 'frontend-admin', source: 'frontend', details: { chatId } });
      sendJson(res, 200, { ok: true, deleted: true, chatId, sessionKey: removed.sessionKey });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'new' && req.method === 'POST') {
      const rawId = safeDecode(seg[1]);
      if (!rawId) { sendJson(res, 400, fail('CHAT_ID_INVALID', '群 chat_id 非法')); return true; }
      const chatId = rawId.startsWith('g:') ? rawId.slice(2) : rawId;
      const key = 'g:' + chatId;
      const prevMap = store.getSessionMap?.(key);
      const session = typeof store.nextUniqueSession === 'function'
        ? await store.nextUniqueSession(key)
        : typeof store.nextSession === 'function' ? await store.nextSession(key) : null;
      const sessionId = session?.sessionId ?? session?.session_id ?? '';
      if (!sessionId) throw new ConfigError('新会话 ID 生成失败', 'GROUP_SESSION_RESET_FAILED');
      if (prevMap?.session_id && typeof deps.disposeSession === 'function') {
        try { await deps.disposeSession(prevMap.session_id, key); } catch {}
      }
      store.appendAudit({ event: 'group-session.new', actor: 'frontend-admin', source: 'frontend', details: { sessionKey: key, sessionId } });
      sendJson(res, 200, { ok: true, sessionKey: key, sessionId });
      return true;
    }
    return false;
  }

  async function projects(req, res, seg, url) {
    const store = requireStore();
    const root = await rootProjects();
    const projectPayload = (project, meta) => {
      const chats = typeof store.listProjectChats === 'function' ? store.listProjectChats(project.project_id) : (project.chat_id ? [{ project_id: project.project_id, chat_id: project.chat_id, chat_name: '', is_primary: 1, isPrimary: true }] : []);
      const dmSessionsList = typeof store.listDmSessionsByProject === 'function'
        ? store.listDmSessionsByProject(project.project_id).map((item) => ({
            sessionKey: item.session_key,
            userid: item.userid,
            displayName: item.display_name || '',
            boundProjectCount: (item.bound_project_ids || []).length,
            workspaceScope: (item.bound_project_ids || []).length === 1 ? 'project' : 'public',
          }))
        : [];
      const openTodos = typeof store.listTodos === 'function'
        ? store.listTodos({ project_id: project.project_id, status: 'open' }).length
        : 0;
      const primaryChat = chats.find((chat) => Boolean(chat.isPrimary ?? chat.is_primary))
        ?? (project.chat_id ? { chat_id: project.chat_id, chat_name: '', is_primary: 1, isPrimary: true } : null);
      return {
        ...project,
        description: meta[project.project_id]?.description || '',
        workspacePath: path.join(root, project.project_id),
        chats,
        primaryChat: primaryChat
          ? { chatId: primaryChat.chat_id, chatName: primaryChat.chat_name || '' }
          : null,
        members: store.listMembers(project.project_id),
        dmSessions: dmSessionsList,
        openTodoCount: openTodos,
      };
    };
    if (seg.length === 1 && req.method === 'GET') {
      const meta = readMetadata(root);
      const list = store.listProjects().map((project) => projectPayload(project, meta));
      sendJson(res, 200, { ok: true, projects: list });
      return true;
    }
    if (seg.length === 1 && req.method === 'POST') {
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      const body = parsed.value;
      if (hasDanger(body)) { sendJson(res, 400, fail('DANGER_FULL_ACCESS_FORBIDDEN', '禁止使用 danger-full-access')); return true; }
      const id = projectId(body);
      const old = store.getProject(id);
      const chatsInput = Array.isArray(body.chats) ? body.chats : (Array.isArray(body.chatIds) ? body.chatIds : undefined);
      const project = old
        ? store.updateProject(id, {
            name: body.name === undefined ? old.name : body.name,
            ...(body.chatId !== undefined || body.chat_id !== undefined ? { chatId: body.chatId ?? body.chat_id } : {}),
            ...(chatsInput !== undefined ? { chats: chatsInput } : {}),
            notifyEnabled: body.notifyEnabled ?? body.notify_enabled ?? old.notifyEnabled,
          })
        : store.createProject({
            projectId: id,
            name: body.name,
            chatId: body.chatId ?? body.chat_id,
            ...(chatsInput !== undefined ? { chats: chatsInput } : {}),
            notifyEnabled: body.notifyEnabled ?? body.notify_enabled ?? true,
          });
      initializeProject(root, id);
      if (body.description !== undefined) writeMetadata(root, id, { description: String(body.description).slice(0, 4000) });
      if (Array.isArray(body.members)) store.replaceMembers(id, body.members);
      if (typeof deps.syncWorkspaces === 'function') { try { await deps.syncWorkspaces(); } catch {} }
      const meta = readMetadata(root);
      sendJson(res, old ? 200 : 201, {
        ok: true,
        project: projectPayload(project, meta),
      });
      return true;
    }
    const id = seg.length >= 2 ? safeDecode(seg[1]) : null;
    if (!id) { sendJson(res, 400, fail('PROJECT_ID_INVALID', '项目 ID 非法')); return true; }
    if (seg.length === 2 && req.method === 'DELETE') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      store.deleteProject(id);
      removeMetadata(root, id);
      sendJson(res, 200, { ok: true, deleted: true, projectId: id, filesRetained: true });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'members' && req.method === 'POST') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      const body = parsed.value;
      const userid = String(body.userid ?? body.userId ?? '').trim();
      if (!userid) { sendJson(res, 400, fail('USERID_REQUIRED', 'userid 不能为空')); return true; }
      const member = store.upsertMember(id, { ...body, userid });
      sendJson(res, 200, { ok: true, member });
      return true;
    }
    if (seg.length === 4 && seg[2] === 'members' && req.method === 'DELETE') {
      const userid = safeDecode(seg[3]);
      if (!userid) { sendJson(res, 400, fail('USERID_INVALID', 'userid 非法')); return true; }
      if (!store.removeMember(id, userid)) { sendJson(res, 404, fail('MEMBER_NOT_FOUND', '成员不存在')); return true; }
      sendJson(res, 200, { ok: true, removed: true, userid });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'rules') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      if (req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          active: typeof store.getActiveRules === 'function' ? store.getActiveRules(id) : null,
          history: typeof store.listRuleVersions === 'function' ? store.listRuleVersions(id) : [],
        });
        return true;
      }
      if (req.method === 'PUT') {
        const parsed = await readBody(req);
        if (!parsed.ok || !isPlainObject(parsed.value.rules)) {
          sendJson(res, 400, fail('RULES_INVALID', 'rules 必须是一个 JSON 对象'));
          return true;
        }
        let rules;
        try {
          rules = typeof store.saveRules === 'function' ? store.saveRules(id, parsed.value.rules, {
            createdBy: 'console',
            activate: parsed.value.activate !== false,
          }) : normalizeRules(parsed.value.rules);
        } catch (error) {
          sendJson(res, 400, fail('RULES_INVALID', error?.message || 'rules 不合法'));
          return true;
        }
        if (typeof deps.ensurePatrol === 'function') {
          try { await deps.ensurePatrol(id); } catch {}
        }
        sendJson(res, 200, { ok: true, rules });
        return true;
      }
    }
    if (seg.length === 3 && seg[2] === 'exceptions' && req.method === 'GET') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      const status = url.searchParams.get('status') || 'open';
      if (!['open', 'approved', 'rejected'].includes(status)) {
        sendJson(res, 400, fail('EXCEPTION_STATUS_INVALID', '例外状态无效'));
        return true;
      }
      const exceptions = typeof store.listExceptions === 'function' ? store.listExceptions(id, { status }) : [];
      sendJson(res, 200, { ok: true, exceptions });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'review' && req.method === 'GET') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      if (typeof deps.facts?.reviewSnapshot !== 'function') {
        sendJson(res, 503, fail('FACTS_UNAVAILABLE', '事实服务不可用'));
        return true;
      }
      const review = await deps.facts.reviewSnapshot({ projectId: id, since: url.searchParams.get('since') || undefined, now: new Date() });
      sendJson(res, 200, { ok: true, review });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'overview' && req.method === 'GET') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      const current = readOverview(store, id, resolveProjectDir(root, id));
      const recentRuns = store.listPatrolRuns(id, { limit: 10 }).map((run) => ({
        id: run.run_id, kind: run.kind, window: run.window_key, status: run.status,
        startedAt: run.started_at, finishedAt: run.finished_at,
        revision: Number.isSafeInteger(run.summary.overview_revision) ? run.summary.overview_revision : null,
      }));
      sendJson(res, 200, { ok: true, current_overview: current, recent_runs: recentRuns });
      return true;
    }
    if (seg.length === 4 && seg[2] === 'overview' && seg[3] === 'restore' && req.method === 'POST') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      const body = await readBody(req);
      const expectedRevision = body.ok && body.value.expectedRevision;
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        sendJson(res, 400, fail('OVERVIEW_REVISION_REQUIRED', '请提供当前显示的概览版本'));
        return true;
      }
      if (typeof deps.facts?.restoreOverview !== 'function') {
        sendJson(res, 503, fail('FACTS_UNAVAILABLE', '事实服务不可用'));
        return true;
      }
      try {
        const restored = await deps.facts.restoreOverview({ projectId: id, expectedRevision, actor: 'console' });
        sendJson(res, 200, { ok: true, restored });
      } catch (error) {
        if (error?.code !== 'OVERVIEW_CONFLICT') throw error;
        sendJson(res, 409, fail(error.code, error.message));
      }
      return true;
    }
    if (seg.length === 3 && seg[2] === 'intake' && req.method === 'GET') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      const items = listProjectIntake(store, id, 20);
      sendJson(res, 200, { ok: true, items });
      return true;
    }
    if (seg.length === 4 && seg[2] === 'sources' && req.method === 'GET') {
      const sourceId = safeDecode(seg[3]);
      const source = sourceId && store.getProject(id) && store.getSource(sourceId);
      if (!source || source.project_id !== id) {
        sendJson(res, 404, fail('SOURCE_NOT_FOUND', '项目中没有这条来源'));
        return true;
      }
      sendJson(res, 200, { ok: true, source: {
        id: source.source_id,
        kind: source.kind,
        status: source.status,
        receivedAt: source.received_at,
        anchor: source.anchor,
        excerpt: (source.excerpt || '').slice(0, 200),
      } });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'reports' && req.method === 'GET') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      const projectDir = path.resolve(root, id);
      if (!isPathWithinRoot(root, projectDir)) {
        sendJson(res, 400, fail('PROJECT_ID_INVALID', '项目 ID 非法'));
        return true;
      }
      sendJson(res, 200, { ok: true, reports: reportFiles(projectDir) });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'ledger') {
      if (!store.getProject(id)) { sendJson(res, 404, fail('PROJECT_NOT_FOUND', '项目不存在')); return true; }
      const key = validateLedger(url.searchParams.get('file'));
      if (!key) { sendJson(res, 400, fail('LEDGER_FILE_INVALID', '台账文件只能是 progress/materials/feedback')); return true; }
      const initialized = initializeProject(root, id);
      if (req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          projectId: id,
          file: LEDGERS[key],
          content: readLedger(root, id, key),
          archive: archiveFiles(initialized.projectDir),
        });
        return true;
      }
      if (req.method === 'PUT') {
        const parsed = await readBody(req, MAX_TEXT_BODY);
        if (!parsed.ok) { sendJson(res, 400, fail(parsed.tooLarge ? 'BODY_TOO_LARGE' : 'INVALID_JSON', '请求体无效或过大')); return true; }
        if (typeof parsed.value.content !== 'string') { sendJson(res, 400, fail('CONTENT_REQUIRED', 'content 必须是字符串')); return true; }
        const target = path.join(initialized.projectDir, LEDGERS[key]);
        if (!isPathWithinRoot(initialized.projectDir, target)) { sendJson(res, 400, fail('PATH_TRAVERSAL', '台账路径非法')); return true; }
        fs.writeFileSync(target, parsed.value.content, 'utf8');
        sendJson(res, 200, { ok: true, projectId: id, file: LEDGERS[key], saved: true, savedAt: new Date().toISOString() });
        return true;
      }
    }
    return false;
  }

  async function exceptions(req, res, seg) {
    if (seg.length === 3 && seg[2] === 'decide' && req.method === 'POST') {
      const store = requireStore();
      const id = safeDecode(seg[1]);
      if (!id) { sendJson(res, 400, fail('EXCEPTION_ID_INVALID', '例外 ID 非法')); return true; }
      const current = typeof store.getException === 'function' ? store.getException(id) : null;
      if (!current) { sendJson(res, 404, fail('EXCEPTION_NOT_FOUND', '待裁决项不存在')); return true; }
      if (current.status !== 'open') { sendJson(res, 409, fail('EXCEPTION_ALREADY_DECIDED', '待裁决项已处理')); return true; }
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      const decision = String(parsed.value.decision ?? '').toLowerCase();
      if (decision !== 'approve' && decision !== 'reject') {
        sendJson(res, 400, fail('DECISION_INVALID', 'decision 必须是 approve 或 reject'));
        return true;
      }
      if (typeof deps.facts?.decideException !== 'function') {
        sendJson(res, 503, fail('FACTS_UNAVAILABLE', '事实服务不可用'));
        return true;
      }
      const note = parsed.value.note === undefined ? undefined : String(parsed.value.note);
      const result = await deps.facts.decideException({ exceptionId: id, decision, actor: 'console', note });
      const exception = result?.exception ?? (typeof store.getException === 'function' ? store.getException(id) : null);
      if (!exception) { sendJson(res, 404, fail('EXCEPTION_NOT_FOUND', '待裁决项不存在')); return true; }
      if (result?.updated === false || exception.status === 'open') {
        sendJson(res, 409, fail('EXCEPTION_ALREADY_DECIDED', '待裁决项已处理'));
        return true;
      }
      try {
        store.appendAudit({
          event: 'exception.decision.console',
          toolName: 'bluebot_exception_decide',
          decision: exception.status,
          actor: 'console',
          source: 'frontend',
          details: { exceptionId: id, projectId: current.project_id, note: note ?? null },
        });
      } catch {}
      sendJson(res, 200, { ok: true, exception });
      return true;
    }
    return false;
  }

  async function todos(req, res, seg, url) {
    const store = requireStore();
    if (seg.length === 1 && req.method === 'GET') {
      const rows = store.listTodos({
        projectId: url.searchParams.get('projectId') ?? url.searchParams.get('project_id') ?? undefined,
        assigneeUserid: url.searchParams.get('assignee') ?? url.searchParams.get('assigneeUserid') ?? undefined,
        status: url.searchParams.get('status') ?? undefined,
      });
      sendJson(res, 200, { ok: true, todos: rows });
      return true;
    }
    if (seg.length === 1 && req.method === 'POST') {
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      const todo = store.createTodo(parsed.value);
      sendJson(res, 201, { ok: true, todo });
      return true;
    }
    if (seg.length === 2 && req.method === 'PATCH') {
      const id = Number(safeDecode(seg[1]));
      if (!Number.isInteger(id) || id <= 0) { sendJson(res, 400, fail('TODO_ID_INVALID', '待办 ID 非法')); return true; }
      const parsed = await readBody(req);
      if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return true; }
      if (!store.getTodo(id)) { sendJson(res, 404, fail('TODO_NOT_FOUND', '待办不存在')); return true; }
      const updates = { ...parsed.value };
      if (updates.done === true || updates.completed === true) updates.status = 'done';
      if (updates.done === false || updates.completed === false) updates.status = 'open';
      delete updates.done;
      delete updates.completed;
      sendJson(res, 200, { ok: true, todo: store.updateTodo(id, updates) });
      return true;
    }
    return false;
  }

  async function skills(req, res, seg, url) {
    if (seg.length === 1 && req.method === 'GET' && url.searchParams.has('name')) {
      // Compatibility for servers that strip the route prefix.
      const name = validateSkillName(url.searchParams.get('name'));
      const skillRoot = await rootSkills();
      const file = name ? path.join(skillRoot, name, 'SKILL.md') : null;
      if (!name || !file || !fs.existsSync(file) || !isPathWithinRoot(skillRoot, file)) { sendJson(res, 404, fail('SKILL_NOT_FOUND', 'Skill 不存在')); return true; }
      sendJson(res, 200, { ok: true, name, content: fs.readFileSync(file, 'utf8') });
      return true;
    }
    const root = await rootSkills();
    fs.mkdirSync(root, { recursive: true });
    if (seg.length === 1 && req.method === 'GET') {
      const list = [];
      for (const dirent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!dirent.isDirectory()) continue;
        const name = validateSkillName(dirent.name);
        if (!name) continue;
        const dir = path.join(root, name);
        const file = path.join(dir, 'SKILL.md');
        if (!isPathWithinRoot(root, dir) || !fs.existsSync(file)) continue;
        const stat = fs.statSync(file);
        list.push({ name, title: name, core: CORE_SKILLS.includes(name), size: stat.size, updatedAt: stat.mtime.toISOString() });
      }
      sendJson(res, 200, { ok: true, skills: list, coreNames: CORE_SKILLS });
      return true;
    }
    if (seg.length === 1 && req.method === 'POST') {
      const parsed = await readBody(req, MAX_TEXT_BODY);
      if (!parsed.ok) { sendJson(res, 400, fail(parsed.tooLarge ? 'BODY_TOO_LARGE' : 'INVALID_JSON', '请求体无效或过大')); return true; }
      const name = validateSkillName(parsed.value.name);
      if (!name || typeof parsed.value.content !== 'string') { sendJson(res, 400, fail('SKILL_INVALID', 'Skill 名称或内容非法')); return true; }
      const dir = path.join(root, name);
      const file = path.join(dir, 'SKILL.md');
      if (!isPathWithinRoot(root, dir)) { sendJson(res, 400, fail('PATH_TRAVERSAL', 'Skill 路径非法')); return true; }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, parsed.value.content, 'utf8');
      sendJson(res, 201, { ok: true, name, saved: true, hotReload: true });
      return true;
    }
    if (seg.length === 2) {
      const name = validateSkillName(safeDecode(seg[1]));
      if (!name) { sendJson(res, 400, fail('SKILL_NAME_INVALID', 'Skill 名称非法')); return true; }
      const dir = path.join(root, name);
      const file = path.join(dir, 'SKILL.md');
      if (!isPathWithinRoot(root, dir)) { sendJson(res, 400, fail('PATH_TRAVERSAL', 'Skill 路径非法')); return true; }
      if (req.method === 'GET') {
        if (!fs.existsSync(file)) { sendJson(res, 404, fail('SKILL_NOT_FOUND', 'Skill 不存在')); return true; }
        sendJson(res, 200, { ok: true, name, content: fs.readFileSync(file, 'utf8'), core: CORE_SKILLS.includes(name) });
        return true;
      }
      if (req.method === 'PUT') {
        const parsed = await readBody(req, MAX_TEXT_BODY);
        if (!parsed.ok) { sendJson(res, 400, fail(parsed.tooLarge ? 'BODY_TOO_LARGE' : 'INVALID_JSON', '请求体无效或过大')); return true; }
        if (typeof parsed.value.content !== 'string') { sendJson(res, 400, fail('CONTENT_REQUIRED', 'content 必须是字符串')); return true; }
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, parsed.value.content, 'utf8');
        sendJson(res, 200, { ok: true, name, saved: true, hotReload: true, savedAt: new Date().toISOString() });
        return true;
      }
    }
    return false;
  }

  async function approvals(req, res, seg) {
    const store = requireStore();
    const coordinator = deps.approvalCoordinator ?? deps.approvals;
    if (seg.length === 1 && req.method === 'GET') {
      // No pending queue exists in no-approval mode. Keep old rows only as
      // historical audit data for the console.
      const history = store.listApprovals().filter((row) => row.status !== 'pending');
      sendJson(res, 200, {
        ok: true,
        pending: [],
        history: history.map((row) => redact(row)),
      });
      return true;
    }
    if (seg.length === 3 && seg[2] === 'decide' && req.method === 'POST') {
      // No admin-approval mode: this compatibility endpoint never resolves
      // anything and does not create or update approval records.
      sendJson(res, 410, fail('APPROVAL_DISABLED', '管理员审批已关闭'));
      return true;
    }
    return false;
  }

  async function audit(req, res, url) {
    const store = requireStore();
    const offset = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Number.parseInt(url.searchParams.get('offset'), 10) || 0));
    const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get('limit'), 10) || 50));
    const { rows, total } = store.listAuditPage({
      event: url.searchParams.get('event'),
      sessionKey: url.searchParams.get('session'),
      level: url.searchParams.get('level')?.toUpperCase(),
      tool: url.searchParams.get('tool') || url.searchParams.get('toolName'),
      traceId: url.searchParams.get('trace'),
      limit, offset,
    });
    sendJson(res, 200, { ok: true, audit: rows.map((row) => redact(row)), total, offset, limit });
  }
  return async function handler(req, res) {
    try {
      // 允许局域网访问：不再限制 remoteAddress 必须回环；
      // Host 必须是本机回环或本机任一网卡地址，仍然阻断 DNS rebinding。
      const host = req.headers?.host;
      if (!isAllowedHost(host)) {
        sendJson(res, 403, fail('HOST_FORBIDDEN', '仅允许本机或本机网卡地址作为 Host'));
        return;
      }
      if (!isSameOrigin(req.headers?.origin, host)) {
        sendJson(res, 403, fail('ORIGIN_FORBIDDEN', '跨站请求已拒绝'));
        return;
      }
      const fetchSite = req.headers?.['sec-fetch-site'];
      if (fetchSite && !['same-origin', 'none'].includes(String(fetchSite).toLowerCase())) {
        sendJson(res, 403, fail('ORIGIN_FORBIDDEN', '跨站请求已拒绝'));
        return;
      }
      // Host/Origin 只阻断 DNS rebinding，不构成身份；必须由 DSH 的浏览器会话认证判定。
      const connection = typeof deps.ctx?.get === 'function' ? deps.ctx.get('connection') : null;
      if (!connection || typeof connection.requestRejection !== 'function') {
        sendJson(res, 503, fail('CONSOLE_AUTH_UNAVAILABLE', '控制台认证服务不可用'));
        return;
      }
      const rejection = connection.requestRejection(req);
      if (rejection) {
        sendJson(res, rejection, rejection === 401
          ? fail('CONSOLE_UNAUTHORIZED', '控制台会话未认证，请重新打开带 token 的控制台地址')
          : fail('CONSOLE_FORBIDDEN', '控制台请求来源不可信'));
        return;
      }
      const url = new URL(req.url || '/', 'http://' + host);
      const rawPath = url.pathname === ROUTE_PREFIX || url.pathname.startsWith(ROUTE_PREFIX + '/')
        ? url.pathname
        : ROUTE_PREFIX + (url.pathname.startsWith('/') ? url.pathname : '/' + url.pathname);
      const seg = [];
      for (const raw of rawPath.slice(ROUTE_PREFIX.length).split('/').filter(Boolean)) {
        const decoded = safeDecode(raw);
        if (decoded === null) { sendJson(res, 400, fail('PATH_INVALID', '路径参数非法')); return; }
        seg.push(decoded);
      }
      const method = String(req.method || 'GET').toUpperCase();
      if (seg.length === 1 && seg[0] === 'status' && method === 'GET') { sendJson(res, 200, await status()); return; }
      if (seg.length === 1 && seg[0] === 'models' && method === 'GET') {
        const patchFile = dshPatchPath || path.join((await config()).dshHome || path.join(process.cwd(), 'runtime', 'dsh-home'), 'profiles', 'web', 'cordis.patch.yml');
        let patch = [];
        try { patch = fs.existsSync(patchFile) ? parseSimpleYaml(fs.readFileSync(patchFile, 'utf8')) : []; } catch (error) { patch = []; deps.logger?.error?.({ event: 'models.patch_parse_failed', code: error?.code }); }
        sendJson(res, 200, { ok: true, ...publicModelCatalog(patch) });
        return;
      }
      if (seg.length === 1 && seg[0] === 'config' && method === 'GET') { sendJson(res, 200, { ok: true, config: publicConfig(await config()) }); return; }
      if (seg.length === 1 && seg[0] === 'config' && method === 'POST') {
        const parsed = await readBody(req);
        if (!parsed.ok) { sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象')); return; }
        const body = parsed.value;
        if (hasDanger(body)) { sendJson(res, 400, fail('DANGER_FULL_ACCESS_FORBIDDEN', '禁止使用 danger-full-access')); return; }
        const current = await config();
        const patch = {};
        if (body.botId !== undefined && String(body.botId).trim() !== String(current.botId ?? '').trim()) {
          patch.botId = String(body.botId).trim();
        }
        if (body.botSecret !== undefined && String(body.botSecret).trim()) patch.botSecret = String(body.botSecret).trim();
        if (body.allowedUsers !== undefined || body.whitelist !== undefined || body.whitelistUsers !== undefined) {
          patch.allowedUsers = parseUserList(body.allowedUsers ?? body.whitelist ?? body.whitelistUsers, 'allowedUsers');
        }
        if (body.adminUsers !== undefined || body.admins !== undefined) patch.adminUsers = parseUserList(body.adminUsers ?? body.admins, 'adminUsers');
        if (body.maxConcurrency !== undefined || body.concurrency !== undefined) patch.maxConcurrency = intValue(body.maxConcurrency ?? body.concurrency, 'maxConcurrency', 1, 64);
        if (body.permissionPreset !== undefined) {
          patch.permissionPreset = String(body.permissionPreset).trim();
          if (patch.permissionPreset.toLowerCase() === 'danger-full-access') {
            sendJson(res, 400, fail('DANGER_FULL_ACCESS_FORBIDDEN', '禁止使用 danger-full-access'));
            return;
          }
        }
        if (body.defaultModelProvider !== undefined) patch.defaultModelProvider = String(body.defaultModelProvider ?? '').trim();
        if (body.defaultModelId !== undefined) patch.defaultModelId = String(body.defaultModelId ?? '').trim();
        if (body.defaultReasoningEffort !== undefined) patch.defaultReasoningEffort = String(body.defaultReasoningEffort ?? '').trim();
        if (patch.adminUsers && patch.allowedUsers === undefined) patch.allowedUsers = [...new Set([...(current.allowedUsers || []), ...patch.adminUsers])];
        const botChanged = (patch.botId !== undefined && String(patch.botId).trim() !== String(current.botId ?? '').trim())
          || (patch.botSecret !== undefined && String(patch.botSecret).trim() !== String(current.botSecret ?? '').trim());
        const saved = await saveConfig(patch);
        if (botChanged && saved.botId && saved.botSecret) {
          const reconnectFn = deps.reconnect ?? deps.wecom?.reconnect;
          if (typeof reconnectFn === 'function') {
            try { await reconnectFn.call(deps.reconnect ? deps : deps.wecom); } catch {}
          }
        }
        sendJson(res, 200, { ok: true, config: publicConfig(saved) });
        return;
      }
      if (seg.length === 2 && seg[0] === 'wecom' && method === 'POST') {
        const action = seg[1];
        if (!['reconnect', 'disconnect'].includes(action)) { sendJson(res, 404, fail('NOT_FOUND', '接口不存在')); return; }
        const fn = action === 'reconnect' ? (deps.reconnect ?? deps.wecom?.reconnect) : (deps.disconnect ?? deps.wecom?.disconnect);
        if (typeof fn !== 'function') { sendJson(res, 503, fail('WECOM_CONTROL_UNAVAILABLE', '企微连接控制不可用')); return; }
        await fn.call(action === 'reconnect' ? (deps.reconnect ? deps : deps.wecom) : (deps.disconnect ? deps : deps.wecom));
        sendJson(res, 200, { ok: true, action, status: await status() });
        return;
      }
      if (seg.length === 1 && seg[0] === 'recent-chats' && method === 'GET') {
        let chats = typeof deps.getRecentChats === 'function' ? await deps.getRecentChats() : (deps.recentChats || []);
        if (!Array.isArray(chats)) chats = [];
        const byId = new Map();
        for (const group of (deps.store?.listGroupSessions?.() || [])) {
          byId.set(group.chat_id, {
            chat_id: group.chat_id,
            chatId: group.chat_id,
            chatName: group.chat_name || '',
            kind: 'group',
            projectId: group.project_id || null,
            projectName: group.project_name || '',
            last_seen_at: group.last_active_at || '',
          });
        }
        for (const chat of chats) {
          if (!chat || typeof chat !== 'object') continue;
          const id = String(chat.chat_id ?? chat.chatId ?? chat.id ?? '').trim();
          if (!id) continue;
          byId.set(id, {
            ...(byId.get(id) || {}),
            ...redact(chat),
            chat_id: id,
            chatId: id,
            lastMessage: chat.lastMessage === undefined ? '' : String(chat.lastMessage).slice(0, 80),
          });
        }
        sendJson(res, 200, { ok: true, chats: [...byId.values()] });
        return;
      }
      if (seg[0] === 'dm-sessions' && await dmSessions(req, res, seg)) return;
      if (seg[0] === 'users' && await users(req, res, seg)) return;
      if (seg[0] === 'group-sessions' && await groupSessions(req, res, seg)) return;
      if (seg[0] === 'projects' && await projects(req, res, seg, url)) return;
      if (seg[0] === 'exceptions' && await exceptions(req, res, seg)) return;
      if (seg[0] === 'todos' && await todos(req, res, seg, url)) return;
      if (seg[0] === 'skills' && await skills(req, res, seg, url)) return;
      if (seg[0] === 'approvals' && await approvals(req, res, seg)) return;
      if (seg.length === 1 && seg[0] === 'audit' && method === 'GET') { audit(req, res, url); return; }
      sendJson(res, 404, fail('NOT_FOUND', '接口不存在'));
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR';
      const clientError = error instanceof ConfigError || code.startsWith('PROJECT_') || error instanceof TypeError;
      try { deps.logger?.error?.({ event: 'http.request_failed', code, message: error?.message, stack: error?.stack }); } catch {}
      sendJson(res, clientError ? 400 : 500, fail(code, clientError ? error.message : '内部服务错误'));
    }
  };
}

export function registerBlueBotHttpRoutes(webServer, deps = {}) {
  if (!webServer || typeof webServer !== 'object') throw new TypeError('webServer 必须是对象');
  const handler = createBlueBotApiHandler(deps);
  if (typeof webServer.register === 'function') return webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler });
  if (typeof webServer.use === 'function') return webServer.use(ROUTE_PREFIX, handler);
  if (typeof webServer.addRoute === 'function') return webServer.addRoute(ROUTE_PREFIX, handler);
  throw new TypeError('webServer 不支持 register/use/addRoute');
}

export default { createBlueBotApiHandler, registerBlueBotHttpRoutes, ROUTE_PREFIX };

