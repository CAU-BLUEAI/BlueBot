/**
 * dsh-quick-config - 快速模型配置核心（纯函数，无第三方依赖、无网络副作用）。
 *
 * 只做四件事：
 *   1. 解析 quick-model-preset.txt（规则/容量/档位/图片/默认模型偏好）；
 *   2. 把远端模型列表规范成 dsh 0.2.2-rc.2 `llm-pi-ai.providers` 需要的形状；
 *   3. 对 DSH_HOME/profiles/web/cordis.patch.yml 做"按 id 定位、块级替换"的无损合并；
 *   4. 对 DSH_HOME/.credentials.yaml 的 refs 做无损合并（records 等其他内容原样保留）。
 *
 * 本文件不接触明文 Key：Key 只作为参数传入 fetch 头，绝不参与生成文本。
 */
import os from 'node:os';

export class QuickConfigError extends Error {
  constructor(message, code = 'QUICK_CONFIG_INVALID', details = undefined) {
    super(message);
    this.name = 'QuickConfigError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/** dsh llm-pi-ai schema 只接受这些档位键；写错会让整个 provider 校验失败。 */
export const ALLOWED_REASONING_EFFORTS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export const OPENAI_API = 'openai-completions';
export const ANTHROPIC_API = 'anthropic-messages';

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

/** 统一去掉尾部斜杠并校验协议；dsh 侧 baseURL 不带尾斜杠。 */
export function normalizeBaseURL(value, fieldName = 'baseURL') {
  const text = String(value ?? '').trim().replace(/\/+$/u, '');
  if (!text) throw new QuickConfigError(`${fieldName} 不能为空`, 'QUICK_CONFIG_BASE_URL_INVALID');
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new QuickConfigError(`${fieldName} 不是有效 URL`, 'QUICK_CONFIG_BASE_URL_INVALID');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new QuickConfigError(`${fieldName} 仅支持 HTTP/HTTPS`, 'QUICK_CONFIG_BASE_URL_INVALID');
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

/** input 只允许 text / image；空值按默认档位补 [text]。 */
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
  return tokens.includes('image') ? ['text', 'image'] : ['text'];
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

/** 容量：K=千、M=百万、纯数字；无效值返回 null（表示不写该字段）。 */
export function parseCapacityValue(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim().toUpperCase();
  const match = /^(\d+(?:\.\d+)?)([KM])?$/.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  const multiplier = match[2] === 'M' ? 1000000 : match[2] === 'K' ? 1000 : 1;
  return Math.round(amount * multiplier);
}
export function parsePreset(content, options = {}) {
  const text = String(content ?? '').replace(/^\uFEFF/u, '');
  const username = String(options.username ?? options.windowsUsername ?? process.env.USERNAME ?? os.userInfo().username ?? 'user');
  const holders = {};
  const result = {
    username,
    providers: [],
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

  const holder = (prefix) => {
    const key = prefix || 'default';
    if (!holders[key]) holders[key] = { prefix };
    return holders[key];
  };

  const applyField = (prefix, name, value) => {
    const target = holder(prefix);
    if (name === 'id') target.id = value;
    else if (name === 'display-name') target.displayName = value;
    else if (name === 'api-base') target.baseURL = value;
    else if (name === 'api-protocol') target.apiProtocol = value;
    else if (name === 'api-key-ref') target.apiKeyRef = value;
    else if (name === 'force-adaptive-thinking') target.forceAdaptiveThinking = parseBoolean(value, false);
    else if (name === 'compat-supports-developer-role') target.compatSupportsDeveloperRole = parseBoolean(value, false);
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = replaceUsernamePlaceholder(rawLine, username).trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim().toLowerCase();
    const value = line.slice(equals + 1).trim();

    if (key === 'provider-id') applyField('', 'id', value);
    else if (key === 'display-name') applyField('', 'display-name', value);
    else if (key === 'api-base') applyField('', 'api-base', value);
    else if (key === 'api-protocol') applyField('', 'api-protocol', value);
    else if (key === 'api-key-ref') applyField('', 'api-key-ref', value);
    else if (key === 'compat-supports-developer-role') result.compatSupportsDeveloperRole = parseBoolean(value, false);
    else if (key === 'rule') {
      const fields = parseFieldList(value);
      if (!fields.contains || fields.suffix === undefined) throw new QuickConfigError('rule 必须包含 contains 和 suffix', 'QUICK_CONFIG_RULE_INVALID');
      result.rules.push({ contains: fields.contains, suffix: fields.suffix });
    } else if (key === 'capacity') {
      const fields = parseFieldList(value);
      if (!fields.contains || !fields.context) throw new QuickConfigError('capacity 必须包含 contains 和 context', 'QUICK_CONFIG_CAPACITY_INVALID');
      result.capacities.push({ contains: fields.contains, context: fields.context, maxOutput: fields['max-output'] ?? null });
    } else if (key === 'capacity-default') {
      const fields = parseFieldList(value);
      result.capacityDefault = { context: fields.context ?? null, maxOutput: fields['max-output'] ?? null };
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
    } else if (key.endsWith('-provider-id')) applyField(key.slice(0, -'-provider-id'.length), 'id', value);
    else if (key.endsWith('-display-name')) applyField(key.slice(0, -'-display-name'.length), 'display-name', value);
    else if (key.endsWith('-api-base')) applyField(key.slice(0, -'-api-base'.length), 'api-base', value);
    else if (key.endsWith('-api-protocol')) applyField(key.slice(0, -'-api-protocol'.length), 'api-protocol', value);
    else if (key.endsWith('-api-key-ref')) applyField(key.slice(0, -'-api-key-ref'.length), 'api-key-ref', value);
    else if (key.endsWith('-force-adaptive-thinking')) applyField(key.slice(0, -'-force-adaptive-thinking'.length), 'force-adaptive-thinking', value);
  }

  result.providers = Object.values(holders).map((holderValue) => {
    if (!holderValue.id) throw new QuickConfigError('预设缺少 provider-id', 'QUICK_CONFIG_PROVIDER_REQUIRED');
    return {
      id: String(holderValue.id).trim(),
      displayName: String(holderValue.displayName ?? holderValue.id).trim(),
      baseURL: normalizeBaseURL(holderValue.baseURL, 'api-base'),
      api: String(holderValue.apiProtocol ?? OPENAI_API).trim(),
      apiKeyEnv: String(holderValue.apiKeyRef ?? '').trim(),
      forceAdaptiveThinking: Boolean(holderValue.forceAdaptiveThinking),
      compatSupportsDeveloperRole: holderValue.compatSupportsDeveloperRole ?? result.compatSupportsDeveloperRole,
    };
  });

  for (const provider of result.providers) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(provider.apiKeyEnv)) {
      throw new QuickConfigError(`api-key-ref 非法: ${provider.apiKeyEnv}`, 'QUICK_CONFIG_API_KEY_REF_INVALID');
    }
    if (![OPENAI_API, ANTHROPIC_API, 'openai-responses'].includes(provider.api)) {
      throw new QuickConfigError(`不支持的 api-protocol: ${provider.api}`, 'QUICK_CONFIG_PROTOCOL_INVALID');
    }
  }
  return result;
}
function matchContains(rules, text) {
  const normalized = String(text ?? '').toLowerCase();
  return [...(rules ?? [])].find((rule) => normalized.includes(String(rule.contains ?? '').toLowerCase())) ?? null;
}

function probeOf(model) {
  return `${model.id ?? ''} ${model.name ?? ''} ${model.displayName ?? ''}`;
}

function capacityFor(preset, model) {
  const match = matchContains(preset.capacities, probeOf(model));
  if (match) return match;
  return preset.capacityDefault ?? { context: null, maxOutput: null };
}

function inputForModel(preset, model) {
  const image = matchContains(preset.images, probeOf(model));
  const supported = image ? Boolean(image.supported) : Boolean(preset.imageDefault);
  return normalizeInputModalities(undefined, { defaultImage: supported });
}

function effortsForModel(preset, model) {
  const override = matchContains(preset.effortOverrides, probeOf(model));
  if (override) {
    if (override.supported === false) return {};
    return normalizeReasoningEfforts(override.levels ?? {});
  }
  return normalizeReasoningEfforts(preset.efforts ?? {});
}

/** 显示名：命中 rule 就追加档位后缀，未命中保持原样（不写空 name）。 */
function displayNameFor(preset, model) {
  const base = String(model.name ?? model.displayName ?? model.id ?? '').trim();
  const rule = matchContains(preset.rules, probeOf(model));
  return rule ? `${base}${rule.suffix}` : base;
}

/** 把远端模型列表规范成 llm-pi-ai models[]。 */
export function normalizeModels(models, preset) {
  if (!Array.isArray(models)) return [];
  const output = [];
  for (const raw of models) {
    const model = typeof raw === 'string' ? { id: raw } : raw;
    if (!model || typeof model !== 'object') continue;
    const id = String(model.id ?? model.model ?? '').trim();
    if (!id) continue;
    const name = displayNameFor(preset, model);
    const capacity = capacityFor(preset, { id, name });
    const contextWindow = parseCapacityValue(model.contextWindow ?? model.context_window ?? model.context_length ?? capacity.context);
    const maxTokens = parseCapacityValue(model.maxTokens ?? model.max_tokens ?? model.max_output ?? capacity.maxOutput);
    const record = {
      id,
      name,
      input: inputForModel(preset, { id, name }),
      reasoningEfforts: effortsForModel(preset, { id, name }),
    };
    if (contextWindow !== null) record.contextWindow = contextWindow;
    if (maxTokens !== null) record.maxTokens = maxTokens;
    output.push(record);
  }
  return output;
}

/** default-model-prefer 命中列表内第一个；无命中回退列表第一个。 */
export function pickDefaultModel(preset, models) {
  if (!Array.isArray(models) || models.length === 0) return null;
  for (const prefer of preset.defaultModelPrefer ?? []) {
    const hit = models.find((model) => probeOf(model).toLowerCase().includes(String(prefer.contains).toLowerCase()));
    if (hit) return hit;
  }
  return models[0];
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

function unquoteScalar(value) {
  const text = String(value ?? '').trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try { return JSON.parse(text); } catch { return text.slice(1, -1); }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  return text;
}

/** 生成单个 provider 条目（缩进 6 空格，挂在 providers: 下）。 */
export function renderProviderEntry(provider, models) {
  const pad = '      ';
  const lines = [`${pad}${yamlKey(provider.id)}:`];
  if (provider.displayName) lines.push(`${pad}  displayName: ${yamlScalar(provider.displayName)}`);
  if (provider.apiKeyEnv) lines.push(`${pad}  apiKeyEnv: ${yamlScalar(provider.apiKeyEnv)}`);
  lines.push(`${pad}  api: ${yamlScalar(provider.api)}`);
  lines.push(`${pad}  baseURL: ${yamlScalar(provider.baseURL)}`);
  lines.push(`${pad}  compat:`);
  lines.push(`${pad}    supportsDeveloperRole: ${provider.compatSupportsDeveloperRole ? 'true' : 'false'}`);
  if (provider.forceAdaptiveThinking) lines.push(`${pad}    forceAdaptiveThinking: true`);
  if (!models.length) {
    lines.push(`${pad}  models: []`);
    return lines.join('\n');
  }
  lines.push(`${pad}  models:`);
  for (const model of models) {
    lines.push(`${pad}    - id: ${yamlScalar(model.id)}`);
    if (model.name) lines.push(`${pad}      name: ${yamlScalar(model.name)}`);
    if (model.contextWindow !== undefined) lines.push(`${pad}      contextWindow: ${yamlScalar(model.contextWindow)}`);
    if (model.maxTokens !== undefined) lines.push(`${pad}      maxTokens: ${yamlScalar(model.maxTokens)}`);
    lines.push(`${pad}      input: [${model.input.join(', ')}]`);
    const efforts = normalizeReasoningEfforts(model.reasoningEfforts ?? {});
    const keys = Object.keys(efforts);
    if (keys.length) {
      lines.push(`${pad}      reasoningEfforts:`);
      for (const key of keys) lines.push(`${pad}        ${yamlKey(key)}: ${yamlScalar(efforts[key])}`);
    }
  }
  return lines.join('\n');
}
function isBlankOrComment(line) {
  const trimmed = String(line).trim();
  return trimmed === '' || trimmed.startsWith('#');
}

function indentOf(line) {
  return String(line).length - String(line).trimStart().length;
}

/** 顶层 YAML 数组条目：以列 0 的 `- ` 起始。 */
export function splitTopLevelItems(lines) {
  const starts = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (/^-(\s|$)/.test(lines[i])) starts.push(i);
  }
  const items = [];
  for (let k = 0; k < starts.length; k += 1) {
    const start = starts[k];
    const end = k + 1 < starts.length ? starts[k + 1] : lines.length;
    const header = lines[start];
    const match = /^-\s+id:\s*(.+?)\s*$/.exec(header);
    items.push({ start, end, id: match ? unquoteScalar(match[1]) : null, header });
  }
  return items;
}

/** 条目正文结束位置（不含尾随空行/注释；替换时这些行原样保留）。 */
function bodyEndOf(lines, item) {
  let end = item.end;
  while (end > item.start + 1 && isBlankOrComment(lines[end - 1])) end -= 1;
  return end;
}

/** 在 lines 中按 indent 切分子块（每个子块以 `key:` 行起始）。 */
function splitChildBlocks(lines, parentIndex, parentIndent) {
  const children = [];
  let current = null;
  let sectionEnd = lines.length;
  for (let i = parentIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (isBlankOrComment(line)) {
      if (current) current.end = i + 1;
      continue;
    }
    const indent = indentOf(line);
    if (indent <= parentIndent) { sectionEnd = i; break; }
    const keyMatch = /^([^:\s#][^:]*):(\s|$)/.exec(line.trim());
    if (indent === parentIndent + 2 && keyMatch) {
      if (current) { current.end = i; children.push(current); }
      current = { key: unquoteScalar(keyMatch[1]), start: i, end: lines.length };
      continue;
    }
    if (!current) current = { key: null, start: i, end: lines.length };
    current.end = i + 1;
  }
  if (current) children.push(current);
  return { children, sectionEnd };
}

function trimBlock(lines, block) {
  let end = block.end;
  while (end > block.start && isBlankOrComment(lines[end - 1])) end -= 1;
  return lines.slice(block.start, end);
}

/**
 * 生成 `- id: llm-pi-ai` 条目。
 * config 下除 providers 以外的字段、以及 providers 里其它 provider 全部原样保留。
 */
export function buildLlmPiAiItem(currentLines, providersWithModels) {
  const items = splitTopLevelItems(currentLines);
  const existing = items.find((item) => item.id === 'llm-pi-ai') ?? null;

  const existingProviderBlocks = [];
  const otherConfigLines = [];
  let trailing = [];

  if (existing) {
    const end = bodyEndOf(currentLines, existing);
    trailing = currentLines.slice(end, existing.end);
    const block = currentLines.slice(existing.start, end);
    const configIndex = block.findIndex((line) => /^\s{2}config:\s*$/.test(line));
    if (configIndex >= 0) {
      for (const child of splitChildBlocks(block, configIndex, 2).children) {
        if (!child.key) continue;
        if (child.key === 'providers') {
          for (const inner of splitChildBlocks(block, child.start, 4).children) {
            if (inner.key) existingProviderBlocks.push({ key: inner.key, lines: trimBlock(block, inner) });
          }
        } else {
          otherConfigLines.push(...trimBlock(block, child));
        }
      }
    }
  }

  const ours = providersWithModels.map((entry) => ({
    key: entry.provider.id,
    lines: renderProviderEntry(entry.provider, entry.models).split('\n'),
  }));
  const oursByKey = new Map(ours.map((entry) => [entry.key, entry.lines]));
  const used = new Set();
  const merged = [];
  for (const block of existingProviderBlocks) {
    if (oursByKey.has(block.key)) {
      merged.push(oursByKey.get(block.key));
      used.add(block.key);
    } else {
      merged.push(block.lines);
    }
  }
  for (const entry of ours) if (!used.has(entry.key)) merged.push(entry.lines);

  const itemLines = ['- id: llm-pi-ai', "  name: '@deepseek-ai/dsh-llm-pi-ai'", '  config:'];
  itemLines.push(...otherConfigLines);
  itemLines.push('    providers:');
  for (const chunk of merged) itemLines.push(...chunk);
  return { itemLines, trailing };
}

/** 生成/更新 `- id: agent-default-model`：只改 provider/model，保留同级字段。 */
export function buildAgentDefaultItem(currentLines, provider, model) {
  const items = splitTopLevelItems(currentLines);
  const existing = items.find((item) => item.id === 'agent-default-model') ?? null;

  if (!existing) {
    return {
      itemLines: [
        '- id: agent-default-model',
        "  name: '@deepseek-ai/dsh-agent-default-model'",
        '  config:',
        `    provider: ${yamlScalar(provider)}`,
        `    model: ${yamlScalar(model)}`,
      ],
      trailing: [],
    };
  }

  const end = bodyEndOf(currentLines, existing);
  const block = currentLines.slice(existing.start, end);
  const trailing = currentLines.slice(end, existing.end);
  const header = [block[0]];
  if (/^\s{2}name:/.test(block[1] ?? '')) header.push(block[1]);

  const configIndex = block.findIndex((line) => /^\s{2}config:\s*$/.test(line));
  if (configIndex < 0) {
    return {
      itemLines: [...header, '  config:', `    provider: ${yamlScalar(provider)}`, `    model: ${yamlScalar(model)}`],
      trailing,
    };
  }

  const { children, sectionEnd } = splitChildBlocks(block, configIndex, 2);
  const tail = block.slice(sectionEnd);
  const lines = [...header, block[configIndex]];
  let wroteProvider = false;
  let wroteModel = false;
  for (const child of children) {
    if (child.key === 'provider') { lines.push(`    provider: ${yamlScalar(provider)}`); wroteProvider = true; continue; }
    if (child.key === 'model') { lines.push(`    model: ${yamlScalar(model)}`); wroteModel = true; continue; }
    lines.push(...trimBlock(block, child));
  }
  if (!wroteProvider) lines.push(`    provider: ${yamlScalar(provider)}`);
  if (!wroteModel) lines.push(`    model: ${yamlScalar(model)}`);
  return { itemLines: [...lines, ...tail], trailing };
}

function renderItems(text, replacements) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const items = splitTopLevelItems(lines);
  const applied = new Set();
  const out = [];
  let cursor = 0;

  for (const item of items) {
    const replacement = item.id ? replacements.get(item.id) : null;
    if (!replacement) continue;
    out.push(...lines.slice(cursor, item.start));
    out.push(...replacement.itemLines);
    out.push(...replacement.trailing);
    cursor = item.end;
    applied.add(item.id);
  }
  out.push(...lines.slice(cursor));

  for (const [id, replacement] of replacements) {
    if (applied.has(id)) continue;
    while (out.length && out[out.length - 1] === '') out.pop();
    out.push('');
    out.push(...replacement.itemLines);
  }
  let merged = out.join('\n');
  if (!merged.endsWith('\n')) merged += '\n';
  return merged;
}

/** 合并 llm-pi-ai 与 agent-default-model；未涉及条目（如 ui-settings-general）逐字保留。 */
export function mergePatchText(currentText, options = {}) {
  const providersWithModels = options.providers ?? [];
  const defaultModel = options.defaultModel ?? null;
  const base = String(currentText ?? '');
  const lines = base.replace(/\r\n/g, '\n').split('\n');

  const replacements = new Map();
  if (providersWithModels.length) replacements.set('llm-pi-ai', buildLlmPiAiItem(lines, providersWithModels));
  if (defaultModel && defaultModel.provider && defaultModel.model) {
    replacements.set('agent-default-model', buildAgentDefaultItem(lines, defaultModel.provider, defaultModel.model));
  }
  return renderItems(base, replacements);
}
export function parseCredentialRefs(content) {
  const text = String(content ?? '').replace(/^\uFEFF/u, '');
  const refs = {};
  const lines = text.split(/\r?\n/);
  let inRefs = false;
  for (const line of lines) {
    if (/^refs:\s*(\{\s*\})?\s*$/.test(line)) { inRefs = true; continue; }
    if (!inRefs) continue;
    if (line.trim() === '') continue;
    if (/^\s+#/.test(line)) continue;
    if (!/^\s+\S/.test(line)) break;
    const match = /^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/.exec(line);
    if (match) refs[match[1]] = unquoteScalar(match[2]);
  }
  return refs;
}

export function serializeCredentialRefs(refs) {
  const lines = ['refs:'];
  for (const [key, value] of Object.entries(refs ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new QuickConfigError(`凭据 ref 名称非法: ${key}`, 'QUICK_CONFIG_CREDENTIAL_REF_INVALID');
    lines.push(`  ${key}: ${JSON.stringify(String(value))}`);
  }
  return `${lines.join('\n')}\n`;
}

/** 合并 .credentials.yaml：只改目标 refs，records/version/其他 refs 原样保留。 */
export function mergeCredentialsText(currentText, updates = {}) {
  for (const [key, value] of Object.entries(updates)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new QuickConfigError(`凭据 ref 名称非法: ${key}`, 'QUICK_CONFIG_CREDENTIAL_REF_INVALID');
    if (value === undefined || value === null || String(value) === '') throw new QuickConfigError(`凭据 ref ${key} 的值不能为空`, 'QUICK_CONFIG_CREDENTIAL_VALUE_INVALID');
  }
  const text = String(currentText ?? '').replace(/^\uFEFF/u, '');
  const merged = { ...parseCredentialRefs(text), ...updates };
  if (!text.trim()) return serializeCredentialRefs(merged);

  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^refs:\s*(\{\s*\})?\s*$/.test(line));
  if (start < 0) return `${text.replace(/\s+$/u, '')}\n\n${serializeCredentialRefs(merged)}`;

  let end = start + 1;
  for (; end < lines.length; end += 1) {
    const line = lines[end];
    if (line.trim() === '') continue;
    // 缩进的条目/缩进注释属于 refs 块；顶格的行（含顶格注释）结束该块。
    if (/^\s+\S/.test(line)) continue;
    break;
  }
  const before = lines.slice(0, start).join('\n').replace(/\s+$/u, '');
  const after = lines.slice(end).join('\n').replace(/^\s+/u, '');
  return [before, serializeCredentialRefs(merged).replace(/\s+$/u, ''), after].filter(Boolean).join('\n\n') + '\n';
}

/** 读取当前 patch/凭据里的"已配置"状态（绝不返回 Key 值）。 */
export function readConfiguredState(patchText, credentialsText) {
  const lines = String(patchText ?? '').replace(/\r\n/g, '\n').split('\n');
  const items = splitTopLevelItems(lines);
  const providers = [];

  const llmItem = items.find((item) => item.id === 'llm-pi-ai');
  if (llmItem) {
    const block = lines.slice(llmItem.start, bodyEndOf(lines, llmItem));
    const configIndex = block.findIndex((line) => /^\s{2}config:\s*$/.test(line));
    const providersIndex = configIndex >= 0
      ? block.findIndex((line, index) => index > configIndex && /^\s{4}providers:\s*(\{\s*\})?\s*$/.test(line))
      : -1;
    if (providersIndex >= 0) {
      for (const child of splitChildBlocks(block, providersIndex, 4).children) {
        if (!child.key) continue;
        const body = trimBlock(block, child);
        const field = (name) => {
          const hit = body.find((line) => new RegExp(`^\\s+${name}:`).test(line));
          return hit ? unquoteScalar(hit.slice(hit.indexOf(':') + 1)) : '';
        };
        providers.push({
          id: child.key,
          displayName: field('displayName'),
          api: field('api'),
          baseURL: field('baseURL'),
          apiKeyEnv: field('apiKeyEnv'),
          modelCount: body.filter((line) => /^\s+-\s+id:/.test(line)).length,
        });
      }
    }
  }

  let defaultModel = null;
  const agentItem = items.find((item) => item.id === 'agent-default-model');
  if (agentItem) {
    const block = lines.slice(agentItem.start, bodyEndOf(lines, agentItem));
    const configIndex = block.findIndex((line) => /^\s{2}config:\s*$/.test(line));
    if (configIndex >= 0) {
      const rest = block.slice(configIndex + 1);
      const providerLine = rest.find((line) => /^\s{4}provider:/.test(line));
      const modelLine = rest.find((line) => /^\s{4}model:/.test(line));
      defaultModel = {
        provider: providerLine ? unquoteScalar(providerLine.slice(providerLine.indexOf(':') + 1)) : '',
        model: modelLine ? unquoteScalar(modelLine.slice(modelLine.indexOf(':') + 1)) : '',
      };
    }
  }

  const refs = parseCredentialRefs(credentialsText);
  const configured = (name) => typeof refs[name] === 'string' && refs[name].trim() !== '';
  return {
    providers,
    defaultModel,
    keyConfigured: configured('DSH_QUICK_API_KEY'),
    claudeKeyConfigured: configured('DSH_CLAUDE_API_KEY'),
  };
}
/** 模型列表端点：OpenAI 家族 {base}/models；Anthropic {root}/v1/models。 */
export function listingUrl(baseURL, api) {
  const base = String(baseURL).replace(/\/+$/, '');
  if (api !== ANTHROPIC_API) return `${base}/models`;
  return `${base.endsWith('/v1') ? base.slice(0, -3) : base}/v1/models?limit=1000`;
}

function extractModelList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.models)) return payload.models;
  if (Array.isArray(payload?.data?.models)) return payload.data.models;
  return [];
}

function redactSecret(text, secret) {
  const value = String(text ?? '');
  if (!secret) return value;
  return value.split(String(secret)).join('[REDACTED]');
}

/** 拉取模型列表；错误信息里绝不回显 Key。 */
export async function fetchModels(options = {}) {
  const { baseURL, apiKey, api = OPENAI_API, fetchImpl = globalThis.fetch, timeoutMs = 20000 } = options;
  if (typeof fetchImpl !== 'function') throw new QuickConfigError('当前运行环境不支持 fetch', 'QUICK_CONFIG_FETCH_UNAVAILABLE');
  if (!apiKey) throw new QuickConfigError('API Key 不能为空', 'QUICK_CONFIG_API_KEY_REQUIRED');
  const url = listingUrl(normalizeBaseURL(baseURL), api);
  const headers = { accept: 'application/json' };
  if (api === ANTHROPIC_API) {
    headers['x-api-key'] = String(apiKey);
    headers['anthropic-version'] = '2023-06-01';
    headers.authorization = `Bearer ${apiKey}`;
  } else {
    headers.authorization = `Bearer ${apiKey}`;
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers, ...(controller ? { signal: controller.signal } : {}) });
  } catch (error) {
    const reason = error?.name === 'AbortError' ? '请求超时' : '网络错误';
    throw new QuickConfigError(`${reason}：无法访问 ${url}`, 'QUICK_CONFIG_FETCH_FAILED', { url });
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response || typeof response.ok !== 'boolean') throw new QuickConfigError('模型列表响应无效', 'QUICK_CONFIG_FETCH_FAILED');
  if (!response.ok) {
    let detail = '';
    try { detail = String(await response.text()).slice(0, 200); } catch { detail = ''; }
    throw new QuickConfigError(
      `模型列表请求失败（HTTP ${response.status}）${detail ? '：' + redactSecret(detail, apiKey) : ''}`,
      'QUICK_CONFIG_FETCH_STATUS',
      { status: response.status, url },
    );
  }

  let payload;
  try { payload = await response.json(); } catch { throw new QuickConfigError('模型列表不是合法 JSON', 'QUICK_CONFIG_FETCH_PARSE'); }
  const list = extractModelList(payload)
    .map((entry) => (typeof entry === 'string' ? { id: entry } : entry))
    .filter((entry) => entry && (entry.id ?? entry.model))
    .map((entry) => ({
      id: String(entry.id ?? entry.model).trim(),
      name: String(entry.displayName ?? entry.display_name ?? entry.name ?? entry.id ?? entry.model).trim(),
    }));
  if (!list.length) throw new QuickConfigError('模型列表为空', 'QUICK_CONFIG_FETCH_EMPTY', { url });
  return list;
}

/** 组装本次要写入的两条 patch 条目数据。 */
export function buildWritePlan(options) {
  const { preset, openaiModels = [], claudeModels = [], enableClaude = false, existingDefault = null } = options;
  const providersWithModels = [];
  const openaiProvider = preset.providers.find((provider) => provider.api !== ANTHROPIC_API) ?? preset.providers[0];
  if (!openaiProvider) throw new QuickConfigError('预设缺少 OpenAI 兼容 provider', 'QUICK_CONFIG_PROVIDER_REQUIRED');
  const openaiNormalized = normalizeModels(openaiModels, preset);
  if (!openaiNormalized.length) throw new QuickConfigError('OpenAI 兼容模型列表为空', 'QUICK_CONFIG_MODELS_EMPTY');
  providersWithModels.push({ provider: openaiProvider, models: openaiNormalized });

  const claudeProvider = preset.providers.find((provider) => provider.api === ANTHROPIC_API) ?? null;
  if (enableClaude && claudeProvider) {
    const claudeNormalized = normalizeModels(claudeModels, preset);
    if (!claudeNormalized.length) throw new QuickConfigError('Claude 模型列表为空', 'QUICK_CONFIG_MODELS_EMPTY');
    providersWithModels.push({ provider: claudeProvider, models: claudeNormalized });
  }

  const allModels = providersWithModels.flatMap((entry) => entry.models.map((model) => ({ ...model, provider: entry.provider.id })));
  const preferred = pickDefaultModel(preset, openaiNormalized);

  const keep = existingDefault
    && existingDefault.provider
    && existingDefault.model
    && allModels.some((model) => model.provider === existingDefault.provider && model.id === existingDefault.model);
  let defaultModel = null;
  if (keep) defaultModel = { provider: existingDefault.provider, model: existingDefault.model };
  else if (preferred) defaultModel = { provider: openaiProvider.id, model: preferred.id };

  return { providers: providersWithModels, defaultModel };
}

export default {
  parsePreset,
  normalizeModels,
  mergePatchText,
  mergeCredentialsText,
  readConfiguredState,
  fetchModels,
  buildWritePlan,
};