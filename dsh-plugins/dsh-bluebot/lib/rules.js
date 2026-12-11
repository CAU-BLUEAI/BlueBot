const RULES_KEYS = new Set([
  'terms',
  'auto_fields',
  'adjudicate_fields',
  'source_priority',
  'material_version_order',
  'stale_days',
  'patrol',
  'automation',
]);
const PATROL_KEYS = new Set(['daily', 'weekly', 'timezone']);
const SOURCE_PRIORITIES = new Set(['file', 'quote', 'text']);
const MATERIAL_VERSION_ORDERS = new Set(['semver', 'received_at']);
const DAILY_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const WEEKLY_PATTERN = /^(?:MON|TUE|WED|THU|FRI|SAT|SUN) (?:[01]\d|2[0-3]):[0-5]\d$/;
const ASCII_WORD = /[A-Za-z0-9_]/;
const HAN_CHARACTER = /\p{Script=Han}/u;
const WORD_SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });

export class RulesError extends Error {
  constructor(message, code = 'RULES_INVALID') {
    super(message);
    this.name = 'RulesError';
    this.code = code;
  }
}

export const KNOWN_FIELDS = Object.freeze([
  'observation',
  'material_version',
  'owner',
  'due_at',
  'status',
  'priority',
  'assignee',
  'scope',
  'summary',
]);

export const DEFAULT_RULES = deepFreeze({
  terms: {},
  auto_fields: ['observation', 'material_version'],
  adjudicate_fields: ['owner', 'due_at', 'status', 'priority', 'assignee', 'scope', 'summary'],
  source_priority: ['file', 'quote', 'text'],
  material_version_order: 'semver',
  stale_days: 7,
  patrol: { daily: '17:30', weekly: 'FRI 18:00', timezone: 'Asia/Shanghai' },
});

export function normalizeRules(input) {
  if (!isRecord(input)) throw new RulesError('规则必须是对象');
  rejectUnknownKeys(input, RULES_KEYS, '规则');
  if (!isRecord(input.terms)) throw new RulesError('terms 必须是对象');
  const terms = {};
  for (const [key, value] of Object.entries(input.terms)) {
    if (typeof key !== 'string' || !key.trim()) throw new RulesError('terms 的键必须是非空字符串');
    if (typeof value !== 'string' || !value.trim()) throw new RulesError('terms 的值必须是非空字符串');
    terms[key.trim()] = value.trim();
  }

  const autoFields = normalizeFieldList(input.auto_fields, 'auto_fields');
  const adjudicateFields = normalizeFieldList(input.adjudicate_fields, 'adjudicate_fields');
  if (autoFields.some((field) => adjudicateFields.includes(field))) {
    throw new RulesError('auto_fields 与 adjudicate_fields 不能重叠');
  }

  if (!Array.isArray(input.source_priority) || input.source_priority.length === 0) {
    throw new RulesError('source_priority 必须是非空数组');
  }
  for (const source of input.source_priority) {
    if (typeof source !== 'string' || !SOURCE_PRIORITIES.has(source)) {
      throw new RulesError('source_priority 只能包含 file、quote、text');
    }
  }

  if (!MATERIAL_VERSION_ORDERS.has(input.material_version_order)) {
    throw new RulesError('material_version_order 只能是 semver 或 received_at');
  }
  if (!Number.isInteger(input.stale_days) || input.stale_days < 1 || input.stale_days > 90) {
    throw new RulesError('stale_days 必须是 1 到 90 的整数');
  }
  if (!isRecord(input.patrol)) throw new RulesError('patrol 必须是对象');
  rejectUnknownKeys(input.patrol, PATROL_KEYS, 'patrol');
  if (typeof input.patrol.daily !== 'string' || !DAILY_PATTERN.test(input.patrol.daily)) {
    throw new RulesError('patrol.daily 必须是 HH:mm');
  }
  if (typeof input.patrol.weekly !== 'string' || !WEEKLY_PATTERN.test(input.patrol.weekly)) {
    throw new RulesError('patrol.weekly 必须是 MON..SUN HH:mm');
  }
  assertTimeZone(input.patrol.timezone);

  const automation = input.automation;
  if (automation !== undefined) {
    if (!isRecord(automation)) throw new RulesError('automation 必须是对象');
    rejectUnknownKeys(automation, new Set(['auto_commit', 'publish_overview']), 'automation');
    if (Object.values(automation).some((enabled) => typeof enabled !== 'boolean')) {
      throw new RulesError('automation 开关必须是布尔值');
    }
  }
  return deepFreeze({
    ...(automation === undefined ? {} : { automation: { ...automation } }),
    terms,
    auto_fields: [...autoFields],
    adjudicate_fields: [...adjudicateFields],
    source_priority: [...input.source_priority],
    material_version_order: input.material_version_order,
    stale_days: input.stale_days,
    patrol: {
      daily: input.patrol.daily,
      weekly: input.patrol.weekly,
      timezone: input.patrol.timezone,
    },
  });
}

export function isAutoField(rules, field) {
  return Array.isArray(rules?.auto_fields) && rules.auto_fields.includes(field);
}

export function compareMaterialVersions(rules, current, incoming) {
  if (sameVersion(current, incoming)) return 'same';
  if (rules?.material_version_order !== 'semver') return 'unknown';
  const currentParts = parseVersion(current);
  const incomingParts = parseVersion(incoming);
  if (!currentParts || !incomingParts) return 'unknown';
  const length = Math.max(currentParts.length, incomingParts.length);
  for (let index = 0; index < length; index += 1) {
    const comparison = compareNumericText(currentParts[index] ?? '0', incomingParts[index] ?? '0');
    if (comparison !== 0) return comparison < 0 ? 'newer' : 'older';
  }
  return 'same';
}

export function patrolWindowKey(kind, date, timeZone) {
  if (kind !== 'daily' && kind !== 'weekly') throw new RulesError('patrol kind 只能是 daily 或 weekly');
  const parsedDate = date instanceof Date ? new Date(date.getTime()) : new Date(date);
  if (Number.isNaN(parsedDate.getTime())) throw new RulesError('巡查日期无效');
  assertTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(parsedDate);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  if (kind === 'daily') return `${year}-${pad2(month)}-${pad2(day)}`;

  const thursday = new Date(Date.UTC(year, month - 1, day));
  const weekday = thursday.getUTCDay() || 7;
  thursday.setUTCDate(thursday.getUTCDate() + 4 - weekday);
  const isoYear = thursday.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1);
  const week = Math.ceil((((thursday.getTime() - yearStart) / 86400000) + 1) / 7);
  return `${isoYear}-W${pad2(week)}`;
}

export function normalizeTerm(rules, text) {
  if (typeof text !== 'string') throw new TypeError('文本必须是字符串');
  const terms = rules?.terms;
  if (!isRecord(terms) || Object.keys(terms).length === 0) return text;
  const entries = Object.entries(terms).sort((left, right) => right[0].length - left[0].length);
  const segments = [...WORD_SEGMENTER.segment(text)].map((segment) => ({
    index: segment.index,
    end: segment.index + segment.segment.length,
    text: segment.segment,
    wordLike: segment.isWordLike === true,
  }));
  let output = '';
  let index = 0;
  while (index < text.length) {
    let matched = null;
    for (const [term, replacement] of entries) {
      if (text.startsWith(term, index) && isWholeTermAt(text, index, term, segments)) {
        matched = { term, replacement };
        break;
      }
    }
    if (!matched) {
      output += text[index];
      index += 1;
      continue;
    }
    output += matched.replacement;
    index += matched.term.length;
  }
  return output;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rejectUnknownKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new RulesError(`${label} 包含未知字段: ${key}`);
  }
}

function normalizeFieldList(value, name) {
  if (!Array.isArray(value) || value.length === 0) throw new RulesError(`${name} 必须是非空数组`);
  for (const field of value) {
    if (typeof field !== 'string' || !KNOWN_FIELDS.includes(field)) {
      throw new RulesError(`${name} 只能包含已知字段`);
    }
  }
  return value;
}

function assertTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) throw new RulesError('patrol.timezone 必须是非空字符串');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
  } catch {
    throw new RulesError('patrol.timezone 无效');
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function sameVersion(left, right) {
  if (left === right) return true;
  if (left === undefined || left === null || right === undefined || right === null) return false;
  return String(left) === String(right);
}

function parseVersion(value) {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) return null;
  const match = /^v?(\d+(?:\.\d+)*)$/i.exec(String(value).trim());
  return match ? match[1].split('.') : null;
}

function compareNumericText(left, right) {
  const normalizedLeft = left.replace(/^0+(?=\d)/, '');
  const normalizedRight = right.replace(/^0+(?=\d)/, '');
  if (normalizedLeft.length !== normalizedRight.length) return normalizedLeft.length < normalizedRight.length ? -1 : 1;
  if (normalizedLeft === normalizedRight) return 0;
  return normalizedLeft < normalizedRight ? -1 : 1;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function isWholeTermAt(text, start, term, segments) {
  const end = start + term.length;
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  if (ASCII_WORD.test(term[0] ?? '') && ASCII_WORD.test(before)) return false;
  if (ASCII_WORD.test(term[term.length - 1] ?? '') && ASCII_WORD.test(after)) return false;

  const hasHan = HAN_CHARACTER.test(term);
  if (!hasHan || /[\s\p{P}\p{S}]/u.test(term)) return true;
  const containingSegment = segments.find((segment) => segment.wordLike && segment.index <= start && segment.end > start);
  if (containingSegment && containingSegment.index !== start) return false;
  const endingSegment = segments.find((segment) => segment.wordLike && segment.index < end && segment.end >= end);
  if (endingSegment && endingSegment.end !== end) return false;

  if ([...term].length <= 2) {
    const next = segments.find((segment) => segment.wordLike && segment.index === end);
    if (next && [...next.text].length === 1 && HAN_CHARACTER.test(next.text)) return false;
  }
  return true;
}
