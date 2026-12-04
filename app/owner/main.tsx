import '@fontsource/mukta/400.css';
import '@fontsource/mukta/500.css';
import '@fontsource/mukta/600.css';
import '@fontsource/mukta/700.css';
import '@fontsource/martel/700.css';
import '@fontsource/martel/800.css';
import { StrictMode, useCallback, useEffect, useState, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertTriangle, LayoutDashboard, LogOut, MonitorSmartphone, Package, ShoppingCart, Store, Users } from 'lucide-react';
import { ownerApi, SignedOut, type Counter, type Owner } from './api.js';
import { Counters } from './Counters.js';
import { Insights } from './Insights.js';
import { Issues } from './Issues.js';
import { Setup } from './Setup.js';
import { SignIn } from './SignIn.js';
import { Products } from './Products.js';
import { Purchasing } from './Purchasing.js';
import { Staff } from './Staff.js';
import { counterProblem } from './status.js';
import { OWNER_BUILD, OWNER_VERSION } from './version.js';
import '../workspace.css';
import './owner.css';

// The setup token arrives in the #fragment (never sent to the server or logs). Read it once, then remove it from the address bar.
const setupToken = /^#setup=([\w-]+)$/.exec(window.location.hash)?.[1] ?? null;
if (setupToken) history.replaceState(null, '', window.location.pathname);

export type Tab = 'insights' | 'counters' | 'staff' | 'products' | 'purchasing' | 'issues';
type PageProps = { onError: (error: Error) => void; onNavigate: (tab: Tab) => void };
/** Sidebar pages, grouped like the demo. The button names are what staff and the end-to-end checks click. */
const PAGES: { id: Tab; label: string; group?: string; context: string; icon: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>; page: ComponentType<PageProps> }[] = [
  { id: 'insights', label: 'Insights', group: 'Today', context: 'Sales, busy hours and the assistant', icon: LayoutDashboard, page: Insights },
  { id: 'products', label: 'Products', group: 'Stock', context: 'Products and stock at each branch', icon: Package, page: Products },
  { id: 'purchasing', label: 'Purchasing', context: 'Purchase orders, transfers and returns', icon: ShoppingCart, page: Purchasing },
  { id: 'counters', label: 'Counters', group: 'Shop', context: 'Branch laptops and connection codes', icon: MonitorSmartphone, page: Counters },
  { id: 'staff', label: 'Staff', context: 'Staff, roles and PINs', icon: Users, page: Staff },
  { id: 'issues', label: 'Sync issues', context: 'Problems that need the owner', icon: AlertTriangle, page: Issues },
];

const BRANCHES = [['branch-a', 'Branch A'], ['branch-b', 'Branch B']] as const;

/** How current each branch's counter is, from the counters list. Replaces a fixed "connected" label. */
function CounterStatus({ counters, onOpen }: { counters: Counter[] | null; onOpen: () => void }) {
  if (counters === null) return <div className="sidebar-status" role="status"><span className="status-dot wait" aria-hidden="true" /> Checking counters…</div>;
  const problems = BRANCHES.flatMap(([id, name]) => counterProblem(counters, id, name) ?? []);
  return (
    <button type="button" className={`sidebar-status${problems.length ? ' attention-needed' : ''}`} onClick={onOpen} aria-label={problems.length ? `Counter status: ${problems.join('; ')}` : 'Counter status: both in touch'}>
      <span className={`status-dot ${problems.length ? 'wait' : 'good'}`} aria-hidden="true" />
      <span>{problems.length ? problems.map(text => <span key={text} className="status-line">{text}</span>) : 'Both counters are in touch'}</span>
    </button>
  );
}

function OwnerApp() {
  const [owner, setOwner] = useState<Owner | null | undefined>(undefined);
  const [setup, setSetup] = useState(setupToken);
  const [tab, setTab] = useState<Tab>('insights');
  const [error, setError] = useState('');
  const [counters, setCounters] = useState<Counter[] | null>(null);

  useEffect(() => {
    if (setup) return;
    ownerApi.me().then(setOwner, (e: Error) => (e instanceof SignedOut ? setOwner(null) : setError(e.message)));
  }, [setup]);
  // The sidebar says how current the counters are, refreshed every minute while signed in.
  useEffect(() => {
    if (!owner) return;
    const load = () => ownerApi.counters(true).then(setCounters, () => setCounters(null));
    load();
    const timer = window.setInterval(load, 60_000);
    return () => window.clearInterval(timer);
  }, [owner]);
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
    <div className="shop-shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="signboard">
        <div className="signboard-inner">
          <button type="button" className="sign-name" onClick={() => setTab('insights')} aria-label="Sairaj Mobile Store and Electronics, today's sales">
            <span className="sme-badge" aria-hidden="true">SME</span>
            <span><strong>Sairaj Mobile Store &amp; Electronics</strong><small>Owner's desk, Thergaon</small></span>
          </button>
          <div className="sign-right">
            <CounterStatus counters={counters} onOpen={() => setTab('counters')} />
            <span className="who">{owner.name}</span>
            <button type="button" className="sign-out" onClick={() => void ownerApi.signOut().finally(() => setOwner(null))}>
              <LogOut size={16} aria-hidden="true" /> Sign out
            </button>
          </div>
        </div>
        <nav className="pagebar" aria-label="Pages">
          {PAGES.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
              <Icon size={17} aria-hidden={true} /> {label}
            </button>
          ))}
        </nav>
      </header>
      <main className="main" id="main-content" tabIndex={-1}>
        <div className="page-title">
          <p>{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
          {current.id !== 'insights' && <span>{current.context}</span>}
        </div>
        <Page onError={onError} onNavigate={setTab} />
        <footer className="app-version">Owner website version {OWNER_VERSION}, build {OWNER_BUILD}</footer>
      </main>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing');
createRoot(root).render(<StrictMode><OwnerApp /></StrictMode>);
