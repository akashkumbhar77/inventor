import { useEffect, useState } from "react";
import { ArrowRight, Minus, TrendingDown, TrendingUp } from "lucide-react";
import { RankedBars, StackedColumnChart, compactRupees, type StackSeries } from "./Charts.js";
import { money, time, useBranchNames } from "./shared.js";
import { useLanguage } from "../Language.js";
import { fetchDemoOverview, type DemoOverview, type OverviewPeriod, type OverviewScope } from "../../src/demo/operations-client.js";
import type { Branch, DemoProduct, DemoRecords } from "../../src/demo/store.js";

/** Chart colours: darker than the header dots so bars meet 3:1 against white (5.3:1 and 3.6:1). */
export const branchChartColor: Record<Branch, string> = { "branch-a": "#4f46e5", "branch-b": "#d97706" };
const branches = ["branch-a", "branch-b"] as const;
const wholeRupees = (value: number) => `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const longDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });

type View = "receiving" | "activity" | "inventory";

function Change({ current, previous, compared }: { current: number; previous: number; compared: string }) {
  const { t } = useLanguage();
  if (previous === 0) {
    return <small className="kpi-change flat">{current === 0 ? t("No sales in either period", "दोन्ही कालावधीत विक्री नाही") : t(`Nothing to compare ${compared}`, `तुलनेसाठी आधीची विक्री नाही`)}</small>;
  }
  const percent = Math.round(((current - previous) / previous) * 100);
  const direction = percent > 0 ? "up" : percent < 0 ? "down" : "flat";
  const Icon = direction === "up" ? TrendingUp : direction === "down" ? TrendingDown : Minus;
  // The sign and arrow carry the meaning; colour only reinforces it.
  return (
    <small className={`kpi-change ${direction}`}>
      <Icon size={14} aria-hidden="true" /> {percent > 0 ? "+" : ""}{percent}% {compared}
    </small>
  );
}

/** Owner's bird's-eye view: sales against the previous period, the 30-day trend by branch, rankings, stock and recent activity. */
export function OverviewDashboard({ catalog, records, ready, onNavigate }: { catalog: DemoProduct[]; records: DemoRecords | null; ready: boolean; onNavigate: (view: View) => void }) {
  const { t, locale } = useLanguage();
  const branchNames = useBranchNames();
  const [scope, setScope] = useState<OverviewScope>("both");
  const [period, setPeriod] = useState<OverviewPeriod>("last_7_days");
  const [overview, setOverview] = useState<DemoOverview | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    setFailed(false);
    fetchDemoOverview(scope, period)
      .then(next => { if (active) setOverview(next); })
      .catch(() => { if (active) { setOverview(null); setFailed(true); } });
    return () => { active = false; };
  }, [ready, scope, period, catalog, records]);

  const inScope: readonly Branch[] = scope === "both" ? branches : [scope];
  const scopeLabel = scope === "both" ? t("Both branches", "दोन्ही शाखा") : branchNames[scope];
  const periodLabel = { today: t("Today so far", "आज आतापर्यंत"), last_7_days: t("Last 7 days", "मागील ७ दिवस"), last_30_days: t("Last 30 days", "मागील ३० दिवस") }[period];
  const compared = { today: t("vs yesterday at this time", "काल याच वेळेच्या तुलनेत"), last_7_days: t("vs previous 7 days", "आधीच्या ७ दिवसांच्या तुलनेत"), last_30_days: t("vs previous 30 days", "आधीच्या ३० दिवसांच्या तुलनेत") }[period];

  // Stock comes from the catalog the screen already has, so it also works without the demo service.
  const stockRows = catalog.flatMap(product => inScope.map(branch => ({ product, branch, stock: product.stocks[branch] })));
  const stockValuePaise = stockRows.reduce((sum, row) => sum + row.stock * row.product.pricePaise, 0);
  const stockUnits = stockRows.reduce((sum, row) => sum + row.stock, 0);
  const lowRows = stockRows.filter(row => row.stock <= row.product.reorder).sort((first, second) => first.stock - second.stock);
  const outOfStock = lowRows.filter(row => row.stock === 0).length;
  const movements = records?.movements.filter(move => inScope.includes(move.branch)).slice(0, 6) ?? [];
  const inTransit = records?.transfers.filter(item => item.status === "in-transit").reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  const series: StackSeries[] = inScope.map(branch => ({ name: branchNames[branch], color: branchChartColor[branch] }));
  const periodTotal = overview?.byBranch.reduce((sum, item) => sum + item.totalPaise, 0) ?? 0;

  return (
    <>
      <div className="page-heading">
        <div>
          <p>{new Date().toLocaleDateString(locale === "mr" ? "mr-IN" : "en-IN", { weekday: "long", day: "numeric", month: "long" })} · {scopeLabel}</p>
          <h1>{t("Business overview", "व्यवसायाचा आढावा")}</h1>
        </div>
        <div className="overview-controls">
          <div className="segmented" role="group" aria-label={t("Branches shown", "दाखवलेल्या शाखा")}>
            {(["both", ...branches] as const).map(item => (
              <button key={item} type="button" aria-pressed={scope === item} onClick={() => setScope(item)}>
                {item === "both" ? t("Both branches", "दोन्ही शाखा") : branchNames[item]}
              </button>
            ))}
          </div>
          <div className="segmented" role="group" aria-label={t("Period", "कालावधी")}>
            {(["today", "last_7_days", "last_30_days"] as const).map(item => (
              <button key={item} type="button" aria-pressed={period === item} onClick={() => setPeriod(item)}>
                {{ today: t("Today", "आज"), last_7_days: t("7 days", "७ दिवस"), last_30_days: t("30 days", "३० दिवस") }[item]}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="sample-note overview-note">
        {t("Fictional figures: 30 days of sample sales history plus today's demo activity. Both branches are read from one local demo service, so there is no real synchronization or sync delay to show.",
          "काल्पनिक आकडेवारी: ३० दिवसांचा नमुना विक्री इतिहास आणि आजच्या प्रात्यक्षिकातील हालचाली. दोन्ही शाखांची माहिती एकाच स्थानिक प्रात्यक्षिक सेवेतून येते; त्यामुळे प्रत्यक्ष समक्रमण किंवा त्यातील विलंब दाखवला जात नाही.")}
      </p>

      <section className="kpi-grid" aria-label={t(`${periodLabel}, ${scopeLabel}`, `${periodLabel}, ${scopeLabel}`)}>
        <div className="kpi">
          <span>{t("Sales", "विक्री")} · {periodLabel}</span>
          <strong>{overview ? money(overview.current.totalPaise) : "—"}</strong>
          {overview && <Change current={overview.current.totalPaise} previous={overview.previous.totalPaise} compared={compared} />}
        </div>
        <div className="kpi">
          <span>{t("Bills", "बिले")}</span>
          <strong>{overview ? overview.current.bills : "—"}</strong>
          {overview && <small>{t(`Average bill ${money(overview.current.averageBillPaise)}`, `सरासरी बिल ${money(overview.current.averageBillPaise)}`)}</small>}
        </div>
        <div className="kpi">
          <span>{t("Units sold", "विकलेले नग")}</span>
          <strong>{overview ? overview.current.units : "—"}</strong>
          {overview && <Change current={overview.current.units} previous={overview.previous.units} compared={compared} />}
        </div>
        <div className="kpi">
          <span>{t("Stock value", "साठ्याचे मूल्य")}</span>
          <strong>{money(stockValuePaise)}</strong>
          <small>{t(`${stockUnits} units, at selling price`, `${stockUnits} नग, विक्री किंमतीनुसार`)}</small>
        </div>
        <div className="kpi">
          <span>{t("Needs restock", "साठा भरणे आवश्यक")}</span>
          <strong className={lowRows.length ? "warn" : ""}>{lowRows.length}</strong>
          <small>{t(`${outOfStock} out of stock · ${inTransit} units in transit`, `${outOfStock} संपलेले · ${inTransit} नग वाहतुकीत`)}</small>
        </div>
      </section>

      {!ready ? (
        <div className="panel empty">{t("Sales charts work in local demo mode. Start it with", "विक्रीचे आलेख स्थानिक प्रात्यक्षिकात उपलब्ध आहेत. सुरू करण्यासाठी वापरा:")} <code>npm run demo</code>.</div>
      ) : failed ? (
        <div className="demo-feedback operation-feedback error"><p role="alert">{t("Could not load the sales overview from the local demo service.", "स्थानिक प्रात्यक्षिक सेवेतून विक्रीचा आढावा मिळाला नाही.")}</p></div>
      ) : !overview ? (
        <div className="empty">{t("Loading the overview…", "आढावा उघडत आहे…")}</div>
      ) : (
        <div className="chart-grid">
          <div className="chart-card wide">
            <h2 className="chart-title">{t(`Daily sales, last 30 days · ${scopeLabel}`, `मागील ३० दिवसांची दैनिक विक्री · ${scopeLabel}`)}</h2>
            <StackedColumnChart
              title={t(`Daily sales, last 30 days, ${scopeLabel}`, `मागील ३० दिवसांची दैनिक विक्री, ${scopeLabel}`)}
              series={series}
              labelEvery={5}
              format={wholeRupees}
              points={overview.daily.map(day => {
                const values = inScope.map(branch => (branch === "branch-a" ? day.branchAPaise : day.branchBPaise) / 100);
                const bills = inScope.reduce((sum, branch) => sum + (branch === "branch-a" ? day.branchABills : day.branchBBills), 0);
                return { label: shortDate(day.date), detail: `${longDate(day.date)} · ${bills} ${t("bills", "बिले")}`, values };
              })}
            />
          </div>
          <div className="chart-card">
            <h2 className="chart-title">{t(`Branches · ${periodLabel}`, `शाखा · ${periodLabel}`)}</h2>
            <RankedBars
              title={t(`Sales by branch, ${periodLabel}`, `शाखांनुसार विक्री, ${periodLabel}`)}
              format={wholeRupees}
              rows={overview.byBranch.filter(item => item.totalPaise > 0).map(item => ({
                label: branchNames[item.branch],
                value: item.totalPaise / 100,
                color: branchChartColor[item.branch],
                detail: t(`${branchNames[item.branch]}, ${item.bills} bills, ${periodTotal ? Math.round((item.totalPaise / periodTotal) * 100) : 0}% of sales`, `${branchNames[item.branch]}, ${item.bills} बिले, विक्रीचा ${periodTotal ? Math.round((item.totalPaise / periodTotal) * 100) : 0}%`),
              }))}
            />
          </div>
          <div className="chart-card">
            <h2 className="chart-title">{t(`Top products by sales · ${periodLabel}`, `सर्वाधिक विक्रीची उत्पादने · ${periodLabel}`)}</h2>
            <RankedBars title={t(`Top products by sales value, ${periodLabel}`, `विक्री मूल्यानुसार सर्वाधिक विक्रीची उत्पादने, ${periodLabel}`)} format={compactRupees} rows={overview.topProducts.map(item => ({ label: item.name, value: item.revenuePaise / 100, detail: `${item.name}, ${item.units} ${t("units", "नग")}` }))} />
          </div>
          <div className="chart-card">
            <h2 className="chart-title">{t(`Categories · ${periodLabel}`, `प्रकार · ${periodLabel}`)}</h2>
            <RankedBars title={t(`Sales by category, ${periodLabel}`, `प्रकारानुसार विक्री, ${periodLabel}`)} format={compactRupees} rows={overview.categories.map(item => ({ label: item.category, value: item.revenuePaise / 100, detail: `${item.category}, ${item.units} ${t("units", "नग")}` }))} />
          </div>
        </div>
      )}

      <div className="ledger-columns">
        <section aria-labelledby="restock-heading">
          <div className="section-heading">
            <h2 id="restock-heading">{t("Needs restock", "साठा भरणे आवश्यक")}</h2>
            <button className="text-button" onClick={() => onNavigate("inventory")}>{t("See all inventory", "संपूर्ण साठा पहा")} <ArrowRight size={14} /></button>
          </div>
          <div className="table-scroll">
            <table className="ledger compact">
              <thead><tr><th>{t("Product", "उत्पादन")}</th><th>{t("Branch", "शाखा")}</th><th>{t("Left", "शिल्लक")}</th><th>{t("Reorder at", "पुन्हा मागवण्याची मर्यादा")}</th><th><span className="sr-only">{t("Action", "कृती")}</span></th></tr></thead>
              <tbody>
                {lowRows.slice(0, 8).map(row => (
                  <tr key={`${row.product.sku}-${row.branch}`}>
                    <td><strong>{row.product.name}</strong><small className="row-note">{row.product.detail}</small></td>
                    <td><span className={`branch-dot ${row.branch}`} aria-hidden="true" /> {branchNames[row.branch]}</td>
                    <td className={`number ${row.stock === 0 ? "out" : "warn"}`}>{row.stock === 0 ? t("0 · out", "० · संपले") : row.stock}</td>
                    <td className="number">{row.product.reorder}</td>
                    <td className="row-end">{ready && <button className="text-button" onClick={() => onNavigate("receiving")}>{t("Receive", "साठा स्वीकारा")}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {lowRows.length === 0 && <div className="empty">{t("Everything is above its reorder level.", "सर्व उत्पादनांचा साठा पुन्हा मागवण्याच्या मर्यादेपेक्षा जास्त आहे.")}</div>}
            {lowRows.length > 8 && <p className="form-note">{t(`${lowRows.length - 8} more in Inventory.`, `आणखी ${lowRows.length - 8} साठा पानावर.`)}</p>}
          </div>
        </section>
        <section aria-labelledby="ledger-heading">
          <div className="section-heading">
            <h2 id="ledger-heading">{t("Recent stock activity", "साठ्यातील अलीकडील हालचाली")}</h2>
            {ready && <button className="text-button" onClick={() => onNavigate("activity")}>{t("View all", "सर्व पहा")} <ArrowRight size={14} /></button>}
          </div>
          <div className="table-scroll">
            <table className="ledger compact">
              <thead><tr><th>{t("Time", "वेळ")}</th><th>{t("Entry", "नोंद")}</th><th>{t("Units", "नग")}</th></tr></thead>
              <tbody>
                {movements.map(move => (
                  <tr key={move.id}>
                    <td className="number">{time(move.at)}</td>
                    <td><span className={`branch-dot ${move.branch}`} aria-hidden="true" /> <span className="sr-only">{branchNames[move.branch]}: </span>{move.reference} · {move.name}</td>
                    <td className={`number ${move.change > 0 ? "good" : ""}`}>{move.change > 0 ? `+${move.change}` : move.change}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {movements.length === 0 && <div className="empty">{ready ? t("No stock changes since the demo started. Make a sale or receive stock.", "प्रात्यक्षिक सुरू झाल्यापासून साठ्यात बदल नाही. विक्री करा किंवा साठा स्वीकारा.") : t("Start the local demo to see stock changes.", "साठ्यातील बदल पाहण्यासाठी स्थानिक प्रात्यक्षिक सुरू करा.")}</div>}
          </div>
        </section>
      </div>
    </>
  );
}
