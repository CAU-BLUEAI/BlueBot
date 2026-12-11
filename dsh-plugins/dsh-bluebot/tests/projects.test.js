import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import {
  ProjectPathError,
  appendProgress,
  archiveMaterial,
  initializeProject,
  readLedger,
  resolveProjectDir,
} from '../lib/projects.js';

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-projects-'));
}

test('projects: initialization creates standard ledgers and archive directory', () => {
  const root = tempRoot();
  try {
    const initialized = initializeProject(root, 'p1');
    assert.equal(fs.existsSync(initialized.files['progress.md']), true);
    assert.equal(fs.existsSync(initialized.files['materials.md']), true);
    assert.equal(fs.existsSync(initialized.files['feedback.md']), true);
    assert.equal(fs.statSync(initialized.archiveDir).isDirectory(), true);
    assert.match(fs.readFileSync(initialized.files['progress.md'], 'utf8'), /^# 项目进度/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('projects: entries prepend below the Markdown header in reverse time order', () => {
  const root = tempRoot();
  try {
    initializeProject(root, 'p1');
    appendProgress(root, 'p1', { timestamp: '2026-12-08 10:00', reporter: 'Alice', module: 'A', progress: 'first' });
    appendProgress(root, 'p1', { timestamp: '2026-12-08 11:00', reporter: 'Bob', module: 'B', progress: 'second' });
    const text = readLedger(root, 'p1', 'progress');
    assert.ok(text.startsWith('# 项目进度'));
    assert.ok(text.indexOf('2026-12-08 11:00') < text.indexOf('2026-12-08 10:00'));
    assert.match(text, /\*\*最新进展\*\*：second/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('projects: archive uses date/version names, prevents overwrite, and hashes bytes', () => {
  const root = tempRoot();
  try {
    const initialized = initializeProject(root, 'p1');
    const source = path.join(root, 'source.txt');
    fs.writeFileSync(source, 'material-v1', 'utf8');
    const now = new Date(2026, 11, 8, 12, 0, 0);
    const first = archiveMaterial(initialized.projectDir, source, 'v1', { projectsRoot: root, now });
    const second = archiveMaterial(initialized.projectDir, source, 'v1', { projectsRoot: root, now });
    assert.equal(first.archive_rel_path, 'archive/20261208_v1_source.txt');
    assert.equal(second.archive_rel_path, 'archive/20261208_v2_source.txt');
    assert.equal(first.size_bytes, Buffer.byteLength('material-v1'));
    assert.equal(first.sha256, crypto.createHash('sha256').update('material-v1').digest('hex'));
    assert.equal(fs.readFileSync(path.join(initialized.projectDir, first.archive_rel_path), 'utf8'), 'material-v1');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('projects: project ids and archive source paths cannot escape projectsRoot', () => {
  const root = tempRoot();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-outside-'));
  try {
    initializeProject(root, 'safe');
    assert.throws(() => resolveProjectDir(root, '../escape'), ProjectPathError);
    const outsideFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(outsideFile, 'secret', 'utf8');
    assert.throws(
      () => archiveMaterial(path.join(root, 'safe'), outsideFile, 'v1', { projectsRoot: root }),
      ProjectPathError,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});