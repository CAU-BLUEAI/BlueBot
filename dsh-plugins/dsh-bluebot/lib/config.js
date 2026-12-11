import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class ConfigError extends Error {
  constructor(message, code = 'CONFIG_INVALID', details = undefined) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const DEFAULT_CONFIG = Object.freeze({
  host: '127.0.0.1',
  port: 3090,
  dshHome: './runtime/dsh-home',
  workspacesRoot: './runtime/workspaces',
  projectsRoot: './runtime/projects',
  databasePath: './runtime/bluebot.db',
  logDir: './runtime/logs',
  maxConcurrency: 4,
  permissionPreset: 'workspace-write',
  outboundSendEnabled: false,
  automationEnabled: true,
  allowedUsers: [],
  adminUsers: [],
  botId: '',
  botSecret: '',
  modelApiKey: '',
  defaultModelProvider: '',
  defaultModelId: '',
  defaultReasoningEffort: '',
});

const SECRET_KEY_RE = /(?:secret|password|token|credential|api[_-]?key|modelapi[_-]?key)/i;
const SAFE_SECRET_KEY_SUFFIX_RE = /(?:env|ref|configured)$/i;
const MAX_CONCURRENCY_LIMIT = 64;


function pathForCompare(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function canonicalizeAllowMissing(value) {
  let current = path.resolve(value);
  const suffix = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return path.resolve(real, ...suffix.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT') return path.resolve(value);
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(value);
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

export function isPathInside(root, candidate, { allowEqual = true } = {}) {
  if (typeof root !== 'string' || typeof candidate !== 'string') return false;
  const rootResolved = pathForCompare(canonicalizeAllowMissing(root));
  const candidateResolved = pathForCompare(canonicalizeAllowMissing(candidate));
  if (rootResolved === candidateResolved) return allowEqual;
  const relative = path.relative(rootResolved, candidateResolved);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

function expandConfiguredPath(value, baseDir, env) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError('配置路径不能为空', 'CONFIG_PATH_EMPTY');
  }
  let expanded = value.trim();
  if (expanded === '~') expanded = os.homedir();
  if (expanded.startsWith(`~${path.sep}`) || expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    expanded = path.join(os.homedir(), expanded.slice(2));
  }
  expanded = expanded.replace(/%([^%]+)%/g, (match, name) => {
    const replacement = env?.[name] ?? (["USERPROFILE", "HOME"].includes(name) ? os.homedir() : undefined);
    return replacement === undefined ? match : String(replacement);
  });
  return path.resolve(baseDir, expanded);
}

function isLocalHostValue(value) {
  const host = String(value ?? '').trim().toLowerCase();
  if (['127.0.0.1', 'localhost', '::1'].includes(host)) return true;
  try {
    return Object.values(os.networkInterfaces()).some((entries) => (entries ?? []).some((entry) => {
      if (!entry?.address) return false;
      const address = entry.address.startsWith('::ffff:') ? entry.address.slice(7) : entry.address;
      return address.toLowerCase() === host;
    }));
  } catch {
    return false;
  }
}

function pathValue(input, names, fallback) {
  for (const name of names) {
    if (input && input[name] !== undefined && input[name] !== null && String(input[name]).trim() !== '') {
      return input[name];
    }
  }
  return fallback;
}

export function parseUserList(value, fieldName = 'users') {
  if (value === undefined || value === null || value === '') return [];
  const raw = Array.isArray(value) ? value : String(value).split(/[,;，；\s]+/u);
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (item === undefined || item === null) continue;
    const normalized = String(item).trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  if (!Array.isArray(value) && out.length === 0 && String(value).trim() !== '') {
    throw new ConfigError(`${fieldName} 解析失败`, 'CONFIG_USER_LIST_INVALID');
  }
  return out;
}

function parseInteger(value, fieldName, { min, max }) {
  const number = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new ConfigError(`${fieldName} 必须是 ${min}-${max} 的整数`, 'CONFIG_NUMBER_RANGE', { field: fieldName, min, max });
  }
  return number;
}

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  throw new ConfigError(`布尔配置值无效: ${value}`, 'CONFIG_BOOLEAN_INVALID');
}

function findDangerousPreset(value, pathParts = [], seen = new WeakSet()) {
  if (typeof value === 'string') {
    if (value.trim().toLowerCase() === 'danger-full-access') {
      return pathParts.join('.') || 'value';
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  if (seen.has(value)) return null;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    const found = findDangerousPreset(child, [...pathParts, key], seen);
    if (found) return found;
  }
  return null;
}

function mergeEnvironment(input, env) {
  const environment = env ?? {};
  const nestedWecom = input.wecom && typeof input.wecom === 'object' ? input.wecom : {};
  const nestedModel = input.model && typeof input.model === 'object' ? input.model : {};
  return {
    ...input,
    host: input.host ?? environment.BLUEBOT_HOST,
    port: input.port ?? environment.BLUEBOT_PORT,
    dshHome: input.dshHome ?? input.DSH_HOME ?? environment.BLUEBOT_DSH_HOME ?? environment.DSH_HOME,
    workspacesRoot: input.workspacesRoot ?? environment.BLUEBOT_WORKSPACES_ROOT,
    projectsRoot: input.projectsRoot ?? environment.BLUEBOT_PROJECTS_ROOT,
    databasePath: input.databasePath ?? environment.BLUEBOT_DB_PATH,
    logDir: input.logDir ?? environment.BLUEBOT_LOG_DIR,
    maxConcurrency: input.maxConcurrency ?? input.globalConcurrency ?? input.concurrency?.max ?? environment.BLUEBOT_MAX_CONCURRENCY,
    permissionPreset: input.permissionPreset ?? input.permissions?.preset ?? input.permission?.preset ?? environment.BLUEBOT_PERMISSION_PRESET,
    automationEnabled: input.automationEnabled ?? environment.BLUEBOT_AUTOMATION_ENABLED,
    turnBudgetMs: input.turnBudgetMs ?? environment.BLUEBOT_TURN_BUDGET_MS,
    turnIdleMs: input.turnIdleMs ?? environment.BLUEBOT_TURN_IDLE_MS,
    outboundSendEnabled: input.outboundSendEnabled ?? environment.BLUEBOT_OUTBOUND_SEND,
    allowedUsers: input.allowedUsers ?? input.whitelist ?? input.whitelistUsers ?? environment.BLUEBOT_ALLOWED_USERS,
    adminUsers: input.adminUsers ?? input.admins ?? input.adminUsers ?? environment.BLUEBOT_ADMINS,
    botId: input.botId ?? input.wecomBotId ?? input.WECOM_BOT_ID ?? nestedWecom.botId ?? nestedWecom.bot_id ?? environment.WECOM_BOT_ID,
    botSecret: input.botSecret ?? input.wecomBotSecret ?? input.WECOM_BOT_SECRET ?? nestedWecom.botSecret ?? nestedWecom.bot_secret ?? environment.WECOM_BOT_SECRET,
    modelApiKey: input.modelApiKey ?? input.apiKey ?? nestedModel.apiKey ?? environment.DSH_MODEL_API_KEY,
    defaultModelProvider: input.defaultModelProvider ?? environment.BLUEBOT_DEFAULT_MODEL_PROVIDER ?? '',
    defaultModelId: input.defaultModelId ?? environment.BLUEBOT_DEFAULT_MODEL_ID ?? '',
    defaultReasoningEffort: input.defaultReasoningEffort ?? environment.BLUEBOT_DEFAULT_REASONING_EFFORT ?? '',
    model: {
      ...nestedModel,
      provider: input.modelProvider ?? nestedModel.provider,
      baseURL: input.modelBaseURL ?? nestedModel.baseURL,
      model: input.modelName ?? nestedModel.model,
    },
  };
}

export function normalizeConfig(input = {}, options = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ConfigError('配置必须是对象', 'CONFIG_OBJECT_REQUIRED');
  }
  const env = options.env ?? {};
  const baseDir = path.resolve(options.baseDir ?? input.baseDir ?? process.cwd());
  const dangerousPath = findDangerousPreset(input);
  if (dangerousPath) {
    throw new ConfigError('禁止使用 danger-full-access', 'DANGER_FULL_ACCESS_FORBIDDEN', { path: dangerousPath });
  }

  const merged = mergeEnvironment(input, env);
  const host = String(merged.host ?? DEFAULT_CONFIG.host).trim();
  if (!isLocalHostValue(host)) {
    throw new ConfigError('BlueBot 仅允许本机回环或本机网卡地址', 'CONFIG_HOST_NOT_LOCAL', { host });
  }
  const port = parseInteger(merged.port ?? DEFAULT_CONFIG.port, 'port', { min: 1, max: 65535 });
  const maxConcurrency = parseInteger(
    merged.maxConcurrency ?? DEFAULT_CONFIG.maxConcurrency,
    'maxConcurrency',
    { min: 1, max: MAX_CONCURRENCY_LIMIT },
  );
  const permissionPreset = String(merged.permissionPreset ?? DEFAULT_CONFIG.permissionPreset).trim();
  if (!permissionPreset || permissionPreset.toLowerCase() === 'danger-full-access') {
    throw new ConfigError('默认权限预设不能是 danger-full-access', 'DANGER_FULL_ACCESS_FORBIDDEN');
  }

  const legacyDshRoot = path.resolve(options.legacyDshRoot ?? input.legacyDshRoot ?? path.join(os.homedir(), '.dsh'));
  const configuredPaths = {
    dshHome: expandConfiguredPath(pathValue(merged, ['dshHome'], DEFAULT_CONFIG.dshHome), baseDir, env),
    workspacesRoot: expandConfiguredPath(pathValue(merged, ['workspacesRoot'], DEFAULT_CONFIG.workspacesRoot), baseDir, env),
    projectsRoot: expandConfiguredPath(pathValue(merged, ['projectsRoot'], DEFAULT_CONFIG.projectsRoot), baseDir, env),
    databasePath: expandConfiguredPath(pathValue(merged, ['databasePath'], DEFAULT_CONFIG.databasePath), baseDir, env),
    logDir: expandConfiguredPath(pathValue(merged, ['logDir'], DEFAULT_CONFIG.logDir), baseDir, env),
  };
  for (const [field, configuredPath] of Object.entries(configuredPaths)) {
    if (isPathInside(legacyDshRoot, configuredPath, { allowEqual: true })) {
      throw new ConfigError(`配置路径 ${field} 不得指向 ~/.dsh`, 'CONFIG_LEGACY_DSH_PATH_FORBIDDEN', { field });
    }
  }

  const adminUsers = parseUserList(merged.adminUsers, 'adminUsers');
  const allowedUsers = parseUserList(merged.allowedUsers, 'allowedUsers');
  for (const admin of adminUsers) {
    if (!allowedUsers.includes(admin)) allowedUsers.push(admin);
  }

  const model = merged.model && typeof merged.model === 'object' ? { ...merged.model } : {};
  if (model.apiKey !== undefined) delete model.apiKey;
  const modelApiKey = merged.modelApiKey === undefined || merged.modelApiKey === null ? '' : String(merged.modelApiKey);

  return {
    host,
    port,
    dshHome: configuredPaths.dshHome,
    workspacesRoot: configuredPaths.workspacesRoot,
    projectsRoot: configuredPaths.projectsRoot,
    databasePath: configuredPaths.databasePath,
    logDir: configuredPaths.logDir,
    maxConcurrency,
    permissionPreset,
    automationEnabled: parseBoolean(merged.automationEnabled, DEFAULT_CONFIG.automationEnabled),
    turnBudgetMs: merged.turnBudgetMs == null ? undefined : parseInteger(merged.turnBudgetMs, 'turnBudgetMs', { min: 1, max: 540_000 }),
    turnIdleMs: merged.turnIdleMs == null ? undefined : parseInteger(merged.turnIdleMs, 'turnIdleMs', { min: 1, max: 540_000 }),
    outboundSendEnabled: parseBoolean(merged.outboundSendEnabled, DEFAULT_CONFIG.outboundSendEnabled),
    allowedUsers,
    adminUsers,
    botId: merged.botId === undefined || merged.botId === null ? '' : String(merged.botId),
    botSecret: merged.botSecret === undefined || merged.botSecret === null ? '' : String(merged.botSecret),
    modelApiKey,
    defaultModelProvider: merged.defaultModelProvider === undefined || merged.defaultModelProvider === null ? '' : String(merged.defaultModelProvider).trim(),
    defaultModelId: merged.defaultModelId === undefined || merged.defaultModelId === null ? '' : String(merged.defaultModelId).trim(),
    defaultReasoningEffort: merged.defaultReasoningEffort === undefined || merged.defaultReasoningEffort === null ? '' : String(merged.defaultReasoningEffort).trim(),
    model,
  };
}

export function validateConfig(config = {}, options = {}) {
  return normalizeConfig(config, options);
}

export function loadConfig(input = {}, options = {}) {
  const env = options.env ?? process.env;
  return normalizeConfig(input, { ...options, env });
}

export function loadConfigFile(filePath, options = {}) {
  const absolute = path.resolve(filePath);
  if (path.basename(absolute).toLowerCase() === '.env') {
    throw new ConfigError('不允许读取 .env 文件', 'CONFIG_ENV_FILE_FORBIDDEN');
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  } catch (error) {
    throw new ConfigError('配置文件读取或解析失败', 'CONFIG_FILE_INVALID', { cause: error?.code ?? error?.name });
  }
  return loadConfig(parsed, { ...options, baseDir: options.baseDir ?? path.dirname(absolute) });
}

function isSensitiveKey(key) {
  if (typeof key !== 'string') return false;
  if (!SECRET_KEY_RE.test(key)) return false;
  return !SAFE_SECRET_KEY_SUFFIX_RE.test(key);
}

function collectSecrets(value, key = '', seen = new WeakSet(), result = []) {
  if (value === null || value === undefined) return result;
  if (typeof value === 'string') {
    if (key && isSensitiveKey(key) && value) result.push(value);
    return result;
  }
  if (typeof value !== 'object') return result;
  if (seen.has(value)) return result;
  seen.add(value);
  for (const [childKey, child] of Object.entries(value)) collectSecrets(child, childKey, seen, result);
  return result;
}

function hasSensitiveSubkey(value, regex, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (regex.test(key) && isSensitiveKey(key) && child !== undefined && child !== null && String(child) !== '') return true;
    if (hasSensitiveSubkey(child, regex, seen)) return true;
  }
  return false;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cloneForDisplay(value, secrets, key = '', seen = new WeakMap()) {
  if (value === null || value === undefined) return value;
  if (key && isSensitiveKey(key)) return undefined;
  if (typeof value === 'string') {
    let redacted = value;
    for (const secret of secrets) {
      if (secret) redacted = redacted.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]');
    }
    return redacted;
  }
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  if (value instanceof Date) return value.toISOString();
  const output = Array.isArray(value) ? [] : {};
  seen.set(value, output);
  for (const [childKey, child] of Object.entries(value)) {
    const cloned = cloneForDisplay(child, secrets, childKey, seen);
    if (cloned !== undefined) {
      if (Array.isArray(output)) output.push(cloned);
      else output[childKey] = cloned;
    }
  }
  return output;
}

export function sanitizeConfigForDisplay(cfg = {}) {
  const source = cfg && typeof cfg === 'object' ? cfg : {};
  const secrets = [...new Set(collectSecrets(source))];
  const safe = cloneForDisplay(source, secrets) ?? {};
  const botSecretConfigured = hasSensitiveSubkey(source, /(?:bot.?secret|wecom_bot_secret)/i);
  const modelApiKeyConfigured = hasSensitiveSubkey(source, /(?:api.?key|model.?api.?key)/i);
  safe.botSecretConfigured = botSecretConfigured;
  safe.modelApiKeyConfigured = modelApiKeyConfigured;
  if (safe.wecom && typeof safe.wecom === 'object') {
    safe.wecom.botSecretConfigured = botSecretConfigured;
  }
  if (safe.model && typeof safe.model === 'object') {
    safe.model.apiKeyConfigured = modelApiKeyConfigured;
  }
  return safe;
}
export const parseWhitelist = (value) => parseUserList(value, 'whitelist');
export const parseAdminUsers = (value) => parseUserList(value, 'adminUsers');
export const validateAndNormalizeConfig = validateConfig;
