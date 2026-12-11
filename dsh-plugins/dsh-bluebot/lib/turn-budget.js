import { createHash } from 'node:crypto';

const LIMITS = {
  query:   { total: 15_000, idle: 8_000, models: 4, tools: 8 },
  record:  { total: 45_000, idle: 15_000, models: 8, tools: 20 },
  patrol:  { total: 120_000, idle: 30_000, models: 8, tools: 24 },
};

function sortedValue(value) {
  if (Array.isArray(value)) return value.map(sortedValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedValue(value[key])]));
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(sortedValue(value)) ?? 'null').digest('hex');
}

export class TurnStopped extends Error {
  constructor(reason) {
    super(reason);
    this.code = 'BLUEBOT_TURN_STOPPED';
    this.reason = reason;
  }
}

export class TurnBudget {
  constructor(kind, config = {}, onStop = () => {}) {
    const limits = LIMITS[kind] ?? LIMITS.query;
    const total = Number(config.turnBudgetMs) > 0 ? Number(config.turnBudgetMs) : limits.total;
    this.idleMs = Number(config.turnIdleMs) > 0 ? Number(config.turnIdleMs) : limits.idle;
    this.deadlineAt = performance.now() + total;
    this.idleAt = performance.now() + this.idleMs;
    this.maxTools = limits.tools;
    this.maxModels = limits.models;
    this.tools = 0;
    this.models = 0;
    this.totalTools = 0;
    this.totalModels = 0;
    this.reason = null;
    this.onStop = onStop;
    this.stopped = new Promise((resolve) => { this.signalStop = resolve; });
    this.hardTimer = setTimeout(() => this.stop('deadline'), total);
    this.progress();
    this.calls = new Map();
    this.history = [];
  }

  beginSegment(kind) {
    this.assertActive();
    const limits = LIMITS[kind] ?? LIMITS.query;
    this.maxTools = limits.tools;
    this.maxModels = limits.models;
    this.tools = 0;
    this.models = 0;
    this.calls.clear();
    this.history.length = 0;
  }

  progress() {
    if (this.reason) return;
    this.idleAt = performance.now() + this.idleMs;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop('no_progress'), this.idleMs);
  }

  modelStep() {
    this.assertActive();
    if (++this.totalModels > 40 || ++this.models > this.maxModels) this.stop('model_budget');
    this.assertActive();
  }

  beforeTool(name, args, callId) {
    this.assertActive();
    const signature = fingerprint([name, args]);
    const same = (a, b) => a?.signature === b?.signature && a?.result === b?.result;
    const last = this.history.at(-1);
    const prev = this.history.at(-2);
    if (last && prev && signature === last.signature && same(last, prev)) this.stop('repeat');
    if (this.history.length >= 4 && signature === this.history.at(-4).signature
      && same(last, this.history.at(-3)) && same(prev, this.history.at(-4))) this.stop('repeat');
    if (++this.totalTools > 100 || ++this.tools > this.maxTools) this.stop('tool_budget');
    this.assertActive();
    if (callId) this.calls.set(callId, signature);
  }

  result(callId, value) {
    const signature = this.calls.get(callId);
    if (!signature || this.reason) return;
    this.calls.delete(callId);
    const item = { signature, result: fingerprint(value) };
    if (!this.history.some((old) => old.signature === item.signature && old.result === item.result)) this.progress();
    this.history.push(item);
    if (this.history.length > 4) this.history.shift();
  }

  assertActive() {
    if (!this.reason && performance.now() >= this.deadlineAt) this.stop('deadline');
    if (!this.reason && performance.now() >= this.idleAt) this.stop('no_progress');
    if (this.reason) throw new TurnStopped(this.reason);
  }

  async wait(promise) {
    const pending = Promise.resolve(promise);
    // A callback can stop the turn synchronously before its promise is passed here.
    pending.catch(() => {});
    this.assertActive();
    return Promise.race([pending, this.stopped.then((reason) => { throw new TurnStopped(reason); })]);
  }

  stop(reason) {
    if (this.reason) return;
    this.reason = reason;
    this.clear();
    this.signalStop(reason);
    try { this.onStop(reason); } catch { /* revocation and timer cleanup already happened */ }
  }

  clear() {
    clearTimeout(this.idleTimer);
    clearTimeout(this.hardTimer);
  }
}
