// The WebSocket + HTTP contract, shared by server and browser so they cannot drift apart.

import type { Analysis } from '../server/domain/analysis';
import type { Action, CallState, EscalationReason } from '../server/domain/callStateMachine';
import type { CallEventRecord } from '../server/application/ports';

export type { Analysis, Action, CallState, EscalationReason, CallEventRecord };

/** POST /api/calls response */
export interface StartCallResponse {
  callId: string;
  token: string;
  language: string;
  demoMode: boolean;
}

/** Browser -> server. `text` is accepted only in demo mode. */
export type ClientMessage =
  | { type: 'utterance' | 'reply'; audio: string; mimeType: string }
  | { type: 'utterance' | 'reply'; text: string };

/** Server -> browser */
export type ServerMessage =
  | {
      type: 'STATE';
      callId: string;
      state: CallState;
      events: CallEventRecord[]; // audit trail, oldest first
      action?: Action;
      reason?: EscalationReason;
      transcript: string;
      analysis: Analysis | null;
      speech?: { text: string; audio?: { base64: string; mimeType: string } };
    }
  | { type: 'ERROR'; message: string };

export const AUDIO_MIME_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav', 'audio/mpeg'];
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
export const MAX_TEXT_CHARS = 1000;
