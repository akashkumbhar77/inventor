import { useEffect, useState, type FormEvent } from "react";
import { findByCode, normalizeCode } from "../../src/domain/barcode.js";
import { ScanBox, type ScanNote } from "./ScanBox.js";
import { PageHeading, Unavailable, useBranchNames, money, time, type ScreenProps } from "./shared.js";
import type { DemoReturn } from "../../src/demo/store.js";
import { useLanguage } from "../Language.js";

type Entry = { fit: string; unfit: string };

export function ReturnsView({ branch, catalog, records, run, busy, ready, setScanHandler, unknownCode }: ScreenProps) {
  const { t } = useLanguage();
  const branchNames = useBranchNames();
  const sales = records?.sales.filter(sale => sale.branch === branch) ?? [];
  const returns = records?.returns.filter(item => item.branch === branch) ?? [];
  const [checkoutId, setCheckoutId] = useState("");
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const sale = sales.find(item => item.checkoutId === checkoutId);

  function choose(id: string) {
    setCheckoutId(id);
    setEntries({});
  }

  const entry = (sku: string): Entry => entries[sku] ?? { fit: "0", unfit: "0" };
  const [scanCondition, setScanCondition] = useState<keyof Entry>("fit");
  const [scanNote, setScanNote] = useState<ScanNote | null>(null);

  /**
   * A scanned item is added to the chosen bill under the selected condition. With no bill
   * chosen, the newest bill at this branch that still has that item to return is picked.
   */
  function handleScan(raw: string) {
    const product = findByCode(catalog, raw);
    if (!product) {
      const code = normalizeCode(raw);
      setScanNote({ tone: "error", text: t(`No product has the code ${code || raw.trim()}.`, `${code || raw.trim()} या कोडचे उत्पादन सापडले नाही.`), ...(code ? { unknownCode: code } : {}) });
      return;
    }
    const pending = (id: string, sku: string) => (id === checkoutId ? Number(entry(sku).fit) + Number(entry(sku).unfit) : 0);
    const left = (item: typeof sales[number], sku: string) => {
      const line = item.lines.find(candidate => candidate.sku === sku);
      return line ? line.quantity - (item.returned[sku] ?? 0) - pending(item.checkoutId, sku) : 0;
    };
    let target = sale;
    let picked = false;
    if (!target) {
      target = sales.find(item => left(item, product.sku) > 0);
      picked = true;
      if (!target) {
        setScanNote({ tone: "error", text: t(`No bill at ${branchNames[branch]} has ${product.name} left to return.`, `${branchNames[branch]} येथील कोणत्याही बिलात ${product.name} परत घेण्यासाठी शिल्लक नाही.`) });
        return;
      }
    }
    if (!target.lines.some(line => line.sku === product.sku)) {
      setScanNote({ tone: "error", text: t(`${product.name} is not on bill ${target.invoiceNo}.`, `${target.invoiceNo} या बिलात ${product.name} नाही.`) });
      return;
    }
    if (left(target, product.sku) <= 0) {
      setScanNote({ tone: "error", text: t(`All ${product.name} on bill ${target.invoiceNo} are already returned or entered.`, `${target.invoiceNo} बिलावरील ${product.name} चे सर्व नग आधीच परत आले आहेत किंवा नोंदवले आहेत.`) });
      return;
    }
    const base = picked ? {} : entries;
    const current = base[product.sku] ?? { fit: "0", unfit: "0" };
    const next = { ...current, [scanCondition]: String(Number(current[scanCondition]) + 1) };
    if (picked) setCheckoutId(target.checkoutId);
    setEntries({ ...base, [product.sku]: next });
    setScanNote({ tone: "success", text: t(`${product.name}: ${next[scanCondition]} ${scanCondition === "fit" ? "fit for resale" : "not fit for resale"} on ${target.invoiceNo}${picked ? " (newest matching bill; choose another bill if needed)" : ""}.`, `${target.invoiceNo} बिलावर ${product.name}: ${next[scanCondition]} नग ${scanCondition === "fit" ? "पुन्हा विक्रीयोग्य" : "पुन्हा विक्रीस अयोग्य"}${picked ? " (सर्वात अलीकडील जुळणारे बिल; गरज असल्यास दुसरे निवडा)" : ""}.`) });
  }

  useEffect(() => {
    setScanHandler(handleScan);
    return () => setScanHandler(null);
  });
  const lines = sale ? sale.lines.flatMap(line => {
    const { fit, unfit } = entry(line.sku);
    return [
      ...(Number(fit) > 0 ? [{ sku: line.sku, quantity: Number(fit), resaleable: true }] : []),
      ...(Number(unfit) > 0 ? [{ sku: line.sku, quantity: Number(unfit), resaleable: false }] : []),
    ];
  }) : [];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!sale || lines.length === 0) return;
    const result = await run<DemoReturn>("returns", { branch, checkoutId: sale.checkoutId, lines },
      item => t(`${item.returnNo}: ${item.lines.reduce((sum, line) => sum + line.quantity, 0)} item(s) returned against ${item.invoiceNo}. Reference value ${money(item.lines.reduce((sum, line) => sum + line.valuePaise, 0))}; no refund recorded.`, `${item.returnNo}: ${item.invoiceNo} बिलाविरुद्ध ${item.lines.reduce((sum, line) => sum + line.quantity, 0)} नग परत आले. संदर्भ मूल्य ${money(item.lines.reduce((sum, line) => sum + line.valuePaise, 0))}; पैसे परत केल्याची नोंद नाही.`));
    if (result) setEntries({});
  }

  return (
    <>
      <PageHeading title={t("Return items", "वस्तूंचा परतावा")}>{t("Find the original bill, choose what came back and whether it can be sold again.", "मूळ बिल शोधा, परत आलेल्या वस्तू निवडा आणि त्या पुन्हा विक्रीयोग्य आहेत का ते नोंदवा.")}</PageHeading>
      {!ready ? <Unavailable /> : (
        <div className="screen-grid">
          <section className="panel form-panel">
            <h2>{t("Original bill", "मूळ बिल")}</h2>
            {sales.length === 0 ? (
              <div className="empty">{t(`No sales at ${branchNames[branch]} yet. Complete a demo sale in Billing first.`, `${branchNames[branch]} येथे अद्याप विक्री नाही. आधी बिलिंगमध्ये प्रात्यक्षिक विक्री पूर्ण करा.`)}</div>
            ) : (
              <>
              <ScanBox label={t("Scan or type a barcode or SKU being returned", "परत येणाऱ्या वस्तूचा बारकोड किंवा SKU स्कॅन करा किंवा टाइप करा")} onScan={handleScan} note={scanNote} unknown={unknownCode} />
              <div className="segmented scan-condition" role="group" aria-label={t("Condition of scanned items", "स्कॅन केलेल्या वस्तूंची स्थिती")}>
                <button type="button" aria-pressed={scanCondition === "fit"} onClick={() => setScanCondition("fit")}>{t("Scans: fit for resale", "स्कॅन: पुन्हा विक्रीयोग्य")}</button>
                <button type="button" aria-pressed={scanCondition === "unfit"} onClick={() => setScanCondition("unfit")}>{t("Scans: not fit", "स्कॅन: विक्रीस अयोग्य")}</button>
              </div>
              <form className="demo-form" onSubmit={event => void submit(event)}>
                <label className="form-field">
                  <span>{t("Bill", "बिल")}</span>
                  <select value={checkoutId} onChange={event => choose(event.target.value)} required>
                    <option value="">{t("Choose a bill", "बिल निवडा")}</option>
                    {sales.map(item => <option key={item.checkoutId} value={item.checkoutId}>{item.invoiceNo} · {item.buyerName} · {money(item.totalPaise)}</option>)}
                  </select>
                </label>
                {sale && (
                  <div className="return-lines">
                    {sale.lines.map(line => {
                      const remaining = line.quantity - (sale.returned[line.sku] ?? 0);
                      const current = entry(line.sku);
                      const set = (key: keyof Entry) => (event: { target: { value: string } }) => setEntries({ ...entries, [line.sku]: { ...current, [key]: event.target.value } });
                      return (
                        <fieldset key={line.sku} className="return-line" disabled={remaining === 0}>
                          <legend><strong>{line.name}</strong> <small>{line.discountPaise
                            ? t(`Sold ${line.quantity} · returnable ${remaining} · ${money(line.lineTotalPaise)} paid for ${line.quantity} after discount`, `विकलेले ${line.quantity} · परत घेता येणारे ${remaining} · सूटीनंतर ${line.quantity} नगांसाठी ${money(line.lineTotalPaise)} दिले`)
                            : t(`Sold ${line.quantity} · returnable ${remaining} · ${money(line.unitPricePaise)} each`, `विकलेले ${line.quantity} · परत घेता येणारे ${remaining} · ${money(line.unitPricePaise)} प्रति नग`)}</small></legend>
                          <label className="form-field"><span>{t("Fit for resale", "पुन्हा विक्रीयोग्य")}</span><input type="number" min={0} max={remaining} value={current.fit} onChange={set("fit")} /></label>
                          <label className="form-field"><span>{t("Not fit for resale", "पुन्हा विक्रीस अयोग्य")}</span><input type="number" min={0} max={remaining} value={current.unfit} onChange={set("unfit")} /></label>
                        </fieldset>
                      );
                    })}
                  </div>
                )}
                <div className="form-actions"><button className="button primary" disabled={busy || lines.length === 0}>{busy ? t("Saving...", "जतन करत आहे...") : t("Record return", "परताव्याची नोंद करा")}</button></div>
                <p className="form-note">{t("Only items fit for resale go back into sellable stock. No refund or payment is recorded. Demo assumptions for the owner to confirm: returns only at the selling branch, no approval step or time limit.", "फक्त पुन्हा विक्रीयोग्य वस्तू विक्रीच्या साठ्यात परत जातात. पैसे परत केल्याची किंवा देयकाची नोंद होत नाही. मालकाने निश्चित करावयाच्या प्रात्यक्षिकातील गृहीतकांनुसार परतावा फक्त विक्री केलेल्या शाखेत घेतला जातो; मंजुरीची पायरी किंवा कालमर्यादा नाही.")}</p>
              </form>
              </>
            )}
          </section>
          <section className="panel">
            <div className="panel-toolbar"><div><h2>{t("Recent returns", "अलीकडील परतावे")}</h2><p>{branchNames[branch]}</p></div></div>
            <div className="table-scroll">
              <table>
                <thead><tr><th>{t("Return", "परतावा")}</th><th>{t("Time", "वेळ")}</th><th>{t("Bill", "बिल")}</th><th>{t("Items", "वस्तू")}</th><th>{t("Reference value", "संदर्भ मूल्य")}</th></tr></thead>
                <tbody>{returns.map(item => (
                  <tr key={item.returnNo}>
                    <td className="sku">{item.returnNo}</td><td>{time(item.at)}</td><td>{item.invoiceNo}</td>
                    <td>{item.lines.map(line => <div key={`${line.sku}-${String(line.resaleable)}`}>{line.quantity} × {line.name} <span className={`tag ${line.resaleable ? "good" : "warn"}`}>{line.resaleable ? t("Back in stock", "साठ्यात परत") : t("Not resaleable", "विक्रीस अयोग्य")}</span></div>)}</td>
                    <td>{money(item.lines.reduce((sum, line) => sum + line.valuePaise, 0))}</td>
                  </tr>
                ))}</tbody>
              </table>
              {returns.length === 0 && <div className="empty">{t(`No returns at ${branchNames[branch]} since the demo was reset.`, `प्रात्यक्षिक पुन्हा सेट केल्यापासून ${branchNames[branch]} येथे परताव्याची नोंद नाही.`)}</div>}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
