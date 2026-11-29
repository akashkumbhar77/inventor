import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findByCode, isBoxBarcode, looksLikeImei, normalizeCode } from '../../src/domain/barcode.js';
import { formatPaise, parseRupeesToPaise } from '../../src/domain/money.js';
import { useBarcodeScanner } from '../useBarcodeScanner.js';
import { counterApi, type Capabilities, type CatalogItem, type StockAdjustment } from './api.js';
import { parsePercentToBasisPoints } from '../../src/domain/discount.js';
import { validateBarcode } from '../../src/domain/barcode.js';
import { ProductForm } from './ProductForm.js';

interface Phone { imei: string; imei2: string }
interface ReceiveLine { item: CatalogItem; quantity: string; cost: string; phones: Phone[] }
const isDual = (line: ReceiveLine) => line.item.imeisPerUnit === 2;

const costPaise = (text: string): number | null => (/^\s*0+(\.0*)?\s*$/.test(text) ? 0 : parseRupeesToPaise(text));
const REASONS: { value: StockAdjustment['reason']; label: string }[] = [
  { value: 'damaged', label: 'Damaged' }, { value: 'lost', label: 'Lost or stolen' }, { value: 'count_correction', label: 'Counting correction' },
  { value: 'wrong_entry', label: 'Wrong entry' }, { value: 'other', label: 'Other (add a note)' },
];

/** Puts a scanned IMEI into the next empty box: IMEI 1, then IMEI 2 when the phones have two. */
function fillNextImei(line: ReceiveLine, code: string): ReceiveLine {
  const open = line.phones.findIndex(phone => !phone.imei || (isDual(line) && !phone.imei2));
  if (open === -1) return { ...line, phones: [...line.phones, { imei: code, imei2: '' }] };
  return { ...line, phones: line.phones.map((phone, index) => (index !== open ? phone : !phone.imei ? { ...phone, imei: code } : { ...phone, imei2: code })) };
}

function ProductSearch({ catalog, label, onPick, onUnknown }: { catalog: CatalogItem[]; label: string; onPick: (item: CatalogItem) => void; onUnknown?: (code: string) => void }) {
  const [search, setSearch] = useState('');
  const results = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? catalog.filter(item => item.name.toLowerCase().includes(query) || item.sku.toLowerCase().includes(query)).slice(0, 8) : [];
  }, [catalog, search]);
  const pick = (item: CatalogItem) => { onPick(item); setSearch(''); };
  return (
    <>
      <input className="billing-search" type="search" placeholder="Scan or search product" aria-label={label} value={search} data-scan-input
        onChange={e => setSearch(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || !search.trim()) return;
          e.preventDefault();
          const item = findByCode(catalog, search) ?? (results.length === 1 ? results[0] : undefined);
          if (item) pick(item);
          else { onUnknown?.(search.trim()); setSearch(''); }
        }} />
      <ul className="product-list">
        {results.map(item => (
          <li key={item.sku}><button type="button" onClick={() => pick(item)} aria-label={`${label}: ${item.name}`}>
            <span className="product-name">{item.name}</span><span className="product-meta">{item.sku} · {item.stock} in stock{item.serialTracked ? ' · IMEI tracked' : ''}</span>
          </button></li>
        ))}
      </ul>
    </>
  );
}

function ReceivePanel({ catalog, reload, onUnknownBarcode }: { catalog: CatalogItem[]; reload: () => void; onUnknownBarcode: (code: string) => void }) {
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [lines, setLines] = useState<ReceiveLine[]>([]);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const addLine = (item: CatalogItem) => {
    setError('');
    setLines(current => current.some(line => line.item.sku === item.sku)
      ? current.map(line => (line.item.sku === item.sku && !item.serialTracked ? { ...line, quantity: String((Number(line.quantity) || 0) + 1) } : line))
      : [...current, { item, quantity: item.serialTracked ? '' : '1', cost: '', phones: [] }]);
  };
  const onCode = (code: string) => {
    if (looksLikeImei(code)) {
      // An IMEI goes to the most recently added phone product on this receipt.
      const target = [...lines].reverse().find(line => line.item.serialTracked);
      if (!target) return setError('Scan the phone box barcode (or search the phone) first, then its IMEIs.');
      if (target.item.imeisPerUnit === null) return setError(`Set how many IMEIs each ${target.item.name} has (1 or 2) in Edit product first.`);
      if (lines.some(line => line.phones.some(phone => phone.imei === code || phone.imei2 === code))) return setError(`IMEI ${code} is already on this receipt.`);
      return setLines(current => current.map(line => (line === target ? fillNextImei(line, code) : line)));
    }
    const item = findByCode(catalog, code);
    if (item) return addLine(item);
    const normal = normalizeCode(code);
    if (isBoxBarcode(normal)) onUnknownBarcode(normal);
    else setError(`No product matches "${code}".`);
  };
  useBarcodeScanner((code, field) => {
    if (field?.closest('[data-product-form]')) return; // the Add product form handles its own scans
    const capture = field?.dataset.scanCapture;
    // A scan into a cost or quantity box must not become a number there.
    if (capture?.startsWith('cost:') || capture?.startsWith('qty:')) {
      const [kind, sku] = capture.split(':');
      setLines(current => current.map(line => (line.item.sku !== sku ? line : kind === 'cost' ? { ...line, cost: '' } : { ...line, quantity: '' })));
    }
    onCode(code);
  }, true);

  const parsed = lines.map(line => {
    const cost = costPaise(line.cost);
    const phones = line.phones.filter(phone => phone.imei);
    const dual = isDual(line);
    const phonesOk = (!line.item.serialTracked || line.item.imeisPerUnit !== null) && phones.every(phone => looksLikeImei(phone.imei) && (!dual || looksLikeImei(phone.imei2)) && (!phone.imei2 || looksLikeImei(phone.imei2)));
    const quantity = line.item.serialTracked ? (phonesOk ? phones.length : 0) : /^\d{1,5}$/.test(line.quantity) ? Number(line.quantity) : 0;
    return { line, cost, phones, quantity, ok: cost !== null && quantity > 0 && phonesOk };
  });
  const ready = parsed.length > 0 && parsed.every(entry => entry.ok);

  const receive = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      await counterApi.receiveStock({
        requestId,
        lines: parsed.map(({ line, cost, phones, quantity }) => ({
          sku: line.item.sku, quantity, unitCostPaise: cost!,
          ...(line.item.serialTracked ? { units: phones.map(phone => (phone.imei2 ? { imei: phone.imei, imei2: phone.imei2 } : { imei: phone.imei })) } : {}),
        })),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
      });
      setMessage(`Stock received: ${parsed.map(({ line, quantity }) => `${quantity} × ${line.item.name}`).join(', ')}.`);
      setLines([]); setReference(''); setRequestId(crypto.randomUUID());
      reload();
    } catch (e) {
      setError(`${(e as Error).message}. Fix it and press Receive stock again; it will not be counted twice.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stock-panel" aria-label="Receive stock">
      <h2>Receive stock</h2>
      <p className="hint">Scan each box, or search by name. For phones, scan the box, then each phone's IMEI.</p>
      <ProductSearch catalog={catalog} label="Find product to receive" onPick={addLine} onUnknown={onCode} />
      {parsed.map(({ line, cost }) => (
        <div className="receive-line" key={line.item.sku}>
          <div className="cart-row receive-row">
            <div className="cart-name">{line.item.name}<small>{line.item.stock} in stock now</small></div>
            {line.item.serialTracked
              ? <span className="hint">{line.phones.filter(phone => phone.imei).length} phones</span>
              : <label className="discount">Qty<input inputMode="numeric" value={line.quantity} aria-label={`Quantity of ${line.item.name}`} data-scan-capture={`qty:${line.item.sku}`}
                  onChange={e => setLines(current => current.map(other => (other === line ? { ...other, quantity: e.target.value } : other)))} /></label>}
            <label className="discount">Cost ₹<input inputMode="decimal" value={line.cost} aria-label={`Purchase cost before GST of ${line.item.name}`} data-scan-capture={`cost:${line.item.sku}`} aria-invalid={line.cost !== '' && cost === null}
              onChange={e => setLines(current => current.map(other => (other === line ? { ...other, cost: e.target.value } : other)))} /></label>
            <button type="button" className="link-button" onClick={() => setLines(current => current.filter(other => other !== line))}>Remove</button>
          </div>
          {line.item.serialTracked && (
            <div className="phones">
              <p className="hint">{line.item.imeisPerUnit === 2 ? '2 IMEIs per phone: scan IMEI 1, then IMEI 2, for each phone.' : line.item.imeisPerUnit === 1 ? '1 IMEI per phone.' : 'Set IMEIs per phone in Edit product first.'}</p>
              {line.phones.map((phone, index) => (
                <div className="phone-row" key={index}>
                  <span>Phone {index + 1}</span>
                  <code aria-label={`IMEI 1 of phone ${index + 1}`}>{phone.imei || '—'}</code>
                  {isDual(line) && <code aria-label={`IMEI 2 of phone ${index + 1}`}>{phone.imei2 || 'scan IMEI 2'}</code>}
                  <button type="button" className="link-button" onClick={() => setLines(current => current.map(other => (other === line ? { ...other, phones: other.phones.filter((_, i) => i !== index) } : other)))}>Remove</button>
                </div>
              ))}
              {line.phones.length === 0 && line.item.imeisPerUnit !== null && <p className="hint">Scan the IMEI of each phone.</p>}
            </div>
          )}
        </div>
      ))}
      <label className="field">Supplier bill no. (optional)<input value={reference} maxLength={60} onChange={e => setReference(e.target.value)} /></label>
      {error && <p className="counter-error" role="alert">{error}</p>}
      {message && <p className="notice" role="status">{message}</p>}
      <button type="button" className="big-button primary" disabled={!ready || busy} onClick={() => void receive()}>{busy ? 'Saving…' : 'Receive stock'}</button>
    </section>
  );
}

function CorrectPanel({ catalog, reload }: { catalog: CatalogItem[]; reload: () => void }) {
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [item, setItem] = useState<CatalogItem | null>(null);
  const [direction, setDirection] = useState<'remove' | 'add'>('remove');
  const [quantity, setQuantity] = useState('1');
  const [imeis, setImeis] = useState<string[]>([]);
  const [reason, setReason] = useState<StockAdjustment['reason'] | ''>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const tracked = item?.serialTracked === true;
  const count = tracked ? imeis.length : /^\d{1,5}$/.test(quantity) ? Number(quantity) : 0;
  const ready = item !== null && count > 0 && reason !== '' && (reason !== 'other' || note.trim() !== '');
  const reset = () => { setItem(null); setQuantity('1'); setImeis([]); setReason(''); setNote(''); setRequestId(crypto.randomUUID()); };

  const save = async () => {
    if (!ready || busy || !item || !reason) return;
    setBusy(true);
    setError('');
    try {
      const signed = direction === 'remove' ? -count : count;
      await counterApi.adjustStock({
        requestId, sku: item.sku, quantity: signed, reason, ...(note.trim() ? { note: note.trim() } : {}),
        ...(tracked && direction === 'remove' ? { removeImeis: imeis } : {}),
        ...(tracked && direction === 'add' ? { restoreImeis: imeis } : {}),
      });
      setMessage(`Corrected ${item.name}: ${signed > 0 ? '+' : ''}${signed}.`);
      reset();
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stock-panel" aria-label="Correct stock">
      <h2>Correct stock</h2>
      {!item ? <ProductSearch catalog={catalog} label="Find product to correct" onPick={picked => { setItem(picked); setError(''); }} /> : (
        <>
          <p><strong>{item.name}</strong> · {item.stock} in stock <button type="button" className="link-button" onClick={reset}>Change</button></p>
          <div className="method-buttons two">
            <button type="button" aria-pressed={direction === 'remove'} onClick={() => setDirection('remove')}>Remove units</button>
            <button type="button" aria-pressed={direction === 'add'} onClick={() => setDirection('add')}>{tracked ? 'Put back removed phones' : 'Add units'}</button>
          </div>
          {tracked ? (
            <label className="field">IMEI of each phone (type or scan, then Enter)
              <input inputMode="numeric" maxLength={15} data-scan-input onKeyDown={e => {
                const value = e.currentTarget.value.trim();
                if (e.key !== 'Enter' || !value) return;
                e.preventDefault();
                if (!looksLikeImei(value)) setError(`${value} is not a valid IMEI`);
                else if (!imeis.includes(value)) setImeis(current => [...current, value]);
                e.currentTarget.value = '';
              }} />
              {imeis.map(code => <code key={code}>{code} <button type="button" className="link-button" onClick={() => setImeis(current => current.filter(other => other !== code))}>×</button></code>)}
            </label>
          ) : <label className="field">How many units<input inputMode="numeric" value={quantity} onChange={e => setQuantity(e.target.value)} /></label>}
          <label className="field">Reason
            <select value={reason} onChange={e => setReason(e.target.value as StockAdjustment['reason'])}>
              <option value="">Choose a reason</option>
              {REASONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="field">Note{reason === 'other' ? '' : ' (optional)'}<input value={note} maxLength={200} onChange={e => setNote(e.target.value)} /></label>
          <p className="hint">Corrections change the quantity at the current average cost. A wrong purchase price cannot be fixed here yet.</p>
          <button type="button" className="big-button primary" disabled={!ready || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save correction'}</button>
        </>
      )}
      {error && <p className="counter-error" role="alert">{error}</p>}
      {message && <p className="notice" role="status">{message}</p>}
    </section>
  );
}

function EditPanel({ catalog, reload }: { catalog: CatalogItem[]; reload: () => void }) {
  const [item, setItem] = useState<CatalogItem | null>(null);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [gst, setGst] = useState('');
  const [hsn, setHsn] = useState('');
  const [tracked, setTracked] = useState(false);
  const [imeisPerUnit, setImeisPerUnit] = useState<1 | 2 | null>(null);
  const [barcodes, setBarcodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const open = (picked: CatalogItem) => {
    setItem(picked); setRequestId(crypto.randomUUID()); setError(''); setMessage('');
    setName(picked.name); setPrice(String(picked.pricePaise / 100)); setGst(String(picked.gstRateBp / 100)); setHsn(picked.hsnCode);
    setTracked(picked.serialTracked); setImeisPerUnit(picked.imeisPerUnit); setBarcodes(picked.barcodes);
  };
  const pricePaise = parseRupeesToPaise(price);
  const gstRateBp = /^\s*0+(\.0*)?\s*$/.test(gst) ? 0 : parsePercentToBasisPoints(gst);
  const trackingLocked = item !== null && item.stock > 0;
  const ready = item !== null && name.trim() !== '' && pricePaise !== null && gstRateBp !== null && /^\d{4,8}$/.test(hsn) && (!tracked || imeisPerUnit !== null);

  const save = async () => {
    if (!ready || busy || !item) return;
    setBusy(true);
    setError('');
    try {
      await counterApi.editProduct({
        requestId, sku: item.sku, name: name.trim(), pricePaise: pricePaise!, gstRateBp: gstRateBp!, hsnCode: hsn, serialTracked: tracked,
        ...(tracked ? { imeisPerUnit: imeisPerUnit! } : {}), barcodes,
      });
      setMessage(`${name.trim()} saved. Bills already made keep their old details.`);
      setItem(null);
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stock-panel" aria-label="Edit product">
      <h2>Edit product</h2>
      {!item ? <ProductSearch catalog={catalog} label="Find product to edit" onPick={open} /> : (
        <div className="stock-form">
          <p><strong>{item.sku}</strong> · {item.stock} in stock <button type="button" className="link-button" onClick={() => setItem(null)}>Cancel</button></p>
          <label className="field">Product name<input value={name} maxLength={80} onChange={e => setName(e.target.value)} /></label>
          <div className="form-row">
            <label className="field">Selling price before GST ₹<input inputMode="decimal" value={price} aria-invalid={pricePaise === null} onChange={e => setPrice(e.target.value)} /></label>
            <label className="field">GST %<input inputMode="decimal" value={gst} aria-invalid={gstRateBp === null} onChange={e => setGst(e.target.value)} /></label>
            <label className="field">HSN code<input inputMode="numeric" maxLength={8} value={hsn} onChange={e => setHsn(e.target.value.replace(/\D/g, ''))} /></label>
          </div>
          <div className="field">Box barcodes
            {barcodes.map(code => <span className="imei-chip" key={code}>{code}<button type="button" className="link-button" aria-label={`Remove barcode ${code}`} onClick={() => setBarcodes(current => current.filter(other => other !== code))}>×</button></span>)}
            <input placeholder="Scan or type a barcode, then Enter" aria-label="Add barcode" onKeyDown={e => {
              const value = e.currentTarget.value;
              if (e.key !== 'Enter' || !value.trim()) return;
              e.preventDefault();
              const check = validateBarcode(value);
              if ('error' in check) setError(check.error);
              else if (!barcodes.includes(check.code)) setBarcodes(current => [...current, check.code]);
              e.currentTarget.value = '';
            }} />
          </div>
          <label className="check"><input type="checkbox" checked={tracked} disabled={trackingLocked} onChange={e => setTracked(e.target.checked)} />
            Track each unit by IMEI (phones){trackingLocked ? ' – can only be changed when stock is 0' : ''}</label>
          {tracked && (
            <div className="method-buttons two" role="group" aria-label="IMEIs per phone">
              <button type="button" aria-pressed={imeisPerUnit === 1} disabled={trackingLocked} onClick={() => setImeisPerUnit(1)}>1 IMEI per phone</button>
              <button type="button" aria-pressed={imeisPerUnit === 2} disabled={trackingLocked} onClick={() => setImeisPerUnit(2)}>2 IMEIs per phone (dual SIM)</button>
            </div>
          )}
          <p className="hint">A new price applies to new bills only. Open bills show the new price before they can be completed.</p>
          <button type="button" className="big-button primary" disabled={!ready || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      )}
      {error && <p className="counter-error" role="alert">{error}</p>}
      {message && <p className="notice" role="status">{message}</p>}
    </section>
  );
}

interface ScanResult { raw: string; endKey: 'Enter' | 'Tab' | 'none'; averageGapMs: number; verdict: string; advice: string[] }

/** Owner checks any scanner: what it sends, how fast, how it ends, and what the counter makes of it. */
function ScannerTest({ catalog, onClose }: { catalog: CatalogItem[]; onClose: () => void }) {
  const [results, setResults] = useState<ScanResult[]>([]);
  useEffect(() => {
    let keys: { key: string; time: number }[] = [];
    let idle = 0;
    const finish = (endKey: ScanResult['endKey']) => {
      window.clearTimeout(idle);
      if (keys.length === 0) return;
      const raw = keys.map(entry => entry.key).join('');
      const gaps = keys.slice(1).map((entry, index) => entry.time - keys[index]!.time);
      const averageGapMs = gaps.length ? Math.round(gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length) : 0;
      keys = [];
      const code = normalizeCode(raw);
      const product = code ? findByCode(catalog, code) : undefined;
      const verdict = !code ? 'Not readable as a code'
        : looksLikeImei(code) ? `Phone IMEI ${code}`
          : product ? `Product: ${product.name}${code !== raw ? ` (read ${code} from a 2D code)` : ''}`
            : isBoxBarcode(code) ? `Product barcode ${code} – not in your products yet` : `Code ${code} – not a product barcode`;
      const advice: string[] = [];
      if (endKey !== 'Enter') advice.push('Set the scanner to send Enter (CR) after each scan – it is one setting in every scanner manual.');
      if (raw !== raw.toUpperCase() && /[a-z]/.test(raw) && /^\d+$/.test(code)) advice.push('Unexpected letters: set the scanner keyboard language to US English.');
      if (averageGapMs > 50) advice.push(`Slower scanner (${averageGapMs} ms per character): still works for barcodes and IMEIs.`);
      setResults(current => [{ raw, endKey, averageGapMs, verdict, advice }, ...current].slice(0, 10));
    };
    // Capture phase: while the test is open, every key comes here and nowhere else.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return onClose();
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Enter' || event.key === 'Tab') return finish(event.key);
      if (event.key.length !== 1) return;
      keys.push({ key: event.key, time: event.timeStamp });
      window.clearTimeout(idle);
      idle = window.setTimeout(() => finish('none'), 800);
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.clearTimeout(idle); };
  }, [catalog, onClose]);
  return (
    <section className="stock-panel scanner-test" aria-label="Test scanner">
      <h2>Test scanner</h2>
      <p>Scan any barcode, a phone box's IMEI or a QR code now. Nothing is saved. Press Esc or Close when done.</p>
      {results.length === 0 && <p className="hint">Waiting for a scan…</p>}
      {results.map((result, index) => (
        <div className={result.advice.length ? 'counter-error' : 'notice'} key={index} data-testid="scan-result">
          <strong>{result.verdict}</strong>
          <div className="hint">Sent: <code>{result.raw}</code> · ends with {result.endKey} · {result.averageGapMs} ms per character</div>
          {result.advice.map(line => <div key={line}>{line}</div>)}
        </div>
      ))}
      <button type="button" className="big-button" onClick={onClose}>Close</button>
    </section>
  );
}

function ValuePanel({ version }: { version: number }) {
  const [report, setReport] = useState<Awaited<ReturnType<typeof counterApi.stockValue>> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    counterApi.stockValue().then(setReport, (e: Error) => setError(e.message));
  }, [version]);
  return (
    <section className="stock-panel" aria-label="Stock value">
      <h2>Stock value <small className="hint">(weighted average cost, before GST)</small></h2>
      {error && <p className="counter-error" role="alert">{error}</p>}
      {report && (
        <>
          <p className="value-total">Total: <strong data-testid="stock-value-total">{formatPaise(report.totalPaise)}</strong></p>
          {report.missingCost > 0 && <p className="counter-error">{report.missingCost} product(s) have no purchase cost recorded and are not counted.</p>}
          <table className="value-table">
            <thead><tr><th>Product</th><th>Qty</th><th>Avg cost</th><th>Value</th></tr></thead>
            <tbody>
              {report.items.map(item => (
                <tr key={item.sku}>
                  <td>{item.name}</td><td className="num">{item.quantity}</td>
                  <td className="num">{item.valuePaise === null ? '—' : formatPaise(Math.round(item.valuePaise / item.quantity))}</td>
                  <td className="num">{item.valuePaise === null ? 'No cost' : formatPaise(item.valuePaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

/** Owner: receive stock, add products, see stock value. Owner and manager: correct stock. */
export function StockScreen({ caps }: { caps: Capabilities }) {
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [version, setVersion] = useState(0);
  const [formKey, setFormKey] = useState(0);
  const [prefill, setPrefill] = useState('');
  const [message, setMessage] = useState('');
  const formRef = useRef<HTMLElement>(null);
  const [testing, setTesting] = useState(false);
  const closeTest = useCallback(() => setTesting(false), []);

  const reload = () => {
    setVersion(current => current + 1);
    void counterApi.catalog().then(setCatalog);
  };
  useEffect(reload, []);

  if (testing) return <main className="stock-screen"><ScannerTest catalog={catalog} onClose={closeTest} /></main>;
  return (
    <main className="stock-screen">
      {caps.canManageStock && <button type="button" className="big-button scanner-button" onClick={() => setTesting(true)}>Test scanner</button>}
      <div className="stock-column">
        {caps.canManageStock && <ReceivePanel catalog={catalog} reload={reload} onUnknownBarcode={code => {
          // Unknown box: start the Add product form with this barcode filled in.
          setPrefill(code); setFormKey(key => key + 1);
          setMessage(`Barcode ${code} is new. Fill in the product; it is ready with this barcode.`);
          formRef.current?.scrollIntoView();
        }} />}
        {caps.canAdjust && <CorrectPanel catalog={catalog} reload={reload} />}
      </div>
      <div className="stock-column">
        {caps.canManageStock && (
          <section className="stock-panel" ref={formRef}>
            {message && <p className="notice" role="status">{message}</p>}
            <ProductForm key={formKey} initialBarcode={prefill} onSaved={sku => {
              setPrefill(''); setMessage(`Product ${sku} added.`); setFormKey(key => key + 1); reload();
            }} />
          </section>
        )}
        {caps.canManageStock && <EditPanel catalog={catalog} reload={reload} />}
        {caps.canSeeValue && <ValuePanel version={version} />}
      </div>
    </main>
  );
}
