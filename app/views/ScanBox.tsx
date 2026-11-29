import { useState, type FormEvent } from "react";
import { ScanBarcode } from "lucide-react";
import type { DemoProduct } from "../../src/demo/store.js";
import { useLanguage } from "../Language.js";

export interface ScanNote {
  tone: "success" | "error";
  text: string;
  /** Offered when a scanned code matches no product. */
  unknownCode?: string;
}

/** What to do with a code that matched no product: link it to one, or create one. */
export interface UnknownCodeActions {
  catalog: DemoProduct[];
  onLink: (code: string, sku: string) => Promise<boolean>;
  onAddProduct: (code: string) => void;
}

function UnknownCode({ code, actions, onLinked }: { code: string; actions: UnknownCodeActions; onLinked: (sku: string) => void }) {
  const { t } = useLanguage();
  const [sku, setSku] = useState("");
  const [busy, setBusy] = useState(false);
  async function link(event: FormEvent) {
    event.preventDefault();
    if (!sku || busy) return;
    setBusy(true);
    const ok = await actions.onLink(code, sku);
    setBusy(false);
    if (ok) onLinked(sku);
  }
  return (
    <div className="unknown-code">
      <form onSubmit={event => void link(event)}>
        <label className="sr-only" htmlFor={`link-${code}`}>{t(`Existing product for code ${code}`, `${code} कोडसाठी विद्यमान उत्पादन`)}</label>
        <select id={`link-${code}`} value={sku} onChange={event => setSku(event.target.value)}>
          <option value="">{t("Link to an existing product…", "विद्यमान उत्पादनाशी जोडा…")}</option>
          {actions.catalog.map(product => <option key={product.sku} value={product.sku}>{product.name} · {product.sku}</option>)}
        </select>
        <button className="button small" disabled={!sku || busy}>{busy ? t("Linking…", "जोडत आहे…") : t("Link", "जोडा")}</button>
      </form>
      <span className="muted">{t("or", "किंवा")}</span>
      <button type="button" className="text-button" onClick={() => actions.onAddProduct(code)}>{t("Add as a new product", "नवीन उत्पादन म्हणून जोडा")}</button>
    </div>
  );
}

/** Scan field: the scanner types into it and presses Enter. Scans also work without focusing it. */
export function ScanBox({ label, onScan, note, unknown }: { label: string; onScan: (code: string) => void; note: ScanNote | null; unknown?: UnknownCodeActions }) {
  const { t } = useLanguage();
  const [value, setValue] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!value.trim()) return;
    onScan(value);
    setValue("");
  }
  return (
    <div className="scan-box">
      <form onSubmit={submit}>
        <label className="scan-field">
          <ScanBarcode size={20} aria-hidden="true" />
          <span className="sr-only">{label}</span>
          <input data-scan-input value={value} onChange={event => setValue(event.target.value)} placeholder={label} maxLength={64} autoComplete="off" />
        </label>
        <button className="button">{t("Find", "शोधा")}</button>
      </form>
      {note && <p className={`scan-note ${note.tone}`} role={note.tone === "error" ? "alert" : "status"}>{note.text}</p>}
      {note?.unknownCode && unknown && <UnknownCode key={note.unknownCode} code={note.unknownCode} actions={unknown} onLinked={onScan} />}
    </div>
  );
}
