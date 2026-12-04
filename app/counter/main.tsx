import '@fontsource/mukta/400.css';
import '@fontsource/mukta/600.css';
import '@fontsource/mukta/700.css';
import '@fontsource/martel/800.css';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { LogOut, Package, ReceiptText, Store } from 'lucide-react';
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
  const branchName = shop.branchId === 'branch-b' ? 'Branch B' : shop.branchId === 'branch-a' ? 'Branch A' : 'Not connected yet';
  const showTabs = user?.canSell === true && hasStock;
  const title = !shop.provisioned ? 'Connect this counter' : !user ? 'Sign in' : tab === 'stock' || !user.canSell ? 'Stock' : 'Billing';
  const brand = shop.brandName ?? shop.name;
  return (
    <div className="app-shell">
      <aside className="sidebar no-print">
        <div className="shop-brand" title={`${brand}, ${branchName}`}>
          <span className="brand-mark" aria-hidden="true">{shop.logoText ?? <Store size={18} />}</span>
          <span><strong>{brand}</strong><small>Counter, {branchName}</small></span>
        </div>
        {showTabs && (
          <nav className="navigation" aria-label="Screens">
            <span className="nav-group" aria-hidden="true">Counter</span>
            <button type="button" aria-current={tab === 'billing' ? 'page' : undefined} onClick={() => setTab('billing')}><ReceiptText size={20} aria-hidden="true" /> <span>Billing</span></button>
            <button type="button" aria-current={tab === 'stock' ? 'page' : undefined} onClick={() => setTab('stock')}><Package size={20} aria-hidden="true" /> <span>Stock</span></button>
          </nav>
        )}
        {user && (
          <div className="sidebar-user">
            <span className="sidebar-user-name">Signed in<strong>{user.name}</strong></span>
            <button type="button" onClick={() => void counterApi.signOut().then(() => setUser(null))}><LogOut size={18} aria-hidden="true" /> <span>Sign out</span></button>
          </div>
        )}
        <p className="app-version" title={`Stockroom Counter version ${shop.appVersion}`}>Version {shop.appVersion}</p>
      </aside>
      <div className="workspace">
        <header className="counter-header no-print">
          <div className="page-context">
            <span className="brand-name">{brand}</span>
            <strong>{title}</strong>
            <span>{branchName}{user ? `, ${user.name}` : ''}</span>
          </div>
          {shop.provisioned && shop.testMode && <span className="test-badge">TEST MODE – bills are not valid</span>}
          {shop.provisioned && <SyncStatus signedIn={user !== null} canConnect={user?.canManageDevices === true} onSessionEnded={onSessionEnded} onSynced={loadShop} />}
        </header>
        {!shop.provisioned ? <Setup onDone={loadShop} /> : !user ? <SignIn onSignedIn={onSignedIn} /> : (
          <>
            {/* Billing stays mounted while the owner uses Stock, so a bill in progress is not lost. */}
            {user.canSell && <div hidden={tab !== 'billing'}><Billing shop={shop} emailEnabled={shop.emailEnabled} canManageStock={user.canManageStock} canReceiveSpot={user.canReceiveSpot} discountLimitBasisPoints={user.discountLimitBasisPoints} active={tab === 'billing'} /></div>}
            {tab === 'stock' && hasStock && <StockScreen caps={user} branchId={shop.branchId} />}
          </>
        )}
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing');
createRoot(root).render(<StrictMode><CounterApp /></StrictMode>);
