import { useEffect, useState } from 'react';
import { Brand } from './Brand.js';
import { ownerApi } from './api.js';

/** First setup or recovery: password plus an authenticator app, confirmed by one working code. */
export function Setup({ token, onDone }: { token: string; onDone: () => void }) {
  const [offer, setOffer] = useState<{ email: string; secret: string; otpauth: string } | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    ownerApi.setupStart(token).then(setOffer, (e: Error) => setError(e.message));
  }, [token]);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await ownerApi.setupComplete(token, password, code);
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <main className="center">
        <section className="card">
          <Brand />
          <h1>All set</h1>
          <p>Your password and authenticator are ready. Sign in with them from now on.</p>
          <button type="button" className="primary" onClick={onDone}>Go to sign-in</button>
        </section>
      </main>
    );
  }
  return (
    <main className="center">
      <form className="card wide" aria-label="Set up owner sign-in" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <Brand />
        <h1>Set up owner sign-in</h1>
        {!offer && !error && <p>Checking the link…</p>}
        {offer && (
          <>
            <p>Account: <strong>{offer.email}</strong></p>
            <ol className="steps">
              <li>Open an authenticator app on your phone (for example Google Authenticator or Microsoft Authenticator) and choose <em>Enter a setup key</em>.</li>
              <li>Account name: <strong>Stockroom</strong>. Key: <code className="key" data-testid="totp-secret">{offer.secret.match(/.{1,4}/g)!.join(' ')}</code> (time-based).</li>
              <li>Enter the 6-digit code the app shows below.</li>
            </ol>
            <p className="hint">On a phone, this link opens the app directly: <a href={offer.otpauth}>add to authenticator</a>. Keep this page private: anyone who sees the key can make codes.</p>
            <label className="field">New password (at least 12 characters)
              <input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required minLength={12} />
            </label>
            <label className="field">Password again
              <input type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} required aria-invalid={confirm !== '' && confirm !== password} />
            </label>
            <label className="field">Code from the authenticator app
              <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} required />
            </label>
          </>
        )}
        {confirm !== '' && confirm !== password && <p role="alert" className="error">The passwords do not match.</p>}
        {error && <p role="alert" className="error">{error}</p>}
        {offer && <button type="submit" className="primary" disabled={busy || password.length < 12 || password !== confirm || code.length !== 6}>{busy ? 'Saving…' : 'Finish setup'}</button>}
      </form>
    </main>
  );
}
