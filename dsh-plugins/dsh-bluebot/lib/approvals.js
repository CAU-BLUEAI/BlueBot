import crypto from 'node:crypto';

const SHELL_TOKENS = new Set(['bash', 'sh', 'zsh', 'fish', 'pwsh', 'powershell', 'terminal', 'shell', 'cmd']);
const DELETE_TOKENS = new Set(['delete', 'deleted', 'remove', 'removed', 'unlink', 'rm', 'rmdir', 'del', 'erase', 'trash', 'shred']);

function toolTokens(toolName) {
  return String(toolName ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/u).filter(Boolean);
}
export function isShellTool(toolName) {
  const tokens = toolTokens(toolName);
  return tokens.some((token) => SHELL_TOKENS.has(token)) || ['run_command', 'run_shell', 'exec_command'].includes(String(toolName).toLowerCase());
}
export function isDeleteTool(toolName) {
  const tokens = toolTokens(toolName);
  return tokens.some((token) => DELETE_TOKENS.has(token));
}
export function containsDestructiveDeleteCommand(command) {
  const text = String(command ?? '');
  const patterns = [
    /(?:^|[;&|(\r\n]\s*)(?:rm|del|erase|rd|rmdir|unlink|shred|truncate)\b[^\r\n]*/iu,
    /\bRemove-Item(?:Property)?\b|\bClear-Content\b|\bRemove-ChildItem\b/iu,
    /\bgit\s+(?:clean\b|reset\s+--hard\b)/iu,
    /\bfind(?:\.exe)?\b[^\r\n]*-delete\b/iu,
    /\b(?:robocopy|xcopy)\b[^\r\n]*\/(?:mir|purge)\b/iu,
  ];
  return patterns.some((pattern) => pattern.test(text));
}
function normalizeDecision(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (['approved', 'approve', 'allow', 'allowed', 'allowed-once', 'yes'].includes(text)) return 'approved';
  if (['rejected', 'reject', 'deny', 'denied', 'cancel', 'cancelled', 'no'].includes(text)) return 'rejected';
  throw new TypeError(`无效审批决定: ${value}`);
}
function publicState(entry) {
  if (!entry) return null;
  return {
    approvalId: entry.approvalId,
    status: entry.status,
    approved: entry.status === 'approved',
    decidedBy: entry.decidedBy,
    source: entry.source,
    reason: entry.reason,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    decidedAt: entry.decidedAt,
    request: entry.request,
  };
}

export class ApprovalCoordinator {
  constructor(options = {}) {
    this.store = options.store ?? null;
    this.timeoutMs = Number(options.timeoutMs ?? 5 * 60 * 1000);
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) throw new TypeError('timeoutMs 必须为正数');
    this.sendWecomCard = options.sendWecomCard ?? options.wecomNotifier ?? null;
    this.sendFrontend = options.sendFrontend ?? options.frontendNotifier ?? null;
    this.onDecision = options.onDecision ?? null;
    this.setTimeoutImpl = options.setTimeout ?? setTimeout;
    this.clearTimeoutImpl = options.clearTimeout ?? clearTimeout;
    this.now = options.now ?? (() => new Date());
    this.pending = new Map();
    this.history = new Map();
    this.closed = false;
  }
  _now() {
    const value = typeof this.now === 'function' ? this.now() : new Date();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new TypeError('审批时钟无效');
    return date;
  }
  _persistCreate(entry) {
    if (!this.store || typeof this.store.createApproval !== 'function') return;
    this.store.createApproval({
      approvalId: entry.approvalId,
      traceId: entry.request.traceId,
      sessionKey: entry.request.sessionKey,
      toolName: entry.request.toolName,
      args: entry.request.args,
      requester: entry.request.requester,
      reason: entry.request.reason,
      expiresAt: entry.expiresAt,
    });
  }
  _finalize(entry, status, details = {}) {
    if (!entry || entry.status !== 'pending') return entry;
    const normalized = normalizeDecision(status);
    entry.status = normalized;
    entry.decidedBy = details.decidedBy ?? details.actor ?? (normalized === 'rejected' && details.reason === 'timeout' ? 'timeout' : 'system');
    entry.source = details.source ?? 'system';
    entry.reason = details.reason ?? null;
    entry.decidedAt = this._now().toISOString();
    if (entry.timer) {
      this.clearTimeoutImpl(entry.timer);
      entry.timer = null;
    }
    let persisted = null;
    if (this.store && typeof this.store.decideApproval === 'function') {
      try {
        persisted = this.store.decideApproval(entry.approvalId, { status: normalized, actor: entry.decidedBy, source: entry.source, reason: entry.reason });
      } catch {
        persisted = null;
      }
    }
    if (persisted && persisted.updated === false && persisted.approval) {
      entry.status = persisted.approval.status;
      entry.decidedBy = persisted.approval.decided_by ?? entry.decidedBy;
      entry.source = persisted.approval.decision_source ?? entry.source;
      entry.reason = persisted.approval.decision_reason ?? entry.reason;
      entry.decidedAt = persisted.approval.decided_at ?? entry.decidedAt;
    }
    if (this.store && typeof this.store.appendAudit === 'function') {
      try {
        this.store.appendAudit({
          event: 'approval.decision',
          traceId: entry.request.traceId,
          sessionKey: entry.request.sessionKey,
          toolName: entry.request.toolName,
          decision: entry.status,
          actor: entry.decidedBy,
          source: entry.source,
          details: { reason: entry.reason, approvalId: entry.approvalId },
        });
      } catch {
        // Audit persistence failure must not reopen an already locked decision.
      }
    }
    const result = publicState(entry);
    this.pending.delete(entry.approvalId);
    this.history.set(entry.approvalId, entry);
    entry.resolve(result);
    if (typeof this.onDecision === 'function') {
      try { this.onDecision(result); } catch { /* decision is already final */ }
    }
    return entry;
  }
  request(request = {}) {
    if (this.closed) return Promise.resolve({ approvalId: null, status: 'rejected', approved: false, reason: 'coordinator_closed' });
    const normalized = request && typeof request === 'object' ? { ...request } : {};
    const approvalId = String(normalized.approvalId ?? normalized.approval_id ?? `approval_${crypto.randomUUID()}`);
    const createdAt = this._now();
    const expiresAt = new Date(createdAt.getTime() + this.timeoutMs).toISOString();
    let resolve;
    const promise = new Promise((resolver) => { resolve = resolver; });
    const entry = {
      approvalId,
      status: 'pending',
      createdAt: createdAt.toISOString(),
      expiresAt,
      decidedAt: null,
      decidedBy: null,
      source: null,
      reason: null,
      request: normalized,
      resolve,
      timer: null,
    };
    this.pending.set(approvalId, entry);
    try {
      this._persistCreate(entry);
    } catch {
      queueMicrotask(() => this._finalize(entry, 'rejected', { reason: 'persistence_failed', source: 'system' }));
      return promise;
    }
    entry.timer = this.setTimeoutImpl(() => this._finalize(entry, 'rejected', { reason: 'timeout', source: 'system', decidedBy: 'timeout' }), this.timeoutMs);
    entry.timer?.unref?.();
    const notifiers = [];
    if (typeof this.sendWecomCard === 'function') notifiers.push(Promise.resolve().then(() => this.sendWecomCard(entry.approvalId, normalized)));
    if (typeof this.sendFrontend === 'function') notifiers.push(Promise.resolve().then(() => this.sendFrontend(entry.approvalId, normalized)));
    if (notifiers.length) {
      Promise.allSettled(notifiers).then((results) => {
        if (!results.some((result) => result.status === 'fulfilled')) {
          this._finalize(entry, 'rejected', { reason: 'delivery_failed', source: 'system', decidedBy: 'system' });
        }
      });
    }
    return promise;
  }
  requestApproval(request = {}) {
    return this.request(request);
  }
  decide(approvalId, decision, options = {}) {
    const entry = this.pending.get(String(approvalId));
    if (!entry || entry.status !== 'pending') {
      return { accepted: false, state: publicState(this.history.get(String(approvalId))) };
    }
    const status = normalizeDecision(decision);
    this._finalize(entry, status, {
      decidedBy: options.decidedBy ?? options.actor ?? options.userid ?? 'unknown',
      source: options.source ?? 'unknown',
      reason: options.reason ?? null,
    });
    return { accepted: true, state: publicState(entry) };
  }
  approve(approvalId, source = 'frontend', decidedBy = 'unknown', reason = null) {
    return this.decide(approvalId, 'approved', { source, decidedBy, reason });
  }
  reject(approvalId, source = 'frontend', decidedBy = 'unknown', reason = null) {
    return this.decide(approvalId, 'rejected', { source, decidedBy, reason });
  }
  handleWecomDecision(approvalId, decision, decidedBy, reason = null) {
    return this.decide(approvalId, decision, { source: 'wecom', decidedBy, reason });
  }
  handleFrontendDecision(approvalId, decision, decidedBy, reason = null) {
    return this.decide(approvalId, decision, { source: 'frontend', decidedBy, reason });
  }
  getState(approvalId) {
    return publicState(this.pending.get(String(approvalId)) ?? this.history.get(String(approvalId)));
  }
  listPending() {
    return [...this.pending.values()].map(publicState);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of [...this.pending.values()]) {
      this._finalize(entry, 'rejected', { reason: 'coordinator_closed', source: 'system', decidedBy: 'system' });
    }
  }
}

export const ApprovalManager = ApprovalCoordinator;
export default ApprovalCoordinator;
