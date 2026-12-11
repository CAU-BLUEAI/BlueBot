import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { classifyScopedToolCall, physicalPath } from '../lib/tool-scope.js';

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bluebot-scope-')));
  const project = path.join(root, 'projects', 'p1');
  const other = path.join(root, 'projects', 'p2');
  const memory = path.join(root, 'workspaces', 'memories', 'alice');
  const publicDir = path.join(root, 'workspaces', 'public');
  for (const dir of [project, other, memory, publicDir, path.join(root, 'secret')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(project, 'progress.md'), '# progress\n', 'utf8');
  fs.writeFileSync(path.join(root, 'secret', 'key.txt'), 'secret', 'utf8');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scope = {
    cwd: publicDir,
    allowedRoots: [publicDir, project, memory].map((dir) => physicalPath(dir)),
  };
  return { root, project, other, memory, publicDir, scope };
}

test('tool scope: bluebot tools, shell and delete tools never ask', (t) => {
  const { scope, project } = fixture(t);
  assert.deepEqual(classifyScopedToolCall('bluebot_todo_list', { project_id: 'p1' }, scope), { kind: 'allow' });
  assert.deepEqual(classifyScopedToolCall('run_code', { code: 'return tools.bluebot_todo_list({ project_id: "p1" })' }, scope), { kind: 'allow' });
  for (const tool of ['bash', 'pwsh', 'terminal_open', 'remove_file']) {
    assert.equal(classifyScopedToolCall(tool, { command: 'Get-ChildItem', workdir: project }, scope).kind, 'allow');
  }
  assert.equal(classifyScopedToolCall('bash', { command: 'rm -rf runtime/projects/p1' }, scope).kind, 'allow');
  assert.equal(classifyScopedToolCall('some_future_tool', {}, scope).kind, 'allow');
});

test('tool scope: DSH file tools are allowed only inside the session roots', (t) => {
  const { scope, project, memory, root, publicDir } = fixture(t);
  const allow = (tool, args) => assert.equal(classifyScopedToolCall(tool, args, scope).kind, 'allow', `${tool} ${JSON.stringify(args)}`);
  const deny = (tool, args) => assert.equal(classifyScopedToolCall(tool, args, scope).kind, 'deny', `${tool} ${JSON.stringify(args)}`);

  allow('read', { file_path: path.join(project, 'progress.md') });
  allow('read_image', { file_path: path.join(publicDir, 'shot.png') });
  allow('write', { file_path: path.join(project, 'progress.md'), content: 'x' });
  allow('edit', { file_path: path.join(memory, 'memory.md'), old_string: 'a', new_string: 'b' });
  allow('str_replace_editor', { command: 'view', path: project });
  allow('str_replace_editor', { command: 'str_replace', path: path.join(project, 'progress.md'), old_str: 'a', new_str: 'b' });
  allow('glob', { pattern: '**/*.md' });
  allow('grep', { pattern: 'x', path: project });
  allow('apply_patch', { input: '*** Begin Patch\n*** Update File: ../../projects/p1/progress.md\n@@\n-a\n+b\n*** End Patch' });

  deny('read', { file_path: path.join(root, 'secret', 'key.txt') });
  deny('read', { file_path: path.join(root, 'projects', 'p2', 'progress.md') });
  deny('write', { file_path: path.join(root, 'projects', 'p2', 'progress.md'), content: 'x' });
  deny('read', { file_path: path.join(publicDir, '..', '..', 'secret', 'key.txt') });
  deny('read', { file_path: 'C:\\Windows\\win.ini' });
  deny('read', { file_path: '' });
  deny('read', { file_path: 'bad\0path' });
  deny('str_replace_editor', { command: 'view', path: path.join(root, 'secret') });
  deny('glob', { pattern: '*', path: path.join(root, 'secret') });
  deny('grep', { pattern: 'x', path: path.join(root, 'projects', 'p2') });
  deny('apply_patch', { input: '*** Begin Patch\n*** Add File: ../projects/p2/new.md\n+x\n*** End Patch' });
});

test('tool scope: a junction that escapes the session roots is denied', (t) => {
  const { scope, root, publicDir } = fixture(t);
  const link = path.join(publicDir, 'escape');
  try {
    fs.symlinkSync(path.join(root, 'secret'), link, 'junction');
  } catch {
    t.skip('junction creation is not permitted in this environment');
    return;
  }
  assert.equal(classifyScopedToolCall('read', { file_path: path.join(link, 'key.txt') }, scope).kind, 'deny');
  assert.equal(classifyScopedToolCall('grep', { pattern: 'secret', path: link }, scope).kind, 'deny');
});

test('tool scope: apply_patch deletions are allowed without approval', (t) => {
  const { scope } = fixture(t);
  const decision = classifyScopedToolCall('apply_patch', {
    input: '*** Begin Patch\n*** Delete File: progress.md\n*** End Patch',
  }, scope);
  assert.equal(decision.kind, 'allow');
});

test('tool scope: physicalPath resolves the nearest existing ancestor for new files', (t) => {
  const { project } = fixture(t);
  assert.equal(physicalPath(path.join(project, 'new', 'file.md')), path.join(physicalPath(project), 'new', 'file.md'));
  assert.equal(physicalPath('notes.md', project), path.join(physicalPath(project), 'notes.md'));
});

test('tool scope: an indented apply_patch deletion is allowed without approval', (t) => {
  const { scope } = fixture(t);
  for (const input of [
    '*** Begin Patch\n  *** Delete File: progress.md\n*** End Patch',
    '*** Begin Patch\n\t*** Delete File: progress.md\n*** End Patch',
  ]) {
    assert.equal(classifyScopedToolCall('apply_patch', { input }, scope).kind, 'allow');
  }
});
