import { useCallback, useEffect, useState } from 'react';
import { ownerApi, type Counter, type ServerInfo } from './api.js';

const BRANCH_NAMES: Record<string, string> = { 'branch-a': 'Branch A', 'branch-b': 'Branch B' };
const since = (iso: string | null) => {
  if (!iso) return 'never';
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN');
};

export function Counters({ onError }: { onError: (error: Error) => void }) {
  const [counters, setCounters] = useState<Counter[] | null>(null);
  const [server, setServer] = useState<ServerInfo | null>(null);
  const [branch, setBranch] = useState<'branch-a' | 'branch-b'>('branch-a');
  const [code, setCode] = useState<{ code: string; expiresAt: string; branchId: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback((background = false) => {
    ownerApi.counters(background).then(setCounters, onError);
  }, [onError]);
  useEffect(() => {
    refresh();
    ownerApi.serverInfo().then(setServer, onError);
    const timer = window.setInterval(() => refresh(true), 15_000);
    return () => window.clearInterval(timer);
  }, [refresh, onError]);

  const makeCode = async () => {
    setError('');
    try {
      setCode({ ...(await ownerApi.enrolmentCode(branch)), branchId: branch });
    } catch (e) {
      if (e instanceof Error) setError(e.message);
    }
  };
  const revoke = async (deviceId: string) => {
    setError('');
    try {
      await ownerApi.revoke(deviceId);
      setMessage(`${deviceId} can no longer sync. It keeps billing offline until its staff sign-ins expire.`);
      setConfirming(null);
      refresh();
    } catch (e) {
      if (e instanceof Error) setError(e.message);
    }
  };

  return (
    <>
      <section className="card wide" aria-labelledby="connect-heading">
        <h2 id="connect-heading">Connect a counter</h2>
        <div className="row">
          <div className="segmented" role="group" aria-label="Branch">
            {(['branch-a', 'branch-b'] as const).map(id => (
              <button key={id} type="button" aria-pressed={branch === id} onClick={() => setBranch(id)}>{BRANCH_NAMES[id]}</button>
            ))}
          </div>
          <button type="button" className="primary" onClick={() => void makeCode()}>Make a connection code</button>
        </div>
        {code && (
          <div className="code-box" role="status">
            <p>On a new {BRANCH_NAMES[code.branchId]} counter, enter these on its Connect screen (on a counter already in use, sign in as owner and choose <strong>Connect to server</strong>). Add its staff on the Staff page first, including at least one owner.</p>
            <dl>
              <dt>Server address</dt>
              <dd data-testid="server-address">{server?.publicUrl ? <code>{server.publicUrl}</code>
                : server && server.addresses.length > 0 ? server.addresses.map(address => <code key={address}>http://{address}:{server.port}</code>) : <code>http://127.0.0.1:{server?.port ?? 3100}</code>}</dd>
              <dt>Connection code</dt>
              <dd><code className="big" data-testid="enrolment-code">{code.code}</code></dd>
            </dl>
            <p className="hint">Works once, until {new Date(code.expiresAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}.{server?.publicUrl ? '' : ' A laptop on the shop network needs the server started with SYNC_HOST=0.0.0.0.'}</p>
          </div>
        )}
        {error && <p role="alert" className="error">{error}</p>}
      </section>

      <section className="card wide" aria-labelledby="counters-heading">
        <h2 id="counters-heading">Counters</h2>
        {message && <p role="status" className="ok">{message}</p>}
        {counters === null ? <p>Loading…</p> : counters.length === 0 ? <p>No counters connected yet.</p> : (
          <table>
            <thead><tr><th>Counter</th><th>Branch</th><th>App version</th><th>Status</th><th>Last contact</th><th>Changes received</th><th>Open issues</th><th /></tr></thead>
            <tbody>
              {counters.map(counter => (
                <tr key={counter.deviceId}>
                  <td><code>{counter.deviceId}</code></td>
                  <td>{BRANCH_NAMES[counter.branchId] ?? counter.branchId}</td>
                  <td>{counter.appVersion ?? <span className="hint">Not reported</span>}</td>
                  <td><span className={`badge ${counter.revoked ? 'muted' : counter.paused ? 'bad' : 'good'}`}>{counter.revoked ? 'Revoked' : counter.paused ? 'Paused' : 'Syncing'}</span></td>
                  <td>{since(counter.lastSeenAt)}</td>
                  <td>{counter.lastSequence}</td>
                  <td>{counter.openIssues}</td>
                  <td>
                    {!counter.revoked && (confirming === counter.deviceId ? (
                      <span className="confirm">
                        Stop this counter syncing? To use it again, give it a new connection code: it comes back as a new counter.
                        <button type="button" className="danger" onClick={() => void revoke(counter.deviceId)}>Revoke</button>
                        <button type="button" onClick={() => setConfirming(null)}>Cancel</button>
                      </span>
                    ) : <button type="button" onClick={() => setConfirming(counter.deviceId)}>Revoke…</button>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
