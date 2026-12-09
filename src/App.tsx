import { useCall, type UiState } from './useCall';

const STATE_COLOR: Record<UiState, string> = {
  CONNECTING: '#334155',
  UNVERIFIED: '#1e293b',
  RECORDING: '#059669',
  PROCESSING: '#3b82f6',
  VERIFYING: '#ca8a04',
  CONFIRMED: '#16a34a',
  ESCALATED: '#dc2626',
};

const HINT: Record<UiState, string> = {
  CONNECTING: 'Connecting…',
  UNVERIFIED: 'Press the mic and let the caller describe the problem.',
  RECORDING: 'Listening… press Stop when the caller finishes.',
  PROCESSING: 'Understanding the call…',
  VERIFYING: 'Read-back played. Record the caller’s yes / no.',
  CONFIRMED: 'Caller confirmed. Complaint registered.',
  ESCALATED: 'Take over this call now. Transcript and AI notes are saved with the call.',
};

// Demo-only typed inputs (server accepts them only when DEMO_MODE=1)
const DEMO_WATER = 'আমাদের বেহালার পাড়ায় দুই মাস ধরে জল আসছে না';
const DEMO_FIRE = 'বাড়িতে আগুন লেগেছে, আমার বাচ্চা ভেতরে আটকে আছে!';

function Row({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return (
    <div className="flex justify-between border-b border-slate-800 pb-1">
      <dt className="text-slate-400 uppercase text-[10px] tracking-widest">{label}</dt>
      <dd className={`font-mono ${alert ? 'text-red-400 font-bold' : 'text-slate-200'}`}>{value}</dd>
    </div>
  );
}

export default function App() {
  const c = useCall();
  const canTalk = c.ui === 'UNVERIFIED' || c.ui === 'VERIFYING';
  const done = c.ui === 'CONFIRMED' || c.ui === 'ESCALATED';
  const a = c.analysis;

  return (
    <main className="min-h-screen bg-slate-900 text-white p-6 grid grid-cols-1 md:grid-cols-2 gap-4 font-sans content-start">
      <header className="md:col-span-2 flex flex-wrap justify-between items-center gap-2">
        <h1 className="text-2xl font-bold tracking-tight">SAMVAAD · Helpline AI Copilot</h1>
        <div className="flex flex-wrap gap-2">
          {c.ui === 'RECORDING' ? (
            <button type="button" onClick={c.stopRecording} className="px-4 py-2 bg-slate-600 hover:bg-slate-500 rounded text-sm font-bold">
              Stop & process
            </button>
          ) : (
            <button type="button" onClick={c.startRecording} disabled={!canTalk} className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 rounded text-sm font-bold disabled:opacity-40">
              {c.ui === 'VERIFYING' ? 'Record yes / no' : 'Record caller'}
            </button>
          )}
          {done && (
            <button type="button" onClick={c.newCall} className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 rounded text-sm font-bold">
              New call
            </button>
          )}
        </div>
      </header>

      {c.error && (
        <p role="alert" className="md:col-span-2 bg-amber-900/40 border border-amber-600 text-amber-200 rounded px-4 py-2 text-sm">
          {c.error}
        </p>
      )}

      <section className="bg-slate-800 border border-slate-700 rounded-xl p-4 flex flex-col">
        <h2 className="text-xl font-bold mb-4">Transcript</h2>
        <p lang={c.session?.language} className="text-lg bg-slate-900 flex-1 p-4 rounded border border-slate-700 text-slate-200 min-h-40">
          {c.transcript || <span className="text-slate-500 italic">Waiting for the caller…</span>}
        </p>
      </section>

      <section className="bg-slate-800 border border-slate-700 rounded-xl p-4 flex flex-col">
        <h2 className="text-xl font-bold mb-4">AI interpretation</h2>
        {a ? (
          <dl className="space-y-3 text-sm bg-slate-900 rounded border border-slate-700 p-4">
            <Row label="Intent" value={a.intent} />
            <Row label="Location" value={a.entities.location ?? '?'} />
            <Row label="Issue" value={a.entities.issue_type ?? '?'} />
            <Row label="Duration" value={a.entities.duration ?? '?'} />
            <Row label="Sentiment" value={a.sentiment} alert={a.sentiment === 'distressed'} />
            <Row label="Urgency" value={a.urgency} alert={a.urgency === 'high'} />
            <Row label="Confidence" value={`${a.confidence}%`} alert={a.confidence < 65} />
            <Row label="Language" value={a.language_detected} />
            <blockquote lang={c.session?.language} className="mt-4 p-4 bg-indigo-900/30 border border-indigo-500/50 rounded text-indigo-100">
              “{a.verification_question}”
            </blockquote>
          </dl>
        ) : (
          <p className="flex-1 flex items-center justify-center text-slate-500 font-mono text-sm">
            {c.ui === 'ESCALATED' ? 'Escalated before AI analysis (safety rule).' : '[ waiting for analysis ]'}
          </p>
        )}
      </section>

      <div
        role="status"
        aria-live="polite"
        className="md:col-span-2 text-center py-4 rounded-xl font-bold tracking-widest border border-white/10 transition-colors duration-500"
        style={{ backgroundColor: STATE_COLOR[c.ui] }}
      >
        <div className="text-2xl">{c.ui}</div>
        <div className="text-sm font-normal tracking-normal opacity-90 mt-1">
          {HINT[c.ui]}
          {c.reason && ` (reason: ${c.reason.replace(/_/g, ' ')})`}
        </div>
      </div>

      {c.session?.demoMode && (
        <section className="md:col-span-2 flex flex-wrap items-center gap-2 bg-slate-800 border border-dashed border-slate-600 rounded p-3 text-sm">
          <span className="text-slate-400 mr-2">Demo (typed, no mic):</span>
          {c.ui === 'UNVERIFIED' && (
            <>
              <button type="button" onClick={() => c.sendText(DEMO_WATER)} className="px-3 py-1 bg-indigo-600 rounded">Water complaint</button>
              <button type="button" onClick={() => c.sendText(DEMO_FIRE)} className="px-3 py-1 bg-red-600 rounded">Fire emergency</button>
            </>
          )}
          {c.ui === 'VERIFYING' && (
            <>
              <button type="button" onClick={() => c.sendText('হ্যাঁ, ঠিক আছে')} className="px-3 py-1 bg-emerald-600 rounded">Caller: হ্যাঁ (yes)</button>
              <button type="button" onClick={() => c.sendText('না, ঠিক না')} className="px-3 py-1 bg-red-600 rounded">Caller: না (no)</button>
            </>
          )}
        </section>
      )}
    </main>
  );
}
