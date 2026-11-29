import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Sparkles } from "lucide-react";
import { PageHeading, Unavailable, useBranchNames, money, type ScreenProps } from "./shared.js";
import { useLanguage } from "../Language.js";
import { ProductForm, emptyProduct, type ProductFormValues } from "./ProductForm.js";
import { ColumnChart, RankedBars, compactRupees } from "./Charts.js";
import { buildInsights, type DemoInsight } from "../../src/demo/insights.js";
import { draftProductFromText } from "../../src/demo/product-draft.js";
import { askDemoAssistant, fetchDemoAnalytics, type AssistantChartData, type DemoAnalytics } from "../../src/demo/operations-client.js";
import type { DemoProduct } from "../../src/demo/store.js";

const sample = "Demo earbuds Pro - Rs 4,999\nWireless earbuds, white, 30 hour battery, USB-C case";
const suggestions = [
  { en: "What were today's sales?", mr: "आज किती विक्री झाली?" },
  { en: "Which item sold the most this month?", mr: "या महिन्यात कोणत्या वस्तूची सर्वाधिक विक्री झाली?" },
  { en: "What is running low at Branch B?", mr: "शाखा ब येथे कोणत्या वस्तूंचा साठा कमी आहे?" },
  { en: "Compare both branches this month", mr: "या महिन्यातील दोन्ही शाखांची तुलना करा" },
  { en: "Show daily sales for the last 7 days", mr: "मागील ७ दिवसांची दैनिक विक्री दाखवा" },
  { en: "How much is our stock worth at Branch A?", mr: "शाखा अ येथील साठ्याचे मूल्य किती आहे?" },
];
const rupees = (value: number) => money(Math.round(value * 100));
const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const longDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });

interface Turn {
  role: "user" | "assistant";
  text: string;
  chart?: AssistantChartData | null;
}

function AnswerChart({ chart }: { chart: AssistantChartData }) {
  const { t } = useLanguage();
  const format = chart.unit === "rupees" ? rupees : (value: number) => `${value.toLocaleString("en-IN")} ${t("units", "नग")}`;
  return <ColumnChart title={chart.title} kind={chart.kind} points={chart.points} format={format} axis={chart.unit === "rupees" ? compactRupees : (value: number) => String(Math.round(value))} labelEvery={chart.points.length > 10 ? 3 : 1} />;
}

export function InsightsView({ branch, catalog, records, run, busy, ready, onNavigate }: ScreenProps & { onNavigate: (view: DemoInsight["action"]) => void }) {
  const { t, locale } = useLanguage();
  const branchNames = useBranchNames();
  const insights = useMemo(() => (records ? buildInsights(catalog, records, branch, locale) : []), [catalog, records, branch, locale]);
  const [analytics, setAnalytics] = useState<DemoAnalytics | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [chatError, setChatError] = useState("");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<{ values: ProductFormValues; missing: (keyof ProductFormValues)[]; key: number } | null>(null);
  const latest = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    fetchDemoAnalytics(branch).then(next => { if (active) setAnalytics(next); }).catch(() => { if (active) setAnalytics(null); });
    return () => { active = false; };
  }, [ready, branch, catalog, records]);

  useEffect(() => { latest.current?.scrollIntoView({ block: "nearest" }); }, [turns, asking]);

  async function ask(text: string) {
    const trimmed = text.trim();
    if (!trimmed || asking) return;
    const conversation = [...turns, { role: "user" as const, text: trimmed }];
    setTurns(conversation);
    setQuestion("");
    setChatError("");
    setAsking(true);
    try {
      const result = await askDemoAssistant(branch, conversation.slice(-10).map(turn => ({ role: turn.role, text: turn.text })));
      setTurns([...conversation, { role: "assistant", text: result.answer, chart: result.chart }]);
    } catch (error) {
      setTurns(turns);
      setQuestion(trimmed);
      setChatError(error instanceof Error ? error.message : "The assistant could not answer. Try again.");
    } finally {
      setAsking(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void ask(question);
  }

  function makeDraft() {
    const result = draftProductFromText(text, catalog.map(product => product.sku));
    const values: ProductFormValues = { ...emptyProduct, name: result.name ?? "", sku: result.sku ?? "", category: result.category ?? "", detail: result.detail ?? "", price: result.pricePaise ? String(result.pricePaise / 100) : "" };
    const missing = (["name", "sku", "category", "detail", "price"] as const).filter(key => !values[key]);
    setDraft({ values, missing: [...missing], key: Date.now() });
  }

  if (!ready) {
    return (
      <>
        <PageHeading title={t("Insights", "विश्लेषण")}>{t("Sales trends, an AI assistant for questions, and things that need attention.", "विक्रीतील कल, प्रश्न विचारण्यासाठी AI सहाय्यक आणि लक्ष देण्याच्या बाबी.")}</PageHeading>
        <Unavailable />
      </>
    );
  }

  return (
    <>
      <PageHeading title={t("Insights", "विश्लेषण")}>{t("Sales trends, an AI assistant for questions, and things that need attention.", "विक्रीतील कल, प्रश्न विचारण्यासाठी AI सहाय्यक आणि लक्ष देण्याच्या बाबी.")}</PageHeading>
      <p className="sample-note">{t("Figures include 30 days of fictional sample sales history plus today's demo activity.", "या आकडेवारीत मागील ३० दिवसांचा काल्पनिक नमुना विक्री इतिहास आणि आजच्या प्रात्यक्षिकातील हालचाली समाविष्ट आहेत.")}</p>

      <section className="assistant" aria-labelledby="assistant-heading">
        <div className="section-heading">
          <h2 id="assistant-heading">{t("Ask about your shop", "दुकानाबद्दल विचारा")}</h2>
          {turns.length > 0 && <button className="text-button" disabled={asking} onClick={() => { setTurns([]); setChatError(""); }}>{t("New conversation", "नवीन संभाषण")}</button>}
        </div>
        <p className="ai-badge"><Sparkles size={15} aria-hidden="true" /> {t("Answers come from Claude AI (Anthropic) using read-only lookups of the fictional demo data. It cannot change anything. Check important figures.", "Claude AI (Anthropic) काल्पनिक प्रात्यक्षिक माहिती केवळ वाचून उत्तरे देते; त्याला माहिती बदलता येत नाही. महत्त्वाची आकडेवारी तपासा. उत्तरे इंग्रजीत असू शकतात.")}</p>
        <div className="chat-log" aria-live="polite">
          {turns.length === 0 && (
            <div className="chat-suggestions">
              <span>{t("Try asking:", "असे विचारून पहा:")}</span>
              {suggestions.map(item => <button key={item.en} type="button" className="chip" disabled={asking} onClick={() => void ask(item[locale])}>{item[locale]}</button>)}
            </div>
          )}
          {turns.map((turn, index) => (
            <div key={index} className={`chat-turn ${turn.role}`}>
              <span className="chat-role">{turn.role === "user" ? t("You", "तुम्ही") : t("Assistant", "सहाय्यक")}</span>
              <p>{turn.text}</p>
              {turn.chart && <AnswerChart chart={turn.chart} />}
            </div>
          ))}
          {asking && <div className="chat-turn assistant pending"><span className="chat-role">{t("Assistant", "सहाय्यक")}</span><p>{t("Looking at the shop data…", "दुकानाची माहिती तपासत आहे…")}</p></div>}
          <div ref={latest} />
        </div>
        {chatError && <p className="error-message" role="alert">{chatError}</p>}
        <form className="chat-form" onSubmit={submit}>
          <label className="sr-only" htmlFor="assistant-question">{t("Question for the assistant", "सहाय्यकाला प्रश्न")}</label>
          <input id="assistant-question" value={question} onChange={event => setQuestion(event.target.value)} maxLength={2000} placeholder={t("Ask about sales, best sellers or stock…", "विक्री, सर्वाधिक विक्री होणारी उत्पादने किंवा साठ्याबद्दल विचारा…")} disabled={asking} />
          <button className="button primary" disabled={asking || !question.trim()}>{asking ? t("Asking…", "विचारत आहे…") : t("Ask", "विचारा")}</button>
        </form>
      </section>

      <section aria-labelledby="charts-heading">
        <div className="section-heading"><h2 id="charts-heading">{t(`Sales at ${branchNames[branch]}`, `${branchNames[branch]} येथील विक्री`)}</h2></div>
        {!analytics ? <div className="empty">{t("Loading charts…", "आलेख उघडत आहेत…")}</div> : (
          <div className="chart-grid">
            <div className="chart-card wide">
              <h3>{t("Daily sales, last 30 days", "मागील ३० दिवसांची दैनिक विक्री")}</h3>
              <ColumnChart title={t(`Daily sales at ${branchNames[branch]}, last 30 days`, `${branchNames[branch]} येथील मागील ३० दिवसांची दैनिक विक्री`)} points={analytics.daily.map(day => ({ label: shortDate(day.date), detail: `${longDate(day.date)} · ${day.bills} ${t("bills", "बिले")}`, value: day.totalPaise / 100 }))} format={rupees} labelEvery={5} />
            </div>
            <div className="chart-card">
              <h3>{t("Top sellers this month (units)", "या महिन्यात सर्वाधिक विक्री झालेली उत्पादने (नग)")}</h3>
              <RankedBars title={t("Top sellers this month by units", "या महिन्यात सर्वाधिक विक्री झालेली उत्पादने (नग)")} rows={analytics.topThisMonth.map(item => ({ label: item.name, value: item.units, detail: `${item.name}, ${money(item.revenuePaise)}` }))} format={value => `${value} ${t("units", "नग")}`} />
            </div>
            <div className="chart-card">
              <h3>{t("Sales by category this month", "या महिन्यात प्रकारानुसार विक्री")}</h3>
              <RankedBars title={t("Sales by category this month", "या महिन्यात प्रकारानुसार विक्री")} rows={analytics.categoriesThisMonth.map(item => ({ label: item.category, value: item.revenuePaise / 100 }))} format={compactRupees} />
            </div>
            <div className="chart-card">
              <h3>{t("Branches this month", "या महिन्यात शाखांनुसार विक्री")}</h3>
              <RankedBars title={t("Sales by branch this month", "या महिन्यात शाखांनुसार विक्री")} rows={analytics.branchesThisMonth.map(item => ({ label: item.branch === "Branch A" ? branchNames["branch-a"] : item.branch === "Branch B" ? branchNames["branch-b"] : item.branch, value: item.totalPaise / 100, color: item.branch === "Branch A" ? "#4f46e5" : "#d97706", detail: `${item.branch}, ${item.bills} ${t("bills", "बिले")}` }))} format={compactRupees} />
            </div>
            <div className="chart-card stat">
              <h3>{t(`Stock value at ${branchNames[branch]}`, `${branchNames[branch]} येथील साठ्याचे मूल्य`)}</h3>
              <strong>{money(analytics.stockValuePaise)}</strong>
              <small>{t("at selling price", "विक्री किंमतीनुसार")}</small>
            </div>
          </div>
        )}
      </section>

      <div className="screen-grid">
        <section className="form-panel" aria-labelledby="attention-heading">
          <h2 id="attention-heading">{t(`Needs attention at ${branchNames[branch]}`, `${branchNames[branch]} येथे लक्ष देण्याच्या बाबी`)}</h2>
          {insights.length === 0 && <div className="empty">{t("Nothing needs attention right now.", "सध्या लक्ष देण्याजोगी बाब नाही.")}</div>}
          <div className="insight-list">
            {insights.map(item => (
              <article key={item.id} className="insight">
                <span className="insight-rule">{t("Rule", "नियम")}: {item.rule}</span>
                <h3>{item.title}</h3>
                <p>{item.evidence}</p>
                <button className="text-button" onClick={() => onNavigate(item.action)}>{t(`Open ${item.action}`, "संबंधित पान उघडा")}</button>
              </article>
            ))}
          </div>
          <p className="form-note">{t("Simple, explainable rules – a pattern to review, not proof of a problem.", "सोप्या, स्पष्ट नियमांवर आधारित तपासण्याजोगा कल; समस्येचा पुरावा नाही.")}</p>
        </section>
        <section className="form-panel" aria-labelledby="draft-heading">
          <h2 id="draft-heading">{t("Draft a product from a description", "वर्णनातून उत्पादनाचा मसुदा तयार करा")}</h2>
          <p className="form-note">{t("Rule-based helper, no AI model: it pulls out the name, category, price, storage and colour it can find.", "नियमांवर आधारित मदतनीस, AI नाही: नाव, प्रकार, किंमत, स्टोरेज आणि रंग सापडल्यास वेगळे काढतो. इंग्रजी वर्णन वापरा.")}</p>
          <label className="form-field">
            <span>{t("Paste a supplier description", "पुरवठादाराचे वर्णन येथे पेस्ट करा")}</span>
            <textarea rows={4} maxLength={1000} value={text} onChange={event => setText(event.target.value)} placeholder={sample} />
          </label>
          <div className="form-actions">
            <button type="button" className="button" onClick={() => setText(sample)}>{t("Use sample text", "नमुना मजकूर वापरा")}</button>
            <button type="button" className="button primary" disabled={!text.trim()} onClick={makeDraft}>{t("Create draft", "मसुदा तयार करा")}</button>
          </div>
          {draft && (
            <div className="draft-box">
              <p className="form-note">{t("Draft only. Check and correct every field. Nothing is saved until you approve.", "हा फक्त मसुदा आहे. प्रत्येक रकाना तपासून दुरुस्त करा. मंजुरी दिल्याशिवाय काहीही जतन होत नाही.")}</p>
              <ProductForm key={draft.key} initial={draft.values} missing={draft.missing} busy={busy} submitLabel={t("Approve and create product", "मंजूर करून उत्पादन तयार करा")}
                categories={[...new Set(catalog.map(product => product.category))]}
                onCancel={() => setDraft(null)}
                onSubmit={async product => {
                  const created = await run<DemoProduct>("products", product, item => `${item.name} (${item.sku}) created from the approved draft with 0 units. Receive stock to add units.`);
                  if (created) setDraft(null);
                  return Boolean(created);
                }} />
            </div>
          )}
        </section>
      </div>
    </>
  );
}
