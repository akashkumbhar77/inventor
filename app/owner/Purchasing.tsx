import { useCallback, useEffect, useState } from 'react';
import { ownerApi, type PurchaseOrderView, type SaleReturnView, type TransferView } from './api.js';

const branchName = (branchId: string) => (branchId === 'branch-a' ? 'Branch A' : branchId === 'branch-b' ? 'Branch B' : branchId);
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function Purchasing({ onError }: { onError: (error: Error) => void }) {
  const [orders, setOrders] = useState<PurchaseOrderView[] | null>(null);
  const [branch, setBranch] = useState<'both' | 'branch-a' | 'branch-b'>('both');
  const [view, setView] = useState<'purchasing' | 'transfers' | 'returns'>('purchasing');
  const [transfers, setTransfers] = useState<TransferView[] | null>(null);
  const [returns, setReturns] = useState<SaleReturnView[] | null>(null);
  const refresh = useCallback((background = false) => {
    ownerApi.purchasing().then(setOrders, onError);
    ownerApi.transfers().then(setTransfers, onError);
    ownerApi.returns().then(setReturns, onError);
  }, [onError]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(() => refresh(true), 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const visible = orders?.filter(order => branch === 'both' || order.branchId === branch) ?? [];
  const visibleTransfers = transfers?.filter(item => branch === 'both' || item.sourceBranchId === branch || item.destinationBranchId === branch) ?? [];
  const visibleReturns = returns?.filter(item => branch === 'both' || item.branchId === branch) ?? [];

  return (
    <section className="card wide" aria-labelledby="purchasing-heading">
      <div className="row">
        <h2 id="purchasing-heading">Purchasing</h2>
        <div className="segmented" role="group" aria-label="Branch">
          {(['both', 'branch-a', 'branch-b'] as const).map(value => (
            <button key={value} type="button" aria-pressed={branch === value} onClick={() => setBranch(value)}>
              {value === 'both' ? 'Both branches' : branchName(value)}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">Purchase orders, transfers and returns recorded at the counters. To change stock, use the counter at that branch.</p>
      <div className="segmented" role="group" aria-label="Operations view">
        {(['purchasing', 'transfers', 'returns'] as const).map(value => (
          <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)}>
            {value === 'purchasing' ? 'Purchase orders' : value === 'transfers' ? 'Transfers' : 'Returns'}
          </button>
        ))}
      </div>
      {view === 'purchasing' && (orders === null ? <p>Loading…</p> : visible.length === 0 ? <p>No purchase orders received from the counters yet.</p> : (
        <table>
          <thead><tr><th>PO</th><th>Branch</th><th>Supplier</th><th>Status</th><th>Lines</th><th>Outstanding</th></tr></thead>
          <tbody>
            {visible.map(order => {
              const outstanding = order.lines.reduce((sum, line) => sum + Math.max(0, line.orderedQuantity - line.receivedQuantity), 0);
              return (
                <tr key={order.purchaseOrderId}>
                  <td><code>{order.purchaseOrderId}</code><br /><span className="hint">{new Date(order.createdAt).toLocaleString('en-IN')}</span></td>
                  <td>{branchName(order.branchId)}</td>
                  <td>{order.supplierName}{order.reference && <><br /><span className="hint">Ref {order.reference}</span></>}</td>
                  <td><span className={`badge ${order.status === 'closed' ? 'good' : 'warn'}`}>{order.status === 'closed' ? 'Closed' : 'Open'}</span></td>
                  <td>{order.lines.map(line => <div key={line.sku}><code>{line.sku}</code> · {line.receivedQuantity}/{line.orderedQuantity} · {rupees(line.unitCostPaise)} each</div>)}</td>
                  <td>{outstanding}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
      {view === 'transfers' && (transfers === null ? <p>Loading…</p> : visibleTransfers.length === 0 ? <p>No transfer documents received from the counters yet.</p> : (
        <table><thead><tr><th>Transfer</th><th>Route</th><th>Product</th><th>Dispatched</th><th>Status</th></tr></thead><tbody>
          {visibleTransfers.map(item => <tr key={item.transferId}><td><code>{item.transferId}</code></td><td>{branchName(item.sourceBranchId)} → {branchName(item.destinationBranchId)}</td><td><code>{item.sku}</code></td><td>{item.quantity}</td><td><span className={`badge ${item.status === 'received' ? 'good' : item.status === 'discrepancy' ? 'warn' : 'muted'}`}>{item.status}</span>{item.acceptedQuantity !== null && <span className="hint"> · {item.acceptedQuantity} accepted, {item.shortQuantity} short</span>}</td></tr>)}
        </tbody></table>
      ))}
      {view === 'returns' && (returns === null ? <p>Loading…</p> : visibleReturns.length === 0 ? <p>No return documents received from the counters yet.</p> : (
        <table><thead><tr><th>Return</th><th>Branch</th><th>Original bill</th><th>Lines</th></tr></thead><tbody>
          {visibleReturns.map(item => <tr key={item.returnId}><td><code>{item.returnId}</code><br /><span className="hint">{new Date(item.createdAt).toLocaleString('en-IN')}</span></td><td>{branchName(item.branchId)}</td><td><code>{item.checkoutId}</code></td><td>{item.lines.map(line => <div key={line.sku}><code>{line.sku}</code> · {line.quantity} · {line.resaleable ? 'Fit for resale' : 'Not resaleable'}</div>)}</td></tr>)}
        </tbody></table>
      ))}
    </section>
  );
}
