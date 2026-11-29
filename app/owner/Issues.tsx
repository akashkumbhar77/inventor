import { useCallback, useEffect, useState } from 'react';
import { ownerApi, type Issue } from './api.js';

/** D2: the owner sees and resolves every sync issue. Resolving a pause lets the counter resend the held change. */
export function Issues({ onError }: { onError: (error: Error) => void }) {
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback((background = false) => {
    ownerApi.issues(background).then(setIssues, onError);
  }, [onError]);
  useEffect(() => {
    refresh();
    const timer = window.setInterval(() => refresh(true), 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const resolve = async (issue: Issue) => {
    setBusy(true);
    setError('');
    try {
      const result = await ownerApi.resolve(issue.id, reason);
      setMessage(result.resumed ? `Resolved. ${result.deviceId} will send its held changes on its next sync (or press Sync now on the counter).` : 'Resolved.');
      setOpen(null);
      setReason('');
      refresh();
    } catch (e) {
      if (e instanceof Error) setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const paused = issues?.filter(issue => issue.kind === 'integrity') ?? [];
  return (
    <section className="card wide" aria-labelledby="issues-heading">
      <h2 id="issues-heading">Sync issues</h2>
      <p className="hint"><strong>Paused</strong>: that counter keeps billing but sends nothing until you resolve it. <strong>Flagged</strong>: the change was recorded but looks wrong; check it, then resolve.</p>
      {message && <p role="status" className="ok">{message}</p>}
      {issues === null ? <p>Loading…</p> : issues.length === 0 ? <p className="ok">No open issues. All counters are syncing normally.</p> : (
        <>
          {paused.length > 0 && <p className="error">{paused.length} counter{paused.length === 1 ? ' is' : 's are'} paused.</p>}
          <ul className="issues">
            {issues.map(issue => (
              <li key={issue.id} className={issue.kind === 'integrity' ? 'paused' : ''}>
                <div>
                  <span className={`badge ${issue.kind === 'integrity' ? 'bad' : 'warn'}`}>{issue.kind === 'integrity' ? 'Paused' : 'Flagged'}</span>
                  <strong> {issue.cause.replaceAll('_', ' ')}</strong> · <code>{issue.deviceId}</code> change {issue.sequence ?? '?'} · {new Date(issue.createdAt).toLocaleString('en-IN')}
                </div>
                <p>{issue.detail}</p>
                {open === issue.id ? (
                  <form aria-label={`Resolve ${issue.cause}`} onSubmit={event => { event.preventDefault(); void resolve(issue); }}>
                    <label className="field">What was wrong, and what did you do?
                      <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} maxLength={500} required minLength={3} />
                    </label>
                    {error && <p role="alert" className="error">{error}</p>}
                    <div className="row">
                      <button type="submit" className="primary" disabled={busy || reason.trim().length < 3}>{issue.kind === 'integrity' ? 'Resolve and resume counter' : 'Resolve'}</button>
                      <button type="button" onClick={() => { setOpen(null); setError(''); }}>Cancel</button>
                    </div>
                  </form>
                ) : <button type="button" onClick={() => { setOpen(issue.id); setReason(''); setMessage(''); }}>Resolve…</button>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
