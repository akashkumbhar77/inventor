import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Download, Sparkles, TrendingDown, TrendingUp, Minus } from 'lucide-react';
import { AnswerChart, BusyHours } from '../views/InsightsView.js';
import { RankedBars, StackedColumnChart } from '../views/Charts.js';
import { maxSpeechSeconds } from '../../src/demo/speech.js';
import { AlertTriangle, CheckCircle2, ChevronRight } from 'lucide-react';
import { ownerApi, type AssistantChart, type BranchReport, type Counter, type Freshness, type Issue, type Overview, type Product } from './api.js';
import type { Tab } from './main.js';
import { counterProblem } from './status.js';
import { overviewCsv } from './report-export.js';

type Branch = 'branch-a' | 'branch-b';
const NAMES: Record<Branch, string> = { 'branch-a': 'Branch A', 'branch-b': 'Branch B' };
const PERIODS = [['today', 'Today'], ['last_7_days', 'Last 7 days'], ['last_30_days', 'Last 30 days']] as const;
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
/** What each period is compared with (the report compares like with like: today so far vs yesterday up to now). */
const COMPARED: Record<(typeof PERIODS)[number][0], string> = { today: 'vs yesterday at this time', last_7_days: 'vs the 7 days before', last_30_days: 'vs the 30 days before' };
const changeText = (now: number, before: number, against: string) => (before === 0 ? (now === 0 ? `same as ${against.replace(/^vs /, '')}` : `none ${against.replace(/^vs /, '')}`) : `${now >= before ? '+' : ''}${Math.round(((now - before) / before) * 100)}% ${against}`);
const direction = (now: number, before: number) => (now === before ? 'flat' : now > before ? 'up' : 'down');
/** Carbon-copy blue and marigold; red is kept for the brand and for losses, never for a branch. */
const BRANCH_COLOURS: Record<Branch, string> = { 'branch-a': '#2e3a87', 'branch-b': '#c27803' };
const SUGGESTIONS = ["What were today's sales?", 'Which products are running low?', 'Compare the two branches this week'];
const minutesSince = (iso: string | null) => (iso ? (Date.now() - Date.parse(iso)) / 60_000 : Infinity);
/** The same product sold at both branches is one line unless the owner has linked it; combine by name for the ranking. */
function combineByName(rows: Overview['topProducts']) {
  const byName = new Map<string, { name: string; units: number; revenuePaise: number }>();
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    const item = byName.get(key) ?? { name: row.name, units: 0, revenuePaise: 0 };
    item.units += row.units;
    item.revenuePaise += row.revenuePaise;
    byName.set(key, item);
  }
  return [...byName.values()].sort((a, b) => b.revenuePaise - a.revenuePaise);
}

type Attention = { key: string; text: string; tab: Tab; action: string };
/** Things the owner should look at, from the counters, open issues and stock (out of stock = low stock; no reorder levels yet). */
function attentionItems(counters: Counter[], issues: Issue[], products: Record<Branch, Product[]>): Attention[] {
  const items: Attention[] = [];
  for (const branch of ['branch-a', 'branch-b'] as const) {
    const problem = counterProblem(counters, branch, NAMES[branch]);
    if (problem) items.push({ key: `counter-${branch}`, text: problem, tab: 'counters', action: 'Check the counter' });
  }
  if (issues.length) items.push({ key: 'issues', text: `${issues.length} sync issue${issues.length === 1 ? '' : 's'} to resolve`, tab: 'issues', action: 'Review issues' });
  for (const branch of ['branch-a', 'branch-b'] as const) {
    const out = products[branch].filter(product => product.stock <= 0);
    if (out.length) {
      const names = out.slice(0, 3).map(product => product.name).join(', ');
      items.push({ key: `stock-${branch}`, text: `${NAMES[branch]}: ${out.length} product${out.length === 1 ? '' : 's'} out of stock (${names}${out.length > 3 ? ', …' : ''})`, tab: 'products', action: 'See stock' });
    }
  }
  return items;
}

/** Today's takings per branch, side by side, and what needs the owner. Always today, whatever the toggles below show. */
function Today({ onError, onNavigate }: { onError: (error: Error) => void; onNavigate: (tab: Tab) => void }) {
  const [today, setToday] = useState<Overview | null>(null);
  const [attention, setAttention] = useState<Attention[] | null>(null);
  useEffect(() => {
    let active = true;
    ownerApi.overview('both', 'today').then(value => { if (active) setToday(value); }, onError);
    Promise.all([ownerApi.counters(true), ownerApi.issues(true), ownerApi.products('branch-a', true), ownerApi.products('branch-b', true)])
      .then(([counters, issues, a, b]) => { if (active) setAttention(attentionItems(counters, issues, { 'branch-a': a, 'branch-b': b })); }, onError);
    return () => { active = false; };
  }, [onError]);
  const sync = (branch: Branch) => today?.freshness.find(item => item.branchId === branch)?.lastSync ?? null;
  return (
    <section className="today" aria-labelledby="today-heading">
      <h2 id="today-heading" className="sr-only">Today</h2>
      <div className="takings">
        {(['branch-a', 'branch-b'] as const).map(branch => {
          const totals = today?.byBranch.find(item => item.branch === branch);
          return (
            <div key={branch} className={`taking ${branch}`}>
              <span className="taking-branch"><span className={`branch-dot ${branch}`} aria-hidden="true" /> {NAMES[branch]} today</span>
              <strong>{today ? rupees(totals?.totalPaise ?? 0) : '…'}</strong>
              <small>{today ? `${totals?.bills ?? 0} bill${totals?.bills === 1 ? '' : 's'} · ${ago(sync(branch))}` : 'Loading…'}</small>
            </div>
          );
        })}
        <div className="taking total">
          <span className="taking-branch">Both branches today</span>
          <strong>{today ? rupees(today.current.totalPaise) : '…'}</strong>
          <small>{today ? changeText(today.current.totalPaise, today.previous.totalPaise, COMPARED.today) : 'Loading…'}</small>
        </div>
      </div>
      <div className="attention" aria-live="polite">
        <h3>Needs you</h3>
        {attention === null ? <p className="hint">Checking counters, stock and sync…</p> : attention.length === 0 ? (
          <p className="all-clear"><CheckCircle2 size={18} aria-hidden="true" /> Nothing needs you right now. Both counters are in touch and nothing is out of stock.</p>
        ) : (
          <ul>
            {attention.map(item => (
              <li key={item.key}>
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{item.text}</span>
                <button type="button" className="text-button" onClick={() => onNavigate(item.tab)}>{item.action} <ChevronRight size={14} aria-hidden="true" /></button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
const ago = (iso: string | null) => {
  if (!iso) return 'no counter connected';
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return minutes < 1 ? 'synced just now' : minutes < 60 ? `synced ${minutes} min ago` : minutes < 48 * 60 ? `synced ${Math.round(minutes / 60)} h ago` : `synced ${new Date(iso).toLocaleDateString('en-IN')}`;
};
const canRecord = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== 'undefined';

/** Every report says how current it is: each branch only shows what its counter had synced. */
function Freshness({ freshness, includesTestBills }: { freshness: Freshness[]; includesTestBills: boolean }) {
  return (
    <div className="freshness" role="note" aria-label="How current these figures are">
      {freshness.map(item => <span key={item.branchId}><span className={`status-dot ${minutesSince(item.lastSync) <= 30 ? 'good' : 'wait'}`} aria-hidden="true" /><strong>{NAMES[item.branchId]}</strong>: {ago(item.lastSync)}</span>)}
      {includesTestBills && <span className="badge warn">Includes test bills (testing)</span>}
    </div>
  );
}

type Turn = { role: 'user' | 'assistant'; text: string; chart?: AssistantChart | null };

/** Sales, busy hours and a question box over the counters' synced data (step 5b). */
export function Insights({ onError, onNavigate }: { onError: (error: Error) => void; onNavigate: (tab: Tab) => void }) {
  const [scope, setScope] = useState<'both' | Branch>('both');
  const [period, setPeriod] = useState<(typeof PERIODS)[number][0]>('today');
  const [branch, setBranch] = useState<Branch>('branch-a');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [report, setReport] = useState<BranchReport | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [voice, setVoice] = useState<'idle' | 'recording' | 'hearing'>('idle');
  const [chatError, setChatError] = useState('');
  const recording = useRef<MediaRecorder | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let active = true;
    setOverview(null);
    ownerApi.overview(scope, period).then(value => {
      if (active) setOverview(value);
    }, error => {
      if (active) onError(error);
    });
    return () => { active = false; };
  }, [scope, period, onError]);
  useEffect(() => {
    ownerApi.branchReport(branch).then(setReport, onError);
  }, [branch, onError]);

  const ask = useCallback(async (text: string) => {
    const next: Turn[] = [...turns, { role: 'user', text }];
    setTurns(next);
    setQuestion('');
    setAsking(true);
    setChatError('');
    try {
      const reply = await ownerApi.ask(scope === 'both' ? branch : scope, next.slice(-20).map(turn => ({ role: turn.role, text: turn.text })));
      setTurns([...next, { role: 'assistant', text: reply.answer, chart: reply.chart }]);
    } catch (e) {
      if (e instanceof Error) setChatError(e.message);
    } finally {
      setAsking(false);
    }
  }, [turns, scope, branch]);

  const readAloud = async (text: string) => {
    player.current?.pause();
    setChatError('');
    try {
      const { audio, mimeType } = await ownerApi.speak(text.slice(0, 2500));
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(audio), char => char.charCodeAt(0))], { type: mimeType }));
      const element = new Audio(url);
      element.onended = () => URL.revokeObjectURL(url);
      player.current = element;
      await element.play();
    } catch (e) {
      if (e instanceof Error) setChatError(e.message);
    }
  };

  const speak = async () => {
    if (recording.current) {
      recording.current.stop();
      return;
    }
    setChatError('');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setChatError('The microphone could not be started. Type the question instead.');
      return;
    }
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const limit = window.setTimeout(() => recorder.state === 'recording' && recorder.stop(), maxSpeechSeconds * 1000);
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => {
      window.clearTimeout(limit);
      stream.getTracks().forEach(track => track.stop());
      recording.current = null;
      if (!chunks.length) return setVoice('idle');
      setVoice('hearing');
      void new Blob(chunks, { type: recorder.mimeType }).arrayBuffer()
        .then(buffer => ownerApi.transcribe(btoa(String.fromCharCode(...new Uint8Array(buffer))), recorder.mimeType.split(';')[0]!))
        .then(({ text }) => (text ? ask(text) : setChatError('Nothing was heard. Try again.')))
        .catch((e: unknown) => setChatError(e instanceof Error ? e.message : 'Your question could not be heard. Type it instead.'))
        .finally(() => setVoice('idle'));
    };
    recording.current = recorder;
    recorder.start();
    setVoice('recording');
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (question.trim() && !asking) void ask(question.trim());
  };

  const exportOverview = () => {
    if (!overview) return;
    const url = URL.createObjectURL(new Blob([overviewCsv(overview, scope, period)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `sales-overview-${scope}-${period}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const periodLabel = PERIODS.find(([value]) => value === period)![1];
  const scopeLabel = scope === 'both' ? 'Both branches' : NAMES[scope];
  const Trend = ({ now, before }: { now: number; before: number }) => {
    const dir = direction(now, before);
    const Icon = dir === 'up' ? TrendingUp : dir === 'down' ? TrendingDown : Minus;
    return <small className={`kpi-change ${dir}`}><Icon size={14} aria-hidden="true" /> {changeText(now, before, COMPARED[period])}</small>;
  };

  return (
    <>
      <Today onError={onError} onNavigate={onNavigate} />
      <div className="overview-head">
        <div>
          <h1 id="insights-heading">Sales overview</h1>
          <p>{scopeLabel}, {periodLabel.toLowerCase()}</p>
        </div>
        <div className="overview-controls">
          <div className="segmented" role="group" aria-label="Branches">
            {(['both', 'branch-a', 'branch-b'] as const).map(item => <button key={item} type="button" aria-pressed={scope === item} onClick={() => setScope(item)}>{item === 'both' ? 'Both branches' : NAMES[item]}</button>)}
          </div>
          <div className="segmented" role="group" aria-label="Period">
            {PERIODS.map(([value, label]) => <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)}>{label}</button>)}
          </div>
          <button type="button" onClick={exportOverview} disabled={overview === null} title="Download overview CSV">
            <Download size={16} aria-hidden="true" /> Export CSV
          </button>
        </div>
      </div>

      {overview === null ? <p className="hint">Loading…</p> : (
        <>
          <Freshness freshness={overview.freshness} includesTestBills={overview.includesTestBills} />
          <div className="kpi-grid">
            <div className="kpi"><span>Sales · {periodLabel}</span><strong data-testid="sales-total">{rupees(overview.current.totalPaise)}</strong><Trend now={overview.current.totalPaise} before={overview.previous.totalPaise} /></div>
            <div className="kpi"><span>Bills</span><strong data-testid="sales-bills">{overview.current.bills}</strong><Trend now={overview.current.bills} before={overview.previous.bills} /></div>
            <div className="kpi"><span>Average bill</span><strong>{rupees(overview.current.averageBillPaise)}</strong><small>per bill, {periodLabel.toLowerCase()}</small></div>
            <div className="kpi"><span>Items sold</span><strong>{overview.current.units}</strong><Trend now={overview.current.units} before={overview.previous.units} /></div>
          </div>

          <div className="chart-card">
            <h3 className="chart-title">Daily sales, last 30 days · {scopeLabel}</h3>
            <StackedColumnChart title="Daily sales, last 30 days" format={value => rupees(value * 100)} labelEvery={5}
              series={[{ name: 'Branch A', color: BRANCH_COLOURS['branch-a'] }, { name: 'Branch B', color: BRANCH_COLOURS['branch-b'] }]}
              points={overview.daily.map(day => ({ label: new Date(`${day.date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), values: [day.branchAPaise / 100, day.branchBPaise / 100] }))} />
          </div>

          <div className="panel-row">
            <div className="chart-card">
              <h3>Branches · {periodLabel}</h3>
              <RankedBars title="Sales by branch" format={value => rupees(value)}
                rows={overview.byBranch.map(item => ({ label: NAMES[item.branch], value: item.totalPaise, color: BRANCH_COLOURS[item.branch], detail: `${NAMES[item.branch]}: ${item.bills} bills` }))} />
            </div>
            <div className="chart-card">
              <h3>Top products · {periodLabel}</h3>
              {overview.topProducts.length === 0 ? <p className="empty">No sales in this period yet.</p> : (
                <RankedBars title="Top products by sales" format={value => rupees(value)} rows={combineByName(overview.topProducts).slice(0, 5).map(item => ({ label: item.name, value: item.revenuePaise, detail: `${item.name}: ${item.units} sold` }))} />
              )}
            </div>
            <div className="chart-card">
              <h3>Counters</h3>
              <ul className="sync-list">
                {overview.freshness.map(item => (
                  <li key={item.branchId}>
                    <strong><span className={`branch-dot ${item.branchId}`} aria-hidden="true" />{NAMES[item.branchId]}</strong>
                    <span className={minutesSince(item.lastSync) <= 30 ? 'muted' : 'warn'}>{ago(item.lastSync)}</span>
                  </li>
                ))}
              </ul>
              <p className="hint">Figures include what each branch's counter has sent. A counter that is offline sends its bills when it reconnects.</p>
            </div>
          </div>
        </>
      )}

      <section className="card wide" aria-labelledby="busy-heading">
        <div className="row">
          <h2 id="busy-heading">Busy hours</h2>
          <div className="segmented" role="group" aria-label="Branch for busy hours">
            {(['branch-a', 'branch-b'] as const).map(item => <button key={item} type="button" aria-pressed={branch === item} onClick={() => setBranch(item)}>{NAMES[item]}</button>)}
          </div>
        </div>
        {report === null ? <p className="hint">Loading…</p> : <BusyHours data={report.busyHours} branchName={NAMES[branch]} />}
      </section>

      <section className="card wide" aria-labelledby="ask-heading">
        <div className="row">
          <h2 id="ask-heading">Ask about sales and stock</h2>
          <span className="ai-badge"><Sparkles size={16} aria-hidden="true" /> AI assistant</span>
        </div>
        <p className="hint">Answers use the counters' synced figures. Your question and these figures are sent to the AI service to answer; voice uses Sarvam. Customer details are never sent.</p>
        {turns.length === 0 && (
          <div className="chat-suggestions">
            <span>Try:</span>
            {SUGGESTIONS.map(text => <button key={text} type="button" className="chip" disabled={asking} onClick={() => void ask(text)}>{text}</button>)}
          </div>
        )}
        {turns.length > 0 && (
          <ol className="chat">
            {turns.map((turn, index) => (
              <li key={index} className={`chat-turn ${turn.role}`}>
                <span className="chat-role">{turn.role === 'user' ? 'You' : 'Assistant'}</span>
                <p>{turn.text}</p>
                {turn.chart && <AnswerChart chart={turn.chart} />}
                {turn.role === 'assistant' && <button type="button" className="text-button" onClick={() => void readAloud(turn.text)}>Listen</button>}
              </li>
            ))}
          </ol>
        )}
        {chatError && <p role="alert" className="error">{chatError}</p>}
        <form className="chat-form" aria-label="Ask a question" onSubmit={submit}>
          <input aria-label="Question" placeholder="e.g. What were today's sales?" maxLength={2000} value={question} onChange={e => setQuestion(e.target.value)} />
          <button type="submit" className="primary" disabled={asking || !question.trim()}>{asking ? 'Thinking…' : 'Ask'}</button>
          {canRecord && <button type="button" onClick={() => void speak()} disabled={asking || voice === 'hearing'}>{voice === 'recording' ? 'Stop' : voice === 'hearing' ? 'Listening…' : 'Speak'}</button>}
        </form>
      </section>
    </>
  );
}
