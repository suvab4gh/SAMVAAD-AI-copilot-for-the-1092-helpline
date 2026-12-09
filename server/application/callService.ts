// Use cases: start a call, handle what the caller said, handle the caller's yes/no.
// Orchestrates ports + the pure state machine. Knows nothing about WebSockets, HTTP or SQL.

import type { Analysis } from '../domain/analysis';
import { newCall, transition, type Action, type Call, type CallEvent, type EscalationReason } from '../domain/callStateMachine';
import { LANGUAGES, type LanguageCode } from '../domain/languages';
import { classifyReply, hasDistressSignal } from '../domain/text';
import type { Audio, CallAnalyzer, CallEventRecord, CallRepository, Logger, Metrics, SpeechToText, TextToSpeech } from './ports';

/** What the caller gave us: recorded audio, or typed text (demo mode only, enforced by the inbound adapter). */
export type CallerInput = { audio: Audio } | { text: string };

export interface Outcome {
  call: Call;
  action: Action;
  reason?: EscalationReason;
  /** What to say back to the caller (text always; audio only if a TTS provider is configured). */
  speech?: { text: string; audio?: { base64: string; mimeType: string } };
}

export class CallNotFoundError extends Error {}
export class EmptyInputError extends Error {}

export interface CallServiceDeps {
  stt: SpeechToText;
  tts: TextToSpeech;
  analyzer: CallAnalyzer;
  repo: CallRepository;
  log: Logger;
  metrics: Metrics;
  language: LanguageCode;
}

export class CallService {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: CallServiceDeps) {}

  async start(id: string): Promise<Call> {
    const call = newCall(id);
    await this.deps.repo.save(call, { from: null, to: call.state, action: 'created' });
    this.deps.metrics.inc('samvaad_calls_started_total');
    return call;
  }

  /** The audit trail shown in the officer console timeline. */
  history(id: string): Promise<CallEventRecord[]> {
    return this.deps.repo.events(id);
  }

  async get(id: string): Promise<Call> {
    const call = await this.deps.repo.load(id);
    if (!call) throw new CallNotFoundError(id);
    return call;
  }

  handleUtterance(id: string, input: CallerInput): Promise<Outcome> {
    return this.serialized(id, async () => {
      const call = await this.get(id);
      if (call.state !== 'UNVERIFIED') return { call, action: 'rejected' };

      const transcript = await this.toText(input);
      const distress = hasDistressSignal(transcript);
      // Skip the LLM round-trip when we already know a human must take the call.
      const analysis: Analysis | null = distress ? null : await this.deps.analyzer.analyze(transcript, this.deps.language);
      return this.apply(call, { type: 'ANALYZED', transcript, analysis, distress });
    });
  }

  handleReply(id: string, input: CallerInput): Promise<Outcome> {
    return this.serialized(id, async () => {
      const call = await this.get(id);
      if (call.state !== 'VERIFYING') return { call, action: 'rejected' };
      const text = await this.toText(input);
      return this.apply(call, { type: 'REPLIED', reply: classifyReply(text), distress: hasDistressSignal(text) });
    });
  }

  private async apply(call: Call, event: CallEvent): Promise<Outcome> {
    const t = transition(call, event);
    if (t.action === 'rejected') return { call, action: 'rejected' };

    await this.deps.repo.save(t.call, { from: call.state, to: t.call.state, action: t.action, reason: t.reason });
    this.deps.metrics.inc('samvaad_call_transitions_total', { to: t.call.state, reason: t.reason });
    this.deps.log.info('call.transition', { callId: call.id, from: call.state, to: t.call.state, action: t.action, reason: t.reason });

    const text = this.speechFor(t.action, t.call);
    const audio = text ? await this.safeSynthesize(text) : null;
    return { ...t, speech: text ? { text, ...(audio ? { audio } : {}) } : undefined };
  }

  private speechFor(action: Action, call: Call): string | null {
    const m = LANGUAGES[this.deps.language].messages;
    switch (action) {
      case 'ask_citizen':
        return call.analysis?.verification_question ?? null;
      case 'ask_again':
        return m.askAgain;
      case 'confirmed':
        return m.confirmed;
      case 'escalate':
        return m.escalated;
      default:
        return null;
    }
  }

  private async toText(input: CallerInput): Promise<string> {
    const text = 'text' in input ? input.text : await this.deps.stt.transcribe(input.audio, this.deps.language);
    if (!text.trim()) throw new EmptyInputError('no speech recognised');
    return text.trim();
  }

  /** A missing voice must never block the workflow: the browser can still speak the text. */
  private async safeSynthesize(text: string) {
    try {
      return await this.deps.tts.synthesize(text, this.deps.language);
    } catch (e) {
      this.deps.log.warn('tts.failed', { error: String(e) });
      return null;
    }
  }

  /** One operation per call at a time, so two messages for the same call cannot race. */
  private serialized<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.locks.set(id, tail);
    void tail.then(() => {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    });
    return run;
  }
}
