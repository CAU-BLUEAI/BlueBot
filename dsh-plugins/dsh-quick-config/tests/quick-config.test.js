import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import {
  ALLOWED_REASONING_EFFORTS,
  QuickConfigError,
  buildWritePlan,
  fetchModels,
  listingUrl,
  mergeCredentialsText,
  mergePatchText,
  normalizeBaseURL,
  normalizeInputModalities,
  normalizeModels,
  parsePreset,
  readConfiguredState,
} from '../lib/quick-config.js';
import {
  RESTART_EXIT_CODE,
  buildStatus,
  createHandler,
  isLoopbackAddress,
  isLoopbackHost,
  resolvePaths,
  resolvePresetPath,
  scheduleRestart,
} from '../lib/index.js';

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');
const presetText = fs.readFileSync(path.join(repoRoot, 'quick-model-preset.txt'), 'utf8');
const preset = parsePreset(presetText, { username: 'tester' });

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const PATCH_FIXTURE = `# profile patch
- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: 2026-09-28.1
`;

function invoke(handler, options = {}) {
  const { method = 'GET', url = '/dsh-quick-config/api/status', body, headers = {}, remoteAddress = '127.0.0.1' } = options;
  return new Promise((resolve) => {
    const req = new PassThrough();
    req.method = method;
    req.url = url;
    req.headers = { host: '127.0.0.1:3090', ...headers };
    req.socket = { remoteAddress };
    const chunks = [];
    const res = {
      statusCode: 0,
      writableEnded: false,
      writeHead(code) { this.statusCode = code; },
      end(data) {
        this.writableEnded = true;
        chunks.push(data === undefined ? '' : String(data));
        let parsed = {};
        try { parsed = JSON.parse(chunks.join('')); } catch { parsed = {}; }
        resolve({ status: this.statusCode, body: parsed });
      },
    };
    Promise.resolve(handler(req, res)).catch((error) => {
      resolve({ status: 500, body: { ok: false, error: { message: String(error) } } });
    });
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

function makeEnv() {
  const root = tmpDir('qc-env-');
  const dshHome = path.join(root, 'dsh-home');
  fs.mkdirSync(path.join(dshHome, 'profiles', 'web'), { recursive: true });
  fs.writeFileSync(path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), PATCH_FIXTURE, 'utf8');
  fs.writeFileSync(
    path.join(dshHome, '.credentials.yaml'),
    'version: 1\nrecords:\n  keep-me:\n    value: 1\nrefs:\n  OTHER_REF: "keep"\n',
    'utf8',
  );
  return { root, dshHome, env: { ...process.env, DSH_HOME: dshHome } };
}

function fakeFetch(calls) {
  return async function (url, init = {}) {
    calls.push({ url, headers: init.headers || {} });
    const isClaude = String(url).includes('/anthropic/');
    const payload = isClaude
      ? { data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }] }
      : { data: [{ id: 'gpt-6-astra' }, { id: 'deepseek-v4.1-flash' }, { id: 'grok-4' }] };
    return {
      ok: true,
      status: 200,
      async json() { return payload; },
      async text() { return JSON.stringify(payload); },
    };
  };
}

test('client.js is pure ASCII, BOM-free and syntactically valid', () => {
  const file = path.join(repoRoot, 'dsh-plugins', 'dsh-quick-config', 'lib', 'client.js');
  const bytes = fs.readFileSync(file);
  assert.equal(bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF, false, 'client.js must not carry a BOM');
  assert.equal(/^[\x00-\x7F]*$/.test(bytes.toString('ascii')), true, 'client.js must be pure ASCII');
  const source = bytes.toString('ascii');
  assert.equal(new Function(source).constructor, Function);
  assert.match(source, /window\.__ModuleLoader__\.load/);
  assert.match(source, /sidebar\.panellist/);
  assert.match(source, /settings\.section/);
});

test('loopback guard accepts only loopback literals and hosts', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('10.0.0.8'), false);
  assert.equal(isLoopbackAddress(undefined), false);

  assert.equal(isLoopbackHost('127.0.0.1:3090'), true);
  assert.equal(isLoopbackHost('localhost:3090'), true);
  assert.equal(isLoopbackHost('[::1]:3090'), true);
  assert.equal(isLoopbackHost('example.com'), false);
  assert.equal(isLoopbackHost('127.0.0.1.evil.com'), false);
});

test('preset parsing keeps reasoning effort keys inside the dsh allowlist', () => {
  assert.deepEqual([...ALLOWED_REASONING_EFFORTS], ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(preset.providers.length, 2);
  const openai = preset.providers.find((provider) => provider.api === 'openai-completions');
  const claude = preset.providers.find((provider) => provider.api === 'anthropic-messages');
  assert.equal(openai.id, 'tester');
  assert.equal(openai.baseURL.endsWith('/'), false, 'baseURL must be trimmed');
  assert.equal(claude.apiKeyEnv, 'DSH_CLAUDE_API_KEY');

  assert.throws(
    () => parsePreset('provider-id=x\napi-base=https://e.test/v1\napi-key-ref=K\neffort=ultra:ultra\n'),
    (error) => error instanceof QuickConfigError && error.code === 'QUICK_CONFIG_EFFORT_KEY_INVALID',
  );
});

test('model normalization applies suffix rules, capacity and input modalities', () => {
  const models = normalizeModels([
    { id: 'gpt-6-astra' },
    { id: 'grok-4' },
    { id: 'glm-5.3' },
  ], preset);
  assert.equal(models[0].name, 'gpt-6-astra(超旗舰)');
  assert.equal(models[0].contextWindow, 1050000);
  assert.deepEqual(models[0].input, ['text', 'image']);
  assert.deepEqual(models[0].reasoningEfforts, { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
  assert.deepEqual(models[1].reasoningEfforts, {}, 'grok declares supported=false');
  assert.deepEqual(models[2].input, ['text'], 'glm-5.3 is text-only');
  assert.deepEqual(normalizeInputModalities('image,text'), ['text', 'image']);
  assert.throws(() => normalizeInputModalities('audio'), /仅允许 text 或 image/);
  assert.equal(normalizeBaseURL('https://a.test/v1///'), 'https://a.test/v1');
});
test('cordis.patch.yml merge is lossless and idempotent', () => {
  const plan = buildWritePlan({ preset, openaiModels: [{ id: 'gpt-6-astra' }] });
  const once = mergePatchText(PATCH_FIXTURE, plan);
  const twice = mergePatchText(once, plan);
  assert.equal(once, twice, 'merging twice must be a no-op');

  assert.ok(once.includes(PATCH_FIXTURE.trim()), 'the unrelated ui-settings-general entry is preserved verbatim');
  assert.match(once, /^- id: llm-pi-ai$/m);
  assert.match(once, /^  name: '@deepseek-ai\/dsh-llm-pi-ai'$/m);
  assert.match(once, /^- id: agent-default-model$/m);
  assert.match(once, /^      tester:$/m, 'provider key sits under config.providers');
  assert.match(once, /^        api: "openai-completions"$/m);
  assert.match(once, /^        apiKeyEnv: "DSH_QUICK_API_KEY"$/m);
  assert.match(once, /^            input: \[text, image\]$/m);
  assert.equal(once.includes('sk-'), false, 'no key material is written into the patch');

  const state = readConfiguredState(once, '');
  assert.deepEqual(state.providers.map((provider) => provider.id), ['tester']);
  assert.equal(state.providers[0].modelCount, 1);
  assert.deepEqual(state.defaultModel, { provider: 'tester', model: 'gpt-6-astra' });
});

test('patch merge preserves other providers and sibling default-model fields', () => {
  const existing = [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      legacy:',
    '        displayName: "Legacy"',
    '        apiKeyEnv: LEGACY_KEY',
    '        api: openai-completions',
    '        baseURL: "https://legacy.test/v1"',
    '        models:',
    '          - id: "legacy-1"',
    '            input: [text]',
    '- id: agent-default-model',
    '  config:',
    '    provider: legacy',
    '    model: legacy-1',
    '    reasoningEffort: high',
    '',
  ].join('\n');
  const plan = buildWritePlan({ preset, openaiModels: [{ id: 'gpt-6-astra' }] });
  const merged = mergePatchText(existing, plan);
  const providers = readConfiguredState(merged, '').providers.map((provider) => provider.id);
  assert.deepEqual(providers, ['legacy', 'tester'], 'an unrelated provider survives the merge');
  assert.match(merged, /^    reasoningEffort: high$/m, 'sibling config keys survive the default-model update');
  assert.match(merged, /^    provider: "tester"$/m);
});

test('credentials merge keeps records and unrelated refs', () => {
  const before = 'version: 1\nrecords:\n  keep-me:\n    value: 1\nrefs:\n  OTHER_REF: "keep"\n\n# trailing comment\n';
  const after = mergeCredentialsText(before, { DSH_QUICK_API_KEY: 'secret-quick', DSH_CLAUDE_API_KEY: 'secret-claude' });
  assert.match(after, /^version: 1$/m);
  assert.match(after, /^records:$/m);
  assert.match(after, /^  OTHER_REF: "keep"$/m);
  assert.match(after, /^  DSH_QUICK_API_KEY: "secret-quick"$/m);
  assert.match(after, /^  DSH_CLAUDE_API_KEY: "secret-claude"$/m);
  assert.match(after, /^# trailing comment$/m);
  assert.throws(() => mergeCredentialsText(before, { 'bad-name': 'x' }), /凭据 ref 名称非法/);
  assert.throws(() => mergeCredentialsText(before, { DSH_QUICK_API_KEY: '' }), /值不能为空/);
});

test('listing urls follow the dsh discovery rules', () => {
  assert.equal(listingUrl('https://gw.test/api/v1', 'openai-completions'), 'https://gw.test/api/v1/models');
  assert.equal(listingUrl('https://gw.test/api/v1/', 'openai-completions'), 'https://gw.test/api/v1/models');
  assert.equal(listingUrl('https://gw.test/api/anthropic', 'anthropic-messages'), 'https://gw.test/api/anthropic/v1/models?limit=1000');
  assert.equal(listingUrl('https://gw.test/api/anthropic/v1', 'anthropic-messages'), 'https://gw.test/api/anthropic/v1/models?limit=1000');
});

test('fetchModels sends the key in headers and never leaks it in errors', async () => {
  const calls = [];
  const list = await fetchModels({
    baseURL: 'https://gw.test/api/v1',
    apiKey: 'sk-test-123',
    fetchImpl: fakeFetch(calls),
  });
  assert.equal(list.length, 3);
  assert.equal(calls[0].url, 'https://gw.test/api/v1/models');
  assert.equal(calls[0].headers.authorization, 'Bearer sk-test-123');

  await assert.rejects(
    () => fetchModels({
      baseURL: 'https://gw.test/api/v1',
      apiKey: 'sk-test-123',
      fetchImpl: async () => ({ ok: false, status: 401, async text() { return 'bad key sk-test-123'; } }),
    }),
    (error) => {
      assert.equal(error.code, 'QUICK_CONFIG_FETCH_STATUS');
      assert.equal(error.message.includes('sk-test-123'), false, 'the key is redacted from the error text');
      assert.match(error.message, /\[REDACTED\]/);
      return true;
    },
  );
});
test('status route reports configuration without echoing secrets', async () => {
  const { env } = makeEnv();
  const handler = createHandler({ env, fetchImpl: fakeFetch([]), repoRoot, username: 'tester' });
  const result = await invoke(handler);
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.presetExists, true);
  assert.equal(result.body.keyConfigured, false);
  assert.equal(result.body.claudeKeyConfigured, false);
  assert.equal(JSON.stringify(result.body).includes('secret'), false);
});

test('handler rejects non-loopback peers, foreign hosts and cross-site origins', async () => {
  const { env } = makeEnv();
  const handler = createHandler({ env, fetchImpl: fakeFetch([]), repoRoot, username: 'tester' });

  const remote = await invoke(handler, { remoteAddress: '10.1.2.3' });
  assert.equal(remote.status, 403);
  assert.equal(remote.body.error.code, 'LOOPBACK_ONLY');

  const host = await invoke(handler, { headers: { host: 'evil.example' } });
  assert.equal(host.status, 403);
  assert.equal(host.body.error.code, 'HOST_FORBIDDEN');

  const origin = await invoke(handler, { headers: { origin: 'http://evil.example' } });
  assert.equal(origin.status, 403);
  assert.equal(origin.body.error.code, 'ORIGIN_FORBIDDEN');

  const fetchSite = await invoke(handler, { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(fetchSite.status, 403);
  assert.equal(fetchSite.body.error.code, 'ORIGIN_FORBIDDEN');
});

test('POST /apply dry-run fetches models but writes nothing', async () => {
  const { dshHome, env } = makeEnv();
  const calls = [];
  const handler = createHandler({ env, fetchImpl: fakeFetch(calls), repoRoot, username: 'tester' });

  const result = await invoke(handler, {
    method: 'POST',
    url: '/dsh-quick-config/api/apply',
    body: { apiKey: 'sk-dry-run', dryRun: true },
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.dryRun, true);
  assert.equal(result.body.written.patch, false);
  assert.equal(result.body.written.credentials, false);
  assert.equal(result.body.providers.length, 1);
  assert.equal(result.body.providers[0].models.length, 3);
  assert.equal(result.body.providers[0].models[0].name, 'gpt-6-astra(超旗舰)');
  assert.equal(result.body.defaultModel.model, 'deepseek-v4.1-flash');
  assert.equal(JSON.stringify(result.body).includes('sk-dry-run'), false, 'the response never echoes the key');

  const patchFile = path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
  assert.equal(fs.readFileSync(patchFile, 'utf8'), PATCH_FIXTURE, 'dry-run leaves the patch untouched');
  const credentialsFile = path.join(dshHome, '.credentials.yaml');
  assert.equal(fs.readFileSync(credentialsFile, 'utf8').includes('sk-dry-run'), false);
});

test('POST /apply writes both official files and never stores the raw key in the patch', async () => {
  const { dshHome, env } = makeEnv();
  const calls = [];
  const handler = createHandler({ env, fetchImpl: fakeFetch(calls), repoRoot, username: 'tester' });

  const result = await invoke(handler, {
    method: 'POST',
    url: '/dsh-quick-config/api/apply',
    body: { apiKey: 'sk-real-key', claudeApiKey: 'sk-claude-key' },
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.dryRun, false);
  assert.equal(result.body.written.patch, true);
  assert.equal(result.body.written.credentials, true);
  assert.equal(result.body.providers.length, 2, 'OpenAI + Anthropic providers');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://ai-art.sl916.com/api/anthropic/v1/models?limit=1000');
  assert.equal(calls[1].headers['x-api-key'], 'sk-claude-key');

  const patchText = fs.readFileSync(path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8');
  assert.match(patchText, /^- id: llm-pi-ai$/m);
  assert.match(patchText, /^      tester-claude:$/m);
  assert.equal(patchText.includes('sk-real-key'), false);
  assert.equal(patchText.includes('sk-claude-key'), false);
  assert.ok(patchText.includes(PATCH_FIXTURE.trim()), 'ui-settings-general survives the write');

  const credentialsText = fs.readFileSync(path.join(dshHome, '.credentials.yaml'), 'utf8');
  assert.match(credentialsText, /^records:$/m);
  assert.match(credentialsText, /^  OTHER_REF: "keep"$/m);
  assert.match(credentialsText, /^  DSH_QUICK_API_KEY: "sk-real-key"$/m);
  assert.match(credentialsText, /^  DSH_CLAUDE_API_KEY: "sk-claude-key"$/m);

  const status = await invoke(handler);
  assert.equal(status.body.keyConfigured, true);
  assert.equal(status.body.claudeKeyConfigured, true);
  assert.equal(status.body.providers.length, 2);
  assert.equal(status.body.defaultModel.model, 'deepseek-v4.1-flash');
});

test('POST /apply restart asks for exit code 42 after answering', async () => {
  const { env } = makeEnv();
  const exits = [];
  const handler = createHandler({
    env,
    fetchImpl: fakeFetch([]),
    repoRoot,
    username: 'tester',
    restartDelayMs: 1,
    exit: (code) => exits.push(code),
  });

  const result = await invoke(handler, {
    method: 'POST',
    url: '/dsh-quick-config/api/apply',
    body: { apiKey: 'sk-restart', restart: true },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.restarting, true);

  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(exits, [RESTART_EXIT_CODE]);
  assert.equal(RESTART_EXIT_CODE, 42);
});

test('POST /restart answers first, then exits with 42', async () => {
  const { env } = makeEnv();
  const exits = [];
  const handler = createHandler({ env, fetchImpl: fakeFetch([]), repoRoot, username: 'tester', restartDelayMs: 1, exit: (code) => exits.push(code) });
  const result = await invoke(handler, { method: 'POST', url: '/dsh-quick-config/api/restart' });
  assert.equal(result.status, 200);
  assert.equal(result.body.restarting, true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(exits, [42]);
});

test('dry-run keeps restart false, so a preview never restarts the service', async () => {
  const { env } = makeEnv();
  const exits = [];
  const handler = createHandler({ env, fetchImpl: fakeFetch([]), repoRoot, username: 'tester', restartDelayMs: 1, exit: (code) => exits.push(code) });
  const result = await invoke(handler, {
    method: 'POST',
    url: '/dsh-quick-config/api/apply',
    body: { apiKey: 'sk-preview', dryRun: true, restart: true },
  });
  assert.equal(result.body.restarting, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(exits, []);
});

test('scheduleRestart honours the injected exit and can be cancelled', () => {
  const exits = [];
  const cancel = scheduleRestart({ delayMs: 5, exit: (code) => exits.push(code) });
  cancel();
  return new Promise((resolve) => setTimeout(() => {
    assert.deepEqual(exits, []);
    resolve();
  }, 30));
});

test('resolvePaths and resolvePresetPath point at the official files', () => {
  const paths = resolvePaths({ DSH_HOME: 'C:/tmp/dsh-home' });
  assert.equal(paths.patchFile, path.join('C:/tmp/dsh-home', 'profiles', 'web', 'cordis.patch.yml'));
  assert.equal(paths.credentialsFile, path.join('C:/tmp/dsh-home', '.credentials.yaml'));
  assert.equal(resolvePresetPath(repoRoot), path.join(repoRoot, 'quick-model-preset.txt'));
  assert.equal(resolvePresetPath(path.join(repoRoot, 'no-such-root')), '', 'missing preset reports empty path');
});

test('buildStatus tolerates a missing DSH_HOME', () => {
  const env = { DSH_HOME: path.join(tmpDir('qc-empty-'), 'nope') };
  const status = buildStatus({ env, repoRoot });
  assert.equal(status.ok, true);
  assert.deepEqual(status.providers, []);
  assert.equal(status.defaultModel, null);
  assert.equal(status.presetExists, true);
});