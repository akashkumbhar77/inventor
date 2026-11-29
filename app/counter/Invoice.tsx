import { formatInvoiceAmount } from '../../src/domain/amount-words.js';
import type { InvoiceView, ShopProfile } from './api.js';

const amount = formatInvoiceAmount;
const percent = (bp: number) => `${bp / 100}%`;

/** Printable bill laid out like the shop's paper bill. Test bills are never headed "Tax Invoice". */
export function InvoiceSheet({ invoice, shop }: { invoice: InvoiceView; shop: ShopProfile }) {
  const date = new Date(invoice.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <article className="invoice-sheet" aria-label={`Bill ${invoice.invoiceNumber}`}>
      {invoice.testBill && <p className="test-stamp">TEST BILL – NOT VALID</p>}
      <header className="invoice-head">
        <div>
          <h2>{shop.name}</h2>
          <p className="invoice-tagline">{shop.tagline}</p>
          <p>{shop.address}</p>
          <p>{shop.proprietor} · M. {shop.phone}</p>
        </div>
        <dl>
          <dt>{invoice.testBill ? 'Bill' : 'Tax Invoice'} No.</dt><dd data-testid="invoice-number">{invoice.invoiceNumber}</dd>
          <dt>Date</dt><dd>{date}</dd>
          <dt>GSTIN</dt><dd>{shop.gstin}</dd>
        </dl>
      </header>
      <p className="invoice-customer">M/s. {invoice.customerName ?? '—'}{invoice.customerMobile && ` · Mob. ${invoice.customerMobile}`}</p>
      <table className="invoice-table">
        <thead>
          <tr><th>No.</th><th>Description of goods</th><th>HSN</th><th>SP</th><th>Qty</th><th>GST</th><th>Disc. ₹</th><th>Taxable</th><th>CGST</th><th>SGST</th><th>Amount</th></tr>
        </thead>
        <tbody>
          {invoice.lines.map(line => (
            <tr key={line.lineNo}>
              <td>{line.lineNo}</td><td>{line.name}{line.imeis.map(phone => <div key={phone.imei} className="invoice-imei">IMEI {phone.imei}{phone.imei2 && ` / ${phone.imei2}`}</div>)}</td><td>{line.hsnCode}</td><td className="num">{amount(line.pricePaise)}</td>
              <td className="num">{line.quantity}</td><td className="num">{percent(line.gstRateBp)}</td><td className="num">{amount(line.discountPaise)}</td>
              <td className="num">{amount(line.taxablePaise)}</td><td className="num">{amount(line.cgstPaise)}</td><td className="num">{amount(line.sgstPaise)}</td>
              <td className="num">{amount(line.amountPaise)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={6}>Total</td><td className="num">{amount(invoice.totals.discountPaise)}</td><td className="num">{amount(invoice.totals.taxablePaise)}</td>
            <td className="num">{amount(invoice.totals.cgstPaise)}</td><td className="num">{amount(invoice.totals.sgstPaise)}</td><td className="num">{amount(invoice.totals.amountPaise)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="invoice-foot">
        <div>
          <p><strong>Rs. in words:</strong> {invoice.amountInWords}</p>
          <p>Paid by {invoice.payment.method.toUpperCase()}
            {invoice.payment.tenderedPaise !== null && ` · Received ₹${amount(invoice.payment.tenderedPaise)} · Change ₹${amount(invoice.payment.changePaise)}`}</p>
          <ul>{shop.terms.map(term => <li key={term}>{term}</li>)}</ul>
        </div>
        <div className="invoice-net">
          <span>NET AMOUNT</span>
          <strong data-testid="invoice-net">₹{amount(invoice.totals.amountPaise)}</strong>
          <p>For {shop.name}</p>
        </div>
      </div>
      <p className="invoice-sign">Customer's signature</p>
    </article>
  );
}
