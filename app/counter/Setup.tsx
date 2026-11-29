import { useState } from 'react';
import { counterApi } from './api.js';

/**
 * A new counter connects first (decided 2026-11-30): the owner's connection code sets its branch, and its staff come
 * from the owner app. Needs the server reachable once.
 */
export function Setup({ onDone }: { onDone: () => void }) {
  const [server, setServer] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      await counterApi.connectSync(server, code);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="signin">
      <form className="stock-form" aria-label="Connect this counter" onSubmit={event => { event.preventDefault(); void connect(); }}>
        <h1>Connect this counter</h1>
        <p className="hint">In the owner app, add the staff who will use this counter (at least one owner), then open Counters and choose <strong>Make a connection code</strong> for this branch. Enter what it shows.</p>
        <label className="field">Server address
          <input autoComplete="off" spellCheck={false} placeholder="http://192.168.1.10:3100" value={server} onChange={e => setServer(e.target.value)} />
        </label>
        <label className="field">Connection code
          <input autoComplete="off" spellCheck={false} placeholder="ABCD-2345" maxLength={20} value={code} onChange={e => setCode(e.target.value.toUpperCase())} />
        </label>
        {error && <p className="counter-error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="submit" className="big-button primary" disabled={busy || server.trim() === '' || code.trim() === ''}>{busy ? 'Connecting…' : 'Connect'}</button>
        </div>
      </form>
    </main>
  );
}
