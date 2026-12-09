// Outbound ports: what the application needs from the outside world.
// Adapters in server/adapters implement these; tests use in-memory fakes.

import type { Analysis } from '../domain/analysis';
import type { Action, Call, CallState, EscalationReason } from '../domain/callStateMachine';
import type { LanguageCode } from '../domain/languages';

export interface Audio {
  data: Buffer;
  mimeType: string; // e.g. audio/webm
}

export interface SpeechToText {
  /** Throws on provider failure; the caller decides how to tell the citizen. */
  transcribe(audio: Audio, language: LanguageCode): Promise<string>;
}

export interface TextToSpeech {
  /** Returns base64 audio, or null when no server-side voice is configured (browser speaks instead). */
  synthesize(text: string, language: LanguageCode): Promise<{ base64: string; mimeType: string } | null>;
}

export interface CallAnalyzer {
  /** Returns null when the model fails or answers with something that is not a valid Analysis. */
  analyze(transcript: string, language: LanguageCode): Promise<Analysis | null>;
}

/** One row of the append-only audit trail: who/what moved a call, and why. */
export interface CallEventRecord {
  at: string; // ISO-8601 UTC, set by the database
  from: CallState | null; // null = call created
  to: CallState;
  action: Action | 'created';
  reason?: EscalationReason;
}

export interface CallRepository {
  load(id: string): Promise<Call | null>;
  /** Saves the call and appends its audit event in ONE transaction: state and history never disagree. */
  save(call: Call, event: Omit<CallEventRecord, 'at'>): Promise<void>;
  events(id: string): Promise<CallEventRecord[]>;
  /** Deletes calls (and their events) older than `days`; returns how many calls were removed. */
  purgeOlderThan(days: number): Promise<number>;
  /** Readiness probe: throws if the store is unusable. */
  ping(): Promise<void>;
}

export interface Metrics {
  inc(name: string, labels?: Record<string, string | undefined>, by?: number): void;
}

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}
