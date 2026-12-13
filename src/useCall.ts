// All call/session logic for the officer console. App.tsx only renders what this hook returns.
//
// Robustness rules (each one fixes a click-storm or network bug, see docs/CHANGELOG.md #18):
//  1. Every async callback checks it still belongs to the CURRENT call (`gen`) and socket: late events are dropped.
//  2. One action at a time: `lock` covers mic prompt -> recording -> encoding, `pending` covers the server round trip.
//  3. Every wait has a limit: call start 15 s, server answer 90 s, recording 60 s, reconnects 5 tries.
//  4. Every failure leaves a way forward: Try again (with Retry-After countdown), Reconnect, or Start new call.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MAX_AUDIO_BYTES,
  type Analysis,
  type CallEventRecord,
  type CallState,
  type ClientMessage,
  type EscalationReason,
  type ServerMessage,
  type StartCallResponse,
} from '../shared/protocol';

export type UiState = CallState | 'STARTING' | 'START_FAILED' | 'RECONNECTING' | 'RECORDING' | 'PROCESSING';
export type ErrorCode =
  | 'startFailed'
  | 'rateLimited'
  | 'connectionLost'
  | 'notConnected'
  | 'micDenied'
  | 'recordingFailed'
  | 'recordingTooLong'
  | 'noAnswer'
  | 'noSpeech'
  | 'capacity'
  | 'sttDown'
  | 'outOfSync'
  | 'tooFast'
  | 'callNotFound'
  | 'loadFailed'
  | 'server';
export interface UiError {
  code: ErrorCode;
  detail?: string; // raw server text, shown only for unknown errors
  retryAt?: number; // epoch ms: the retry button stays disabled until then
}
type Speech = NonNullable<Extract<ServerMessage, { type: 'STATE' }>['speech']>;

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
const MAX_RECONNECTS = 5;
const START_TIMEOUT_MS = 15_000;
const ANSWER_TIMEOUT_MS = 90_000; // longer than STT + LLM timeouts across the fallback chain
export const MAX_RECORDING_MS = 60_000;

const SERVER_ERRORS: [RegExp, ErrorCode][] = [
  [/^call not found/, 'callNotFound'],
  [/^could not load/, 'loadFailed'],
  [/^too many messages/, 'tooFast'],
  [/^not allowed while/, 'outOfSync'],
  [/^could not hear/, 'noSpeech'],
  [/at capacity/, 'capacity'],
  [/^speech service unavailable/, 'sttDown'],
];
/** Server errors are English text; map the known ones to a translated, actionable message. */
export function errorFromServer(message: string): UiError {
  const hit = SERVER_ERRORS.find(([re]) => re.test(message));
  return hit ? { code: hit[1] } : { code: 'server', detail: message.slice(0, 200) };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// One voice at a time: a new read-back (or a new call) cuts off the previous one.
let player: HTMLAudioElement | null = null;
function silence() {
  player?.pause();
  player = null;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}
function speak(speech: Speech, language: string) {
  silence();
  if (speech.audio) {
    player = new Audio(`data:${speech.audio.mimeType};base64,${speech.audio.base64}`);
    void player.play().catch(() => undefined); // autoplay blocked: the text is on screen anyway
    return;
  }
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(speech.text);
  u.lang = language;
  const base = language.split('-')[0];
  u.voice = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith(base)) ?? null;
  window.speechSynthesis.speak(u);
}

const isTerminal = (s: CallState) => s === 'CONFIRMED' || s === 'ESCALATED';

export function useCall() {
  const [session, setSession] = useState<StartCallResponse | null>(null);
  const [startFailed, setStartFailed] = useState(false);
  const [callState, setCallState] = useState<CallState>('UNVERIFIED');
  const [busy, setBusy] = useState<'RECORDING' | 'PROCESSING' | null>(null);
  const [connected, setConnected] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [reason, setReason] = useState<EscalationReason | undefined>();
  const [events, setEvents] = useState<CallEventRecord[]>([]);
  const [error, setError] = useState<UiError | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [recordingSince, setRecordingSince] = useState<number | null>(null);
  const [generation, setGeneration] = useState(0); // bump to start a fresh call

  const gen = useRef(0); // id of the current call attempt
  const ws = useRef<WebSocket | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const recTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lock = useRef(false); // mic prompt, recording or encoding in progress
  const pending = useRef(false); // waiting for the server's answer
  const answerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const starting = useRef(false); // POST /api/calls in flight
  const reconnect = useRef<() => void>(() => undefined);
  const live = useRef({ callState, connected });
  live.current = { callState, connected };

  const clearPending = useCallback(() => {
    pending.current = false;
    clearTimeout(answerTimer.current);
  }, []);

  const releaseMic = useCallback(() => {
    clearTimeout(recTimer.current);
    const rec = recorder.current;
    recorder.current = null;
    if (rec) {
      rec.onstop = null; // drop the audio: it belongs to a call that is over
      if (rec.state === 'recording') rec.stop();
      rec.stream.getTracks().forEach((t) => t.stop());
    }
    lock.current = false;
    setRecordingSince(null);
  }, []);

  // 1) start a call, 2) open the socket, reconnecting with backoff if it drops mid-call
  useEffect(() => {
    const myGen = ++gen.current;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let terminal = false;
    const mine = () => !cancelled && myGen === gen.current;

    const connect = (s: StartCallResponse) => {
      clearTimeout(timer);
      const old = ws.current;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const sock = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(s.token)}`);
      ws.current = sock;
      old?.close(); // after the swap, so its onclose sees it is no longer current
      const current = () => mine() && ws.current === sock;

      sock.onopen = () => {
        if (!current()) return;
        attempts = 0;
        setConnected(true);
        setError((e) => (e?.code === 'connectionLost' || e?.code === 'loadFailed' || e?.code === 'notConnected' ? null : e));
      };
      sock.onmessage = (ev) => {
        if (!current()) return;
        let m: ServerMessage;
        try {
          m = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (!m || typeof m !== 'object') return;
        clearPending();
        setBusy((b) => (b === 'RECORDING' ? b : null)); // a broadcast or reconnect STATE must not end a live recording
        if (m.type === 'ERROR') return setError(errorFromServer(String(m.message ?? '')));
        if (m.type !== 'STATE' || m.callId !== s.callId) return; // not for this call
        const evs = Array.isArray(m.events) ? m.events : [];
        setError((e) => (e?.code === 'outOfSync' ? e : null)); // keep "screen was refreshed" visible after the resync
        setCallState(m.state);
        setTranscript(typeof m.transcript === 'string' ? m.transcript : '');
        setAnalysis(m.analysis ?? null);
        setEvents(evs);
        // a reconnect STATE has no reason: recover it from the audit trail
        setReason(m.reason ?? [...evs].reverse().find((e) => e.reason)?.reason);
        terminal = isTerminal(m.state);
        if (m.speech?.text) speak(m.speech, s.language);
      };
      sock.onclose = () => {
        if (!current()) return;
        setConnected(false);
        if (pending.current) {
          clearPending(); // the answer is lost with the socket; the reconnect STATE shows the truth
          setBusy((b) => (b === 'RECORDING' ? b : null));
        }
        if (terminal) return;
        if (attempts >= MAX_RECONNECTS) return setError({ code: 'connectionLost' });
        timer = setTimeout(() => connect(s), 500 * 2 ** attempts++);
      };
    };

    silence();
    clearPending();
    setSession(null);
    setStartFailed(false);
    setConnected(false);
    setCallState('UNVERIFIED');
    setTranscript('');
    setAnalysis(null);
    setReason(undefined);
    setEvents([]);
    setError(null);
    setStartedAt(null);
    reconnect.current = () => undefined;

    starting.current = true;
    const ctrl = new AbortController();
    const startTimer = setTimeout(() => ctrl.abort(), START_TIMEOUT_MS);
    fetch('/api/calls', { method: 'POST', signal: ctrl.signal })
      .then(async (r) => {
        if (r.status === 429) {
          const after = Number(r.headers.get('Retry-After')) || 60;
          throw { code: 'rateLimited', retryAt: Date.now() + after * 1000 } satisfies UiError;
        }
        if (!r.ok) throw { code: 'startFailed', detail: `HTTP ${r.status}` } satisfies UiError;
        const body = (await r.json()) as Partial<StartCallResponse>;
        if (!body?.callId || !body.token || !body.language) throw { code: 'startFailed', detail: 'bad response' } satisfies UiError;
        return body as StartCallResponse;
      })
      .then((s) => {
        if (!mine()) return;
        setSession(s);
        setStartedAt(Date.now());
        reconnect.current = () => {
          attempts = 0;
          setError(null);
          connect(s);
        };
        connect(s);
      })
      .catch((e: unknown) => {
        if (!mine()) return;
        setStartFailed(true);
        setError(e && typeof e === 'object' && 'code' in e ? (e as UiError) : { code: 'startFailed' });
      })
      .finally(() => {
        clearTimeout(startTimer);
        if (myGen === gen.current) starting.current = false;
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearTimeout(startTimer);
      ctrl.abort();
      const sock = ws.current;
      ws.current = null;
      sock?.close();
      releaseMic();
      silence();
      clearPending();
      setBusy(null);
    };
  }, [generation, clearPending, releaseMic]);

  // The call ended (e.g. another tab confirmed it) while this tab was recording: stop and discard.
  const terminal = isTerminal(callState);
  useEffect(() => {
    if (terminal) {
      releaseMic();
      setBusy(null);
    }
  }, [terminal, releaseMic]);

  /** Returns false when nothing was sent (double click, call over, offline). */
  const send = useCallback((m: ClientMessage): boolean => {
    if (pending.current || isTerminal(live.current.callState)) return false;
    const sock = ws.current;
    if (!sock || sock.readyState !== WebSocket.OPEN) {
      setError({ code: 'notConnected' });
      return false;
    }
    pending.current = true;
    answerTimer.current = setTimeout(() => {
      pending.current = false;
      setBusy((b) => (b === 'RECORDING' ? b : null));
      setError({ code: 'noAnswer' });
    }, ANSWER_TIMEOUT_MS);
    setError(null);
    setBusy('PROCESSING');
    sock.send(JSON.stringify(m));
    return true;
  }, []);

  const kind = () => (live.current.callState === 'VERIFYING' ? 'reply' : 'utterance');
  const canAct = () => {
    const st = live.current.callState;
    return !lock.current && !pending.current && (st === 'UNVERIFIED' || st === 'VERIFYING');
  };

  const stopRecording = useCallback(() => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  /** The same button records the complaint (UNVERIFIED) or the yes/no answer (VERIFYING). */
  const startRecording = useCallback(async () => {
    if (!canAct()) return;
    if (!live.current.connected) return setError({ code: 'notConnected' });
    lock.current = true;
    const myGen = gen.current;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (myGen === gen.current) {
        lock.current = false;
        setError({ code: 'micDenied' });
      }
      return;
    }
    if (myGen !== gen.current) return stream.getTracks().forEach((t) => t.stop()); // New call while the prompt was open
    try {
      const mimeType = MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      // Send ONE complete file on stop: chunked webm pieces are not decodable on their own.
      rec.onstop = () => {
        clearTimeout(recTimer.current);
        stream.getTracks().forEach((t) => t.stop());
        recorder.current = null;
        setRecordingSince(null);
        if (myGen !== gen.current) return;
        const blob = new Blob(chunks, { type: rec.mimeType });
        const fail = (code: ErrorCode) => {
          lock.current = false;
          setBusy(null);
          setError({ code });
        };
        if (!blob.size) return fail('noSpeech');
        if (blob.size > MAX_AUDIO_BYTES) return fail('recordingTooLong');
        setBusy('PROCESSING'); // no gap in which Record looks clickable while the clip is encoded
        blobToBase64(blob)
          .then((audio) => {
            if (myGen !== gen.current) return;
            lock.current = false;
            if (!send({ type: kind(), audio, mimeType: rec.mimeType })) setBusy(null);
          })
          .catch(() => myGen === gen.current && fail('recordingFailed'));
      };
      recorder.current = rec;
      rec.start();
      recTimer.current = setTimeout(stopRecording, MAX_RECORDING_MS);
      setRecordingSince(Date.now());
      setError(null);
      setBusy('RECORDING');
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      lock.current = false;
      setError({ code: 'recordingFailed' });
    }
  }, [send, stopRecording]);

  const sendText = useCallback(
    (text: string) => {
      if (canAct()) send({ type: kind(), text });
    },
    [send],
  );

  const newCall = useCallback(() => {
    if (starting.current) return; // a call is already being opened
    starting.current = true;
    setGeneration((g) => g + 1);
  }, []);

  /** Start failed: open a new call. Connection lost: reconnect to the same call. */
  const retry = useCallback(() => {
    if (error?.retryAt && Date.now() < error.retryAt) return;
    if (startFailed) newCall();
    else reconnect.current();
  }, [error, startFailed, newCall]);

  const ui: UiState = startFailed
    ? 'START_FAILED'
    : !session
      ? 'STARTING'
      : terminal
        ? callState // the outcome stays on screen even if the socket drops
        : !connected
          ? 'RECONNECTING'
          : (busy ?? callState);

  return {
    ui,
    callState,
    terminal,
    session,
    connected,
    transcript,
    analysis,
    reason,
    events,
    error,
    startedAt,
    recordingSince,
    startRecording,
    stopRecording,
    sendText,
    newCall,
    retry,
  };
}
