// Published project overviews are derived from confirmed, scoped records. Each
// revision owns a new file; an edited historical file is never overwritten.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertPathWithinRoot } from './projects.js';

const initialized = new WeakSet();
const labels = {
  progress: '进展', materials: '当前资料', feedback: '反馈',
  commitments: '已确认字段', todos: '待办', pending: '待裁决',
};
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

function initialize(db) {
  if (initialized.has(db)) return;
  db.exec('SAVEPOINT overview_schema');
  try {
    const existing = db.prepare("SELECT 1 FROM sqlite_master WHERE name='overview_source_seq'").get();
    db.exec(`
      CREATE TABLE IF NOT EXISTS overview_source_seq (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
        source_id TEXT NOT NULL UNIQUE REFERENCES sources(source_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS overview_source_project ON overview_source_seq(project_id,seq);
      CREATE TRIGGER IF NOT EXISTS overview_new_source AFTER INSERT ON sources BEGIN
        INSERT INTO overview_source_seq(project_id,source_id) VALUES (NEW.project_id,NEW.source_id);
      END;
      CREATE TABLE IF NOT EXISTS overview_review_pages (
        run_id TEXT PRIMARY KEY REFERENCES patrol_runs(run_id) ON DELETE CASCADE,
        first_seq INTEGER NOT NULL, last_seq INTEGER NOT NULL,
        first_event INTEGER NOT NULL, last_event INTEGER NOT NULL, has_more INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_overviews (
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, document TEXT NOT NULL, digest TEXT NOT NULL,
        PRIMARY KEY(project_id,revision)
      );
    `);
    if (!existing) db.exec(`INSERT INTO overview_source_seq(project_id,source_id)
      SELECT project_id,source_id FROM sources ORDER BY rowid`);
    db.exec('RELEASE overview_schema');
    initialized.add(db);
  } catch (error) {
    db.exec('ROLLBACK TO overview_schema; RELEASE overview_schema');
    throw error;
  }
}

const cursorOf = (seq, event) => 'srcseq:' + seq + ';event:' + event;
function decodeCursor(value) {
  const match = /^srcseq:(0|[1-9]\d*)(?:;event:(0|[1-9]\d*))?$/u.exec(String(value ?? ''));
  if (!match) return null;
  const seq = Number(match[1]);
  const event = Number(match[2] ?? 0);
  return Number.isSafeInteger(seq) && Number.isSafeInteger(event) ? { seq, event } : null;
}
export function isSequenceCursor(value) { return Boolean(decodeCursor(value)); }

// Freeze both boundaries together. A correction to a previously registered
// source has a new event ID even when its receipt time and source ID are old.
export function readReviewPage(store, { projectId, runId, since, limit = 200 }) {
  const db = store.db;
  initialize(db);
  const prior = runId && db.prepare('SELECT * FROM overview_review_pages WHERE run_id=?').get(runId);
  const previous = decodeCursor(since) ?? { seq: 0, event: 0 };
  const first = prior?.first_seq ?? previous.seq;
  const firstEvent = prior?.first_event ?? previous.event;
  const rows = db.prepare(`SELECT seq.seq, s.* FROM overview_source_seq AS seq
    JOIN sources AS s ON s.source_id=seq.source_id
    WHERE seq.project_id=? AND seq.seq>? AND seq.seq<=? ORDER BY seq.seq LIMIT ?`)
    .all(projectId, first, prior?.last_seq ?? Number.MAX_SAFE_INTEGER, limit + 1);
  const events = db.prepare(`SELECT e.id,e.fact_id,e.object_key,e.field,e.action,e.old_status,e.new_status,
    e.old_value_json,e.new_value_json,e.source_id,e.created_at,s.anchor,s.status AS source_status,s.kind AS source_kind
    FROM fact_events e LEFT JOIN sources s ON s.project_id=e.project_id AND s.source_id=e.source_id
    WHERE e.project_id=? AND e.id>? AND e.id<=? ORDER BY e.id LIMIT ?`)
    .all(projectId, firstEvent, prior?.last_event ?? Number.MAX_SAFE_INTEGER, limit + 1);
  const more = prior ? Boolean(prior.has_more) : rows.length > limit || events.length > limit;
  const sources = rows.slice(0, limit);
  const changes = events.slice(0, limit);
  const last = prior?.last_seq ?? sources.at(-1)?.seq ?? first;
  const lastEvent = prior?.last_event ?? changes.at(-1)?.id ?? firstEvent;
  if (runId && !prior) {
    const result = db.prepare(`INSERT OR IGNORE INTO overview_review_pages
      (run_id,first_seq,last_seq,first_event,last_event,has_more) VALUES (?,?,?,?,?,?)`)
      .run(runId, first, last, firstEvent, lastEvent, Number(more));
    if (!result.changes) return readReviewPage(store, { projectId, runId, since, limit });
  }
  return { cursor: cursorOf(last, lastEvent), new_sources: sources.filter(s => s.status === 'active' && s.kind !== 'ai_report'),
    fact_changes: changes.filter(e => e.source_status === 'active' && e.source_kind !== 'ai_report').map(({ old_value_json, new_value_json, ...event }) => ({
      ...event, old_value: JSON.parse(old_value_json ?? 'null'), new_value: JSON.parse(new_value_json ?? 'null'),
    })), has_more: more };
}

export function observedCursor(store, runId) {
  initialize(store.db);
  const page = store.db.prepare('SELECT last_seq,last_event FROM overview_review_pages WHERE run_id=?').get(runId);
  return page ? cursorOf(page.last_seq, page.last_event) : null;
}

function snapshotRow(db, projectId) {
  return db.prepare('SELECT * FROM project_overviews WHERE project_id=? ORDER BY revision DESC LIMIT 1').get(projectId);
}

function digestOfFile(file) {
  try { return sha(fs.readFileSync(file)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// Publish a completely written file without clobbering an existing human edit
// or exposing half a file after a crash. Both names are on the same volume.
export function installImmutable(file, content, digest, onCreate) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), '.' + crypto.randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx', flush: true });
    try { fs.linkSync(temp, file); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return digestOfFile(file) === digest;
    }
    onCreate?.(file, digest);
    return true;
  } finally { fs.rmSync(temp, { force: true }); }
}

function revisionFile(projectDir, view) {
  return assertPathWithinRoot(projectDir, path.join(projectDir, view.rel_path));
}

export function readOverview(store, projectId, projectDir) {
  initialize(store.db);
  const row = snapshotRow(store.db, projectId);
  if (!row) return null;
  const view = JSON.parse(row.document);
  return { ...view, manual_conflict: digestOfFile(revisionFile(projectDir, view)) !== row.digest };
}

function printable(value) {
  if (value === undefined || value === null) return '未设置';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function collectSections(store, projectId) {
  const db = store.db;
  const sections = Object.fromEntries(Object.keys(labels).map((key) => [key, []]));
  const facts = db.prepare(`SELECT f.*,s.anchor AS source_anchor FROM facts f
    JOIN sources s ON s.source_id=f.source_id AND s.project_id=f.project_id
    WHERE f.project_id=? AND f.status='confirmed' AND s.status='active'
    AND s.kind!='ai_report' ORDER BY f.object_key,f.field`).iterate(projectId);
  const observations = new Map();
  for (const f of facts) {
    const value = JSON.parse(f.value_json);
    let section = 'commitments';
    let text = f.object_key + ' · ' + f.field + ' = ' + printable(value);
    if (f.field === 'observation') {
      section = value?.ledger === 'feedback' ? 'feedback' : 'progress';
      text = [value?.summary, value?.detail].filter(Boolean).join(' · ');
      // Only fold identical assertions made for the same fact time. Repeated
      // status messages on different dates are separate updates.
      const key = 'observation:' + sha(JSON.stringify([section, value.summary, value.detail ?? null, value.fact_time]));
      const evidence = { source_id: f.source_id, anchor: value?.anchor ?? f.source_anchor };
      if (observations.has(key)) observations.get(key).evidence.push(evidence);
      else {
        const item = { key, text, ...evidence, evidence: [evidence] };
        observations.set(key, item);
        sections[section].push(item);
      }
      continue;
    }
    if (f.field === 'material_version') {
      section = 'materials';
      text = [value?.material ?? f.object_key, value?.version ?? printable(value), value?.summary].filter(Boolean).join(' · ');
    }
    sections[section].push({ key: f.fact_id, text, source_id: f.source_id, anchor: value?.anchor ?? f.source_anchor });
  }
  for (const todo of store.listTodos({ project_id: projectId }).sort((a, b) => a.id - b.id)) {
    sections.todos.push({ key: 'todo:' + todo.id,
      text: [todo.title, todo.status, todo.assignee_userid, todo.due_at].filter(Boolean).join(' · ') });
  }
  for (const e of db.prepare(`SELECT e.*,s.anchor FROM exceptions e
      JOIN sources s ON s.source_id=e.source_id AND s.project_id=e.project_id
      WHERE e.project_id=? AND e.status='open' AND s.status='active' ORDER BY exception_id`).iterate(projectId)) {
    sections.pending.push({ key: e.exception_id, source_id: e.source_id, anchor: e.anchor,
      text: `${e.object_key} · ${e.field}：${printable(JSON.parse(e.current_value_json ?? 'null'))} → ${printable(JSON.parse(e.proposed_value_json))}（待裁决）` });
  }
  return sections;
}

function differences(previous, current) {
  const changes = { added: [], updated: [], removed: [] };
  for (const section of Object.keys(labels)) {
    const prior = new Map((previous?.[section] ?? []).map(item => [item.key, item]));
    for (const after of current[section]) {
      const before = prior.get(after.key);
      if (!before) changes.added.push({ section, key: after.key, after });
      else if (JSON.stringify(before) !== JSON.stringify(after)) changes.updated.push({ section, key: after.key, before, after });
      prior.delete(after.key);
    }
    for (const before of prior.values()) changes.removed.push({ section, key: before.key, before });
  }
  return changes;
}

function render(view) {
  const lines = ['# 项目当前概览', '', '更新于 ' + view.generated_at + ' · 修订 ' + view.revision];
  for (const [section, heading] of Object.entries(labels)) {
    lines.push('', '## ' + heading, '');
    for (const item of view.sections[section]) {
      const evidence = (item.evidence ?? [item]).map(ref => [ref.source_id, ref.anchor].filter(Boolean).join(' / ')).filter(Boolean).join('、');
      lines.push('- ' + item.text.replace(/[\r\n]+/g, ' ') + (evidence ? ' 〔' + evidence + '〕' : ''));
    }
    if (!view.sections[section].length) lines.push('本栏暂无记录。');
  }
  return lines.join('\n') + '\n';
}

// Caller holds the same SQLite write transaction as the report completion.
// Immutable, content-addressed files can be left by a crash before COMMIT;
// only a committed SQLite revision becomes visible to the UI or project tool.
export function publishOverview(store, projectId, projectDir, generatedAt, onCreate) {
  initialize(store.db);
  const prev = readOverview(store, projectId, projectDir);
  if (prev?.manual_conflict) return { overview_status: 'manual_conflict', overview_revision: prev.revision };
  const rule = store.getActiveRules(projectId);
  if (!rule || rule.rules?.automation?.publish_overview === false)
    return { overview_status: 'disabled', overview_revision: prev?.revision ?? null };
  const sections = collectSections(store, projectId);
  const changes = differences(prev?.sections, sections);
  if (prev && prev.rule_version === rule.version && !changes.added.length && !changes.updated.length && !changes.removed.length)
    return { overview_status: 'unchanged', overview_revision: prev.revision };
  const revision = (prev?.revision ?? 0) + 1;
  const view = { revision, previous_revision: prev?.revision ?? null, generated_at: generatedAt,
    rule_version: rule.version, sections, changes };
  persistRevision(store, projectId, projectDir, view, onCreate);
  store.appendAudit({ event: 'overview.publish', actor: 'patrol', source: 'overview', decision: 'published',
    details: { project_id: projectId, revision, previous_revision: view.previous_revision }, now: generatedAt });
  return { overview_status: 'published', overview_revision: revision };
}

function persistRevision(store, projectId, projectDir, view, onCreate) {
  const revision = view.revision;
  const content = render(view);
  const digest = sha(content);
  view.rel_path = `overview/rev-${revision}-${digest}.md`;
  const file = revisionFile(projectDir, view);
  if (!installImmutable(file, content, digest, onCreate)) throw new Error('概览版本文件内容冲突，已保留原文');
  store.db.prepare('INSERT INTO project_overviews(project_id,revision,document,digest) VALUES (?,?,?,?)')
    .run(projectId, revision, JSON.stringify(view), digest);
  store.recordArtifact({ projectId, kind: 'overview', sha256: digest, relPath: view.rel_path, now: view.generated_at });
}

function conflict(message) {
  return Object.assign(new Error(message), { code: 'OVERVIEW_CONFLICT' });
}

export function restorePrevious(store, { projectId, projectDir, expectedRevision, actor, generatedAt }) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new TypeError('需要指定当前修订号');
  initialize(store.db);
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const current = readOverview(store, projectId, projectDir);
    if (current?.revision !== expectedRevision) throw conflict('当前修订号已变化，请刷新');
    if (current.manual_conflict || !current.previous_revision) throw conflict('概览存在人工修改或尚无上一版');
    const row = store.db.prepare('SELECT * FROM project_overviews WHERE project_id=? AND revision=?')
      .get(projectId, current.previous_revision);
    if (!row) throw conflict('上一版概览不存在');
    const previous = JSON.parse(row.document);
    if (digestOfFile(revisionFile(projectDir, previous)) !== row.digest) throw conflict('上一版文件已修改，请核对原文');
    const evidence = new Set();
    for (const items of Object.values(previous.sections)) {
      for (const item of items) {
        for (const ref of item.evidence ?? [item]) if (ref.source_id) evidence.add(ref.source_id);
      }
    }
    const valid = store.db.prepare("SELECT 1 FROM sources WHERE project_id=? AND source_id=? AND status='active' AND kind!='ai_report'");
    for (const id of evidence) if (!valid.get(projectId, id)) throw conflict('上一版引用的来源已失效，请核对原文');
    const revision = current.revision + 1;
    const restored = { revision, previous_revision: current.revision, restored_from: previous.revision,
      generated_at: generatedAt, rule_version: previous.rule_version, sections: previous.sections,
      changes: differences(current.sections, previous.sections) };
    persistRevision(store, projectId, projectDir, restored);
    store.appendAudit({ event: 'overview.restore', actor, source: 'overview', decision: 'restored',
      details: { project_id: projectId, previous_revision: current.revision, revision, restored_from: previous.revision }, now: generatedAt });
    store.db.exec('COMMIT');
    return { overview_revision: revision, restored_from: previous.revision, current_overview: { ...restored, manual_conflict: false } };
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
}
