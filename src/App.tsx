// Officer console. Layout: top bar / left rail (where am I in the call) / main (what to do now, then the evidence).
// All behaviour lives in useCall; this file only renders it. Design rules: docs/adr/0008-ui-design-system.md

import { useEffect, useState, type ReactNode } from 'react';
import type { Analysis, CallEventRecord, CallState, EscalationReason } from '../shared/protocol';
import { Icon, type IconName } from './icons';
import { STRINGS } from './i18n';
import { useCall, type UiState } from './useCall';

type Tone = 'neutral' | 'info' | 'warn' | 'ok' | 'danger';

const TONE: Record<Tone, { box: string; icon: string }> = {
  neutral: { box: 'bg-white border-slate-200', icon: 'text-slate-600' },
  info: { box: 'bg-sky-50 border-sky-200', icon: 'text-sky-700' },
  warn: { box: 'bg-amber-50 border-amber-300', icon: 'text-amber-700' },
  ok: { box: 'bg-emerald-50 border-emerald-300', icon: 'text-emerald-700' },
  danger: { box: 'bg-red-50 border-red-300 border-l-4 border-l-red-600', icon: 'text-red-600' },
};

// What is happening, and what the officer should do about it. Plain words, no internal state names.
const STATUS: Record<UiState, { tone: Tone; icon: IconName; title: string; todo: string }> = {
  STARTING: { tone: 'neutral', icon: 'plug', title: 'Opening a new call', todo: 'This takes a second.' },
  START_FAILED: { tone: 'danger', icon: 'alert', title: 'Could not open a call', todo: 'Read the message below, then start a new call.' },
  RECONNECTING: { tone: 'neutral', icon: 'plug', title: 'Reconnecting to the server', todo: 'The call is saved. Keep the caller on the line; this usually takes a few seconds.' },
  UNVERIFIED: { tone: 'info', icon: 'mic', title: 'Ready to listen', todo: 'Press Record and let the caller describe the problem in their own words. Press Stop when they finish.' },
  RECORDING: { tone: 'info', icon: 'mic', title: 'Recording the caller', todo: 'Let the caller speak. Press Stop when they are done.' },
  PROCESSING: { tone: 'neutral', icon: 'spinner', title: 'Understanding the call', todo: 'Turning speech into text and pulling out the details. Usually a few seconds.' },
  VERIFYING: { tone: 'warn', icon: 'repeat', title: 'Waiting for the caller to confirm', todo: 'The summary below was read back to the caller. Record their answer: yes or no.' },
  CONFIRMED: { tone: 'ok', icon: 'check', title: 'Complaint registered', todo: 'The caller confirmed the details. Start the next call when you are ready.' },
  ESCALATED: { tone: 'danger', icon: 'headset', title: 'Take over this call now', todo: 'The assistant has stepped back. Speak to the caller yourself. The transcript and notes stay with the call.' },
};

const REASON: Record<EscalationReason, string> = {
  distress_signal: 'The caller used emergency words (for example “fire” or “help”). The AI is skipped on purpose for these.',
  caller_distressed: 'The AI judged the caller to be in distress.',
  analysis_unavailable: 'The AI service could not process this call (down, slow or at capacity).',
  low_confidence: 'The AI was not sure enough of what it heard.',
  verification_failed: 'The caller said the summary was wrong twice.',
};

const EVENT_LABEL: Record<CallEventRecord['action'], string> = {
  created: 'Call opened',
  ask_citizen: 'Summary read back to caller',
  ask_again: 'Caller said “no”: asked to explain again',
  confirmed: 'Caller confirmed: complaint registered',
  escalate: 'Handed to an officer',
  rejected: 'Input ignored',
};

const STEPS = [
  { label: 'Listen', help: 'Record what the caller says' },
  { label: 'Understand', help: 'Speech becomes text; AI pulls out the issue' },
  { label: 'Confirm', help: 'Summary read back; caller says yes or no' },
  { label: 'Outcome', help: 'Registered, or handed to an officer' },
];

function currentStep(ui: UiState, callState: CallState): number {
  if (callState === 'CONFIRMED' || callState === 'ESCALATED') return 3;
  if (callState === 'VERIFYING') return 2; // includes PROCESSING the caller's answer
  return ui === 'PROCESSING' ? 1 : 0;
}

// Demo-only typed inputs (the server accepts text only when DEMO_MODE=1)
const DEMO = {
  water: 'আমাদের বেহালার পাড়ায় দুই মাস ধরে জল আসছে না',
  fire: 'বাড়িতে আগুন লেগেছে, আমার বাচ্চা ভেতরে আটকে আছে!',
  yes: 'হ্যাঁ, ঠিক আছে',
  no: 'না, ঠিক না',
};

const LANGUAGE_NAME: Record<string, string> = { 'bn-IN': 'বাংলা (Bengali)', 'hi-IN': 'हिन्दी (Hindi)', 'en-IN': 'English (India)' };

const btn = 'inline-flex items-center justify-center gap-2 rounded-lg font-bold cursor-pointer transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50';

function Card({ title, icon, children, aside }: { title: string; icon: IconName; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm min-w-0">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
          <Icon name={icon} className="size-5 text-slate-600" />
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-current/30 px-1.5 py-0.5 font-mono text-xs font-normal opacity-80">{children}</kbd>;
}

function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  const c = { neutral: 'bg-slate-100 text-slate-700', info: 'bg-sky-100 text-sky-800', warn: 'bg-amber-100 text-amber-900', ok: 'bg-emerald-100 text-emerald-800', danger: 'bg-red-100 text-red-800' }[tone];
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-sm font-bold ${c}`}>{children}</span>;
}

function Stepper({ ui, callState, events }: { ui: UiState; callState: CallState; events: CallEventRecord[] }) {
  const at = currentStep(ui, callState);
  // an escalation before the read-back jumps over Confirm: say so, don't tick it
  const confirmSkipped = callState === 'ESCALATED' && !events.some((e) => e.action === 'ask_citizen');
  return (
    <ol className="space-y-1">
      {STEPS.map((s, i) => {
        const skipped = i === 2 && confirmSkipped;
        const done = !skipped && (i < at || (i === 3 && at === 3));
        const escalated = i === 3 && callState === 'ESCALATED';
        const label = i === 3 && callState === 'CONFIRMED' ? 'Registered' : escalated ? 'Handed to officer' : s.label;
        const dot = skipped ? 'bg-white text-slate-500 border border-dashed border-slate-400' : escalated ? 'bg-red-600 text-white' : done ? 'bg-emerald-700 text-white' : i === at ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 border border-slate-300';
        return (
          <li key={s.label} aria-current={i === at ? 'step' : undefined} className={`flex gap-3 rounded-lg p-2 ${i === at ? 'bg-slate-100' : ''}`}>
            <span className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-full text-sm font-bold ${dot}`}>
              {skipped ? '–' : escalated ? <Icon name="alert" className="size-4" /> : done ? <Icon name="check" className="size-4" /> : i + 1}
            </span>
            <span>
              <span className={`block font-bold ${i === at ? 'text-slate-950' : 'text-slate-700'}`}>{label}</span>
              <span className="block text-sm text-slate-600">{skipped ? 'Skipped: went straight to an officer' : s.help}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function ConfidenceMeter({ value }: { value: number }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  const color = v >= 65 ? 'bg-emerald-600' : v >= 40 ? 'bg-amber-500' : 'bg-red-600';
  return (
    <div>
      <div className="mb-1 flex justify-between text-sm">
        <span className="text-slate-700">AI confidence</span>
        <span className="font-bold tabular-nums text-slate-950">{v}%</span>
      </div>
      <div role="meter" aria-label="AI confidence" aria-valuemin={0} aria-valuemax={100} aria-valuenow={v} className="relative h-2.5 rounded-full bg-slate-200">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${v}%` }} />
        {/* MIN_CONFIDENCE in the state machine: below this the call goes to an officer */}
        <div className="absolute inset-y-[-3px] left-[40%] w-0.5 bg-slate-900" title="Below 40%: handed to an officer" />
      </div>
      <p className="mt-1 text-xs text-slate-600">Below the line (40%) the call is handed to an officer automatically.</p>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-slate-600">{label}</dt>
      {/* models often answer in snake_case ("no_water_supply"): show it as words */}
      <dd className={value ? 'font-bold text-slate-950 break-words first-letter:uppercase' : 'italic text-slate-500'}>{value?.replace(/_/g, ' ') ?? 'Not mentioned'}</dd>
    </div>
  );
}

function AnalysisView({ a, lang }: { a: Analysis; lang?: string }) {
  const urgency: Tone = a.urgency === 'high' ? 'danger' : a.urgency === 'medium' ? 'warn' : 'neutral';
  const mood: Tone = a.sentiment === 'distressed' ? 'danger' : a.sentiment === 'neutral' ? 'neutral' : 'warn';
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        <Badge tone={urgency}>Urgency: {a.urgency}</Badge>
        <Badge tone={mood}>Caller mood: {a.sentiment}</Badge>
      </div>
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Problem" value={a.entities.issue_type} />
        <Field label="Where" value={a.entities.location} />
        <Field label="Since when" value={a.entities.duration} />
        <Field label="What they want" value={a.intent} />
      </dl>
      <ConfidenceMeter value={a.confidence} />
      <figure className="rounded-lg border border-slate-200 bg-slate-50 p-4">
        <figcaption className="mb-1 text-sm text-slate-600">Read back to the caller</figcaption>
        <blockquote lang={lang} className="text-lg text-slate-950">“{a.verification_question}”</blockquote>
      </figure>
    </div>
  );
}

function Timeline({ events }: { events: CallEventRecord[] }) {
  if (!events.length) return <p className="italic text-slate-500">No steps recorded yet.</p>;
  return (
    <ol className="relative ml-2 border-l-2 border-slate-200">
      {events.map((e, i) => (
        <li key={i} className="relative mb-4 pl-5 last:mb-0">
          <span className={`absolute -left-[7px] top-1.5 size-3 rounded-full ring-4 ring-white ${e.to === 'ESCALATED' ? 'bg-red-600' : e.to === 'CONFIRMED' ? 'bg-emerald-600' : 'bg-slate-400'}`} />
          <div className="flex flex-wrap items-baseline gap-x-3">
            <time dateTime={e.at} className="font-mono text-sm tabular-nums text-slate-600">
              {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </time>
            <span className="font-bold text-slate-950">{EVENT_LABEL[e.action]}</span>
          </div>
          {e.reason && <p className="text-sm text-slate-700">{REASON[e.reason]}</p>}
          <p className="font-mono text-xs text-slate-500">
            {e.from ?? 'start'} → {e.to}
          </p>
        </li>
      ))}
    </ol>
  );
}

function CopyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 truncate rounded bg-slate-100 px-2 py-1 text-sm text-slate-800" title={id}>{id}</code>
      <button
        type="button"
        aria-label="Copy call ID"
        className={`${btn} size-9 shrink-0 text-slate-700 hover:bg-slate-100`}
        onClick={() =>
          navigator.clipboard?.writeText(id).then(
            () => (setCopied(true), setTimeout(() => setCopied(false), 1500)),
            () => undefined,
          )
        }
      >
        <Icon name={copied ? 'check' : 'copy'} className="size-4" />
      </button>
      <span aria-live="polite" className="sr-only">{copied ? 'Copied' : ''}</span>
    </div>
  );
}

export default function App() {
  const c = useCall();
  const canTalk = c.ui === 'UNVERIFIED' || c.ui === 'VERIFYING';
  const done = c.terminal || c.ui === 'START_FAILED';
  const askedAgain = c.ui === 'UNVERIFIED' && c.events.at(-1)?.action === 'ask_again';
  const status = askedAgain
    ? { ...STATUS.UNVERIFIED, tone: 'warn' as Tone, icon: 'repeat' as IconName, title: 'Caller said the summary was wrong', todo: 'Ask them to explain the problem again, then press Record. One more “no” hands the call to an officer.' }
    : STATUS[c.ui];
  const lang = c.session?.language;

  // Keyboard: R = record / stop, N = new call. Ignored while typing or with modifier keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      const k = e.key.toLowerCase();
      if (k === 'r' && c.ui === 'RECORDING') c.stopRecording();
      else if (k === 'r' && canTalk) void c.startRecording();
      else if (k === 'n' && done) c.newCall();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [c, canTalk, done]);

  const action =
    c.ui === 'RECORDING' ? (
      <button type="button" onClick={c.stopRecording} className={`${btn} h-12 px-5 bg-slate-900 text-white hover:bg-slate-700`}>
        <span className="size-2.5 rounded-full bg-red-500 motion-safe:animate-pulse" aria-hidden="true" />
        Stop recording <Kbd>R</Kbd>
      </button>
    ) : done ? (
      <button type="button" onClick={c.newCall} className={`${btn} h-12 px-5 bg-slate-900 text-white hover:bg-slate-700`}>
        <Icon name="plus" /> Start new call <Kbd>N</Kbd>
      </button>
    ) : (
      <button type="button" onClick={c.startRecording} disabled={!canTalk} className={`${btn} h-12 px-5 bg-sky-700 text-white hover:bg-sky-800`}>
        {canTalk ? <Icon name="mic" /> : <Icon name="spinner" className="size-5 motion-safe:animate-spin" />}
        {c.ui === 'VERIFYING' ? 'Record answer (yes / no)' : 'Record caller'} <Kbd>R</Kbd>
      </button>
    );

  return (
    <div className="min-h-screen bg-slate-50 font-sans text-slate-950 antialiased">
      <a href="#now" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-10 focus:rounded focus:bg-white focus:px-3 focus:py-2">
        Skip to current step
      </a>

      <header className="sticky top-0 z-[5] border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 lg:px-6">
          <div className="flex items-center gap-3">
            <span className="grid size-9 place-items-center rounded-lg bg-slate-900 text-white">
              <Icon name="wave" className="size-5" />
            </span>
            <div className="leading-tight">
              <p className="font-bold tracking-tight">SAMVAAD</p>
              <p className="text-sm text-slate-600">1092 Helpline · Officer console</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
            {c.session?.demoMode && <Badge tone="warn">Demo mode</Badge>}
            <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 px-3 py-1 font-bold text-slate-700">
              <span className={`size-2 rounded-full ${c.connected ? 'bg-emerald-600' : c.session ? 'bg-amber-500' : 'bg-slate-400'}`} aria-hidden="true" />
              {c.connected ? 'Connected' : c.session ? 'Reconnecting…' : 'Connecting…'}
            </span>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-7xl gap-6 p-4 lg:grid-cols-[300px_minmax(0,1fr)] lg:p-6">
        {/* phones: the "what to do now" panel comes first, the overview after it */}
        <aside className="order-last min-w-0 space-y-4 lg:order-none" aria-label="Call overview">
          <Card title="Call progress" icon="history">
            <Stepper ui={c.ui} callState={c.callState} events={c.events} />
          </Card>

          <Card title="This call" icon="headset">
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="mb-1 text-slate-600">Call ID (quote this in reports)</dt>
                <dd>{c.session ? <CopyId id={c.session.callId} /> : '…'}</dd>
              </div>
              <div>
                <dt className="text-slate-600">Caller language</dt>
                <dd className="font-bold">{lang ? (LANGUAGE_NAME[lang] ?? lang) : '…'}</dd>
              </div>
            </dl>
          </Card>

          <details className="group rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <summary className="flex cursor-pointer list-none items-center gap-2 font-bold text-slate-900">
              <Icon name="help" className="size-5 text-sky-700" />
              New here? How this console works
            </summary>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-slate-700">
              <li>Record the caller. The assistant writes down what they said and pulls out the problem, place and duration.</li>
              <li>It reads a short summary back to the caller in their language. Record their yes or no.</li>
              <li>“Yes” registers the complaint. “No” twice, emergency words, or an unsure AI hands the call to you, with the reason shown.</li>
              <li>Every step is logged with a time in <em>Call history</em>, for audits.</li>
            </ol>
            <p className="mt-3 text-sm text-slate-700">
              Keyboard: <Kbd>R</Kbd> record / stop, <Kbd>N</Kbd> new call.
            </p>
          </details>
        </aside>

        <main className="min-w-0 space-y-4">
          <section id="now" tabIndex={-1} aria-labelledby="now-title" className={`rounded-xl border p-5 shadow-sm ${TONE[status.tone].box}`}>
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div role="status" aria-live="polite" className="flex gap-3">
                <Icon name={status.icon} className={`mt-0.5 size-6 shrink-0 ${TONE[status.tone].icon} ${status.icon === 'spinner' ? 'motion-safe:animate-spin' : ''}`} />
                <div>
                  <h1 id="now-title" className="text-xl font-bold">{status.title}</h1>
                  <p className="mt-1 text-slate-800">{status.todo}</p>
                  {c.reason && (
                    <p className="mt-2 text-slate-900">
                      <span className="font-bold">Why: </span>
                      {REASON[c.reason]}
                    </p>
                  )}
                </div>
              </div>
              <div className="shrink-0">{action}</div>
            </div>
          </section>

          {c.error && (
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-300 bg-white px-4 py-3 text-red-800">
              <Icon name="alert" className="mt-0.5 size-5 shrink-0" />
              <span>{c.error.detail ?? STRINGS.en.errors[c.error.code]}</span>
              {c.error.code === 'connectionLost' && (
                <button type="button" onClick={c.retry} className="ml-auto font-bold underline">{STRINGS.en.actions.reconnect}</button>
              )}
            </p>
          )}

          {c.session?.demoMode && (canTalk || c.ui === 'RECORDING') && (
            <section aria-label="Demo shortcuts" className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white p-4 text-sm">
              <span className="mr-1 text-slate-600">Demo, no microphone needed:</span>
              {c.ui === 'UNVERIFIED' && (
                <>
                  <button type="button" onClick={() => c.sendText(DEMO.water)} className={`${btn} h-10 px-3 border border-slate-300 hover:bg-slate-100`}>Water complaint</button>
                  <button type="button" onClick={() => c.sendText(DEMO.fire)} className={`${btn} h-10 px-3 border border-red-300 text-red-700 hover:bg-red-50`}>Fire emergency</button>
                </>
              )}
              {c.ui === 'VERIFYING' && (
                <>
                  <button type="button" onClick={() => c.sendText(DEMO.yes)} className={`${btn} h-10 px-3 border border-slate-300 hover:bg-slate-100`}>Caller says হ্যাঁ (yes)</button>
                  <button type="button" onClick={() => c.sendText(DEMO.no)} className={`${btn} h-10 px-3 border border-slate-300 hover:bg-slate-100`}>Caller says না (no)</button>
                </>
              )}
            </section>
          )}

          <div className="grid gap-4 xl:grid-cols-2">
            <Card title="What the caller said" icon="mic">
              <p lang={lang} className="min-h-24 text-lg leading-relaxed text-slate-950">
                {c.transcript || <span className="text-base italic text-slate-500">Nothing recorded yet.</span>}
              </p>
            </Card>

            <Card title="What the assistant understood" icon="wave">
              {c.analysis ? (
                <AnalysisView a={c.analysis} lang={lang} />
              ) : (
                <p className="italic text-slate-500">
                  {c.ui === 'ESCALATED' ? 'Not analysed: the call went straight to an officer (see “Why” above).' : 'Appears after the caller has spoken.'}
                </p>
              )}
            </Card>
          </div>

          <Card title="Call history" icon="history" aside={<span className="text-sm text-slate-600">Audit trail · saved with the call</span>}>
            <Timeline events={c.events} />
          </Card>
        </main>
      </div>
    </div>
  );
}
