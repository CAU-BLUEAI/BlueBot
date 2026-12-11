import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { mayRouteProject, planChatTurn } from './chat-routing.js';

const DAY = 24 * 60 * 60 * 1000;
const LEASE = 3 * 60 * 1000;
const INITIALIZED = new WeakSet();
const OWNER = hostname() + '/' + process.pid;
const PENDING_RECEIPT = {
  cancelled: '该片段尚未开始，已停止处理。',
  blocked: '当前会话暂时无法处理该片段。',
  failed: '该片段尚未处理，请重新发送相应内容。',
};

function eligibleSender(config, userId) {
  return Boolean(config.adminUsers?.includes(userId) || config.allowedUsers?.includes(userId));
}

function ownerExited(owner) {
  const split = owner.lastIndexOf('/');
  if (split < 0 || owner.slice(0, split) !== hostname()) return false;
  const pid = Number(owner.slice(split + 1));
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

function ensureSchema(store) {
  if (INITIALIZED.has(store.db)) return;
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS chat_intake_batches (
      batch_id TEXT PRIMARY KEY, bot_key TEXT NOT NULL, session_key TEXT NOT NULL, actor TEXT NOT NULL,
      msgid TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      summary_only INTEGER NOT NULL, mixed INTEGER NOT NULL, unsafe_attachment INTEGER NOT NULL,
      owner TEXT NOT NULL, deferred INTEGER NOT NULL DEFAULT 0,
      UNIQUE(bot_key, msgid)
    );
    CREATE INDEX IF NOT EXISTS idx_intake_actor ON chat_intake_batches(bot_key, session_key, actor, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_intake_expiry ON chat_intake_batches(expires_at);
    CREATE TABLE IF NOT EXISTS chat_intake_parts (
      batch_id TEXT NOT NULL REFERENCES chat_intake_batches(batch_id) ON DELETE CASCADE,
      segment_id TEXT NOT NULL, ordinal INTEGER NOT NULL, route TEXT NOT NULL, project_id TEXT, intent TEXT NOT NULL,
      anchor TEXT NOT NULL, source_text TEXT, read_only INTEGER NOT NULL, has_file INTEGER NOT NULL, ai_source INTEGER NOT NULL,
      question TEXT, skill TEXT, send_requested INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, reply TEXT, lease TEXT, lease_until INTEGER, updated_at INTEGER NOT NULL,
      PRIMARY KEY (batch_id, segment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_intake_project ON chat_intake_parts(project_id, updated_at DESC);
  `);
  INITIALIZED.add(store.db);
}

function scope(config, message) {
  if (!message.sessionKey || !message.userId) throw new TypeError('收件缺少会话或发送者');
  return [String(config.botId || 'bluebot'), String(message.sessionKey), String(message.userId)];
}

function readSegment(row, options = {}) {
  return {
    id: row.segment_id, segmentId: row.segment_id, route: row.route, projectId: row.project_id,
    intent: row.intent, anchor: row.anchor, readOnly: Boolean(row.read_only),
    question: row.question, skill: row.skill, status: row.status, sendRequested: Boolean(row.send_requested),
    text: options.includeText ? row.source_text || '' : '', prompt: options.includeText ? row.source_text || '' : '',
    hasAttachment: Boolean(row.has_file), originalArtifact: Boolean(row.ai_source), reply: row.reply || null,
  };
}

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Receipts and short-lived staging belong to the original sender in the original conversation. */
export class ChatIntake {
  constructor(store) {
    this.store = store;
    this.now = store.now ?? Date.now;
    ensureSchema(store);
  }

  _clean() {
    const now = this.now();
    const db = this.store.db;
    db.prepare('DELETE FROM chat_intake_batches WHERE expires_at<=?').run(now);
    // An expired writer might already have committed. A transport retry must not re-execute it.
    db.prepare(`UPDATE chat_intake_parts SET status=CASE WHEN read_only=1 THEN 'pending' ELSE 'needs_check' END,
      lease=NULL, lease_until=NULL, updated_at=? WHERE status='running' AND lease_until<=?`).run(now, now);
  }

  _read(batch, message, config, includeText) {
    const rows = this.store.db.prepare('SELECT * FROM chat_intake_parts WHERE batch_id=? ORDER BY ordinal').all(batch.batch_id);
    return {
      batchId: batch.batch_id, summaryOnly: Boolean(batch.summary_only), mixed: Boolean(batch.mixed),
      unsafeAttachment: Boolean(batch.unsafe_attachment),
      segments: rows.map(row => {
        if (row.project_id && !mayRouteProject(this.store, config, message, row.project_id)) {
          return {id: row.segment_id, segmentId: row.segment_id, route: 'clarify', intent: 'clarify', readOnly: true,
            question: '这部分目前不能在当前会话处理。', status: 'blocked', projectId: null, text: '', prompt: '', reply: null, hasAttachment: false};
        }
        return readSegment(row, {includeText});
      })
    };
  }

  _lastProject(message, config) {
    const ids = scope(config, message);
    const row = this.store.db.prepare(`SELECT MIN(part.project_id) AS project_id, COUNT(DISTINCT part.project_id) AS projects
      FROM chat_intake_parts part JOIN chat_intake_batches b USING(batch_id)
      WHERE b.bot_key=? AND b.session_key=? AND b.actor=? AND part.project_id IS NOT NULL
      GROUP BY b.batch_id HAVING SUM(part.status='completed')>0
      ORDER BY b.created_at DESC, b.rowid DESC LIMIT 1`).get(...ids);
    return row?.projects === 1 && mayRouteProject(this.store, config, message, row.project_id) ? row.project_id : null;
  }

  _clarification(message, config) {
    // Short, explicit replies to the most recent batch can resolve exactly one outstanding fragment.
    const text = String(message.text || message.content || '').trim();
    if (!text || text.length > 100 || ['file','image','video'].includes(message.attachment?.type)) return null;
    const previous = this.store.db.prepare(`SELECT * FROM chat_intake_batches
      WHERE bot_key=? AND session_key=? AND actor=? AND EXISTS(
        SELECT 1 FROM chat_intake_parts p WHERE p.batch_id=chat_intake_batches.batch_id AND p.route!='general')
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(...scope(config, message));
    if (!previous) return null;
    const items = this.store.db.prepare("SELECT * FROM chat_intake_parts WHERE batch_id=? AND status='clarify'").all(previous.batch_id);
    if (items.length !== 1 || !items[0].source_text || items[0].has_file || previous.unsafe_attachment) return null;
    if (items[0].question !== '这段内容属于哪个项目？请在当前会话说明项目和对应片段。') return null;
    const specific = /^(?:我)?刚才说的([^，。,]{1,16}?)(?:是|属于|指的是)\s*([^，。,]+)(?:[，,]其[他余]还是[^，。,]+)?[。.]?$/u.exec(text);
    if (specific && !items[0].source_text.includes(specific[1])) return null;
    const label = specific?.[2].trim() ?? text.replace(/^(?:(?:这段|那段|该片段|我指的|片头)(?:是|指的是|属于)|记到|归到|属于|是)\s*/u, '').replace(/[。！! ]+$/u, '');
    const choices = this.store.listProjects().filter(p => [p.project_id,p.name].some(n => String(n).toLowerCase() === label.toLowerCase()));
    if (choices.length !== 1 || !mayRouteProject(this.store, config, message, choices[0].project_id)) return null;
    const item = items[0];
    const plan = planChatTurn({store:this.store, config, message:{...message, text:item.source_text, content:item.source_text},
      forcedProjectId:choices[0].project_id});
    if (plan.segments.length !== 1 || plan.segments[0].projectId !== choices[0].project_id) return null;
    const segment = plan.segments[0];
    segment.anchor = item.anchor;
    segment.readOnly ||= Boolean(previous.summary_only || item.ai_source);
    segment.originalArtifact ||= Boolean(item.ai_source);
    plan.summaryOnly ||= Boolean(previous.summary_only);
    return {part:item, plan};
  }

  prepare(message, config = {}) {
    this.config = config;
    const db = this.store.db;
    const origin = scope(config, message);
    const msgid = String(message.msgid || message.id || randomUUID());
    return transaction(db, () => {
      this._clean();
      const existing = db.prepare('SELECT * FROM chat_intake_batches WHERE bot_key=? AND msgid=?').get(origin[0],msgid);
      if (existing) {
        if (existing.session_key !== origin[1] || existing.actor !== origin[2] || !eligibleSender(config, message.userId)) {
          return {duplicate:true, segments:[]};
        }
        return {...this._read(existing, message, config, true), duplicate:true};
      }
      const clarification = this._clarification(message,config);
      const plan = clarification?.plan ?? planChatTurn({store:this.store,config,message,lastProjectId:this._lastProject(message,config)});
      const batchId = 'bb_' + createHash('sha256').update(JSON.stringify([...origin,msgid])).digest('hex').slice(0,32);
      const now=this.now();
      db.prepare(`INSERT INTO chat_intake_batches(batch_id,bot_key,session_key,actor,msgid,created_at,expires_at,summary_only,mixed,unsafe_attachment,owner)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(batchId,...origin,msgid,now,now+DAY,+plan.summaryOnly,+plan.mixed,+plan.unsafeAttachment,OWNER);
      const insert = db.prepare(`INSERT INTO chat_intake_parts(batch_id,segment_id,ordinal,route,project_id,intent,anchor,
        source_text,read_only,has_file,ai_source,question,skill,send_requested,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const [i,s] of plan.segments.entries()) {
        insert.run(batchId,s.segmentId,i,s.route,s.projectId,s.intent,s.anchor,s.text || null,+s.readOnly,+s.hasAttachment,
          +Boolean(s.originalArtifact),s.question??null,s.skill??null,+Boolean(s.sendRequested),s.route==='clarify'?'clarify':'pending',now);
      }
      if (clarification) {
        const prior = clarification.part;
        db.prepare("UPDATE chat_intake_parts SET status='resolved',source_text=NULL,updated_at=? WHERE batch_id=? AND segment_id=? AND status='clarify'").run(now, prior.batch_id, prior.segment_id);
      }
      return this._read(db.prepare('SELECT * FROM chat_intake_batches WHERE batch_id=?').get(batchId),message,config,true);
    });
  }

  latest(message, config = this.config || {}) {
    if (!eligibleSender(config, message.userId)) return null;
    this._clean();
    const batch=this.store.db.prepare(`SELECT * FROM chat_intake_batches WHERE bot_key=? AND session_key=? AND actor=?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(...scope(config,message));
    return batch ? this._read(batch,message,config,false) : null;
  }

  latestIntake(message, config = this.config || {}, {batchId} = {}) {
    if (!eligibleSender(config, message.userId)) return null;
    this._clean();
    const origin = scope(config, message);
    const requested = batchId ?? String(message.text || '').match(/\b(bb_[a-f\d]{32})\b/iu)?.[1]?.toLowerCase();
    const db = this.store.db;
    const batch = requested
      ? db.prepare('SELECT * FROM chat_intake_batches WHERE bot_key=? AND session_key=? AND actor=? AND batch_id=?').get(...origin, requested)
      : db.prepare(`SELECT b.*, MAX(p.route='clarify' OR p.read_only=0) AS intake
          FROM chat_intake_batches b JOIN chat_intake_parts p USING(batch_id)
          WHERE b.bot_key=? AND b.session_key=? AND b.actor=? AND p.route IN ('project','clarify')
          GROUP BY b.batch_id ORDER BY intake DESC, b.created_at DESC, b.rowid DESC LIMIT 1`).get(...origin);
    if (!batch) return null;
    const result = this._read(batch, message, config, false);
    result.segments = result.segments.filter(s => s.status !== 'blocked' || s.route !== 'clarify');
    return result.segments.length ? result : null;
  }

  markDeferred(batchId) {
    // A replaced host cannot fetch a file whose callback URL has expired. Do not
    // advertise a resumable job unless every queued task has all local evidence.
    const now = this.now();
    return this.store.db.prepare(`
      UPDATE chat_intake_batches SET deferred=1 WHERE batch_id=? AND expires_at>? AND unsafe_attachment=0
        AND EXISTS(SELECT 1 FROM chat_intake_parts p WHERE p.batch_id=chat_intake_batches.batch_id AND p.status='pending')
        AND NOT EXISTS(SELECT 1 FROM chat_intake_parts p WHERE p.batch_id=chat_intake_batches.batch_id AND
          p.status='pending' AND (p.route!='project' OR p.has_file=1 OR p.send_requested=1 OR p.source_text IS NULL))`).run(batchId, now).changes===1;
  }

  finishPending(batchId, {outcome = 'failed'} = {}) {
    // A batch can span multiple domains. Never copy a fragment's detailed reply
    // to its siblings, and never release a lease held by a running worker.
    const state = Object.hasOwn(PENDING_RECEIPT, outcome) ? outcome : 'failed';
    return this.store.db.prepare(`UPDATE chat_intake_parts SET status=?, reply=?, source_text=NULL, updated_at=?
      WHERE batch_id=? AND status='pending'`).run(state, PENDING_RECEIPT[state], this.now(), batchId).changes;
  }

  recoverable(config = this.config || {}, options = {}) {
    const {limit = 16, batchId, segmentId} = options;
    const exact = Object.hasOwn(options, 'batchId') || Object.hasOwn(options, 'segmentId');
    if (exact && (typeof batchId !== 'string' || !/^bb_[a-f0-9]{32}$/u.test(batchId) ||
        typeof segmentId !== 'string' || !/^s[1-9]\d{0,2}$/u.test(segmentId))) return [];
    const maximum = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || 16));
    this._clean();
    const recovered = [];
    const botKey = String(config.botId || 'bluebot');
    const db = this.store.db;
    const cursor = db.prepare(`SELECT p.*, b.msgid, b.session_key, b.actor, b.owner, b.deferred, b.unsafe_attachment
      FROM chat_intake_parts p JOIN chat_intake_batches b USING(batch_id)
      WHERE p.status='pending' AND p.source_text IS NOT NULL AND p.route='project'
      AND p.has_file=0 AND p.send_requested=0 AND b.bot_key=? AND b.unsafe_attachment=0 AND (b.deferred=1 OR b.owner!=?)
      ${exact ? 'AND p.batch_id=? AND p.segment_id=?' : ''}
      ORDER BY b.created_at, b.rowid, p.ordinal`).iterate(botKey, OWNER, ...(exact ? [batchId, segmentId] : []));
    const revoked = [];
    for (const row of cursor) {
      if (!row.deferred && !ownerExited(row.owner)) continue;
      const group = row.session_key.startsWith('g:');
      const message = {msgid:row.msgid, sessionKey:row.session_key, userId:row.actor, chattype:group?'group':'single',
        chatId:group ? row.session_key.slice(2) : null, msgtype:'text', text:row.source_text, content:row.source_text};
      if (!eligibleSender(config, row.actor) ||
          !mayRouteProject(this.store, config, message, row.project_id)) {
        revoked.push(row);
        continue;
      }
      recovered.push({batchId:row.batch_id, message, segment:readSegment(row,{includeText:true})});
      if (recovered.length >= maximum) break;
    }
    for (const row of revoked) {
      db.prepare("UPDATE chat_intake_parts SET status='blocked',source_text=NULL,updated_at=? WHERE batch_id=? AND segment_id=? AND status='pending'")
        .run(this.now(), row.batch_id, row.segment_id);
    }
    return recovered;
  }

  claim(batchId, segmentId, config = this.config || {}) {
    const db=this.store.db;
    return transaction(db, () => {
      this._clean();
      const row=db.prepare(`SELECT p.*,b.actor,b.session_key FROM chat_intake_parts p JOIN chat_intake_batches b USING(batch_id)
        WHERE batch_id=? AND segment_id=?`).get(batchId,segmentId);
      if (!row || row.status !== 'pending') return null;
      if (!eligibleSender(config, row.actor) ||
          row.project_id && !mayRouteProject(this.store, config, {sessionKey:row.session_key,userId:row.actor}, row.project_id)) {
        db.prepare("UPDATE chat_intake_parts SET status='blocked', source_text=NULL,reply=NULL,updated_at=? WHERE batch_id=? AND segment_id=?").run(this.now(),batchId,segmentId);
        return null;
      }
      const now=this.now(), token=randomUUID();
      db.prepare("UPDATE chat_intake_parts SET status='running',lease=?,lease_until=?,updated_at=? WHERE batch_id=? AND segment_id=? AND status='pending'").run(token,now+LEASE,now,batchId,segmentId);
      return token;
    });
  }

  finish(batchId,segmentId,token,{outcome,reply}={}) {
    if (!token) return false;
    const map={completed:'completed',published:'completed',unchanged:'completed',needs_adjudication:'completed',
      rejected:'blocked',blocked:'blocked',cancelled:'cancelled',failed:'failed',no_output:'failed',final_not_sent:'needs_check',background:'needs_check'};
    const status=map[outcome] ?? 'needs_check';
    const now=this.now();
    return this.store.db.prepare(`UPDATE chat_intake_parts SET status=?, reply=?, source_text=NULL,lease=NULL,lease_until=NULL,updated_at=?
      WHERE batch_id=? AND segment_id=? AND status='running' AND lease=? AND lease_until>?`)
      .run(status,String(reply || '').slice(0,2000),now,batchId,segmentId,token,now).changes===1;
  }
}

/** Project dashboard view intentionally omits actors, raw text, external sources and sibling fragments. */
export function listProjectIntake(store,projectId,limit=20) {
  ensureSchema(store);
  return store.db.prepare(`SELECT p.batch_id AS batchId,p.segment_id AS segmentId,p.intent,p.status,p.updated_at AS updatedAt,b.created_at AS createdAt
    FROM chat_intake_parts p JOIN chat_intake_batches b USING(batch_id)
    WHERE p.project_id=? AND b.expires_at>? ORDER BY p.updated_at DESC,p.rowid DESC LIMIT ?`)
    .all(projectId,store.now?.() ?? Date.now(),Math.max(1,Math.min(100,Math.trunc(Number(limit)) || 20)));
}
