import type { CounterDatabase } from './sqlite.js';
import { applyBillingMode } from './billing-mode.js';
import { describeError, type CounterLog } from './log.js';
import { isRestoreBlocked, markRestoreDetected } from './restore.js';
import { fetchDeviceState, pullChanges, pushOutbox, SyncHttpError, SyncNetworkError, type SyncTarget } from './sync-client.js';

/** What the status strip shows. `syncing` is transient; the others are where a round ends. */
export type SyncState = 'not_connected' | 'syncing' | 'synced' | 'offline' | 'paused' | 'refused' | 'error' | 'restored';
export interface SyncStatus {
  state: SyncState;
  /** Unacknowledged outbox entries: bills and stock changes not yet on the server. */
  pending: number;
  lastSyncedAt: string | null;
  lastAttemptAt: string | null;
  /** Request ID of the last failed or paused request, to quote when checking the server log. */
  requestId: string | null;
}

export const SYNC_INTERVAL_MS = 30_000;
/** Paused or refused counters need someone to act on the server, so they only check back every 5 minutes. */
export const SLOW_RETRY_MS = 5 * 60_000;
const backoff = (failures: number, random: number) => Math.min(5_000 * 2 ** (failures - 1), SLOW_RETRY_MS) * (0.8 + 0.4 * random);

/**
 * Background push of the counter's outbox: one round at a time, straight after a sale (nudge), every 30 s otherwise,
 * with growing delays while the server is unreachable. Billing never waits for it.
 */
export function createSyncRunner(options: {
  database: CounterDatabase;
  target: () => SyncTarget | null;
  log: CounterLog;
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  /** Staff records that changed in a pull (the session signs out an affected user). */
  onStaffChanged?: (staffIds: string[]) => void;
}) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
  const cancel = options.cancel ?? (handle => clearTimeout(handle as NodeJS.Timeout));
  const { database, log } = options;

  let state: SyncState = 'not_connected';
  let billingBlockLogged = false;
  let settled: SyncState = 'not_connected';
  let lastSyncedAt: string | null = null;
  let lastAttemptAt: string | null = null;
  let requestId: string | null = null;
  let failures = 0;
  let timer: unknown = null;
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  let pending = 0;

  const countPending = () => {
    try {
      pending = Number(database.prepare('SELECT COUNT(*) AS n FROM outbox WHERE acknowledged_at IS NULL').get()!.n);
    } catch {
      // Database closed during shutdown: keep the last count.
    }
    return pending;
  };
  const settle = (next: SyncState, fields: Record<string, unknown> = {}) => {
    state = next;
    if (next !== settled) log(next === 'synced' ? 'info' : 'warn', 'sync.state', { from: settled, to: next, pending: countPending(), ...fields });
    settled = next;
  };
  const later = (ms: number) => {
    if (stopped) return;
    if (timer !== null) cancel(timer);
    timer = schedule(() => {
      timer = null;
      void trigger();
    }, ms);
  };

  async function round(): Promise<void> {
    const target = options.target();
    if (!target) {
      settle('not_connected');
      return;
    }
    state = 'syncing';
    lastAttemptAt = new Date(now()).toISOString();
    const started = now();
    try {
      // D3: if the server holds more of this counter's changes than the counter does, it was restored from a backup.
      // Pushing would reuse change and invoice numbers, so stop here until the owner re-registers it.
      const remote = await fetchDeviceState(target, options.fetch);
      if (stopped) return;
      const local = Number(database.prepare('SELECT last_sequence FROM devices').get()?.last_sequence ?? 0);
      if (remote.lastSequence > local || isRestoreBlocked(database)) {
        markRestoreDetected(database);
        failures = 0;
        settle('restored', { serverLastSequence: remote.lastSequence, localLastSequence: local });
        later(SLOW_RETRY_MS);
        return;
      }
      // The server decides test or live billing for this deployment (2026-12-04).
      if (remote.billing) {
        const outcome = applyBillingMode(database, remote.billing, now());
        if (outcome === 'blocked_test_bills' || outcome === 'kept_live') {
          if (!billingBlockLogged) {
            log('warn', outcome === 'kept_live' ? 'billing.kept_live' : 'billing.live_refused', {
              reason: outcome === 'kept_live' ? 'the server says test, but this counter already bills live and stays live' : 'this counter has test bills; start it fresh before it bills live',
            });
          }
          billingBlockLogged = true;
        } else if (outcome !== 'unchanged') log('warn', 'billing.mode_changed', { outcome });
      }
      const summary = await pushOutbox(database, target, { fetch: options.fetch, now });
      if (stopped) return;
      failures = 0;
      if (summary.sent > 0) {
        log('info', 'sync.pushed', { requestIds: summary.requestIds, sent: summary.sent, acknowledged: summary.acknowledged, paused: summary.paused, durationMs: now() - started, server: target.url });
      }
      // Downloads run even while pushes are paused, so a deactivated staff member still reaches this counter.
      const pulled = await pullChanges(database, target, { fetch: options.fetch, now });
      if (stopped) return;
      if (pulled.applied > 0) {
        log('info', 'sync.pulled', { requestIds: pulled.requestIds, applied: pulled.applied, staffIds: pulled.staffIds, productCommands: pulled.productCommands });
        if (pulled.staffIds.length > 0) options.onStaffChanged?.(pulled.staffIds);
      }
      // An applied owner-app change is now this counter's own edit in the outbox: send it straight back.
      if (pulled.productCommands > 0) again = true;
      if (pulled.unknownKind) log('warn', 'sync.pull_stopped', { kind: pulled.unknownKind, reason: 'This app version does not understand this change; update the app' });
      if (summary.paused) {
        requestId = summary.requestIds.at(-1) ?? null;
        settle('paused', { requestId });
        later(SLOW_RETRY_MS);
      } else {
        lastSyncedAt = new Date(now()).toISOString();
        requestId = null;
        settle('synced');
        later(SYNC_INTERVAL_MS);
      }
    } catch (error) {
      // After stop() the database may already be closed; the server deduplicates whatever is resent next time.
      if (stopped) return;
      failures += 1;
      const http = error instanceof SyncHttpError ? error : null;
      const next: SyncState = http === null ? 'offline' : http.status === 401 ? 'refused' : 'error';
      const retryMs = next === 'refused' || (http !== null && http.status < 500) ? SLOW_RETRY_MS : Math.round(backoff(failures, random()));
      requestId = http?.requestId ?? (error instanceof SyncNetworkError ? error.requestId : null);
      log(next === 'offline' ? 'warn' : 'error', 'sync.failed', {
        kind: next, status: http?.status, code: http?.code, requestId, failures, retryInMs: retryMs, server: target.url, durationMs: now() - started,
        ...(http === null ? { error: describeError(error) } : {}),
      });
      settle(next);
      later(retryMs);
    }
  }

  function trigger(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (running) {
      // A sale made during a round goes out straight after it.
      again = true;
      return running;
    }
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
    running = round().finally(() => {
      running = null;
      if (again && !stopped) {
        again = false;
        void trigger();
      }
    });
    return running;
  }

  return {
    status: (): SyncStatus => {
      let restored = false;
      try {
        restored = isRestoreBlocked(database);
      } catch {
        // Database closed during shutdown.
      }
      return { state: restored ? 'restored' : state, pending: countPending(), lastSyncedAt, lastAttemptAt, requestId };
    },
    /** Start, or try again now (after a sale, a new connection, or the Sync now button). */
    nudge: (): void => void trigger(),
    async syncNow(): Promise<void> {
      if (running) await running;
      await trigger();
    },
    stop(): void {
      stopped = true;
      if (timer !== null) cancel(timer);
      timer = null;
    },
  };
}
