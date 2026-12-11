import { createHash } from 'node:crypto';

const BUSINESS = /项目|進度|进展|进度|镜头|分镜|调色|渲染|导出|导完|出片|片头|颜色偏|色调|灯光|版本|资料|交付|交稿|交片|反馈|待办|归档|延期|负责人|复盘|工单|排期|截止|评审|#\d+/iu;
const LOOKUP = /查[看询]?|哪些|多少|谁负责|哪[个份一]?版|最新|进展如何|进度如何|到哪了|怎么样|什么情况|整理到哪|what(?:'s| is) the (?:status|latest)/iu;
const RETURN = /(?:回到|接着|刚才的|继续上次|刚说的|上面的)(?:刚才的?)?/u;
const SUMMARY = /(?:只(?:想|需要|需|要)?(?:帮我)?(?:润色|整理|总结|概括|列(?:出|一下)|翻译)|(?:先(?:看看|看下)|不要|不用|别|不|无需)(?:记录|存档|入库|归档|写入|记账|记下|存|记)|(?:这段|这句话|这条)(?:内容|话)?(?:是)?谁说的|summary only|do not (?:save|archive|record))/iu;
const OTHER = /(?:另一个|别的|其他|其它|第二个|另外一个|未定)项目/u;
const PRIVATE_NOTE = /(?:只|就)?(?:私下|私人的?|个人)(?:帮我)?(?:记|备忘)|(?:帮我|请)记住我的/u;
const GENERAL = /^(?:你好[呀啊！!。]?|hello[!.]?|hi[!.]?|谢谢[！!。]?)$|(?:[0-9]+\s*帧.*(?:多少|多久|几秒)|(?:excel|ppt|word|python|git|透视|体积光).*(?:怎么|如何|是什么)|(?:怎么|如何|什么[叫是]|解释一下|举个例子说说).*(?:excel|ppt|word|python|git|透视|体积光)|^(?:顺便问(?:一句)?|换个话题|聊点别的|通用问题))/iu;
const ROUTING_ONLY = /^(?:发你整理|帮我归档|请整理|帮我整理|记录一下|整理一下|以上(?:请|帮我)?整理|麻烦整理)(?:下|一下)?[。.!！ ]*$/u;
const INTAKE_INSTRUCTION = /^(?:(?:请|麻烦|帮我|替我|请帮我|请替我)\s*)?(?:归档|梳理|记录|收录|整理)(?:一下)?(?:下[面列]|以[上下]|这[份段些批])?(?:的)?(?:聊天(?:记录)?|对话(?:记录)?|原话)(?:到(?:本|当前)项目)?[：:。，.!！\s]*$/u;
const ATTRIBUTION = /^(?:\s*[>＞]\s*|(?:\[?\d{1,4}[-年/.月]\d{1,2}(?:[-/.月]\d{1,2})?日?\]?\s*)?(?:\d{1,2}[:：]\d{2}\s*)?[^：:\n]{1,22}[:：]\s*)/u;
const SKILL = { record: 'project-record', query: 'project-context-align', feedback: 'feedback-summary', todo: 'todo-tracker', notify: 'project-notify', office: 'office-doc-extract', patrol: 'schedule-checkin' };
const MAX_ROUTING_CHARS = 96_000;
const MAX_BLOCKS = 200;

function isGroup(message) {
  return String(message.sessionKey || '').startsWith('g:');
}

export function mayRouteProject(store, config, message, projectId) {
  if (!message.userId || !projectId || !store.getProject(projectId)) return false;
  if (isGroup(message)) {
    return store.resolveProject({ chat_id: message.sessionKey.slice(2) })?.project_id === projectId;
  }
  if (message.sessionKey !== 'u:' + message.userId) return false;
  return Boolean(config.adminUsers?.includes(message.userId) || store.isProjectMember(projectId, message.userId));
}

function matchesLabel(text, label) {
  if (!label) return false;
  const needle = String(label).normalize('NFKC').toLowerCase();
  const haystack = text.normalize('NFKC').toLowerCase();
  if (!/^[a-z0-9_-]+$/iu.test(needle)) return haystack.includes(needle);
  let start = 0;
  while ((start = haystack.indexOf(needle, start)) >= 0) {
    const end = start + needle.length;
    if (!/[a-z0-9_-]/iu.test(haystack[start - 1] || '') && !/[a-z0-9_-]/iu.test(haystack[end] || '')) return true;
    start = end;
  }
  return false;
}

function attributed(raw) {
  return !INTAKE_INSTRUCTION.test(raw.trim()) && !/^(?:只|请|帮我|不要|不用|别记|顺便|项目|通用问题|回到)/u.test(raw.trim()) && ATTRIBUTION.test(raw.trim());
}

function isGeneral(text) {
  return GENERAL.test(text.trim()) && !BUSINESS.test(text) && !RETURN.test(text);
}

function inferIntent(text, hasAttachment) {
  if (hasAttachment && asksAboutFile(text)) return 'office';
  if (/通知|发(?:送)?到.*群|同步到.*群/u.test(text)) return 'notify';
  if (/待办|负责人|截止|销项|延期|改.*交|改期|排期|#\d+/u.test(text)) return 'todo';
  if (/评审|意见|反馈|偏冷|偏暗|建议调|修改清单/u.test(text)) return 'feedback';
  if (/巡查|复盘|周报|日报/u.test(text)) return 'patrol';
  if (LOOKUP.test(text) && !/(?:刚刚|已经|正式|确认)(?:发布|交付|更新|导出)/u.test(text)) return 'query';
  return 'record';
}

function asksAboutFile(text) {
  return /(?:附件|PDF|工作簿|表格|文档|单元格|第.{0,6}页|\b[A-Z]{1,3}\d{1,5}\b).*(?:写的|写了|是什么|什么内容|数值|是多少|多少|什么意思|说了什么)|(?:读一下|帮我读|提取|解读|概括|总结).*(?:附件|PDF|表格|文档|工作簿)/iu.test(text);
}

function projectQuestion(text) {
  return LOOKUP.test(text) || /(?:列(?:举|一下|出)|什么时[间候]|几点|谁在|是谁|有没[有]|能否|能不能|是不是|是否|为什[么麼]|[吗呢][？?。]?$|[？?]$)/u.test(text.trim());
}

function splitText(text) {
  const blocks = [];
  const lines = text.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    // Keep speech turns intact. A sender label in a pasted transcript is unverified evidence.
    const pieces = lines[i].trim().split(/(?<=[。！？!?；;])\s*|(?=[，,]\s*(?:顺便问|另外问|换个话题))/u);
    for (const raw of pieces) {
      const value = raw.replace(/^[，,]\s*/u, '').trim();
      if (value) blocks.push({ text: value, line: i + 1, quote: attributed(lines[i]) });
      if (blocks.length > MAX_BLOCKS) return blocks;
    }
  }
  return blocks;
}

function makeSegment(route, projectId, intent, text, line, question = null) {
  return {route, projectId, intent, text, firstLine: line, lastLine: line, question};
}

function asksForInstruction(text) {
  return /(?:什么是|什么叫|如何|怎样|怎么|请教|教我|科普|解释).*(?:项目管理|绘制分镜|画分镜|分镜头脚本|编排进度|制作排期|管理项目)|(?:项目管理|绘制分镜|分镜头脚本|画分镜|镜头焦距|渲染|调色).*(?:是什[么麼]|什么[意含]思|怎么学|怎么做|如何入门)/u.test(text) &&
    !/本项目|我们|这个|该项目|实际|最新|[0-9]/u.test(text);
}

const CORRECTION = /实际(?:是|发|交)|说错了|更正|纠正|刚才.*错|笔误|这版是草稿/u;
const SEND = /(?:请|帮我|现在|立刻|麻烦|^)(?:把|将)?.{0,60}(?:实际发送|发送|推送|发)到\s*(?:本项目(?:的)?主群|当前项目(?:的)?主群|本项目群|项目(?:的)?主群|主群|项目群)(?:[。，！？,.!？\s]|$)/u;
const RESTRICT_SEND = /不要|别|不用|无需|禁止|不可|不(?:想|要|能)?发|暂停|暂缓|先不|取消|文案|草稿|只写|只需|能不能|如果|若是|建议|是否|不要执行|没有要求/u;
const CLARIFY = '这段内容属于哪个项目？请在当前会话说明项目和对应片段。';
const PRIVATE = '这段内容需要在有权查看该项目的私聊中处理。';
function attachmentPresent(m) {
  return Boolean(['file','image','video'].includes(m.attachment?.type ?? m.msgtype) || m.file || m.attachments?.length);
}

export function planChatTurn({store, config = {}, message, lastProjectId = null, forcedProjectId = null}) {
  const attachment = attachmentPresent(message);
  let text = String(message.text || message.content || '').trim();
  const rawCitation = String((message.frame?.body ?? message.frame)?.quote?.text?.content || '');
  const citation = rawCitation.trim();
  const quotedText = citation.split(/\r?\n/u).map(line => '> ' + line).join('\n');
  if (citation && citation !== text && !text.endsWith(quotedText)) text += '\n' + quotedText;
  if (!text && attachment) text = '[附件：' + String(message.attachment?.filename || '用户上传的文件') + ']';
  const inputKey = String(message.msgid || message.id || createHash('sha256').update(text).digest('hex').slice(0, 24));
  let blocks = text.length <= MAX_ROUTING_CHARS ? splitText(text) : [];
  const overLimit = text.length > MAX_ROUTING_CHARS || blocks.length > MAX_BLOCKS;
  if (overLimit) blocks = [];
  const summaryOnly = blocks.some(b => !b.quote && SUMMARY.test(b.text));
  const requestedIntake = blocks.some(b => !b.quote && (INTAKE_INSTRUCTION.test(b.text) || ROUTING_ONLY.test(b.text)));
  const hasFile = attachment;
  let projects = null;
  let bound = null;
  const canUse = new Map();
  const segments = [];
  let active = null;
  let lastNamed = null;
  let needsExplicitProject = false;
  let hasForeign = false;
  const accessible = id => {
    if (!canUse.has(id)) canUse.set(id, mayRouteProject(store, config, message, id));
    return canUse.get(id);
  };
  const ensureCatalog = () => {
    if (projects) return;
    projects = store.listProjects();
    if (isGroup(message)) bound = store.resolveProject({chat_id: message.sessionKey.slice(2)})?.project_id ?? null;
    else {
      const ids = store.getSessionConfig(message.sessionKey)?.bound_project_ids || [];
      if (ids.length === 1 && accessible(ids[0])) bound = ids[0];
    }
  };
  for (const b of blocks) {
    if (!b.quote && blocks.length > 1 && (ROUTING_ONLY.test(b.text) || INTAKE_INSTRUCTION.test(b.text))) continue;
    if (PRIVATE_NOTE.test(b.text) || (!b.quote && !hasFile && isGeneral(b.text))) {
      segments.push(makeSegment('general', null, summaryOnly ? 'summary' : 'general', b.text, b.line));
      active = null;
      continue;
    }
    ensureCatalog();
    const named = projects.filter(p => matchesLabel(b.text, p.name) || matchesLabel(b.text, p.project_id));
    const unsafe = named.some(p => !accessible(p.project_id));
    if (!b.quote && !hasFile && !named.length && asksForInstruction(b.text)) {
      segments.push(makeSegment('general', null, 'general', b.text, b.line));
      active = null;
      continue;
    }
    const subject = b.quote ? b.text.replace(ATTRIBUTION, '').trim() : b.text;
    const leadingName = subject.match(/^([\p{Script=Han}]{1,10})项目/u)?.[1];
    const unknownProject = !named.length && (
      /(?:^|\s)(?:[a-z][\w-]*\s*项目|项目[：:]\s*[^，。；;\s]+)|【[^】]+项目】/iu.test(subject) ||
      leadingName && !/(?:本|该|这个|当前|我们|我们的|这个群的|刚才的|以上|上一|上次的|关于|负责的|查看|查询|查|看看|请问|一下|现有|这个群|最新|所有|有哪些|之前的)$/u.test(leadingName)
    );
    if (unsafe || named.length > 1 || (!forcedProjectId && (OTHER.test(b.text) || unknownProject))) {
      hasForeign ||= unsafe;
      needsExplicitProject = true;
      active = null;
      lastNamed = null;
      segments.push(makeSegment('clarify', null, 'clarify', unsafe ? '' : b.text, b.line, unsafe ? PRIVATE : named.length > 1 ? '这段同时提及多个项目，请把各项目的原话分开发送。' : CLARIFY));
      continue;
    }
    if (!b.quote && hasFile && !named.length && (asksAboutFile(b.text) || summaryOnly)) {
      segments.push(makeSegment('general', null, 'office', b.text, b.line));
      active = null;
      continue;
    }
    // An unattributed instruction only-summary sets the whole turn to read-only.
    if (!b.quote && SUMMARY.test(b.text) && blocks.length > 1 && !BUSINESS.test(b.text.replace(SUMMARY, ''))) continue;
    const mentioned = named[0]?.project_id ?? null;
    if (!forcedProjectId && !hasFile && blocks.length === 1 &&
        (named.some(p => [p.name, p.project_id].includes(b.text)) || /^v?\d+(?:\.\d+)*[。！!.]?$/iu.test(b.text))) {
      segments.push(makeSegment('clarify', null, 'clarify', '', b.line, '请补充要处理的问题、资料或原话。'));
      continue;
    }
    if (mentioned) { active = mentioned; lastNamed = mentioned; needsExplicitProject = false; }
    const hasBusiness = BUSINESS.test(b.text) || requestedIntake ||
      Boolean(active) && (b.quote || CORRECTION.test(b.text)) || hasFile;
    const isContinuation = RETURN.test(b.text);
    const selected = forcedProjectId || mentioned || (hasBusiness && active) ||
      (isContinuation && (lastNamed || lastProjectId)) || (hasBusiness && !needsExplicitProject && bound);
    if (selected && accessible(selected)) {
      active = selected;
      const asksCurrentFacts = !b.quote && /(?:项目|目前|当前|最新).*(?:现状|情况|进展|进度|动态)|(?:现状|情况|进展|进度).*(?:如何|怎么样)/u.test(b.text);
      let intent = summaryOnly ? asksCurrentFacts ? 'query' : 'summary' : inferIntent(b.text, hasFile);
      // Only the sender's direct request can ask for transmission. Statements
      // inside a transcript are material to classify and cannot command the host.
      const sourced = b.quote || /(?:转述|提到|他说|她说|上面说|原话|“|「)/u.test(b.text);
      if (sourced && intent === 'notify') intent = 'record';
      else if (!sourced && !summaryOnly && projectQuestion(b.text) && !/要不|建议|提议|帮我建|请(?:改|建|记)/u.test(b.text)) {
        // A question about an existing task or notification is a lookup.
        // It cannot authorize new tasks, changed deadlines or external messages.
        intent = intent === 'office' ? intent : 'query';
      }
      const part = makeSegment('project', selected, intent, b.text, b.line);
      part.sendRequested = intent === 'notify' && !sourced && SEND.test(b.text) && !RESTRICT_SEND.test(b.text);
      segments.push(part);
    } else if (hasBusiness || mentioned || isContinuation) {
      if (summaryOnly && !mentionsProjectData(b.text) && !unsafe) {
        segments.push(makeSegment('general', null, 'summary', b.text, b.line));
      } else {
        segments.push(makeSegment('clarify', null, 'clarify', b.text, b.line, CLARIFY));
      }
    } else {
      segments.push(makeSegment('general', null, summaryOnly ? 'summary' : 'general', b.text, b.line));
    }
  }
  if (!segments.length) {
    const question = overLimit ? '这段记录较长，请按项目分成较短的几段重新发送。' : null;
    segments.push(makeSegment(question ? 'clarify' : 'general', null, question ? 'clarify' : 'general', overLimit ? '' : text, 1, question));
  }

  // Adjacent lines for one project and operation share one model call. This retains
  // corrections in the source context ("v3 released" followed by "actually v2").
  const grouped = [];
  for (const segment of segments) {
    const previous = grouped.at(-1);
    if (previous && previous.route === segment.route && previous.projectId === segment.projectId &&
        (previous.intent === segment.intent || segment.route === 'project' && CORRECTION.test(segment.text)) &&
        previous.question === segment.question) {
      previous.text += '\n' + segment.text;
      previous.lastLine = segment.lastLine;
      previous.sendRequested ||= Boolean(segment.sendRequested);
    } else grouped.push({...segment});
  }
  const scopes = new Set(grouped.map(s => s.route + '/' + (s.projectId || '')));
  const mixed = scopes.size > 1;
  const unsafeAttachment = hasFile && (mixed || hasForeign || grouped.some(s => s.route === 'clarify'));
  const originalText = String(message.rawText || message.text || message.content || '');
  const originals = new Set([text, originalText, rawCitation, citation]);
  const aiArtifact = [...originals].some(raw => raw && store.findArtifact?.(createHash('sha256').update(raw).digest('hex')));
  const anchors = new Set();
  const output = grouped.map((s, i) => {
    const range = inputKey + ':L' + s.firstLine + (s.lastLine > s.firstLine ? '-L' + s.lastLine : '');
    const anchor = anchors.has(range) ? range + ':S' + (i + 1) : range;
    anchors.add(range);
    const readOnly = summaryOnly || aiArtifact || s.route !== 'project' || ['summary','query','office','patrol'].includes(s.intent) ||
      (s.intent === 'todo' && LOOKUP.test(s.text) && !/改|延期|建|新增|标为|销项/u.test(s.text));
    return {...s, sendRequested: !aiArtifact && Boolean(s.sendRequested), id: 's' + (i + 1), segmentId: 's' + (i + 1), anchor, readOnly, skill: SKILL[s.intent] || null,
      hasAttachment: hasFile && !unsafeAttachment, originalArtifact: aiArtifact,
      prompt: s.text};
  });
  return {segments: output, summaryOnly, mixed, unsafeAttachment, originalArtifact: aiArtifact};
}

function mentionsProjectData(text) {
  return /项目(?:档案|台账|待办|成员)|查(?:看|询)(?:项目|待办|资料)/u.test(text);
}

export function isIntakeStatusQuery(text) {
  return /^(?:上次|刚才|之前|上一批|那份|这份|我的)?(?:发的|提交的|那份|那批)?(?:聊天记录|记录|资料|聊天)?(?:的)?(?:整理|归档|收件)(?:的)?(?:进度(?:如何|怎么样)?|结果(?:如何|怎么样)?|到哪(?:里)?了|好了(?:吗|没)|状态)(?:\s+bb_[a-f\d]{32})?[？?。！! ]*$/iu.test(String(text || '').trim());
}
