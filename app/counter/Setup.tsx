import { useState } from 'react';
import { counterApi } from './api.js';

/** First run only: choose this counter's branch and create the owner. The main process refuses it once the counter is set up. */
export function Setup({ onDone }: { onDone: () => void }) {
  const [branchCode, setBranchCode] = useState<'A' | 'B' | null>(null);
  const [ownerName, setOwnerName] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pinValid = /^\d{6}$/.test(pin);
  const ready = branchCode !== null && ownerName.trim() !== '' && pinValid && pin === confirm;

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      await counterApi.setup({ branchCode, ownerName: ownerName.trim(), pin });
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="signin">
      <form className="stock-form" aria-label="Set up this counter" onSubmit={event => { event.preventDefault(); void save(); }}>
        <h1>Set up this counter</h1>
        <p className="hint">Done once per laptop. The branch cannot be changed later.</p>
        <div className="method-buttons two" role="group" aria-label="Branch">
          <button type="button" aria-pressed={branchCode === 'A'} onClick={() => setBranchCode('A')}>Branch A (bills A/…)</button>
          <button type="button" aria-pressed={branchCode === 'B'} onClick={() => setBranchCode('B')}>Branch B (bills B/…)</button>
        </div>
        <label className="field">Owner's name<input value={ownerName} maxLength={60} autoComplete="off" onChange={e => setOwnerName(e.target.value)} /></label>
        <div className="form-row">
          <label className="field">Owner's 6-digit PIN
            <input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" value={pin} aria-invalid={pin !== '' && !pinValid} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
          </label>
          <label className="field">PIN again
            <input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" value={confirm} aria-invalid={confirm.length === 6 && confirm !== pin} onChange={e => setConfirm(e.target.value.replace(/\D/g, ''))} />
          </label>
        </div>
        {confirm.length === 6 && confirm !== pin && <p className="counter-error" role="alert">The PINs do not match.</p>}
        {error && <p className="counter-error" role="alert">{error}</p>}
        <div className="form-actions">
          <button type="submit" className="big-button primary" disabled={!ready || busy}>{busy ? 'Setting up…' : 'Set up counter'}</button>
        </div>
      </form>
    </main>
  );
}
