import { useState } from 'react';
import { Brand } from './Brand.js';
import { ownerApi, type Owner } from './api.js';

export function SignIn({ onSignedIn }: { onSignedIn: (owner: Owner) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      onSignedIn(await ownerApi.signIn(email, password, code));
    } catch (e) {
      setError((e as Error).message);
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="center">
      <form className="card" aria-label="Sign in" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <Brand />
        <h1>Owner sign-in</h1>
        <label className="field">Email<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label className="field">Password<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
        <label className="field">Code from the authenticator app
          <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} required />
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" className="primary" disabled={busy || code.length !== 6}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
