import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Mic, Sparkles, Square, Volume2 } from "lucide-react";
import { PageHeading, Unavailable, useBranchNames, money, type ScreenProps } from "./shared.js";
import { useLanguage } from "../Language.js";
import { ProductForm, emptyProduct, type ProductFormValues } from "./ProductForm.js";
import { ColumnChart, Heatmap, RankedBars, compactRupees } from "./Charts.js";
import { buildInsights, type DemoInsight } from "../../src/demo/insights.js";
import { draftProductFromText } from "../../src/demo/product-draft.js";
import { askDemoAssistant, fetchDemoAnalytics, speakDemoAnswer, transcribeDemoQuestion, type AssistantChartData, type DemoAnalytics } from "../../src/demo/operations-client.js";
import type { DemoProduct } from "../../src/demo/store.js";
import { maxSpeechSeconds, maxSpokenCharacters } from "../../src/demo/speech.js";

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

const canRecord = typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";

// Weekday 0 is Monday; 6 January 2020 was a Monday.
const weekdayName = (weekday: number, locale: "en" | "mr", style: "short" | "long") => new Date(2020, 0, 6 + weekday).toLocaleDateString(locale === "mr" ? "mr-IN" : "en-IN", { weekday: style });
const marathiNumber = (value: number) => value.toLocaleString("mr-IN");
const twelve = (hour: number) => hour % 12 || 12;
const marathiPart = (hour: number) => (hour < 12 ? "सकाळी" : hour < 16 ? "दुपारी" : hour < 20 ? "संध्याकाळी" : "रात्री");
/** "10 am" / "सकाळी १०". */
const clock = (hour: number, locale: "en" | "mr") => locale === "mr" ? `${marathiPart(hour)} ${marathiNumber(twelve(hour))}` : `${twelve(hour)} ${hour % 24 < 12 ? "am" : "pm"}`;
/** "6–7 pm", "11 am–12 pm"; in Marathi "संध्याकाळी ६–७". */
function hourSlot(hour: number, locale: "en" | "mr"): string {
  if (locale === "mr") return `${marathiPart(hour)} ${marathiNumber(twelve(hour))}–${marathiNumber(twelve(hour + 1))}`;
  const sameHalf = (hour < 12) === ((hour + 1) % 24 < 12);
  return sameHalf ? `${twelve(hour)}–${clock(hour + 1, locale)}` : `${clock(hour, locale)}–${clock(hour + 1, locale)}`;
}

/** Also used by the owner app on synced data. */
export function BusyHours({ data, branchName }: { data: DemoAnalytics["busyHours"]; branchName: string }) {
  const { t, locale } = useLanguage();
  const weeks = Math.round(data.days / 7);
  if (!data.busiestHour || !data.quietestHour || !data.busiestDay) return <div className="empty">{t("No sales yet to show busy hours.", "गर्दीच्या वेळा दाखवण्यासाठी अजून विक्री नाही.")}</div>;
  const slot = (item: { weekday: number; hour: number }) => `${weekdayName(item.weekday, locale, "long")}, ${hourSlot(item.hour, locale)}`;
  const billsText = (bills: number) => t(`${bills} bill${bills === 1 ? "" : "s"} in the last ${weeks} weeks`, `मागील ${marathiNumber(weeks)} आठवड्यांत ${marathiNumber(bills)} बिले`);
  const first = data.hours[0] ?? 0;
  const closing = (data.hours[data.hours.length - 1] ?? 0) + 1;
  return (
    <>
      <ul className="heatmap-headline">
        <li><strong>{t("Busiest time:", "सर्वाधिक गर्दीची वेळ:")}</strong> {hourSlot(data.busiestHour.hour, locale)} ({billsText(data.busiestHour.bills)}). {t("Keep extra help at the counter then.", "त्या वेळी काउंटरवर जास्त मदत ठेवा.")}</li>
        <li><strong>{t("Busiest day:", "सर्वाधिक गर्दीचा वार:")}</strong> {weekdayName(data.busiestDay.weekday, locale, "long")} ({billsText(data.busiestDay.bills)}).</li>
        <li><strong>{t("Quietest time:", "सर्वात कमी गर्दीची वेळ:")}</strong> {hourSlot(data.quietestHour.hour, locale)} ({billsText(data.quietestHour.bills)}). {t("A good time to receive stock or count items.", "माल स्वीकारण्यासाठी किंवा मोजणीसाठी चांगली वेळ.")}</li>
      </ul>
      <Heatmap
        title={t(`Bills per weekday and hour at ${branchName}, last ${weeks} weeks`, `${branchName} येथे वार आणि तासानुसार बिले, मागील ${marathiNumber(weeks)} आठवडे`)}
        rows={Array.from({ length: 7 }, (_, weekday) => weekdayName(weekday, locale, "short"))}
        columns={data.hours.map(hour => locale === "mr" ? marathiNumber(hour % 12 || 12) : String(hour % 12 || 12))}
        values={data.bills}
        describe={(row, column) => `${slot({ weekday: row, hour: data.hours[column] ?? first })}: ${billsText(data.bills[row]?.[column] ?? 0)}`}
        columnsCaption={t(`Hour of the day, ${clock(first, "en")} to ${clock(closing, "en")}`, `दिवसातील तास, ${clock(first, "mr")} ते ${clock(closing, "mr")}`)}
      />
    </>
  );
}

interface Turn {
  role: "user" | "assistant";
  text: string;
  chart?: AssistantChartData | null;
}

export function AnswerChart({ chart }: { chart: AssistantChartData }) {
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
  const [voice, setVoice] = useState<"idle" | "recording" | "hearing">("idle");
  const recording = useRef<MediaRecorder | null>(null);
  const askLatest = useRef<(text: string, spoken: boolean) => Promise<void>>(async () => {});
  const [reading, setReading] = useState<{ index: number; playing: boolean } | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const readRequest = useRef(0);

  function stopReading() {
    readRequest.current += 1;
    player.current?.pause();
    player.current = null;
    setReading(null);
  }

  async function readAloud(index: number, text: string) {
    stopReading();
    const request = readRequest.current;
    setReading({ index, playing: false });
    try {
      const url = URL.createObjectURL(await speakDemoAnswer(text));
      if (request !== readRequest.current) { URL.revokeObjectURL(url); return; }
      const audio = new Audio(url);
      const finish = () => { URL.revokeObjectURL(url); if (player.current === audio) { player.current = null; setReading(null); } };
      audio.onended = finish;
      audio.onpause = finish;
      player.current = audio;
      await audio.play();
      setReading({ index, playing: true });
    } catch (error) {
      if (request !== readRequest.current) return;
      setReading(null);
      setChatError(error instanceof Error && error.name !== "NotAllowedError" ? error.message : t("The answer could not be played. Tap Listen to try again.", "उत्तर ऐकवता आले नाही. पुन्हा प्रयत्नासाठी ऐका वर टॅप करा."));
    }
  }

  // Never leave the microphone open or keep talking after leaving the screen or switching branch.
  useEffect(() => () => {
    const recorder = recording.current;
    recording.current = null;
    recorder?.stop();
    readRequest.current += 1;
    player.current?.pause();
  }, [branch]);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    fetchDemoAnalytics(branch).then(next => { if (active) setAnalytics(next); }).catch(() => { if (active) setAnalytics(null); });
    return () => { active = false; };
  }, [ready, branch, catalog, records]);

  useEffect(() => { latest.current?.scrollIntoView({ block: "nearest" }); }, [turns, asking]);

  /** A spoken question gets its answer read aloud too. */
  async function ask(text: string, spoken = false) {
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
      if (spoken && result.answer.length <= maxSpokenCharacters) void readAloud(conversation.length, result.answer);
    } catch (error) {
      setTurns(turns);
      setQuestion(trimmed);
      setChatError(error instanceof Error ? error.message : "The assistant could not answer. Try again.");
    } finally {
      setAsking(false);
    }
  }

  askLatest.current = ask;

  async function toggleRecording() {
    if (recording.current) { recording.current.stop(); return; }
    setChatError("");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      setChatError(name === "NotAllowedError" ? t("Microphone permission was refused. Allow the microphone and try again.", "मायक्रोफोन वापरण्याची परवानगी नाकारली. परवानगी द्या आणि पुन्हा प्रयत्न करा.")
        : name === "NotFoundError" ? t("No microphone was found.", "मायक्रोफोन सापडला नाही.")
        : t("The microphone could not be started. Type the question instead.", "मायक्रोफोन सुरू झाला नाही. प्रश्न टाइप करा."));
      return;
    }
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const limit = window.setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, maxSpeechSeconds * 1000);
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => {
      window.clearTimeout(limit);
      stream.getTracks().forEach(track => track.stop());
      const cancelled = recording.current !== recorder;
      recording.current = null;
      setVoice("idle");
      if (cancelled || !chunks.length) return;
      setVoice("hearing");
      transcribeDemoQuestion(new Blob(chunks, { type: recorder.mimeType }))
        .then(heard => heard ? askLatest.current(heard, true) : setChatError(t("Nothing was heard. Tap Speak and try again.", "काहीही ऐकू आले नाही. बोला वर टॅप करून पुन्हा प्रयत्न करा.")))
        .catch((error: unknown) => setChatError(error instanceof Error ? error.message : t("Your question could not be heard. Type it instead.", "प्रश्न ऐकू आला नाही. तो टाइप करा.")))
        .finally(() => setVoice("idle"));
    };
    recording.current = recorder;
    recorder.start();
    setVoice("recording");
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
        <p className="ai-badge"><Sparkles size={15} aria-hidden="true" /> {t("Answers come from Claude AI (Anthropic) using read-only lookups of the fictional demo data. It cannot change anything. Check important figures. Spoken questions and answers read aloud go through Sarvam AI (speech to text and text to speech).", "Claude AI (Anthropic) काल्पनिक प्रात्यक्षिक माहिती केवळ वाचून उत्तरे देते; त्याला माहिती बदलता येत नाही. महत्त्वाची आकडेवारी तपासा. बोलून विचारलेले प्रश्न आणि मोठ्याने वाचलेली उत्तरे Sarvam AI मार्फत जातात.")}</p>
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
              {turn.role === "assistant" && turn.text.length <= maxSpokenCharacters && (
                <button type="button" className="text-button" aria-pressed={reading?.index === index} onClick={() => (reading?.index === index ? stopReading() : void readAloud(index, turn.text))}>
                  {reading?.index === index ? <Square size={16} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
                  {reading?.index !== index ? t("Listen", "ऐका") : reading.playing ? t("Stop", "थांबवा") : t("Getting audio…", "आवाज तयार होत आहे…")}
                </button>
              )}
            </div>
          ))}
          {asking && <div className="chat-turn assistant pending"><span className="chat-role">{t("Assistant", "सहाय्यक")}</span><p>{t("Looking at the shop data…", "दुकानाची माहिती तपासत आहे…")}</p></div>}
          <div ref={latest} />
        </div>
        {chatError && <p className="error-message" role="alert">{chatError}</p>}
        <form className="chat-form" onSubmit={submit}>
          <label className="sr-only" htmlFor="assistant-question">{t("Question for the assistant", "सहाय्यकाला प्रश्न")}</label>
          <input id="assistant-question" value={question} onChange={event => setQuestion(event.target.value)} maxLength={2000} placeholder={t("Ask about sales, best sellers or stock…", "विक्री, सर्वाधिक विक्री होणारी उत्पादने किंवा साठ्याबद्दल विचारा…")} disabled={asking} />
          {canRecord && <button type="button" className={voice === "recording" ? "button accent" : "button"} onClick={() => void toggleRecording()} disabled={asking || voice === "hearing"} aria-pressed={voice === "recording"} aria-label={voice === "recording" ? t("Stop and ask", "थांबा आणि विचारा") : t("Ask by voice", "बोलून विचारा")}><Mic size={18} aria-hidden="true" /> {voice === "recording" ? t("Listening… tap to ask", "ऐकत आहे… विचारण्यासाठी टॅप करा") : voice === "hearing" ? t("Understanding…", "समजून घेत आहे…") : t("Speak", "बोला")}</button>}
          <button className="button primary" disabled={asking || !question.trim()}>{asking ? t("Asking…", "विचारत आहे…") : t("Ask", "विचारा")}</button>
        </form>
      </section>

      <section aria-labelledby="charts-heading">
        <div className="section-heading"><h2 id="charts-heading">{t(`Sales at ${branchNames[branch]}`, `${branchNames[branch]} येथील विक्री`)}</h2></div>
        {!analytics ? <div className="empty">{t("Loading charts…", "आलेख उघडत आहेत…")}</div> : (
          <div className="chart-grid">
            <div className="chart-card wide">
              <h3>{t("When customers come", "ग्राहक कधी येतात")}</h3>
              <BusyHours data={analytics.busyHours} branchName={branchNames[branch]} />
            </div>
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
