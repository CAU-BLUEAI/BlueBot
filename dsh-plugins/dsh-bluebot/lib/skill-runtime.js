import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const READ = ['project_resolve', 'project_review'];
const TODO_READ = [...READ, 'todo_list', 'user_resolve'];
const CAPABILITIES = {
  'project-context-align': [...TODO_READ, 'project_list'],
  'project-record': [...READ, 'source_register', 'fact_commit', 'archive_material'],
  'feedback-summary': [...READ, 'source_register', 'fact_commit'],
  'todo-tracker': [...TODO_READ, 'source_register', 'fact_commit', 'todo_upsert'],
  'project-notify': [...READ, 'user_resolve', 'wecom_send'],
  'schedule-checkin': [...READ, 'todo_list', 'todo_upsert', 'report_save'],
  'office-doc-extract': [],
};
const READ_ONLY = new Set([...TODO_READ, 'project_list']);
const LABELS = {
  published: '已登记', unchanged: '已有相同记录', needs_adjudication: '待裁决，原值保留', rejected: '未采纳',
};

function neededSkills(segment) {
  const chosen = [];
  if (segment.route === 'project') {
    const primary = {
      record: 'project-record', query: 'project-context-align', feedback: 'feedback-summary',
      todo: 'todo-tracker', notify: 'project-notify', patrol: 'schedule-checkin',
    }[segment.intent];
    if (primary) chosen.push(primary);
  }
  if (segment.intent === 'office' || segment.hasAttachment) chosen.push('office-doc-extract');
  return chosen;
}

function loadBody(skillsRoot, name) {
  const root = fs.realpathSync(skillsRoot);
  const file = fs.realpathSync(path.join(root, name, 'SKILL.md'));
  if (path.relative(root, file) !== path.join(name, 'SKILL.md')) throw new Error('技能目录不匹配');
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('技能正文不可用');
  const bytes = fs.readFileSync(file);
  const body = bytes.toString('utf8').replace(/^\uFEFF/u, '');
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(body);
  if (!header || /^name:\s*([\w-]+)\s*$/mu.exec(header[1])?.[1] !== name ||
      !body.slice(header[0].length).trim()) throw new Error('技能名称或正文无效');
  return { name, body, digest: createHash('sha256').update(bytes).digest('hex') };
}

// Apply only to direct assistant receipts. A read-only answer can legitimately discuss
// the phrase “已归档”, quote a source or explain how to archive a document.
function claimsMutation(text) {
  return /(?:^|[。！!\n])\s*(?:(?:好的|好|收到|没问题)[，,。！! ]*)?(?:我(?:已经|已|帮你|为你)|已(?:经|为你|帮你)?|已经)\s*(?:(?:把|将)[^。！!？?\n]{1,28})?(?:记住|保存|记入|记下|记录到|记录下|登记|归档|存档|写入|建(?:立)?待办|创建(?:了)?待办|提交裁决|发(?:送|到)|发给|同步到|通知了)/u.test(text) ||
    /(?:^|[.!]\s+)(?:I(?:'ve| have)?|we(?:'ve| have)?)\s+(?:already\s+)?(?:saved|archived|recorded|sent|created a task|updated (?:the|your) (?:records?|project)|memorized)\b/iu.test(text);
}

const short = (value) => String(value ?? '').replace(/[\r\n\t]/gu, ' ').trim().slice(0, 64);

function candidateLabel(candidate) {
  if (candidate?.kind === 'material_version') return short([candidate.material, candidate.version].filter(Boolean).join(' '));
  if (candidate?.kind === 'field') return short(candidate.object) + ' ' + short(candidate.field);
  return short(candidate?.summary);
}

/** Each run pins the bodies once, and attests loading only after bridge delivery. */
export function createSkillRun({ skillsRoot, segment, traceId, emit = () => {} }) {
  const names = neededSkills(segment);
  const bodies = [];
  const missing = [];
  const sources = new Map();
  let fileArchived = false;
  const completed = new Set();
  const outcomes = [];
  const todoIds = new Set();
  let loaded = false;
  let fileRead = false;
  const errors = new Map();
  let sendAttempted = false;
  let sendInFlight = false;
  const needsCurrentUpdate = segment.intent === 'notify' &&
    /(?:根据|结合|查询|查看).{0,18}(?:进展|进度|变更|状态|台账|情况)|(?:最新|当前|最近|本周|本月|今天)(?:的|项目|的项目|项目的)?(?:进展|进度|变更|状态|更新|情况)/u.test(segment.text);
  const scope = segment.projectId ? 'project:' + segment.projectId : 'general';
  const audit = (event, fields = {}) => emit(event, {
    trace_id: traceId, segment_id: segment.id ?? segment.segmentId, scope, ...fields,
  });
  for (const name of names) {
    audit('skill.selected', { skill: name });
    try {
      bodies.push(loadBody(skillsRoot, name));
    } catch {
      missing.push(name);
      audit('skill.unavailable', { skill: name });
    }
  }
  const allowed = new Set(names.flatMap((name) => CAPABILITIES[name]));
  const sections = bodies.map(({ name, body }) => '[BlueBot 本轮宿主装载的 Skill：' + name + ']\n' + body);
  if (names.includes('office-doc-extract')) {
    sections.push('DSH 附件阅读：文本用 read，图像用 read_image。Office/PDF 如需读页或表格，先调用内置 skill({name:"office"})，下一步对本轮输入文件调用 office_render，指定所需页或表格范围。查看实际返回的内容后作答。服务缺失或未返回可读内容时直接说明。');
  }
  const instructions = sections.join('\n\n');
  function requireRead(name) {
    if (!completed.has(name)) throw new Error('请先完成本轮对应的业务查询');
  }
  return {
    segment, names, missing, instructions,
    markLoaded() {
      if (loaded) return;
      loaded = true;
      for (const { name, digest } of bodies) {
        audit('skill.loaded', { skill: name, mode: 'host_pinned', body_sha256: digest });
      }
    },
    beforeTool(name, args, callId = randomUUID()) {
      const tool = name.replace(/^bluebot_/u, '');
      audit('skill.tool.call', { call_id: callId, tool: name });
      if (!loaded || missing.length || !allowed.has(tool)) throw new Error('该工具不在本轮任务范围内');
      if (segment.readOnly && !READ_ONLY.has(tool)) throw new Error('本轮仅整理或查询，不能写入项目');
      if (args.project_id != null && args.project_id !== segment.projectId) throw new Error('工具目标与本轮项目不一致');
      if (tool === 'source_register' && args.kind !== 'file') {
        const original = String(segment.text ?? '').replace(/\r\n/gu, '\n');
        const quoted = String(args.text ?? '').trim().replace(/\r\n/gu, '\n');
        if (!quoted || !original.includes(quoted)) throw new Error('文本来源必须引用本轮原话');
      }
      if ((tool === 'archive_material' || tool === 'source_register' && args.kind === 'file') && !segment.hasAttachment) {
        throw new Error('本段没有可归档的入站附件');
      }
      if (tool === 'fact_commit' && !sources.has(args.source_id)) throw new Error('事实须引用本片段已登记的来源');
      if (tool === 'fact_commit' && sources.get(args.source_id) === 'file' && !fileRead) throw new Error('提取附件事实前须先核实原件内容');
      if (tool === 'wecom_send') {
        if (needsCurrentUpdate) requireRead('project_review');
        if (!segment.sendRequested) throw new Error('本轮只生成通知草稿');
        if (sendAttempted) throw new Error('本段已有发送尝试，请先核对结果');
        sendAttempted = true;
      }
      if (tool === 'todo_upsert' && segment.intent === 'todo' && !sources.size) throw new Error('创建待办前须先登记原始来源');
      if (tool === 'report_save') requireRead('project_review');
      return callId;
    },
    afterTool(name, args, result, callId) {
      const tool = name.replace(/^bluebot_/u, '');
      const ok = result != null && result.ok !== false;
      const fields = { call_id: callId, tool: name, ok };
      if (ok) {
        completed.add(tool);
        errors.delete(tool);
      } else errors.set(tool, short(result?.error));
      if (ok && tool === 'source_register' && result.source?.source_id && result.kind !== 'ai_report') {
        sources.set(result.source.source_id, result.kind);
        if (result.kind === 'file' && result.source.archive_rel_path) fileArchived = true;
        fields.source_id = result.source.source_id;
      }
      if (ok && tool === 'archive_material' && result.archive_rel_path && result.sha256) fileArchived = true;
      if (ok && tool === 'fact_commit') {
        fields.outcomes = [];
        for (const row of result.results ?? []) {
          if (!Object.hasOwn(LABELS, row.outcome)) continue;
          outcomes.push({ status: row.outcome, label: candidateLabel(args.candidates?.[row.index]), reason: short(row.reason) });
          fields.outcomes.push(row.outcome);
        }
      }
      if (ok && tool === 'todo_upsert' && result.id != null) todoIds.add(short(result.id));
      if (ok && tool === 'report_save') fields.report_sha256 = result.sha256;
      audit('skill.tool.result', fields);
    },
    observeSendStart() { sendInFlight = true; },
    observeRead({ name, ok, callId }) {
      if (ok && names.includes('office-doc-extract') && callId && loaded) {
        fileRead = true;
        audit('skill.attachment.read', { tool: name, call_id: callId, ok: true });
      }
    },
    verifyReply(modelText = '') {
      const done = (text) => ({ text, verified: true, reason: 'verified' });
      const fail = (text, reason) => ({ text, verified: false, reason });
      const lastError = [...errors.values()].at(-1) ?? '';
      if (missing.length || (!loaded && names.length)) return fail('本轮所需能力尚未加载，本段未完成。', 'skill_unavailable');
      if (['record', 'feedback', 'todo'].includes(segment.intent) && !segment.readOnly) {
        const lines = outcomes.slice(0, 8).map((row) => (row.label ? row.label + '：' : '') + LABELS[row.status] +
          (row.status === 'rejected' && row.reason ? '（' + row.reason + '）' : ''));
        if (outcomes.length > 8) lines.push('另有 ' + (outcomes.length - 8) + ' 项提交结果。');
        if (todoIds.size) lines.push('已登记待办 #' + [...todoIds].join('、#'));
        if (lines.length) return done(lines.join('\n') + (lastError ? '\n另有步骤未完成：' + lastError : ''));
        if (fileArchived) return done('附件已归档。' + (fileRead ? '尚未确认有新事实写入台账。' : '附件内容尚未核实。'));
        if (completed.has('source_register') || completed.has('archive_material')) {
          return fail('已登记来源，尚未确认有新内容写入台账。' + lastError, 'commit_unconfirmed');
        }
        return fail('本段归档未完成。' + (lastError || '尚未取得可核对的工具结果。'), 'commit_unconfirmed');
      }
      if (segment.intent === 'office' || (segment.hasAttachment && segment.readOnly)) {
        if (!fileRead) return fail('尚未核实附件内容。请提供可读取的文件或相关原文。', 'attachment_unverified');
      }
      if (segment.intent === 'query' && !completed.has('project_review') && !completed.has('todo_list')) {
        return fail('暂未查到可核对的项目记录。', 'query_unverified');
      }
      if (segment.intent === 'todo' && segment.readOnly && !completed.has('todo_list')) {
        return fail('暂未取得对应待办的查询结果。', 'query_unverified');
      }
      if (segment.intent === 'patrol') {
        if (segment.readOnly && !completed.has('project_review')) return fail('暂未取得本项目的巡查快照。', 'query_unverified');
        if (!segment.readOnly && !completed.has('report_save')) return fail('本次巡查报告尚未确认保存。', 'report_unverified');
      }
      if (needsCurrentUpdate &&
          !completed.has('project_review') && !completed.has('wecom_send')) {
        return fail('尚未查到当前项目的变更记录，通知草稿待核对。', 'query_unverified');
      }
      if (segment.intent === 'notify' && !completed.has('wecom_send')) {
        const draft = String(modelText).replace(/^(?:已(?:为你)?(?:发[往送]|通知|同步)[^。\n]*[。\n]?)/u, '').trim();
        const text = (sendInFlight ? '发送状态待核对，请勿重复发送。' : '可复制草稿（尚未外发）') + (draft ? '\n' + draft : '');
        return segment.sendRequested ? fail(text + (lastError ? '\n' + lastError : ''), 'send_unconfirmed') : done(text);
      }
      if (segment.intent === 'notify') return done('已向本项目主群发送文字通知。');
      if ((segment.route === 'general' || segment.readOnly) && claimsMutation(String(modelText))) {
        return fail('本轮只处理对话内容，未取得保存、修改或发送的回执。', 'action_unverified');
      }
      return done(String(modelText));
    },
  };
}
