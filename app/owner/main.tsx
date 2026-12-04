import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import { StrictMode, useCallback, useEffect, useState, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertTriangle, LayoutDashboard, LogOut, MonitorSmartphone, Package, ShoppingCart, Store, Users } from 'lucide-react';
import { ownerApi, SignedOut, type Owner } from './api.js';
import { Counters } from './Counters.js';
import { Insights } from './Insights.js';
import { Issues } from './Issues.js';
import { Setup } from './Setup.js';
import { SignIn } from './SignIn.js';
import { Products } from './Products.js';
import { Purchasing } from './Purchasing.js';
import { Staff } from './Staff.js';
import '../workspace.css';
import './owner.css';

// The setup token arrives in the #fragment (never sent to the server or logs). Read it once, then remove it from the address bar.
const setupToken = /^#setup=([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
if (setupToken) history.replaceState(null, '', window.location.pathname);

type Tab = 'insights' | 'counters' | 'staff' | 'products' | 'purchasing' | 'issues';
type PageProps = { onError: (error: Error) => void };
/** Sidebar pages, grouped like the demo. The button names are what staff and the end-to-end checks click. */
const PAGES: { id: Tab; label: string; group?: string; context: string; icon: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>; page: ComponentType<PageProps> }[] = [
  { id: 'insights', label: 'Insights', group: 'Today', context: 'Sales, busy hours and the assistant', icon: LayoutDashboard, page: Insights },
  { id: 'products', label: 'Products', group: 'Stock', context: 'Products and stock at each branch', icon: Package, page: Products },
  { id: 'purchasing', label: 'Purchasing', context: 'What to reorder', icon: ShoppingCart, page: Purchasing },
  { id: 'counters', label: 'Counters', group: 'Shop', context: 'Branch laptops and connection codes', icon: MonitorSmartphone, page: Counters },
  { id: 'staff', label: 'Staff', context: 'Staff, roles and PINs', icon: Users, page: Staff },
  { id: 'issues', label: 'Sync issues', context: 'Problems that need the owner', icon: AlertTriangle, page: Issues },
];

function OwnerApp() {
  const [owner, setOwner] = useState<Owner | null | undefined>(undefined);
  const [setup, setSetup] = useState(setupToken);
  const [tab, setTab] = useState<Tab>('insights');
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
  const current = PAGES.find(item => item.id === tab)!;
  const Page = current.page;
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <aside className="sidebar">
        <button type="button" className="shop-name" onClick={() => setTab('insights')} aria-label="Sairaj Electronics, sales overview">
          <span className="brand-mark" aria-hidden="true"><Store size={18} /></span>
          <span><strong>Sairaj Electronics</strong><small>Owner workspace</small></span>
        </button>
        <nav className="navigation" aria-label="Pages">
          {PAGES.map(({ id, label, group, icon: Icon }) => (
            <div key={id} className="nav-item">
              {group && <span className="nav-group" aria-hidden="true">{group}</span>}
              <button type="button" className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
                <Icon size={17} aria-hidden={true} /> {label}
              </button>
            </div>
          ))}
        </nav>
        <div className="sidebar-status" role="status">
          <span className="status-dot good" aria-hidden="true" /> Connected to the shop server
        </div>
      </aside>
      <div className="workspace">
        <header className="app-header">
          <div className="header-top">
            <div className="page-context">
              <strong>{current.label}</strong>
              <span>{current.context}</span>
            </div>
            <div className="header-actions who">
              <span>Signed in as <strong>{owner.name}</strong></span>
              <button type="button" className="button small" onClick={() => void ownerApi.signOut().finally(() => setOwner(null))}>
                <LogOut size={16} aria-hidden="true" /> Sign out
              </button>
            </div>
          </div>
        </header>
        <main className="main" id="main-content" tabIndex={-1}>
          <Page onError={onError} />
        </main>
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing');
createRoot(root).render(<StrictMode><OwnerApp /></StrictMode>);
