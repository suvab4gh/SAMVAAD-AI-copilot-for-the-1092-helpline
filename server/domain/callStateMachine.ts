// Pure call workflow. No I/O: every rule here is unit-tested in callStateMachine.test.ts.
//
//   UNVERIFIED --ANALYZED(ok)--> VERIFYING --REPLIED(yes)--> CONFIRMED
//        |  ^                        |
//        |  +----REPLIED(no, <2)-----+
//        +--ANALYZED(unsafe)--> ESCALATED <--REPLIED(no, 2nd)--+
//
// CONFIRMED and ESCALATED are terminal.

import type { Analysis } from './analysis';
import type { ReplyKind } from './text';

export type CallState = 'UNVERIFIED' | 'VERIFYING' | 'CONFIRMED' | 'ESCALATED';

export interface Call {
  id: string;
  state: CallState;
  failures: number;
  transcript: string;
  analysis: Analysis | null;
}

export type CallEvent =
  | { type: 'ANALYZED'; transcript: string; analysis: Analysis | null; distress: boolean }
  | { type: 'REPLIED'; reply: ReplyKind; distress: boolean };

export type Action = 'ask_citizen' | 'ask_again' | 'confirmed' | 'escalate' | 'rejected';

export type EscalationReason =
  | 'distress_signal'
  | 'caller_distressed'
  | 'analysis_unavailable'
  | 'low_confidence'
  | 'verification_failed';

export interface Transition {
  call: Call;
  action: Action;
  reason?: EscalationReason;
}

/** Below this the model is guessing: a human should listen instead of asking the caller to confirm a guess. */
export const MIN_CONFIDENCE = 40;
/** Two wrong read-backs and we stop wasting the caller's time. */
export const MAX_FAILURES = 2;

export function newCall(id: string): Call {
  return { id, state: 'UNVERIFIED', failures: 0, transcript: '', analysis: null };
}

const escalate = (call: Call, reason: EscalationReason): Transition => ({
  call: { ...call, state: 'ESCALATED' },
  action: 'escalate',
  reason,
});

export function transition(call: Call, event: CallEvent): Transition {
  if (event.type === 'ANALYZED' && call.state === 'UNVERIFIED') {
    const next: Call = { ...call, transcript: event.transcript, analysis: event.analysis };
    if (event.distress) return escalate(next, 'distress_signal');
    if (!event.analysis) return escalate(next, 'analysis_unavailable');
    if (event.analysis.sentiment === 'distressed') return escalate(next, 'caller_distressed');
    if (event.analysis.confidence < MIN_CONFIDENCE) return escalate(next, 'low_confidence');
    // High urgency alone is NOT an escalation: we still read back to the caller, then route with priority.
    return { call: { ...next, state: 'VERIFYING' }, action: 'ask_citizen' };
  }

  if (event.type === 'REPLIED' && call.state === 'VERIFYING') {
    // Danger in the answer ("না, আগুন লেগেছে!") outranks yes/no.
    if (event.distress) return escalate(call, 'distress_signal');
    if (event.reply === 'yes') return { call: { ...call, state: 'CONFIRMED' }, action: 'confirmed' };
    const failures = call.failures + 1;
    if (failures >= MAX_FAILURES) return escalate({ ...call, failures }, 'verification_failed');
    return { call: { ...call, failures, state: 'UNVERIFIED' }, action: 'ask_again' };
  }

  // Any other (state, event) pair is invalid, e.g. "yes" before anything was read back.
  return { call, action: 'rejected' };
}
