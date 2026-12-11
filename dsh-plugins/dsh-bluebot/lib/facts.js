import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import * as projectFs from './projects.js';
import { readReviewPage, observedCursor, isSequenceCursor, readOverview, publishOverview, restorePrevious, installImmutable } from './overview.js';
import * as ruleHelpers from './rules.js';
import { isInsideRoot, physicalPath } from './tool-scope.js';

const DEFAULT_LIMIT = 200;
const MAX_REPORT_CONTENT = 20000;
const INCOMPLETE_TODO_STATUSES = new Set(['done', 'closed', 'cancelled', 'canceled']);

function clock(deps, override) {
  const value = override ?? (typeof deps?.now === 'function' ? deps.now() : new Date());
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('无效时间');
  return date;
}

function iso(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('无效时间');
  return date.toISOString();
}

function requiredString(value, label) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  if (!text) throw new TypeError(`${label} 不能为空`);
  return text;
}

function optionalString(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function inputObject(value, label) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label}必须是对象`);
  return value;
}

function stableValue(value) {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableValue(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sameValue(left, right) {
  return stableValue(left) === stableValue(right);
}

function textExcerpt(text) {
  return Array.from(String(text)).slice(0, 200).join('');
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function sha1(value) {
  return crypto.createHash('sha1').update(value).digest('hex');
}

function projectRoot(deps) {
  // Physical root, so comparisons against realpath'd candidates hold for 8.3 and junction spellings.
  return physicalPath(path.resolve(deps.projectsRoot ?? deps.projects?.projectsRoot ?? deps.projects?.root ?? process.cwd()));
}

function projectDirectory(deps, projectId) {
  const resolver = typeof deps.projects?.resolveProjectDir === 'function'
    ? deps.projects.resolveProjectDir
    : projectFs.resolveProjectDir;
  return path.resolve(resolver(projectRoot(deps), projectId));
}

function findExistingSource(store, projectId, kind, digest) {
  if (store.db) {
    const row = store.db.prepare('SELECT source_id FROM sources WHERE project_id=? AND kind=? AND sha256=?')
      .get(projectId, kind, digest);
    return row ? store.getSource(row.source_id) : null;
  }
  if (typeof store.listSources !== 'function') return null;
  return store.listSources(projectId, { limit: 10000 }).find((source) => (
    source.kind === kind && source.sha256 === digest
  )) ?? null;
}

function findArtifact(store, digest) {
  return typeof store.findArtifact === 'function' ? store.findArtifact(digest) : null;
}

function requireProject(store, projectId) {
  if (store.getProject(projectId)) return;
  throw new Error('项目不存在');
}

function activeSource(store, projectId, sourceId) {
  const source = store.getSource(sourceId);
  if (!source) throw new Error('来源不存在');
  if (source.project_id !== projectId) throw new Error('来源不属于当前项目');
  if (source.status !== 'active') throw new Error('来源已撤销');
  return source;
}

function effectiveAnchor(candidate, source) {
  return optionalString(candidate.anchor ?? candidate.anchor_id ?? candidate.anchorId) ?? source.anchor ?? null;
}

function candidateFactTime(candidate, source, now) {
  return iso(candidate.fact_time ?? candidate.factTime ?? source.fact_time ?? source.received_at ?? now);
}

function exceptionMatches(exception, field, proposedValue) {
  return exception.field === field && sameValue(exception.proposed_value, proposedValue);
}

function existingOpenException(store, projectId, objectKey, field, proposedValue) {
  if (typeof store.listExceptions !== 'function') return null;
  return store.listExceptions(projectId, { status: 'open', limit: 1000 })
    .find((exception) => exception.object_key === objectKey && exceptionMatches(exception, field, proposedValue)) ?? null;
}

function markdownText(value, fallback = '-') {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value).replace(/\r\n?/g, '\n');
}

function markdownBullet(label, value, fallback = '-') {
  const lines = markdownText(value, fallback).split('\n');
  const first = lines.shift() ?? fallback;
  return `- **${label}**：${first}${lines.length ? `\n${lines.map((line) => `  ${line}`).join('\n')}` : ''}`;
}

function markerFor(factId, sourceId) {
  return `<!-- bb:${factId}:${sourceId} -->`;
}

function ledgerContainsMarker(deps, projectId, ledger, marker) {
  const reader = typeof deps.projects?.readLedger === 'function' ? deps.projects.readLedger : projectFs.readLedger;
  const text = reader(projectRoot(deps), projectId, ledger);
  return text.includes(marker);
}

function appendLedger(deps, projectId, ledger, markdown) {
  const append = typeof deps.projects?.appendLedgerEntry === 'function'
    ? deps.projects.appendLedgerEntry
    : projectFs.appendLedgerEntry;
  return append(projectRoot(deps), projectId, ledger, { markdown }, { now: clock(deps) });
}

function ledgerEntryMarkdown({ fact, source, type, summaryLabel, summary, detail, extra = [] }) {
  const value = fact.value ?? {};
  const factTime = value.fact_time ?? source.fact_time ?? source.received_at ?? fact.updated_at;
  const marker = markerFor(fact.fact_id, source.source_id);
  const progress = markdownBullet(summaryLabel, summary);
  const detailText = detail ? `\n${markdownText(detail).split('\n').map((line) => `  ${line}`).join('\n')}` : '';
  return [
    `## ${factTime} | ${type} | 汇报人：${markdownText(source.author, '未知')}`,
    `${progress}${detailText}`,
    ...extra.map(([label, text]) => markdownBullet(label, text)),
    markdownBullet('来源 ID', source.source_id),
    markdownBullet('锚点', source.anchor ?? value.anchor),
    markdownBullet('记录 ID', fact.fact_id),
    '',
    marker,
  ].join('\n');
}

function ensureLedgerMarker(deps, projectId, ledger, fact, source, markdown) {
  const marker = markerFor(fact.fact_id, source.source_id);
  if (ledgerContainsMarker(deps, projectId, ledger, marker)) return null;
  return appendLedger(deps, projectId, ledger, markdown);
}

function normalizeMaterialName(rules, material) {
  return ruleHelpers.normalizeTerm(rules, String(material)).replace(/\s+/gu, ' ').trim();
}

function compareMaterialFact(rules, store, current, source, incomingValue) {
  if (current?.status === 'confirmed' && sameValue(current.value, incomingValue)) return 'same';
  if (!current) return 'newer';
  if (current.status !== 'confirmed') return 'unknown';
  if (rules.material_version_order === 'received_at') {
    const currentSource = current.source_id ? store.getSource(current.source_id) : null;
    if (!currentSource?.received_at || !source.received_at) return 'unknown';
    const currentTime = Date.parse(currentSource.received_at);
    const incomingTime = Date.parse(source.received_at);
    if (!Number.isFinite(currentTime) || !Number.isFinite(incomingTime)) return 'unknown';
    if (incomingTime === currentTime) return 'same';
    return incomingTime > currentTime ? 'newer' : 'older';
  }
  return ruleHelpers.compareMaterialVersions(rules, current.value?.version ?? current.value, incomingValue.version);
}

function reportClaimForAdjudication(deps, {
  projectId,
  source,
  objectKey,
  field,
  value,
  current,
  currentValue,
  ruleVersion,
  actor,
  reason,
  now,
}) {
  const { store } = deps;
  const duplicate = existingOpenException(store, projectId, objectKey, field, value);
  if (duplicate) {
    return {
      outcome: 'needs_adjudication',
      fact_id: current?.fact_id ?? null,
      exception_id: duplicate.exception_id,
      exception: duplicate,
      source_id: source.source_id,
      reason,
    };
  }

  const reported = store.recordFact({
    projectId,
    objectKey,
    field,
    value,
    status: 'reported',
    sourceId: source.source_id,
    ruleVersion,
    actor,
    reason,
    action: 'reported',
    now,
  });

  let baseline = reported;
  if (current?.status === 'confirmed') {
    baseline = store.recordFact({
      projectId,
      objectKey,
      field,
      value: current.value,
      status: 'confirmed',
      sourceId: current.source_id,
      ruleVersion: current.rule_version,
      actor: current.actor,
      reason: '待裁决期间保留确认现值',
      action: 'reported',
      now,
    });
  }

  const created = store.createException({
    projectId,
    objectKey,
    field,
    currentValue: currentValue ?? (current?.status === 'confirmed' ? current.value : null),
    proposedValue: value,
    sourceId: source.source_id,
    reason,
    baseEventId: baseline.event.id,
    ruleVersion,
    now,
  });
  return {
    outcome: 'needs_adjudication',
    fact_id: baseline.fact.fact_id,
    exception_id: created.exception.exception_id,
    exception: created.exception,
    source_id: source.source_id,
    reason,
  };
}

function commitObservation(deps, { projectId, source, candidate, rules, ruleVersion, actor, now, anchor }) {
  const ledger = optionalString(candidate.ledger);
  if (ledger !== 'progress' && ledger !== 'feedback') throw new TypeError('observation.ledger 只能是 progress 或 feedback');
  const summary = requiredString(candidate.summary, 'observation.summary');
  const detail = optionalString(candidate.detail);
  const factTime = candidateFactTime(candidate, source, now);
  const objectKey = `observation:${source.source_id}:${sha1(ledger + summary).slice(0, 10)}`;
  const value = {
    ledger,
    summary,
    ...(detail ? { detail } : {}),
    fact_time: factTime,
    anchor,
  };
  const current = deps.store.getFact(projectId, objectKey, 'observation');
  if (current && sameValue(current.value, value)) {
    return { outcome: 'unchanged', fact_id: current.fact_id, source_id: source.source_id };
  }
  const recorded = deps.store.recordFact({
    projectId,
    objectKey,
    field: 'observation',
    value,
    status: 'confirmed',
    sourceId: source.source_id,
    ruleVersion,
    actor,
    reason: '自动发布',
    action: 'auto_publish',
    now,
  });
  const ledgerName = `${ledger}.md`;
  const markdown = ledgerEntryMarkdown({
    fact: recorded.fact,
    source: { ...source, anchor },
    type: ledger === 'feedback' ? '反馈' : '进展',
    summaryLabel: '最新进展',
    summary,
    detail,
  });
  const appended = ensureLedgerMarker(deps, projectId, ledgerName, recorded.fact, { ...source, anchor }, markdown);
  return {
    outcome: 'published',
    fact_id: recorded.fact.fact_id,
    source_id: source.source_id,
    ...(appended ? { ledger_rel_path: appended.ledger_rel_path } : {}),
  };
}

function commitMaterial(deps, input) {
  const { projectId, source, candidate, rules, ruleVersion, actor, now, anchor } = input;
  const material = requiredString(candidate.material, 'material');
  const normalizedMaterial = normalizeMaterialName(rules, material);
  if (!normalizedMaterial) throw new TypeError('material 不能为空');
  const version = requiredString(candidate.version, 'version');
  const summary = optionalString(candidate.summary);
  const factTime = candidateFactTime(candidate, source, now);
  const objectKey = `material:${normalizedMaterial}`;
  const value = {
    material: normalizedMaterial,
    version,
    ...(summary ? { summary } : {}),
    fact_time: factTime,
    anchor,
  };
  const current = deps.store.getFact(projectId, objectKey, 'material_version');
  const comparison = compareMaterialFact(rules, deps.store, current, source, value);
  if (comparison === 'same') {
    return { outcome: 'unchanged', fact_id: current?.fact_id ?? null, source_id: source.source_id };
  }
  if (comparison === 'older') {
    return { outcome: 'rejected', fact_id: current?.fact_id ?? null, source_id: source.source_id, reason: '资料版本较旧' };
  }
  if (comparison === 'unknown') {
    return reportClaimForAdjudication(deps, {
      projectId,
      source,
      objectKey,
      field: 'material_version',
      value,
      current,
      ruleVersion,
      actor,
      reason: '资料版本无法比较，需人工裁决',
      now,
    });
  }

  const recorded = deps.store.recordFact({
    projectId,
    objectKey,
    field: 'material_version',
    value,
    status: 'confirmed',
    sourceId: source.source_id,
    ruleVersion,
    actor,
    reason: '自动发布',
    action: 'auto_publish',
    now,
  });
  const markdown = ledgerEntryMarkdown({
    fact: recorded.fact,
    source: { ...source, anchor },
    type: '资料更新',
    summaryLabel: '变更摘要',
    summary: summary || `${normalizedMaterial} ${version}`,
    extra: [['资料版本', version]],
  });
  const appended = ensureLedgerMarker(deps, projectId, 'materials.md', recorded.fact, { ...source, anchor }, markdown);
  return {
    outcome: 'published',
    fact_id: recorded.fact.fact_id,
    source_id: source.source_id,
    ...(appended ? { ledger_rel_path: appended.ledger_rel_path } : {}),
  };
}

function checkObjectScope(store, projectId, objectKey) {
  if (objectKey.startsWith('project:') && objectKey !== 'project:' + projectId)
    throw new Error('字段对象不属于当前项目');
  if (objectKey.startsWith('todo:') && store.getTodo(Number(objectKey.slice(5)))?.project_id !== projectId)
    throw new Error('待办不存在或不属于当前项目');
}

function todoFieldValue(store, objectKey, field) {
  const match = /^todo:(\d+)$/u.exec(String(objectKey));
  if (!match || typeof store.getTodo !== 'function') return null;
  const todo = store.getTodo(Number(match[1]));
  if (!todo) return null;
  if (field === 'owner' || field === 'assignee') return todo.assignee_userid ?? null;
  if (field === 'due_at') return todo.due_at ?? null;
  if (field === 'status') return todo.status ?? null;
  return null;
}

function commitField(deps, input) {
  const { projectId, source, candidate, rules, ruleVersion, actor, now, anchor } = input;
  const objectKey = requiredString(candidate.object, 'field.object');
  const field = requiredString(candidate.field, 'field.field');
  if (!/^(?:todo:\d+|project:.+)$/u.test(objectKey)) throw new TypeError('field.object 必须是 todo:<id> 或 project:<id>');
  checkObjectScope(deps.store, projectId, objectKey);
  if (!Array.isArray(rules.adjudicate_fields) || !rules.adjudicate_fields.includes(field)) {
    throw new TypeError('field.field 不在项目的待裁决字段内');
  }
  if (!Object.prototype.hasOwnProperty.call(candidate, 'value')) throw new TypeError('field.value 不能为空');
  const current = deps.store.getFact(projectId, objectKey, field);
  return reportClaimForAdjudication(deps, {
    projectId,
    source,
    objectKey,
    field,
    value: candidate.value,
    current,
    currentValue: current?.status === 'confirmed' ? current.value : todoFieldValue(deps.store, objectKey, field),
    ruleVersion,
    actor,
    reason: '字段变更需人工裁决',
    now,
    anchor,
  });
}

export function registerSource(deps, input = {}) {
  const options = inputObject(input, '来源参数');
  if (!deps?.store) throw new TypeError('registerSource 需要 store');
  const projectId = requiredString(options.projectId ?? options.project_id, 'projectId');
  requireProject(deps.store, projectId);
  const kind = requiredString(options.kind, 'kind');
  if (!['text', 'quote', 'file'].includes(kind)) throw new TypeError('来源类型无效');
  const now = clock(deps);
  const nowIso = iso(now);
  const receivedAt = iso(options.receivedAt ?? options.received_at ?? now);
  const factTime = options.factTime ?? options.fact_time;
  const versionLabel = optionalString(options.versionLabel ?? options.version_label);
  const origin = optionalString(options.origin);
  const author = optionalString(options.author);
  let anchor = optionalString(options.anchor);
  let digest;
  let byteLength;
  let excerpt;
  let archiveRelPath = null;
  let actualKind = kind;

  if (kind === 'file') {
    const filePath = requiredString(options.filePath ?? options.file_path, 'file_path');
    const allowedRoots = Array.isArray(options.allowedRoots) ? options.allowedRoots.filter(Boolean) : [];
    if (!allowedRoots.length) throw new Error('权限不足：没有可用的文件授权目录');
    const candidatePath = physicalPath(filePath, options.sessionCwd ?? projectRoot(deps));
    const allowed = allowedRoots.some((root) => isInsideRoot(physicalPath(root), candidatePath));
    if (!allowed) throw new Error('权限不足：来源文件不在当前会话授权范围内');
    if (!fs.existsSync(candidatePath) || !fs.statSync(candidatePath).isFile()) throw new Error('来源文件不存在或不是普通文件');
    const sourceDigest = sha256(fs.readFileSync(candidatePath));
    if (findArtifact(deps.store, sourceDigest)) {
      const registered = deps.store.registerSource({ projectId, kind: 'ai_report', origin, author, receivedAt,
        factTime, versionLabel, anchor, sha256: sourceDigest, byteLength: fs.statSync(candidatePath).size, now: nowIso });
      return { ...registered, kind: 'ai_report' };
    }
    const duplicateFile = findExistingSource(deps.store, projectId, 'file', sourceDigest);
    if (duplicateFile) return { source: duplicateFile, duplicate: true, kind: duplicateFile.kind };
    const projectDir = projectDirectory(deps, projectId);
    const archive = typeof deps.projects?.archiveMaterial === 'function'
      ? deps.projects.archiveMaterial
      : projectFs.archiveMaterial;
    // The archive only accepts files under the projects root, so a file from another
    // authorized root (e.g. the public workspace inbox) is staged into the project first.
    let archiveSource = candidatePath;
    if (!isInsideRoot(projectRoot(deps), candidatePath)) {
      const stagingDir = path.join(projectDir, 'inbox');
      fs.mkdirSync(stagingDir, { recursive: true });
      archiveSource = path.join(stagingDir, `${sourceDigest.slice(0, 8)}_${path.basename(candidatePath)}`);
      fs.copyFileSync(candidatePath, archiveSource);
    }
    const archived = archive(projectDir, archiveSource, versionLabel, { projectsRoot: projectRoot(deps), now });
    digest = archived.sha256;
    byteLength = archived.size_bytes;
    archiveRelPath = archived.archive_rel_path;
    anchor = archiveRelPath;
  } else {
    const text = options.text === undefined || options.text === null ? '' : String(options.text);
    if (!text.trim()) throw new TypeError('text 不能为空');
    digest = sha256(text);
    byteLength = Buffer.byteLength(text, 'utf8');
    excerpt = textExcerpt(text);
    const artifact = findArtifact(deps.store, digest);
    if (artifact) actualKind = 'ai_report';
  }

  const existing = findExistingSource(deps.store, projectId, actualKind, digest);
  if (existing) return { source: existing, duplicate: true, kind: existing.kind };

  const registered = deps.store.registerSource({
    projectId,
    kind: actualKind,
    origin,
    author,
    receivedAt,
    factTime,
    versionLabel,
    anchor,
    sha256: digest,
    archiveRelPath,
    excerpt,
    byteLength,
    now: nowIso,
  });
  return { ...registered, kind: registered.source.kind };
}

export function commitFacts(deps, input = {}) {
  const options = inputObject(input, '提交参数');
  if (!deps?.store) throw new TypeError('commitFacts 需要 store');
  const projectId = requiredString(options.projectId ?? options.project_id, 'projectId');
  const sourceId = requiredString(options.sourceId ?? options.source_id, 'sourceId');
  const candidates = options.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) throw new TypeError('candidates 必须是非空数组');
  const ruleRecord = deps.store.getActiveRules(projectId);
  if (!ruleRecord) throw new Error('项目尚未启用规则');
  const source = activeSource(deps.store, projectId, sourceId);
  const actor = optionalString(options.actor) ?? 'agent';
  const now = clock(deps);
  const results = [];

  for (let index = 0; index < candidates.length; index += 1) {
    try {
      if (source.kind === 'ai_report') {
        results.push({ index, outcome: 'rejected', source_id: source.source_id, reason: 'AI 产物不能作为事实来源' });
        continue;
      }
      const candidate = inputObject(candidates[index], `candidate[${index}]`);
      const anchor = effectiveAnchor(candidate, source);
      if ((source.kind === 'text' || source.kind === 'quote') && !anchor) {
        results.push({ index, outcome: 'rejected', source_id: source.source_id, reason: '缺少可核对出处' });
        continue;
      }
      const context = {
        projectId,
        source,
        candidate,
        rules: ruleRecord.rules,
        ruleVersion: ruleRecord.version,
        actor,
        now,
        anchor,
      };
      const kind = requiredString(candidate.kind, 'candidate.kind');
      if (kind === 'observation') results.push({ index, ...commitObservation(deps, context) });
      else if (kind === 'material_version') results.push({ index, ...commitMaterial(deps, context) });
      else if (kind === 'field') results.push({ index, ...commitField(deps, context) });
      else results.push({ index, outcome: 'rejected', source_id: source.source_id, reason: '未知候选类型' });
    } catch (error) {
      results.push({
        index,
        outcome: 'rejected',
        source_id: source.source_id,
        reason: String(error?.message ?? error ?? '候选处理失败').slice(0, 240),
      });
    }
  }
  return { rule_version: ruleRecord.version, results };
}

function syncTodoFromException(deps, exception, value, actor, now) {
  const match = /^todo:(\d+)$/u.exec(exception.object_key);
  if (!match || !['owner', 'due_at', 'status'].includes(exception.field)) return { todo: null };
  const todoId = Number(match[1]);
  const updates = { now };
  if (exception.field === 'owner') {
    const result = typeof deps.store.resolveUser === 'function' ? deps.store.resolveUser(value) : { ok: false };
    if (!result.ok) return { todo: null, warning: '负责人未解析，仅记录事实' };
    updates.assignee_userid = result.user.userid;
  } else if (exception.field === 'due_at') {
    updates.due_at = value === null ? null : String(value);
  } else if (exception.field === 'status') {
    updates.status = String(value);
  }
  const todo = deps.store.updateTodo(todoId, updates);
  if (!todo) return { todo: null, warning: '待办不存在，仅记录事实' };
  return { todo };
}

function correctionMarkdown({ fact, source, exception, actor, note }) {
  const marker = markerFor(fact.fact_id, source.source_id);
  return [
    `## ${fact.updated_at} | 更正 | 汇报人：${markdownText(actor, '未知')}`,
    markdownBullet('最新进展', note ? `裁决通过：${note}` : '裁决通过，已更正'),
    markdownBullet('原值', exception.current_value),
    markdownBullet('新值', exception.proposed_value),
    markdownBullet('来源 ID', source.source_id),
    markdownBullet('锚点', source.anchor),
    markdownBullet('记录 ID', fact.fact_id),
    '',
    marker,
  ].join('\n');
}

export function decideException(deps, input = {}) {
  const options = inputObject(input, '裁决参数');
  if (!deps?.store) throw new TypeError('decideException 需要 store');
  const exceptionId = requiredString(options.exceptionId ?? options.exception_id, 'exceptionId');
  const decision = requiredString(options.decision, 'decision');
  if (decision !== 'approve' && decision !== 'reject') throw new TypeError('decision 只能是 approve 或 reject');
  const exception = deps.store.getException(exceptionId);
  if (!exception) throw new Error('待裁决项不存在');
  if (exception.status !== 'open') throw new Error('待裁决项已处理，请刷新');
  const actor = optionalString(options.actor) ?? 'agent';
  const note = optionalString(options.note);
  const now = clock(deps);
  const current = deps.store.getFact(exception.project_id, exception.object_key, exception.field);

  if (decision === 'reject') {
    const rejected = deps.store.decideException(exceptionId, {
      decision: 'rejected',
      decidedBy: actor,
      note,
      now,
    });
    deps.store.appendAudit({
      event: 'fact.exception_decide',
      decision: 'rejected',
      actor,
      source: 'exceptions',
      details: { exception_id: exceptionId, note: note ?? null },
      now,
    });
    return { exception: rejected.exception, applied: false, fact: null, todo: null };
  }

  checkObjectScope(deps.store, exception.project_id, exception.object_key);
  activeSource(deps.store, exception.project_id, exception.source_id);
  const latest = current
    ? deps.store.listFactEvents(exception.project_id, { factId: current.fact_id, limit: 1 })[0] ?? null
    : null;
  if (Number(exception.base_event_id) !== Number(latest?.id)) {
    throw new Error('裁决基准已变化，请刷新后重试');
  }

  const recorded = deps.store.recordFact({
    projectId: exception.project_id,
    objectKey: exception.object_key,
    field: exception.field,
    value: exception.proposed_value,
    status: 'confirmed',
    sourceId: exception.source_id,
    ruleVersion: exception.rule_version,
    actor,
    reason: note ?? '人工裁决通过',
    action: 'adjudicated',
    now,
  });
  const approved = deps.store.decideException(exceptionId, {
    decision: 'approved',
    decidedBy: actor,
    note,
    now,
  });
  if (!approved.updated) throw new Error('待裁决项已处理，请刷新');
  const source = deps.store.getSource(exception.source_id);
  if (source) {
    const markdown = correctionMarkdown({ fact: recorded.fact, source, exception, actor, note });
    ensureLedgerMarker(deps, exception.project_id, 'progress.md', recorded.fact, source, markdown);
  }
  const todoResult = syncTodoFromException(deps, exception, exception.proposed_value, actor, now);
  deps.store.appendAudit({
    event: 'fact.exception_decide',
    decision: 'approved',
    actor,
    source: 'exceptions',
    details: {
      exception_id: exceptionId,
      note: note ?? null,
      todo_updated: Boolean(todoResult.todo),
      warning: todoResult.warning ?? null,
    },
    now,
  });
  return {
    exception: approved.exception,
    applied: true,
    fact: recorded.fact,
    todo: todoResult.todo,
    ...(todoResult.warning ? { warning: todoResult.warning } : {}),
  };
}

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function parseDueDate(value) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(text)) {
    const [year, month, day] = text.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function daysSince(dateValue, now) {
  const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(date.getTime())) return null;
  const days = Math.floor((startOfLocalDay(now).getTime() - startOfLocalDay(date).getTime()) / 86400000);
  return Math.max(0, days);
}

export function reviewSnapshot(deps, input = {}) {
  const options = inputObject(input, '复盘参数');
  if (!deps?.store) throw new TypeError('reviewSnapshot 需要 store');
  const projectId = requiredString(options.projectId ?? options.project_id, 'projectId');
  requireProject(deps.store, projectId);
  const now = clock(deps, options.now);
  const generatedAt = iso(now);
  const active = deps.store.getActiveRules(projectId);
  const runId = optionalString(options.runId ?? options.run_id);
  const run = runId && deps.store.db.prepare('SELECT * FROM patrol_runs WHERE run_id=? AND project_id=?').get(runId, projectId);
  if (runId && (!run || run.status !== 'running' || (options.kind && options.kind !== run.kind))) {
    throw new Error('巡查运行不存在或非运行中');
  }
  const since = run ? run.cursor_before : options.since ?? deps.store.getPatrolCursor(projectId, options.kind ?? 'daily');
  // Preserve explicit date queries. A scheduled legacy date cursor gets a
  // one-time chronological backfill so late arrivals cannot be lost.
  const dateQuery = !run && since && !isSequenceCursor(since) &&
    (options.since != null || Number.isFinite(Date.parse(since)));
  const page = dateQuery
    ? { cursor: iso(since), new_sources: deps.store.listSources(projectId, { since: iso(since), limit: DEFAULT_LIMIT })
        .filter(source => source.status === 'active' && source.kind !== 'ai_report') }
    : readReviewPage(deps.store, { projectId, runId, since, limit: DEFAULT_LIMIT });
  const openExceptions = deps.store.listExceptions(projectId, { status: 'open', limit: DEFAULT_LIMIT }).filter(item => {
    const source = deps.store.getSource(item.source_id);
    return source?.status === 'active' && source.kind !== 'ai_report';
  });
  const todos = deps.store.listTodos({ project_id: projectId });
  const incompleteTodos = todos.filter((todo) => !INCOMPLETE_TODO_STATUSES.has(String(todo.status).toLowerCase()));
  const todayStart = startOfLocalDay(now);
  const overdueTodos = incompleteTodos.filter((todo) => {
    const due = parseDueDate(todo.due_at);
    return due ? due.getTime() < todayStart.getTime() : false;
  });
  const facts = deps.store.listFacts(projectId, { limit: 1000 }).filter(fact => {
    const source = fact.source_id && deps.store.getSource(fact.source_id);
    return fact.status === 'confirmed' && source?.status === 'active' && source.kind !== 'ai_report';
  });
  const staleDays = Number(active?.rules?.stale_days ?? ruleHelpers.DEFAULT_RULES.stale_days);
  const staleCutoff = now.getTime() - staleDays * 86400000;
  const staleMaterials = facts.filter((fact) => {
    if (fact.field !== 'material_version' || fact.status !== 'confirmed') return false;
    const source = fact.source_id ? deps.store.getSource(fact.source_id) : null;
    const receivedAt = Date.parse(source?.received_at ?? '');
    return Number.isFinite(receivedAt) && receivedAt < staleCutoff;
  });
  const progressFacts = facts
    .filter((fact) => fact.field === 'observation' && fact.status === 'confirmed' && fact.value?.ledger === 'progress')
    .sort((left, right) => {
      const leftTime = Date.parse(left.value?.fact_time ?? left.updated_at);
      const rightTime = Date.parse(right.value?.fact_time ?? right.updated_at);
      return (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0);
    });
  const staleProgressDays = progressFacts.length
    ? daysSince(progressFacts[0].value?.fact_time ?? progressFacts[0].updated_at, now)
    : null;
  const missingFields = incompleteTodos
    .map((todo) => {
      const missing = [];
      if (!todo.assignee_userid) missing.push('owner');
      if (!todo.due_at) missing.push('due_at');
      return missing.length ? { todo_id: todo.id, title: todo.title, missing_fields: missing } : null;
    })
    .filter(Boolean);

  return {
    project_id: projectId,
    rule_version: active?.version ?? null,
    ...page,
    ...(run ? { kind: run.kind, window_key: run.window_key, cursor_before: run.cursor_before } : {}),
    generated_at: generatedAt,
    current_overview: readOverview(deps.store, projectId, projectDirectory(deps, projectId)),
    open_exceptions: openExceptions,
    overdue_todos: overdueTodos,
    stale_materials: staleMaterials,
    stale_progress_days: staleProgressDays,
    missing_fields: missingFields,
    recent_facts: facts.slice(0, 20),
  };
}

export function saveReport(deps, input = {}) {
  const options = inputObject(input, '报告参数');
  if (!deps?.store) throw new TypeError('saveReport 需要 store');
  const projectId = requiredString(options.projectId ?? options.project_id, 'projectId');
  requireProject(deps.store, projectId);
  const kind = requiredString(options.kind, 'kind');
  if (kind !== 'daily' && kind !== 'weekly') throw new TypeError('kind 只能是 daily 或 weekly');
  const windowKey = requiredString(options.windowKey ?? options.window_key, 'window_key');
  if (!/^[A-Za-z0-9._-]+$/u.test(windowKey)) throw new TypeError('window_key 格式无效');
  const content = options.content === undefined || options.content === null ? '' : String(options.content);
  if (content.length > MAX_REPORT_CONTENT) throw new TypeError('content 不能超过 20000 字');
  const runId = optionalString(options.runId ?? options.run_id);
  const store = deps.store;
  const now = clock(deps);
  const projectDir = projectDirectory(deps, projectId);
  const projectTarget = (name) => projectFs.assertPathWithinRoot(projectDir, path.join(projectDir, 'reports', name + '.md'));
  const stem = kind + '-' + windowKey;
  const finalContent = `> 数据截至：${iso(now)}\n\n${content}`;
  const digest = sha256(finalContent);

  // Initialize schemas outside the business transaction so a failed write
  // cannot leave the connection's migration cache ahead of its schema.
  const cursor = observedCursor(store, runId ?? '');
  const newlyInstalled = new Map();
  const onCreate = (file, digest) => newlyInstalled.set(file, digest);
  const assertActive = typeof options.assertActive === 'function' ? options.assertActive : () => {};
  assertActive();
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const run = runId && store.db.prepare('SELECT * FROM patrol_runs WHERE run_id=?').get(runId);
    if (runId && (!run || run.status !== 'running' || run.project_id !== projectId ||
        run.kind !== kind || run.window_key !== windowKey)) throw new Error('巡查运行不存在或非运行中');
    if (run?.rule_version != null && store.getActiveRules(projectId)?.version !== run.rule_version)
      throw new Error('本轮规则已变更，请重新读取项目后复盘');
    // Both the pointer and successful report/cursor commit in this transaction.
    const overview = publishOverview(store, projectId, projectDir, iso(now), onCreate);
    assertActive();
    let target = projectTarget(stem);
    if (!installImmutable(target, finalContent, digest, onCreate)) {
      // A manually edited or pre-crash report can keep its name and bytes.
      target = projectTarget(stem + '-' + digest);
      if (!installImmutable(target, finalContent, digest, onCreate)) throw new Error('报告文件冲突，已保留原文');
    }
    const relPath = path.relative(projectDir, target).split(path.sep).join('/');
    store.recordArtifact({ projectId, kind: 'report', sha256: digest, relPath, now });
    const summary = { report: relPath, sha256: digest, kind, window_key: windowKey, ...overview };
    const finished = runId ? store.finishPatrolRun(runId, {
      status: 'succeeded', cursorAfter: cursor ?? options.cursorAfter ?? options.cursor_after ?? run.cursor_before,
      summary, now,
    }) : null;
    if (runId && !finished?.updated) throw new Error('巡查运行不存在或非运行中');
    assertActive();
    store.db.exec('COMMIT');
    return { rel_path: relPath, sha256: digest, ...overview, run: finished };
  } catch (error) {
    // Cleanup while the write lock still fences competing publishers. Preserve
    // every preexisting file and any bytes edited since our hard-link install.
    try {
      for (const [file, expected] of newlyInstalled) {
        if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === expected) fs.unlinkSync(file);
      }
    } finally { store.db.exec('ROLLBACK'); }
    // A synchronous deadline check can revoke the scope inside this transaction.
    // Persist that failure again after rolling back the uncommitted success.
    if (runId && error?.code === 'BLUEBOT_TURN_STOPPED')
      store.finishPatrolRun(runId, { status: 'failed', error: error.reason ?? 'deadline', now });
    throw error;
  }
}

export function restoreOverview(deps, { projectId, expectedRevision, actor }) {
  requireProject(deps.store, projectId);
  return restorePrevious(deps.store, { projectId, expectedRevision, actor, generatedAt: iso(clock(deps)),
    projectDir: projectDirectory(deps, projectId) });
}

export default {
  registerSource,
  commitFacts,
  decideException,
  reviewSnapshot,
  restoreOverview,
  saveReport,
};