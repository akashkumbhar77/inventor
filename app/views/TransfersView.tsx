import { useEffect, useState, type FormEvent } from "react";
import { findByCode, normalizeCode } from "../../src/domain/barcode.js";
import { ScanBox, type ScanNote } from "./ScanBox.js";
import { Field, PageHeading, ProductSelect, Unavailable, useBranchNames, otherBranch, time, type ScreenProps } from "./shared.js";
import type { DemoTransfer } from "../../src/demo/store.js";
import { useLanguage } from "../Language.js";

function status(transfer: DemoTransfer, t: (english: string, marathi: string) => string) {
  if (transfer.status === "received") return <span className="tag good">{t("Received", "प्राप्त झाले")}</span>;
  if (transfer.status === "discrepancy") return <span className="tag warn">{t(`${transfer.shortQuantity} short · awaiting resolution`, `${transfer.shortQuantity} नग कमी · निराकरण बाकी`)}</span>;
  return transfer.synced ? <span className="tag info">{t("In transit · synced", "वाहतुकीत · समक्रमित")}</span> : <span className="tag muted">{t("In transit · not synced", "वाहतुकीत · समक्रमित नाही")}</span>;
}

export function TransfersView({ branch, catalog, records, run, busy, ready, setScanHandler, unknownCode }: ScreenProps) {
  const { t } = useLanguage();
  const branchNames = useBranchNames();
  const [sku, setSku] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [accepted, setAccepted] = useState<Record<string, string>>({});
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
  const destination = otherBranch(branch);
  const transfers = records?.transfers ?? [];
  const inTransit = transfers.filter(item => item.status === "in-transit").reduce((sum, item) => sum + item.quantity, 0);

  async function dispatch(event: FormEvent) {
    event.preventDefault();
    const result = await run<DemoTransfer>("transfers", { from: branch, sku, quantity: Number(quantity) },
      transfer => t(`${transfer.transferNo}: dispatched ${transfer.quantity} × ${transfer.name} to ${branchNames[transfer.to]}. The units are now in transit.`, `${transfer.transferNo}: ${transfer.name} चे ${transfer.quantity} नग ${branchNames[transfer.to]} येथे पाठवले. ते आता वाहतुकीत आहेत.`));
    if (result) setQuantity("1");
  }

  function sync(transfer: DemoTransfer) {
    void run<DemoTransfer>("transfers/sync", { transferNo: transfer.transferNo },
      item => t(`${item.transferNo} synchronized to ${branchNames[item.to]} (simulated). Switch to ${branchNames[item.to]} to receive it.`, `${item.transferNo} ${branchNames[item.to]} शी समक्रमित झाले (प्रात्यक्षिक). माल स्वीकारण्यासाठी ${branchNames[item.to]} निवडा.`));
  }

  function receive(transfer: DemoTransfer) {
    const acceptedQuantity = Number(accepted[transfer.transferNo] ?? transfer.quantity);
    void run<DemoTransfer>("transfers/receive", { branch, transferNo: transfer.transferNo, acceptedQuantity },
      item => item.shortQuantity
        ? t(`${item.transferNo}: accepted ${item.acceptedQuantity}; ${item.shortQuantity} recorded as not received for review. No stock was adjusted silently.`, `${item.transferNo}: ${item.acceptedQuantity} नग स्वीकारले; ${item.shortQuantity} नग न मिळाल्याची नोंद तपासणीसाठी केली आहे. साठ्यात कोणताही बदल गुपचूप केलेला नाही.`)
        : t(`${item.transferNo}: all ${item.acceptedQuantity} units received at ${branchNames[item.to]}.`, `${item.transferNo}: सर्व ${item.acceptedQuantity} नग ${branchNames[item.to]} येथे प्राप्त झाले.`));
  }

  return (
    <>
      <PageHeading title={t("Transfers", "साठा हस्तांतरण")}>{t("Send stock between branches: dispatch at the sending branch, then receive at the other one.", "शाखांमध्ये साठा पाठवा: पाठवणाऱ्या शाखेतून माल रवाना करा आणि दुसऱ्या शाखेत स्वीकारा.")}</PageHeading>
      {!ready ? <Unavailable /> : (
        <>
          <div className="screen-grid">
            <section className="panel form-panel">
              <h2>{t(`Dispatch from ${branchNames[branch]} to ${branchNames[destination]}`, `${branchNames[branch]} येथून ${branchNames[destination]} येथे पाठवा`)}</h2>
              <ScanBox label={t("Scan or type a barcode or SKU to dispatch", "माल पाठवण्यासाठी बारकोड किंवा SKU स्कॅन करा किंवा टाइप करा")} onScan={handleScan} note={scanNote} unknown={unknownCode} />
              <form className="demo-form" onSubmit={event => void dispatch(event)}>
                <Field label={t("Product", "उत्पादन")}><ProductSelect catalog={catalog} value={sku} onChange={setSku} branch={branch} /></Field>
                <Field label={t("Quantity", "नगसंख्या")}><input type="number" min={1} max={10000} value={quantity} onChange={event => setQuantity(event.target.value)} required /></Field>
                <div className="form-actions"><button className="button primary" disabled={busy || !sku}>{busy ? t("Saving...", "जतन करत आहे...") : t("Dispatch transfer", "माल रवाना करा")}</button></div>
                <p className="form-note">{t(`Dispatch removes stock from ${branchNames[branch]} straight away. ${branchNames[destination]} gains it only when it receives the transfer.`, `माल रवाना केल्यावर ${branchNames[branch]} येथील साठा लगेच कमी होतो. ${branchNames[destination]} येथे माल स्वीकारल्यावरच साठा वाढतो.`)}</p>
              </form>
            </section>
            <section className="panel sync-explainer">
              <h2>{t("How sync works in this demo", "या प्रात्यक्षिकातील समक्रमण")}</h2>
              <ol>
                <li>{t("The sending counter dispatches; units show as in transit.", "पाठवणारा काउंटर माल रवाना करतो; नग वाहतुकीत असल्याचे दिसते.")}</li>
                <li>{t("The dispatch must reach the receiving counter before it can be received. Here a Simulate sync button stands in for the real connection.", "माल स्वीकारण्यापूर्वी पाठवण्याची नोंद स्वीकारणाऱ्या काउंटरपर्यंत पोहोचणे आवश्यक आहे. येथे प्रत्यक्ष जोडणीऐवजी समक्रमणाचे प्रात्यक्षिक बटण वापरले आहे.")}</li>
                <li>{t("The receiving counter accepts what arrived. Any shortfall is recorded for review, never silently adjusted.", "स्वीकारणारा काउंटर आलेला माल स्वीकारतो. कोणतीही कमतरता तपासणीसाठी नोंदवली जाते; साठ्यात गुपचूप बदल केला जात नाही.")}</li>
              </ol>
              <p className="metric-inline"><strong>{inTransit}</strong> {t("unit(s) currently in transit", "नग सध्या वाहतुकीत")}</p>
            </section>
          </div>
          <section className="panel transfers-table">
            <div className="panel-toolbar"><div><h2>{t("All transfers", "सर्व हस्तांतरणे")}</h2><p>{t(`You are working at ${branchNames[branch]}`, `तुम्ही ${branchNames[branch]} येथे काम करत आहात`)}</p></div></div>
            <div className="table-scroll">
              <table>
                <thead><tr><th>{t("Transfer", "हस्तांतरण")}</th><th>{t("Dispatched", "रवाना")}</th><th>{t("Product", "उत्पादन")}</th><th>{t("Route", "मार्ग")}</th><th>{t("Qty", "नग")}</th><th>{t("Status", "स्थिती")}</th><th>{t("Action", "कृती")}</th></tr></thead>
                <tbody>{transfers.map(item => {
                  const canReceive = item.status === "in-transit" && item.synced && item.to === branch;
                  return (
                    <tr key={item.transferNo}>
                      <td className="sku">{item.transferNo}</td><td>{time(item.dispatchedAt)}</td><td>{item.name}</td>
                      <td>{branchNames[item.from]} → {branchNames[item.to]}</td>
                      <td>{item.acceptedQuantity === undefined ? item.quantity : t(`${item.acceptedQuantity} of ${item.quantity}`, `${item.quantity} पैकी ${item.acceptedQuantity}`)}</td>
                      <td>{status(item, t)}</td>
                      <td>
                        <div className="row-actions">
                        {item.status === "in-transit" && !item.synced && <button className="button small" disabled={busy} onClick={() => sync(item)}>{t("Simulate sync", "समक्रमणाचे प्रात्यक्षिक")}</button>}
                        {canReceive && (
                          <>
                            <label className="sr-only" htmlFor={`accept-${item.transferNo}`}>{t(`Units accepted for ${item.transferNo}`, `${item.transferNo} साठी स्वीकारलेले नग`)}</label>
                            <input id={`accept-${item.transferNo}`} className="small-input" type="number" min={0} max={item.quantity} value={accepted[item.transferNo] ?? String(item.quantity)} onChange={event => setAccepted({ ...accepted, [item.transferNo]: event.target.value })} />
                            <button className="button small primary" disabled={busy} onClick={() => receive(item)}>{t("Receive", "स्वीकारा")}</button>
                          </>
                        )}
                        {item.status === "in-transit" && item.synced && item.to !== branch && <small className="muted">{t(`Switch to ${branchNames[item.to]} to receive`, `माल स्वीकारण्यासाठी ${branchNames[item.to]} निवडा`)}</small>}
                        </div>
                      </td>
                    </tr>
                  );
                })}</tbody>
              </table>
              {transfers.length === 0 && <div className="empty">{t("No transfers since the demo was reset.", "प्रात्यक्षिक पुन्हा सेट केल्यापासून हस्तांतरणाची नोंद नाही.")}</div>}
            </div>
          </section>
        </>
      )}
    </>
  );
}
