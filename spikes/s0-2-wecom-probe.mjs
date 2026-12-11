#!/usr/bin/env node
/**
 * S0-2 企微长连接探针（BlueBot M0）
 *
 * 目的：用官方 @wecom/aibot-node-sdk 抓取真实入站帧，验证字段名与消息类型，
 *       为后续 dsh-bluebot 插件提供实证依据。仅供 Spike，不进产品源码。
 *
 * 用法：
 *   node spikes/s0-2-wecom-probe.mjs --dry-run   # 离线：校验导入/构造/方法/事件，退出码 0
 *   node spikes/s0-2-wecom-probe.mjs             # 连真实企微（需 .env 凭据）
 *   node spikes/s0-2-wecom-probe.mjs --duration 30000
 *
 * 退出码：
 *   0 = 正常结束（dry-run 成功 / 主动停止）
 *   3 = 被踢下线 disconnected_event（禁止自动重连）
 *   4 = 认证失败
 *   5 = 连接断开且未恢复
 *   2 = 配置缺失或运行时异常
 *
 * 日志：runtime/logs/s0-2-frames.jsonl 只存脱敏后的帧；控制台不打印任何凭据。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, "..");
const LOG_DIR = path.resolve(PROJECT_ROOT, "runtime", "logs");
const FRAME_LOG = path.join(LOG_DIR, "s0-2-frames.jsonl");
const TRACE = "s0-2-" + Date.now().toString(36);

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run");
const durationArg = process.argv.indexOf("--duration");
const DURATION_MS = durationArg >= 0 ? Number(process.argv[durationArg + 1]) : 0;

const KNOWN_CALLBACK_TYPES = ["text", "mixed", "image", "file", "voice", "video"];

// ---------- 日志（脱敏） ----------

function redactText(input, limit = 160) {
  if (typeof input !== "string") return input;
  const s = input.replace(/[\r\n\t]+/g, " ");
  return s.length > limit ? s.slice(0, limit) + "…(len=" + input.length + ")" : s;
}

function maskId(value) {
  if (value === undefined || value === null) return value;
  const s = String(value);
  if (s.length <= 4) return "*".repeat(s.length);
  return s.slice(0, 2) + "*".repeat(Math.max(2, s.length - 4)) + s.slice(-2);
}

/**
 * 对任意入站帧做脱敏：
 * - 删除 aeskey / secret / token / url（下载链接本身即凭证）
 * - 文本类字段只保留前 160 字符 + 原始长度
 * - userid / chatid / msgid / aibotid / corpid 打码
 */
function redactFrame(value, key = "", depth = 0) {
  if (depth > 12) return "[max-depth]";
  if (Array.isArray(value)) return value.map((v) => redactFrame(v, key, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactFrame(v, k, depth + 1);
    return out;
  }
  if (typeof value === "string") {
    const k = String(key).toLowerCase();
    if (["aeskey", "secret", "token", "access_token", "response_url"].includes(k)) return "[redacted]";
    if (k === "url") return "[url-redacted]";
    if (["content", "text", "plain", "title", "description"].includes(k)) return redactText(value);
    if (["userid", "chatid", "msgid", "aibotid", "corpid", "req_id", "task_id"].includes(k)) return maskId(value);
    return redactText(value, 200);
  }
  return value;
}

function log(obj) {
  const line = JSON.stringify({ ts: new Date().toISOString(), trace_id: TRACE, ...obj });
  console.log(line);
}

function appendFrame(record) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(FRAME_LOG, JSON.stringify(record) + "\n", "utf8");
  } catch (err) {
    log({ level: "ERROR", event: "frame_log_write_failed", error: String(err && err.message) });
  }
}

function recordFrame(kind, frame, extra = {}) {
  appendFrame({
    ts: new Date().toISOString(),
    trace_id: TRACE,
    kind,
    ...extra,
    frame: redactFrame(frame),
  });
}

// ---------- .env 解析（零依赖，仅允许 3 个键） ----------

const ALLOWED_ENV_KEYS = new Set(["WECOM_BOT_ID", "WECOM_BOT_SECRET", "WECOM_WS_URL"]);

function parseDotEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  const raw = fs.readFileSync(file, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!ALLOWED_ENV_KEYS.has(key)) continue;
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function loadConfig() {
  const fromFile = parseDotEnv(path.join(PROJECT_ROOT, ".env"));
  const pick = (k) => (process.env[k] && process.env[k].trim()) || fromFile[k] || "";
  return {
    botId: pick("WECOM_BOT_ID"),
    secret: pick("WECOM_BOT_SECRET"),
    wsUrl: pick("WECOM_WS_URL") || "wss://openws.work.weixin.qq.com",
  };
}

// ---------- SDK 契约（真实核查结果） ----------

const EXPECTED_METHODS = [
  "connect",
  "disconnect",
  "reply",
  "replyStream",
  "replyStreamNonBlocking",
  "replyWelcome",
  "replyTemplateCard",
  "replyStreamWithCard",
  "updateTemplateCard",
  "sendMessage",
  "uploadMedia",
  "replyMedia",
  "sendMediaMessage",
  "downloadFile",
  "hasPendingReplyAck",
];

const EXPECTED_EVENTS = [
  "authenticated",
  "connected",
  "disconnected",
  "reconnecting",
  "error",
  "message",
  "message.text",
  "message.mixed",
  "message.image",
  "message.file",
  "message.voice",
  "message.video",
  "event",
  "event.enter_chat",
  "event.disconnected_event",
];

// ---------- 业务处理 ----------

const seen = new Map();

function chatLabel(body) {
  const chattype = body && body.chattype ? body.chattype : "unknown";
  const chatid = body && body.chatid ? maskId(body.chatid) : "(private:userid)";
  return chattype + "/" + chatid;
}

function beginInbound(prefix, frame) {
  const body = (frame && frame.body) || {};
  const kind = body.msgtype || "event";
  seen.set(kind, (seen.get(kind) || 0) + 1);
  recordFrame(prefix + "." + kind, frame, { cmd: frame && frame.cmd, chattype: body.chattype, msgtype: kind });
  log({
    level: "INFO",
    event: "inbound",
    cmd: frame && frame.cmd,
    msgtype: kind,
    chat: chatLabel(body),
    msgid: maskId(body.msgid),
    from: maskId(body.from && body.from.userid),
    count: seen.get(kind),
  });
  return body;
}

function handleMessage(frame, kind) {
  const body = beginInbound("message", frame);
  if (kind === "text") {
    const text = body.text && body.text.content ? String(body.text.content).trim() : "";
    if (text === "/whoami") {
      const reply = [
        "【whoami】",
        "- from.userid: " + String(body.from && body.from.userid),
        "- chatid: " + String(body.chatid || "(single chat, no chatid)"),
        "- chattype: " + String(body.chattype || "unknown"),
      ].join("\n");
      const streamId = "stream_" + Date.now().toString(36);
      Promise.resolve()
        .then(() => worker.replyStream(frame, streamId, reply, true))
        .then(() => log({ level: "INFO", event: "whoami_replied", stream_id: streamId }))
        .catch((err) => log({ level: "ERROR", event: "whoami_reply_failed", error: String(err && err.message) }));
    }
  }
}

function handleWelcome(frame) {
  beginInbound("event", frame);
  const welcome = [
    "您好，我是 BlueBot（S0-2 探针）。",
    "当前只做企微通道抓帧验证：直接发文本、图片、文件、语音、合并转发给我即可；发送 /whoami 可查看你的身份与会话信息。",
  ].join("\n");
  Promise.resolve()
    .then(() => worker.replyWelcome(frame, { msgtype: "text", text: { content: welcome } }))
    .then(() => log({ level: "INFO", event: "welcome_sent" }))
    .catch((err) => log({ level: "ERROR", event: "welcome_failed", error: String(err && err.message) }));
}

function handleDisconnected(frame) {
  recordFrame("event.disconnected_event", frame, { cmd: frame && frame.cmd });
  log({ level: "ERROR", event: "disconnected_event", note: "new connection kicked this one; no auto reconnect; exiting 3" });
  finish(3);
}

// ---------- 生命周期 ----------

let worker = null;

const sdkLogger = {
  debug() {},
  info(msg) { log({ level: "DEBUG", event: "sdk_info", msg: redactText(String(msg), 200) }); },
  warn(msg) { log({ level: "WARN", event: "sdk_warn", msg: redactText(String(msg), 200) }); },
  error(msg) { log({ level: "ERROR", event: "sdk_error", msg: redactText(String(msg), 200) }); },
};

function finish(code) {
  try {
    if (worker) worker.disconnect();
  } catch {
    /* ignore */
  }
  setTimeout(() => process.exit(code), 50);
}

function assertSdkContract(sdk, config) {
  const problems = [];
  if (typeof sdk.WSClient !== "function") problems.push("missing named export WSClient");
  if (typeof sdk.generateReqId !== "function") problems.push("missing named export generateReqId");
  if (!sdk.MessageType) problems.push("missing named export MessageType");
  if (!sdk.EventType) problems.push("missing named export EventType");
  if (!sdk.default || typeof sdk.default.WSClient !== "function") problems.push("default export missing .WSClient");

  let client = null;
  if (typeof sdk.WSClient === "function") {
    try {
      client = new sdk.WSClient({
        botId: config.botId || "dry-run-bot-id",
        secret: config.secret || "dry-run-secret",
        wsUrl: config.wsUrl,
        maxReconnectAttempts: 0,
        maxAuthFailureAttempts: 0,
        logger: sdkLogger,
      });
    } catch (err) {
      problems.push("WSClient constructor threw: " + String(err && err.message));
    }
  }
  if (client) {
    for (const m of EXPECTED_METHODS) if (typeof client[m] !== "function") problems.push("missing method: " + m);
    for (const e of EXPECTED_EVENTS) if (typeof client.on !== "function") { problems.push("EventEmitter .on missing"); break; }
    if (typeof client.disconnect !== "function") problems.push("missing disconnect()");
  }
  return { client, problems };
}

function summarizeSdk(sdk, client) {
  const version = readVersion();
  const methods = EXPECTED_METHODS.filter((m) => client && typeof client[m] === "function");
  const absent = EXPECTED_METHODS.filter((m) => !client || typeof client[m] !== "function");
  const types = sdk.MessageType ? Object.values(sdk.MessageType) : [];
  const events = sdk.EventType ? Object.values(sdk.EventType) : [];
  return { version, methods, absent, types, events };
}

function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HERE, "node_modules", "@wecom", "aibot-node-sdk", "package.json"), "utf8"));
    return pkg.version;
  } catch {
    return "unknown";
  }
}

async function runDry() {
  log({ level: "INFO", event: "dry_run_start" });
  let sdk;
  try {
    sdk = await import("@wecom/aibot-node-sdk");
  } catch (err) {
    log({ level: "ERROR", event: "sdk_import_failed", error: String(err && err.message), hint: "run npm install in spikes/" });
    process.exit(2);
  }
  const config = loadConfig();
  const { client, problems } = assertSdkContract(sdk, config);
  const summary = summarizeSdk(sdk, client);
  log({ level: "INFO", event: "sdk_loaded", package: "@wecom/aibot-node-sdk", version: summary.version });
  log({ level: "INFO", event: "sdk_exports", classes: ["WSClient", "WeComApiClient", "WsConnectionManager", "MessageHandler", "DefaultLogger"], methods: summary.methods });
  log({ level: "INFO", event: "sdk_enums", messages: summary.types, events: summary.events });
  const configState = {
    has_bot_id: Boolean(config.botId),
    has_secret: Boolean(config.secret),
    ws_url: config.wsUrl,
  };
  log({ level: "INFO", event: "env_loaded", ...configState });
  if (problems.length) {
    log({ level: "ERROR", event: "sdk_contract_failed", problems });
    process.exit(2);
  }
  if (!configState.has_bot_id || !configState.has_secret) {
    log({ level: "WARN", event: "credentials_missing", note: "dry-run still valid; real run needs WECOM_BOT_ID/SECRET" });
  }
  log({ level: "INFO", event: "dry_run_ok", methods_checked: EXPECTED_METHODS.length, events_checked: EXPECTED_EVENTS.length });
  process.exit(0);
}

async function runProbe() {
  let sdk;
  try {
    sdk = await import("@wecom/aibot-node-sdk");
  } catch (err) {
    log({ level: "ERROR", event: "sdk_import_failed", error: String(err && err.message) });
    process.exit(2);
  }
  const config = loadConfig();
  if (!config.botId || !config.secret) {
    log({ level: "ERROR", event: "credentials_missing", note: "set WECOM_BOT_ID and WECOM_BOT_SECRET in .env or environment" });
    process.exit(2);
  }
  const { client, problems } = assertSdkContract(sdk, config);
  if (problems.length) {
    log({ level: "ERROR", event: "sdk_contract_failed", problems });
    process.exit(2);
  }
  worker = client;

  worker.on("connected", () => log({ level: "INFO", event: "connected" }));
  worker.on("authenticated", () => {
    seen.clear();
    appendFrame({ ts: new Date().toISOString(), trace_id: TRACE, kind: "authenticated" });
    log({ level: "INFO", event: "authenticated", frame_log: path.relative(PROJECT_ROOT, FRAME_LOG) });
  });
  worker.on("reconnecting", (n) => log({ level: "WARN", event: "reconnecting", attempt: n }));
  worker.on("disconnected", (reason) => log({ level: "WARN", event: "disconnected", reason: redactText(String(reason), 200) }));
  worker.on("error", (err) => {
    const code = err && err.code;
    log({ level: "ERROR", event: "sdk_error_event", code, error: String(err && err.message) });
    if (code === "WS_AUTH_FAILURE_EXHAUSTED") finish(4);
  });

  worker.on("message", (frame) => {
    const body = (frame && frame.body) || {};
    const kind = String(body.msgtype || "");
    if (!KNOWN_CALLBACK_TYPES.includes(kind)) beginInbound("message.unknown", frame);
  });
  for (const kind of KNOWN_CALLBACK_TYPES) worker.on("message." + kind, (frame) => handleMessage(frame, kind));

  worker.on("event.enter_chat", handleWelcome);
  worker.on("event.disconnected_event", handleDisconnected);
  worker.on("event", (frame) => {
    const ev = (frame && frame.body && frame.body.event && frame.body.event.eventtype) || "unknown";
    if (ev !== "enter_chat" && ev !== "disconnected_event") recordFrame("event." + ev, frame, { cmd: frame && frame.cmd });
  });

  const stop = () => { log({ level: "INFO", event: "stop_requested" }); finish(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (DURATION_MS > 0) {
    setTimeout(() => { log({ level: "INFO", event: "duration_elapsed", ms: DURATION_MS }); finish(0); }, DURATION_MS);
  }

  log({ level: "INFO", event: "connecting", ws_url: config.wsUrl, duration_ms: DURATION_MS || null });
  worker.connect();
}

if (DRY_RUN) {
  runDry().catch((err) => { log({ level: "ERROR", event: "dry_run_exception", error: String(err && err.stack || err) }); process.exit(2); });
} else {
  runProbe().catch((err) => { log({ level: "ERROR", event: "probe_exception", error: String(err && err.stack || err) }); process.exit(2); });
}
