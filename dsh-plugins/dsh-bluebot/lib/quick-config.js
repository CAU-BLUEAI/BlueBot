import os from 'node:os';

export class QuickConfigError extends Error {
  constructor(message, code = 'QUICK_CONFIG_INVALID', details = undefined) {
    super(message);
    this.name = 'QuickConfigError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const ALLOWED_REASONING_EFFORTS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  throw new QuickConfigError(`无效布尔值: ${value}`, 'QUICK_CONFIG_BOOLEAN_INVALID');
}

function splitPipe(value) {
  return String(value ?? '').split('|').map((part) => part.trim()).filter(Boolean);
}

function parseFieldList(value) {
  const fields = {};
  for (const part of splitPipe(value)) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    fields[part.slice(0, index).trim().toLowerCase()] = part.slice(index + 1).trim();
  }
  return fields;
}

function normalizeBaseURL(value) {
  const text = String(value ?? '').trim().replace(/\/+$/u, '');
  if (!text) throw new QuickConfigError('api-base 不能为空', 'QUICK_CONFIG_BASE_URL_INVALID');
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new QuickConfigError('api-base 不是有效 URL', 'QUICK_CONFIG_BASE_URL_INVALID');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new QuickConfigError('api-base 仅支持 HTTP/HTTPS', 'QUICK_CONFIG_BASE_URL_INVALID');
  }
  return text;
}

function replaceUsernamePlaceholder(value, username) {
  return typeof value === 'string' ? value.replaceAll('{{WINDOWS_USERNAME}}', username) : value;
}

function parseEffortPair(value, fieldName = 'effort') {
  const index = String(value ?? '').indexOf(':');
  if (index <= 0) throw new QuickConfigError(`${fieldName} 格式必须为 key:value`, 'QUICK_CONFIG_EFFORT_INVALID');
  const key = String(value).slice(0, index).trim();
  const mapped = String(value).slice(index + 1).trim();
  if (!ALLOWED_REASONING_EFFORTS.includes(key)) {
    throw new QuickConfigError(`reasoningEfforts 不允许键 ${key}`, 'QUICK_CONFIG_EFFORT_KEY_INVALID', { key });
  }
  if (!mapped) throw new QuickConfigError('reasoningEfforts 映射值不能为空', 'QUICK_CONFIG_EFFORT_INVALID');
  return [key, mapped];
}

function parseEffortLevels(value) {
  const levels = {};
  for (const pair of String(value ?? '').split(',')) {
    if (!pair.trim()) continue;
    const [key, mapped] = parseEffortPair(pair.trim(), 'effort-override levels');
    levels[key] = mapped;
  }
  return levels;
}

export function normalizeInputModalities(value, options = {}) {
  if (value === undefined || value === null || value === '') {
    return options.defaultImage ? ['text', 'image'] : ['text'];
  }
  if (typeof value === 'boolean') return value ? ['text', 'image'] : ['text'];
  let tokens;
  if (Array.isArray(value)) {
    tokens = value.map((item) => String(item).trim().toLowerCase()).filter(Boolean);
  } else {
    tokens = String(value).trim().replace(/^\[|\]$/g, '').split(/[,;\s]+/).map((item) => item.trim().toLowerCase()).filter(Boolean);
  }
  for (const token of tokens) {
    if (!['text', 'image'].includes(token)) {
      throw new QuickConfigError(`input 仅允许 text 或 image，收到 ${token}`, 'QUICK_CONFIG_INPUT_INVALID');
    }
  }
  const hasImage = tokens.includes('image');
  return hasImage ? ['text', 'image'] : ['text'];
}

export function normalizeReasoningEfforts(efforts) {
  if (efforts === undefined || efforts === null) return {};
  const result = {};
  if (Array.isArray(efforts)) {
    for (const pair of efforts) {
      const [key, value] = parseEffortPair(pair);
      result[key] = value;
    }
    return result;
  }
  if (typeof efforts !== 'object') throw new QuickConfigError('reasoningEfforts 必须是对象', 'QUICK_CONFIG_EFFORT_INVALID');
  for (const [key, value] of Object.entries(efforts)) {
    if (!ALLOWED_REASONING_EFFORTS.includes(key)) {
      throw new QuickConfigError(`reasoningEfforts 不允许键 ${key}`, 'QUICK_CONFIG_EFFORT_KEY_INVALID', { key });
    }
    if (value === undefined || value === null || String(value).trim() === '') {
      throw new QuickConfigError('reasoningEfforts 映射值不能为空', 'QUICK_CONFIG_EFFORT_INVALID');
    }
    result[key] = String(value);
  }
  return result;
}

function providerHolder(providers, prefix) {
  const key = prefix || 'default';
  if (!providers[key]) providers[key] = { prefix };
  return providers[key];
}

function parseProviderLine(fields, providers, prefix, root) {
  const provider = providerHolder(providers, prefix);
  if (fields.id !== undefined) provider.id = fields.id;
  if (fields['provider-id'] !== undefined) provider.id = fields['provider-id'];
  if (fields['display-name'] !== undefined) provider.displayName = fields['display-name'];
  if (fields.name !== undefined) provider.displayName = fields.name;
  if (fields['api-base'] !== undefined) provider.baseURL = fields['api-base'];
  if (fields.baseurl !== undefined) provider.baseURL = fields.baseurl;
  if (fields['api-protocol'] !== undefined) provider.apiProtocol = fields['api-protocol'];
  if (fields.protocol !== undefined) provider.apiProtocol = fields.protocol;
  if (fields['api-key-ref'] !== undefined) provider.apiKeyRef = fields['api-key-ref'];
  if (fields['apikeyenv'] !== undefined) provider.apiKeyRef = fields.apikeyenv;
  if (fields['force-adaptive-thinking'] !== undefined) provider.forceAdaptiveThinking = parseBoolean(fields['force-adaptive-thinking'], false);
  if (fields['compat-supports-developer-role'] !== undefined) provider.compatSupportsDeveloperRole = parseBoolean(fields['compat-supports-developer-role'], false);
  if (fields.input !== undefined) provider.input = normalizeInputModalities(fields.input);
  if (root.modelApiKey !== undefined) delete provider.modelApiKey;
}

export function parseQuickModelPreset(content, options = {}) {
  const text = String(content ?? '').replace(/^\uFEFF/u, '');
  const username = String(options.username ?? options.windowsUsername ?? process.env.USERNAME ?? os.userInfo().username ?? 'user');
  const providers = {};
  const result = {
    username,
    providers,
    rules: [],
    capacities: [],
    capacityDefault: null,
    efforts: {},
    effortOverrides: [],
    images: [],
    imageDefault: false,
    defaultModelPrefer: [],
    compatSupportsDeveloperRole: false,
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = replaceUsernamePlaceholder(rawLine, username).trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim().toLowerCase();
    const value = line.slice(equals + 1).trim();
    if (key === 'provider-id') parseProviderLine({ id: value }, providers, '', result);
    else if (key === 'display-name') parseProviderLine({ 'display-name': value }, providers, '', result);
    else if (key === 'api-base') parseProviderLine({ 'api-base': value }, providers, '', result);
    else if (key === 'api-protocol') parseProviderLine({ 'api-protocol': value }, providers, '', result);
    else if (key === 'api-key-ref') parseProviderLine({ 'api-key-ref': value }, providers, '', result);
    else if (key === 'compat-supports-developer-role') result.compatSupportsDeveloperRole = parseBoolean(value, false);
    else if (key === 'rule') {
      const fields = parseFieldList(value);
      if (!fields.contains || fields.suffix === undefined) throw new QuickConfigError('rule 必须包含 contains 和 suffix', 'QUICK_CONFIG_RULE_INVALID');
      result.rules.push({ contains: fields.contains, suffix: fields.suffix });
    } else if (key === 'capacity') {
      const fields = parseFieldList(value);
      if (!fields.contains || !fields.context) throw new QuickConfigError('capacity 必须包含 contains 和 context', 'QUICK_CONFIG_CAPACITY_INVALID');
      result.capacities.push({ contains: fields.contains, context: fields.context, maxOutput: fields['max-output'] ?? null, raw: value });
    } else if (key === 'capacity-default') {
      const fields = parseFieldList(value);
      result.capacityDefault = { context: fields.context ?? null, maxOutput: fields['max-output'] ?? null, raw: value };
    } else if (key === 'effort') {
      const [effortKey, mapped] = parseEffortPair(value);
      result.efforts[effortKey] = mapped;
    } else if (key === 'effort-override') {
      const fields = parseFieldList(value);
      if (!fields.contains) throw new QuickConfigError('effort-override 必须包含 contains', 'QUICK_CONFIG_EFFORT_INVALID');
      const override = { contains: fields.contains, supported: true, levels: {} };
      if (fields.supported !== undefined) override.supported = parseBoolean(fields.supported, true);
      if (fields.levels !== undefined) override.levels = parseEffortLevels(fields.levels);
      result.effortOverrides.push(override);
    } else if (key === 'image') {
      const fields = parseFieldList(value);
      if (!fields.contains) throw new QuickConfigError('image 必须包含 contains', 'QUICK_CONFIG_IMAGE_INVALID');
      result.images.push({ contains: fields.contains, supported: parseBoolean(fields.supported, false) });
    } else if (key === 'image-default') {
      result.imageDefault = parseBoolean(value, false);
    } else if (key === 'default-model-prefer') {
      const fields = parseFieldList(value);
      if (fields.contains) result.defaultModelPrefer.push({ contains: fields.contains });
    } else if (key.endsWith('-provider-id')) {
      const prefix = key.slice(0, -'-provider-id'.length);
      parseProviderLine({ id: value }, providers, prefix, result);
    } else if (key.endsWith('-display-name')) {
      const prefix = key.slice(0, -'-display-name'.length);
      parseProviderLine({ 'display-name': value }, providers, prefix, result);
    } else if (key.endsWith('-api-base')) {
      const prefix = key.slice(0, -'-api-base'.length);
      parseProviderLine({ 'api-base': value }, providers, prefix, result);
    } else if (key.endsWith('-api-protocol')) {
      const prefix = key.slice(0, -'-api-protocol'.length);
      parseProviderLine({ 'api-protocol': value }, providers, prefix, result);
    } else if (key.endsWith('-api-key-ref')) {
      const prefix = key.slice(0, -'-api-key-ref'.length);
      parseProviderLine({ 'api-key-ref': value }, providers, prefix, result);
    } else if (key.endsWith('-force-adaptive-thinking')) {
      const prefix = key.slice(0, -'-force-adaptive-thinking'.length);
      parseProviderLine({ 'force-adaptive-thinking': value }, providers, prefix, result);
    }
  }

  result.providers = Object.values(providers).map((provider) => ({
    id: String(provider.id ?? '').trim(),
    displayName: String(provider.displayName ?? provider.id ?? '').trim(),
    baseURL: normalizeBaseURL(provider.baseURL),
    apiProtocol: String(provider.apiProtocol ?? 'openai-completions').trim(),
    apiKeyRef: String(provider.apiKeyRef ?? '').trim(),
    forceAdaptiveThinking: Boolean(provider.forceAdaptiveThinking),
    compatSupportsDeveloperRole: provider.compatSupportsDeveloperRole ?? result.compatSupportsDeveloperRole,
    input: normalizeInputModalities(provider.input, { defaultImage: result.imageDefault }),
  }));
  return validateQuickConfig(result);
}

export function validateQuickConfig(config) {
  if (!config || typeof config !== 'object') throw new QuickConfigError('快速配置必须是对象', 'QUICK_CONFIG_INVALID');
  const providers = Array.isArray(config.providers) ? config.providers : [];
  if (!providers.length) throw new QuickConfigError('至少需要一个 Provider', 'QUICK_CONFIG_PROVIDER_REQUIRED');
  for (const provider of providers) {
    if (!provider.id || provider.id.includes('\n') || provider.id.includes('\r')) throw new QuickConfigError('Provider id 非法', 'QUICK_CONFIG_PROVIDER_INVALID');
    if (!provider.apiKeyRef || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(provider.apiKeyRef)) {
      throw new QuickConfigError('api-key-ref 必须是合法环境变量名', 'QUICK_CONFIG_API_KEY_REF_INVALID');
    }
    provider.baseURL = normalizeBaseURL(provider.baseURL);
    provider.apiProtocol = String(provider.apiProtocol ?? '').trim();
    if (!provider.apiProtocol) throw new QuickConfigError('api-protocol 不能为空', 'QUICK_CONFIG_PROTOCOL_INVALID');
    provider.displayName = String(provider.displayName ?? provider.id);
    provider.input = normalizeInputModalities(provider.input, { defaultImage: Boolean(config.imageDefault) });
  }
  config.efforts = normalizeReasoningEfforts(config.efforts);
  for (const override of config.effortOverrides ?? []) override.levels = normalizeReasoningEfforts(override.levels);
  return config;
}
function parseCapacityValue(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim().toUpperCase();
  const match = /^(\d+(?:\.\d+)?)([KM])?$/.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  const multiplier = match[2] === 'M' ? 1_000_000 : match[2] === 'K' ? 1_000 : 1;
  return Math.round(amount * multiplier);
}

function matchContains(rules, text) {
  const normalized = String(text ?? '').toLowerCase();
  return [...(rules ?? [])].find((rule) => normalized.includes(String(rule.contains ?? '').toLowerCase())) ?? null;
}

function capacityFor(preset, model) {
  const probe = `${model.id ?? ''} ${model.displayName ?? model.name ?? ''}`;
  const match = matchContains(preset.capacities, probe);
  if (match) return match;
  return preset.capacityDefault ? { ...preset.capacityDefault, contains: null } : { context: null, maxOutput: null };
}

function inputForModel(preset, model) {
  if (model.input !== undefined) return normalizeInputModalities(model.input);
  const probe = `${model.id ?? ''} ${model.displayName ?? model.name ?? ''}`;
  const image = matchContains(preset.images, probe);
  return normalizeInputModalities(undefined, { defaultImage: image ? Boolean(image.supported) : Boolean(preset.imageDefault) });
}

function effortsForModel(preset, model) {
  if (model.reasoningEfforts !== undefined) return normalizeReasoningEfforts(model.reasoningEfforts);
  const probe = `${model.id ?? ''} ${model.displayName ?? model.name ?? ''}`;
  const override = matchContains(preset.effortOverrides, probe);
  if (override) {
    if (override.supported === false) return {};
    return normalizeReasoningEfforts(override.levels ?? {});
  }
  return normalizeReasoningEfforts(preset.efforts ?? {});
}

export function normalizeModels(models, preset) {
  if (!Array.isArray(models)) return [];
  const output = [];
  for (const raw of models) {
    const model = typeof raw === 'string' ? { id: raw } : raw;
    if (!model || typeof model !== 'object') continue;
    const id = String(model.id ?? model.model ?? model.name ?? '').trim();
    if (!id) continue;
    const displayName = String(model.displayName ?? model.display_name ?? model.name ?? id).trim();
    const capacity = capacityFor(preset, { ...model, id, displayName });
    const contextWindow = parseCapacityValue(model.contextWindow ?? model.context_window ?? model.context_length ?? capacity.context);
    const maxTokens = parseCapacityValue(model.maxTokens ?? model.max_tokens ?? model.max_output ?? capacity.maxOutput);
    const record = {
      id,
      name: displayName,
      input: inputForModel(preset, { ...model, id, displayName }),
      reasoningEfforts: effortsForModel(preset, { ...model, id, displayName }),
    };
    if (contextWindow !== null) record.contextWindow = contextWindow;
    if (maxTokens !== null) record.maxTokens = maxTokens;
    output.push(record);
  }
  return output;
}

function yamlKey(value) {
  const key = String(value);
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) ? key : JSON.stringify(key);
}

function yamlScalar(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value === null || value === undefined) return 'null';
  return JSON.stringify(String(value));
}

function selectModelsForProvider(config, models) {
  if (!Array.isArray(models) || models.length === 0) return normalizeModels(config.defaultModels ?? config.models, config);
  return normalizeModels(models, config);
}

export function generateProvidersYaml(presetOrConfig, models = [], options = {}) {
  if (!Array.isArray(models)) {
    options = models && typeof models === 'object' ? models : {};
    models = options.models ?? [];
  }
  const config = typeof presetOrConfig === 'string'
    ? parseQuickModelPreset(presetOrConfig, options)
    : validateQuickConfig({ ...presetOrConfig });
  const normalizedModels = selectModelsForProvider(config, models);
  const lines = ['llm-pi-ai:', '  providers:'];
  for (const provider of config.providers) {
    const indent = '    ';
    lines.push(`${indent}${yamlKey(provider.id)}:`);
    lines.push(`${indent}  apiKeyEnv: ${yamlScalar(provider.apiKeyRef)}`);
    lines.push(`${indent}  baseURL: ${yamlScalar(provider.baseURL)}`);
    lines.push(`${indent}  apiProtocol: ${yamlScalar(provider.apiProtocol)}`);
    if (provider.displayName) lines.push(`${indent}  name: ${yamlScalar(provider.displayName)}`);
    if (provider.forceAdaptiveThinking) lines.push(`${indent}  forceAdaptiveThinking: true`);
    lines.push(`${indent}  compat:`);
    lines.push(`${indent}    supportsDeveloperRole: ${provider.compatSupportsDeveloperRole ? 'true' : 'false'}`);
    if (!normalizedModels.length) {
      lines.push(`${indent}  models: []`);
      continue;
    }
    lines.push(`${indent}  models:`);
    for (const model of normalizedModels) {
      lines.push(`${indent}    - id: ${yamlScalar(model.id)}`);
      lines.push(`${indent}      name: ${yamlScalar(model.name)}`);
      if (model.contextWindow !== undefined) lines.push(`${indent}      contextWindow: ${yamlScalar(model.contextWindow)}`);
      if (model.maxTokens !== undefined) lines.push(`${indent}      maxTokens: ${yamlScalar(model.maxTokens)}`);
      lines.push(`${indent}      input: [${model.input.join(', ')}]`);
      const efforts = normalizeReasoningEfforts(model.reasoningEfforts ?? {});
      if (Object.keys(efforts).length) {
        lines.push(`${indent}      reasoningEfforts:`);
        for (const [key, value] of Object.entries(efforts)) lines.push(`${indent}        ${yamlKey(key)}: ${yamlScalar(value)}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

export const generateProvidersPatch = generateProvidersYaml;
function parseYamlScalar(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.startsWith('"')) {
    try { return JSON.parse(text); } catch { return text.slice(1, -1); }
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  return text;
}

export function parseCredentialRefs(content) {
  if (content && typeof content === 'object') return { ...(content.refs ?? {}) };
  const lines = String(content ?? '').replace(/^\uFEFF/u, '').split(/\r?\n/);
  const refs = {};
  let inRefs = false;
  for (const line of lines) {
    if (/^refs:\s*\{\s*\}\s*$/.test(line) || /^refs:\s*$/.test(line)) {
      inRefs = true;
      continue;
    }
    if (!inRefs) continue;
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) break;
    const match = /^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/.exec(line);
    if (match) refs[match[1]] = parseYamlScalar(match[2]);
  }
  return refs;
}

export function mergeCredentialRefs(current, updates = {}) {
  const existing = parseCredentialRefs(current);
  const normalizedUpdates = updates && typeof updates === 'object' ? updates : {};
  for (const [key, value] of Object.entries(normalizedUpdates)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new QuickConfigError(`凭据 ref 名称非法: ${key}`, 'QUICK_CONFIG_CREDENTIAL_REF_INVALID');
    if (value === undefined || value === null || String(value) === '') throw new QuickConfigError(`凭据 ref ${key} 的值不能为空`, 'QUICK_CONFIG_CREDENTIAL_VALUE_INVALID');
  }
  return { ...existing, ...normalizedUpdates };
}

export function serializeCredentialRefs(refs) {
  const lines = ['refs:'];
  for (const [key, value] of Object.entries(refs ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new QuickConfigError(`凭据 ref 名称非法: ${key}`, 'QUICK_CONFIG_CREDENTIAL_REF_INVALID');
    lines.push(`  ${key}: ${JSON.stringify(String(value))}`);
  }
  return `${lines.join('\n')}\n`;
}

function replaceRefsBlock(current, merged) {
  const text = String(current ?? '').replace(/^\uFEFF/u, '');
  if (!text.trim()) return serializeCredentialRefs(merged);
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^refs:\s*(\{\s*\})?\s*$/.test(line));
  if (start < 0) return `${text.trimEnd()}\n\n${serializeCredentialRefs(merged)}`;
  let end = start + 1;
  for (; end < lines.length; end += 1) {
    const line = lines[end];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) break;
  }
  const before = lines.slice(0, start).join('\n').trimEnd();
  const after = lines.slice(end).join('\n').trimStart();
  return [before, serializeCredentialRefs(merged).trimEnd(), after].filter(Boolean).join('\n\n') + '\n';
}

function serializeSimpleYaml(value, indent = 0) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}[]`;
    const lines = [];
    for (const item of value) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        lines.push(`${pad}-`);
        lines.push(serializeSimpleYaml(item, indent + 2));
      } else {
        lines.push(`${pad}- ${JSON.stringify(String(item))}`);
      }
    }
    return lines.join('\n');
  }
  if (value && typeof value === 'object') {
    const lines = [];
    for (const [key, child] of Object.entries(value)) {
      if (child && typeof child === 'object') {
        lines.push(`${pad}${yamlKey(key)}:`);
        lines.push(serializeSimpleYaml(child, indent + 2));
      } else {
        lines.push(`${pad}${yamlKey(key)}: ${yamlScalar(child)}`);
      }
    }
    return lines.join('\n');
  }
  return `${pad}${yamlScalar(value)}`;
}
export function updateCredentialsRefs(current, updatesOrName, maybeSecret) {
  const updates = typeof updatesOrName === 'string'
    ? { [updatesOrName]: maybeSecret }
    : (updatesOrName ?? {});
  const merged = mergeCredentialRefs(current, updates);
  if (current && typeof current === 'object') {
    return `${serializeSimpleYaml({ ...current, refs: { ...(current.refs ?? {}), ...merged } }).trimEnd()}
`;
  }
  return replaceRefsBlock(current, merged);
}

export const parsePreset = parseQuickModelPreset;
export const validatePreset = validateQuickConfig;
export const generateProviderPatch = generateProvidersYaml;
export const updateCredentialRefs = updateCredentialsRefs;
export { normalizeBaseURL, parseCapacityValue };

export default {
  parseQuickModelPreset,
  validateQuickConfig,
  normalizeModels,
  generateProvidersYaml,
  generateProvidersPatch,
  updateCredentialsRefs,
};