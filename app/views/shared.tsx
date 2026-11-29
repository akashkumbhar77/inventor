import type { ReactNode } from "react";
import type { RunOperation } from "../useDemoOperation.js";
import type { UnknownCodeActions } from "./ScanBox.js";
import type { Branch, DemoProduct, DemoRecords } from "../../src/demo/store.js";
import { useLanguage } from "../Language.js";

export const branchNames: Record<Branch, string> = { "branch-a": "Branch A", "branch-b": "Branch B" };
export function useBranchNames(): Record<Branch, string> {
  const { t } = useLanguage();
  return { "branch-a": t("Branch A", "शाखा अ"), "branch-b": t("Branch B", "शाखा ब") };
}
export const otherBranch = (branch: Branch): Branch => (branch === "branch-a" ? "branch-b" : "branch-a");
export { formatPaise as money } from "../../src/domain/money.js";
export const time = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export interface ScreenProps {
  branch: Branch;
  catalog: DemoProduct[];
  records: DemoRecords | null;
  run: RunOperation;
  busy: boolean;
  ready: boolean;
  /** Registers this screen's handler for barcode scans made anywhere on the page. */
  setScanHandler: (handler: ((code: string) => void) | null) => void;
  /** Link-or-create actions for a scanned code that matched no product. */
  unknownCode: UnknownCodeActions;
}

export function PageHeading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{children}</p>
      </div>
    </div>
  );
}

export function Unavailable() {
  const { t } = useLanguage();
  return <div className="panel empty">{t("This screen works in local demo mode. Start it with", "हे पान स्थानिक प्रात्यक्षिकात उपलब्ध आहे. सुरू करण्यासाठी वापरा:")} <code>npm run demo</code>.</div>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="form-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function ProductSelect({ catalog, value, onChange, branch }: { catalog: DemoProduct[]; value: string; onChange: (sku: string) => void; branch: Branch }) {
  const { t } = useLanguage();
  const names = useBranchNames();
  return (
    <select value={value} onChange={event => onChange(event.target.value)} required>
      <option value="">{t("Choose a product", "उत्पादन निवडा")}</option>
      {catalog.map(product => (
        <option key={product.sku} value={product.sku}>
          {product.name} · {product.sku} ({t(`${product.stocks[branch]} at ${names[branch]}`, `${names[branch]} येथे ${product.stocks[branch]} नग`)})
        </option>
      ))}
    </select>
  );
}
