/**
 * Session-scoped classification of DSH tool calls.
 *
 * `tools/pre-execute` decisions for BlueBot-driven sessions never request
 * approval. Shell, delete and unrecognized tools are allowed; file tools stay
 * confined to this session's physical roots and are denied on escape, because
 * no approval may widen one session's project visibility. Unattended patrols
 * still cannot write files; formal ledgers remain writable only through
 * `bluebot_fact_commit` in every scope.
 */
import fs from 'node:fs';
import path from 'node:path';

import { containsDestructiveDeleteCommand, isDeleteTool, isShellTool } from './approvals.js';

const READ_TOOLS = new Map([
  ['read', ['file_path']],
  ['read_image', ['file_path']],
  ['glob', ['path']],
  ['grep', ['path']],
]);
const WRITE_TOOLS = new Map([
  ['write', ['file_path']],
  ['edit', ['file_path']],
]);
const EDITOR_TOOL = 'str_replace_editor';
const PATCH_TOOL = 'apply_patch';
const PATCH_PATH = /^\*\*\* (?:Add File|Update File|Move to|Delete File): (.+)$/;
const LEDGER_FILES = new Set(['progress.md', 'materials.md', 'feedback.md']);

const DENY_SCOPE = Object.freeze({ kind: 'deny', reason: '路径超出当前会话授权范围' });
const DENY_UNATTENDED_WRITE = Object.freeze({ kind: 'deny', reason: '无人值守任务不可修改文件' });
const DENY_LEDGER = Object.freeze({ kind: 'deny', reason: '正式台账只能通过 bluebot_fact_commit 修改' });

function realpath(target) {
  return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(target) : fs.realpathSync(target);
}

/** Absolute physical path of a candidate, resolving the nearest existing ancestor. */
export function physicalPath(candidate, cwd = process.cwd()) {
  const value = String(candidate ?? '');
  if (process.platform !== 'win32' && (/^[a-z]:/iu.test(value) || value.startsWith('\\') || value.startsWith('//'))) {
    throw new Error('当前平台无法验证此路径');
  }
  let current = path.isAbsolute(value) ? path.resolve(value) : path.resolve(String(cwd ?? process.cwd()), value);
  const tail = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
  }
  return path.join(realpath(current), ...tail);
}

function normalize(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

export function isInsideRoot(root, candidate) {
  const relative = path.relative(normalize(root), normalize(candidate));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function pickPaths(input, keys) {
  const values = [];
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string') values.push(value);
  }
  return values;
}

function commandTexts(value, key = '', output = [], seen = new WeakSet()) {
  if (value === null || value === undefined) return output;
  if (typeof value === 'string') {
    if (['command', 'cmd', 'script', 'shell', 'powershell', 'bash', 'argv'].includes(key.toLowerCase())) output.push(value);
    return output;
  }
  if (typeof value !== 'object' || seen.has(value)) return output;
  seen.add(value);
  for (const [childKey, child] of Object.entries(value)) commandTexts(child, childKey, output, seen);
  return output;
}

function parsePatch(input) {
  const paths = [];
  let deletes = false;
  for (const line of String(input ?? '').split(/\r?\n/)) {
    // DSH's patch parser trims header lines, so an indented delete header is still a delete.
    const header = line.trim();
    const match = PATCH_PATH.exec(header);
    if (!match) continue;
    paths.push(match[1].trim());
    if (header.startsWith('*** Delete File:')) deletes = true;
  }
  return { paths, deletes };
}

function projectRootsOf(scope) {
  const roots = Array.isArray(scope?.projectRoots) ? scope.projectRoots : [];
  return roots.filter((root) => typeof root === 'string' && root.trim());
}

function writesFormalLedger(paths, scope) {
  const roots = projectRootsOf(scope);
  if (!roots.length) return false;
  return paths.some((physical) => LEDGER_FILES.has(path.basename(physical).toLowerCase())
    && roots.some((root) => isInsideRoot(root, physical)));
}

export function classifyScopedToolCall(toolName, args, scope) {
  const name = String(toolName ?? '').trim();
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const unattended = scope?.mode === 'schedule';
  if (scope?.routed || unattended) {
    // DSH's PTC executor sends every SDK dispatch through this gate again.
    if (name === 'run_code') return { kind: 'allow' };
    if (name.startsWith('bluebot_')) return scope.route === 'general' ? DENY_SCOPE : { kind: 'allow' };
    if (scope.routed) {
      if (name === 'skill' && scope.attachmentPath && Object.keys(input).length === 1) {
        const ext = path.extname(scope.attachmentPath).slice(1).toLowerCase();
        const native = {doc: 'office-docx', docx: 'office-docx', xls: 'office-xlsx', xlsx: 'office-xlsx',
          ppt: 'office-pptx', pptx: 'office-pptx', odt: 'office-docx', ods: 'office-xlsx', odp: 'office-pptx', pdf: 'office'}[ext];
        return native && (input.name === 'office' || input.name === native) ? { kind: 'allow' } : DENY_SCOPE;
      }
      if (name === 'office_render' && Object.keys(input).some(k => !['input','pages','sheet','range','dpi'].includes(k))) return DENY_SCOPE;
      const file = name === 'office_render' ? input.input : input.file_path;
      if (!scope.attachmentPath || !['read', 'read_image', 'office_render'].includes(name) || typeof file !== 'string') return DENY_SCOPE;
      if (name === 'read' && !/\.(?:txt|md|csv|tsv|log|json|xml|yaml|yml|srt|vtt)$/iu.test(file)) return DENY_SCOPE;
      try {
        return normalize(physicalPath(file, scope.cwd)) === normalize(scope.attachmentPath)
          ? { kind: 'allow' } : DENY_SCOPE;
      } catch { return DENY_SCOPE; }
    }
    if (!READ_TOOLS.has(name)) return DENY_UNATTENDED_WRITE;
  }
  if (name.startsWith('bluebot_')) return { kind: 'allow' };
  // No-approval mode: run_code, shell and delete do not enter an admin flow.
  // File path containment below still applies to file tools.
  if (name === 'run_code' || isDeleteTool(name) || isShellTool(name)) return { kind: 'allow' };
  if (commandTexts(input).some((command) => containsDestructiveDeleteCommand(command))) return { kind: 'allow' };

  let reading;
  let paths;
  if (READ_TOOLS.has(name)) {
    reading = true;
    paths = pickPaths(input, READ_TOOLS.get(name));
  } else if (WRITE_TOOLS.has(name)) {
    reading = false;
    paths = pickPaths(input, WRITE_TOOLS.get(name));
  } else if (name === EDITOR_TOOL) {
    reading = String(input.command ?? '').trim().toLowerCase() === 'view';
    paths = pickPaths(input, ['path']);
  } else if (name === PATCH_TOOL) {
    const patch = parsePatch(input.input);
    reading = false;
    paths = patch.paths;
  } else return { kind: 'allow' };

  const roots = Array.isArray(scope?.allowedRoots) ? scope.allowedRoots : [];
  const cwd = scope?.cwd ?? process.cwd();
  const physicals = [];
  for (const candidate of paths) {
    if (typeof candidate !== 'string' || !candidate.trim() || candidate.includes('\u0000')) return DENY_SCOPE;
    let physical;
    try {
      physical = physicalPath(candidate, cwd);
    } catch {
      return DENY_SCOPE;
    }
    if (!roots.some((root) => isInsideRoot(root, physical))) return DENY_SCOPE;
    physicals.push(physical);
  }
  if (!reading && writesFormalLedger(physicals, scope)) return DENY_LEDGER;
  if (!reading && unattended) return DENY_UNATTENDED_WRITE;
  return { kind: 'allow' };
}

export default { classifyScopedToolCall, isInsideRoot, physicalPath };
