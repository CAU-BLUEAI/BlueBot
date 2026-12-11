// The bridge owns the per-segment lease and cancellation. The worker only
// offers durable text jobs to it when a dispatch slot is available.
export function createIntakeWorker(bridge, config, logger) {
  let closed = false;
  let running;
  let requested = false;
  async function drain() {
    do {
      requested = false;
      if (closed || config.automationEnabled === false || !bridge.chatIntake) return;
      const pending = bridge.chatIntake.recoverable(config, { limit: 16 });
      for (const item of pending) {
        if (closed || config.automationEnabled === false) return;
        // A full foreground queue may defer the remaining work until a heartbeat.
        if (await bridge.processDeferred(item) === false) return;
      }
      // For larger queues, requery on the next heartbeat. Do not spin on
      // inaccessible, leased or malformed jobs.
    } while (requested);
  }
  return {
    wake() {
      if (closed) return Promise.resolve();
      requested = true;
      if (!running) {
        running = Promise.resolve().then(drain).catch((error) => {
          logger?.warn?.('intake/recovery-failed', { code: error?.code ?? error?.name ?? 'unknown' });
        }).finally(() => { running = null; });
      }
      return running;
    },
    close() {
      closed = true;
      return running ?? Promise.resolve();
    },
  };
}
