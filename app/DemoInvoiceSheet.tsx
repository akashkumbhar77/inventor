import { Printer, X } from "lucide-react";
import { buildDemoInvoice, formatInvoiceAmount } from "../src/demo/invoice.js";
import type { DemoInvoiceView, DemoReferenceBillPage } from "../src/demo/invoice.js";
import type { DemoSale } from "../src/demo/store.js";
import { useLanguage } from "./Language.js";

interface DemoInvoiceSheetProps {
  sale: DemoSale;
  onPrint: () => void;
  onClose: () => void;
}

interface DemoBillPageProps {
  invoice: DemoInvoiceView;
  page: DemoReferenceBillPage;
}

function BillMasthead({ invoice, page }: DemoBillPageProps) {
  const { t } = useLanguage();
  const { metadata } = invoice.referenceBill;
  const firstPageId = page.pageNumber === 1 ? "bill-masthead" : undefined;

  return (
    <header className="bill-masthead" id={firstPageId}>
      <div className="brand-mark" role="img" aria-label="Sairaj demo shop logo">
        <span className="brand-sun" aria-hidden="true">brand</span>
        <span className="brand-letters">SME</span>
        <span className="brand-caption">{t("DEMO SHOP", "नमुना दुकान")}</span>
      </div>
      <div className="seller-heading">
        <div className="seller-kicker">{t("॥ SERVICE • SALES • SUPPORT ॥", "॥ सेवा • विक्री • सहाय्य ॥")}</div>
        <h2 className="seller-name">{metadata.sellerName}</h2>
        <div className="seller-tagline">{metadata.sellerTagline}</div>
        <div className="seller-details">
          {metadata.sellerAddress} · {t("Fictional demo address", "काल्पनिक नमुना पत्ता")}
          <br />
          {t("Phone", "दूरध्वनी")}: {metadata.sellerContact} · {metadata.gstLabel}
        </div>
      </div>
      <div className="bill-number-panel">
        <div className="bill-number">
          <span className="red-label">{t("Bill No.", "बिल क्रमांक")}</span>
          <strong className="bill-value">{metadata.billNo}</strong>
        </div>
        <div className="bill-date">
          <span className="red-label">{t("Date", "दिनांक")}</span>
          <strong className="bill-value">{metadata.dated}</strong>
        </div>
      </div>
    </header>
  );
}

function BillDetails({ invoice }: DemoBillPageProps) {
  const { t } = useLanguage();
  return (
    <section className="top-meta" aria-label={t("Bill details", "बिलाचा तपशील")}>
      <div className="party-fields">
        <div className="field-row">
          <span className="field-label">{t("M/s.", "नाव")}</span>
          <span className="field-value">{invoice.buyerName}</span>
        </div>
        <div className="field-row">
          <span className="field-label">{t("Add.", "पत्ता")}</span>
          <span className="field-value">{t("Fictional address", "काल्पनिक पत्ता")}</span>
        </div>
        <div className="field-row">
          <span className="field-label">{t("Mob.", "मोबाइल")}</span>
          <span className="field-value">{invoice.buyerPhone || t("Not provided", "दिलेला नाही")}</span>
        </div>
      </div>
      <div className="bill-summary">
        <div className="summary-cell">
          <span className="field-label">{t("Payment mode", "देयक पद्धत")}</span>
          <strong>{t(invoice.paymentMode, "देयकाची नोंद नाही")}</strong>
        </div>
        <div className="summary-cell">
          <span className="field-label">{t("Branch", "शाखा")}</span>
          <strong>{invoice.referenceBill.metadata.branch}</strong>
        </div>
      </div>
    </section>
  );
}

function BillItems({ invoice, page }: DemoBillPageProps) {
  const { t } = useLanguage();
  const isFinalPage = page.pageNumber === page.pageCount;
  const tableId = page.pageNumber === 1 ? "bill-items-table" : undefined;

  return (
    <table className="bill-items-table" id={tableId}>
      <colgroup>
        <col /><col /><col /><col /><col /><col /><col /><col /><col />
      </colgroup>
      <thead>
        <tr>
          <th>{t("Sr.", "क्र.")}</th>
          <th className="item-description">{t("Description of goods", "मालाचे वर्णन")}</th>
          <th>HSN</th>
          <th>{t("Qty", "नग")}</th>
          <th>{t("Rate incl. GST", "दर (GST सह)")}</th>
          <th>{t("Disc. incl. GST", "सवलत (GST सह)")}</th>
          <th>{t("Taxable", "करपात्र")}</th>
          <th>GST</th>
          <th>{t("Amount", "रक्कम")}</th>
        </tr>
      </thead>
      <tbody>
        {page.rows.map((row, index) => {
          if (row.kind === "blank") {
            return (
              <tr className="blank-row" aria-hidden="true" key={`blank-${page.pageNumber}-${index}`}>
                <td /><td /><td /><td /><td /><td /><td /><td /><td />
              </tr>
            );
          }

          return (
            <tr key={row.sku}>
              <td className="line-no">{row.slNo}</td>
              <td>
                <div className="product-name">{row.name}</div>
                <div className="product-detail">{row.detail}</div>
              </td>
              <td className="number">{row.hsnSac}</td>
              <td className="number">{row.quantity}</td>
              <td className="number">{formatInvoiceAmount(row.ratePaise)}</td>
              <td className="number">{formatInvoiceAmount(row.discountPaise)}</td>
              <td className="number">{formatInvoiceAmount(row.taxablePaise)}</td>
              <td className="number">{formatInvoiceAmount(row.gstPaise)}</td>
              <td className="number">{formatInvoiceAmount(row.amountPaise)}</td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td />
          <td className="table-total-label">{isFinalPage ? t("TOTAL", "एकूण") : t("CONTINUED", "पुढे चालू")}</td>
          <td />
          <td className="number">{isFinalPage ? `${invoice.referenceBill.totals.totalQuantity} ${t("PCS", "नग")}` : ""}</td>
          <td />
          <td className="number">{isFinalPage ? formatInvoiceAmount(invoice.referenceBill.totals.discountPaise) : ""}</td>
          <td className="number">{isFinalPage ? formatInvoiceAmount(invoice.referenceBill.totals.taxablePaise) : ""}</td>
          <td className="number">{isFinalPage ? formatInvoiceAmount(invoice.referenceBill.totals.gstPaise) : ""}</td>
          <td className="number">{isFinalPage ? formatInvoiceAmount(invoice.referenceBill.totals.amountPaise) : ""}</td>
        </tr>
      </tfoot>
    </table>
  );
}

function BillConditions({ invoice, page }: DemoBillPageProps) {
  const { t } = useLanguage();
  const isFirstPage = page.pageNumber === 1;
  const isFinalPage = page.pageNumber === page.pageCount;
  const amount = isFinalPage ? invoice.referenceBill.totals.totalPaise : null;

  return (
    <section className="lower-grid" id={isFirstPage ? "bill-conditions" : undefined}>
      <div className="conditions">
        <h3 className="conditions-heading">{t("Terms & conditions", "अटी व शर्ती")}</h3>
        <ol className="condition-list">
          <li>{t("Goods once sold will not be taken back or exchanged.", "विकलेला माल परत घेतला किंवा बदलून दिला जाणार नाही.")}</li>
          <li>{t("Service only at authorised service centres.", "सेवा फक्त अधिकृत सेवा केंद्रांवर उपलब्ध आहे.")}</li>
          <li>{t("Warranty is subject to manufacturer terms.", "हमी निर्मात्याच्या अटींनुसार लागू आहे.")}</li>
          <li>{t("Keep this bill safely for service or support requests.", "सेवा किंवा सहाय्यासाठी हे बिल जपून ठेवा.")}</li>
          <li>{t("Complaints and shortages must be reported at the time of sale.", "तक्रारी आणि कमतरता विक्रीच्या वेळी कळवाव्यात.")}</li>
        </ol>
        <div className="service-notes">
          {t("GST No. : FICTIONAL / DEMO", "GST क्रमांक: काल्पनिक / प्रात्यक्षिक")}
          <br />{t("Service & support records only · not a valid GST tax invoice.", "फक्त सेवा व सहाय्याच्या नोंदीसाठी · हे वैध GST करबिल नाही.")}
        </div>
        <div className="demo-stamp">{t("FICTIONAL DEMO BILL", "काल्पनिक प्रात्यक्षिक बिल")}</div>
      </div>
      <div className="payment-panel">
        <div className="amount-due">
          <span>{isFinalPage ? t("NET AMOUNT", "एकूण रक्कम") : t("CONTINUED", "पुढे चालू")}</span>
          <strong>{amount === null ? "" : `₹ ${formatInvoiceAmount(amount)}`}</strong>
        </div>
        <div className="amount-words">
          {isFinalPage ? t("Rupees in words", "रक्कम अक्षरी (इंग्रजीत)") : t(`Page ${page.pageNumber} of ${page.pageCount}`, `पान ${page.pageNumber} / ${page.pageCount}`)}
          <strong>{isFinalPage ? invoice.referenceBill.totals.amountInWords : t("Additional items continue on the following page.", "उर्वरित वस्तू पुढील पानावर आहेत.")}</strong>
        </div>
        <div className="signature-area">
          <div className="seller-signature">Sairaj Demo</div>
          <div className="signature-label">
            {t(`For ${invoice.referenceBill.metadata.sellerName}`, `${invoice.referenceBill.metadata.sellerName} तर्फे`)}<br />{t("Customer's Signature", "ग्राहकाची स्वाक्षरी")}
          </div>
        </div>
      </div>
    </section>
  );
}

function BillFooter({ page, invoice }: DemoBillPageProps) {
  const { t } = useLanguage();
  const { metadata } = invoice.referenceBill;
  const footerId = page.pageNumber === 1 ? "bill-footer" : undefined;

  return (
    <>
      <footer className="bill-footer" id={footerId}>
        <div className="footer-left">
          {t("Thank you! Visit again.", "धन्यवाद! पुन्हा भेट द्या.")}
          <br />{t("Fictional data · sample print only", "काल्पनिक माहिती · केवळ नमुना छपाई")}
        </div>
        <div className="footer-right">{metadata.sellerName.toUpperCase()}</div>
      </footer>
      <div className="customer-copy">
        {t("Customer copy · generated by the stockroom demo · not valid for GST", "ग्राहक प्रत · साठा प्रात्यक्षिकातून तयार · GST साठी वैध नाही")}
        {page.pageCount > 1 ? t(` · page ${page.pageNumber} of ${page.pageCount}`, ` · पान ${page.pageNumber} / ${page.pageCount}`) : ""}
      </div>
    </>
  );
}

function DemoBillPage({ invoice, page }: DemoBillPageProps) {
  const { t } = useLanguage();
  return (
    <article className="bill-page" aria-label={t(`Reference bill page ${page.pageNumber} of ${page.pageCount}`, `नमुना बिल: पान ${page.pageNumber} / ${page.pageCount}`)}>
      <div className="bill-frame">
        <BillMasthead invoice={invoice} page={page} />
        <BillDetails invoice={invoice} page={page} />
        <BillItems invoice={invoice} page={page} />
        <BillConditions invoice={invoice} page={page} />
        <BillFooter invoice={invoice} page={page} />
      </div>
    </article>
  );
}

export function DemoInvoiceSheet({ sale, onPrint, onClose }: DemoInvoiceSheetProps) {
  const { t } = useLanguage();
  const invoice = buildDemoInvoice(sale);

  return (
    <section className="invoice-stage" aria-label={t(`Generated demo bill ${invoice.invoiceNo}`, `तयार केलेले प्रात्यक्षिक बिल ${invoice.invoiceNo}`)}>
      <div className="invoice-toolbar no-print">
        <div>
          <h2>{t("Generated bill", "तयार केलेले बिल")} · {invoice.invoiceNo}</h2>
          <p>{t("Fictional sample bill formatted for A4 printing. Not a GST-compliant tax invoice.", "A4 छपाईसाठी काल्पनिक नमुना बिल. हे GST नियमांनुसार करबिल नाही.")}</p>
        </div>
        <div className="invoice-toolbar-actions">
          <button type="button" className="button primary" onClick={onPrint}>
            <Printer size={15} /> {t("Print bill", "बिल छापा")}
          </button>
          <button type="button" className="button" onClick={onClose}>
            <X size={15} /> {t("Hide preview", "पूर्वावलोकन लपवा")}
          </button>
        </div>
      </div>

      <div className="invoice-paper-wrap">
        {invoice.referenceBill.pagination.pages.map((page) => (
          <DemoBillPage key={page.pageNumber} invoice={invoice} page={page} />
        ))}
      </div>
    </section>
  );
}
