import { useCallback, useEffect, useRef, useState } from 'react';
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
    case 'refused': return `Server refused this counter – the owner can reconnect it with a new connection code${ref(status)}`;
    case 'error': return `Sync problem, retrying${waiting}${ref(status)}`;
    case 'restored': return 'Restored from a backup – billing is stopped until the owner reconnects this counter with a new connection code';
  }
}

/** Always-visible sync state (FR-15). Billing never waits for sync; this only reports it. */
export function SyncStatus({ signedIn, canConnect, onSessionEnded, onSynced }: { signedIn: boolean; canConnect: boolean; onSessionEnded: () => void; onSynced?: () => void }) {
  const [status, setStatus] = useState<CounterSyncStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [server, setServer] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Each reading is tagged with the sign-in state it was requested under, so a reading taken before a sign-in can
  // never be mistaken for "sync ended the session".
  const generation = useRef(0);
  const [reading, setReading] = useState<{ status: CounterSyncStatus; generation: number } | null>(null);
  const refresh = useCallback(() => {
    const asked = generation.current;
    counterApi.syncStatus().then(next => {
      setStatus(next);
      setReading({ status: next, generation: asked });
    }, () => undefined);
  }, []);
  useEffect(() => {
    generation.current += 1;
    refresh();
  }, [signedIn, refresh]);
  // Sync ended the session (this person's access changed on the server): back to the sign-in screen.
  useEffect(() => {
    if (signedIn && reading && reading.generation === generation.current && reading.status.signedInUserId === null) onSessionEnded();
  }, [signedIn, reading, onSessionEnded]);
  // After each sync the server may have changed test or live billing: let the app re-read it (badge, bill wording).
  const lastSyncedAt = status?.lastSyncedAt ?? null;
  useEffect(() => {
    if (lastSyncedAt) onSynced?.();
  }, [lastSyncedAt, onSynced]);
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await counterApi.connectSync(server, code);
      if (result.replaced) {
        setNotice(`Registered again as a replacement after a restore. ${result.known} change(s) were already on the server; ${result.remaining} are being sent now.${result.lost ? ` ${result.lost} change(s) made after the backup are missing here: the owner will see them under Sync issues and should count the stock.` : ''}`);
      }
      setCode('');
      setOpen(false);
      refresh();
      onSynced?.();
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
      {notice && <span role="status" className="sync-notice">{notice} <button type="button" onClick={() => setNotice('')}>OK</button></span>}
      {canConnect && (!connected || status.state === 'refused' || status.state === 'restored') && <button type="button" onClick={() => setOpen(!open)}>Connect to server</button>}
      {open && canConnect && (
        <form className="sync-connect" aria-label="Connect to server" onSubmit={event => { event.preventDefault(); void connect(); }}>
          <p>In the owner app, open Counters and choose <strong>Make a connection code</strong> for this branch. Enter what it shows.</p>
          <label className="field">Server address
            <input autoComplete="off" spellCheck={false} placeholder="http://192.168.1.10:3100" value={server} onChange={e => setServer(e.target.value)} />
          </label>
          <label className="field">Connection code
            <input autoComplete="off" spellCheck={false} placeholder="ABCD-2345" maxLength={20} value={code} onChange={e => setCode(e.target.value.toUpperCase())} />
          </label>
          <p className="hint">This counter: <code data-testid="device-id">{status.deviceId}</code></p>
          {error && <p className="counter-error" role="alert">{error}</p>}
          <div className="form-actions">
            <button type="button" onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className="primary" disabled={busy || code.trim() === '' || server.trim() === ''}>{busy ? 'Checking…' : 'Connect'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
