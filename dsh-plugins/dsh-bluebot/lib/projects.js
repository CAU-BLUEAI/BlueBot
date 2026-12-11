import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class ProjectPathError extends Error {
  constructor(message, code = 'PROJECT_PATH_INVALID') {
    super(message);
    this.name = 'ProjectPathError';
    this.code = code;
  }
}

const LEDGER_HEADERS = Object.freeze({
  'progress.md': '# 项目进度\n\n',
  'materials.md': '# 资料更新\n\n',
  'feedback.md': '# 反馈汇总\n\n',
});

function pathForCompare(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function canonicalizeAllowMissing(value) {
  let current = path.resolve(value);
  const suffix = [];
  for (;;) {
    try {
      return path.resolve(fs.realpathSync.native(current), ...suffix.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT') return path.resolve(value);
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(value);
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

export function isPathWithinRoot(root, candidate, { allowRoot = false } = {}) {
  if (typeof root !== 'string' || typeof candidate !== 'string') return false;
  const rootPath = pathForCompare(canonicalizeAllowMissing(root));
  const candidatePath = pathForCompare(canonicalizeAllowMissing(candidate));
  if (rootPath === candidatePath) return allowRoot;
  const relative = path.relative(rootPath, candidatePath);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function assertPathWithinRoot(root, candidate, { allowRoot = false, label = '路径' } = {}) {
  if (!isPathWithinRoot(root, candidate, { allowRoot })) {
    throw new ProjectPathError(`${label}必须严格位于 projectsRoot 内`, 'PROJECT_PATH_OUTSIDE_ROOT');
  }
  return path.resolve(candidate);
}

function validateProjectId(projectId) {
  const value = String(projectId ?? '').trim();
  if (!value) throw new ProjectPathError('project_id 不能为空', 'PROJECT_ID_INVALID');
  if (value === '.' || value === '..' || /[<>:"/\\|?*\u0000-\u001f]/u.test(value)) {
    throw new ProjectPathError('project_id 含非法路径字符', 'PROJECT_ID_INVALID');
  }
  return value;
}

function normalizeLedgerName(ledger) {
  const name = String(ledger ?? '').trim();
  const withExtension = name.endsWith('.md') ? name : `${name}.md`;
  if (path.basename(withExtension) !== withExtension || !/^[A-Za-z0-9._-]+\.md$/.test(withExtension)) {
    throw new ProjectPathError('台账文件名非法', 'PROJECT_LEDGER_INVALID');
  }
  return withExtension;
}

export function resolveProjectDir(projectsRoot, projectId) {
  const root = path.resolve(projectsRoot);
  const id = validateProjectId(projectId);
  const projectDir = path.resolve(root, id);
  assertPathWithinRoot(root, projectDir, { label: '项目目录' });
  return projectDir;
}

function ensureLedgerFile(filePath, header) {
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, header, 'utf8');
}

export function initializeProject(projectsRoot, projectId) {
  const root = path.resolve(projectsRoot);
  fs.mkdirSync(root, { recursive: true });
  const projectDir = resolveProjectDir(root, projectId);
  fs.mkdirSync(projectDir, { recursive: true });
  assertPathWithinRoot(root, projectDir, { label: '项目目录' });
  const files = {};
  for (const [name, header] of Object.entries(LEDGER_HEADERS)) {
    const filePath = path.join(projectDir, name);
    ensureLedgerFile(filePath, header);
    files[name] = filePath;
  }
  const archiveDir = path.join(projectDir, 'archive');
  fs.mkdirSync(archiveDir, { recursive: true });
  assertPathWithinRoot(root, archiveDir, { label: '归档目录' });
  return { projectId: validateProjectId(projectId), projectDir, archiveDir, files };
}

export const initProject = initializeProject;

function formatTimestamp(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) throw new TypeError('无效时间');
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDateTag(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) throw new TypeError('无效时间');
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function markdownValue(value, fallback = '-') {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value).replace(/\r\n?/g, '\n');
}

function bullet(label, value, fallback = '-') {
  const lines = markdownValue(value, fallback).split('\n');
  const first = lines.shift() ?? fallback;
  const rest = lines.map((line) => `  ${line}`).join('\n');
  return `- **${label}**：${first}${rest ? `\n${rest}` : ''}`;
}

export function formatLedgerEntry(kind, entry, options = {}) {
  if (typeof entry === 'string') return entry.replace(/\r\n?/g, '\n').trim();
  if (!entry || typeof entry !== 'object') throw new TypeError('台账条目必须是字符串或对象');
  if (typeof entry.markdown === 'string') return entry.markdown.replace(/\r\n?/g, '\n').trim();
  const normalizedKind = String(kind ?? '').replace(/\.md$/i, '').toLowerCase();
  const timestamp = entry.timestamp ?? entry.time ?? formatTimestamp(entry.now ?? options.now ?? new Date());
  const reporter = markdownValue(entry.reporter ?? entry.submitter ?? entry.created_by ?? entry.createdBy, '未知');
  if (normalizedKind === 'progress') {
    return [
      `## ${timestamp} | 汇报人：${reporter}`,
      bullet('模块/范围', entry.module ?? entry.scope),
      bullet('最新进展', entry.progress ?? entry.summary ?? entry.content),
      bullet('风险/卡点', entry.risks ?? entry.risk ?? entry.blockers, '无'),
      bullet('预计节点', entry.due ?? entry.eta ?? entry.expected_date, '未提供'),
      ...(entry.next ? [bullet('下一步', entry.next)] : []),
    ].join('\n');
  }
  if (normalizedKind === 'materials' || normalizedKind === 'material') {
    const title = markdownValue(entry.title ?? entry.name ?? entry.filename ?? entry.fileName, '资料更新');
    return [
      `## ${timestamp} | ${title}（提交人：${reporter}）`,
      bullet('变更摘要', entry.summary ?? entry.changeSummary ?? entry.content),
      bullet('归档文件', entry.archive_rel_path ?? entry.archivePath ?? entry.archive, '-'),
      bullet('通知状态', entry.notifyStatus ?? entry.notify_status, '未通知'),
    ].join('\n');
  }
  if (normalizedKind === 'feedback') {
    const source = markdownValue(entry.source, '企微消息');
    const content = markdownValue(entry.content ?? entry.summary ?? entry.feedback, '-');
    return [
      `## ${timestamp} | 反馈汇总（提交人：${reporter}）`,
      bullet('来源', source),
      '- **反馈内容**：',
      ...content.split('\n').map((line) => `  ${line}`),
    ].join('\n');
  }
  return [
    `## ${timestamp} | ${markdownValue(entry.title, normalizedKind || '记录')}`,
    markdownValue(entry.content ?? entry.summary, ''),
  ].filter(Boolean).join('\n');
}
function inferProjectsRoot(projectDir, options = {}) {
  return path.resolve(options.projectsRoot ?? path.dirname(path.resolve(projectDir)));
}

export function appendMarkdownEntry(projectDir, fileName, entry, options = {}) {
  const root = inferProjectsRoot(projectDir, options);
  const absoluteProjectDir = path.resolve(projectDir);
  assertPathWithinRoot(root, absoluteProjectDir, { label: '项目目录' });
  const ledgerName = normalizeLedgerName(fileName);
  const target = path.join(absoluteProjectDir, ledgerName);
  assertPathWithinRoot(absoluteProjectDir, target, { label: '台账文件' });
  fs.mkdirSync(absoluteProjectDir, { recursive: true });
  const kind = options.kind ?? ledgerName.replace(/\.md$/i, '');
  const formatted = formatLedgerEntry(kind, entry, options);
  const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8').replace(/^\uFEFF/u, '') : LEDGER_HEADERS[ledgerName] ?? `# ${ledgerName}\n\n`;
  const lines = existing.split(/\r?\n/);
  const header = lines[0]?.startsWith('# ') ? lines.shift() : '';
  const body = lines.join('\n').trim();
  const next = header
    ? `${header}\n\n${formatted}${body ? `\n\n${body}` : ''}\n`
    : `${formatted}${body ? `\n\n${body}` : ''}\n`;
  fs.writeFileSync(target, next, 'utf8');
  return {
    path: target,
    ledger_rel_path: path.relative(absoluteProjectDir, target).split(path.sep).join('/'),
    markdown: formatted,
  };
}

export function appendLedgerEntry(projectsRoot, projectId, ledger, entry, options = {}) {
  const initialized = initializeProject(projectsRoot, projectId);
  return appendMarkdownEntry(initialized.projectDir, normalizeLedgerName(ledger), entry, {
    ...options,
    projectsRoot,
    kind: options.kind ?? normalizeLedgerName(ledger).replace(/\.md$/i, ''),
  });
}

function appendConvenience(ledgerName) {
  return function append(...args) {
    if (args.length >= 3 && typeof args[0] === 'string' && typeof args[1] === 'string') {
      const [projectsRoot, projectId, entry, options = {}] = args;
      return appendLedgerEntry(projectsRoot, projectId, ledgerName, entry, options);
    }
    const [projectDir, entry, options = {}] = args;
    return appendMarkdownEntry(projectDir, ledgerName, entry, options);
  };
}

export const appendProgress = appendConvenience('progress.md');
export const appendMaterial = appendConvenience('materials.md');
export const appendFeedback = appendConvenience('feedback.md');

export function readLedger(projectsRoot, projectId, ledger) {
  const projectDir = resolveProjectDir(projectsRoot, projectId);
  const target = path.join(projectDir, normalizeLedgerName(ledger));
  assertPathWithinRoot(projectDir, target, { label: '台账文件' });
  return fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
}

function normalizeVersionTag(versionTag) {
  if (versionTag === undefined || versionTag === null || String(versionTag).trim() === '') return null;
  const value = String(versionTag).trim().replace(/^v/i, '');
  if (!/^\d+(?:\.\d+)*$/.test(value)) {
    throw new ProjectPathError('versionTag 必须形如 v1、2 或 v2.3', 'PROJECT_VERSION_TAG_INVALID');
  }
  return `v${value}`;
}

function nextVersionForDate(archiveDir, dateTag, originalName) {
  if (!fs.existsSync(archiveDir)) return 'v1';
  const prefix = `${dateTag}_v`;
  let maximum = 0;
  for (const name of fs.readdirSync(archiveDir)) {
    if (!name.startsWith(prefix) || !name.endsWith(`_${originalName}`)) continue;
    const match = /^.*_v(\d+)(?:\.\d+)*_/u.exec(name);
    if (match) maximum = Math.max(maximum, Number(match[1]));
  }
  return `v${maximum + 1}`;
}

export function archiveMaterial(projectDir, sourcePath, versionTag, options = {}) {
  if (versionTag && typeof versionTag === 'object') {
    options = versionTag;
    versionTag = options.versionTag;
  }
  const absoluteProjectDir = path.resolve(projectDir);
  const projectsRoot = inferProjectsRoot(absoluteProjectDir, options);
  assertPathWithinRoot(projectsRoot, absoluteProjectDir, { label: '项目目录' });
  const source = path.resolve(sourcePath);
  assertPathWithinRoot(projectsRoot, source, { label: '源文件' });
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
    throw new ProjectPathError('源文件不存在或不是普通文件', 'PROJECT_SOURCE_INVALID');
  }
  const archiveDir = path.join(absoluteProjectDir, 'archive');
  fs.mkdirSync(archiveDir, { recursive: true });
  assertPathWithinRoot(projectsRoot, archiveDir, { label: '归档目录' });

  const dateTag = formatDateTag(options.now ?? new Date());
  const originalName = path.basename(source);
  if (!originalName || originalName === '.' || originalName === '..') {
    throw new ProjectPathError('源文件名非法', 'PROJECT_SOURCE_INVALID');
  }
  let requested = normalizeVersionTag(versionTag);
  let archivePath;
  let archiveRel;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    if (!requested) requested = nextVersionForDate(archiveDir, dateTag, originalName);
    const candidateName = `${dateTag}_${requested}_${originalName}`;
    const candidate = path.join(archiveDir, candidateName);
    assertPathWithinRoot(projectsRoot, candidate, { label: '归档文件' });
    try {
      fs.copyFileSync(source, candidate, fs.constants.COPYFILE_EXCL);
      archivePath = candidate;
      archiveRel = path.relative(absoluteProjectDir, candidate).split(path.sep).join('/');
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      requested = nextVersionForDate(archiveDir, dateTag, originalName);
    }
  }
  if (!archivePath) throw new ProjectPathError('无法分配唯一归档版本', 'PROJECT_ARCHIVE_COLLISION');
  const data = fs.readFileSync(archivePath);
  return {
    archive_rel_path: archiveRel,
    size_bytes: data.byteLength,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
  };
}

export const initProjectDirectory = initializeProject;
export const appendEntry = appendMarkdownEntry;
export const prependMarkdownEntry = appendMarkdownEntry;
export { formatTimestamp, formatDateTag };
export default { initializeProject, initProject, resolveProjectDir, appendMarkdownEntry, appendLedgerEntry, appendProgress, appendMaterial, appendFeedback, readLedger, archiveMaterial };