import { formatInvoiceAmount } from '../../src/domain/amount-words.js';
import type { InvoiceView, ShopProfile } from './api.js';

const amount = formatInvoiceAmount;
const percent = (bp: number) => `${bp / 100}%`;

/**
 * Printable A5 bill in the shop's own layout (template supplied by the shop, 2026-12-04).
 * SP is the unit selling price before GST and RATE the GST rate. Customer address and battery, charger and accessory
 * numbers are not recorded, so they are left off (decided 2026-12-04). Test bills carry a stamp and are never headed
 * "Tax Invoice"; a live bill is headed "TAX INVOICE" only once tax invoices are switched on.
 */
export function InvoiceSheet({ invoice, shop }: { invoice: InvoiceView; shop: ShopProfile }) {
  const date = new Date(invoice.createdAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' });
  const [left, right] = shop.blessings ?? [];
  return (
    <article className="invoice-sheet" aria-label={`Bill ${invoice.invoiceNumber}`}>
      <div>
        {invoice.testBill && <p className="test-stamp">TEST BILL – NOT VALID</p>}
        <div className="inv-top-meta">
          <span>{left}</span>
          <span>{right}</span>
          <span className="inv-proprietor">{shop.proprietor}<br />M.: {shop.phone}</span>
        </div>
        <div className="inv-brand-row">
          {shop.logoText && <div className="inv-logo-badge">{shop.logoText}</div>}
          <div className="inv-shop-details">
            <h2 className="inv-shop-name">{shop.name}</h2>
            {shop.tagline && <div className="inv-tagline">{shop.tagline}</div>}
          </div>
        </div>
        <div className="inv-address">{shop.address}</div>
        {invoice.title === 'Tax Invoice' && <div className="inv-doc-title">TAX INVOICE</div>}

        <div className="inv-customer-grid">
          <div className="inv-cust-left">
            <div className="inv-field-line"><span className="inv-lbl">M/s.</span><span className="inv-val">{invoice.customerName ?? ''}</span></div>
            <div className="inv-field-line"><span className="inv-lbl">Mob.</span><span className="inv-val">{invoice.customerMobile ?? ''}</span></div>
          </div>
          <div className="inv-cust-right">
            <div><strong>BILL NO. :</strong> <span className="inv-bill-no" data-testid="invoice-number">{invoice.invoiceNumber}</span></div>
            <div><strong>Date :</strong> {date}</div>
          </div>
        </div>
      </div>

      <table className="inv-items">
        <thead>
          <tr>
            <th style={{ width: '4%' }}>No.</th>
            <th style={{ width: '29%' }}>DESCRIPTION OF GOODS</th>
            <th style={{ width: '8%' }}>HSN CODE</th>
            <th style={{ width: '9%' }}>SP</th>
            <th style={{ width: '5%' }}>QTY.</th>
            <th style={{ width: '6%' }}>RATE</th>
            <th style={{ width: '7%' }}>DISC.Rs.</th>
            <th style={{ width: '9%' }}>TAX AMT</th>
            <th style={{ width: '6%' }}>CGST</th>
            <th style={{ width: '6%' }}>SGST</th>
            <th style={{ width: '11%' }}>AMOUNT</th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map(line => (
            <tr key={line.lineNo}>
              <td className="ctr">{line.lineNo}.</td>
              <td>
                <ul className="inv-desc">
                  {line.imeis.length > 0 ? <li><strong>MODEL NO.:</strong> {line.name}</li> : <li>{line.name}</li>}
                  {line.imeis.map(phone => <li key={phone.imei}><strong>IMEI NO.:</strong> {phone.imei}{phone.imei2 && ` / ${phone.imei2}`}</li>)}
                </ul>
              </td>
              <td className="ctr">{line.hsnCode}</td>
              <td className="num">{amount(line.pricePaise)}</td>
              <td className="ctr">{line.quantity}</td>
              <td className="ctr">{percent(line.gstRateBp)}</td>
              <td className="num">{amount(line.discountPaise)}</td>
              <td className="num">{amount(line.taxablePaise)}</td>
              <td className="num">{amount(line.cgstPaise)}</td>
              <td className="num">{amount(line.sgstPaise)}</td>
              <td className="num"><strong>{amount(line.amountPaise)}</strong></td>
            </tr>
          ))}
          {/* Fills the rest of the page so the column lines run down to the footer, as on the paper bill. */}
          <tr className="inv-filler" aria-hidden="true">{Array.from({ length: 11 }, (_, index) => <td key={index} />)}</tr>
        </tbody>
      </table>

      <div>
        <div className="inv-footer-top">
          <div className="inv-terms">
            <div className="inv-gst-no">GST No.: {shop.gstin}</div>
            <ul className="inv-terms-list">{shop.terms.map(term => <li key={term}>{term}</li>)}</ul>
          </div>
          <div className="inv-net">
            <div className="inv-net-label">NET AMOUNT</div>
            <div className="inv-net-value"><strong data-testid="invoice-net">₹{amount(invoice.totals.amountPaise)}</strong></div>
          </div>
        </div>
        <div className="inv-footer-bottom">
          <div className="inv-words-sign">
            {shop.returnPolicy && <div className="inv-no-return">{shop.returnPolicy}</div>}
            <div className="inv-words"><strong>Rs. in Words:</strong> {invoice.amountInWords}</div>
            <div className="inv-sig-row"><span>Thanks !</span><span>Customer&apos;s Signature</span></div>
          </div>
          <div className="inv-auth-sign">
            <div className="inv-for-shop">For {shop.name}</div>
            <div className="inv-signatory">Authorised Signatory</div>
          </div>
        </div>
      </div>
    </article>
  );
}
