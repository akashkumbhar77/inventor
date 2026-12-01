import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ownerApi, SignedOut, type Owner } from './api.js';
import { Counters } from './Counters.js';
import { Insights } from './Insights.js';
import { Issues } from './Issues.js';
import { Setup } from './Setup.js';
import { SignIn } from './SignIn.js';
import { Products } from './Products.js';
import { Purchasing } from './Purchasing.js';
import { Staff } from './Staff.js';
import './owner.css';

// The setup token arrives in the #fragment (never sent to the server or logs). Read it once, then remove it from the address bar.
const setupToken = /^#setup=([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
if (setupToken) history.replaceState(null, '', window.location.pathname);

function OwnerApp() {
  const [owner, setOwner] = useState<Owner | null | undefined>(undefined);
  const [setup, setSetup] = useState(setupToken);
  const [tab, setTab] = useState<'insights' | 'counters' | 'staff' | 'products' | 'purchasing' | 'issues'>('insights');
  const [error, setError] = useState('');

  useEffect(() => {
    if (setup) return;
    ownerApi.me().then(setOwner, (e: Error) => (e instanceof SignedOut ? setOwner(null) : setError(e.message)));
  }, [setup]);
  /** Any request that finds the session gone sends the owner back to sign-in. */
  const onError = useCallback((e: Error) => {
    if (e instanceof SignedOut) setOwner(null);
    else throw e;
  }, []);

  if (setup) return <Setup token={setup} onDone={() => setSetup(null)} />;
  if (error) return <main className="center"><p role="alert" className="error">{error}</p></main>;
  if (owner === undefined) return null;
  if (owner === null) return <SignIn onSignedIn={setOwner} />;
  return (
    <>
      <header className="bar">
        <strong>Stockroom owner</strong>
        <nav aria-label="Pages">
          <button type="button" aria-current={tab === 'insights' ? 'page' : undefined} onClick={() => setTab('insights')}>Insights</button>
          <button type="button" aria-current={tab === 'counters' ? 'page' : undefined} onClick={() => setTab('counters')}>Counters</button>
          <button type="button" aria-current={tab === 'staff' ? 'page' : undefined} onClick={() => setTab('staff')}>Staff</button>
          <button type="button" aria-current={tab === 'products' ? 'page' : undefined} onClick={() => setTab('products')}>Products</button>
          <button type="button" aria-current={tab === 'purchasing' ? 'page' : undefined} onClick={() => setTab('purchasing')}>Purchasing</button>
          <button type="button" aria-current={tab === 'issues' ? 'page' : undefined} onClick={() => setTab('issues')}>Sync issues</button>
        </nav>
        <span className="who">
          {owner.name}
          <button type="button" onClick={() => void ownerApi.signOut().finally(() => setOwner(null))}>Sign out</button>
        </span>
      </header>
      <main className="page">
        {tab === 'insights' ? <Insights onError={onError} /> : tab === 'counters' ? <Counters onError={onError} /> : tab === 'staff' ? <Staff onError={onError} /> : tab === 'products' ? <Products onError={onError} /> : tab === 'purchasing' ? <Purchasing onError={onError} /> : <Issues onError={onError} />}
      </main>
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing');
createRoot(root).render(<StrictMode><OwnerApp /></StrictMode>);
