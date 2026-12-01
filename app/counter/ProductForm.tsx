import { useRef, useState } from 'react';
import { validateBarcode } from '../../src/domain/barcode.js';
import { parsePercentToBasisPoints } from '../../src/domain/discount.js';
import { parseRupeesToPaise } from '../../src/domain/money.js';
import { useBarcodeScanner } from '../useBarcodeScanner.js';
import { counterApi } from './api.js';

const gstBasisPoints = (text: string): number | null => (/^\s*0+(\.0*)?\s*%?\s*$/.test(text) ? 0 : parsePercentToBasisPoints(text));

/** Owner adds a product. The barcode is optional: products without one are found by name. */
export function ProductForm({ initialBarcode = '', allowOpeningStock, onSaved, onCancel }: { initialBarcode?: string; allowOpeningStock: boolean; onSaved: (sku: string) => void; onCancel?: () => void }) {
  // One request ID per form, reused on retry, so a double click cannot create the product twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [gst, setGst] = useState('');
  const [hsn, setHsn] = useState('');
  const [barcode, setBarcode] = useState(initialBarcode);
  const [quantity, setQuantity] = useState('');
  const [cost, setCost] = useState('');
  const [tracked, setTracked] = useState(false);
  const [imeisPerUnit, setImeisPerUnit] = useState<1 | 2 | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  // A scan into a money or quantity box clears it and fills the barcode field instead.
  useBarcodeScanner((code, field) => {
    if (!field || !formRef.current?.contains(field)) return;
    const capture = field.dataset.scanCapture;
    if (capture === 'product:price') setPrice('');
    else if (capture === 'product:cost') setCost('');
    else if (capture === 'product:qty') setQuantity('');
    setBarcode(code);
  }, true);

  const pricePaise = parseRupeesToPaise(price);
  const gstRateBp = gstBasisPoints(gst);
  const openingQuantity = !allowOpeningStock || quantity.trim() === '' ? 0 : /^\d{1,5}$/.test(quantity.trim()) ? Number(quantity) : null;
  const barcodeCheck = barcode.trim() ? validateBarcode(barcode) : null;
  const barcodeError = barcodeCheck && 'error' in barcodeCheck ? barcodeCheck.error : '';
  const costPaise = /^\s*0+(\.0*)?\s*$/.test(cost) ? 0 : parseRupeesToPaise(cost);
  const needsCost = !tracked && (openingQuantity ?? 0) > 0;
  const ready = name.trim() !== '' && pricePaise !== null && gstRateBp !== null && /^\d{4,8}$/.test(hsn) && openingQuantity !== null && !barcodeError
    && (!needsCost || costPaise !== null) && (!tracked || imeisPerUnit !== null);

  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const { sku } = await counterApi.addProduct({
        requestId, name: name.trim(), pricePaise: pricePaise!, gstRateBp: gstRateBp!, hsnCode: hsn, openingQuantity: tracked ? 0 : openingQuantity!,
        ...(needsCost ? { costPaise: costPaise! } : {}), ...(tracked ? { serialTracked: true, imeisPerUnit: imeisPerUnit! } : {}),
        ...(barcodeCheck && 'code' in barcodeCheck ? { barcode: barcodeCheck.code } : {}),
      });
      onSaved(sku);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    // Enter (which every scanner sends) never saves; only the Save button does.
    <form ref={formRef} className="stock-form" aria-label="Add product" data-product-form onSubmit={event => event.preventDefault()}>
      <h2>Add product</h2>
      <label className="field">Product name<input value={name} maxLength={80} onChange={e => setName(e.target.value)} autoFocus /></label>
      <div className="form-row">
        <label className="field">Selling price before GST ₹<input inputMode="decimal" value={price} data-scan-capture="product:price" aria-invalid={price !== '' && pricePaise === null} onChange={e => setPrice(e.target.value)} /></label>
        <label className="field">GST %<input inputMode="decimal" value={gst} placeholder="e.g. 18" aria-invalid={gst !== '' && gstRateBp === null} onChange={e => setGst(e.target.value)} /></label>
        <label className="field">HSN code<input inputMode="numeric" maxLength={8} value={hsn} aria-invalid={hsn !== '' && !/^\d{4,8}$/.test(hsn)} onChange={e => setHsn(e.target.value.replace(/\D/g, ''))} /></label>
      </div>
      <div className="form-row">
        <label className="field">Box barcode (optional – scan it)
          {/* The scanner ends with Enter; keep it from submitting the form. */}
          <input value={barcode} maxLength={32} aria-invalid={barcodeError !== ''} onChange={e => setBarcode(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
        </label>
        {!tracked && allowOpeningStock && <label className="field">Opening stock<input inputMode="numeric" value={quantity} data-scan-capture="product:qty" placeholder="0" aria-invalid={openingQuantity === null} onChange={e => setQuantity(e.target.value)} /></label>}
        {needsCost && <label className="field">Purchase cost before GST ₹<input inputMode="decimal" value={cost} data-scan-capture="product:cost" aria-invalid={cost !== '' && costPaise === null} onChange={e => setCost(e.target.value)} /></label>}
      </div>
      <label className="check"><input type="checkbox" checked={tracked} onChange={e => setTracked(e.target.checked)} />
        Track each unit by IMEI (phones). Stock is then added through Receive stock by scanning IMEIs.</label>
      {tracked && (
        <div className="method-buttons two" role="group" aria-label="IMEIs per phone">
          <button type="button" aria-pressed={imeisPerUnit === 1} onClick={() => setImeisPerUnit(1)}>1 IMEI per phone</button>
          <button type="button" aria-pressed={imeisPerUnit === 2} onClick={() => setImeisPerUnit(2)}>2 IMEIs per phone (dual SIM)</button>
        </div>
      )}
      {barcodeError && <p className="counter-error" role="alert">{barcodeError}</p>}
      {error && <p className="counter-error" role="alert">{error}</p>}
      <div className="form-actions">
        {onCancel && <button type="button" className="big-button" onClick={onCancel}>Cancel</button>}
        <button type="button" className="big-button primary" disabled={!ready || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save product'}</button>
      </div>
    </form>
  );
}
