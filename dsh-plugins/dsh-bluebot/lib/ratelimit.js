export const DEFAULT_RATE_LIMITS = Object.freeze({
  perMinute: 30,
  perHour: 1000,
  minuteWindowMs: 60_000,
  hourWindowMs: 3_600_000,
  highPriorityReserve: 1,
});

const HIGH_PRIORITY = new Set(['final', 'card', 'notify']);
const LOW_PRIORITY = new Set(['stream_chunk', 'stream-frame', 'chunk']);
const NORMAL_PRIORITY = new Set(['normal', 'text', 'message', 'tool', 'status']);

export function priorityFor(kind = 'normal') {
  const value = String(kind ?? 'normal').toLowerCase();
  if (HIGH_PRIORITY.has(value)) return 'high';
  if (LOW_PRIORITY.has(value)) return 'low';
  if (NORMAL_PRIORITY.has(value)) return 'normal';
  return 'normal';
}

export function isHighPriority(kind) { return priorityFor(kind) === 'high'; }
export function isLowPriority(kind) { return priorityFor(kind) === 'low'; }

function clockValue(clock) {
  if (typeof clock === 'function') return Number(clock());
  if (clock && typeof clock.now === 'function') return Number(clock.now());
  return Date.now();
}

function validCapacity(value, fallback, name) {
  const number = value === undefined || value === null ? fallback : Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new TypeError(`${name} 必须为正数`);
  return number;
}

class Bucket {
  constructor(capacity, windowMs, startedAt) {
    this.capacity = capacity;
    this.windowMs = windowMs;
    this.tokens = capacity;
    this.lastRefillAt = startedAt;
  }
  refill(now) {
    if (!Number.isFinite(now)) return;
    if (now < this.lastRefillAt) { this.lastRefillAt = now; return; }
    const elapsed = now - this.lastRefillAt;
    if (elapsed <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + (elapsed * this.capacity) / this.windowMs);
    this.lastRefillAt = now;
  }
  available(reserve = 0) { return Math.max(0, this.tokens - reserve); }
  canConsume(cost, reserve = 0) { return this.tokens + 1e-9 >= cost + reserve; }
  consume(cost) { this.tokens = Math.max(0, this.tokens - cost); }
  retryAfterMs(cost, reserve = 0) {
    const missing = Math.max(0, cost + reserve - this.tokens);
    return missing <= 0 ? 0 : Math.ceil((missing * this.windowMs) / this.capacity);
  }
}

export class RateLimiter {
  constructor(options = {}) {
    this.perMinute = validCapacity(options.perMinute, DEFAULT_RATE_LIMITS.perMinute, 'perMinute');
    this.perHour = validCapacity(options.perHour, DEFAULT_RATE_LIMITS.perHour, 'perHour');
    this.minuteWindowMs = validCapacity(options.minuteWindowMs, DEFAULT_RATE_LIMITS.minuteWindowMs, 'minuteWindowMs');
    this.hourWindowMs = validCapacity(options.hourWindowMs, DEFAULT_RATE_LIMITS.hourWindowMs, 'hourWindowMs');
    this.highPriorityReserve = Math.max(0, Number(options.highPriorityReserve ?? DEFAULT_RATE_LIMITS.highPriorityReserve));
    if (!Number.isFinite(this.highPriorityReserve)) throw new TypeError('highPriorityReserve 必须为数字');
    this.clock = options.clock ?? options.now ?? Date.now;
    this.sessions = new Map();
    this.droppedLowPriority = 0;
    this.delivered = 0;
    this.queues = new Map();
  }
  _now() { return clockValue(this.clock); }
  _session(sessionKey) {
    const key = String(sessionKey ?? '');
    if (!key) throw new TypeError('sessionKey 不能为空');
    let session = this.sessions.get(key);
    if (!session) {
      const now = this._now();
      session = {
        key,
        minute: new Bucket(this.perMinute, this.minuteWindowMs, now),
        hour: new Bucket(this.perHour, this.hourWindowMs, now),
        lastUsedAt: now,
        dropped: 0,
        accepted: 0,
      };
      this.sessions.set(key, session);
    }
    return session;
  }
  _refill(session, now) {
    session.minute.refill(now);
    session.hour.refill(now);
    session.lastUsedAt = now;
  }  acquire(sessionKey, kind = 'normal', cost = 1) {
    const session = this._session(sessionKey);
    const now = this._now();
    this._refill(session, now);
    const priority = priorityFor(kind);
    const amount = Number(cost);
    if (!Number.isFinite(amount) || amount <= 0) throw new TypeError('cost 必须为正数');
    const reserve = priority === 'high' ? 0 : this.highPriorityReserve;
    const minuteOk = session.minute.canConsume(amount, reserve);
    const hourOk = session.hour.canConsume(amount, reserve);
    if (minuteOk && hourOk) {
      session.minute.consume(amount);
      session.hour.consume(amount);
      session.accepted += 1;
      this.delivered += 1;
      return {
        allowed: true,
        sessionKey: session.key,
        kind: String(kind),
        priority,
        retry_after_ms: 0,
        remaining: this.remaining(session.key),
      };
    }
    if (priority === 'low') {
      session.dropped += 1;
      this.droppedLowPriority += 1;
    }
    const retryAfter = Math.max(
      minuteOk ? 0 : session.minute.retryAfterMs(amount, reserve),
      hourOk ? 0 : session.hour.retryAfterMs(amount, reserve),
    );
    return {
      allowed: false,
      sessionKey: session.key,
      kind: String(kind),
      priority,
      retry_after_ms: retryAfter,
      reason: priority === 'low' ? 'low_priority_shed' : 'rate_limited',
      remaining: this.remaining(session.key),
    };
  }

  tryAcquire(sessionKey, kind = 'normal', cost = 1) {
    return this.acquire(sessionKey, kind, cost).allowed;
  }

  canSend(sessionKey, kind = 'normal', cost = 1) {
    const session = this._session(sessionKey);
    this._refill(session, this._now());
    const priority = priorityFor(kind);
    const reserve = priority === 'high' ? 0 : this.highPriorityReserve;
    return session.minute.canConsume(cost, reserve) && session.hour.canConsume(cost, reserve);
  }

  remaining(sessionKey) {
    const session = this.sessions.get(String(sessionKey));
    if (!session) return { minute: this.perMinute, hour: this.perHour };
    this._refill(session, this._now());
    return { minute: Math.max(0, Math.floor(session.minute.tokens)), hour: Math.max(0, Math.floor(session.hour.tokens)) };
  }

  getSnapshot(sessionKey) {
    const session = this._session(sessionKey);
    this._refill(session, this._now());
    return {
      sessionKey: session.key,
      minute: { remaining: session.minute.tokens, capacity: this.perMinute, windowMs: this.minuteWindowMs },
      hour: { remaining: session.hour.tokens, capacity: this.perHour, windowMs: this.hourWindowMs },
      accepted: session.accepted,
      dropped: session.dropped,
      queueLength: this.queues.get(session.key)?.length ?? 0,
    };
  }

  enqueue(sessionKey, item, kind = 'stream_chunk') {
    const session = this._session(sessionKey);
    const priority = priorityFor(kind);
    const queue = this.queues.get(session.key) ?? [];
    if (priority === 'low' && queue.some((entry) => entry.priority === 'high')) {
      session.dropped += 1;
      this.droppedLowPriority += 1;
      return { accepted: false, dropped: true, item };
    }
    if (priority === 'high') {
      const kept = queue.filter((entry) => entry.priority !== 'low');
      session.dropped += queue.length - kept.length;
      this.droppedLowPriority += queue.length - kept.length;
      queue.splice(0, queue.length, ...kept);
    }
    queue.push({ item, kind: String(kind), priority, enqueuedAt: this._now() });
    queue.sort((left, right) => {
      const rank = { high: 0, normal: 1, low: 2 };
      return rank[left.priority] - rank[right.priority] || left.enqueuedAt - right.enqueuedAt;
    });
    this.queues.set(session.key, queue);
    return { accepted: true, dropped: false, queueLength: queue.length };
  }

  drain(sessionKey, max = Infinity) {
    const session = this._session(sessionKey);
    const queue = this.queues.get(session.key) ?? [];
    const delivered = [];
    let limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : Infinity;
    while (queue.length && delivered.length < limit) {
      const entry = queue[0];
      if (!this.tryAcquire(session.key, entry.kind)) break;
      queue.shift();
      delivered.push(entry.item);
    }
    return delivered;
  }

  dequeue(sessionKey) { return this.drain(sessionKey, 1)[0] ?? null; }

  reset(sessionKey = null) {
    if (sessionKey === null || sessionKey === undefined) {
      this.sessions.clear();
      this.queues.clear();
      return;
    }
    this.sessions.delete(String(sessionKey));
    this.queues.delete(String(sessionKey));
  }

  pruneIdle(maxIdleMs = 60 * 60 * 1000) {
    const now = this._now();
    for (const [key, session] of this.sessions) {
      if (now - session.lastUsedAt > maxIdleMs) {
        this.sessions.delete(key);
        this.queues.delete(key);
      }
    }
  }
}

export class SessionRateLimiter extends RateLimiter {}
export function createRateLimiter(options = {}) { return new RateLimiter(options); }
export default RateLimiter;