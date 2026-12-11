import fs from 'node:fs';
import path from 'node:path';

const REDACTED = '[REDACTED]';
const FIXED_FIELDS = new Set(['ts', 'level', 'trace_id', 'event', 'session_key', 'dur_ms']);
const MESSAGE_FIELDS = new Set(['message', 'text', 'content', 'body']);
const SENSITIVE_KEY_RE = /(?:secret|password|token|credential|api[_-]?key|authorization|cookie)/i;
const SAFE_SUFFIX_RE = /(?:env|ref|configured|count)$/i;

const TOKEN_PATTERNS = Object.freeze([
  [/(\bBearer\s+)[^\s,;]+/gi, `$1${REDACTED}`],
  [/\bsk-[A-Za-z0-9][A-Za-z0-9_-]{7,}\b/g, REDACTED],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, REDACTED],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, REDACTED],
  [/\b(?:AIza)[0-9A-Za-z_-]{20,}\b/g, REDACTED],
  [/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, `$1${REDACTED}`],
  [/("(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)"\s*:\s*)"[^"]*"/gi, `$1"${REDACTED}"`],
]);

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSensitiveKey(key) {
  if (typeof key !== 'string' || !SENSITIVE_KEY_RE.test(key)) return false;
  return !SAFE_SUFFIX_RE.test(key);
}

export function redactText(value, secrets = []) {
  let text = String(value ?? '');
  for (const secret of secrets) {
    if (secret === undefined || secret === null) continue;
    const normalized = String(secret);
    if (!normalized) continue;
    text = text.replace(new RegExp(escapeRegExp(normalized), 'g'), REDACTED);
  }
  for (const [pattern, replacement] of TOKEN_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

export function redactValue(value, secrets = [], key = '', seen = new WeakMap()) {
  if (value === null || value === undefined) return value;
  if (key && isSensitiveKey(key)) return REDACTED;
  if (typeof value === 'string') return redactText(value, secrets);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return value;
  if (typeof value === 'function' || typeof value === 'symbol') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactText(value.message, secrets),
      code: value.code,
    };
  }
  if (typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  const output = Array.isArray(value) ? [] : {};
  seen.set(value, output);
  for (const [childKey, child] of Object.entries(value)) {
    const redacted = redactValue(child, secrets, childKey, seen);
    if (redacted !== undefined) {
      if (Array.isArray(output)) output.push(redacted);
      else output[childKey] = redacted;
    }
  }
  return output;
}

export function summarizeMessage(text, logContent = false) {
  const normalized = text === undefined || text === null ? '' : String(text);
  const characters = Array.from(normalized);
  const len = characters.length;
  if (logContent) return { len, content: normalized };
  return { len, preview: characters.slice(0, 20).join('') };
}

function isoFromClock(clock) {
  const value = typeof clock === 'function' ? clock() : new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('logger clock returned an invalid date');
  return date.toISOString();
}

function normalizeTraceId(value) {
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

function normalizeDuration(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeEvent(event, fields) {
  if (event && typeof event === 'object') {
    return {
      event: event.event ?? event.name ?? fields.event ?? 'log',
      fields: { ...event, ...fields },
    };
  }
  return { event: event ?? fields.event ?? 'log', fields };
}

export const DEFAULT_LOG_ROTATION = Object.freeze({
  maxBytes: 20 * 1024 * 1024,
  maxFiles: 10,
});

/**
 * 同步 JSONL 文件流：单文件超过 maxBytes 时轮转，active + maxFiles-1 个历史文件。
 * 默认不启用；createLogger({ file }) 时使用，测试可显式注入普通 stream。
 */
export class RotatingFileStream {
  constructor(file, options = {}) {
    if (!file || typeof file !== 'string') throw new TypeError('RotatingFileStream 需要 file');
    this.file = path.resolve(file);
    this.maxBytes = Number(options.maxBytes ?? DEFAULT_LOG_ROTATION.maxBytes);
    this.maxFiles = Number(options.maxFiles ?? DEFAULT_LOG_ROTATION.maxFiles);
    if (!Number.isFinite(this.maxBytes) || this.maxBytes <= 0) throw new TypeError('maxBytes 必须是正数');
    if (!Number.isInteger(this.maxFiles) || this.maxFiles < 1) throw new TypeError('maxFiles 必须是正整数');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
  }

  _archive(index) {
    return this.file + '.' + index;
  }

  _size() {
    try {
      return fs.statSync(this.file).size;
    } catch {
      return 0;
    }
  }

  _rotate() {
    if (this.maxFiles <= 1) {
      fs.rmSync(this.file, { force: true });
      return;
    }
    const oldest = this._archive(this.maxFiles - 1);
    fs.rmSync(oldest, { force: true });
    for (let index = this.maxFiles - 2; index >= 1; index -= 1) {
      const source = this._archive(index);
      if (!fs.existsSync(source)) continue;
      fs.renameSync(source, this._archive(index + 1));
    }
    if (fs.existsSync(this.file)) fs.renameSync(this.file, this._archive(1));
  }

  write(chunk) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    if (data.length === 0) return true;
    const size = this._size();
    if (size > 0 && size + data.length > this.maxBytes) this._rotate();
    fs.appendFileSync(this.file, data);
    return true;
  }
}

export class StructuredLogger {
  constructor(options = {}) {
    this.stream = options.stream ?? (options.file ? new RotatingFileStream(options.file, options.rotation) : process.stdout);
    this.clock = options.clock ?? (() => new Date());
    this.logContent = Boolean(options.logContent);
    this.base = options.base && typeof options.base === 'object' ? { ...options.base } : {};
    this.secrets = new Set();
    if (options.secrets) this.registerSecrets(options.secrets);
  }

  registerSecret(secret) {
    if (secret === undefined || secret === null) return this;
    const normalized = String(secret);
    if (normalized) this.secrets.add(normalized);
    return this;
  }

  registerSecrets(secrets) {
    for (const secret of secrets ?? []) this.registerSecret(secret);
    return this;
  }

  redact(value) {
    return redactValue(value, [...this.secrets]);
  }

  log(level, event, fields = {}) {
    let resolvedLevel = level;
    let resolvedEvent = event;
    let resolvedFields = fields;
    if (level && typeof level === 'object') {
      const record = level;
      resolvedLevel = record.level;
      resolvedEvent = record.event ?? record.name;
      resolvedFields = { ...record, ...(event && typeof event === 'object' ? event : {}) };
    }
    const normalized = normalizeEvent(resolvedEvent, resolvedFields && typeof resolvedFields === 'object' ? resolvedFields : {});
    const combined = { ...this.base, ...normalized.fields };
    const secrets = [...this.secrets];
    const entry = {
      ts: isoFromClock(this.clock),
      level: String(resolvedLevel ?? 'info').toUpperCase(),
      trace_id: (() => { const value = normalizeTraceId(combined.trace_id ?? combined.traceId); return value === null ? null : redactText(value, secrets); })(),
      event: redactText(normalized.event, secrets),
      session_key: (() => { const value = normalizeTraceId(combined.session_key ?? combined.sessionKey); return value === null ? null : redactText(value, secrets); })(),
      dur_ms: normalizeDuration(combined.dur_ms ?? combined.durationMs),
    };
    for (const [key, value] of Object.entries(combined)) {
      if (FIXED_FIELDS.has(key) || key === 'traceId' || key === 'sessionKey' || key === 'durationMs') continue;
      let candidate = value;
      if (!this.logContent && MESSAGE_FIELDS.has(key) && typeof value === 'string') {
        candidate = summarizeMessage(value, false);
      }
      entry[key] = redactValue(candidate, secrets, key);
    }
    this.stream.write(`${JSON.stringify(entry)}\n`);
    return entry;
  }

  trace(event, fields = {}) {
    return this.log('trace', event, fields);
  }

  debug(event, fields = {}) {
    return this.log('debug', event, fields);
  }

  info(event, fields = {}) {
    return this.log('info', event, fields);
  }

  warn(event, fields = {}) {
    return this.log('warn', event, fields);
  }

  error(event, fields = {}) {
    return this.log('error', event, fields);
  }
}

export function createLogger(options = {}) {
  return new StructuredLogger(options);
}

export default StructuredLogger;