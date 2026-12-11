import test from 'node:test';
import assert from 'node:assert/strict';

import { enforceSessionPolicy, readSessionPolicy, resolveSessionPolicy } from '../lib/session-policy.js';

function fakeSession(overrides = {}) {
  const session = {
    id: 's1',
    events: [],
    overrides: { ...overrides },
    append(type, data) {
      session.events.push({ type, data });
      session.overrides[type] = data;
    },
  };
  return session;
}

function fakeCtx({ sandboxDefault = 'workspace-write', approvalDefault = 'never', services = true } = {}) {
  const registry = {
    sandboxPolicy: {
      defaultMode: sandboxDefault,
      overrideOf: (session) => session?.overrides?.['sandbox/mode']?.mode,
    },
    approval: {
      config: { policy: approvalDefault },
      overrideOf: (session) => session?.overrides?.['approval/policy']?.policy,
    },
  };
  return { get: (name) => (services ? registry[name] : undefined) };
}

test('session policy: only workspace-write and read-only presets are accepted', () => {
  assert.deepEqual(resolveSessionPolicy('workspace-write'), {
    preset: 'workspace-write',
    sandboxMode: 'workspace-write',
    approvalPolicy: 'never',
  });
  assert.deepEqual(resolveSessionPolicy(' READ-ONLY '), {
    preset: 'read-only',
    sandboxMode: 'read-only',
    approvalPolicy: 'never',
  });
  for (const preset of ['danger-full-access', '', undefined]) {
    assert.throws(
      () => resolveSessionPolicy(preset),
      (error) => error.code === 'SESSION_POLICY_UNVERIFIABLE' && /unsupported preset/.test(error.detail),
    );
  }
});

test('session policy: a wide-open session is pinned to workspace-write with approvals disabled', () => {
  const session = fakeSession();
  const agent = { session };
  const ctx = fakeCtx({ sandboxDefault: 'danger-full-access', approvalDefault: 'never' });

  assert.deepEqual(readSessionPolicy(agent, ctx), { sandboxMode: 'danger-full-access', approvalPolicy: 'never' });
  const result = enforceSessionPolicy(agent, ctx, 'workspace-write');

  assert.deepEqual(result.changed, ['sandbox']);
  assert.deepEqual(session.events, [
    { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
  ]);
  assert.deepEqual(readSessionPolicy(agent, ctx), { sandboxMode: 'workspace-write', approvalPolicy: 'never' });
});

test('session policy: an already compliant session is left untouched', () => {
  const session = fakeSession();
  const agent = { session };
  const result = enforceSessionPolicy(agent, fakeCtx(), 'workspace-write');
  assert.deepEqual(result.changed, []);
  assert.equal(session.events.length, 0);
});

test('session policy: a stale hot-reused session override is corrected', () => {
  const session = fakeSession({ 'sandbox/mode': { mode: 'danger-full-access' }, 'approval/policy': { policy: 'ask' } });
  const agent = { session };
  const result = enforceSessionPolicy(agent, fakeCtx(), 'workspace-write');
  assert.deepEqual(result.changed, ['sandbox', 'approval']);
  assert.deepEqual(readSessionPolicy(agent, fakeCtx()), { sandboxMode: 'workspace-write', approvalPolicy: 'never' });
});

test('session policy: fails closed when the effective policy cannot be read or pinned', () => {
  assert.throws(() => enforceSessionPolicy({ session: fakeSession() }, fakeCtx({ services: false }), 'workspace-write'), /会话权限/);
  assert.throws(() => enforceSessionPolicy({ session: { id: 's1' } }, fakeCtx(), 'workspace-write'), /会话权限/);
  assert.throws(() => enforceSessionPolicy({}, fakeCtx(), 'workspace-write'), /会话权限/);

  const stubborn = fakeSession();
  stubborn.append = () => {};
  assert.throws(() => enforceSessionPolicy({ session: stubborn }, fakeCtx({ sandboxDefault: 'danger-full-access' }), 'workspace-write'), /会话权限/);
});
