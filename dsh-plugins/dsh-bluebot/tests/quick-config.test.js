import test from 'node:test';
import assert from 'node:assert/strict';

import {
  QuickConfigError,
  generateProvidersYaml,
  normalizeInputModalities,
  parseQuickModelPreset,
  parseCredentialRefs,
  updateCredentialsRefs,
} from '../lib/quick-config.js';

const presetText = `
provider-id={{WINDOWS_USERNAME}}
display-name={{WINDOWS_USERNAME}} Gateway
api-base=https://example.com/v1///
api-protocol=openai-completions
api-key-ref=DSH_QUICK_API_KEY
compat-supports-developer-role=false
rule=contains=vision-model|suffix=(视觉)
capacity-default=context=256K|max-output=32K
effort=low:low
effort=medium:medium
effort-override=contains=no-reasoning|supported=false
image=contains=vision-model|supported=true
default-model-prefer=contains=vision-model
`;

test('quick-config: parses provider fields, rules, capacities and reasoning keys', () => {
  const config = parseQuickModelPreset(presetText, { username: 'alice' });
  assert.equal(config.providers.length, 1);
  const provider = config.providers[0];
  assert.equal(provider.id, 'alice');
  assert.equal(provider.displayName, 'alice Gateway');
  assert.equal(provider.baseURL, 'https://example.com/v1');
  assert.equal(provider.apiKeyRef, 'DSH_QUICK_API_KEY');
  assert.equal(config.rules[0].suffix, '(视觉)');
  assert.equal(config.capacityDefault.context, '256K');
  assert.deepEqual(config.efforts, { low: 'low', medium: 'medium' });
  assert.equal(config.defaultModelPrefer[0].contains, 'vision-model');
});

test('quick-config: malformed effort keys and input modalities are rejected', () => {
  assert.throws(
    () => parseQuickModelPreset('provider-id=x\napi-base=https://x.test\napi-protocol=openai-completions\napi-key-ref=K\neffort=ultra:ultra', { username: 'u' }),
    (error) => error instanceof QuickConfigError && error.code === 'QUICK_CONFIG_EFFORT_KEY_INVALID',
  );
  assert.throws(() => normalizeInputModalities(['text', 'audio']), QuickConfigError);
  assert.deepEqual(normalizeInputModalities('image'), ['text', 'image']);
  assert.deepEqual(normalizeInputModalities('[text, image]'), ['text', 'image']);
});

test('quick-config: provider YAML only references apiKeyEnv and writes explicit input arrays', () => {
  const config = parseQuickModelPreset(presetText, { username: 'alice' });
  const yaml = generateProvidersYaml(config, [
    { id: 'vision-model', name: 'Vision', apiKey: 'sk-plaintext-never-export' },
    { id: 'plain-model', name: 'Plain' },
  ]);
  assert.match(yaml, /^llm-pi-ai:/);
  assert.match(yaml, /providers:/);
  assert.match(yaml, /apiKeyEnv: "DSH_QUICK_API_KEY"/);
  assert.match(yaml, /input: \[text, image\]/);
  assert.match(yaml, /input: \[text\]/);
  assert.match(yaml, /contextWindow: 256000/);
  assert.equal(yaml.includes('sk-plaintext-never-export'), false);
  assert.equal(yaml.includes('apiKey:'), false);
});

test('quick-config: credentials refs are updated without dropping unrelated YAML', () => {
  const existing = 'version: 1\nrefs:\n  OLD_KEY: "old"\nsettings:\n  enabled: true\n';
  const updated = updateCredentialsRefs(existing, { OLD_KEY: 'new', NEW_KEY: 'secret-value' });
  assert.match(updated, /version: 1/);
  assert.match(updated, /settings:/);
  assert.match(updated, /enabled: true/);
  assert.deepEqual(parseCredentialRefs(updated), { OLD_KEY: 'new', NEW_KEY: 'secret-value' });
  const second = updateCredentialsRefs(updated, 'NEW_KEY', 'rotated');
  assert.equal(parseCredentialRefs(second).NEW_KEY, 'rotated');
});
test('quick-config: object credentials update preserves unrelated top-level settings', () => {
  const output = updateCredentialsRefs({ version: 1, refs: { A: 'a' }, settings: { enabled: true } }, { B: 'b' });
  assert.match(output, /version: 1/);
  assert.match(output, /settings:/);
  assert.equal(parseCredentialRefs(output).A, 'a');
  assert.equal(parseCredentialRefs(output).B, 'b');
});