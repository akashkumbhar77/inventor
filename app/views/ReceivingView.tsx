import { useEffect, useState, type FormEvent } from "react";
import { findByCode, normalizeCode } from "../../src/domain/barcode.js";
import { ScanBox, type ScanNote } from "./ScanBox.js";
import { Field, PageHeading, ProductSelect, Unavailable, useBranchNames, time, type ScreenProps } from "./shared.js";
import { useLanguage } from "../Language.js";
import type { DemoReceipt } from "../../src/demo/store.js";

export function ReceivingView({ branch, catalog, records, run, busy, ready, setScanHandler, unknownCode }: ScreenProps) {
  const { t } = useLanguage();
  const branchNames = useBranchNames();
  const [sku, setSku] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [supplierReference, setSupplierReference] = useState("");
  const [scanNote, setScanNote] = useState<ScanNote | null>(null);

  function handleScan(raw: string) {
    const product = findByCode(catalog, raw);
    const code = normalizeCode(raw);
    if (!product) {
      setScanNote({ tone: "error", text: t(`No product has the code ${code || raw.trim()}.`, `${code || raw.trim()} या कोडचे उत्पादन सापडले नाही.`), ...(code ? { unknownCode: code } : {}) });
      return;
    }
    const next = product.sku === sku ? (Number(quantity) || 0) + 1 : 1;
    setSku(product.sku);
    setQuantity(String(next));
    setScanNote({ tone: "success", text: t(`${product.name}: ${next} scanned. Scan again to add one more.`, `${product.name}: ${next} नग स्कॅन केले. आणखी एक जोडण्यासाठी पुन्हा स्कॅन करा.`) });
  }

  useEffect(() => {
    setScanHandler(handleScan);
    return () => setScanHandler(null);
  });
  const receipts = records?.receipts.filter(item => item.branch === branch) ?? [];

  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = await run<DemoReceipt>("receipts", { branch, sku, quantity: Number(quantity), ...(supplierReference.trim() ? { supplierReference: supplierReference.trim() } : {}) },
      receipt => t(`${receipt.receiptNo}: received ${receipt.quantity} × ${receipt.name} at ${branchNames[receipt.branch]}.`, `${receipt.receiptNo}: ${branchNames[receipt.branch]} येथे ${receipt.name} चे ${receipt.quantity} नग स्वीकारले.`));
    if (result) { setQuantity("1"); setSupplierReference(""); }
  }

  return (
    <>
      <PageHeading title={t("Receive stock", "साठा प्राप्ती")}>{t(`Record a delivery arriving at ${branchNames[branch]}. Each receipt adds stock and appears in Activity.`, `${branchNames[branch]} येथे आलेल्या मालाची नोंद करा. प्रत्येक प्राप्तीमुळे साठा वाढतो आणि हालचालींमध्ये नोंद दिसते.`)}</PageHeading>
      {!ready ? <Unavailable /> : (
        <div className="screen-grid">
          <section className="panel form-panel">
            <h2>{t("New delivery", "नवीन माल प्राप्ती")}</h2>
            <ScanBox label={t("Scan or type a barcode or SKU to receive", "साठा स्वीकारण्यासाठी बारकोड किंवा SKU स्कॅन करा किंवा टाइप करा")} onScan={handleScan} note={scanNote} unknown={unknownCode} />
            <form className="demo-form" onSubmit={event => void submit(event)}>
              <Field label={t("Product", "उत्पादन")}><ProductSelect catalog={catalog} value={sku} onChange={setSku} branch={branch} /></Field>
              <Field label={t("Quantity received", "प्राप्त नगसंख्या")}><input type="number" min={1} max={10000} value={quantity} onChange={event => setQuantity(event.target.value)} required /></Field>
              <Field label={t("Supplier or delivery note (optional)", "पुरवठादार किंवा वितरण नोंद (ऐच्छिक)")} hint={t("Fictional reference only", "केवळ काल्पनिक संदर्भ")}><input value={supplierReference} onChange={event => setSupplierReference(event.target.value)} maxLength={80} placeholder="Demo Distributors · DN-104" /></Field>
              <div className="form-actions"><button className="button primary" disabled={busy || !sku}>{busy ? t("Saving...", "जतन करत आहे...") : t(`Receive at ${branchNames[branch]}`, `${branchNames[branch]} येथे साठा स्वीकारा`)}</button></div>
              <p className="form-note">{t("Direct receiving without a purchase order. Whether a PO is required is an open owner decision.", "खरेदी आदेशाशिवाय थेट साठा स्वीकारला जातो. खरेदी आदेश आवश्यक आहे की नाही, हे मालकाने ठरवायचे आहे.")}</p>
            </form>
          </section>
          <section className="panel">
            <div className="panel-toolbar"><div><h2>{t("Recent receipts", "अलीकडील माल प्राप्ती")}</h2><p>{branchNames[branch]}</p></div></div>
            <div className="table-scroll">
              <table>
                <thead><tr><th>{t("Receipt", "प्राप्ती क्रमांक")}</th><th>{t("Time", "वेळ")}</th><th>{t("Product", "उत्पादन")}</th><th>{t("Quantity", "नगसंख्या")}</th><th>{t("Reference", "संदर्भ")}</th></tr></thead>
                <tbody>{receipts.map(item => (
                  <tr key={item.receiptNo}><td className="sku">{item.receiptNo}</td><td>{time(item.at)}</td><td>{item.name}</td><td><strong>+{item.quantity}</strong></td><td>{item.supplierReference || "—"}</td></tr>
                ))}</tbody>
              </table>
              {receipts.length === 0 && <div className="empty">{t(`No deliveries recorded at ${branchNames[branch]} since the demo was reset.`, `प्रात्यक्षिक पुन्हा सेट केल्यापासून ${branchNames[branch]} येथे माल प्राप्तीची नोंद नाही.`)}</div>}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
