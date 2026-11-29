import { useState, type FormEvent } from "react";
import { Field, money } from "./shared.js";
import { parseRupeesToPaise } from "../../src/domain/money.js";
import { validateBarcode } from "../../src/domain/barcode.js";
import { useLanguage } from "../Language.js";

export interface ProductFormValues {
  sku: string;
  barcode: string;
  name: string;
  detail: string;
  category: string;
  price: string;
  reorder: string;
}

export const emptyProduct: ProductFormValues = { sku: "", barcode: "", name: "", detail: "", category: "", price: "", reorder: "3" };

/** Product setup form. The parent decides what happens on a valid submit. */
export function ProductForm({ initial, categories, busy, submitLabel, missing = [], onSubmit, onCancel }: {
  initial: ProductFormValues;
  categories: string[];
  busy: boolean;
  submitLabel: string;
  missing?: (keyof ProductFormValues)[];
  onSubmit: (product: { sku: string; barcode?: string; name: string; detail: string; category: string; pricePaise: number; reorder: number }) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const { t } = useLanguage();
  const [values, setValues] = useState(initial);
  const [error, setError] = useState("");
  const set = (key: keyof ProductFormValues) => (event: { target: { value: string } }) => setValues({ ...values, [key]: event.target.value });
  const pricePaise = parseRupeesToPaise(values.price);
  const hint = (key: keyof ProductFormValues) => (missing.includes(key) && !values[key] ? t("Not found in the description – enter manually", "वर्णनात माहिती सापडली नाही. स्वतः भरा.") : undefined);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const reorder = Number(values.reorder);
    if (!pricePaise) return setError(t("Enter a price in rupees, for example 1499 or 1,499.50.", "किंमत रुपयांमध्ये भरा, उदाहरणार्थ 1499 किंवा 1,499.50."));
    if (!/^\d+$/.test(values.reorder) || reorder > 10000) return setError(t("Reorder level must be a whole number.", "पुन्हा मागवण्याची मर्यादा पूर्ण संख्येत भरा."));
    let barcode: string | undefined;
    if (values.barcode.trim()) {
      const checked = validateBarcode(values.barcode);
      if ("error" in checked) return setError(checked.error);
      barcode = checked.code;
    }
    setError("");
    if (await onSubmit({ sku: values.sku.trim().toUpperCase(), ...(barcode ? { barcode } : {}), name: values.name.trim(), detail: values.detail.trim(), category: values.category.trim(), pricePaise, reorder })) setValues(emptyProduct);
  }

  return (
    <form className="demo-form" onSubmit={event => void submit(event)}>
      <div className="form-grid">
        <Field label={t("Product name", "उत्पादनाचे नाव")} hint={hint("name")}><input name="product-name" value={values.name} onChange={set("name")} maxLength={80} required /></Field>
        <Field label="SKU" hint={hint("sku") ?? t("Letters, digits and hyphens", "इंग्रजी अक्षरे, अंक आणि हायफन")}><input value={values.sku} onChange={set("sku")} maxLength={40} pattern="[A-Za-z0-9\-]{3,40}" required /></Field>
        <Field label={t("Barcode (optional)", "बारकोड (ऐच्छिक)")} hint={t("Scan the product's barcode into this field", "या रकान्यात उत्पादनाचा बारकोड स्कॅन करा")}>
          <input value={values.barcode} onChange={set("barcode")} maxLength={32} autoComplete="off" onKeyDown={event => {
            // Scanners press Enter after the code: move on instead of submitting a half-filled form.
            if (event.key === "Enter") {
              event.preventDefault();
              (event.currentTarget.form?.elements.namedItem("product-name") as HTMLInputElement | null)?.focus();
            }
          }} />
        </Field>
        <Field label={t("Category", "प्रकार")} hint={hint("category")}>
          <input value={values.category} onChange={set("category")} list="demo-categories" maxLength={40} required />
          <datalist id="demo-categories">{categories.map(category => <option key={category} value={category} />)}</datalist>
        </Field>
        <Field label={t("Details (optional)", "तपशील (ऐच्छिक)")} hint={hint("detail")}><input value={values.detail} onChange={set("detail")} maxLength={80} placeholder={t("128 GB · Black", "128 GB · काळा")} /></Field>
        <Field label={t("Selling price (₹)", "विक्री किंमत (₹)")} hint={hint("price") ?? (pricePaise ? money(pricePaise) : undefined)}><input value={values.price} onChange={set("price")} inputMode="decimal" required /></Field>
        <Field label={t("Reorder level", "पुन्हा मागवण्याची मर्यादा")} hint={t("Low-stock warning at or below this", "साठा या मर्यादेइतका किंवा कमी असल्यास सूचना दिसेल")}><input value={values.reorder} onChange={set("reorder")} inputMode="numeric" required /></Field>
      </div>
      {error && <p className="error-message" role="alert">{error}</p>}
      <div className="form-actions">
        {onCancel && <button type="button" className="button" onClick={onCancel}>{t("Cancel", "रद्द करा")}</button>}
        <button className="button primary" disabled={busy}>{busy ? t("Saving...", "जतन करत आहे...") : submitLabel}</button>
      </div>
      <p className="form-note">{t("New products start with 0 units at both branches. Use Receive stock to add units.", "नवीन उत्पादनाचा साठा दोन्ही शाखांमध्ये सुरुवातीला ० असतो. नग जोडण्यासाठी साठा प्राप्ती वापरा.")}</p>
    </form>
  );
}
