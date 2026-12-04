import { useEffect, useReducer, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Boxes,
  Clock3,
  LayoutDashboard,
  ReceiptText,
  Sparkles,
  Store,
  Truck,
  Undo2,
  Headphones,
  Laptop,
  Minus,
  Package,
  PackagePlus,
  Plus,
  Printer,
  Search,
  ShoppingBag,
  Smartphone,
  Trash2,
  Watch,
} from "lucide-react";
import { DemoInvoiceSheet } from "./DemoInvoiceSheet.js";
import { cartTotal } from "../src/domain/cart.js";
import { cartReducer } from "../src/domain/cart-state.js";
import { sampleCatalog } from "../src/demo/catalog.js";
import { DemoApiError, fetchDemoCatalog, resetDemoCatalog, submitDemoSale } from "../src/demo/client.js";
import { clearPendingDemoSale, readPendingDemoSale, writePendingDemoSale, type PendingDemoSale } from "../src/demo/pending.js";
import { fetchDemoRecords } from "../src/demo/operations-client.js";
import type { Branch, DemoProduct, DemoRecords, DemoSale, DemoSaleRequest } from "../src/demo/store.js";
import { useDemoOperation } from "./useDemoOperation.js";
import { useBarcodeScanner } from "./useBarcodeScanner.js";
import { ScanBox, type ScanNote } from "./views/ScanBox.js";
import { money } from "./views/shared.js";
import { findByCode, normalizeCode } from "../src/domain/barcode.js";
import { describeDiscount, lineDiscountPaise, parseLineDiscount, type LineDiscount } from "../src/domain/discount.js";
import { ProductForm, emptyProduct } from "./views/ProductForm.js";
import { ReceivingView } from "./views/ReceivingView.js";
import { ReturnsView } from "./views/ReturnsView.js";
import { TransfersView } from "./views/TransfersView.js";
import { ActivityView } from "./views/ActivityView.js";
import { InsightsView } from "./views/InsightsView.js";
import { OverviewDashboard } from "./views/OverviewDashboard.js";
import { getNavigationLabels, type DemoLocale } from "../src/demo/locale.js";
import { LanguageContext, useLanguage } from "./Language.js";

type View = "overview" | "inventory" | "billing" | "receiving" | "returns" | "transfers" | "activity" | "ai";
/** Sidebar navigation, grouped as Today | Sell | Stock | Insights; `group` names the group an item starts. */
type CatalogProduct = DemoProduct;
const isDemoMode = import.meta.env.MODE === "demo";

function recoverDemoSale(): { pending: PendingDemoSale | null; failed: boolean } {
  if (!isDemoMode) return { pending: null, failed: false };
  try {
    return { pending: readPendingDemoSale(sessionStorage), failed: false };
  } catch {
    return { pending: null, failed: true };
  }
}

function ProductIcon({ product }: { product: CatalogProduct }) {
  const Icon =
    product.icon === "phone"
      ? Smartphone
      : product.icon === "audio"
        ? Headphones
        : product.icon === "laptop"
          ? Laptop
          : product.icon === "watch"
            ? Watch
            : Package;
  return (
    <span className={`product-icon ${product.icon}`}>
      <Icon size={20} strokeWidth={1.6} />
    </span>
  );
}

function ProductName({ product }: { product: CatalogProduct }) {
  return (
    <div className="product-name-wrap">
      <ProductIcon product={product} />
      <span>
        <strong>{product.name}</strong>
        <small>{product.detail}</small>
      </span>
    </div>
  );
}

function StockStatus({
  product,
  branch,
}: {
  product: CatalogProduct;
  branch: Branch;
}) {
  const { t } = useLanguage();
  const stock = product.stocks[branch];
  return (
    <span
      className={`stock-status ${stock === 0 ? "out" : stock <= product.reorder ? "low" : "good"}`}
    >
      <span />
      {stock === 0
        ? t("Out of stock", "साठा उपलब्ध नाही")
        : stock <= product.reorder
          ? t("Low stock", "साठा कमी आहे")
          : t("In stock", "साठा उपलब्ध आहे")}
    </span>
  );
}

function InventoryTable({
  products,
  branch,
}: {
  products: CatalogProduct[];
  branch: Branch;
}) {
  const { t } = useLanguage();
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>{t("Product", "उत्पादन")}</th>
            <th>SKU</th>
            <th>{t("Category", "प्रकार")}</th>
            <th>{t("Available", "उपलब्ध")}</th>
            <th>{t("Price", "किंमत")}</th>
            <th>{t("Status", "स्थिती")}</th>
          </tr>
        </thead>
        <tbody>
          {products.map((product) => (
            <tr key={product.sku}>
              <td>
                <ProductName product={product} />
              </td>
              <td className="muted sku">{product.sku}{product.barcodes?.length ? <small className="row-note">{product.barcodes.join(", ")}</small> : null}</td>
              <td>{product.category}</td>
              <td>
                <strong>{product.stocks[branch]}</strong>{" "}
                <span className="muted">{t("units", "नग")}</span>
              </td>
              <td>{money(product.pricePaise)}</td>
              <td>
                <StockStatus product={product} branch={branch} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {products.length === 0 && (
        <div className="empty">{t("No products match your search.", "शोधाशी जुळणारे उत्पादन सापडले नाही.")}</div>
      )}
    </div>
  );
}

export default function App() {
  const [locale, setLocale] = useState<DemoLocale>("en");
  const t = (english: string, marathi: string) => locale === "mr" ? marathi : english;
  const branchNames: Record<Branch, string> = { "branch-a": t("Branch A", "शाखा अ"), "branch-b": t("Branch B", "शाखा ब") };
  const navigationLabels = getNavigationLabels(locale);
  const views: { id: View; label: string; icon: typeof Plus; group?: string }[] = [
    { id: "overview", label: navigationLabels.overview, icon: LayoutDashboard, group: t("Today", "आज") },
    { id: "billing", label: navigationLabels.billing, icon: ReceiptText, group: t("Sell", "विक्री") },
    { id: "returns", label: navigationLabels.returns, icon: Undo2 },
    { id: "inventory", label: navigationLabels.inventory, icon: Boxes, group: t("Stock", "साठा") },
    { id: "receiving", label: navigationLabels.receiving, icon: Truck },
    { id: "transfers", label: navigationLabels.transfers, icon: ArrowLeftRight },
    { id: "activity", label: navigationLabels.activity, icon: Clock3, group: t("Insights", "माहिती") },
    { id: "ai", label: navigationLabels.ai, icon: Sparkles },
  ];
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const [recovery] = useState(recoverDemoSale);
  const [view, setView] = useState<View>("overview");
  const [branch, setBranch] = useState<Branch>(recovery.pending?.request.branch ?? "branch-a");
  const [query, setQuery] = useState("");
  const [buyerName, setBuyerName] = useState(recovery.pending?.request.buyerName ?? "");
  const [buyerPhone, setBuyerPhone] = useState(recovery.pending?.request.buyerPhone ?? "");
  // Kept between sales: the same person usually stays at the counter.
  const [salespersonName, setSalespersonName] = useState(recovery.pending?.request.salespersonName ?? "");
  const [discountEditor, setDiscountEditor] = useState<{ sku: string; kind: LineDiscount["kind"]; value: string; error: string } | null>(null);
  const [lastSale, setLastSale] = useState<DemoSale | null>(null);
  const [showBill, setShowBill] = useState(false);
  const [autoPrintBill, setAutoPrintBill] = useState(false);
  const [catalog, setCatalog] = useState<CatalogProduct[]>(() => structuredClone(sampleCatalog));
  const [demoGeneration, setDemoGeneration] = useState<string | null>(null);
  const [backendStatus, setBackendStatus] = useState<"loading" | "ready" | "unavailable">(isDemoMode ? "loading" : "unavailable");
  const [saleStatus, setSaleStatus] = useState<"idle" | "submitting" | "uncertain" | "stale" | "blocked" | "resetting">(recovery.failed ? "blocked" : recovery.pending ? "uncertain" : "idle");
  const [saleFeedback, setSaleFeedbackState] = useState<{ text: string; tone: "success" | "error" }>({
    text: recovery.failed ? "Could not recover the pending demo sale. Reset sample data to continue." : recovery.pending ? "A demo sale needs confirmation. Retry it or reset sample data." : "",
    tone: "error",
  });
  /** Failures and outcomes that need action use the error tone so they are never shown as a success. */
  const setSaleFeedback = (text: string, tone: "success" | "error" = "success") => setSaleFeedbackState({ text, tone });
  const pendingSale = useRef<DemoSaleRequest | null>(recovery.pending?.request ?? null);
  const submissionInFlight = useRef(false);
  const [cartState, dispatchCart] = useReducer(cartReducer, {
    lines: recovery.pending?.cart ?? [],
    message: "",
  });
  const cartHeading = useRef<HTMLHeadingElement>(null);
  const [records, setRecords] = useState<DemoRecords | null>(null);
  const [showProductForm, setShowProductForm] = useState(false);
  const scanHandler = useRef<((code: string) => void) | null>(null);
  const [billingScanNote, setBillingScanNote] = useState<ScanNote | null>(null);
  const [pendingBarcode, setPendingBarcode] = useState("");
  const [returnTo, setReturnTo] = useState<View | null>(null);
  const pendingScan = useRef<{ view: View; code: string } | null>(null);
  const operation = useDemoOperation(
    demoGeneration,
    (generation, products) => { setDemoGeneration(generation); setCatalog(products); },
    () => void reconnectDemo(),
  );
  const demoReady = isDemoMode && backendStatus === "ready";
  const cart = cartState.lines;
  const message = cartState.message;
  const filtered = catalog.filter((product) =>
    `${product.name} ${product.sku} ${product.barcodes?.join(" ") ?? ""} ${product.category}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const itemCount = cart.reduce((total, line) => total + line.quantity, 0);
  const subtotal = money(cartTotal(cart));
  const grossPaise = cart.reduce((total, line) => total + line.pricePaise * line.quantity, 0);
  const discountPaise = grossPaise - cartTotal(cart);
  const hasDiscount = cart.some(line => line.discount);
  const needsSalesperson = hasDiscount && !salespersonName.trim();
  const isCartLocked = saleStatus !== "idle";

  useEffect(() => {
    if (!isDemoMode) return;
    let active = true;
    fetchDemoCatalog().then(snapshot => {
      if (active) {
        setCatalog(snapshot.products);
        setDemoGeneration(snapshot.generation);
        setBackendStatus("ready");
        if (pendingSale.current && pendingSale.current.generation !== snapshot.generation) {
          setSaleStatus("stale");
          setSaleFeedback("Demo data was reset. The earlier sale outcome cannot be recovered; reset sample data to continue.", "error");
        }
      }
    }).catch(() => {
      if (active) setBackendStatus("unavailable");
    });
    return () => { active = false; };
  }, []);

  // Stock history, sales, receipts, returns and transfers follow every catalog change.
  useEffect(() => {
    if (!isDemoMode || backendStatus !== "ready") return;
    let active = true;
    fetchDemoRecords().then(next => {
      if (active) setRecords(next);
    }).catch(() => {
      if (active) setRecords(null);
    });
    return () => { active = false; };
  }, [catalog, demoGeneration, backendStatus]);

  async function reconnectDemo() {
    setBackendStatus("loading");
    try {
      const snapshot = await fetchDemoCatalog();
      setCatalog(snapshot.products);
      setDemoGeneration(snapshot.generation);
      if (pendingSale.current && pendingSale.current.generation !== snapshot.generation) {
        setSaleStatus("stale");
        setSaleFeedback("Demo data was reset. The earlier sale outcome cannot be recovered; reset sample data to continue.", "error");
      }
      setBackendStatus("ready");
    } catch {
      setBackendStatus("unavailable");
    }
  }

  async function resetDemo() {
    if (backendStatus !== "ready" || saleStatus === "submitting" || saleStatus === "resetting" || submissionInFlight.current) return;
    if (operation.busy) return;
    if (!window.confirm(t("Reset all fictional demo stock, sales, receipts, returns, transfers and added products? Any unresolved demo sale will be discarded.", "प्रात्यक्षिकातील सर्व काल्पनिक साठा, विक्री, प्राप्ती, परतावे, हस्तांतरणे आणि जोडलेली उत्पादने पुन्हा सुरुवातीच्या स्थितीत आणायची का? अपूर्ण विक्रीची माहिती काढून टाकली जाईल."))) return;
    submissionInFlight.current = true;
    setSaleStatus("resetting");
    setSaleFeedback("");
    try {
      const snapshot = await resetDemoCatalog();
      setLastSale(null);
      setShowBill(false);
      setBuyerName("");
      setBuyerPhone("");
      setCatalog(snapshot.products);
      setDemoGeneration(snapshot.generation);
      clearPendingDemoSale(sessionStorage);
      dispatchCart({ type: "clear" });
    setDiscountEditor(null);
      pendingSale.current = null;
      setSaleStatus("idle");
      operation.forget();
      operation.clearFeedback();
      setShowProductForm(false);
      setSaleFeedback(t("Fictional demo data reset.", "प्रात्यक्षिकातील काल्पनिक माहिती पुन्हा सुरुवातीच्या स्थितीत आणली आहे."));
    } catch {
      setBackendStatus("unavailable");
      setSaleStatus("blocked");
      setSaleFeedback(t("Could not confirm the reset or clear recovery data. Reconnect and reset sample data to continue.", "माहिती पुन्हा सेट झाल्याची खात्री करता आली नाही किंवा पुनर्प्राप्तीची माहिती काढता आली नाही. पुन्हा जोडा आणि पुढे जाण्यासाठी नमुना माहिती पुन्हा सेट करा."), "error");
    } finally {
      submissionInFlight.current = false;
    }
  }

  async function discardStaleSale() {
    if (saleStatus !== "stale" || backendStatus !== "ready" || !pendingSale.current || submissionInFlight.current) return;
    if (!window.confirm("Discard this unresolved fictional sale? Its earlier outcome cannot be recovered. Current sample stock will not be reset.")) return;
    submissionInFlight.current = true;
    setSaleStatus("submitting");
    try {
      const snapshot = await fetchDemoCatalog();
      if (snapshot.generation === pendingSale.current.generation) throw new Error("The demo generation has not changed.");
      clearPendingDemoSale(sessionStorage);
      pendingSale.current = null;
      setBuyerName("");
      setBuyerPhone("");
      setCatalog(snapshot.products);
      setDemoGeneration(snapshot.generation);
      cartHeading.current?.focus();
      dispatchCart({ type: "clear" });
    setDiscountEditor(null);
      setSaleStatus("idle");
      setSaleFeedback(t("Unresolved fictional sale discarded. Current sample stock was preserved.", "अपूर्ण काल्पनिक विक्री काढून टाकली. सध्याचा नमुना साठा कायम ठेवला आहे."));
    } catch {
      setSaleStatus("stale");
      setSaleFeedback(t("Could not discard the unresolved demo sale. Check the connection and try again.", "अपूर्ण प्रात्यक्षिक विक्री काढता आली नाही. जोडणी तपासा आणि पुन्हा प्रयत्न करा."), "error");
    } finally {
      submissionInFlight.current = false;
    }
  }

  async function completeDemoSale() {
    if (!isDemoMode || backendStatus !== "ready" || !demoGeneration || cart.length === 0 || !["idle", "uncertain"].includes(saleStatus) || submissionInFlight.current) return;
    const wasUncertain = saleStatus === "uncertain";
    const trimmedBuyerName = buyerName.trim();
    const trimmedBuyerPhone = buyerPhone.trim();
    if (!pendingSale.current && needsSalesperson) return;
    const request: DemoSaleRequest = pendingSale.current ?? {
      generation: demoGeneration,
      checkoutId: crypto.randomUUID(),
      branch,
      ...(trimmedBuyerName ? { buyerName: trimmedBuyerName } : {}),
      ...(trimmedBuyerPhone ? { buyerPhone: trimmedBuyerPhone } : {}),
      ...(hasDiscount ? { salespersonName: salespersonName.trim() } : {}),
      lines: cart.map(line => ({ sku: line.sku, quantity: line.quantity, ...(line.discount ? { discount: line.discount } : {}) })),
    };
    if (!pendingSale.current) {
      try {
        writePendingDemoSale(sessionStorage, { request, cart });
      } catch {
        setSaleStatus("blocked");
        setSaleFeedback(t("Could not save demo recovery data. Reset sample data or enable browser session storage.", "प्रात्यक्षिकाची पुनर्प्राप्ती माहिती जतन करता आली नाही. नमुना माहिती पुन्हा सेट करा किंवा ब्राउझरचे सत्र संचयन सुरू करा."), "error");
        return;
      }
    }
    pendingSale.current = request;
    submissionInFlight.current = true;
    setSaleStatus("submitting");
    setSaleFeedback("");
    try {
      const result = await submitDemoSale(request);
      setCatalog(result.products);
      setDemoGeneration(result.generation);
      clearPendingDemoSale(sessionStorage);
      cartHeading.current?.focus();
      dispatchCart({ type: "clear" });
    setDiscountEditor(null);
      pendingSale.current = null;
      setLastSale(result.sale);
      setShowBill(true);
      setBuyerName("");
      setBuyerPhone("");
      setSaleStatus("idle");
      const saleDiscountPaise = result.sale.lines.reduce((total, line) => total + line.discountPaise, 0);
      const discountNote = saleDiscountPaise ? t(` Discount ${money(saleDiscountPaise)} given by ${result.sale.salespersonName}.`, ` ${result.sale.salespersonName} यांनी ${money(saleDiscountPaise)} सूट दिली.`) : "";
      setSaleFeedback(t(`Demo sale completed: ${money(result.sale.totalPaise)} · Bill ${result.sale.invoiceNo} generated.${discountNote} No payment recorded.`, `प्रात्यक्षिक विक्री पूर्ण: ${money(result.sale.totalPaise)} · बिल ${result.sale.invoiceNo} तयार झाले.${discountNote} कोणत्याही देयकाची नोंद झालेली नाही.`));
      if (autoPrintBill) {
        window.setTimeout(() => window.print(), 60);
      }
    } catch (error) {
      const stale = error instanceof DemoApiError && error.demoReset;
      const definitive = error instanceof DemoApiError && (error.definitive || (stale && !wasUncertain));
      setSaleFeedback(error instanceof Error ? error.message : "Could not confirm the demo sale.", "error");
      if (definitive) {
        try {
          clearPendingDemoSale(sessionStorage);
          pendingSale.current = null;
        } catch {
          setSaleStatus("blocked");
          setSaleFeedback(t("Could not clear demo recovery data. Reset sample data to continue.", "प्रात्यक्षिकाची पुनर्प्राप्ती माहिती काढता आली नाही. पुढे जाण्यासाठी नमुना माहिती पुन्हा सेट करा."), "error");
          return;
        }
        try {
          const snapshot = await fetchDemoCatalog();
          setCatalog(snapshot.products);
          setDemoGeneration(snapshot.generation);
          if (stale) setSaleFeedback(t("Demo data changed. Sample stock was refreshed; review the cart and retry.", "प्रात्यक्षिक माहिती बदलली आहे. नमुना साठा अद्ययावत केला आहे; खरेदी यादी तपासून पुन्हा प्रयत्न करा."), "error");
        } catch {
          setBackendStatus("unavailable");
          setSaleFeedback(t("Could not refresh sample stock. Reconnect before retrying.", "नमुना साठा अद्ययावत करता आला नाही. पुन्हा प्रयत्न करण्यापूर्वी जोडणी करा."), "error");
        }
        setSaleStatus("idle");
      } else {
        setSaleStatus(stale ? "stale" : "uncertain");
      }
    } finally {
      submissionInFlight.current = false;
    }
  }

  function changeView(next: View) {
    setView(next);
    setQuery("");
    setBillingScanNote(null);
    operation.clearFeedback();
  }

  function changeBranch(next: Branch) {
    if (isCartLocked || submissionInFlight.current || operation.busy) return;
    operation.clearFeedback();
    if (next === branch) return;
    if (cart.length > 0 && !window.confirm(t("Changing branches will clear the current cart. Continue?", "शाखा बदलल्यास सध्याची खरेदी यादी रिकामी होईल. पुढे जायचे का?"))) return;
    setBranch(next);
    setSaleFeedback("");
    setBuyerName("");
    setBuyerPhone("");
    dispatchCart({ type: "clear" });
    setDiscountEditor(null);
  }

  function startNewCart() {
    if (isCartLocked || submissionInFlight.current) return;
    if (cart.length > 0 && !window.confirm(t("Start a new cart and clear the current one?", "सध्याची खरेदी यादी रिकामी करून नवीन यादी सुरू करायची का?"))) return;
    dispatchCart({ type: "clear" });
    setDiscountEditor(null);
    setBuyerName("");
    setBuyerPhone("");
    setSaleFeedback("");
    changeView("billing");
  }

  /** Routes a scanned code to the current screen. */
  function handleScan(raw: string) {
    if (view === "receiving" || view === "transfers" || view === "returns") {
      scanHandler.current?.(raw);
      return;
    }
    const code = normalizeCode(raw);
    const product = findByCode(catalog, raw);
    if (view === "inventory") {
      setQuery(product?.sku ?? code);
      return;
    }
    if (view !== "billing") return;
    if (!product) {
      setBillingScanNote({ tone: "error", text: t(`No product has the code ${code || raw.trim()}.`, `${code || raw.trim()} या कोडचे उत्पादन सापडले नाही.`), ...(code ? { unknownCode: code } : {}) });
      return;
    }
    if (isCartLocked || submissionInFlight.current) {
      setBillingScanNote({ tone: "error", text: t("Finish or retry the current sale before scanning more items.", "अधिक वस्तू स्कॅन करण्यापूर्वी सध्याची विक्री पूर्ण करा किंवा पुन्हा प्रयत्न करा.") });
      return;
    }
    const inCart = cart.find(line => line.sku === product.sku)?.quantity ?? 0;
    addProduct(product);
    setBillingScanNote(inCart < product.stocks[branch]
      ? { tone: "success", text: t(`Added ${product.name} · ${inCart + 1} in cart`, `${product.name} जोडले · यादीत ${inCart + 1} नग`) }
      : { tone: "error", text: t(`No more ${product.name} in stock at ${branchNames[branch]}.`, `${branchNames[branch]} येथे ${product.name} चा अधिक साठा उपलब्ध नाही.`) });
  }

  useBarcodeScanner(handleScan, ["billing", "inventory", "receiving", "transfers", "returns"].includes(view));

  /** Opens product setup for an unknown scanned code, remembering where to go back to. */
  function addScannedProduct(code: string) {
    setReturnTo(view === "inventory" ? null : view);
    setPendingBarcode(code);
    setShowProductForm(true);
    changeView("inventory");
  }

  async function linkBarcode(code: string, sku: string): Promise<boolean> {
    const linked = await operation.run<DemoProduct>("products/barcodes", { sku, barcode: code }, item => t(`Barcode ${code} linked to ${item.name}. Scanning it now finds this product.`, `${code} बारकोड ${item.name} शी जोडला आहे. आता स्कॅन केल्यावर हे उत्पादन सापडेल.`));
    return Boolean(linked);
  }

  /** After adding a product from a scan, go back to the screen it was scanned on and use it there. */
  function finishAddingProduct(created: DemoProduct | null) {
    const target = returnTo;
    setShowProductForm(false);
    setPendingBarcode("");
    setReturnTo(null);
    if (!target) return;
    if (created && target !== "billing") pendingScan.current = { view: target, code: created.sku };
    // Switch screens without clearing the "product added" confirmation.
    setView(target);
    setQuery("");
    if (created && target === "billing") setBillingScanNote({ tone: "error", text: t(`${created.name} was added with 0 units, so it can't be sold yet. Receive stock first.`, `${created.name} चा साठा ० असल्याने ते अद्याप विकता येणार नाही. आधी साठा स्वीकारा.`) });
  }

  function addProduct(product: CatalogProduct) {
    if (isCartLocked || submissionInFlight.current) return;
    setSaleFeedback("");
    dispatchCart({
      type: "add",
      product: { ...product, stock: product.stocks[branch] },
    });
  }

  function removeOne(sku: string) {
    if (isCartLocked || submissionInFlight.current) return;
    if (cart.length === 1 && cart[0]?.sku === sku && cart[0].quantity === 1) {
      cartHeading.current?.focus();
    }
    dispatchCart({ type: "remove", sku });
  }

  function openDiscount(line: (typeof cart)[number]) {
    if (isCartLocked) return;
    const current = line.discount;
    setDiscountEditor({
      sku: line.sku,
      kind: current?.kind ?? "percent",
      value: current ? (current.kind === "percent" ? String(current.basisPoints / 100) : String(current.paise / 100)) : "",
      error: "",
    });
  }

  function applyDiscount() {
    if (!discountEditor || isCartLocked) return;
    const discount = parseLineDiscount(discountEditor.kind, discountEditor.value);
    const line = cart.find(item => item.sku === discountEditor.sku);
    if (!discount || !line) {
      setDiscountEditor({ ...discountEditor, error: discountEditor.kind === "percent" ? t("Enter a percentage from 0.01 to 100.", "०.०१ ते १०० मधील टक्केवारी भरा.") : t("Enter an amount in rupees, for example 200 or 1,500.", "रुपयांमध्ये रक्कम भरा, उदाहरणार्थ 200 किंवा 1,500.") });
      return;
    }
    try {
      lineDiscountPaise(line.pricePaise * line.quantity, discount);
    } catch (error) {
      setDiscountEditor({ ...discountEditor, error: error instanceof Error ? error.message : "Invalid discount" });
      return;
    }
    dispatchCart({ type: "discount", sku: line.sku, discount });
    setDiscountEditor(null);
  }

  function removeDiscount(sku: string) {
    if (isCartLocked) return;
    dispatchCart({ type: "discount", sku, discount: null });
    setDiscountEditor(null);
  }

  function clearCart() {
    if (isCartLocked || submissionInFlight.current) return;
    cartHeading.current?.focus();
    setBuyerName("");
    setBuyerPhone("");
    dispatchCart({ type: "clear" });
    setDiscountEditor(null);
  }

  function printLastBill() {
    if (!lastSale) return;
    if (!showBill || view !== "billing") {
      setShowBill(true);
      setView("billing");
      window.setTimeout(() => window.print(), 60);
      return;
    }
    window.print();
  }

  const unknownCode = { catalog, onLink: linkBarcode, onAddProduct: addScannedProduct };
  const screenProps = {
    branch, catalog, records, run: operation.run, busy: operation.busy, ready: demoReady,
    setScanHandler: (handler: ((code: string) => void) | null) => {
      scanHandler.current = handler;
      // A product just added from a scan is picked up by the screen it was scanned on.
      if (handler && pendingScan.current?.view === view) {
        const { code } = pendingScan.current;
        pendingScan.current = null;
        handler(code);
      }
    },
    unknownCode,
  };
  const branchLocked = isCartLocked || operation.busy;

  return (
    <LanguageContext.Provider value={locale}>
    <div className="app-shell">
      <a className="skip-link" href="#main-content">{t("Skip to content", "मुख्य मजकुराकडे जा")}</a>
      <aside className="sidebar">
        <button className="shop-name" onClick={() => changeView("overview")} aria-label={t("Sairaj Mobile Store and Electronics, today's overview", "साईराज इलेक्ट्रॉनिक्स, आजचा आढावा")}>
          <span className="brand-mark" aria-hidden="true"><Store size={18} /></span>
          <span><strong>Sairaj Mobile Store &amp; Electronics</strong><small>{t("Owner workspace", "मालक कार्यक्षेत्र")}</small></span>
        </button>
        <nav className="navigation" aria-label={t("Main navigation", "मुख्य मेनू")}>
          {views.map(({ id, label, icon: Icon, group }) => (
            <div key={id} className="nav-item">
              {group && <span className="nav-group" aria-hidden="true">{group}</span>}
              <button
                className={view === id ? "active" : ""}
                aria-current={view === id ? "page" : undefined}
                onClick={() => changeView(id)}
              >
                <Icon size={17} aria-hidden="true" /> {label}
              </button>
            </div>
          ))}
        </nav>
        <div className="sidebar-status" role="status">
          <span className={`status-dot ${isDemoMode && backendStatus === "ready" ? "good" : isDemoMode && backendStatus === "loading" ? "wait" : "off"}`} aria-hidden="true" />
          {isDemoMode
            ? backendStatus === "ready" ? t("Local demo service connected", "स्थानिक प्रात्यक्षिक सेवा जोडलेली आहे") : backendStatus === "loading" ? t("Connecting…", "जोडत आहे…") : t("Demo service offline", "प्रात्यक्षिक सेवा बंद आहे")
            : t("Preview · not connected", "नमुना · जोडलेले नाही")}
        </div>
      </aside>
      <div className="workspace">
      <header className="app-header">
        <div className="header-top">
          <div className="page-context">
            <strong>{views.find(item => item.id === view)?.label}</strong>
            <span><span className={`branch-dot ${branch}`} aria-hidden="true" /> {branchNames[branch]} · {t("Sample data", "नमुना माहिती")}</span>
          </div>
          <div className="header-actions">
            <div className="branch-switch" role="group" aria-label={t("Language", "भाषा")}>
              <button type="button" className={locale === "en" ? "selected" : ""} aria-pressed={locale === "en"} onClick={() => setLocale("en")}>English</button>
              <button type="button" className={locale === "mr" ? "selected" : ""} aria-pressed={locale === "mr"} onClick={() => setLocale("mr")} lang="mr">मराठी</button>
            </div>
            <div className="branch-switch" role="group" aria-label={t("Select branch", "शाखा निवडा")}>
              {(["branch-a", "branch-b"] as const).map(branchId => (
                <button
                  key={branchId}
                  data-branch={branchId}
                  className={branch === branchId ? "selected" : ""}
                  aria-pressed={branch === branchId}
                  aria-label={branch === branchId ? t(`${branchNames[branchId]} (current)`, `${branchNames[branchId]} (सध्याची शाखा)`) : t(`Switch to ${branchNames[branchId]}`, `${branchNames[branchId]} निवडा`)}
                  disabled={branchLocked}
                  onClick={() => changeBranch(branchId)}
                >
                  <span className={`branch-dot ${branchId}`} aria-hidden="true" /> {branchNames[branchId]}
                </button>
              ))}
            </div>
            <button className="button primary" onClick={startNewCart}>
              <Plus size={16} /> {t("New sale", "नवीन विक्री")}
            </button>
          </div>
        </div>
      </header>
      <div className="demo-strip">
        <span>{isDemoMode
          ? backendStatus === "ready"
            ? t("Local demo: fictional data resets when the service stops. No real payments or branch synchronization.", "स्थानिक प्रात्यक्षिक: सेवा बंद झाल्यावर काल्पनिक माहिती पुन्हा सुरुवातीच्या स्थितीत येते. प्रत्यक्ष देयक किंवा शाखांमधील समक्रमण होत नाही.")
            : backendStatus === "loading" ? t("Connecting to the local demo service...", "स्थानिक प्रात्यक्षिक सेवेशी जोडत आहे...") : t("Local demo service unavailable. Checkout is disabled.", "स्थानिक प्रात्यक्षिक सेवा उपलब्ध नाही. विक्री पूर्ण करता येणार नाही.")
          : t("Development preview. Sample data only; checkout and synchronization are not connected.", "विकासाधीन नमुना. केवळ नमुना माहिती; विक्री आणि समक्रमण जोडलेले नाही.")}</span>
        {isDemoMode && backendStatus === "unavailable" && <button className="text-button" onClick={() => void reconnectDemo()}>{t("Retry", "पुन्हा प्रयत्न करा")}</button>}
        {isDemoMode && backendStatus === "ready" && <button className="text-button reset-demo" disabled={saleStatus === "submitting" || saleStatus === "resetting" || operation.busy} onClick={() => void resetDemo()}>{t("Reset sample data", "नमुना माहिती पुन्हा सेट करा")}</button>}
      </div>
      <main className="main" id="main-content" tabIndex={-1}>
          {saleFeedback.text && (
            <div className={`demo-feedback operation-feedback ${saleFeedback.tone}`}>
              <p role={saleFeedback.tone === "error" ? "alert" : "status"}>{saleFeedback.text}</p>
              {saleStatus === "stale" && (
                <button className="text-button" disabled={backendStatus !== "ready"} onClick={() => void discardStaleSale()}>
                  {t("Discard unresolved demo cart", "अपूर्ण प्रात्यक्षिक खरेदी यादी काढून टाका")}
                </button>
              )}
              {lastSale && saleStatus === "idle" && (
                <>
                  <button type="button" className="text-button" onClick={printLastBill}>
                    <Printer size={13} /> {t("Print bill", "बिल छापा")} ({lastSale.invoiceNo})
                  </button>
                  {(!showBill || view !== "billing") && (
                    <button type="button" className="text-button" onClick={() => { setShowBill(true); setView("billing"); }}>
                      {t("Show bill preview", "बिलाचे पूर्वावलोकन दाखवा")}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {operation.feedback && (
            <div className={`demo-feedback operation-feedback ${operation.feedback.tone}`}>
              <p role={operation.feedback.tone === "error" ? "alert" : "status"}>{operation.feedback.message}</p>
            </div>
          )}
          {view === "overview" && <OverviewDashboard catalog={catalog} records={records} ready={demoReady} onNavigate={changeView} />}
          {view === "inventory" && (
            <>
              <div className="page-heading">
                <div>
                  <h1>{t("Inventory", "साठा")}</h1>
                  <p>{t(`Product availability and pricing for ${branchNames[branch]}.`, `${branchNames[branch]} येथील उत्पादनांची उपलब्धता आणि किंमती.`)}</p>
                </div>
                <div className="heading-actions">
                  {demoReady && (
                    <button className="button" aria-expanded={showProductForm} onClick={() => { setPendingBarcode(""); setReturnTo(null); setShowProductForm(!showProductForm); }}>
                      <PackagePlus size={16} /> {t("Add product", "उत्पादन जोडा")}
                    </button>
                  )}
                  <button
                    className="button primary"
                    onClick={startNewCart}
                  >
                    <Plus size={16} /> {t("New cart", "नवीन खरेदी यादी")}
                  </button>
                </div>
              </div>
              {demoReady && showProductForm && (
                <section className="panel form-panel add-product-panel">
                  <h2>{t("Add a product", "उत्पादन जोडा")}</h2>
                  {pendingBarcode && (
                    <p className="form-note scan-origin">
                      {t("New code", "नवीन कोड")} <strong>{pendingBarcode}</strong>{returnTo ? <> · {t(`after saving you'll go back to ${views.find(item => item.id === returnTo)?.label}`, `जतन केल्यानंतर ${views.find(item => item.id === returnTo)?.label} येथे परत जाल`)}</> : null}.
                    </p>
                  )}
                  <ProductForm
                    key={pendingBarcode}
                    initial={{ ...emptyProduct, barcode: pendingBarcode }}
                    busy={operation.busy}
                    submitLabel={t("Create product", "उत्पादन तयार करा")}
                    categories={[...new Set(catalog.map(product => product.category))]}
                    onCancel={() => finishAddingProduct(null)}
                    onSubmit={async product => {
                      const created = await operation.run<DemoProduct>("products", product, item => t(`${item.name} (${item.sku}) added with 0 units at both branches. Use Receive stock to add units.`, `${item.name} (${item.sku}) जोडले. दोन्ही शाखांमध्ये सुरुवातीचा साठा ० आहे. नग जोडण्यासाठी साठा प्राप्ती वापरा.`));
                      if (created) finishAddingProduct(created);
                      return Boolean(created);
                    }}
                  />
                </section>
              )}
              <section className="panel inventory-panel">
                <div className="panel-toolbar">
                  <div>
                    <h2>{t("Products", "उत्पादने")}</h2>
                    <p>
                      {catalog.length} {t("sample products", "नमुना उत्पादने")} · {branchNames[branch]}
                    </p>
                  </div>
                  <label className="search">
                    <Search size={16} />
                    <input
                      placeholder={t("Search products or SKU", "उत्पादन किंवा SKU शोधा")}
                      aria-label={t("Search products or SKU", "उत्पादन किंवा SKU शोधा")}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </label>
                </div>
                <InventoryTable products={filtered} branch={branch} />
              </section>
            </>
          )}
          {view === "billing" && (
            <>
              <div className="page-heading">
                <div>
                  <h1>{t("New cart", "नवीन खरेदी यादी")}</h1>
                  <p>{t(`Browse the catalog for ${branchNames[branch]}.`, `${branchNames[branch]} ची उत्पादन यादी पहा.`)}</p>
                </div>
              </div>
              <div className="billing-layout">
                <section className="panel catalog-panel">
                  <ScanBox label={t("Scan or type a barcode or SKU to add to the cart", "यादीत जोडण्यासाठी बारकोड किंवा SKU स्कॅन करा किंवा टाइप करा")} onScan={handleScan} note={billingScanNote} unknown={demoReady ? unknownCode : undefined} />
                  <div className="panel-toolbar">
                    <div>
                      <h2>{t("Products", "उत्पादने")}</h2>
                      <p>{branchNames[branch]} · {t("Sample catalog", "नमुना उत्पादन यादी")}</p>
                    </div>
                    <label className="search">
                      <Search size={16} />
                      <input
                        placeholder={t("Search products or SKU", "उत्पादन किंवा SKU शोधा")}
                        aria-label={t("Search products or SKU", "उत्पादन किंवा SKU शोधा")}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                    </label>
                  </div>
                  <div className="catalog-list">
                    {filtered.map((product) => (
                      <div className="catalog-row" key={product.sku}>
                        <ProductName product={product} />
                        <div className="catalog-price">
                          <strong>{money(product.pricePaise)}</strong>
                          <small>{product.stocks[branch]} {t("available", "नग उपलब्ध")}</small>
                        </div>
                        <button
                          className="add-button"
                          aria-label={t(`Add ${product.name}`, `${product.name} जोडा`)}
                          title={t(`Add ${product.name}`, `${product.name} जोडा`)}
                          onClick={() => addProduct(product)}
                          disabled={
                            isCartLocked ||
                            product.stocks[branch] <=
                            (cart.find((line) => line.sku === product.sku)
                              ?.quantity ?? 0)
                          }
                        >
                          <Plus size={17} />
                        </button>
                      </div>
                    ))}
                    {filtered.length === 0 && (
                      <div className="empty">
                        {t("No products match your search.", "शोधाशी जुळणारे उत्पादन सापडले नाही.")}
                      </div>
                    )}
                  </div>
                </section>
                <aside className="panel cart-panel">
                  <div className="cart-heading">
                    <div>
                      <h2 ref={cartHeading} tabIndex={-1}>{t("Current cart", "सध्याची खरेदी यादी")}</h2>
                      <p>{branchNames[branch]}</p>
                    </div>
                    <span className="item-count">
                      {itemCount} {t(itemCount === 1 ? "item" : "items", "नग")}
                    </span>
                  </div>
                  <span className="sr-only" aria-live="polite" aria-atomic="true">
                    {itemCount} {t(itemCount === 1 ? "item" : "items", "नग")}, {t("subtotal", "एकूण")} {subtotal}
                  </span>
                  {cart.length === 0 ? (
                    <div className="cart-empty">
                      <span>
                        <ShoppingBag size={21} />
                      </span>
                      <strong>{t("Your cart is empty", "खरेदी यादी रिकामी आहे")}</strong>
                      <p>{t("Products you add will appear here.", "तुम्ही जोडलेली उत्पादने येथे दिसतील.")}</p>
                    </div>
                  ) : (
                    <div className="cart-items">
                      {cart.map((line) => {
                        const product = catalog.find(
                          (entry) => entry.sku === line.sku,
                        );
                        const lineDiscount = lineDiscountPaise(line.pricePaise * line.quantity, line.discount);
                        const editing = discountEditor?.sku === line.sku ? discountEditor : null;
                        return (
                          <div className="cart-line" key={line.sku}>
                          <div className="cart-item">
                            <div className="cart-item-info">
                              <strong>{line.name}</strong>
                              <small>{money(line.pricePaise)} {t("each", "प्रति नग")}</small>
                              {line.discount && (
                                <small className="line-discount">
                                  {t("Discount", "सूट")} {describeDiscount(line.discount)} · −{money(lineDiscount)} · {t("line", "ओळ")} {money(line.pricePaise * line.quantity - lineDiscount)}
                                </small>
                              )}
                              {!editing && (
                                <span className="line-actions">
                                  <button type="button" className="text-button" disabled={isCartLocked} onClick={() => openDiscount(line)}>
                                    {line.discount ? t("Edit discount", "सूट बदला") : t("Add discount", "सूट द्या")}
                                  </button>
                                  {line.discount && (
                                    <button type="button" className="text-button" disabled={isCartLocked} onClick={() => removeDiscount(line.sku)}>
                                      {t("Remove", "काढा")}
                                    </button>
                                  )}
                                </span>
                              )}
                            </div>
                            <div className="quantity">
                              <button
                                aria-label={t(`Remove one ${line.name}`, `${line.name} चा एक नग कमी करा`)}
                                title={t("Remove one", "एक नग कमी करा")}
                                onClick={() => removeOne(line.sku)}
                                disabled={isCartLocked}
                              >
                                <Minus size={13} />
                              </button>
                              <span>{line.quantity}</span>
                              <button
                                aria-label={t(`Add one ${line.name}`, `${line.name} चा एक नग वाढवा`)}
                                title={t("Add one", "एक नग वाढवा")}
                                onClick={() => product && addProduct(product)}
                                disabled={
                                  isCartLocked ||
                                  !product ||
                                  line.quantity >= product.stocks[branch]
                                }
                              >
                                <Plus size={13} />
                              </button>
                            </div>
                          </div>
                          {editing && (
                            <form className="discount-editor" onSubmit={(event) => { event.preventDefault(); applyDiscount(); }}>
                              <div className="segmented" role="group" aria-label={t(`Discount type for ${line.name}`, `${line.name} साठी सूटीचा प्रकार`)}>
                                <button type="button" aria-pressed={editing.kind === "percent"} onClick={() => setDiscountEditor({ ...editing, kind: "percent", error: "" })}>%</button>
                                <button type="button" aria-pressed={editing.kind === "amount"} onClick={() => setDiscountEditor({ ...editing, kind: "amount", error: "" })}>₹</button>
                              </div>
                              <label className="discount-input">
                                <span className="sr-only">{editing.kind === "percent" ? t(`Discount percent for ${line.name}`, `${line.name} साठी सूट टक्के`) : t(`Discount in rupees off the whole ${line.name} line`, `${line.name} च्या संपूर्ण ओळीवर रुपयांमध्ये सूट`)}</span>
                                <input
                                  autoFocus
                                  inputMode="decimal"
                                  placeholder={editing.kind === "percent" ? "10" : "200"}
                                  value={editing.value}
                                  aria-invalid={Boolean(editing.error)}
                                  onChange={(event) => setDiscountEditor({ ...editing, value: event.target.value, error: "" })}
                                />
                                <span aria-hidden="true">{editing.kind === "percent" ? "%" : t("off line", "ओळीवर")}</span>
                              </label>
                              <button type="submit" className="button small primary">{t("Apply", "लागू करा")}</button>
                              <button type="button" className="button small" onClick={() => setDiscountEditor(null)}>{t("Cancel", "रद्द करा")}</button>
                              {editing.error && <p className="error-message" role="alert">{editing.error}</p>}
                            </form>
                          )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {message && (
                    <p className="error-message" role="alert">
                      {message}
                    </p>
                  )}
                  <div className="cart-bottom">
                    {isDemoMode && (
                      <div className="buyer-fields">
                        <label className="buyer-field">
                          <span>{t("Buyer name (optional demo)", "खरेदीदाराचे नाव (प्रात्यक्षिकासाठी, ऐच्छिक)")}</span>
                          <input
                            type="text"
                            autoComplete="name"
                            maxLength={80}
                            placeholder={t("Walk-in Customer (Demo)", "नमुना ग्राहक")}
                            value={buyerName}
                            disabled={isCartLocked}
                            onChange={(event) => setBuyerName(event.target.value)}
                          />
                        </label>
                        <label className="buyer-field">
                          <span>{t("Buyer mobile (optional demo)", "खरेदीदाराचा मोबाइल क्रमांक (प्रात्यक्षिकासाठी, ऐच्छिक)")}</span>
                          <input
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel"
                            maxLength={20}
                            placeholder="90000 00000"
                            value={buyerPhone}
                            disabled={isCartLocked}
                            onChange={(event) => setBuyerPhone(event.target.value)}
                          />
                        </label>
                        {hasDiscount && (
                          <label className="buyer-field">
                            <span>{t("Salesperson giving the discount (required)", "सूट देणाऱ्या विक्रेत्याचे नाव (आवश्यक)")}</span>
                            <input
                              type="text"
                              maxLength={60}
                              value={salespersonName}
                              disabled={isCartLocked}
                              aria-invalid={needsSalesperson}
                              onChange={(event) => setSalespersonName(event.target.value)}
                            />
                            <small>{t("Typed name for tracking in this demo; not proof of who gave it.", "या प्रात्यक्षिकात नोंदीसाठी टाइप केलेले नाव; सूट कोणी दिली याचा पुरावा नाही.")}</small>
                          </label>
                        )}
                        <label className="auto-print-toggle">
                          <input
                            type="checkbox"
                            checked={autoPrintBill}
                            onChange={(event) => setAutoPrintBill(event.target.checked)}
                          />
                          <span>{t("Open print dialog automatically on sale", "विक्रीनंतर छपाईचा पर्याय आपोआप उघडा")}</span>
                        </label>
                      </div>
                    )}
                    {discountPaise > 0 && (
                      <dl className="summary-lines">
                        <div><dt>{t("Items total", "वस्तूंची एकूण किंमत")}</dt><dd>{money(grossPaise)}</dd></div>
                        <div><dt>{t("Discount", "सूट")}</dt><dd>−{money(discountPaise)}</dd></div>
                      </dl>
                    )}
                    <div className="total-line">
                      <span>{discountPaise > 0 ? t("Total", "एकूण देय") : t("Subtotal", "एकूण रक्कम")}</span>
                      <strong>{subtotal}</strong>
                    </div>
                    {isDemoMode ? <button className="button primary checkout-demo" disabled={backendStatus !== "ready" || cart.length === 0 || !["idle", "uncertain"].includes(saleStatus) || (saleStatus === "idle" && needsSalesperson)} onClick={() => void completeDemoSale()}>{saleStatus === "submitting" ? t("Recording...", "नोंद करत आहे...") : saleStatus === "uncertain" ? t("Retry demo sale", "प्रात्यक्षिक विक्रीसाठी पुन्हा प्रयत्न करा") : saleStatus === "stale" || saleStatus === "blocked" ? t("Reset demo to continue", "पुढे जाण्यासाठी प्रात्यक्षिक पुन्हा सेट करा") : t("Complete demo sale", "प्रात्यक्षिक विक्री पूर्ण करा")}</button> : <button className="button checkout" disabled>{t("Checkout unavailable", "विक्री पूर्ण करणे उपलब्ध नाही")}</button>}
                    {isDemoMode && saleStatus === "idle" && needsSalesperson && <p className="error-message">{t("Enter the salesperson's name to complete a discounted sale.", "सूट असलेली विक्री पूर्ण करण्यासाठी विक्रेत्याचे नाव भरा.")}</p>}
                    <p className="cart-note">
                      {isDemoMode ? t("Generates a printable sample bill. No real payment is recorded.", "छापता येणारे नमुना बिल तयार होते. प्रत्यक्ष देयकाची नोंद होत नाही.") : t("No sale or payment will be recorded.", "विक्री किंवा देयकाची नोंद होणार नाही.")}
                    </p>
                    {cart.length > 0 && (
                      <button
                        className="clear-cart"
                        onClick={clearCart}
                        disabled={isCartLocked}
                      >
                        <Trash2 size={14} /> {t("Clear cart", "खरेदी यादी रिकामी करा")}
                      </button>
                    )}
                  </div>
                </aside>
              </div>
            </>
          )}
          {view === "receiving" && <ReceivingView {...screenProps} />}
          {view === "returns" && <ReturnsView {...screenProps} />}
          {view === "transfers" && <TransfersView {...screenProps} />}
          {view === "activity" && <ActivityView branch={branch} records={records} ready={demoReady} />}
          {view === "ai" && <InsightsView {...screenProps} onNavigate={changeView} />}
          {view === "billing" && lastSale && showBill && (
            <DemoInvoiceSheet
              sale={lastSale}
              onPrint={printLastBill}
              onClose={() => setShowBill(false)}
            />
          )}
        </main>
      </div>
    </div>
    </LanguageContext.Provider>
  );
}
