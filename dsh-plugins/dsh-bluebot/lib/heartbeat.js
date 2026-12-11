import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_INTERVAL_MS = 30000;
let sequence = 0;

function normalizeTime(now) {
  const value = typeof now === 'function' ? now() : new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('heartbeat clock returned an invalid date');
  return date.toISOString();
}

function normalizeProbeResult(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    wecom_connected: source.wecom_connected === true,
    model_ready: source.model_ready === true,
    last_turn_outcome: source.last_turn_outcome === undefined || source.last_turn_outcome === null
      ? null
      : String(source.last_turn_outcome),
    last_turn_at: source.last_turn_at === undefined || source.last_turn_at === null
      ? null
      : String(source.last_turn_at),
  };
}

function failureResult() {
  return {
    wecom_connected: false,
    model_ready: false,
    last_turn_outcome: null,
    last_turn_at: null,
    error: 'probe_failed',
  };
}

function ensureDirectory(fsImpl, directory) {
  fsImpl.mkdirSync(directory, { recursive: true });
}

function removeIfPresent(fsImpl, file) {
  try {
    if (fsImpl.existsSync(file)) fsImpl.unlinkSync(file);
  } catch {
    // 清理失败不覆盖原始写入错误；下次写入仍使用新的唯一临时名。
  }
}

export function startHeartbeat({
  file,
  intervalMs = DEFAULT_INTERVAL_MS,
  probe,
  now = () => new Date(),
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  fsImpl = fs,
} = {}) {
  if (!file || typeof file !== 'string') throw new TypeError('heartbeat 需要 file');
  if (typeof probe !== 'function') throw new TypeError('heartbeat 需要 probe 函数');
  if (!Number.isFinite(Number(intervalMs)) || Number(intervalMs) <= 0) {
    throw new TypeError('heartbeat intervalMs 必须是正数');
  }
  const target = path.resolve(file);
  const directory = path.dirname(target);
  // Resolved once so a later cwd change cannot alter the target under test.
  let stopped = false;
  let timer = null;
  let chain = Promise.resolve();

  const performWrite = async () => {
    if (stopped) return null;
    let payload;
    try {
      const probed = await probe();
      payload = normalizeProbeResult(probed);
    } catch {
      // 不记录异常消息，避免把路径、凭据或请求详情写进心跳文件。
      payload = failureResult();
    }
    if (stopped) return null;

    let ts;
    try { ts = normalizeTime(now); } catch {
      payload = failureResult();
      ts = new Date().toISOString();
    }
    const record = { ts, ...payload };
    ensureDirectory(fsImpl, directory);
    const temp = path.join(
      directory,
      `.${path.basename(target)}.${process.pid}.${Date.now()}.${sequence++}.tmp`,
    );
    try {
      fsImpl.writeFileSync(temp, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
      if (stopped) {
        removeIfPresent(fsImpl, temp);
        return null;
      }
      fsImpl.renameSync(temp, target);
      return record;
    } catch (error) {
      removeIfPresent(fsImpl, temp);
      throw error;
    }
  };

  const writeOnce = () => {
    const run = chain.then(performWrite);
    chain = run.catch(() => undefined);
    return run;
  };

  void writeOnce().catch(() => undefined);
  timer = setIntervalImpl(() => {
    void writeOnce().catch(() => undefined);
  }, Number(intervalMs));
  timer?.unref?.();

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== null) {
        clearIntervalImpl(timer);
        timer = null;
      }
    },
    writeOnce,
  };
}

export default startHeartbeat;