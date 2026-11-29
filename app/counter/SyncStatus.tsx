import { useCallback, useEffect, useState } from 'react';
import { counterApi, type CounterSyncStatus } from './api.js';

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
const ref = (status: CounterSyncStatus) => (status.requestId ? ` (ref ${status.requestId.slice(0, 8)})` : '');

function describe(status: CounterSyncStatus): string {
  const waiting = status.pending > 0 ? ` · ${status.pending} waiting` : '';
  switch (status.state) {
    case 'not_connected': return `Not connected to server${waiting}`;
    case 'syncing': return `Syncing…${waiting}`;
    case 'synced': return `Synced${status.lastSyncedAt ? ` at ${time(status.lastSyncedAt)}` : ''}${waiting}`;
    case 'offline': return `Offline${waiting} – saved on this laptop, will send when the server is back`;
    case 'paused': return `Sync paused${waiting} – contact the owner${ref(status)}`;
    case 'refused': return `Server refused this counter – the owner must reconnect${ref(status)}`;
    case 'error': return `Sync problem, retrying${waiting}${ref(status)}`;
  }
}

/** Always-visible sync state (FR-15). Billing never waits for sync; this only reports it. */
export function SyncStatus({ signedIn, canConnect }: { signedIn: boolean; canConnect: boolean }) {
  const [status, setStatus] = useState<CounterSyncStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(() => {
    counterApi.syncStatus().then(setStatus, () => undefined);
  }, []);
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      await counterApi.connectSync(code);
      setCode('');
      setOpen(false);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const syncNow = () => {
    setBusy(true);
    setError('');
    counterApi.syncNow().catch((e: Error) => setError(e.message)).finally(() => {
      setBusy(false);
      refresh();
    });
  };

  if (!status) return null;
  const connected = status.server !== null;
  return (
    <div className={`sync-status sync-${status.state}`}>
      <span role="status" data-testid="sync-status">{describe(status)}</span>
      {signedIn && connected && <button type="button" disabled={busy} onClick={syncNow}>Sync now</button>}
      {error && !open && <span className="counter-error" role="alert">{error}</span>}
      {canConnect && (!connected || status.state === 'refused') && <button type="button" onClick={() => setOpen(!open)}>Connect to server</button>}
      {open && canConnect && (
        <form className="sync-connect" aria-label="Connect to server" onSubmit={event => { event.preventDefault(); void connect(); }}>
          <p>Give the person running the server this counter's device ID. They will send back a connection code.</p>
          <p>Device ID: <code data-testid="device-id">{status.deviceId}</code></p>
          <label className="field">Connection code
            <input type="password" autoComplete="off" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} />
          </label>
          {error && <p className="counter-error" role="alert">{error}</p>}
          <div className="form-actions">
            <button type="button" onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className="primary" disabled={busy || code.trim() === ''}>{busy ? 'Checking…' : 'Connect'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
