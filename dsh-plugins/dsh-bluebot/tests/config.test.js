import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

import {
  ConfigError,
  loadConfig,
  normalizeConfig,
  parseUserList,
  sanitizeConfigForDisplay,
} from '../lib/config.js';

const baseDir = os.tmpdir();

test('config: defaults, relative paths and user list aliases are normalized', () => {
  const cfg = loadConfig({
    port: '3091',
    whitelist: 'u1,u2;u3 u4',
    admins: ['u2', 'admin1'],
    maxConcurrency: '6',
  }, { baseDir, env: {} });
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.port, 3091);
  assert.equal(cfg.maxConcurrency, 6);
  assert.deepEqual(cfg.allowedUsers, ['u1', 'u2', 'u3', 'u4', 'admin1']);
  assert.deepEqual(cfg.adminUsers, ['u2', 'admin1']);
  assert.equal(cfg.dshHome, path.resolve(baseDir, 'runtime/dsh-home'));
  assert.equal(path.isAbsolute(cfg.projectsRoot), true);
});

test('config: parseUserList is deterministic and deduplicates', () => {
  assert.deepEqual(parseUserList(' a, b；a\nc '), ['a', 'b', 'c']);
  assert.deepEqual(parseUserList(['a', 'a', 'b']), ['a', 'b']);
});

test('config: danger-full-access is rejected at top level and nested paths', () => {
  assert.throws(
    () => normalizeConfig({ permissionPreset: 'danger-full-access' }, { env: {} }),
    (error) => error instanceof ConfigError && /danger-full-access/.test(error.message),
  );
  assert.throws(
    () => normalizeConfig({ permissions: { preset: 'DANGER-FULL-ACCESS' } }, { env: {} }),
    (error) => error instanceof ConfigError && error.code === 'DANGER_FULL_ACCESS_FORBIDDEN',
  );
});

test('config: legacy ~/.dsh paths are rejected', () => {
  const legacy = path.join(os.homedir(), '.dsh');
  assert.throws(
    () => normalizeConfig({ dshHome: path.join(legacy, 'profiles', 'web') }, { env: {}, legacyDshRoot: legacy }),
    (error) => error instanceof ConfigError && error.code === 'CONFIG_LEGACY_DSH_PATH_FORBIDDEN',
  );
});

test('config: accepts a local interface IPv4 for LAN binding', (t) => {
  const lan = '192.0.2.14';
  t.mock.method(os, 'networkInterfaces', () => ({
    fixture: [{ address: lan, family: 'IPv4', internal: false }],
  }));
  assert.equal(normalizeConfig({ host: lan }, { baseDir, env: {} }).host, lan);
});

test('config: port, host and concurrency limits are validated', () => {
  assert.throws(() => normalizeConfig({ port: 0 }, { baseDir, env: {} }), ConfigError);
  assert.throws(() => normalizeConfig({ host: '0.0.0.0' }, { baseDir, env: {} }), /本机回环或本机网卡地址/);
  assert.throws(() => normalizeConfig({ maxConcurrency: 0 }, { baseDir, env: {} }), ConfigError);
  assert.throws(() => normalizeConfig({ maxConcurrency: 65 }, { baseDir, env: {} }), ConfigError);
});

test('config: proactive outbound sending stays off unless explicitly enabled', () => {
  assert.equal(normalizeConfig({}, { baseDir, env: {} }).outboundSendEnabled, false);
  assert.equal(normalizeConfig({ outboundSendEnabled: true }, { baseDir, env: {} }).outboundSendEnabled, true);
  assert.equal(normalizeConfig({}, { baseDir, env: { BLUEBOT_OUTBOUND_SEND: '1' } }).outboundSendEnabled, true);
  assert.equal(normalizeConfig({}, { baseDir, env: { BLUEBOT_OUTBOUND_SEND: 'false' } }).outboundSendEnabled, false);
  assert.equal(normalizeConfig({ outboundSendEnabled: 'yes' }, { baseDir, env: {} }).outboundSendEnabled, true);
  assert.throws(() => normalizeConfig({ outboundSendEnabled: 'maybe' }, { baseDir, env: {} }), ConfigError);
});

test('config: safe display never contains secrets and reports configured flags', () => {
  const cfg = normalizeConfig({
    botId: 'bot-1',
    botSecret: 'wecom-super-secret',
    model: { apiKey: 'sk-model-super-secret', apiKeyEnv: 'DSH_KEY', baseURL: 'https://example.com' },
  }, { baseDir, env: {} });
  const safe = sanitizeConfigForDisplay(cfg);
  const json = JSON.stringify(safe);
  assert.equal(safe.botSecretConfigured, true);
  assert.equal(safe.modelApiKeyConfigured, true);
  assert.equal(json.includes('wecom-super-secret'), false);
  assert.equal(json.includes('sk-model-super-secret'), false);
  assert.equal(safe.botId, 'bot-1');
  assert.equal(safe.model.apiKeyEnv, 'DSH_KEY');
});

test('config: apiKeyEnv alone is not treated as a configured plaintext key', () => {
  const safe = sanitizeConfigForDisplay({ model: { apiKeyEnv: 'DSH_KEY' } });
  assert.equal(safe.modelApiKeyConfigured, false);
});
test('runtime budget and rollback settings normalize environment and JSON overrides', () => {
  const env = { BLUEBOT_AUTOMATION_ENABLED: 'false', BLUEBOT_TURN_BUDGET_MS: '12000', BLUEBOT_TURN_IDLE_MS: '4000' };
  const cfg = loadConfig({ turnBudgetMs: 9000 }, { baseDir, env });
  assert.equal(cfg.automationEnabled, false);
  assert.equal(cfg.turnBudgetMs, 9000);
  assert.equal(cfg.turnIdleMs, 4000);
  assert.equal(normalizeConfig({}).automationEnabled, true);
  assert.throws(() => loadConfig({ turnIdleMs: -1 }, { baseDir, env: {} }), ConfigError);
});

test('a missing explicit isolation root cannot fall back to the working installation', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const root = mkdtempSync(path.join(os.tmpdir(), 'bluebot-root-test-'));
  try {
    const entry = new URL('../lib/index.js', import.meta.url).href;
    const proc = spawnSync(process.execPath, ['--input-type=module', '-e', 'await import(process.argv[1])', entry], {
      cwd: root,
      env: {...process.env, BLUEBOT_REPO_ROOT: path.join(root, 'missing')},
      encoding: 'utf8',
    });
    assert.notEqual(proc.status, 0);
    assert.match(proc.stderr, /BLUEBOT_REPO_ROOT 必须指向一个已存在的工程目录/u);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
