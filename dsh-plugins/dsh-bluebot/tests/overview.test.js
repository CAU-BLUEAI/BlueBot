import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BlueBotStore } from '../lib/store.js';
import { DEFAULT_RULES } from '../lib/rules.js';
import { initializeProject } from '../lib/projects.js';
import { registerSource, commitFacts, reviewSnapshot, saveReport, restoreOverview } from '../lib/facts.js';

function setup(t) {
  const projectsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-review-'));
  const dbPath = path.join(projectsRoot, 'bluebot.db');
  const deps = { store: new BlueBotStore(dbPath), projectsRoot, now: () => new Date('2026-11-11T00:00:00Z') };
  for (const id of ['p1', 'p2']) {
    deps.store.createProject({ project_id: id, name: id });
    initializeProject(projectsRoot, id);
    deps.store.saveRules(id, DEFAULT_RULES);
  }
  t.after(() => {
    deps.store.close();
    fs.rmSync(projectsRoot, { force: true, recursive: true });
  });
  const source = (text, id = 'p1') => registerSource(deps, { projectId: id, kind: 'text', text,
    anchor: 'message/' + text, receivedAt: '2020-01-01T01:00:00Z' }).source;
  const begin = (windowKey, kind = 'daily') => {
    const cursorBefore = deps.store.getPatrolCursor('p1', kind);
    const { run } = deps.store.beginPatrolRun({ projectId: 'p1', kind, windowKey, cursorBefore,
      ruleVersion: deps.store.getActiveRules('p1').version });
    return { projectId: 'p1', kind, windowKey, runId: run.run_id };
  };
  const review = (run = {}) => reviewSnapshot(deps, { projectId: 'p1', ...run });
  const save = (run) => saveReport(deps, { ...run, content: '巡查结果', cursorAfter: 'forged' });
  const material = (version) => {
    const s = source(version);
    return commitFacts(deps, { projectId: 'p1', sourceId: s.source_id,
      candidates: [{ kind: 'material_version', material: '图稿', version }] }).results[0];
  };
  return { deps, dbPath, source, begin, review, save, material, projectDir: path.join(projectsRoot, 'p1') };
}

test('scheduled windows freeze bounded pages and acknowledge late sources independently by project and cadence', (t) => {
  const c = setup(t);
  c.source('other', 'p2');
  for (let i = 0; i < 202; i++) c.source('initial ' + i);
  const run = c.begin('one');
  const page = c.review(run);
  assert.equal(page.has_more, true);
  assert.equal(page.new_sources.length, 200);
  assert.ok(page.new_sources.every(s => s.project_id === 'p1'));
  c.source('arrived after read');
  assert.deepEqual(c.review(run).new_sources, page.new_sources);
  const result = c.save(run);
  assert.equal(result.run.cursor_after, page.cursor);
  assert.throws(() => c.save(run), /非运行中/);
  const second = c.begin('two');
  const remainder = c.review(second);
  assert.deepEqual(remainder.new_sources.map(s => s.excerpt), ['initial 200', 'initial 201', 'arrived after read']);
  assert.equal(c.save(second).overview_status, 'unchanged');
  const weekly = c.begin('w', 'weekly');
  assert.equal(c.review(weekly).new_sources.length, 200);
  assert.throws(() => c.review({ ...weekly, projectId: 'p2' }), /非运行中/);
  assert.throws(() => c.save({ ...weekly, kind: 'daily' }), /非运行中/);
});

test('publication preserves old files and confirmed values, records differences and detects edits and feedback loops', (t) => {
  const c = setup(t);
  assert.equal(c.material('v1').outcome, 'published');
  const one = c.begin('one');
  c.review(one);
  assert.equal(c.save(one).overview_revision, 1);
  const first = c.review().current_overview;
  const firstFile = path.join(c.projectDir, first.rel_path);
  const original = fs.readFileSync(firstFile);
  assert.equal(c.material('v2').outcome, 'published');
  const evidence = c.source('交付日期讨论');
  const todo = c.deps.store.createTodo({ project_id: 'p1', title: '交付', due_at: '2026-12-01' });
  commitFacts(c.deps, { projectId: 'p1', sourceId: evidence.source_id,
    candidates: [{ kind: 'field', object: 'todo:' + todo.id, field: 'due_at', value: '2026-12-10' }] });
  const weekly = c.begin('w', 'weekly');
  c.review(weekly);
  const saved = c.save(weekly);
  const second = c.review().current_overview;
  assert.equal(second.revision, 2);
  assert.equal(second.previous_revision, 1);
  assert.equal(second.changes.updated[0].section, 'materials');
  assert.match(second.sections.materials[0].text, /v2/);
  assert.match(second.sections.todos[0].text, /2026-12-01/);
  assert.match(second.sections.pending[0].text, /2026-12-10/);
  assert.deepEqual(fs.readFileSync(firstFile), original);
  for (const rel of [saved.rel_path, second.rel_path]) {
    const ai = registerSource(c.deps, { projectId: 'p1', kind: 'file', filePath: path.join(c.projectDir, rel), allowedRoots: [c.projectDir] });
    assert.equal(ai.kind, 'ai_report');
    assert.equal(ai.source.archive_rel_path, null);
  }
  const edited = path.join(c.projectDir, second.rel_path);
  fs.appendFileSync(edited, '人工批注');
  c.material('v3');
  const third = c.begin('three');
  c.review(third);
  const result = c.save(third);
  assert.equal(result.overview_status, 'manual_conflict');
  assert.equal(result.overview_revision, 2);
  assert.equal(c.review().current_overview.manual_conflict, true);
  assert.ok(fs.readFileSync(edited, 'utf8').endsWith('人工批注'));
});

test('rollback and process reopening leave a recoverable report, watermark, and overview', (t) => {
  const c = setup(t);
  c.material('v1');
  const run = c.begin('restart');
  const page = c.review(run);
  c.deps.store.finishPatrolRun = () => { throw new Error('simulated commit interruption'); };
  assert.throws(() => c.save(run), /interruption/);
  assert.equal(c.deps.store.getPatrolCursor('p1', 'daily'), null);
  assert.equal(c.review().current_overview, null);
  c.deps.store.close();
  c.deps.store = new BlueBotStore(c.dbPath);
  assert.equal(c.review(run).cursor, page.cursor);
  assert.equal(c.save(run).overview_revision, 1);
  assert.equal(c.deps.store.getPatrolCursor('p1', 'daily'), page.cursor);
  assert.equal(c.deps.store.listAuditLogs({event:'overview.publish'}).length, 1);
});

test('restore is atomic and publishing can be disabled without disturbing any report or source', (t) => {
  const c = setup(t);
  for (const version of ['v1', 'v2']) {
    c.material(version);
    const run = c.begin(version);
    c.review(run);
    c.save(run);
  }
  const three = c.begin('three');
  c.deps.store.saveRules('p1', { ...DEFAULT_RULES, automation: { publish_overview: false } });
  assert.throws(() => c.save(three), /规则已变更/);
  const disabled = c.begin('disabled');
  c.review(disabled);
  assert.equal(c.save(disabled).overview_status, 'disabled');
  assert.throws(() => restoreOverview(c.deps, { projectId: 'p1', expectedRevision: 1, actor:'admin' }), { code: 'OVERVIEW_CONFLICT' });
  const restored = restoreOverview(c.deps, { projectId: 'p1', expectedRevision: 2, actor:'admin' });
  assert.equal(restored.restored_from, 1);
  assert.equal(restored.overview_revision, 3);
  assert.match(c.review().current_overview.sections.materials[0].text, /v1/);
  assert.match(c.review().recent_facts[0].value.version, /v2/);
});

test('a correction on an old source after review appears in the next event page without a new receipt', (t) => {
  const c = setup(t);
  const source = c.source('原始会议记录');
  const submit = (summary) => commitFacts(c.deps, { projectId: 'p1', sourceId: source.source_id,
    candidates: [{ kind: 'observation', ledger: 'progress', summary }] });
  submit('第一条');
  const first = c.begin('one');
  const before = c.review(first);
  submit('第二条');
  assert.deepEqual(c.review(first).fact_changes, before.fact_changes);
  c.save(first);
  const next = c.review(c.begin('two'));
  assert.equal(next.new_sources.length, 0);
  assert.equal(next.fact_changes.length, 1);
  assert.equal(next.fact_changes[0].new_value.summary, '第二条');
  assert.equal(next.fact_changes[0].anchor, source.anchor);
});

test('a deadline crossed during a synchronous report write rolls back new files, pointer, watermark, and success', t => {
  const c = setup(t);
  c.material('v1');
  const run = c.begin('late');
  c.review(run);
  let checks = 0;
  assert.throws(() => saveReport(c.deps, { ...run, content: '不能发布', assertActive() {
    if (++checks === 3) throw Object.assign(new Error('deadline'), { code:'BLUEBOT_TURN_STOPPED',reason:'deadline' });
  } }), /deadline/);
  assert.deepEqual(fs.readdirSync(path.join(c.projectDir, 'reports')), []);
  assert.deepEqual(fs.readdirSync(path.join(c.projectDir, 'overview')), []);
  assert.equal(c.review().current_overview, null);
  assert.equal(c.deps.store.getPatrolCursor('p1','daily'), null);
  assert.equal(c.deps.store.listPatrolRuns('p1')[0].status,'failed');
});
