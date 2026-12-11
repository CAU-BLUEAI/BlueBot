/**
 * dsh-bluebot - Cordis 宿主装配入口（host half）。
 *
 * 本文件只做装配，不放业务逻辑：
 *   config / logger / store / projects / ratelimit / approvals / quick-config 是仓库内
 *   已交付的离线核心模块，直接静态导入；
 *   wecom / tools / bridge / http 由并行任务产出，采用"存在性加载"：
 *   文件尚未落地时插件仍能正常挂载（降级并告警），落地后无需改本文件即可接入。
 *
 * 实际导出契约（已与 lib/wecom.js、bridge.js、tools.js、http.js 对齐）：
 *   wecom.js  ->  class WeComChannel(options)          connect() / disconnect()
 *   bridge.js ->  class BlueBotBridge(options)         需要 channel + agentHost + store + projects
 *   tools.js  ->  registerBlueBotTools(toolsService, deps) -> definitions
 *   http.js   ->  registerBlueBotHttpRoutes(webServer, deps) -> disposer
 *
 * 红线：不读写 ~/.dsh、不读取 .env、不硬编码密钥；日志只记事件名与计数。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ApprovalCoordinator } from './approvals.js';
import { DEFAULT_CONFIG, loadConfig, sanitizeConfigForDisplay } from './config.js';
import * as facts from './facts.js';
import { startHeartbeat } from './heartbeat.js';
import { createIntakeWorker } from './intake-worker.js';
import { createLogger } from './logger.js';
import { createPatrolController } from './patrol.js';
import * as projects from './projects.js';
import * as quickConfig from './quick-config.js';
import * as ratelimit from './ratelimit.js';
import { BlueBotStore } from './store.js';

export {
  ConfigError,
  DEFAULT_CONFIG,
  isPathInside,
  loadConfig,
  loadConfigFile,
  normalizeConfig,
  parseAdminUsers,
  parseUserList,
  parseWhitelist,
  sanitizeConfigForDisplay,
  validateAndNormalizeConfig,
  validateConfig,
} from './config.js';
export { StructuredLogger, createLogger, redactText, redactValue, summarizeMessage } from './logger.js';
export { BlueBotStore, Store, percentile } from './store.js';
export { DEFAULT_RATE_LIMITS, RateLimiter, SessionRateLimiter, createRateLimiter, isHighPriority, isLowPriority, priorityFor } from './ratelimit.js';
export {
  ProjectPathError,
  appendEntry,
  appendFeedback,
  appendLedgerEntry,
  appendMarkdownEntry,
  appendMaterial,
  appendProgress,
  archiveMaterial,
  assertPathWithinRoot,
  formatDateTag,
  formatTimestamp,
  initProject,
  initProjectDirectory,
  initializeProject,
  isPathWithinRoot,
  prependMarkdownEntry,
  readLedger,
  resolveProjectDir,
} from './projects.js';
export {
  ALLOWED_REASONING_EFFORTS,
  QuickConfigError,
  generateProviderPatch,
  generateProvidersPatch,
  generateProvidersYaml,
  mergeCredentialRefs,
  normalizeBaseURL,
  normalizeInputModalities,
  normalizeModels,
  normalizeReasoningEfforts,
  parseCapacityValue,
  parseCredentialRefs,
  parsePreset,
  parseQuickModelPreset,
  serializeCredentialRefs,
  updateCredentialRefs,
  updateCredentialsRefs,
  validatePreset,
  validateQuickConfig,
} from './quick-config.js';
export {
  ApprovalCoordinator,
  ApprovalManager,
  containsDestructiveDeleteCommand,
  isDeleteTool,
  isShellTool,
} from './approvals.js';

/** Package id；同时是 settings 面板 id 与浏览器半区的模块键。 */
export const name = 'dsh-bluebot';

/**
 * 不声明必需服务：webServer / tools / sessions / agents / approval 全部通过 ctx.inject
 * 可选挂载，任何一个缺席都只是少一块能力，插件本身不会崩。
 */
export const inject = [];

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = join(HERE, '..');
const PACKAGE_REPO_ROOT = join(HERE, '..', '..', '..');

function resolveRepoRoot() {
  const explicit = typeof process.env.BLUEBOT_REPO_ROOT === 'string' ? process.env.BLUEBOT_REPO_ROOT.trim() : '';
  if (explicit !== '') {
    if (!statSync(explicit, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('BLUEBOT_REPO_ROOT 必须指向一个已存在的工程目录');
    }
    return resolve(explicit);
  }
  const dshHome = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
  if (dshHome !== '') {
    const candidate = resolve(dshHome, '..', '..');
    if (existsSync(join(candidate, 'dsh-plugins')) || existsSync(join(candidate, 'profile'))) return candidate;
  }
  return PACKAGE_REPO_ROOT;
}
const REPO_ROOT = resolveRepoRoot();

/** 可选模块：文件名 + 约定导出名。 */
const OPTIONAL_MODULES = Object.freeze({
  wecom: { file: 'wecom.js', names: ['WeComChannel', 'createWeComChannel'] },
  bridge: { file: 'bridge.js', names: ['BlueBotBridge', 'createBlueBotBridge'] },
  tools: { file: 'tools.js', names: ['registerBlueBotTools'] },
  http: { file: 'http.js', names: ['registerBlueBotHttpRoutes'] },
});

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

let lastRuntime = null;

/** 最近一次装配出来的 runtime（供测试/排障读取，不参与 DSH 依赖注入）。 */
export function getRuntime() {
  return lastRuntime;
}

export function readPluginVersion() {
  try {
    const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : '';
  } catch {
    return '';
  }
}

export const version = readPluginVersion();

function isCliInspection(argv = process.argv) {
  return Array.isArray(argv) && argv.some((arg) => ['--help', '-h', '--dump-config', '--version', '-V'].includes(String(arg)));
}

function errorCode(error) {
  if (!error) return 'unknown';
  if (typeof error.code === 'string' && error.code !== '') return error.code;
  if (typeof error.name === 'string' && error.name !== '') return error.name;
  return 'unknown';
}

function parseDotEnvFile(file) {
  try {
    const out = {};
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
      out[key] = val;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 读取配置：BLUEBOT_CONFIG -> runtime\bluebot.config.json -> runtime\bluebot.json -> 默认值，并叠加 .env 企微/白名单配置。
 */
function resolveConfig() {
  const warnings = [];
  const candidates = [];
  const fromEnv = process.env.BLUEBOT_CONFIG ?? '';
  if (fromEnv !== '') candidates.push(fromEnv);
  candidates.push(join(REPO_ROOT, 'runtime', 'bluebot.config.json'));
  candidates.push(join(REPO_ROOT, 'runtime', 'bluebot.json'));

  const envValues = parseDotEnvFile(join(REPO_ROOT, '.env'));
  const envOverlay = {};
  if (envValues.WECOM_BOT_ID) envOverlay.botId = envValues.WECOM_BOT_ID;
  if (envValues.WECOM_BOT_SECRET) envOverlay.botSecret = envValues.WECOM_BOT_SECRET;
  if (envValues.WECOM_WS_URL) envOverlay.wsUrl = envValues.WECOM_WS_URL;
  const allowedStr = envValues.BLUEBOT_ALLOWED_USERIDS ?? envValues.BLUEBOT_ALLOWED_USERS;
  if (allowedStr !== undefined) envOverlay.allowedUsers = allowedStr;
  const adminStr = envValues.BLUEBOT_ADMIN_USERIDS ?? envValues.BLUEBOT_ADMINS;
  if (adminStr !== undefined) envOverlay.adminUsers = adminStr;
  const concStr = envValues.BLUEBOT_MAX_CONCURRENT_SESSIONS ?? envValues.BLUEBOT_MAX_CONCURRENCY;
  if (concStr !== undefined && concStr !== '') envOverlay.maxConcurrency = Number(concStr);
  if (envValues.BLUEBOT_DEFAULT_PERMISSION ?? envValues.BLUEBOT_PERMISSION_PRESET) {
    envOverlay.permissionPreset = envValues.BLUEBOT_DEFAULT_PERMISSION ?? envValues.BLUEBOT_PERMISSION_PRESET;
  }
  if (envValues.BLUEBOT_DEFAULT_MODEL_PROVIDER !== undefined) envOverlay.defaultModelProvider = envValues.BLUEBOT_DEFAULT_MODEL_PROVIDER;
  if (envValues.BLUEBOT_DEFAULT_MODEL_ID !== undefined) envOverlay.defaultModelId = envValues.BLUEBOT_DEFAULT_MODEL_ID;
  if (envValues.BLUEBOT_DEFAULT_REASONING_EFFORT !== undefined) envOverlay.defaultReasoningEffort = envValues.BLUEBOT_DEFAULT_REASONING_EFFORT;

  for (const [field, variable] of Object.entries({
    automationEnabled: 'BLUEBOT_AUTOMATION_ENABLED',
    turnBudgetMs: 'BLUEBOT_TURN_BUDGET_MS',
    turnIdleMs: 'BLUEBOT_TURN_IDLE_MS',
  })) {
    const value = process.env[variable] ?? envValues[variable];
    if (value !== undefined && value !== '') envOverlay[field] = value;
  }

  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      return { config: loadConfig({ ...envOverlay, ...parsed }, { baseDir: REPO_ROOT }), source: file, warnings };
    } catch (error) {
      warnings.push('配置文件不可用(' + errorCode(error) + ')');
    }
  }
  try {
    return { config: loadConfig(envOverlay, { baseDir: REPO_ROOT }), source: Object.keys(envOverlay).length ? '.env' : 'defaults', warnings };
  } catch (error) {
    warnings.push('默认配置不可用(' + errorCode(error) + ')');
    return { config: { ...DEFAULT_CONFIG }, source: 'fallback', warnings };
  }
}

function openStore(config, logger) {
  try {
    return new BlueBotStore(config.databasePath);
  } catch (error) {
    logger.error('store/open-failed', { code: errorCode(error) });
    return null;
  }
}

/** 从模块命名空间里按约定名取函数（含 default 对象 / default 函数兜底）。 */
function pickExport(namespace, names) {
  if (!namespace || typeof namespace !== 'object') return { name: '', value: undefined };
  for (const candidate of names) {
    const value = namespace[candidate];
    if (typeof value === 'function') return { name: candidate, value };
  }
  if (typeof namespace.default === 'function') return { name: 'default', value: namespace.default };
  const fallback = namespace.default;
  if (fallback && typeof fallback === 'object') {
    for (const candidate of names) {
      const value = fallback[candidate];
      if (typeof value === 'function') return { name: 'default.' + candidate, value };
    }
  }
  return { name: '', value: undefined };
}

async function loadOptionalModule(key) {
  const spec = OPTIONAL_MODULES[key];
  const file = join(HERE, spec.file);
  if (!existsSync(file)) return { present: false, namespace: null, error: null };
  try {
    const namespace = await import(pathToFileURL(file).href);
    return { present: true, namespace, error: null };
  } catch (error) {
    return { present: true, namespace: null, error };
  }
}

/** 有 start/connect/stop 之类生命周期的按类 new，其余按工厂调用。 */
function createFromExport(factory, deps) {
  // `class` 源码形态最可靠（桥接类不一定有 start/connect 方法）；
  // 老式构造函数再按原型上的生命周期方法兜底判定。
  let looksLikeClass = false;
  try {
    looksLikeClass = Function.prototype.toString.call(factory).trimStart().startsWith('class');
  } catch {
    looksLikeClass = false;
  }
  if (!looksLikeClass) {
    const prototype = factory.prototype;
    looksLikeClass = typeof prototype === 'object' && prototype !== null && prototype !== Object.prototype && (
      typeof prototype.start === 'function' ||
      typeof prototype.connect === 'function' ||
      typeof prototype.stop === 'function' ||
      typeof prototype.disconnect === 'function' ||
      typeof prototype.close === 'function'
    );
  }
  return looksLikeClass ? new factory(deps) : factory(deps);
}

async function createResource(factory, deps) {
  const created = createFromExport(factory, deps);
  return created && typeof created.then === 'function' ? await created : created;
}

async function startResource(instance) {
  if (!instance || typeof instance !== 'object') return '';
  for (const method of ['start', 'connect', 'open', 'listen']) {
    if (typeof instance[method] === 'function') {
      await instance[method]();
      return method;
    }
  }
  return '';
}

async function stopResource(instance) {
  if (!instance || typeof instance !== 'object') return '';
  for (const method of ['stop', 'disconnect', 'close', 'dispose']) {
    if (typeof instance[method] === 'function') {
      try {
        await instance[method]();
      } catch {
        // 单个资源关闭失败不阻断其余释放。
      }
      return method;
    }
  }
  return '';
}

/**
 * 把注册函数返回的 disposer（同步或 Promise）接到 Cordis effect 上。
 * 统一挂在插件主 ctx 上：ctx.inject 的回调作用域不保证带 effect。
 */
function mountDisposer(ctx, disposer, label) {
  const effect = typeof ctx.effect === 'function' ? (callback) => ctx.effect(callback, label) : null;
  if (!effect) return;
  if (typeof disposer === 'function') {
    effect(() => disposer);
    return;
  }
  if (disposer && typeof disposer.then === 'function') {
    effect(() => () => {
      void Promise.resolve(disposer).then((resolved) => {
        if (typeof resolved === 'function') resolved();
      });
    });
    return;
  }
  effect(() => () => {});
}

/**
 * 工具的 channel 依赖用惰性门面：装配时企微可能还没连上，
 * 调用时再取当时的真实实例，避免因连接顺序把 6 个工具整体拖掉。
 */
function createChannelFacade(state) {
  return new Proxy(Object.create(null), {
    get(_target, property) {
      const live = state.wecom;
      if (!live) {
        if (property === 'status') return 'unavailable';
        if (property === 'connected') return false;
        return undefined;
      }
      const value = live[property];
      return typeof value === 'function' ? value.bind(live) : value;
    },
    has(_target, property) {
      return Boolean(state.wecom) && property in state.wecom;
    },
  });
}

export async function apply(ctx) {
  const ctxLogger = ctx?.logger;
  const logger = createLogger({ base: { event: 'bluebot' }, file: join(REPO_ROOT, 'runtime', 'logs', 'bluebot.log') });

  const hostLog = (level, event, fields = {}) => {
    try {
      logger[level](event, fields);
    } catch {
      // 结构化日志不可用时继续运行。
    }
    if (level === 'error' || level === 'warn') {
      try {
        ctxLogger?.[level]?.('[bluebot] ' + event);
      } catch {
        // 宿主日志不可用即忽略。
      }
    }
  };

  const state = {
    disposed: false,
    store: null,
    wecom: null,
    bridge: null,
    patrol: null,
    heartbeat: null,
    intakeWorker: null,
    agents: null,
    schedule: null,
    scheduleScope: null,
    modules: {
      wecom: { present: false, loaded: false, exportName: '', started: '' },
      bridge: { present: false, loaded: false, exportName: '', started: '' },
      tools: { present: false, loaded: false, exportName: '', registered: false },
      http: { present: false, loaded: false, exportName: '', registered: false },
    },
    services: { webServer: false, tools: false, sessions: false, agents: false, approval: false, schedule: false },
  };

  try {
    const { config, source, warnings } = resolveConfig();
    for (const warning of warnings) hostLog('warn', 'config/warning', { detail: warning });

    const store = openStore(config, logger);
    state.store = store;

    const limiter = new ratelimit.SessionRateLimiter();
    // No-approval mode: no coordinator, card, queue, or record is created.
    // The HTTP compatibility endpoint remains read-only for historical audits.
    const coordinator = null;
    const channelFacade = createChannelFacade(state);

    const factsDeps = { store, projects, projectsRoot: config.projectsRoot, config, logger, now: () => new Date() };
    const factsApi = {
      registerSource: (input) => facts.registerSource(factsDeps, input),
      commitFacts: (input) => facts.commitFacts(factsDeps, input),
      decideException: (input) => facts.decideException(factsDeps, input),
      reviewSnapshot: (input) => facts.reviewSnapshot(factsDeps, input),
      saveReport: (input) => facts.saveReport(factsDeps, input),
      restoreOverview: (input) => facts.restoreOverview(factsDeps, input),
    };
    const ensurePatrolProjects = () => {
      if (!state.patrol || !store) return;
      for (const project of store.listProjects()) {
        if (!store.getActiveRules(project.project_id)) continue;
        state.patrol.ensureProject(project.project_id).catch((error) => hostLog('warn', 'patrol/ensure-failed', { code: errorCode(error) }));
      }
    };
    const attachPatrol = () => {
      if (state.patrol || !state.bridge || !state.agents || !state.schedule) return;
      try {
        const patrol = createPatrolController({
          bridge: state.bridge,
          store,
          ctx: state.scheduleScope,
          config,
          projects,
          logger,
          now: () => new Date(),
          agents: state.agents,
          schedule: state.schedule,
        });
        state.patrol = patrol;
        state.services.schedule = true;
        state.bridge.setPatrolController?.(patrol);
        ensurePatrolProjects();
        hostLog('info', 'patrol/attached', {});
      } catch (error) {
        hostLog('error', 'patrol/mount-failed', { code: errorCode(error), detail: String(error?.message ?? '').slice(0, 200) });
      }
    };

    const runtime = {
      name,
      version,
      pluginDir: PLUGIN_DIR,
      repoRoot: REPO_ROOT,
      config,
      configSummary: sanitizeConfigForDisplay(config),
      configSource: source,
      projectsRoot: config.projectsRoot,
      workspacesRoot: config.workspacesRoot,
      logger,
      store,
      projects,
      quickConfig,
      limiter,
      coordinator,
      wecom: null,
      channel: channelFacade,
      bridge: null,
      agentHost: null,
      workspaceRegistry: null,
      modules: state.modules,
      services: state.services,
      startedAt: new Date().toISOString(),
      log: (level, event, fields) => hostLog(level, event, fields),
    };

    // ── 可选模块加载 ──────────────────────────────────────────────────
    const loaded = {};
    for (const key of Object.keys(OPTIONAL_MODULES)) {
      const result = await loadOptionalModule(key);
      state.modules[key].present = result.present;
      if (!result.present) {
        hostLog('info', 'module/absent', { module: key, file: OPTIONAL_MODULES[key].file });
        continue;
      }
      if (result.error) {
        hostLog('error', 'module/import-failed', { module: key, code: errorCode(result.error) });
        continue;
      }
      loaded[key] = result.namespace;
      state.modules[key].loaded = true;
    }

    // ── 企微长连接（实例先装配；凭据缺失则不发起连接） ────────────────
    const wecomPick = pickExport(loaded.wecom, OPTIONAL_MODULES.wecom.names);
    if (wecomPick.value) {
      state.modules.wecom.exportName = wecomPick.name;
      try {
        const channel = await createResource(wecomPick.value, {
          ...runtime,
          config,
          logger,
          rateLimiter: limiter,
        });
        if (channel) {
          state.wecom = channel;
          runtime.wecom = channel;
          if (isCliInspection()) {
            hostLog('info', 'wecom/skipped-cli-inspection', {});
          } else if (!config.botId || !config.botSecret) {
            hostLog('warn', 'wecom/credentials-missing', {});
          } else {
            try {
              state.modules.wecom.started = await startResource(channel);
              hostLog('info', 'wecom/attached', { started: state.modules.wecom.started });
            } catch (error) {
              hostLog('error', 'wecom/connect-failed', { code: errorCode(error) });
            }
          }
        }
      } catch (error) {
        hostLog('error', 'wecom/create-failed', { code: errorCode(error) });
      }
    }

    // ── 会话桥接：channel + agents 就绪时挂载 ─────────────────────────
    const bridgePick = pickExport(loaded.bridge, OPTIONAL_MODULES.bridge.names);
    if (bridgePick.value) {
      state.modules.bridge.exportName = bridgePick.name;
      ctx.inject(['sessions', 'agents'], (scope) => {
        state.services.sessions = true;
        state.services.agents = true;
        if (!state.wecom) {
          hostLog('warn', 'bridge/skipped-no-channel', {});
          return;
        }
        try {
          const workspaceRegistry = scope.get?.('workspaceRegistry') ?? runtime.workspaceRegistry ?? null;
          const agentHost = {
            agents: scope.agents,
            sessions: scope.sessions,
            workspaces: workspaceRegistry,
            workspaceRegistry,
            ctx: scope,
          };
          runtime.agentHost = agentHost;
          const bridge = createFromExport(bridgePick.value, {
            ...runtime,
            ctx: scope,
            channel: state.wecom,
            agentHost,
            onWorkDeferred: () => state.intakeWorker?.wake(),
            approvalCoordinator: coordinator,
            store,
            projects,
            config,
            logger,
          });
          const attach = (resolved) => {
            if (!resolved) return;
            state.bridge = resolved;
            runtime.bridge = resolved;
            void state.intakeWorker?.close();
            const worker = createIntakeWorker(resolved, config, logger);
            state.intakeWorker = worker;
            void worker.wake();
            state.modules.bridge.started = 'constructor-wired';
            hostLog('info', 'bridge/attached', {});
            if (typeof ctx.effect === 'function') {
              ctx.effect(() => () => {
                void worker.close();
                void stopResource(resolved);
              }, 'bluebot: bridge');
            }
            state.agents = scope.agents;
            attachPatrol();
          };
          if (bridge && typeof bridge.then === 'function') {
            void bridge.then(attach).catch((error) => hostLog('error', 'bridge/create-failed', { code: errorCode(error) }));
          } else {
            attach(bridge);
          }
        } catch (error) {
          hostLog('error', 'bridge/mount-failed', { code: errorCode(error), detail: String(error?.message ?? '').slice(0, 200) });
        }
      });
    }

    // ── 12 个极薄原子工具 ────────────────────────────────────────────
    const toolsPick = pickExport(loaded.tools, OPTIONAL_MODULES.tools.names);
    if (toolsPick.value) {
      state.modules.tools.exportName = toolsPick.name;
      ctx.inject(['tools'], (scope) => {
        state.services.tools = true;
        try {
          const disposer = toolsPick.value(scope.tools ?? scope, {
            ...runtime,
            ctx: scope,
            channel: channelFacade,
            projectsRoot: config.projectsRoot,
            requireLiveTurn: true,
            getSessionActor: (sessionId) => state.bridge?.getSessionActor?.(sessionId) ?? null,
            getSessionTurn: (sessionId) => state.bridge?.getSessionTurn?.(sessionId) ?? null,
          });
          state.modules.tools.registered = true;
          mountDisposer(ctx, disposer, 'bluebot: tools');
          hostLog('info', 'tools/registered', {});
        } catch (error) {
          hostLog('error', 'tools/register-failed', { code: errorCode(error) });
        }
      });
    }

    // ── 仅回环的 /dsh-bluebot/api/* ──────────────────────────────────
    const httpPick = pickExport(loaded.http, OPTIONAL_MODULES.http.names);
    if (httpPick.value) {
      state.modules.http.exportName = httpPick.name;
      ctx.inject(['webServer'], (scope) => {
        state.services.webServer = true;
        try {
          const httpDeps = {
            ...runtime,
            ctx: scope,
            channel: channelFacade,
            wecom: state.wecom,
            approvalCoordinator: coordinator,
            facts: factsApi,
            factsDeps,
            ensurePatrol: async (projectId) => (state.patrol ? state.patrol.ensureProject(projectId) : { skipped: 'unavailable' }),
            envPath: join(REPO_ROOT, '.env'),
            presetPath: join(REPO_ROOT, 'profile', 'quick-model-preset.txt'),
            getStatus: () => state.wecom?.getStatus?.() ?? { connected: Boolean(state.wecom?.connected), status: state.wecom?.status ?? 'idle' },
            getRecentChats: () => state.bridge?.getActiveChats?.() ?? [],
            syncWorkspaces: () => state.bridge?.syncAllWorkspaces?.() ?? [],
            disposeSession: (sessionId, sessionKey) => state.bridge?.disposeSession?.(sessionId, sessionKey),
            updateApprovalCard: (id, value) => state.wecom?.updateApprovalCard?.(id, value) ?? state.wecom?.syncApprovalCard?.(id, value),
            saveConfig: async (_patch, next) => {
              // 原地合并：bridge/wecom 构造时持有的是同一个 config 对象，
              // 若替换引用，新保存的管理员/白名单要重启后才生效。
              Object.assign(runtime.config, next);
              runtime.configSummary = sanitizeConfigForDisplay(runtime.config);
              if (state.wecom) {
                state.wecom.config = state.wecom.config ?? {};
                Object.assign(state.wecom.config, next);
              }
              if (state.bridge?.config && typeof state.bridge.config === 'object') {
                Object.assign(state.bridge.config, next);
              }
              return runtime.config;
            },
            reconnect: async () => {
              if (!state.wecom) throw new Error('企微通道未加载');
              return state.wecom.reconnect(runtime.config);
            },
            disconnect: async () => {
              if (!state.wecom) throw new Error('企微通道未加载');
              return state.wecom.disconnect();
            },
          };
          const disposer = httpPick.value(scope.webServer, httpDeps, scope);
          state.modules.http.registered = true;
          mountDisposer(ctx, disposer, 'bluebot: http routes');
          hostLog('info', 'http/registered', { prefix: '/dsh-bluebot/api' });
        } catch (error) {
          hostLog('error', 'http/register-failed', { code: errorCode(error) });
        }
      });
    }

    // ── 工作区注册服务：同步项目独立工作区与公共工作区 ───────────────
    ctx.inject(['workspaceRegistry'], (wsScope) => {
      runtime.workspaceRegistry = wsScope.workspaceRegistry;
      if (runtime.agentHost) {
        runtime.agentHost.workspaces = wsScope.workspaceRegistry;
        runtime.agentHost.workspaceRegistry = wsScope.workspaceRegistry;
      }
      if (state.bridge?.syncAllWorkspaces) {
        void state.bridge.syncAllWorkspaces().catch((error) => hostLog('warn', 'workspaces/sync-failed', { code: errorCode(error) }));
      }
      hostLog('info', 'workspaces/attached', {});
    });

    // ── 审批服务存在性探测（不改 DSH 默认策略，只登记状态） ──────────
    ctx.inject(['approval'], () => {
      state.services.approval = true;
      hostLog('info', 'approval/available', {});
    });

    // ── 原生定时巡查与复盘：schedule 就绪且桥接已挂载时创建控制器 ────
    ctx.inject(['schedule'], (scheduleScope) => {
      state.schedule = scheduleScope.schedule;
      state.scheduleScope = scheduleScope;
      attachPatrol();
    });

    // ── 心跳：区分企微在线、模型可用与最近一轮结果 ───────────────────
    state.heartbeat = startHeartbeat({
      file: join(REPO_ROOT, 'runtime', 'heartbeat.json'),
      intervalMs: 30_000,
      probe: () => {
        void state.intakeWorker?.wake();
        return {
          wecom_connected: Boolean(state.wecom?.connected),
          model_ready: Boolean(runtime.config.defaultModelProvider && runtime.config.defaultModelId),
          last_turn_outcome: state.bridge?.getLastTurnOutcome?.()?.outcome ?? null,
          last_turn_at: state.bridge?.getLastTurnOutcome?.()?.at ?? null,
        };
      },
    });

    // ── 优雅关闭：企微长连接 + SQLite ────────────────────────────────
    const shutdown = async (reason) => {
      if (state.disposed) return;
      state.disposed = true;
      hostLog('info', 'lifecycle/shutdown', { reason });
      try { state.heartbeat?.stop?.(); } catch {}
      try { await state.patrol?.stop?.(); } catch {}
      state.patrol = null;
      const wecomMethod = await stopResource(state.wecom);
      const intakeStopped = state.intakeWorker?.close();
      const bridgeMethod = await stopResource(state.bridge);
      await intakeStopped;
      state.wecom = null;
      state.bridge = null;
      runtime.wecom = null;
      runtime.bridge = null;
      if (state.store && typeof state.store.close === 'function') {
        try {
          state.store.close();
        } catch (error) {
          hostLog('warn', 'store/close-failed', { code: errorCode(error) });
        }
      }
      state.store = null;
      runtime.store = null;
      hostLog('info', 'lifecycle/closed', { wecom: wecomMethod, bridge: bridgeMethod });
    };

    ctx.effect(() => () => shutdown('effect'), 'bluebot: lifecycle');
    if (typeof ctx.on === 'function') {
      try {
        ctx.on('dispose', () => {
          void shutdown('dispose');
        });
      } catch {
        // 该版本 Cordis 没有 dispose 事件时以 effect 兜底。
      }
    }

    lastRuntime = runtime;
    hostLog('info', 'plugin/ready', {
      store: state.store !== null,
      modules: Object.keys(OPTIONAL_MODULES).filter((key) => state.modules[key].loaded).join(',') || 'none',
      config: source === 'defaults' ? 'defaults' : 'file',
    });
  } catch (error) {
    // 装配失败只记录，不让整台 DSH 宿主挂掉。
    hostLog('error', 'plugin/apply-failed', { code: errorCode(error) });
  }
}

export default { name, inject, version, apply };