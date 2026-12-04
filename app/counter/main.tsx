import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { counterApi, type Capabilities, type CounterShop } from './api.js';
import { Billing } from './Billing.js';
import { Setup } from './Setup.js';
import { SignIn } from './SignIn.js';
import { StockScreen } from './StockScreen.js';
import { SyncStatus } from './SyncStatus.js';
import './counter.css';

function CounterApp() {
  const [shop, setShop] = useState<CounterShop | null>(null);
  const [user, setUser] = useState<({ id: string; name: string } & Capabilities) | null>(null);
  const [tab, setTab] = useState<'billing' | 'stock'>('billing');
  const [error, setError] = useState('');

  const loadShop = useCallback(() => {
    counterApi.shop().then(setShop, (e: Error) => setError(e.message));
  }, []);
  useEffect(loadShop, [loadShop]);
  const onSignedIn = useCallback((signedIn: { id: string; name: string } & Capabilities) => {
    setUser(signedIn);
    // A manager cannot sell, so they start (and stay) on Stock.
    setTab(signedIn.canSell ? 'billing' : 'stock');
  }, []);
  const onSessionEnded = useCallback(() => setUser(null), []);
  const hasStock = user !== null && (user.canManageStock || user.canReceiveSpot || user.canReceivePurchase || user.canCreatePurchaseOrder
    || user.canViewPurchaseOrders || user.canRecordReturn || user.canManageTransfers || user.canViewTransfers || user.canAdjust || user.canSeeValue);

  if (error) return <main className="signin"><p className="counter-error" role="alert">{error}</p></main>;
  if (!shop) return null;
  return (
    <>
      <header className="counter-header no-print">
        <strong>{shop.name}</strong>
        {shop.provisioned && shop.testMode && <span className="test-badge">TEST MODE – bills are not valid</span>}
        {user?.canSell && hasStock && (
          <nav className="counter-tabs" aria-label="Screens">
            <button type="button" aria-current={tab === 'billing' ? 'page' : undefined} onClick={() => setTab('billing')}>Billing</button>
            <button type="button" aria-current={tab === 'stock' ? 'page' : undefined} onClick={() => setTab('stock')}>Stock</button>
          </nav>
        )}
        {shop.provisioned && <SyncStatus signedIn={user !== null} canConnect={user?.canManageDevices === true} onSessionEnded={onSessionEnded} onSynced={loadShop} />}
        {user && (
          <span className="counter-user">
            {user.name}
            <button type="button" onClick={() => void counterApi.signOut().then(() => setUser(null))}>Sign out</button>
          </span>
        )}
      </header>
      {!shop.provisioned ? <Setup onDone={loadShop} /> : !user ? <SignIn onSignedIn={onSignedIn} /> : (
        <>
          {/* Billing stays mounted while the owner uses Stock, so a bill in progress is not lost. */}
          {user.canSell && <div hidden={tab !== 'billing'}><Billing shop={shop} emailEnabled={shop.emailEnabled} canManageStock={user.canManageStock} canReceiveSpot={user.canReceiveSpot} discountLimitBasisPoints={user.discountLimitBasisPoints} active={tab === 'billing'} /></div>}
          {tab === 'stock' && hasStock && <StockScreen caps={user} branchId={shop.branchId} />}
        </>
      )}
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing');
createRoot(root).render(<StrictMode><CounterApp /></StrictMode>);
