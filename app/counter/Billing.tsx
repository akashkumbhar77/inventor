import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findByCode, isBoxBarcode, looksLikeImei, normalizeCode, validateBarcode } from '../../src/domain/barcode.js';
import { gstLine } from '../../src/domain/gst.js';
import { formatPaise, parseRupeesToPaise } from '../../src/domain/money.js';
import { counterApi, type CatalogItem, type InvoiceView, type RecentBill, type ShopProfile } from './api.js';
import { useBarcodeScanner } from '../useBarcodeScanner.js';
import { InvoiceSheet } from './Invoice.js';
import { ProductForm } from './ProductForm.js';

type Method = 'cash' | 'upi' | 'card';
interface CartLine {
  item: CatalogItem;
  quantity: number;
  discountText: string;
  /** Phones: the scanned IMEI of each unit; the quantity is their count. */
  imeis: string[];
}

/** Empty means no discount; otherwise a rupee amount. Returns null when the text is not a valid amount. */
const discountPaise = (text: string): number | null => (/^\s*(0+(\.0*)?)?\s*$/.test(text) ? 0 : parseRupeesToPaise(text));

/** Tiles mark the last few units so the cashier can warn the customer (a display hint, not a reorder level). */
const LOW_STOCK = 3;

export function Billing({ shop, canManageStock, canReceiveSpot, discountLimitBasisPoints, active, emailEnabled }: { shop: ShopProfile; canManageStock: boolean; canReceiveSpot: boolean; discountLimitBasisPoints: number; active: boolean; emailEnabled: boolean }) {
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [mobile, setMobile] = useState('');
  const [consent, setConsent] = useState(false);
  const [method, setMethod] = useState<Method | null>(null);
  const [discountOpen, setDiscountOpen] = useState<ReadonlySet<string>>(new Set());
  const [cashText, setCashText] = useState('');
  // One checkout ID per bill, reused on every retry, so a repeated click or retry can never bill twice.
  const [checkoutId, setCheckoutId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [invoice, setInvoice] = useState<InvoiceView | null>(null);
  const [notice, setNotice] = useState('');
  const [alreadySaved, setAlreadySaved] = useState(false);
  const [recent, setRecent] = useState<RecentBill[] | null>(null);
  const [reopened, setReopened] = useState(false);
  const [sendMobile, setSendMobile] = useState('');
  const [sendEmail, setSendEmail] = useState('');
  const [emailing, setEmailing] = useState(false);
  const [scanNote, setScanNote] = useState('');
  const [unknownCode, setUnknownCode] = useState<string | null>(null);
  const [addingCode, setAddingCode] = useState<string | null>(null);
  const [linkSearch, setLinkSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  const showRecent = () => counterApi.recentBills().then(setRecent, (e: Error) => setError(e.message));
  const openBill = (saleId: string) => counterApi.invoice(saleId).then(bill => {
    setInvoice(bill); setReopened(true); setSendMobile(''); setSendEmail(''); setNotice('');
  }, (e: Error) => setError(e.message));

  const loadCatalog = () => counterApi.catalog().then(setCatalog, (e: Error) => setError(e.message));
  // Reload when the screen comes back from Stock (or a sale was refused for a changed price), so new products, prices
  // and stock levels show, and refresh any bill in progress so it is completed at the price the screen shows.
  const refreshBill = useCallback(() => {
    counterApi.catalog().then(fresh => {
      setCatalog(fresh);
      setCart(current => {
        let changed = false;
        const next = current.flatMap(line => {
          const item = fresh.find(entry => entry.sku === line.item.sku);
          if (!item) { changed = true; return []; }
          if (item.priceVersion !== line.item.priceVersion || item.name !== line.item.name) changed = true;
          return [{ ...line, item }];
        });
        if (changed) setScanNote('Prices or product details changed. Check the bill before completing.');
        return next;
      });
    }, (e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    if (active) refreshBill();
  }, [active, refreshBill]);

  const results = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (query ? catalog.filter(item => item.name.toLowerCase().includes(query) || item.sku.toLowerCase().includes(query)) : catalog).slice(0, 50);
  }, [catalog, search]);

  const preview = cart.map(line => {
    if (line.item.serialTracked && line.imeis.length === 0) return { line, tax: null, needsImei: true };
    const discount = discountPaise(line.discountText);
    const grossPaise = line.item.pricePaise * line.quantity;
    if (!Number.isSafeInteger(grossPaise) || discount === null || discount > grossPaise
      || discount > Number(BigInt(grossPaise) * BigInt(discountLimitBasisPoints) / 10_000n)) return { line, tax: null, needsImei: false };
    return { line, needsImei: false, tax: gstLine({ ratePaise: line.item.pricePaise, quantity: line.quantity, discountPaise: discount, gstRateBp: line.item.gstRateBp }) };
  });
  const invalidDiscount = preview.some(entry => entry.tax === null);
  const total = (key: 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'amountPaise') => preview.reduce((sum, entry) => sum + (entry.tax?.[key] ?? 0), 0);
  const netPaise = total('amountPaise');
  const cashPaise = parseRupeesToPaise(cashText);
  const mobileValid = mobile === '' || /^[6-9]\d{9}$/.test(mobile);
  const ready = cart.length > 0 && !invalidDiscount && mobileValid && (!consent || mobile !== '') && method !== null
    && (method !== 'cash' || (cashPaise !== null && cashPaise >= netPaise));

  const add = (item: CatalogItem) => {
    setError('');
    setUnknownCode(null);
    setScanNote('');
    // Return focus to search so the next scan lands there, not in a money field.
    searchRef.current?.focus();
    if (item.serialTracked) {
      // A phone is added by its IMEI; scanning the box only opens the line and asks for the IMEI.
      if (item.stock === 0) return setScanNote(`${item.name}: no phones in stock.`);
      setScanNote(`Scan the IMEI of the ${item.name} being sold.`);
      if (!cart.some(line => line.item.sku === item.sku)) setCart(current => [...current, { item, quantity: 0, discountText: '', imeis: [] }]);
      return;
    }
    if ((cart.find(line => line.item.sku === item.sku)?.quantity ?? 0) >= item.stock) {
      setScanNote(`${item.name}: no more in stock.`);
      return;
    }
    setCart(current => {
      const existing = current.find(line => line.item.sku === item.sku);
      if (!existing) return [...current, { item, quantity: 1, discountText: '', imeis: [] }];
      return current.map(line => (line === existing ? { ...line, quantity: Math.min(line.quantity + 1, item.stock) } : line));
    });
  };
  /** Adds the exact phone with this IMEI (either IMEI of a dual-SIM phone). */
  const addPhone = async (code: string) => {
    setUnknownCode(null);
    searchRef.current?.focus();
    if (cart.some(line => line.imeis.includes(code))) return setScanNote(`IMEI ${code} is already on this bill.`);
    try {
      const phone = await counterApi.findPhone(code);
      const item = phone && catalog.find(entry => entry.sku === phone.sku);
      if (!phone || !item) return setScanNote(`IMEI ${code} is not in stock. Receive the phone first.`);
      if (!phone.atThisBranch) return setScanNote(`IMEI ${code} belongs to another branch.`);
      if (phone.status !== 'in_stock') return setScanNote(`IMEI ${code} is ${phone.status === 'sold' ? 'already sold' : 'removed from stock'}.`);
      // Dual-SIM: the other IMEI of a phone already on the bill is the same phone.
      if (cart.some(line => line.imeis.some(value => value === phone.imei || value === phone.imei2))) return setScanNote('This phone is already on the bill.');
      setScanNote('');
      setCart(current => current.some(line => line.item.sku === item.sku)
        ? current.map(line => (line.item.sku === item.sku ? { ...line, imeis: [...line.imeis, code], quantity: line.imeis.length + 1 } : line))
        : [...current, { item, quantity: 1, discountText: '', imeis: [code] }]);
    } catch (e) {
      setScanNote((e as Error).message);
    }
  };
  /** A scan or typed code: known codes go to the bill; unknown valid barcodes can be added or linked by the owner. */
  const handleCode = (code: string, field?: HTMLElement) => {
    // A scan that landed in a typed field must not leave barcode digits there (e.g. as a customer's mobile).
    const capture = field?.dataset.scanCapture;
    if (capture === 'cash') setCashText('');
    else if (capture === 'name') setCustomerName('');
    else if (capture === 'mobile') setMobile('');
    else if (capture?.startsWith('discount:')) update(capture.slice('discount:'.length), { discountText: '' });
    setSearch('');
    if (looksLikeImei(normalizeCode(code))) return void addPhone(normalizeCode(code));
    const item = findByCode(catalog, code);
    if (item) return add(item);
    const normal = normalizeCode(code);
    const check = validateBarcode(code);
    // Only a real box barcode can be added or linked; typed words, serials and misreads never become barcodes.
    setUnknownCode(isBoxBarcode(normal) ? normal : null);
    setScanNote(isBoxBarcode(normal) ? '' : 'error' in check ? check.error : `No product matches "${code}".`);
  };
  useBarcodeScanner((code, field) => {
    if (!invoice) return handleCode(code, field);
    if (field?.dataset.scanCapture === 'send-mobile') setSendMobile('');
    if (field?.dataset.scanCapture === 'send-email') setSendEmail('');
  }, active && addingCode === null);

  const afterCatalogChange = async (sku: string) => {
    const fresh = await counterApi.catalog();
    setCatalog(fresh);
    setUnknownCode(null);
    setAddingCode(null);
    const item = fresh.find(entry => entry.sku === sku);
    if (item && item.stock > 0) add(item);
    else if (item) setScanNote(`${item.name} saved. It has no stock yet: receive stock before selling it.`);
  };
  const linkTo = (item: CatalogItem) => {
    if (!unknownCode) return;
    counterApi.linkBarcode(item.sku, unknownCode).then(() => afterCatalogChange(item.sku), (e: Error) => setScanNote(e.message));
  };

  const update = (sku: string, change: Partial<CartLine>) =>
    setCart(current => current.flatMap(line => (line.item.sku !== sku ? [line] : (change.quantity ?? line.quantity) <= 0 ? [] : [{ ...line, ...change }])));

  const complete = async () => {
    if (!ready || busy || method === null) return;
    setBusy(true);
    setError('');
    try {
      const result = await counterApi.completeSale({
        checkoutId,
        lines: preview.map(({ line }) => ({
          sku: line.item.sku, quantity: line.quantity, priceVersion: line.item.priceVersion, ...(discountPaise(line.discountText) ? { discountPaise: discountPaise(line.discountText)! } : {}),
          ...(line.item.serialTracked ? { imeis: line.imeis } : {}),
        })),
        payment: method === 'cash' ? { method, tenderedPaise: cashPaise! } : { method },
        ...(customerName.trim() || mobile ? { customer: { ...(customerName.trim() ? { name: customerName.trim() } : {}), ...(mobile ? { mobile, whatsappConsent: consent } : {}) } } : {}),
      });
      setInvoice(await counterApi.invoice(result.saleId));
      setReopened(false);
      setSendMobile(mobile);
      void loadCatalog();
    } catch (e) {
      const message = (e as Error).message;
      // A conflict means this bill was already saved (e.g. the screen missed the confirmation) and the cart changed since.
      if (message.includes('Conflicting checkout ID')) setAlreadySaved(true);
      // A price changed (for example from the owner app) since the item was added: show the new price and let them complete again.
      else if (message.includes('has changed; check the bill')) {
        refreshBill();
        setError(`${message}. The bill now shows the new price; check it and complete the sale again.`);
      } else setError(`${message}. If you are not sure whether the bill was saved, check Recent bills before trying again.`);
    } finally {
      setBusy(false);
    }
  };

  const newBill = () => {
    setCart([]); setDiscountOpen(new Set()); setCustomerName(''); setMobile(''); setConsent(false); setMethod(null); setCashText('');
    setCheckoutId(crypto.randomUUID()); setInvoice(null); setError(''); setNotice(''); setSearch('');
    setAlreadySaved(false); setRecent(null); setReopened(false); setSendMobile(''); setSendEmail(''); setScanNote(''); setUnknownCode(null);
  };

  if (invoice) {
    const sendTo = sendMobile || invoice.customerMobile || '';
    return (
      <main className="invoice-screen">
        <div className="invoice-actions no-print">
          <button type="button" className="big-button" onClick={() => window.print()}>Print</button>
          <label className="field">WhatsApp number
            <input inputMode="numeric" maxLength={10} value={sendMobile} data-scan-capture="send-mobile" placeholder={invoice.customerMobile ?? '10-digit mobile'} onChange={e => setSendMobile(e.target.value.replace(/\D/g, ''))} />
          </label>
          <button type="button" className="big-button whatsapp" disabled={!/^[6-9]\d{9}$/.test(sendTo)}
            onClick={() => counterApi.openWhatsApp(invoice.saleId, sendTo).then(() => setNotice('WhatsApp opened. Press Send there.'), (e: Error) => setNotice(e.message))}>
            Send on WhatsApp
          </button>
          {emailEnabled && <>
            <label className="field">Customer email
              <input type="email" maxLength={254} value={sendEmail} data-scan-capture="send-email" onChange={e => setSendEmail(e.target.value.trim())} />
            </label>
            <button type="button" className="big-button" disabled={emailing || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sendEmail)}
              onClick={() => {
                setEmailing(true); setNotice('Sending email…');
                counterApi.emailBill(invoice.saleId, sendEmail).then(() => setNotice(`Bill emailed to ${sendEmail}.`), (e: Error) => setNotice(e.message)).finally(() => setEmailing(false));
              }}>
              Send by email
            </button>
          </>}
          {reopened
            ? <button type="button" className="big-button primary" onClick={() => { setInvoice(null); setReopened(false); }}>Back to billing</button>
            : <button type="button" className="big-button primary" onClick={newBill}>New bill</button>}
          {notice && <p role="status">{notice}</p>}
        </div>
        <InvoiceSheet invoice={invoice} shop={shop} />
      </main>
    );
  }

  return (
    <main className="billing">
      <section className="billing-products" aria-label="Products">
        <div className="billing-products-head">
          <h2>{recent ? 'Recent bills' : 'Products'}</h2>
          <button type="button" className="link-button" onClick={() => (recent ? setRecent(null) : void showRecent())}>
            {recent ? 'Back to products' : 'Recent bills'}
          </button>
        </div>
        {recent ? (
          <ul className="product-list" aria-label="Recent bills">
            {recent.map(bill => (
              <li key={bill.saleId}>
                <button type="button" onClick={() => void openBill(bill.saleId)}>
                  <span className="product-name">{bill.invoiceNumber} · {formatPaise(bill.totalPaise)}</span>
                  <span className="product-meta">{new Date(bill.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}{bill.customerName && ` · ${bill.customerName}`}</span>
                </button>
              </li>
            ))}
            {recent.length === 0 && <li className="empty">No bills yet.</li>}
          </ul>
        ) : <>
        <input ref={searchRef} className="billing-search" type="search" autoFocus placeholder="Scan barcode or search product" aria-label="Search products"
          value={search} onChange={e => setSearch(e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter' || !search.trim()) return;
            e.preventDefault();
            const single = results.length === 1 && !findByCode(catalog, search) ? results[0] : undefined;
            if (single) add(single);
            else handleCode(search.trim());
            setSearch('');
          }} />
        {scanNote && <p className="counter-error" role="alert">{scanNote}</p>}
        {unknownCode && addingCode === null && (
          <div className="unknown-code" role="alert">
            <p><strong>Barcode {unknownCode}</strong> is not linked to any product.</p>
            {canManageStock ? (
              <>
                <button type="button" className="big-button primary" onClick={() => setAddingCode(unknownCode)}>Add as new product</button>
                <label className="field">Or link it to an existing product
                  <input value={linkSearch} placeholder="Search product" onChange={e => setLinkSearch(e.target.value)} />
                </label>
                <ul className="product-list">
                  {catalog.filter(item => linkSearch.trim() && item.name.toLowerCase().includes(linkSearch.trim().toLowerCase())).slice(0, 6).map(item => (
                    <li key={item.sku}><button type="button" onClick={() => linkTo(item)}>Link to {item.name}</button></li>
                  ))}
                </ul>
              </>
            ) : <p>Ask the owner to add this product, then scan again.</p>}
            <button type="button" className="link-button" onClick={() => setUnknownCode(null)}>Dismiss</button>
          </div>
        )}
        {addingCode !== null && (
          <ProductForm initialBarcode={addingCode} allowOpeningStock={canReceiveSpot} onSaved={sku => void afterCatalogChange(sku)} onCancel={() => setAddingCode(null)} />
        )}
        <ul className="product-list">
          {results.map(item => (
            <li key={item.sku}>
              <button type="button" onClick={() => add(item)} disabled={item.stock <= (cart.find(line => line.item.sku === item.sku)?.quantity ?? 0)} aria-label={`Add ${item.name}`}>
                <span className="product-name">{item.name}</span>
                <span className="product-price">{formatPaise(gstLine({ ratePaise: item.pricePaise, quantity: 1, discountPaise: 0, gstRateBp: item.gstRateBp }).amountPaise)}</span>
                <span className={`product-stock${item.stock <= LOW_STOCK ? ' low' : ''}`}>{item.stock <= 0 ? 'Out of stock' : `${item.stock} in stock`}</span>
              </button>
            </li>
          ))}
          {results.length === 0 && <li className="empty">No products found.</li>}
        </ul>
        </>}
      </section>

      <section className="billing-cart" aria-label="Current bill">
        <h2>Current bill</h2>
        {cart.length === 0 && (
          <div className="bill-empty">
            <p><strong>Scan a product to start the bill.</strong></p>
            <p>Or search on the left and tap the product. Prices shown include GST.</p>
          </div>
        )}
        {preview.map(({ line, tax, needsImei }) => (
          <div className="cart-row" key={line.item.sku}>
            <div className="cart-name">{line.item.name}<small>{formatPaise(line.item.pricePaise)} each + {line.item.gstRateBp / 100}% GST</small></div>
            {line.item.serialTracked ? (
              <div className="imeis" aria-label={`IMEIs of ${line.item.name}`}>
                {line.imeis.map(code => (
                  <span className="imei-chip" key={code}>{code}
                    <button type="button" className="link-button" aria-label={`Remove IMEI ${code}`} onClick={() => setCart(current => current.flatMap(other => {
                      if (other !== line) return [other];
                      const imeis = other.imeis.filter(value => value !== code);
                      return imeis.length === 0 ? [] : [{ ...other, imeis, quantity: imeis.length }];
                    }))}>×</button>
                  </span>
                ))}
                {line.imeis.length === 0 && <span className="hint">Scan IMEI <button type="button" className="link-button" onClick={() => setCart(current => current.filter(other => other !== line))}>Remove</button></span>}
              </div>
            ) : (
            <div className="qty">
              <button type="button" aria-label={`One less ${line.item.name}`} onClick={() => update(line.item.sku, { quantity: line.quantity - 1 })}>−</button>
              <span aria-label="Quantity">{line.quantity}</span>
              <button type="button" aria-label={`One more ${line.item.name}`} disabled={line.quantity >= line.item.stock} onClick={() => update(line.item.sku, { quantity: line.quantity + 1 })}>+</button>
            </div>
            )}
            {discountLimitBasisPoints > 0 && !discountOpen.has(line.item.sku) && !line.discountText && (
              <button type="button" className="link-button discount-toggle" onClick={() => setDiscountOpen(open => new Set(open).add(line.item.sku))}>Discount</button>
            )}
            {discountLimitBasisPoints > 0 && (discountOpen.has(line.item.sku) || line.discountText) && <label className="discount">Disc. ₹
              <input inputMode="decimal" value={line.discountText} aria-invalid={tax === null} aria-label={`Discount on ${line.item.name}`} data-scan-capture={`discount:${line.item.sku}`}
                autoFocus={!line.discountText} onChange={e => update(line.item.sku, { discountText: e.target.value })} />
            </label>}
            <strong className="cart-amount">{tax ? formatPaise(tax.amountPaise) : needsImei ? 'Scan IMEI' : 'Check discount'}</strong>
          </div>
        ))}

        {cart.length > 0 && <>
        <fieldset className="customer">
          <legend>Customer (optional)</legend>
          <label className="field">Name<input value={customerName} maxLength={80} data-scan-capture="name" onChange={e => setCustomerName(e.target.value)} /></label>
          <label className="field">Mobile (WhatsApp)
            <input inputMode="numeric" maxLength={10} value={mobile} aria-invalid={!mobileValid} data-scan-capture="mobile" onChange={e => setMobile(e.target.value.replace(/\D/g, ''))} />
          </label>
          <label className="check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
            Customer agreed to save this number for WhatsApp bills</label>
        </fieldset>

        <fieldset className="payment">
          <legend>Payment</legend>
          <div className="method-buttons">
            {(['cash', 'upi', 'card'] as const).map(option => (
              <button key={option} type="button" aria-pressed={method === option} onClick={() => setMethod(option)}>{option === 'upi' ? 'UPI' : option[0]!.toUpperCase() + option.slice(1)}</button>
            ))}
          </div>
          {method === 'cash' && (
            <label className="field">Cash received ₹
              <input inputMode="decimal" value={cashText} data-scan-capture="cash" onChange={e => setCashText(e.target.value)} />
              {cashPaise !== null && cashPaise >= netPaise && <span className="change">Change: {formatPaise(cashPaise - netPaise)}</span>}
            </label>
          )}
          {method && method !== 'cash' && <p className="hint">Confirm the {method.toUpperCase()} payment has arrived before completing.</p>}
        </fieldset>

        </>}

        {error && <p className="counter-error" role="alert">{error}</p>}
        {alreadySaved && (
          <div className="counter-error" role="alert">
            This bill was already saved. Open it from Recent bills.
            <button type="button" className="big-button" onClick={newBill}>Start new bill</button>
          </div>
        )}
        <div className="checkout-bar">
          <div className="checkout-total">
            <span>To pay</span>
            <strong data-testid="net-amount">{formatPaise(netPaise)}</strong>
            <small>Taxable {formatPaise(total('taxablePaise'))} + CGST {formatPaise(total('cgstPaise'))} + SGST {formatPaise(total('sgstPaise'))}</small>
          </div>
          <button type="button" className="big-button primary complete" disabled={!ready || busy} onClick={() => void complete()}>
            {busy ? 'Saving…' : cart.length === 0 ? 'Add a product first' : !method ? 'Choose payment, then complete sale' : 'Complete sale'}
          </button>
        </div>
      </section>
    </main>
  );
}
