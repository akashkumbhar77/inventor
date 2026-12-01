import { useEffect, useRef, useState } from 'react';
import { counterApi, type Capabilities } from './api.js';

/** Tap your name, then enter your 6-digit PIN on the pad or the keyboard. */
export function SignIn({ onSignedIn }: { onSignedIn: (user: { id: string; name: string } & Capabilities) => void }) {
  const [users, setUsers] = useState<{ id: string; name: string }[] | null>(null);
  const [user, setUser] = useState<{ id: string; name: string } | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Barcodes are 8+ digits, so a keyboard PIN is submitted only after a short pause with no 7th digit.
  // That way a scan never counts as a wrong PIN, however fast or slow the scanner is.
  const pending = useRef<{ timer: number; pin: string } | null>(null);
  const discardUntil = useRef(0);

  useEffect(() => {
    const load = () => counterApi.users().then(setUsers, (e: Error) => setError(e.message));
    void load();
    // Staff arrive from the server (owner app → Staff); keep the list fresh while it is showing.
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => () => { if (pending.current) window.clearTimeout(pending.current.timer); }, []);

  const submit = (value: string) => {
    if (!user) return;
    pending.current = null;
    setBusy(true);
    counterApi.signIn(user.id, value)
      .then(result => onSignedIn({
        ...user,
        canManageStock: result.canManageStock,
        canReceiveSpot: result.canReceiveSpot,
        canReceivePurchase: result.canReceivePurchase,
        canCreatePurchaseOrder: result.canCreatePurchaseOrder,
        canViewPurchaseOrders: result.canViewPurchaseOrders,
        canRecordReturn: result.canRecordReturn,
        canManageTransfers: result.canManageTransfers,
        canViewTransfers: result.canViewTransfers,
        canSell: result.canSell,
        canAdjust: result.canAdjust,
        canSeeValue: result.canSeeValue,
        canManageDevices: result.canManageDevices,
        discountLimitBasisPoints: result.discountLimitBasisPoints,
      }), (e: Error) => setError(e.message))
      .finally(() => {
        setBusy(false);
        setPin('');
      });
  };

  const press = (digit: string, viaKeyboard = false) => {
    if (busy || !user || pin.length >= 6) return;
    setError('');
    const next = pin + digit;
    setPin(next);
    if (next.length < 6) return;
    if (!viaKeyboard) return submit(next); // taps on the pad are never a scanner
    pending.current = { pin: next, timer: window.setTimeout(() => submit(next), 300) };
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const now = event.timeStamp;
      if (now < discardUntil.current) {
        // Still part of a scan: keep ignoring until the scanner's Enter, or until the keys stop.
        discardUntil.current = event.key === 'Enter' ? 0 : now + 400;
        return;
      }
      if (/^\d$/.test(event.key) && pending.current) {
        // A 7th digit: this was a barcode, not a PIN. Drop it without counting an attempt.
        window.clearTimeout(pending.current.timer);
        pending.current = null;
        setPin('');
        discardUntil.current = now + 400;
        return;
      }
      if (event.key === 'Enter') {
        if (pending.current) {
          window.clearTimeout(pending.current.timer);
          submit(pending.current.pin);
        }
        return;
      }
      if (/^\d$/.test(event.key)) press(event.key, true);
      else if (event.key === 'Backspace') setPin(current => current.slice(0, -1));
      else if (event.key === 'Escape') setUser(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!user) {
    return (
      <main className="signin">
        <h1>Who is billing?</h1>
        {error && <p className="counter-error" role="alert">{error}</p>}
        {users?.length === 0 && <p className="hint" role="status">Waiting for staff from the server. The owner adds staff in the owner app (Staff page); they appear here after the next sync.</p>}
        <div className="signin-users">
          {users?.map(item => <button key={item.id} type="button" className="big-button" onClick={() => setUser(item)}>{item.name}</button>)}
        </div>
      </main>
    );
  }

  return (
    <main className="signin">
      <h1>Enter PIN for {user.name}</h1>
      <div className="pin-dots" role="status" aria-label={`${pin.length} of 6 digits entered`}>
        {Array.from({ length: 6 }, (_, index) => <span key={index} className={index < pin.length ? 'filled' : ''} />)}
      </div>
      {error && <p className="counter-error" role="alert">{error}</p>}
      <div className="pin-pad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit => <button key={digit} type="button" onClick={() => press(digit)} disabled={busy}>{digit}</button>)}
        <button type="button" onClick={() => { setUser(null); setPin(''); setError(''); }}>Back</button>
        <button type="button" onClick={() => press('0')} disabled={busy}>0</button>
        <button type="button" onClick={() => setPin(current => current.slice(0, -1))} aria-label="Delete last digit">⌫</button>
      </div>
    </main>
  );
}
