import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RULES,
  KNOWN_FIELDS,
  RulesError,
  compareMaterialVersions,
  isAutoField,
  normalizeRules,
  normalizeTerm,
  patrolWindowKey,
} from '../lib/rules.js';

function rulesWith(overrides = {}) {
  return structuredClone({ ...DEFAULT_RULES, ...overrides });
}

test('rules: defaults are deeply frozen and fields match the contract', () => {
  assert.deepEqual(KNOWN_FIELDS, ['observation', 'material_version', 'owner', 'due_at', 'status', 'priority', 'assignee', 'scope', 'summary']);
  assert.deepEqual(DEFAULT_RULES, {
    terms: {},
    auto_fields: ['observation', 'material_version'],
    adjudicate_fields: ['owner', 'due_at', 'status', 'priority', 'assignee', 'scope', 'summary'],
    source_priority: ['file', 'quote', 'text'],
    material_version_order: 'semver',
    stale_days: 7,
    patrol: { daily: '17:30', weekly: 'FRI 18:00', timezone: 'Asia/Shanghai' },
  });
  assert.equal(Object.isFrozen(DEFAULT_RULES), true);
  assert.equal(Object.isFrozen(DEFAULT_RULES.terms), true);
  assert.equal(Object.isFrozen(DEFAULT_RULES.auto_fields), true);
  assert.equal(Object.isFrozen(DEFAULT_RULES.adjudicate_fields), true);
  assert.equal(Object.isFrozen(DEFAULT_RULES.source_priority), true);
  assert.equal(Object.isFrozen(DEFAULT_RULES.patrol), true);
});

test('rules: normalizeRules deep-copies and freezes valid input', () => {
  const input = rulesWith({ terms: { 老张: '张三' } });
  const normalized = normalizeRules(input);
  input.terms.老张 = '李四';
  assert.equal(normalized.terms.老张, '张三');
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(Object.isFrozen(normalized.terms), true);
  assert.equal(Object.isFrozen(normalized.patrol), true);
  assert.throws(() => { normalized.stale_days = 1; }, TypeError);
});

test('rules: invalid input throws RulesError for each contract rule', () => {
  const invalidInputs = [undefined, null, [], 'rules', 1, true];
  for (const input of invalidInputs) {
    assert.throws(() => normalizeRules(input), RulesError);
  }
  const invalidCases = [
    () => ({ ...rulesWith(), extra: true }),
    () => ({ ...rulesWith(), terms: null }),
    () => ({ ...rulesWith(), terms: { '': '张三' } }),
    () => ({ ...rulesWith(), terms: { 老张: '' } }),
    () => ({ ...rulesWith(), terms: { 老张: 3 } }),
    () => ({ ...rulesWith(), auto_fields: invalidFieldList() }),
    () => ({ ...rulesWith(), auto_fields: [] }),
    () => ({ ...rulesWith(), adjudicate_fields: invalidFieldList() }),
    () => ({ ...rulesWith(), adjudicate_fields: [] }),
    () => ({ ...rulesWith(), auto_fields: ['owner'], adjudicate_fields: ['owner'] }),
    () => ({ ...rulesWith(), source_priority: [] }),
    () => ({ ...rulesWith(), source_priority: ['file', 'api'] }),
    () => ({ ...rulesWith(), material_version_order: 'natural' }),
    () => ({ ...rulesWith(), stale_days: 0 }),
    () => ({ ...rulesWith(), stale_days: 91 }),
    () => ({ ...rulesWith(), stale_days: 1.5 }),
    () => ({ ...rulesWith(), stale_days: '7' }),
    () => ({ ...rulesWith(), patrol: { ...DEFAULT_RULES.patrol, daily: '9:00' } }),
    () => ({ ...rulesWith(), patrol: { ...DEFAULT_RULES.patrol, daily: '24:00' } }),
    () => ({ ...rulesWith(), patrol: { ...DEFAULT_RULES.patrol, weekly: 'FRI 9:00' } }),
    () => ({ ...rulesWith(), patrol: { ...DEFAULT_RULES.patrol, weekly: 'FOO 09:00' } }),
    () => ({ ...rulesWith(), patrol: { ...DEFAULT_RULES.patrol, timezone: 'Mars/Olympus' } }),
    () => ({ ...rulesWith(), patrol: { ...DEFAULT_RULES.patrol, extra: true } }),
  ];
  for (const makeInput of invalidCases) {
    assert.throws(() => normalizeRules(makeInput()), RulesError);
  }
});

test('rules: auto fields use normalized membership', () => {
  assert.equal(isAutoField(DEFAULT_RULES, 'observation'), true);
  assert.equal(isAutoField(DEFAULT_RULES, 'owner'), false);
  assert.equal(isAutoField(DEFAULT_RULES, 'unknown'), false);
});

test('rules: semver comparison pads missing segments and ignores a leading v', () => {
  assert.equal(compareMaterialVersions(DEFAULT_RULES, 'v2.3', 'v2.10'), 'newer');
  assert.equal(compareMaterialVersions(DEFAULT_RULES, 'v2.10', 'v2.3'), 'older');
  assert.equal(compareMaterialVersions(DEFAULT_RULES, '2.3', 'v2.3'), 'same');
  assert.equal(compareMaterialVersions(DEFAULT_RULES, 'v2', 'v2.0.0'), 'same');
  assert.equal(compareMaterialVersions(DEFAULT_RULES, 'v1.9.9', 'v2'), 'newer');
  assert.equal(compareMaterialVersions(DEFAULT_RULES, 'invalid', 'v2'), 'unknown');
  const receivedAtRules = normalizeRules(rulesWith({ material_version_order: 'received_at' }));
  assert.equal(compareMaterialVersions(receivedAtRules, 'v1', 'v2'), 'unknown');
  assert.equal(compareMaterialVersions(receivedAtRules, 'same', 'same'), 'same');
});

test('rules: patrol windows use the requested timezone and ISO week-year', () => {
  assert.equal(patrolWindowKey('daily', '2026-12-31T16:30:00.000Z', 'Asia/Shanghai'), '2027-01-01');
  assert.equal(patrolWindowKey('daily', '2026-12-31T16:30:00.000Z', 'America/Los_Angeles'), '2026-12-31');
  assert.equal(patrolWindowKey('weekly', '2027-01-01T12:00:00.000Z', 'UTC'), '2026-W53');
  assert.equal(patrolWindowKey('weekly', '2026-01-01T12:00:00.000Z', 'UTC'), '2026-W01');
  assert.throws(() => patrolWindowKey('monthly', new Date(), 'UTC'), RulesError);
  assert.throws(() => patrolWindowKey('daily', new Date(), 'No/Such_Zone'), RulesError);
});

test('rules: term normalization is longest-first and respects whole-word boundaries', () => {
  const rules = normalizeRules(rulesWith({
    terms: { 张: 'Zhang', 张三: 'Zhang San', 张三丰: 'Zhang Sanfeng', PM: '项目经理' },
  }));
  assert.equal(normalizeTerm(rules, '张三丰和 张三，张'), 'Zhang Sanfeng和 Zhang San，Zhang');
  assert.equal(normalizeTerm(rules, 'PM 和 APM PM2'), '项目经理 和 APM PM2');
  const onlyZhangSan = normalizeRules(rulesWith({ terms: { 张三: 'Zhang San' } }));
  assert.equal(normalizeTerm(onlyZhangSan, '张三丰，张三，请张三确认'), '张三丰，Zhang San，请Zhang San确认');
});

function invalidFieldList() {
  return ['observation', 'not_a_field'];
}

test('project automation switches are optional, independent and strictly boolean', () => {
  const rules = normalizeRules({ ...DEFAULT_RULES, automation: { auto_commit: false } });
  assert.deepEqual(rules.automation, { auto_commit: false });
  assert.ok(Object.isFrozen(rules.automation));
  assert.equal(normalizeRules(DEFAULT_RULES).automation, undefined);
  for (const automation of [null, [], { auto_commit: 'false' }, { publish: true }]) {
    assert.throws(() => normalizeRules({ ...DEFAULT_RULES, automation }), RulesError);
  }
});
