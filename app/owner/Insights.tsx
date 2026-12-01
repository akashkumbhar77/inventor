import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Download } from 'lucide-react';
import { AnswerChart, BusyHours } from '../views/InsightsView.js';
import { RankedBars, StackedColumnChart } from '../views/Charts.js';
import { maxSpeechSeconds } from '../../src/demo/speech.js';
import { ownerApi, type AssistantChart, type BranchReport, type Freshness, type Overview } from './api.js';
import { overviewCsv } from './report-export.js';

type Branch = 'branch-a' | 'branch-b';
const NAMES: Record<Branch, string> = { 'branch-a': 'Branch A', 'branch-b': 'Branch B' };
const PERIODS = [['today', 'Today'], ['last_7_days', 'Last 7 days'], ['last_30_days', 'Last 30 days']] as const;
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const change = (now: number, before: number) => (before === 0 ? (now === 0 ? 'no change' : 'new') : `${now >= before ? '+' : ''}${Math.round(((now - before) / before) * 100)}% vs before`);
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
      {freshness.map(item => <span key={item.branchId}><strong>{NAMES[item.branchId]}</strong>: {ago(item.lastSync)}</span>)}
      {includesTestBills && <span className="badge warn">Includes test bills (testing)</span>}
    </div>
  );
}

type Turn = { role: 'user' | 'assistant'; text: string; chart?: AssistantChart | null };

/** Sales, busy hours and a question box over the counters' synced data (step 5b). */
export function Insights({ onError }: { onError: (error: Error) => void }) {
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

  return (
    <>
      <section className="card wide" aria-labelledby="insights-heading">
        <div className="row">
          <h2 id="insights-heading">Sales overview</h2>
          <div className="segmented" role="group" aria-label="Branches">
            {(['both', 'branch-a', 'branch-b'] as const).map(item => <button key={item} type="button" aria-pressed={scope === item} onClick={() => setScope(item)}>{item === 'both' ? 'Both branches' : NAMES[item]}</button>)}
          </div>
          <div className="segmented" role="group" aria-label="Period">
            {PERIODS.map(([value, label]) => <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)}>{label}</button>)}
          </div>
          <button type="button" className="primary" onClick={exportOverview} disabled={overview === null} title="Download overview CSV">
            <Download size={16} aria-hidden="true" /> Export CSV
          </button>
        </div>
        {overview === null ? <p>Loading…</p> : (
          <>
            <Freshness freshness={overview.freshness} includesTestBills={overview.includesTestBills} />
            <div className="chart-grid">
              <div className="chart-card stat"><h3>Sales</h3><strong data-testid="sales-total">{rupees(overview.current.totalPaise)}</strong><small>{change(overview.current.totalPaise, overview.previous.totalPaise)}</small></div>
              <div className="chart-card stat"><h3>Bills</h3><strong data-testid="sales-bills">{overview.current.bills}</strong><small>{change(overview.current.bills, overview.previous.bills)}</small></div>
              <div className="chart-card stat"><h3>Average bill</h3><strong>{rupees(overview.current.averageBillPaise)}</strong><small>{overview.current.units} items sold</small></div>
              <div className="chart-card wide">
                <StackedColumnChart title="Daily sales, last 30 days" format={value => rupees(value * 100)} labelEvery={5}
                  series={[{ name: 'Branch A', color: '#4f46e5' }, { name: 'Branch B', color: '#f59e0b' }]}
                  points={overview.daily.map(day => ({ label: new Date(`${day.date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), values: [day.branchAPaise / 100, day.branchBPaise / 100] }))} />
              </div>
              <div className="chart-card">
                <h3>Top products ({PERIODS.find(([value]) => value === period)![1].toLowerCase()})</h3>
                <RankedBars title="Top products by sales" format={value => rupees(value)} rows={overview.topProducts.map(item => ({ label: item.name, value: item.revenuePaise, detail: `${item.name}: ${item.units} sold` }))} />
              </div>
            </div>
          </>
        )}
      </section>

      <section className="card wide" aria-labelledby="busy-heading">
        <div className="row">
          <h2 id="busy-heading">Busy hours</h2>
          <div className="segmented" role="group" aria-label="Branch for busy hours">
            {(['branch-a', 'branch-b'] as const).map(item => <button key={item} type="button" aria-pressed={branch === item} onClick={() => setBranch(item)}>{NAMES[item]}</button>)}
          </div>
        </div>
        {report === null ? <p>Loading…</p> : <BusyHours data={report.busyHours} branchName={NAMES[branch]} />}
      </section>

      <section className="card wide" aria-labelledby="ask-heading">
        <h2 id="ask-heading">Ask about sales and stock</h2>
        <p className="hint">Answers use the counters' synced figures (see the sync times above). Your question and these figures are sent to the AI service (Anthropic) to answer; voice uses Sarvam. Customer details are never sent.</p>
        <ol className="chat">
          {turns.map((turn, index) => (
            <li key={index} className={`chat-turn ${turn.role}`}>
              <p>{turn.text}</p>
              {turn.chart && <AnswerChart chart={turn.chart} />}
              {turn.role === 'assistant' && <button type="button" onClick={() => void readAloud(turn.text)}>Listen</button>}
            </li>
          ))}
        </ol>
        {chatError && <p role="alert" className="error">{chatError}</p>}
        <form className="row" aria-label="Ask a question" onSubmit={submit}>
          <input className="grow" aria-label="Question" placeholder="e.g. What were today's sales?" maxLength={2000} value={question} onChange={e => setQuestion(e.target.value)} />
          <button type="submit" className="primary" disabled={asking || !question.trim()}>{asking ? 'Thinking…' : 'Ask'}</button>
          {canRecord && <button type="button" onClick={() => void speak()} disabled={asking || voice === 'hearing'}>{voice === 'recording' ? 'Stop' : voice === 'hearing' ? 'Listening…' : 'Speak'}</button>}
        </form>
      </section>
    </>
  );
}
