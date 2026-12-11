/**
 * Session permission pinning for every DSH session BlueBot drives.
 *
 * DSH keeps the effective sandbox mode and approval policy as durable session
 * events (`sandbox/mode`, `approval/policy`); a resumed or hot-reused session
 * keeps whatever it was created with. BlueBot therefore pins both knobs on
 * every turn and fails closed when the effective values cannot be read back.
 */

// Product choice: no interactive approval prompts at all. DSH's approval
// workflow remains present, but under never it auto-rejects without asking.
const POLICIES = Object.freeze({
  'workspace-write': Object.freeze({ sandboxMode: 'workspace-write', approvalPolicy: 'never' }),
  'read-only': Object.freeze({ sandboxMode: 'read-only', approvalPolicy: 'never' }),
});

export const POLICY_FAILURE_MESSAGE = '无法确认会话权限，已拒绝执行';

export class SessionPolicyError extends Error {
  constructor(detail) {
    super(POLICY_FAILURE_MESSAGE);
    this.name = 'SessionPolicyError';
    this.code = 'SESSION_POLICY_UNVERIFIABLE';
    this.detail = detail;
  }
}

export function resolveSessionPolicy(preset) {
  const key = String(preset ?? '').trim().toLowerCase();
  const policy = POLICIES[key];
  if (!policy) throw new SessionPolicyError(`unsupported preset: ${String(preset)}`);
  return { preset: key, ...policy };
}

export function readSessionPolicy(agent, ctx) {
  const session = agent?.session;
  if (!session || typeof session.append !== 'function') throw new SessionPolicyError('session cannot record policy events');
  const sandbox = typeof ctx?.get === 'function' ? ctx.get('sandboxPolicy') : null;
  const approval = typeof ctx?.get === 'function' ? ctx.get('approval') : null;
  if (!sandbox || typeof sandbox.overrideOf !== 'function' || typeof sandbox.defaultMode !== 'string') {
    throw new SessionPolicyError('sandbox policy service unavailable');
  }
  if (!approval || typeof approval.overrideOf !== 'function') {
    throw new SessionPolicyError('approval service unavailable');
  }
  return {
    sandboxMode: sandbox.overrideOf(session) ?? sandbox.defaultMode,
    approvalPolicy: approval.overrideOf(session) ?? (approval.config?.policy === 'never' ? 'never' : 'ask'),
  };
}

export function enforceSessionPolicy(agent, ctx, preset) {
  const target = resolveSessionPolicy(preset);
  const before = readSessionPolicy(agent, ctx);
  const changed = [];
  if (before.sandboxMode !== target.sandboxMode) {
    agent.session.append('sandbox/mode', { mode: target.sandboxMode });
    changed.push('sandbox');
  }
  if (before.approvalPolicy !== target.approvalPolicy) {
    agent.session.append('approval/policy', { policy: target.approvalPolicy });
    changed.push('approval');
  }
  if (changed.length) {
    const after = readSessionPolicy(agent, ctx);
    if (after.sandboxMode !== target.sandboxMode || after.approvalPolicy !== target.approvalPolicy) {
      throw new SessionPolicyError('policy override did not take effect');
    }
  }
  return { ...target, changed };
}

export default { enforceSessionPolicy, readSessionPolicy, resolveSessionPolicy };
