import { useCallback, useEffect, useState } from 'react';
import { ownerApi, type MergeSide, type MergeSuggestion, type Product, type ProductChanges } from './api.js';

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "199" or "199.50" → paise; anything else → null. */
const toPaise = (text: string) => (/^\d+(\.\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text.trim()) * 100) : null);
const toBp = (text: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(text.trim()) && Number(text) <= 100 ? Math.round(Number(text.trim()) * 100) : null);

const branchName = (id: string) => (id === 'branch-a' ? 'Branch A' : id === 'branch-b' ? 'Branch B' : id);
const side = (product: MergeSide) => (
  <div>
    <strong>{branchName(product.branchId)}</strong>: {product.name} <code className="hint">{product.sku}</code><br />
    <span className="hint">{rupees(product.pricePaise)} before GST · {product.stock} in stock{product.serialTracked ? ' · IMEI tracked' : ''}</span>
  </div>
);

const STATUS: Record<'pending' | 'applied' | 'rejected', [string, string]> = {
  pending: ['warn', 'Waiting for the counter'], applied: ['good', 'Applied on the counter'], rejected: ['bad', 'Counter refused'],
};

/**
 * Prices and details per branch (D9). A change goes to that branch's counters, which apply it at their next sync and
 * never in the middle of a bill; the price here updates once the counter has applied it.
 */
export function Products({ onError }: { onError: (error: Error) => void }) {
  const [branch, setBranch] = useState<'branch-a' | 'branch-b'>('branch-a');
  const [products, setProducts] = useState<Product[] | null>(null);
  const [editing, setEditing] = useState<{ sku: string; name: string; price: string; gst: string; hsn: string } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const [merges, setMerges] = useState<MergeSuggestion[]>([]);
  const refresh = useCallback((background = false) => {
    ownerApi.products(branch, background).then(setProducts, onError);
    if (!background) ownerApi.merges().then(setMerges, onError);
  }, [branch, onError]);
  const decide = async (suggestion: MergeSuggestion, decision: 'merged' | 'dismissed') => {
    setError('');
    try {
      await ownerApi.decideMerge(suggestion.a, suggestion.b, decision);
      setMessage(decision === 'merged'
        ? `${suggestion.a.name} (${branchName(suggestion.a.branchId)}) and ${suggestion.b.name} (${branchName(suggestion.b.branchId)}) are now linked as the same product. Each counter keeps its own product.`
        : 'Noted: not the same product. This pair will not be suggested again.');
      refresh();
    } catch (e) {
      if (e instanceof Error) setError(e.message);
    }
  };
  useEffect(() => {
    setProducts(null);
    refresh();
    const timer = window.setInterval(() => refresh(true), 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const save = async (product: Product) => {
    if (!editing) return;
    const changes: ProductChanges = {};
    const price = toPaise(editing.price);
    const gst = toBp(editing.gst);
    if (price === null || price <= 0) return setError('Enter the selling price before GST, e.g. 199 or 199.50');
    if (gst === null) return setError('Enter the GST rate as a percentage, e.g. 18');
    if (!/^\d{4,8}$/.test(editing.hsn)) return setError('HSN code must be 4 to 8 digits');
    if (editing.name.trim() !== product.name) changes.name = editing.name.trim();
    if (price !== product.pricePaise) changes.pricePaise = price;
    if (gst !== product.gstRateBp) changes.gstRateBp = gst;
    if (editing.hsn !== product.hsnCode) changes.hsnCode = editing.hsn;
    if (Object.keys(changes).length === 0) return setError('Nothing was changed');
    setError('');
    try {
      await ownerApi.editProduct(branch, product.sku, changes);
      setMessage(`Change to ${product.name} sent. The counter applies it at its next sync (about 30 seconds when online; an offline counter gets it when it reconnects).`);
      setEditing(null);
      refresh();
    } catch (e) {
      if (e instanceof Error) setError(e.message);
    }
  };

  return (
    <section className="card wide" aria-labelledby="products-heading">
      <div className="row">
        <h2 id="products-heading">Products</h2>
        <div className="segmented" role="group" aria-label="Branch">
          {(['branch-a', 'branch-b'] as const).map(id => <button key={id} type="button" aria-pressed={branch === id} onClick={() => setBranch(id)}>{id === 'branch-a' ? 'Branch A' : 'Branch B'}</button>)}
        </div>
      </div>
      <p className="hint">Prices are before GST. A change reaches the counter at its next sync and never changes a bill already being made; the cashier is asked to check the bill once.</p>
      {message && <p role="status" className="ok">{message}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {merges.length > 0 && (
        <div className="merge-box" role="region" aria-label="Same product at both branches?">
          <h3>Same product at both branches?</h3>
          <p className="hint">These were added separately at each branch but share a box barcode. Link them if they are the same item; reports will then count them together. Nothing changes on the counters.</p>
          <ul className="issues">
            {merges.map(suggestion => (
              <li key={`${suggestion.a.branchId}/${suggestion.a.sku}/${suggestion.b.branchId}/${suggestion.b.sku}`}>
                <div>Barcode <code>{suggestion.barcode}</code></div>
                <div className="merge-pair">{side(suggestion.a)}{side(suggestion.b)}</div>
                <div className="row">
                  <button type="button" className="primary" onClick={() => void decide(suggestion, 'merged')}>Same product – link them</button>
                  <button type="button" onClick={() => void decide(suggestion, 'dismissed')}>Not the same</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {products === null ? <p>Loading…</p> : products.length === 0 ? <p>No products on this branch yet. Products are added on the counter.</p> : (
        <table>
          <thead><tr><th>Product</th><th>Price before GST</th><th>GST</th><th>HSN</th><th>Stock</th><th>Latest change</th><th /></tr></thead>
          <tbody>
            {products.map(product => editing?.sku === product.sku ? (
              <tr key={product.sku}>
                <td colSpan={7}>
                  <form aria-label={`Change ${product.name}`} className="grid-form" onSubmit={event => { event.preventDefault(); void save(product); }}>
                    <label className="field">Name<input value={editing.name} maxLength={80} onChange={e => setEditing({ ...editing, name: e.target.value })} /></label>
                    <label className="field">Price before GST ₹<input inputMode="decimal" value={editing.price} onChange={e => setEditing({ ...editing, price: e.target.value })} /></label>
                    <label className="field">GST %<input inputMode="decimal" value={editing.gst} onChange={e => setEditing({ ...editing, gst: e.target.value })} /></label>
                    <label className="field">HSN code<input inputMode="numeric" maxLength={8} value={editing.hsn} onChange={e => setEditing({ ...editing, hsn: e.target.value.replace(/\D/g, '') })} /></label>
                    <div className="row">
                      <button type="submit" className="primary">Send to counter</button>
                      <button type="button" onClick={() => { setEditing(null); setError(''); }}>Cancel</button>
                    </div>
                  </form>
                </td>
              </tr>
            ) : (
              <tr key={product.sku}>
                <td>
                  {product.name}<br /><code className="hint">{product.sku}</code>{product.serialTracked && <span className="hint"> · IMEI</span>}
                  {product.linkedWith.map(other => <span key={other.sku} className="hint"><br />Linked with {other.sku} at {branchName(other.branchId)}</span>)}
                </td>
                <td>{rupees(product.pricePaise)}</td>
                <td>{product.gstRateBp / 100}%</td>
                <td>{product.hsnCode}</td>
                <td>{product.stock}</td>
                <td>{product.command ? (
                  <>
                    <span className={`badge ${STATUS[product.command.status][0]}`}>{STATUS[product.command.status][1]}</span>
                    {product.command.reason && <span className="hint"> {product.command.reason}</span>}
                  </>
                ) : <span className="hint">–</span>}</td>
                <td>
                  <button type="button" disabled={product.command?.status === 'pending'} onClick={() => {
                    setMessage('');
                    setEditing({ sku: product.sku, name: product.name, price: String(product.pricePaise / 100), gst: String(product.gstRateBp / 100), hsn: product.hsnCode });
                  }}>Change…</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
