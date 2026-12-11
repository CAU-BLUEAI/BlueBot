/**
 * dsh-quick-config - Cordis 宿主半区。
 *
 * 只注册一条仅回环的 HTTP 前缀路由 `/dsh-quick-config/api`，
 * 把配置计算交给同目录的纯函数模块 quick-config.js。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  QuickConfigError,
  buildWritePlan,
  fetchModels,
  mergeCredentialsText,
  mergePatchText,
  parsePreset,
  readConfiguredState,
} from './quick-config.js';

/** Package id；同时是侧栏/设置面板 id。 */
export const name = 'dsh-quick-config';
/** 不声明必需服务：webServer 缺席时只是没有面板，插件本身不崩。 */
export const inject = [];

export const ROUTE_PREFIX = '/dsh-quick-config/api';
/** 快速配置的"请重启"退出码，由 scripts/start-bluebot.ps1 识别。 */
export const RESTART_EXIT_CODE = 42;
export const RESTART_DELAY_MS = 300;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.join(HERE, '..');
const PACKAGE_REPO_ROOT = path.join(HERE, '..', '..', '..');
const MAX_BODY = 64 * 1024;

function inferRepoRoot(env = process.env) {
  const explicit = typeof env?.BLUEBOT_REPO_ROOT === 'string' ? env.BLUEBOT_REPO_ROOT.trim() : '';
  if (explicit !== '' && fs.existsSync(explicit)) return explicit;
  const fromEnv = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  if (fromEnv !== '') {
    const candidate = path.resolve(fromEnv, '..', '..');
    if (fs.existsSync(path.join(candidate, 'quick-model-preset.txt')) || fs.existsSync(path.join(candidate, 'profile'))) {
      return candidate;
    }
  }
  return PACKAGE_REPO_ROOT;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function harden(file) {
  try { fs.chmodSync(file, 0o600); } catch { /* Windows/受限文件系统上尽力而为 */ }
}

/** DSH_HOME 与两份官方配置文件位置。 */
export function resolvePaths(env = process.env) {
  const fromEnv = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  const repoRoot = inferRepoRoot(env);
  const dshHome = fromEnv !== '' ? fromEnv : path.join(repoRoot, 'runtime', 'dsh-home');
  return {
    dshHome,
    patchFile: path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml'),
    credentialsFile: path.join(dshHome, '.credentials.yaml'),
  };
}

/** 预设文件：优先项目根 quick-model-preset.txt，回退 profile/quick-model-preset.txt。 */
export function resolvePresetPath(repoRoot = inferRepoRoot()) {
  const primary = path.join(repoRoot, 'quick-model-preset.txt');
  if (fs.existsSync(primary)) return primary;
  const fallback = path.join(repoRoot, 'profile', 'quick-model-preset.txt');
  if (fs.existsSync(fallback)) return fallback;
  return '';
}

function describePreset(file, repoRoot = inferRepoRoot()) {
  if (!file) return { exists: false, source: '', path: '' };
  const fallback = path.join(repoRoot, 'profile', 'quick-model-preset.txt');
  return {
    exists: true,
    source: path.resolve(file) === path.resolve(fallback) ? 'profile/quick-model-preset.txt' : 'quick-model-preset.txt',
    path: file,
  };
}

/** GET /status 的响应体（不含任何密钥）。 */
export function buildStatus(options = {}) {
  const repoRoot = options.repoRoot || inferRepoRoot(options.env);
  const files = resolvePaths(options.env);
  const preset = describePreset(resolvePresetPath(repoRoot), repoRoot);
  const state = readConfiguredState(readText(files.patchFile), readText(files.credentialsFile));
  return {
    ok: true,
    dshHome: files.dshHome,
    patchFile: files.patchFile,
    presetExists: preset.exists,
    presetSource: preset.source,
    presetPath: preset.path,
    providers: state.providers,
    defaultModel: state.defaultModel,
    keyConfigured: state.keyConfigured,
    claudeKeyConfigured: state.claudeKeyConfigured,
  };
}

function summarizeProviders(providers) {
  return providers.map((entry) => ({
    id: entry.provider.id,
    displayName: entry.provider.displayName,
    api: entry.provider.api,
    baseURL: entry.provider.baseURL,
    apiKeyEnv: entry.provider.apiKeyEnv,
    models: entry.models.map((model) => ({
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow ?? null,
      maxTokens: model.maxTokens ?? null,
      input: model.input,
    })),
  }));
}

/**
 * 核心动作：拉模型 → 生成两份配置文本 → （非 dryRun）落盘。
 * 返回值里只有模型元数据，绝不包含 Key。
 */
export async function applyQuickConfig(body = {}, options = {}) {
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  if (!apiKey) throw new QuickConfigError('请填写 API Key', 'QUICK_CONFIG_API_KEY_REQUIRED');
  const claudeApiKey = typeof body.claudeApiKey === 'string' ? body.claudeApiKey.trim() : '';
  const dryRun = body.dryRun === true || body.dryRun === 'true';

  const repoRoot = options.repoRoot || inferRepoRoot(options.env);
  const files = resolvePaths(options.env);
  const presetFile = resolvePresetPath(repoRoot);
  if (!presetFile) throw new QuickConfigError('找不到 quick-model-preset.txt', 'QUICK_CONFIG_PRESET_MISSING');
  const preset = parsePreset(readText(presetFile), { username: options.username });

  const openaiProvider = preset.providers.find((provider) => provider.api !== 'anthropic-messages');
  if (!openaiProvider) throw new QuickConfigError('预设缺少 OpenAI 兼容 provider', 'QUICK_CONFIG_PROVIDER_REQUIRED');
  const openaiModels = await fetchModels({
    baseURL: openaiProvider.baseURL,
    apiKey,
    api: openaiProvider.api,
    fetchImpl: options.fetchImpl,
  });

  const claudeProvider = preset.providers.find((provider) => provider.api === 'anthropic-messages') ?? null;
  const enableClaude = Boolean(claudeApiKey && claudeProvider);
  const claudeModels = enableClaude
    ? await fetchModels({ baseURL: claudeProvider.baseURL, apiKey: claudeApiKey, api: claudeProvider.api, fetchImpl: options.fetchImpl })
    : [];

  const patchText = readText(files.patchFile);
  const credentialsText = readText(files.credentialsFile);
  const current = readConfiguredState(patchText, credentialsText);

  const plan = buildWritePlan({
    preset,
    openaiModels,
    claudeModels,
    enableClaude,
    existingDefault: current.defaultModel,
  });
  const nextPatch = mergePatchText(patchText, plan);

  const refs = { DSH_QUICK_API_KEY: apiKey };
  if (claudeApiKey) refs.DSH_CLAUDE_API_KEY = claudeApiKey;
  const nextCredentials = mergeCredentialsText(credentialsText, refs);

  if (!dryRun) {
    writeAtomic(files.patchFile, nextPatch);
    writeAtomic(files.credentialsFile, nextCredentials);
    harden(files.credentialsFile);
  }

  return {
    ok: true,
    dryRun,
    dshHome: files.dshHome,
    presetSource: describePreset(presetFile, options.repoRoot).source,
    providers: summarizeProviders(plan.providers),
    defaultModel: plan.defaultModel,
    written: { patch: !dryRun, credentials: !dryRun },
  };
}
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
  return value === '127.0.0.1' || value === '::1';
}

export function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  const value = host.trim().toLowerCase();
  return /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(value) || /^\[::1\](?::\d{1,5})?$/.test(value);
}

function isSameOrigin(origin, host) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return ['http:', 'https:'].includes(parsed.protocol)
      && parsed.host.toLowerCase() === String(host).toLowerCase()
      && isLoopbackHost(parsed.host);
  } catch {
    return false;
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
      else tooLarge = true;
    });
    req.on('end', () => {
      if (tooLarge) return resolve({ ok: false });
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({ ok: true, value: {} });
      try {
        const value = JSON.parse(raw);
        return resolve(value && typeof value === 'object' && !Array.isArray(value) ? { ok: true, value } : { ok: false });
      } catch {
        return resolve({ ok: false });
      }
    });
    req.on('error', () => resolve({ ok: false }));
  });
}

/** 响应 200 之后再退出，确保浏览器能收到"正在重启"。 */
export function scheduleRestart(options = {}) {
  const delay = Number.isFinite(options.delayMs) ? options.delayMs : RESTART_DELAY_MS;
  const exit = typeof options.exit === 'function' ? options.exit : (code) => process.exit(code);
  const timer = setTimeout(() => exit(RESTART_EXIT_CODE), Math.max(0, delay));
  return () => clearTimeout(timer);
}

/** 构造 webServer 前缀处理器；dryRun 与 exit 便于测试注入。 */
export function createHandler(options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl;
  const repoRoot = options.repoRoot;
  const username = options.username;
  return async function handler(req, res) {
    try {
      if (!isLoopbackAddress(req.socket?.remoteAddress)) {
        sendJson(res, 403, fail('LOOPBACK_ONLY', '仅允许本机回环访问'));
        return;
      }
      const host = req.headers?.host;
      if (!isLoopbackHost(host)) {
        sendJson(res, 403, fail('HOST_FORBIDDEN', '仅允许回环 Host'));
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

      const url = new URL(req.url || '/', 'http://' + host);
      const rawPath = url.pathname.startsWith(ROUTE_PREFIX) ? url.pathname : ROUTE_PREFIX + (url.pathname.startsWith('/') ? url.pathname : '/' + url.pathname);
      const segments = rawPath.slice(ROUTE_PREFIX.length).split('/').filter(Boolean);
      const method = String(req.method || 'GET').toUpperCase();

      if (segments.length === 1 && segments[0] === 'status' && method === 'GET') {
        sendJson(res, 200, buildStatus({ env }));
        return;
      }

      if (segments.length === 1 && segments[0] === 'apply' && method === 'POST') {
        const parsed = await readBody(req);
        if (!parsed.ok) {
          sendJson(res, 400, fail('INVALID_JSON', '请求体必须是 JSON 对象'));
          return;
        }
        const result = await applyQuickConfig(parsed.value, { env, fetchImpl, repoRoot, username });
        const wantsRestart = parsed.value.restart === true && result.dryRun === false;
        sendJson(res, 200, { ...result, restarting: wantsRestart });
        if (wantsRestart) scheduleRestart({ delayMs: options.restartDelayMs, exit: options.exit });
        return;
      }

      if (segments.length === 1 && segments[0] === 'restart' && method === 'POST') {
        sendJson(res, 200, { ok: true, restarting: true, exitCode: RESTART_EXIT_CODE });
        scheduleRestart({ delayMs: options.restartDelayMs, exit: options.exit });
        return;
      }

      sendJson(res, 404, fail('NOT_FOUND', '接口不存在'));
    } catch (error) {
      const code = error instanceof QuickConfigError ? error.code : 'QUICK_CONFIG_FAILED';
      // 面向前端的错误只给中文短句，不回显 Key 与本机路径以外的细节。
      const details = error instanceof QuickConfigError ? error.details : undefined;
      sendJson(res, 400, fail(code, error?.message ?? '快速配置失败', details));
    }
  };
}

export async function apply(ctx) {
  ctx.inject(['webServer'], (scope) => {
    const disposer = scope.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: createHandler(),
    });
    ctx.effect(() => disposer, 'quick-config: web-server');
  });
}

export default { name, inject, apply };