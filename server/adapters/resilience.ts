// Fault isolation for model servers (ADR-0007). A sick GPU box must degrade the copilot, never the helpline:
//   Bulkhead       caps in-flight requests per port, so a slow model cannot pile up unbounded work
//   CircuitBreaker stops calling a provider that keeps failing, then retries one probe after a cool-off
//   Resilient*     tries providers in order (primary -> fallback); if all fail the call goes to a human

import type { Analysis } from '../domain/analysis';
import type { LanguageCode } from '../domain/languages';
import type { Audio, CallAnalyzer, Logger, Metrics, SpeechToText } from '../application/ports';
import { EmptyInputError } from '../application/callService';
import { RejectedInputError } from './openaiCompatible';

export class BusyError extends Error {}

export class Bulkhead {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly maxActive: number, private readonly maxQueue: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxActive) {
      if (this.waiting.length >= this.maxQueue) throw new BusyError('model capacity exhausted');
      await new Promise<void>((resolve) => this.waiting.push(resolve)); // the finishing task hands us its slot
    } else {
      this.active++;
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next(); // hand the slot over directly: decrementing first would let a newcomer jump the queue
      else this.active--;
    }
  }

  get load() {
    return { active: this.active, queued: this.waiting.length };
  }
}

export type BreakerState = 'closed' | 'open' | 'half-open';

export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  private probing = false;

  constructor(readonly name: string, private readonly threshold = 3, private readonly coolOffMs = 30_000, private readonly now = Date.now) {}

  get state(): BreakerState {
    if (this.failures < this.threshold) return 'closed';
    return this.now() - this.openedAt >= this.coolOffMs ? 'half-open' : 'open';
  }

  /** closed: yes. open: no. half-open: exactly one probe at a time. */
  allow(): boolean {
    const s = this.state;
    if (s === 'closed') return true;
    if (s === 'open' || this.probing) return false;
    this.probing = true;
    return true;
  }

  success() {
    this.failures = 0;
    this.probing = false;
  }

  /** The probe never reached the provider (e.g. we were at capacity): let the next request probe. */
  release() {
    this.probing = false;
  }

  failure() {
    this.probing = false;
    this.failures++;
    if (this.failures >= this.threshold) this.openedAt = this.now();
  }
}

export interface Provider<T> {
  id: string; // e.g. "llm:primary"
  impl: T;
  breaker: CircuitBreaker;
}

export class ResilientAnalyzer implements CallAnalyzer {
  constructor(
    private readonly chain: Provider<CallAnalyzer>[],
    private readonly bulkhead: Bulkhead,
    private readonly log: Logger,
    private readonly metrics: Metrics,
  ) {}

  async analyze(transcript: string, language: LanguageCode): Promise<Analysis | null> {
    for (const p of this.chain) {
      if (!p.breaker.allow()) continue;
      try {
        const a = await this.bulkhead.run(() => p.impl.analyze(transcript, language));
        if (a) {
          p.breaker.success();
          return a;
        }
        p.breaker.failure(); // invalid output counts: try the next model
      } catch (e) {
        if (e instanceof BusyError) {
          p.breaker.release();
          this.metrics.inc('samvaad_provider_busy_total', { port: 'llm' });
          return null; // overloaded: hand to a human now rather than queue a caller
        }
        p.breaker.failure();
      }
      this.metrics.inc('samvaad_provider_failures_total', { provider: p.id });
      this.log.warn('provider.failed', { provider: p.id, breaker: p.breaker.state });
    }
    return null;
  }
}

export class ResilientSTT implements SpeechToText {
  constructor(
    private readonly chain: Provider<SpeechToText>[],
    private readonly bulkhead: Bulkhead,
    private readonly log: Logger,
    private readonly metrics: Metrics,
  ) {}

  async transcribe(audio: Audio, language: LanguageCode): Promise<string> {
    let last: unknown = new Error('no speech-to-text provider available');
    for (const p of this.chain) {
      if (!p.breaker.allow()) continue;
      try {
        const text = await this.bulkhead.run(() => p.impl.transcribe(audio, language));
        p.breaker.success();
        return text;
      } catch (e) {
        if (e instanceof BusyError) {
          p.breaker.release();
          this.metrics.inc('samvaad_provider_busy_total', { port: 'stt' });
          throw e;
        }
        if (e instanceof RejectedInputError) {
          // the server is healthy, the clip is bad: one caller's noise must not open the breaker for everyone
          p.breaker.success();
          throw new EmptyInputError('audio rejected by speech service');
        }
        last = e;
        p.breaker.failure();
        this.metrics.inc('samvaad_provider_failures_total', { provider: p.id });
        this.log.warn('provider.failed', { provider: p.id, breaker: p.breaker.state, error: String(e) });
      }
    }
    throw last;
  }
}
