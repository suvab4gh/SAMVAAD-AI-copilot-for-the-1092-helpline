// Outbound ports: what the application needs from the outside world.
// Adapters in server/adapters implement these; tests use in-memory fakes.

import type { Analysis } from '../domain/analysis';
import type { Call } from '../domain/callStateMachine';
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

export interface CallRepository {
  load(id: string): Promise<Call | null>;
  save(call: Call): Promise<void>;
  /** Deletes calls older than `days`; returns how many were removed. */
  purgeOlderThan(days: number): Promise<number>;
}

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}
